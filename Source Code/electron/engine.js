'use strict';
// Built-in engine: runs llama.cpp's llama-server as a hidden child process and translates
// between Ciel's (Ollama-shaped) requests and llama-server's OpenAI-compatible API.
const { app, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, execFile } = require('child_process');

const { UA, findFile, extractZip, downloadFile, listAssets, pickAssets, guessAssets, resolveRelease } = require('./release');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const quantOf = (f) => {
  const m = f.match(/(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|BF16|F16|F32)(?=[-_.]|$)/i);
  return m ? m[1].toUpperCase() : '';
};
const paramsOf = (f) => {
  const m = f.match(/(?:^|[-_.])(\d+(?:\.\d+)?[BM])(?=[-_.]|$)/i);
  return m ? m[1].toUpperCase() : '';
};
const safeSize = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
const inside = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// Ollama-style keep_alive ("5m", "30s", 300, -1) -> milliseconds (Infinity = never unload)
function parseKeepAlive(v) {
  if (v === undefined || v === null || v === '') return 5 * 60e3;
  if (typeof v === 'number') return v < 0 ? Infinity : v * 1000;
  const m = String(v).trim().match(/^(-?\d+(?:\.\d+)?)(ms|s|m|h)?$/);
  if (!m) return 5 * 60e3;
  const n = parseFloat(m[1]);
  if (n < 0) return Infinity;
  return n * { ms: 1, s: 1000, m: 60e3, h: 3600e3 }[m[2] || 's'];
}

function toOpenAi(m) {
  if (!m.images?.length) return { role: m.role, content: m.content };
  return {
    role: m.role,
    content: [
      { type: 'text', text: m.content || '' },
      ...m.images.map((b) => ({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b } })),
    ],
  };
}

function getPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

const hasNvidia = () =>
  new Promise((resolve) =>
    execFile('nvidia-smi', ['-L'], { windowsHide: true, timeout: 4000 }, (err) => resolve(!err))
  );

