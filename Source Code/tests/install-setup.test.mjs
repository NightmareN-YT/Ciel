import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isWindows, writeFakeNvidiaSmi, writeBundledEngine } from './helpers/fake-engine.mjs';
import { installMock } from './helpers/mock-network.mjs';
import { makeEngine, launches } from './helpers/engine-harness.mjs';

const require = createRequire(import.meta.url);
const skip = isWindows ? 'needs shell-script test doubles (Linux/macOS)' : false;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ciel-inst-'));

// the build-step script reads these when it loads
process.env.CIEL_ENGINE_DIR = path.join(tmp, 'bundled-engine');
process.env.CIEL_CACHE_DIR = path.join(tmp, 'cache');
const { resolveRelease } = require('../electron/release.js');
const fetchEngine = require('../scripts/fetch-engine.js');

async function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}
// a PC with an NVIDIA GPU (a fake nvidia-smi), engine created inside so it sees it
async function onNvidiaPc(settings, opts, fn) {
  const bin = path.join(tmp, 'bin'); writeFakeNvidiaSmi(bin);
  const h = makeEngine(settings, opts);
  const log = path.join(h.root, 'launches.log');
  return withEnv({ PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_VRAM_TOTAL: '4096', FAKE_VRAM_FREE: '3500' }, async () => {
    const h2 = makeEngine(settings, opts); // created after PATH is set
    try { return await fn({ ...h2, log: path.join(h2.root, 'l.log') }); } finally { h2.eng.shutdown(); }
  });
}
const run = async (eng, name, args = {}) => {
  const events = [];
  await eng.task(name, args, (e) => events.push(e), new AbortController().signal);
  return events;
};

/* ---------- finding the right llama.cpp release ---------- */

test('picks the newest build release that has Windows files, never GitHub\'s "latest" (v1.1.1) or an empty one', { skip }, async () => {
  const net = installMock();
  try {
    const rel = await resolveRelease();
    assert.equal(rel.tag, 'b9999', 'skips v1.1.1 (no binaries) and b10000 (files not uploaded yet)');
    assert.ok(rel.assets.some((a) => /cuda-12\.4/.test(a.name)));
    assert.ok(!net.log.some((l) => l.includes('api.github.com')), 'the rate-limited API is never used when the web pages work');
    assert.ok(!net.log.some((l) => l.endsWith('/releases/latest')));
  } finally { net.restore(); }
});

test('falls back to the API when the release pages fail, and to guessed file names when listings fail too', { skip }, async () => {
  let net = installMock(undefined, { pageFail: true, apiLimited: false });
  try {
    assert.equal((await resolveRelease()).tag, 'b9999');
    assert.ok(net.log.some((l) => l.includes('api.github.com')));
  } finally { net.restore(); }

  net = installMock(undefined, { listFail: true, apiLimited: true, tags: ['v1.1.1', 'b9999'] });
  try {
    const rel = await resolveRelease();
    assert.equal(rel.tag, 'b9999');
    assert.deepEqual(rel.assets, [], 'no asset list: names are guessed at install time');
  } finally { net.restore(); }

  net = installMock(undefined, { pageFail: true, apiLimited: true });
  try { await assert.rejects(resolveRelease(), /Could not read the llama\.cpp release list/); } finally { net.restore(); }
});

/* ---------- the build step ---------- */

test('fetch-engine bundles every backend, merges the CUDA runtime, prunes extra tools, and is a no-op when done', { skip }, async () => {
  const net = installMock();
  const out = process.env.CIEL_ENGINE_DIR;
  try {
    const r = await fetchEngine.main([], { quiet: true });
    assert.equal(r.tag, 'b9999');
    assert.deepEqual(Object.keys(r.backends).sort(), ['cpu', 'cuda', 'vulkan']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'bundled.json'), 'utf8')).backends.cuda, 'cuda/llama-server');
    assert.ok(fs.existsSync(path.join(out, 'cuda', 'cudart64_12.dll')), 'CUDA runtime merged into the CUDA folder');
    assert.ok(!fs.existsSync(path.join(out, 'cuda', 'llama-cli.exe')) && !fs.existsSync(path.join(out, 'cpu', 'llama-bench.exe')), 'other tools pruned');
    assert.ok(!net.log.some((l) => l.includes('api.github.com')));

    net.log.length = 0;
    await fetchEngine.main([], { quiet: true });
    assert.ok(!net.log.some((l) => l.includes('/releases/download/')), 'second run downloads nothing');

    const slim = await fetchEngine.main(['--tag=b9999', '--force', '--backends=vulkan,cpu'], { quiet: true });
    assert.deepEqual(Object.keys(slim.backends), ['vulkan', 'cpu']);
    assert.ok(!fs.existsSync(path.join(out, 'cuda')), 'a backend you did not ask for is removed');
  } finally { net.restore(); }
});

