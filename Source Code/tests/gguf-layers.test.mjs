import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { writeGguf } from './helpers/gguf-writer.mjs';

const require = createRequire(import.meta.url);
const { readGgufInfo } = require('../electron/gguf.js');
const { planLayers, kvBytesPerToken } = require('../electron/layers.js');
const GiB = 1073741824;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ciel-gguf-'));

test('reads layer count, attention shape and exact per-layer sizes', () => {
  const f = path.join(tmp, 'a.gguf');
  writeGguf(f, { layers: 6, layerBytes: 256, outputBytes: 128, embedBytes: 96, nKv: 2, keyLen: 64 });
  const i = readGgufInfo(f);
  assert.equal(i.arch, 'qwen3');
  assert.equal(i.layers, 6);
  assert.deepEqual(i.blocks, Array(6).fill(256));
  assert.equal(i.output, 128);
  assert.equal(i.embed, 96);
  assert.equal(i.nKv, 2);
  assert.equal(i.keyLen, 64);
  assert.equal(i.nEmbd, 512);
});

test('skips large tokenizer arrays and still finds later keys', () => {
  const f = path.join(tmp, 'b.gguf');
  writeGguf(f, { layers: 3, tokens: 40000, fullAttnInterval: 4 });
  const i = readGgufInfo(f);
  assert.equal(i.layers, 3);
  assert.equal(i.fullAttnInterval, 4);
});

test('per-layer head counts (array) are read', () => {
  const f = path.join(tmp, 'c.gguf');
  writeGguf(f, { layers: 4, nKv: [8, 0, 8, 0] });
  assert.deepEqual(readGgufInfo(f).nKv, [8, 0, 8, 0]);
});

test('rejects files that are not GGUF', () => {
  const f = path.join(tmp, 'd.bin');
  fs.writeFileSync(f, Buffer.alloc(64));
  assert.throws(() => readGgufInfo(f), /Not a GGUF/);
});

// a 36-layer model: 70 MB of weights per layer, 300 MB output, 8 KV heads of size 128
const MB = 1e6;
const info = (extra = {}) => ({ layers: 36, blocks: Array(36).fill(70 * MB), output: 300 * MB, nKv: 8, keyLen: 128, ...extra });

test('KV cache size per token follows the cache type', () => {
  const i = info();
  assert.equal(kvBytesPerToken(i, 0, 'f16'), 256 * 8 * 2);
  assert.ok(kvBytesPerToken(i, 0, 'q8_0') < kvBytesPerToken(i, 0, 'f16') * 0.55);
  assert.ok(kvBytesPerToken(i, 0, 'q4_0') < kvBytesPerToken(i, 0, 'q8_0'));
});

test('everything fits -> all layers plus the output projection go to the GPU', () => {
  const p = planLayers({ info: info(), ctx: 4096, vramBytes: 8 * GiB });
  assert.equal(p.full, true);
  assert.equal(p.ngl, 37);
  assert.equal(p.layersOnGpu, 36);
});

test('not enough VRAM -> as many layers as fit, never over budget', () => {
  const p = planLayers({ info: info(), ctx: 4096, vramBytes: 3 * GiB });
  assert.equal(p.full, false);
  assert.ok(p.layersOnGpu > 20 && p.layersOnGpu < 36, 'got ' + p.layersOnGpu);
  assert.ok(p.estBytes <= 3 * GiB);
  const more = planLayers({ info: info(), ctx: 4096, vramBytes: 3 * GiB + 200 * MB });
  assert.ok(more.layersOnGpu >= p.layersOnGpu);
});

test('a smaller KV cache (q8_0) or smaller context lets more layers fit', () => {
  const base = planLayers({ info: info(), ctx: 8192, vramBytes: 2.5 * GiB, kv: 'f16' });
  assert.ok(planLayers({ info: info(), ctx: 8192, vramBytes: 2.5 * GiB, kv: 'q8_0' }).layersOnGpu > base.layersOnGpu);
  assert.ok(planLayers({ info: info(), ctx: 2048, vramBytes: 2.5 * GiB, kv: 'f16' }).layersOnGpu > base.layersOnGpu);
});

test('hybrid models only pay KV cache on their attention layers', () => {
  const full = planLayers({ info: info(), ctx: 8192, vramBytes: 2.5 * GiB });
  const hybrid = planLayers({ info: info({ fullAttnInterval: 4 }), ctx: 8192, vramBytes: 2.5 * GiB });
  assert.ok(hybrid.layersOnGpu > full.layersOnGpu);
});

test('a vision file takes GPU memory too', () => {
  const a = planLayers({ info: info(), ctx: 4096, vramBytes: 3 * GiB });
  const b = planLayers({ info: info(), ctx: 4096, vramBytes: 3 * GiB, mmprojBytes: 600 * MB });
  assert.ok(b.layersOnGpu < a.layersOnGpu);
});

test('no room at all -> zero layers (CPU)', () => {
  assert.equal(planLayers({ info: info(), ctx: 4096, vramBytes: 0.3 * GiB }).ngl, 0);
});
