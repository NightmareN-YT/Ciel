import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { isWindows, writeFakeEngine, writeFakeNvidiaSmi, writeBundledEngine } from './helpers/fake-engine.mjs';
import { makeEngine, collect, launches } from './helpers/engine-harness.mjs';
import { writeGguf } from './helpers/gguf-writer.mjs';

const require = createRequire(import.meta.url);
const { readGgufInfo } = require('../electron/gguf.js');
const { planLayers } = require('../electron/layers.js');
const GiB = 1073741824;
const skip = isWindows ? 'needs shell-script test doubles (Linux/macOS)' : false;

// run a test with some environment variables set, restoring them afterwards
async function withEnv(vars, fn) {
  const old = {};
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] === undefined) delete process.env[k]; else process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(old)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } }
}

// a model with 36 layers of 64 MB, so a 4 GB card can only hold part of it
function bigModel(dir, name = 'Big-7B-Q4_K_M.gguf') {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeGguf(file, { layers: 36, layerBytes: 64e6, outputBytes: 256e6, embedBytes: 128e6, nKv: 8, keyLen: 128, tokens: 500 });
  return file;
}

function setupHarness(settings = {}, opts = {}) {
  const h = makeEngine(settings, opts);
  const bin = path.join(h.root, 'bin');
  writeFakeNvidiaSmi(bin);
  const log = path.join(h.root, 'launches.log');
  const env = { PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_VRAM_TOTAL: '4096', FAKE_VRAM_FREE: '3500', FAKE_OOM_ABOVE: undefined };
  return { ...h, bin, log, env };
}

test('chat streams thinking and answer separately, with stats and the thinking switch', { skip }, async () => {
  const h = setupHarness();
  const exe = writeFakeEngine(path.join(h.root, 'eng'));
  const model = path.join(h.root, 'm.gguf'); fs.writeFileSync(model, 'x');
  h.store.settings.enginePath = exe;
  h.store.engineModels.push({ name: 'm', path: model });
  const last = path.join(h.root, 'req.json');
  await withEnv({ ...h.env, FAKE_LAST_REQUEST: last }, async () => {
    const r = await collect(h.eng, { model: 'm', think: true, keepAlive: '1h', messages: [{ role: 'user', content: 'hi', images: ['QUJD'] }], options: { num_ctx: 2048, temperature: 0.6, top_p: 0.9, top_k: 20, presence_penalty: 1.5 } });
    assert.equal(r.thinking, 'hmm ok');
    assert.equal(r.content, 'Hello world');
    assert.equal(r.last.done, true);
    assert.equal(r.last.eval_count, 4);
    assert.equal(r.last.prompt_eval_count, 42);
    assert.equal(r.last.eval_duration, 100e6);
    const req = JSON.parse(fs.readFileSync(last, 'utf8'));
    assert.equal(req.chat_template_kwargs.enable_thinking, true);
    assert.equal(req.top_k, 20);
    assert.equal(req.presence_penalty, 1.5);
    assert.equal(req.messages[0].content[1].image_url.url, 'data:image/jpeg;base64,QUJD');
    await collect(h.eng, { model: 'm', think: false, keepAlive: '1h', messages: [{ role: 'user', content: 'x' }], options: { num_ctx: 2048 } });
    assert.equal(JSON.parse(fs.readFileSync(last, 'utf8')).chat_template_kwargs.enable_thinking, false);
  });
  h.eng.shutdown();
});

