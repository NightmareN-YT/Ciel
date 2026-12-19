'use strict';
// Which engine build to use, and the llama-server process that runs the loaded model.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { GB, sleep, safeSize, parseKeepAlive, getPort, hasNvidia } = require('./util');
const { ggufInfo } = require('./gguf');
const { planLayers } = require('./layers');

// Out-of-memory is a model/size problem, not a broken backend.
const isOom = (e) => /out of memory|failed to allocate|cudaMalloc|OutOfDeviceMemory|insufficient memory/i.test(e.message);
// Startup failures that another backend (CUDA -> Vulkan -> CPU) could fix.
const backendProblem = (e) =>
  !isOom(e) && (/cuda|vulkan|ggml_backend|driver|device|\.dll/i.test(e.message) || /loading the model\.\s*$/.test(e.message));

module.exports = function createRuntime(env, models, system) {
  const { data, persist, settings, root, bundledRoot, modelsDir, ctxDefault } = env;
  let srv = null; // { proc, port, name, ctx, kv, pref, backend, plan, log(), timer, failed }
  let queue = Promise.resolve();

  /* ---------- which engine ---------- */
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

  // Your own llama-server.exe, else an updated copy you downloaded, else the one built into Ciel
  // (best backend first, skipping any that failed).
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
      running: srv ? { name: srv.name, ctx: srv.ctx, backend: srv.backend, layers: srv.plan } : null,
      modelsDir: modelsDir(),
    };
  }

  /* ---------- GPU layers ---------- */
  // "Auto": measure the free VRAM now and put as many layers on the GPU as fit, together with the
  // context memory (KV cache) for those layers. A number in Settings overrides this.
  async function gpuPlan(m, ctx, kv, eng, shrink = 1) {
    const pref = settings().gpuLayers ?? 'auto';
    if (String(pref) !== 'auto' && /^\d+$/.test(String(pref))) return { ngl: +pref, mode: 'manual' };
    if (eng.backend === 'cpu') return { ngl: 0, mode: 'auto', layersOnGpu: 0, totalLayers: 0, full: false, cpu: true };

    const manualGb = +settings().vramGB;
    let vram = null;
    if (manualGb > 0) vram = manualGb * GB - 0.3 * GB;
    else {
      const mem = await system.gpuMemory();
      if (mem) vram = mem.free - Math.max(0.25 * GB, 0.05 * mem.total);
    }
    const unknown = { ngl: 99, mode: 'auto', unknown: true }; // GPU memory can't be read: try everything on the GPU
    if (!vram || vram <= 0) return unknown;
    let info;
    try { info = ggufInfo(m.path); } catch { return unknown; }
    if (!info.layers) return unknown;
    const mmprojBytes = m.mmproj && fs.existsSync(m.mmproj) ? safeSize(m.mmproj) : 0;
    return { mode: 'auto', ...planLayers({ info, ctx, kv, vramBytes: vram * shrink, mmprojBytes }) };
  }

  // The largest context that keeps the whole model on the GPU, and what the model was trained for.
  // Used by Settings → "Auto-fit" and "Model max". Longer than trained still runs, but quality drops.
  async function ctxSuggest(name) {
    const m = models.find(name);
    if (!m) throw new Error(`Model "${name}" was not found.`);
    let info = null;
    try { info = ggufInfo(m.path); } catch {}
    const trained = info?.ctxTrain || 0;
    const kv = settings().kvCache || 'f16';
    let vram = null;
    const manualGb = +settings().vramGB;
    if (manualGb > 0) vram = manualGb * GB - 0.3 * GB;
    else {
      const mem = await system.gpuMemory();
      if (mem) vram = mem.total - Math.max(0.4 * GB, 0.06 * mem.total);
    }
    if (!info?.layers || !vram || vram <= 0) {
      return { trained, fit: 0, recommended: Math.min(trained || 8192, 8192), known: false, vramGB: 0 };
    }
    const mmprojBytes = m.mmproj && fs.existsSync(m.mmproj) ? safeSize(m.mmproj) : 0;
    const full = (ctx) => planLayers({ info, ctx, kv, vramBytes: vram, mmprojBytes }).full;
    const top = Math.min(trained || 131072, 4194304);
    if (!full(2048)) return { trained, fit: 0, recommended: Math.min(trained || 4096, 4096), known: true, partial: true, vramGB: Math.round(vram / GB * 10) / 10 };
    let lo = 2048;
    let hi = top;
    if (full(hi)) lo = hi;
    while (hi - lo > 1024) {
      const mid = Math.floor((lo + hi) / 2 / 1024) * 1024;
      if (mid <= lo) break;
      if (full(mid)) lo = mid; else hi = mid;
    }
    const fit = Math.floor(lo / 1024) * 1024;
    return { trained, fit, recommended: trained ? Math.min(fit, trained) : fit, known: true, vramGB: Math.round(vram / GB * 10) / 10 };
  }

  /* ---------- the server process ---------- */
  async function stop() {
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

  async function launch(eng, m, ctx, kv, plan) {
    const port = await getPort();
    const args = [
      '-m', m.path, '--host', '127.0.0.1', '--port', String(port),
      '-c', String(ctx), '-ngl', String(plan.ngl), '-np', '1', '--jinja', '--reasoning-format', 'deepseek',
    ];
    if (m.mmproj && fs.existsSync(m.mmproj)) args.push('--mmproj', m.mmproj);
    if (kv !== 'f16') args.push('-ctk', kv, '-ctv', kv);

    const proc = spawn(eng.exe, args, { cwd: path.dirname(eng.exe), windowsHide: true });
    let log = '';
    const onData = (d) => { log = (log + d).slice(-4000); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    const cur = {
      proc, port, name: m.name, ctx, kv, plan, backend: eng.backend,
      pref: String(settings().gpuLayers ?? 'auto'), log: () => log, timer: null, failed: false,
    };
    proc.on('error', (e) => { log += `\n${e.message}`; cur.failed = true; });
    srv = cur;
    proc.on('exit', () => { if (srv === cur) srv = null; });
    await waitReady(cur);
    return cur;
  }

  // In auto mode, if the GPU runs out of memory anyway, retry with 15% less each time.
  async function launchPlanned(eng, m, ctx, kv) {
    for (let attempt = 0; ; attempt++) {
      const plan = await gpuPlan(m, ctx, kv, eng, 0.85 ** attempt);
      try {
        return await launch(eng, m, ctx, kv, plan);
      } catch (e) {
        if (plan.mode === 'auto' && !plan.unknown && !plan.cpu && attempt < 2 && isOom(e)) continue;
        throw e;
      }
    }
  }

  async function start(name, ctx) {
    await nvidiaReady;
    const m = models.find(name);
    if (!m) throw new Error(`Model "${name}" was not found. Add it in Models.`);
    if (!fs.existsSync(m.path)) throw new Error(`The file for "${name}" is missing: ${m.path}`);

    const kv = settings().kvCache || 'f16';
    const pref = String(settings().gpuLayers ?? 'auto');
    const want = resolveEngine();
    if (!want) throw new Error('The engine is not installed. Open Models and set it up.');
    if (srv && srv.proc.exitCode === null && srv.name === name && srv.ctx === ctx && srv.kv === kv && srv.pref === pref && srv.backend === want.backend) {
      return srv;
    }
    await stop(); // frees its VRAM, so the "auto" measurement below sees the real free memory

    let lastErr = null;
    for (;;) {
      const eng = resolveEngine();
      if (!eng) {
        data().engineFailed = []; // every built-in backend failed: retry them all next time
        persist();
        throw lastErr || new Error('The engine could not be started.');
      }
      try {
        return await launchPlanned(eng, m, ctx, kv);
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

  // One request at a time uses the loaded model: Ciel's own chat and the local API take turns, so
  // neither one can unload or switch the model while the other is still generating.
  let lockTail = Promise.resolve();
  function exclusive(fn, signal) {
    const run = lockTail.then(() => {
      if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      return fn();
    });
    lockTail = run.then(() => {}, () => {});
    return run;
  }

  // The engine for the embedding server: the CPU build when Ciel has one (it keeps the GPU free).
  function embedEngine() {
    const eng = resolveEngine();
    if (eng?.source === 'bundled') {
      const cpu = bundled().exes.cpu;
      if (cpu) return { ...eng, exe: cpu, backend: 'cpu' };
    }
    return eng;
  }

  // Serialised so two callers never start the engine at the same time.
  const ensure = (name, ctx = ctxDefault()) => (queue = queue.then(() => start(name, ctx), () => start(name, ctx)));

  const clearIdle = () => { if (srv) clearTimeout(srv.timer); };
  function scheduleIdle(keepAlive) {
    if (!srv) return;
    clearTimeout(srv.timer);
    const ms = parseKeepAlive(keepAlive);
    if (ms === Infinity) return;
    const s = srv;
    s.timer = setTimeout(() => { if (srv === s) stop(); }, ms);
    s.timer.unref?.(); // an idle timer must never keep the app (or a test) alive
  }

  const shutdown = () => {
    if (!srv) return;
    clearTimeout(srv.timer);
    if (srv.proc.exitCode === null) srv.proc.kill();
  };

  return {
    resolveEngine, exePath: () => resolveEngine()?.exe || null, status, failedBackends,
    ensure, stop, scheduleIdle, clearIdle, shutdown, current: () => srv, exclusive, embedEngine, ctxSuggest,
    backendProblem, isOom, gpuPlan,
  };
};
