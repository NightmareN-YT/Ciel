const { app, BrowserWindow, ipcMain, shell, Menu, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const DEV = !!process.env.ELECTRON_DEV;
let win;

if (!app.requestSingleInstanceLock()) app.quit();

/* ---------- tiny JSON store (settings + chats) ---------- */
let cache = null;
const dataPath = () => path.join(app.getPath('userData'), 'data.json');
function data() {
  if (!cache) {
    try { cache = JSON.parse(fs.readFileSync(dataPath(), 'utf8')); } catch { cache = {}; }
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
const engine = createEngine({ app, dialog, shell, data, persist, getWin: () => win });
const friendly = (e) => (e.message === 'fetch failed' ? "The engine isn't responding." : String(e.message || e));

ipcMain.handle('store:get', (_e, key) => data()[key] ?? null);
ipcMain.handle('store:set', (_e, key, value) => {
  data()[key] = value;
  persist();
  return true;
});

/* ---------- engine: quick requests, streaming chat, long tasks ---------- */
ipcMain.handle('engine:json', (_e, method, p, body) => engine.json(method, p, body));
ipcMain.handle('engine:call', (_e, name, args) => engine.call(name, args));

const streams = new Map();
ipcMain.on('engine:stream', async (event, id, p, body) => {
  const controller = new AbortController();
  streams.set(id, controller);
  const send = (channel, payload) => {
    if (!event.sender.isDestroyed()) event.sender.send(channel, id, payload);
  };
  let err = null;
  try {
    if (p !== '/chat') throw new Error('Unknown request.');
    await engine.chat(body, (obj) => send('engine:chunk', obj), controller.signal);
  } catch (e) {
    if (e.name !== 'AbortError') err = friendly(e);
  } finally {
    controller.abort();
    streams.delete(id);
    send('engine:end', err);
  }
});
ipcMain.on('engine:abort', (_e, id) => streams.get(id)?.abort());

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

/* ---------- system stats, file helpers ---------- */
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
      return { text: (await pdf(new Uint8Array(buf))).text };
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
// Match the window background to the chosen theme so there is no dark/light flash on launch.
function themeBackground() {
  const s = data().settings || {};
  if (s.theme === 'light') return '#f5f6f8';
  if (s.theme === 'custom' && /^#[0-9a-f]{6}$/i.test(s.customColors?.bg || '')) return s.customColors.bg;
  return '#12161d';
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: themeBackground(),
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
  engine.startApi().catch((e) => console.error('Could not start the API:', e));
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
});
app.on('second-instance', () => {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
});
app.on('before-quit', () => { engine.shutdown(); flush(); });
app.on('window-all-closed', () => app.quit());