test('the engine is reused for the same model and settings, restarted for a new context size, and unloaded when idle', { skip }, async () => {
  const h = setupHarness();
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  const model = path.join(h.root, 'm.gguf'); fs.writeFileSync(model, 'x');
  h.store.engineModels.push({ name: 'm', path: model });
  await withEnv(h.env, async () => {
    const ask = (ctx, keepAlive = '1h') => collect(h.eng, { model: 'm', keepAlive, messages: [{ role: 'user', content: 'x' }], options: { num_ctx: ctx } });
    await ask(2048); await ask(2048);
    assert.equal(launches(h.log).length, 1, 'same settings reuse the running engine');
    await ask(4096, '1s');
    assert.equal(launches(h.log).length, 2, 'a new context size restarts it');
    assert.ok((await h.eng.call('status')).running);
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await h.eng.call('status')).running, null, 'unloaded after the keep-loaded time');
  });
  h.eng.shutdown();
});

test('unknown models and missing files give readable errors', { skip }, async () => {
  const h = setupHarness();
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  h.store.engineModels.push({ name: 'gone', path: path.join(h.root, 'nope.gguf') });
  await withEnv(h.env, async () => {
    await assert.rejects(collect(h.eng, { model: 'nope', messages: [], options: {} }), /not found/);
    await assert.rejects(collect(h.eng, { model: 'gone', messages: [], options: {} }), /is missing/);
  });
});

test('models: list, info (vision), remove', { skip }, async () => {
  const h = setupHarness();
  const a = path.join(h.root, 'Qwen3.5-4B-Q4_K_M.gguf'); const b = path.join(h.root, 'Vision-7B-Q4_K_M.gguf'); const mm = path.join(h.root, 'mmproj-F16.gguf');
  for (const f of [a, b, mm]) fs.writeFileSync(f, 'x');
  h.store.engineModels.push({ name: 'qwen', path: a }, { name: 'vision', path: b, mmproj: mm });
  assert.equal((await h.eng.json('GET', '/models')).data.models.length, 2);
  assert.ok((await h.eng.json('POST', '/info', { model: 'vision' })).data.capabilities.includes('vision'));
  assert.ok(!(await h.eng.json('POST', '/info', { model: 'qwen' })).data.capabilities.includes('vision'));
  assert.equal((await h.eng.json('GET', '/nothing')).ok, false);
  await h.eng.call('removeModel', { name: 'qwen' });
  assert.equal((await h.eng.call('models')).length, 1);
});

/* ---------- auto GPU layers ---------- */

test('auto GPU layers: measures free VRAM and offloads as many layers as fit', { skip }, async () => {
  const h = setupHarness({ gpuLayers: 'auto' });
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  const file = bigModel(path.join(h.root, 'm'));
  h.store.engineModels.push({ name: 'big', path: file });
  await withEnv(h.env, async () => {
    await h.eng.call('load', { name: 'big' });
    const ngl = launches(h.log).at(-1).ngl;
    // the same calculation, done independently of the engine
    const free = 3500 * 1048576; const total = 4096 * 1048576;
    const expected = planLayers({ info: readGgufInfo(file), ctx: 4096, kv: 'f16', vramBytes: free - Math.max(0.25 * GiB, 0.05 * total) });
    assert.equal(ngl, expected.ngl);
    assert.ok(ngl > 15 && ngl < 37, 'partial offload, got ' + ngl);
    const layers = (await h.eng.call('status')).running.layers;
    assert.equal(layers.mode, 'auto');
    assert.equal(layers.layersOnGpu, expected.layersOnGpu);
    assert.equal(layers.full, false);
  });
  h.eng.shutdown();
});

test('auto GPU layers: more free VRAM, a smaller KV cache or a smaller context -> more layers', { skip }, async () => {
  const h = setupHarness({ gpuLayers: 'auto' });
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  h.store.engineModels.push({ name: 'big', path: bigModel(path.join(h.root, 'm')) });
  const nglFor = async (env, settings = {}) => withEnv({ ...h.env, ...env }, async () => {
    Object.assign(h.store.settings, { kvCache: 'f16', options: { num_ctx: 4096 } }, settings);
    await h.eng.call('unload'); await h.eng.call('load', { name: 'big' });
    return launches(h.log).at(-1).ngl;
  });
  const base = await nglFor({});
  assert.ok(await nglFor({ FAKE_VRAM_FREE: '3000' }) < base, 'less free VRAM');
  assert.ok(await nglFor({ FAKE_VRAM_FREE: '3500' }, { kvCache: 'q8_0' }) >= base, 'q8_0 KV cache');
  assert.ok(await nglFor({}, { options: { num_ctx: 8192 } }) < base, 'bigger context');
  assert.equal(await nglFor({ FAKE_VRAM_FREE: '9000', FAKE_VRAM_TOTAL: '10240' }), 37, 'everything fits: all layers plus the output');
  h.eng.shutdown();
});

