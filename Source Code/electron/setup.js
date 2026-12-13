'use strict';
// One-click setup: engine + a model + a real test load.
const fs = require('fs');
const { GB } = require('./util');

// Small copies of the "can it run?" rules in src/fit.js (a test keeps them in sync).
const paramsFromName = (name = '') => {
  const m = String(name).replace(/^.*\//, '').match(/(?:^|[-_.\s])E?(\d+(?:\.\d+)?)([BM])(?=[-_.\s]|$)/i);
  if (!m) return null;
  return m[2].toUpperCase() === 'M' ? parseFloat(m[1]) / 1000 : parseFloat(m[1]);
};

function fitLevel(sizeBytes, paramsB, ctx, kv, sp) {
  const kvf = { f16: 1, q8_0: 0.53, q4_0: 0.28 }[kv] ?? 1;
  const p = paramsB || Math.max(0.3, sizeBytes / 0.606e9);
  const need = sizeBytes + 0.03 * 1048576 * p * kvf * ctx + 0.3 * GB;
  const vram = Math.max(0, (sp.vramTotal || 0) - 0.3 * GB);
  const ram = Math.max(0, (sp.ramTotal || 0) - 4 * GB);
  if (vram >= need) return 'gpu';
  if (vram >= GB && need <= vram + ram) return 'partial';
  if (vram < GB && need <= ram) return 'cpu';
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

module.exports = function createSetup(env, { models, hf, runtime, installer, system }) {
  const { settings, ctxDefault } = env;

  // A small, popular model with a quant that fits this PC's memory.
  async function chooseDefault(sp, emit) {
    const ctx = ctxDefault();
    const kv = settings().kvCache || 'f16';
    // 10% headroom: an automatic pick should clearly fit, not just barely
    const hw = { vramTotal: (sp.gpu?.vramTotal || 0) * 0.9, ramTotal: sp.ramTotal };
    for (const q of ['qwen3.5 4b', 'qwen3 4b', 'llama 3.2 3b instruct', 'gemma 3 4b']) {
      let list;
      try { list = await hf.list({ q, sort: 'downloads', limit: 40 }); } catch { continue; }
      for (const m of list.slice(0, 8)) {
        const p = paramsFromName(m.id);
        if (!p || p < 1 || p > 9) continue;
        let files;
        try { files = await hf.files(m.id); } catch { continue; }
        const file = pickQuant(files, p, ctx, kv, hw);
        if (file) {
          emit({ status: `Chose ${m.id} (${file})` });
          return { repo: m.id, file };
        }
      }
    }
    return null;
  }

  // Emits { step, steps, status, completed, total } and finally { result: { model } }.
  async function setup(args, emit, signal) {
    const steps = 3;
    const at = (step) => (p) => emit({ ...p, step, steps });
    const cancelled = () => {
      if (signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    };
    const sp = await system.specs();

    // 1. the engine
    if (!runtime.resolveEngine()) await installer.installEngine({ backend: args.backend }, at(1), signal); // only when nothing is bundled
    else at(1)({ status: 'Engine is ready.' });

    // 2. a model: yours if you have any, otherwise one that fits this PC
    cancelled();
    at(2)({ status: 'Looking for models you already have…' });
    const fromDownload = async () => {
      at(2)({ status: 'Choosing a model that fits this PC…' });
      const pick = await chooseDefault(sp, at(2));
      if (!pick) throw new Error('Could not find a suitable model on Hugging Face. Add one from Models → Browse and download.');
      return hf.download(pick, at(2), signal);
    };
    const candidates = models.registry().filter((m) => fs.existsSync(m.path)).map((m) => m.name);
    let downloaded = false;
    if (!candidates.length) { candidates.push(await fromDownload()); downloaded = true; }

    // 3. really load it; switch backend or model if that fails
    let lastErr = null;
    for (let i = 0; i < candidates.length; i++) {
      cancelled();
      const name = candidates[i];
      at(3)({ status: `Loading ${name} to test it…` });
      try {
        await runtime.ensure(name, ctxDefault());
      } catch (e) {
        lastErr = e;
        const cur = runtime.resolveEngine(); // built-in backends already fall back by themselves; downloaded ones need a re-install
        if (cur?.source === 'downloaded' && cur.backend !== 'cpu' && runtime.backendProblem(e)) {
          const next = cur.backend === 'cuda' ? 'vulkan' : 'cpu';
          at(3)({ status: `The ${cur.backend} engine did not work with your GPU. Switching to ${next}…` });
          await installer.installEngine({ backend: next }, at(3), signal);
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
      runtime.scheduleIdle(settings().keepAlive);
      emit({ step: 3, steps, status: 'Ready', result: { model: name } });
      return;
    }
    throw lastErr || new Error('Setup could not load a model.');
  }

  return { setup };
};

// pure rules, also used directly by tests
module.exports.pickQuant = pickQuant;
module.exports.fitLevel = fitLevel;
module.exports.paramsFromName = paramsFromName;