/* ---------- one-click setup ---------- */

test('setup with the engine built in: CUDA fails on this GPU, Vulkan takes over, a fitting model is downloaded and loaded', { skip }, async () => {
  const net = installMock();
  try {
    const appDir = path.join(tmp, 'app1'); writeBundledEngine(appDir);
    await onNvidiaPc({ modelsDir: path.join(tmp, 'models1') }, { appDir }, async ({ eng, store }) => {
      const ev = await run(eng, 'setup');
      assert.ok(ev.some((e) => /Engine is ready/.test(e.status || '')));
      assert.ok(!net.log.some((l) => /releases\/download/.test(l)), 'the engine is not downloaded');
      assert.equal(ev.at(-1).result.model, 'Qwen3.5-4B-Q4_K_M', 'Q4_K_M is what fits a 4 GB card (not Q5)');
      assert.ok(ev.every((e) => e.step >= 1 && e.steps === 3));
      const st = await eng.call('status');
      assert.equal(st.running.name, 'Qwen3.5-4B-Q4_K_M');
      assert.equal(st.running.backend, 'vulkan');
      assert.deepEqual(store.engineFailed, ['cuda']);
      assert.ok(fs.existsSync(path.join(tmp, 'models1', 'unsloth__Qwen3.5-4B-GGUF', 'Qwen3.5-4B-Q4_K_M.gguf')));
    });
  } finally { net.restore(); }
});

test('setup with no built-in engine downloads one, and switches backend if the first does not work', { skip }, async () => {
  const net = installMock();
  try {
    await onNvidiaPc({ modelsDir: path.join(tmp, 'models2') }, { appDir: path.join(tmp, 'no-engine-here') }, async ({ eng, userData }) => {
      const ev = await run(eng, 'setup');
      assert.equal(ev.at(-1).result.model, 'Qwen3.5-4B-Q4_K_M');
      assert.ok(ev.some((e) => /Switching to vulkan/.test(e.status || '')));
      const cur = JSON.parse(fs.readFileSync(path.join(userData, 'engine', 'current.json'), 'utf8'));
      assert.equal(cur.backend, 'vulkan');
      assert.equal(cur.tag, 'b9999');
      assert.ok(!fs.readdirSync(path.join(userData, 'engine')).some((d) => d.includes('cuda')), 'the CUDA build was cleaned up');
    });
  } finally { net.restore(); }
});

test('setup skips a model that cannot be loaded and downloads a working one', { skip }, async () => {
  const net = installMock();
  try {
    const appDir = path.join(tmp, 'app3'); writeBundledEngine(appDir, ['vulkan', 'cpu']);
    const bad = path.join(tmp, 'bad-model.gguf'); fs.writeFileSync(bad, 'x');
    await onNvidiaPc({ modelsDir: path.join(tmp, 'models3'), backend: 'vulkan' }, { appDir, engineModels: [{ name: 'bad-model', path: bad }] }, async ({ eng }) => {
      const ev = await run(eng, 'setup');
      assert.ok(ev.some((e) => /bad-model could not be loaded/.test(e.status || '')));
      assert.equal(ev.at(-1).result.model, 'Qwen3.5-4B-Q4_K_M');
    });
  } finally { net.restore(); }
});