test('a number in Settings overrides auto', { skip }, async () => {
  const h = setupHarness({ gpuLayers: 20 });
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  h.store.engineModels.push({ name: 'big', path: bigModel(path.join(h.root, 'm')) });
  await withEnv(h.env, async () => {
    await h.eng.call('load', { name: 'big' });
    assert.equal(launches(h.log).at(-1).ngl, 20);
    assert.equal((await h.eng.call('status')).running.layers.mode, 'manual');
    h.store.settings.gpuLayers = 'auto'; // changing the setting reloads with a fresh measurement
    await h.eng.call('load', { name: 'big' });
    assert.notEqual(launches(h.log).at(-1).ngl, 20);
  });
  h.eng.shutdown();
});

test('auto GPU layers: CPU backend uses 0 layers; unreadable GPU memory falls back to all layers', { skip }, async () => {
  const appDir = path.join(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'ciel-app-')), 'app');
  writeBundledEngine(appDir);
  const h = setupHarness({ gpuLayers: 'auto', backend: 'cpu' }, { appDir });
  h.store.engineModels.push({ name: 'big', path: bigModel(path.join(h.root, 'm')) });
  await withEnv(h.env, async () => {
    await h.eng.call('load', { name: 'big' });
    assert.equal(launches(h.log).at(-1).ngl, 0);
    assert.equal(launches(h.log).at(-1).dir, 'cpu');
  });
  h.eng.shutdown();

  const g = setupHarness({ gpuLayers: 'auto', backend: 'vulkan' }, { appDir });
  g.store.engineModels.push({ name: 'big', path: bigModel(path.join(g.root, 'm')) });
  const noGpuBin = path.join(g.root, 'empty-bin'); fs.mkdirSync(noGpuBin);
  await withEnv({ ...g.env, PATH: `${noGpuBin}:${path.dirname(process.execPath)}:/usr/bin:/bin` }, async () => {
    await g.eng.call('load', { name: 'big' });
    assert.equal(launches(g.log).at(-1).ngl, 99);
    assert.equal((await g.eng.call('status')).running.layers.unknown, true);
  });
  g.eng.shutdown();
});

test('auto GPU layers: if the GPU runs out of memory anyway, retries with fewer layers (and does not blame the backend)', { skip }, async () => {
  const appDir = path.join(fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'ciel-app-')), 'app');
  writeBundledEngine(appDir, ['vulkan', 'cpu']);
  const h = setupHarness({ gpuLayers: 'auto', backend: 'vulkan' }, { appDir });
  h.store.engineModels.push({ name: 'big', path: bigModel(path.join(h.root, 'm')) });
  await withEnv({ ...h.env, FAKE_OOM_ABOVE: '28' }, async () => {
    await h.eng.call('load', { name: 'big' });
    const tries = launches(h.log).map((l) => l.ngl);
    assert.ok(tries.length >= 2 && tries.length <= 3, 'tries: ' + tries);
    assert.ok(tries.at(-1) <= 28 && tries.every((n, i) => i === 0 || n < tries[i - 1]), 'tries: ' + tries);
    assert.deepEqual(h.store.engineFailed || [], [], 'an out-of-memory error is not a broken backend');
    assert.equal((await h.eng.call('status')).running.backend, 'vulkan');
  });
  h.eng.shutdown();
});
