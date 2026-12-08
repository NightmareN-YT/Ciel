const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');

const DEV = !!process.env.ELECTRON_DEV;
let win;

if (!app.requestSingleInstanceLock()) app.quit();

/* ---------- tiny JSON store (settings + chats) ---------- */
let cache = null;
const dataPath = () => path.join(app.getPath('userData'), 'data.json');
function data() {
  if (!cache) {
    try {
      cache = JSON.parse(fs.readFileSync(dataPath(), 'utf8'));
    } catch {
      try {
        // first run after the rename: pick up chats/settings saved by "Ollama Shell"
        cache = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'Ollama Shell', 'data.json'), 'utf8'));
      } catch { cache = {}; }
    }
  }
  return cache;
}
let saveTimer = null;
function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  if (!cache) return;
  try {
    const p = dataPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p + '.tmp', JSON.stringify(cache));
    fs.renameSync(p + '.tmp', p);
  } catch (e) {
    console.error('Could not save data:', e);
  }
}
// Many renderer saves arrive in bursts (typing, streaming): write the file once per burst.
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}
const createEngine = require('./engine');
const engine = createEngine({ data, persist, getWin: () => win });
// Built-in engine is the default; "ollama" in settings switches back to a running Ollama.
const isBuiltin = () => (data().settings?.engine ?? 'builtin') !== 'ollama';

const host = () => (data().settings?.host || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const friendly = (e) =>
  e.message === 'fetch failed' ? "Can't reach Ollama. Is it running?" : String(e.message || e);

ipcMain.handle('store:get', (_e, key) => data()[key] ?? null);
ipcMain.handle('store:set', (_e, key, value) => {
  data()[key] = value;
  persist();
  return true;
});

/* ---------- Ollama: one-shot JSON requests ---------- */
ipcMain.handle('ollama:json', async (_e, method, p, body) => {
  if (isBuiltin()) return engine.json(method, p, body);
  try {
    const res = await fetch(host() + p, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(method === 'GET' ? 4000 : 60000),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { ok: res.ok, status: res.status, data: json, error: res.ok ? null : json?.error || text };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: friendly(e) };
  }
});

/* ---------- Ollama: streaming (NDJSON) requests ---------- */
const streams = new Map();
ipcMain.on('ollama:stream', async (event, id, p, body) => {
  const controller = new AbortController();
  streams.set(id, controller);
  const send = (channel, payload) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, id, payload);
  };
  let err = null;
  try {
    if (isBuiltin()) {
      if (p !== '/api/chat') throw new Error('This action is not available with the built-in engine.');
      await engine.chat(body, (obj) => send('ollama:chunk', obj), controller.signal);
      return; // finally{} below still closes the stream
    }
    const res = await fetch(host() + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const t = await res.text();
      let m = t;
      try { m = JSON.parse(t).error || t; } catch {}
      throw new Error(m);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    outer: while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let obj;
        try { obj = JSON.parse(line); } catch { continue; }
        if (obj.error) { err = obj.error; break outer; }
        send('ollama:chunk', obj);
      }
    }
    if (!err && buf.trim()) {
      try {
        const o = JSON.parse(buf);
        if (o.error) err = o.error; else send('ollama:chunk', o);
      } catch {}
    }
  } catch (e) {
    if (e.name !== 'AbortError') err = friendly(e);
  } finally {
    controller.abort();
    streams.delete(id);
    send('ollama:end', err);
  }
});
ipcMain.on('ollama:abort', (_e, id) => streams.get(id)?.abort());

/* ---------- built-in engine: quick calls and long tasks (install, download) ---------- */
ipcMain.handle('engine:call', (_e, name, args) => engine.call(name, args));

const tasks = new Map();
ipcMain.on('task:start', async (event, id, name, args) => {
  const controller = new AbortController();
  tasks.set(id, controller);
  const send = (channel, payload) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, id, payload);
  };
  let err = null;
  try {
    await engine.task(name, args, (p) => send('task:event', p), controller.signal);
  } catch (e) {
    if (e.name !== 'AbortError') err = friendly(e);
  } finally {
    tasks.delete(id);
    send('task:end', err);
  }
});
ipcMain.on('task:abort', (_e, id) => tasks.get(id)?.abort());

/* ---------- start Ollama, system stats, export ---------- */
ipcMain.handle('ollama:start', () =>
  new Promise((resolve) => {
    try {
      const c = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
      c.on('error', (e) => resolve({ ok: false, error: e.message }));
      c.unref();
      setTimeout(() => resolve({ ok: true }), 1000);
    } catch (e) {
      resolve({ ok: false, error: e.message });
    }
  })
);

ipcMain.handle('sys:stats', () =>
  new Promise((resolve) => {
    const ram = { used: os.totalmem() - os.freemem(), total: os.totalmem() };
    execFile(
      'nvidia-smi',
      ['--query-gpu=memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'],
      { windowsHide: true, timeout: 2500 },
      (err, out) => {
        if (err) return resolve({ ram, gpu: null });
        const [used, total, util] = out.trim().split('\n')[0].split(',').map((s) => parseFloat(s));
        resolve({ ram, gpu: { used: used * 1048576, total: total * 1048576, util } });
      }
    );
  })
);

ipcMain.handle('file:extract', async (_e, name, bytes) => {
  try {
    const buf = Buffer.from(bytes);
    const ext = path.extname(name).toLowerCase();
    if (ext === '.pdf') {
      const pdf = require('pdf-parse/lib/pdf-parse.js');
      return { text: (await pdf(buf)).text };
    }
    if (ext === '.docx') {
      const mammoth = require('mammoth');
      return { text: (await mammoth.extractRawText({ buffer: buf })).value };
    }
    return { error: 'Unsupported file type.' };
  } catch (e) {
    return { error: 'Could not read this file: ' + (e.message || e) };
  }
});

ipcMain.handle('file:save', async (_e, name, content) => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: name,
    filters: [{ name: 'Markdown', extensions: ['md'] }],
  });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, content, 'utf8');
  return true;
});

/* ---------- window ---------- */
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#12161d',
    title: 'Ciel',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  if (DEV) win.loadURL('http://127.0.0.1:5173');
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(() => {
  if (!DEV) Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
app.on('before-quit', () => { engine.shutdown(); flush(); });
app.on('window-all-closed', () => app.quit());