test('setup uses a model you already have and downloads nothing', { skip }, async () => {
  const net = installMock();
  try {
    const appDir = path.join(tmp, 'app4'); writeBundledEngine(appDir, ['vulkan', 'cpu']);
    const mine = path.join(tmp, 'Mine-7B-Q4_K_M.gguf'); fs.writeFileSync(mine, 'x');
    await onNvidiaPc({ modelsDir: path.join(tmp, 'models4'), backend: 'vulkan' }, { appDir, engineModels: [{ name: 'Mine-7B-Q4_K_M', path: mine }] }, async ({ eng }) => {
      const ev = await run(eng, 'setup');
      assert.equal(ev.at(-1).result.model, 'Mine-7B-Q4_K_M');
      assert.ok(!net.log.some((l) => l.includes('huggingface.co')), 'no Hugging Face traffic');
    });
  } finally { net.restore(); }
});

/* ---------- which built-in engine is used ---------- */

test('backend order: CUDA first on NVIDIA, remembered failures are skipped, the setting is respected, no NVIDIA means Vulkan', { skip }, async () => {
  const appDir = path.join(tmp, 'app5'); writeBundledEngine(appDir);
  const model = path.join(tmp, 'm5.gguf'); fs.writeFileSync(model, 'x');
  await onNvidiaPc({ modelsDir: path.join(tmp, 'models5') }, { appDir, engineModels: [{ name: 'm', path: model }] }, async ({ eng, store, root }) => {
    const log = path.join(root, 'launches.log'); process.env.FAKE_LOG = log;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal((await eng.call('status')).backend, 'cuda');
    await eng.call('load', { name: 'm' });
    assert.deepEqual(launches(log).map((l) => l.dir), ['cuda', 'vulkan']);
    assert.deepEqual(store.engineFailed, ['cuda']);
    await eng.call('unload'); await eng.call('load', { name: 'm' });
    assert.deepEqual(launches(log).map((l) => l.dir), ['cuda', 'vulkan', 'vulkan'], 'CUDA is not retried');
    store.settings.backend = 'cuda'; await eng.call('unload'); await eng.call('load', { name: 'm' });
    assert.deepEqual(launches(log).slice(-2).map((l) => l.dir), ['cuda', 'vulkan'], 'changing the setting retries it');
    store.settings.backend = 'cpu'; await eng.call('unload'); await eng.call('load', { name: 'm' });
    assert.equal(launches(log).at(-1).dir, 'cpu');
  });

  // no NVIDIA card: CUDA is never tried
  const h = makeEngine({ modelsDir: path.join(tmp, 'models5b') }, { appDir, engineModels: [{ name: 'm', path: model }] });
  const log = path.join(h.root, 'launches.log');
  const noGpuBin = path.join(h.root, 'empty'); fs.mkdirSync(noGpuBin);
  await withEnv({ PATH: `${noGpuBin}:${path.dirname(process.execPath)}:/usr/bin:/bin`, FAKE_LOG: log }, async () => {
    const e2 = makeEngine({ modelsDir: path.join(tmp, 'models5b') }, { appDir, engineModels: [{ name: 'm', path: model }] });
    await new Promise((r) => setTimeout(r, 200));
    await e2.eng.call('load', { name: 'm' });
    assert.deepEqual(launches(log).map((l) => l.dir), ['vulkan']);
    e2.eng.shutdown();
  });
});

test('an updated engine you downloaded beats the built-in one; your own llama-server beats both; reverting works', { skip }, async () => {
  const appDir = path.join(tmp, 'app6'); writeBundledEngine(appDir);
  const h = makeEngine({ backend: 'vulkan' }, { appDir });
  const dl = path.join(h.userData, 'engine'); fs.mkdirSync(path.join(dl, 'bNEW-vulkan'), { recursive: true });
  const exe = path.join(dl, 'bNEW-vulkan', 'llama-server'); fs.writeFileSync(exe, 'x', { mode: 0o755 });
  fs.writeFileSync(path.join(dl, 'current.json'), JSON.stringify({ tag: 'bNEW', backend: 'vulkan', exe }));
  assert.equal((await h.eng.call('status')).source, 'downloaded');
  h.store.settings.enginePath = path.join(appDir, 'engine', 'cpu', 'llama-server');
  assert.equal((await h.eng.call('status')).source, 'custom');
  h.store.settings.enginePath = '';
  const st = await h.eng.call('useBundled');
  assert.equal(st.source, 'bundled');
  assert.ok(!fs.existsSync(path.join(dl, 'current.json')));
});