module.exports = function createEngine({ data, persist, getWin }) {
  const settings = () => data().settings || {};
  const root = () => path.join(app.getPath('userData'), 'engine');
  const modelsDir = () => (settings().modelsDir || '').trim() || path.join(app.getPath('userData'), 'models');
  const ollamaDir = () =>
    (settings().ollamaDir || '').trim() || process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models');
  const ctxDefault = () => +settings().options?.num_ctx || 4096;

  /* ---------- model registry ---------- */
  const registry = () => (data().engineModels ||= []);

  function addModel(e) {
    const list = registry();
    const existing = list.find((m) => m.path === e.path);
    if (existing) {
      for (const k of ['mmproj', 'repo']) if (e[k] && !existing[k]) existing[k] = e[k];
      persist();
      return existing;
    }
    let name = e.name;
    let i = 2;
    while (list.some((m) => m.name === name)) name = `${e.name} (${i++})`;
    const entry = { ...e, name, size: safeSize(e.path) };
    const mm = e.repo && data().engineMmproj?.[e.repo];
    if (!entry.mmproj && mm && fs.existsSync(mm)) entry.mmproj = mm;
    list.push(entry);
    persist();
    return entry;
  }

  const listModels = () =>
    registry().map((m) => ({
      ...m,
      quant: quantOf(m.name),
      params: paramsOf(m.name),
      managed: inside(modelsDir(), m.path),
      missing: !fs.existsSync(m.path),
    }));

  const toTag = (m) => ({
    name: m.name,
    size: m.size || safeSize(m.path),
    details: { family: 'gguf', format: 'gguf', parameter_size: paramsOf(m.name), quantization_level: quantOf(m.name) },
  });

  async function removeModel({ name, deleteFile }) {
    const list = registry();
    const m = list.find((x) => x.name === name);
    if (!m) return false;
    if (srv?.name === name) await stopServer();
    data().engineModels = list.filter((x) => x !== m);
    if (deleteFile && inside(modelsDir(), m.path)) {
      try { fs.unlinkSync(m.path); } catch {}
      if (m.mmproj && inside(modelsDir(), m.mmproj) && !data().engineModels.some((x) => x.mmproj === m.mmproj)) {
        try { fs.unlinkSync(m.mmproj); } catch {}
      }
    }
    persist();
    return true;
  }

  async function pickModels() {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'GGUF models', extensions: ['gguf'] }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((p) => addModel({ name: path.basename(p, '.gguf'), path: p, source: 'file' }).name);
  }

  // Ollama keeps models as manifests + blobs; the model blob is a normal GGUF file.
  function importOllama() {
    const base = ollamaDir();
    const mroot = path.join(base, 'manifests');
    if (!fs.existsSync(mroot)) throw new Error(`No Ollama models folder found at ${base}`);
    const found = [];
    const walk = (dir, rel) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, [...rel, e.name]);
        else found.push({ file: p, rel, tag: e.name });
      }
    };
    walk(mroot, []);
    const entries = [];
    for (const f of found) {
      let man;
      try { man = JSON.parse(fs.readFileSync(f.file, 'utf8')); } catch { continue; }
      const layers = man.layers || [];
      const model = layers.find((l) => /image\.model$/.test(l.mediaType));
      if (!model) continue;
      const blob = (l) => path.join(base, 'blobs', l.digest.replace(':', '-'));
      const proj = layers.find((l) => /image\.projector$/.test(l.mediaType));
      const parts = f.rel.slice(1).filter((x, i, a) => !(x === 'library' && i === 0 && a.length > 1));
      entries.push({
        name: `${parts.join('/')}:${f.tag}`,
        path: blob(model),
        mmproj: proj ? blob(proj) : undefined,
        custom: layers.some((l) => /image\.system$/.test(l.mediaType)), // made with a baked-in system prompt
      });
    }
    entries.sort((a, b) => Number(a.custom) - Number(b.custom)); // plain base models first
    let added = 0;
    let skipped = 0;
    for (const e of entries) {
      if (!fs.existsSync(e.path) || registry().some((m) => m.path === e.path)) { skipped++; continue; }
      addModel({ name: e.name, path: e.path, mmproj: e.mmproj && fs.existsSync(e.mmproj) ? e.mmproj : undefined, source: 'ollama' });
      added++;
    }
    return { added, skipped, folder: base };
  }

  /* ---------- engine install ---------- */
  // The engine ships inside Ciel (resources/engine). Layout, written by scripts/fetch-engine.js:
  //   engine/bundled.json  { tag, backends: { cuda: "cuda/llama-server.exe", vulkan: ..., cpu: ... } }
  const bundledRoot = () =>
    app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(app.getAppPath(), 'engine');

  function bundled() {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(bundledRoot(), 'bundled.json'), 'utf8'));
      const exes = {};
      for (const [b, rel] of Object.entries(j.backends || {})) {
        const exe = path.join(bundledRoot(), rel);
        if (fs.existsSync(exe)) exes[b] = exe;
      }
      return { tag: j.tag || '', exes };
    } catch {
      return { tag: '', exes: {} };
    }
  }

  let nvidia = false;
  const nvidiaReady = hasNvidia().then((v) => (nvidia = v));

  // Backends that failed to start on this machine are skipped until the backend setting changes.
  function failedBackends() {
    const d = data();
    const pref = settings().backend || 'auto';
    if (d.engineFailedFor !== pref) { d.engineFailed = []; d.engineFailedFor = pref; }
    return (d.engineFailed ||= []);
  }

  // Which engine to run: your own llama-server.exe, else an updated copy you downloaded,
  // else the one built into Ciel (best backend first, skipping any that failed).
  function resolveEngine() {
    const custom = (settings().enginePath || '').trim();
    if (custom && fs.existsSync(custom)) return { exe: custom, backend: 'custom', tag: '', source: 'custom' };
    try {
      const cur = JSON.parse(fs.readFileSync(path.join(root(), 'current.json'), 'utf8'));
      if (fs.existsSync(cur.exe)) return { exe: cur.exe, backend: cur.backend, tag: cur.tag, source: 'downloaded' };
    } catch {}
    const b = bundled();
    const pref = settings().backend || 'auto';
    const order =
      pref === 'cpu' ? ['cpu'] :
      pref === 'vulkan' ? ['vulkan', 'cpu'] :
      pref === 'cuda' || nvidia ? ['cuda', 'vulkan', 'cpu'] : ['vulkan', 'cpu'];
    const failed = failedBackends();
    for (const bk of order) {
      if (b.exes[bk] && !failed.includes(bk)) return { exe: b.exes[bk], backend: bk, tag: b.tag, source: 'bundled' };
    }
    return null;
  }

  const exePath = () => resolveEngine()?.exe || null;

  function status() {
    const eng = resolveEngine();
    return {
      installed: !!eng,
      source: eng?.source || '',
      custom: eng?.source === 'custom',
      tag: eng?.tag || '',
      backend: eng?.backend || '',
      exe: eng?.exe || '',
      bundled: Object.keys(bundled().exes),
      running: srv ? { name: srv.name, ctx: srv.ctx, backend: srv.backend } : null,
      modelsDir: modelsDir(),
    };
  }

  const backendError = (msg) => Object.assign(new Error(msg), { backendFailed: true });
  const rethrowAbort = (e) => { if (e.name === 'AbortError') throw e; };

  async function installBackend(rel, backend, emit, signal) {
    let want = pickAssets(rel.assets, backend);
    if (!want) want = await guessAssets(rel.tag, backend, signal);
    if (!want?.length) throw backendError(`No ${backend} build was found in llama.cpp release ${rel.tag}.`);

    await stopServer();
    const dest = path.join(root(), `${rel.tag}-${backend}`);
    fs.rmSync(dest, { recursive: true, force: true }); // fresh folder, never mix builds
    const tmp = path.join(root(), 'downloads');
    fs.mkdirSync(tmp, { recursive: true });
    for (const a of want) {
      const zip = path.join(tmp, a.name);
      await downloadFile(a.url, zip, emit, signal, `Downloading ${a.name}`);
      emit({ status: `Unpacking ${a.name}…` });
      await extractZip(zip, dest);
      fs.unlinkSync(zip);
    }
    const exe = findFile(dest, 'llama-server.exe') || findFile(dest, 'llama-server');
    if (!exe) throw backendError('Unpacked the engine but could not find llama-server.exe.');

    emit({ status: `Testing the ${backend} engine…` });
    await new Promise((resolve, reject) =>
      execFile(exe, ['--version'], { cwd: path.dirname(exe), windowsHide: true, timeout: 20000 }, (err, so, se) =>
        err ? reject(backendError(`The ${backend} engine would not start: ${String(se || so || err.message).slice(-300)}`)) : resolve()
      )
    );
    fs.writeFileSync(path.join(root(), 'current.json'), JSON.stringify({ tag: rel.tag, backend, exe }));
    for (const d of fs.readdirSync(root(), { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== 'downloads' && path.join(root(), d.name) !== dest) {
        try { fs.rmSync(path.join(root(), d.name), { recursive: true, force: true }); } catch {}
      }
    }
  }

  // Installs the engine. With "auto" it picks the GPU backend and falls back (CUDA -> Vulkan -> CPU)
  // if a build does not run on this machine. Returns the backend that ended up working.
  async function installEngine(args, emit, signal) {
    emit({ status: 'Checking the latest llama.cpp release…' });
    const rel = await resolveRelease(signal);

    const chosen = args.backend || settings().backend || 'auto';
    let first = chosen;
    if (chosen === 'auto') first = (await hasNvidia()) ? 'cuda' : 'vulkan';
    const chain = chosen === 'auto' ? [first, ...['vulkan', 'cpu'].filter((b) => b !== first)] : [first];

    let last = null;
    for (const b of chain) {
      try {
        await installBackend(rel, b, emit, signal);
        return b;
      } catch (e) {
        rethrowAbort(e);
        if (!e.backendFailed) throw e; // network/disk problems are not fixed by another backend
        last = e;
        emit({ status: `${b} did not work (${e.message.split('\n')[0]}). Trying another backend…` });
      }
    }
    throw last;
  }

  /* ---------- Hugging Face ---------- */
  async function hfSearch(q) {
    const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}&filter=gguf&sort=downloads&direction=-1&limit=25`;
    const r = await fetch(url, { headers: UA });
    if (!r.ok) throw new Error(`Hugging Face search failed (HTTP ${r.status}).`);
    return (await r.json()).map((m) => ({ id: m.id, downloads: m.downloads, likes: m.likes }));
  }

  async function hfFiles(repo) {
    const r = await fetch(`https://huggingface.co/api/models/${repo}/tree/main`, { headers: UA });
    if (!r.ok) throw new Error(`Could not list files for ${repo} (HTTP ${r.status}).`);
    return (await r.json())
      .filter((f) => f.type === 'file' && /\.gguf$/i.test(f.path))
      .map((f) => ({
        file: f.path,
        size: f.lfs?.size ?? f.size ?? 0,
        quant: quantOf(f.path),
        mmproj: /mmproj/i.test(f.path),
        split: /-\d{5}-of-\d{5}/.test(f.path),
      }));
  }

  async function downloadModel({ repo, file }, emit, signal) {
    const dest = path.join(modelsDir(), repo.replace('/', '__'), path.basename(file));
    const url = `https://huggingface.co/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}`;
    await downloadFile(url, dest, emit, signal, `Downloading ${path.basename(file)}`);
    if (/mmproj/i.test(file)) {
      (data().engineMmproj ||= {})[repo] = dest;
      for (const m of registry()) if (m.repo === repo) m.mmproj = dest;
      persist();
      return null;
    }
    return addModel({ name: path.basename(file, '.gguf'), path: dest, repo, source: 'download' }).name;
  }

  // Browsable list of GGUF repositories (search/sort are done by Hugging Face).
  async function hfList({ q = '', sort = 'downloads', limit = 100 } = {}) {
    const sorts = ['downloads', 'likes', 'lastModified', 'trendingScore', 'createdAt'];
    const mk = (srt, expand) => {
      const p = new URLSearchParams();
      if (String(q).trim()) p.set('search', String(q).trim());
      p.set('filter', 'gguf');
      p.set('sort', srt);
      p.set('direction', '-1');
      p.set('limit', String(Math.min(300, Math.max(10, +limit || 100))));
      const extra = expand
        ? ['downloads', 'likes', 'lastModified', 'tags', 'pipeline_tag', 'gguf'].map((f) => `&expand[]=${f}`).join('')
        : '';
      return `https://huggingface.co/api/models?${p}${extra}`;
    };
    const srt = sorts.includes(sort) ? sort : 'downloads';
    let r = null;
    // richest request first, then simpler ones if Hugging Face rejects a parameter
    for (const url of [mk(srt, true), mk(srt, false), mk('downloads', false)]) {
      r = await fetch(url, { headers: UA });
      if (r.ok) break;
    }
    if (!r.ok) throw new Error(`Hugging Face request failed (HTTP ${r.status}).`);
    return (await r.json()).map((m) => ({
      id: m.id || m.modelId,
      downloads: m.downloads || 0,
      likes: m.likes || 0,
      updated: m.lastModified || m.createdAt || '',
      tags: m.tags || [],
      pipeline: m.pipeline_tag || '',
      gguf: m.gguf ? { total: m.gguf.total, arch: m.gguf.architecture, ctx: m.gguf.context_length } : null,
    }));
  }

  // Hardware summary used by the "can it run?" check.
  async function specs() {
    const cpus = os.cpus();
    let gpu = await new Promise((resolve) =>
      execFile(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: 4000 },
        (err, out) => {
          if (err) return resolve(null);
          const [name, total, driver] = out.trim().split('\n')[0].split(',').map((s) => s.trim());
          resolve({ name, vendor: 'NVIDIA', vramTotal: parseFloat(total) * 1048576, driver });
        }
      )
    );
    if (!gpu && process.platform === 'win32') {
      gpu = await new Promise((resolve) =>
        execFile(
          'powershell',
          ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name'],
          { windowsHide: true, timeout: 8000 },
          (err, out) => resolve(err || !String(out).trim() ? null : { name: String(out).trim(), vendor: '', vramTotal: 0 })
        )
      );
    }
    return {
      gpu,
      ramTotal: os.totalmem(),
      ramFree: os.freemem(),
      cpuName: cpus[0]?.model?.trim() || '',
      cpuThreads: cpus.length,
      defaultModelsDir: path.join(app.getPath('userData'), 'models'),
    };
  }

  function diskFree(dir) {
    let d = dir || modelsDir();
    while (d && !fs.existsSync(d)) {
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    try {
      const s = fs.statfsSync(d);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, at: d };
    } catch {
      return { free: 0, total: 0, at: d };
    }
  }

  async function pickFolder() {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  }

  /* ---------- one-click setup ---------- */
  // Small copies of the "can it run?" rules in src/fit.js (kept in sync by a test).
  const GBYTES = 1073741824;
  const paramsFromName = (name = '') => {
    const m = String(name).replace(/^.*\//, '').match(/(?:^|[-_.\s])E?(\d+(?:\.\d+)?)([BM])(?=[-_.\s]|$)/i);
    if (!m) return null;
    return m[2].toUpperCase() === 'M' ? parseFloat(m[1]) / 1000 : parseFloat(m[1]);
  };
  function fitLevel(sizeBytes, paramsB, ctx, kv, sp) {
    const kvf = { f16: 1, q8_0: 0.53, q4_0: 0.28 }[kv] ?? 1;
    const p = paramsB || Math.max(0.3, sizeBytes / 0.606e9);
    const need = sizeBytes + 0.03 * 1048576 * p * kvf * ctx + 0.3 * GBYTES;
    const vram = Math.max(0, (sp.vramTotal || 0) - 0.3 * GBYTES);
    const ram = Math.max(0, (sp.ramTotal || 0) - 4 * GBYTES);
    if (vram >= need) return 'gpu';
    if (vram >= GBYTES && need <= vram + ram) return 'partial';
    if (vram < GBYTES && need <= ram) return 'cpu';
    return 'no';
  }
  function pickQuant(files, paramsB, ctx, kv, sp) {
    const ok = files.filter((f) => !f.mmproj && !f.split && f.size);
    const level = (f) => fitLevel(f.size, paramsB, ctx, kv, sp);
    const quality = (f) => /^(IQ?[4-8]|Q[4-8]|BF16|F16)/i.test(f.quant || '');
    const gpu = ok.filter((f) => level(f) === 'gpu' && quality(f)).sort((a, b) => b.size - a.size);
    if (gpu.length) return gpu[0].file;
    const runs = ok.filter((f) => level(f) !== 'no');
    const q4 = runs.find((f) => /^Q4_K_M$/i.test(f.quant || ''));
    if (q4) return q4.file;
    runs.sort((a, b) => a.size - b.size);
    return runs[0]?.file || null;
  }

  // A small, popular model with a quant that fits this PC's memory.
  async function chooseDefault(sp, emit) {
    const ctx = ctxDefault();
    const kv = settings().kvCache || 'f16';
    // 10% headroom: an automatic pick should clearly fit, not just barely
    const hw = { vramTotal: (sp.gpu?.vramTotal || 0) * 0.9, ramTotal: sp.ramTotal };
    for (const q of ['qwen3.5 4b', 'qwen3 4b', 'llama 3.2 3b instruct', 'gemma 3 4b']) {
      let list;
      try { list = await hfList({ q, sort: 'downloads', limit: 40 }); } catch { continue; }
      for (const m of list.slice(0, 8)) {
        const p = paramsFromName(m.id);
        if (!p || p < 1 || p > 9) continue;
        let files;
        try { files = await hfFiles(m.id); } catch { continue; }
        const file = pickQuant(files, p, ctx, kv, hw);
        if (file) {
          emit({ status: `Chose ${m.id} (${file})` });
          return { repo: m.id, file };
        }
      }
    }
    return null;
  }

  // Engine + a model + a real test load, in one go. Emits { step, steps, status, completed, total }
  // and finally { result: { model } }.
  async function setup(args, emit, signal) {
    const steps = 3;
    const at = (step) => (p) => emit({ ...p, step, steps });
    const cancelled = () => {
      if (signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    };
    const sp = await specs();

    // 1. the engine
    if (!resolveEngine()) await installEngine({ backend: args.backend }, at(1), signal); // only when nothing is bundled
    else at(1)({ status: 'Engine is ready.' });

    // 2. a model: yours if you have any (including Ollama's), otherwise one that fits this PC
    cancelled();
    at(2)({ status: 'Looking for models you already have…' });
    if (!registry().length) { try { importOllama(); } catch {} }
    const fromDownload = async () => {
      at(2)({ status: 'Choosing a model that fits this PC…' });
      const pick = await chooseDefault(sp, at(2));
      if (!pick) throw new Error('Could not find a suitable model on Hugging Face. Add one from the Model Hub.');
      return downloadModel(pick, at(2), signal);
    };
    const candidates = registry().filter((m) => fs.existsSync(m.path)).map((m) => m.name);
    let downloaded = false;
    if (!candidates.length) { candidates.push(await fromDownload()); downloaded = true; }

    // 3. really load it; switch backend or model if that fails
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      cancelled();
      const name = candidates[i];
      at(3)({ status: `Loading ${name} to test it…` });
      try {
        await ensureServer(name, ctxDefault());
      } catch (e) {
        lastErr = e;
        const cur = resolveEngine(); // built-in backends already fall back by themselves; downloaded ones need a re-install
        if (cur?.source === 'downloaded' && cur.backend !== 'cpu' && backendProblem(e)) {
          const next = cur.backend === 'cuda' ? 'vulkan' : 'cpu';
          at(3)({ status: `The ${cur.backend} engine did not work with your GPU. Switching to ${next}…` });
          await installEngine({ backend: next }, at(3), signal);
          i--; // test the same model again
          continue;
        }
        at(3)({ status: `${name} could not be loaded. Trying another…` });
        if (i === candidates.length - 1 && !downloaded) {
          downloaded = true;
          candidates.push(await fromDownload());
        }
        continue;
      }
      scheduleIdle(settings().keepAlive);
      emit({ step: 3, steps, status: 'Ready', result: { model: name } });
      return;
    }
    throw lastErr || new Error('Setup could not load a model.');
  }

  /* ---------- server lifecycle ---------- */
  let srv = null; // { proc, port, name, ctx, kv, ngl, log(), timer }
  let queue = Promise.resolve();

  async function stopServer() {
    const s = srv;
    if (!s) return;
    srv = null;
    clearTimeout(s.timer);
    if (s.proc.exitCode === null) {
      s.proc.kill();
      await Promise.race([new Promise((r) => s.proc.once('exit', r)), sleep(4000)]);
    }
  }

  async function waitReady(s) {
    const t0 = Date.now();
    for (;;) {
      if (s.proc.exitCode !== null || s.failed) {
        const tail = s.log().trim().split('\n').slice(-6).join('\n');
        throw new Error(`The engine stopped while loading the model.\n${tail}`);
      }
      try {
        const r = await fetch(`http://127.0.0.1:${s.port}/health`);
        if (r.ok) return;
      } catch {}
      if (Date.now() - t0 > 240000) throw new Error('Loading the model took too long.');
      await sleep(400);
    }
  }

  // Startup failures that another backend (CUDA -> Vulkan -> CPU) could fix.
  const backendProblem = (e) =>
    /cuda|vulkan|ggml_backend|driver|device|\.dll/i.test(e.message) || /loading the model\.\s*$/.test(e.message);

  async function launch(eng, m, ctx) {
    const s = settings();
    const ngl = String(s.gpuLayers ?? 99);
    const kv = s.kvCache || 'f16';
    const port = await getPort();
    const args = [
      '-m', m.path, '--host', '127.0.0.1', '--port', String(port),
      '-c', String(ctx), '-ngl', ngl, '-np', '1', '--jinja', '--reasoning-format', 'deepseek',
    ];
    if (m.mmproj && fs.existsSync(m.mmproj)) args.push('--mmproj', m.mmproj);
    if (kv !== 'f16') args.push('-ctk', kv, '-ctv', kv);

    const proc = spawn(eng.exe, args, { cwd: path.dirname(eng.exe), windowsHide: true });
    let log = '';
    const onData = (d) => { log = (log + d).slice(-4000); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    const cur = { proc, port, name: m.name, ctx, kv, ngl, backend: eng.backend, log: () => log, timer: null, failed: false };
    proc.on('error', (e) => { log += `\n${e.message}`; cur.failed = true; });
    srv = cur;
    proc.on('exit', () => { if (srv === cur) srv = null; });
    await waitReady(cur);
    return cur;
  }

  async function startInner(name, ctx) {
    await nvidiaReady;
    const m = registry().find((x) => x.name === name);
    if (!m) throw new Error(`Model "${name}" was not found. Add it in Models.`);
    if (!fs.existsSync(m.path)) throw new Error(`The file for "${name}" is missing: ${m.path}`);

    const s = settings();
    const ngl = String(s.gpuLayers ?? 99);
    const kv = s.kvCache || 'f16';
    const want = resolveEngine();
    if (!want) throw new Error('The engine is not installed. Open Models and set it up.');
    if (srv && srv.proc.exitCode === null && srv.name === name && srv.ctx === ctx && srv.kv === kv && srv.ngl === ngl && srv.backend === want.backend) {
      return srv;
    }
    await stopServer();

    let lastErr = null;
    for (;;) {
      const eng = resolveEngine();
      if (!eng) {
        data().engineFailed = []; // every built-in backend failed: retry them all next time
        persist();
        throw lastErr || new Error('The engine could not be started.');
      }
      try {
        return await launch(eng, m, ctx);
      } catch (e) {
        lastErr = e;
        if (eng.source === 'bundled' && backendProblem(e)) {
          failedBackends().push(eng.backend); // remember it, and try the next built-in backend
          persist();
          continue;
        }
        throw e;
      }
    }
  }

  // Serialised so two callers never start the engine at the same time.
  const ensureServer = (name, ctx) => (queue = queue.then(() => startInner(name, ctx), () => startInner(name, ctx)));

  const clearIdle = () => { if (srv) clearTimeout(srv.timer); };
  function scheduleIdle(keepAlive) {
    if (!srv) return;
    clearTimeout(srv.timer);
    const ms = parseKeepAlive(keepAlive);
    if (ms === Infinity) return;
    const s = srv;
    s.timer = setTimeout(() => { if (srv === s) stopServer(); }, ms);
  }

  /* ---------- chat ---------- */
  async function chat(body, send, signal) {
    const o = body.options || {};
    const s = await ensureServer(body.model, +o.num_ctx || ctxDefault());
    clearIdle();
    try {
      const req = {
        model: body.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: body.messages.map(toOpenAi),
        temperature: o.temperature,
        top_p: o.top_p,
        top_k: o.top_k,
        presence_penalty: o.presence_penalty,
        chat_template_kwargs: { enable_thinking: body.think !== false },
      };
      const t0 = Date.now();
      const res = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(req),
        signal,
      });
      if (!res.ok) {
        const t = await res.text();
        let msg = t;
        try { msg = JSON.parse(t).error?.message || t; } catch {}
        if (/mmproj|image input/i.test(msg)) {
          msg = 'This model has no vision file. Download its mmproj file from the model page on Hugging Face (Models → Hugging Face).';
        }
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let usage = null;
      let timings = null;
      let n = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (payload === '[DONE]') continue;
          let j;
          try { j = JSON.parse(payload); } catch { continue; }
          if (j.error) throw new Error(j.error.message || String(j.error));
          if (j.usage) usage = j.usage;
          if (j.timings) timings = j.timings;
          const d = j.choices?.[0]?.delta;
          if (!d) continue;
          if (d.reasoning_content) {
            n++;
            send({ message: { role: 'assistant', content: '', thinking: d.reasoning_content }, done: false });
          }
          if (d.content) {
            n++;
            send({ message: { role: 'assistant', content: d.content }, done: false });
          }
        }
      }
      const ms = timings?.predicted_ms ?? Date.now() - t0;
      send({
        done: true,
        message: { role: 'assistant', content: '' },
        eval_count: usage?.completion_tokens ?? timings?.predicted_n ?? n,
        eval_duration: ms * 1e6,
        prompt_eval_count: usage?.prompt_tokens ?? timings?.prompt_n,
      });
    } finally {
      scheduleIdle(body.keep_alive);
    }
  }

  /* ---------- entry points used by main.js ---------- */
  async function json(method, p, body) {
    const ok = (d) => ({ ok: true, status: 200, data: d, error: null });
    const bad = (error, status = 400) => ({ ok: false, status, data: null, error });
    try {
      switch (p) {
        case '/api/version':
          return exePath() ? ok({ version: 'built-in' }) : bad('The built-in engine is not installed.', 0);
        case '/api/tags':
          return ok({ models: registry().map(toTag) });
        case '/api/ps': {
          const m = srv && registry().find((x) => x.name === srv.name);
          return ok({ models: m ? [{ name: m.name, size: m.size, size_vram: m.size }] : [] });
        }
        case '/api/show': {
          const m = registry().find((x) => x.name === body?.model);
          if (!m) return bad('Model not found.', 404);
          return ok({
            capabilities: ['completion', ...(m.mmproj ? ['vision'] : [])],
            details: { family: 'gguf', format: 'gguf', parameter_size: paramsOf(m.name), quantization_level: quantOf(m.name) },
            parameters: `file ${m.path}${m.mmproj ? `\nvision file ${m.mmproj}` : ''}`,
          });
        }
        case '/api/delete':
          return ok({ removed: await removeModel({ name: body?.model }) });
        case '/api/generate':
          if (body?.keep_alive === 0 || body?.keep_alive === '0') {
            await stopServer();
          } else {
            await ensureServer(body.model, ctxDefault());
            scheduleIdle(body.keep_alive);
          }
          return ok({});
        default:
          return bad('This action is not available with the built-in engine.');
      }
    } catch (e) {
      return bad(String(e.message || e), 500);
    }
  }

  async function call(name, args = {}) {
    switch (name) {
      case 'status': return status();
      case 'models': return listModels();
      case 'pickModels': return pickModels();
      case 'importOllama': return importOllama();
      case 'removeModel': return removeModel(args);
      case 'load':
        await ensureServer(args.name, ctxDefault());
        scheduleIdle(settings().keepAlive);
        return true;
      case 'unload': await stopServer(); return true;
      case 'useBundled': {
        await stopServer();
        fs.rmSync(root(), { recursive: true, force: true }); // drop the downloaded update
        data().engineFailed = [];
        persist();
        return status();
      }
      case 'hfSearch': return hfSearch(args.q);
      case 'hfFiles': return hfFiles(args.repo);
      case 'hfList': return hfList(args);
      case 'specs': return specs();
      case 'diskFree': return diskFree(args.dir);
      case 'pickFolder': return pickFolder();
      case 'openModelsDir':
        fs.mkdirSync(modelsDir(), { recursive: true });
        await shell.openPath(modelsDir());
        return true;
      default: throw new Error('Unknown engine call: ' + name);
    }
  }

  async function task(name, args = {}, emit, signal) {
    if (name === 'install') return installEngine(args, emit, signal);
    if (name === 'download') { await downloadModel(args, emit, signal); return; }
    if (name === 'setup') return setup(args, emit, signal);
    throw new Error('Unknown task: ' + name);
  }

  const shutdown = () => { if (srv?.proc.exitCode === null) srv.proc.kill(); };

  return { json, chat, call, task, shutdown, exePath, _test: { parseKeepAlive, quantOf, paramsOf, pickQuant, fitLevel, paramsFromName, resolveEngine } };
};
