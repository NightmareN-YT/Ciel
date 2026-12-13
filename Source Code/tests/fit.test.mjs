import test from 'node:test';
import assert from 'node:assert/strict';
import { paramsFromName, activeFromName, resolveParams, assessFit, estimateQ4Bytes, recommend } from '../src/fit.js';

const GB = 1073741824;
const specs = { vramTotal: 4 * GB, ramTotal: 15.8 * GB }; // a 4 GB GPU laptop with 16 GB RAM
const fit = (p, extra = {}) => assessFit({ sizeBytes: estimateQ4Bytes(p), paramsB: p, ctx: 4096, kv: 'f16', specs, ...extra });

test('parameter counts come from repository names', () => {
  assert.equal(paramsFromName('Qwen/Qwen3.5-4B-GGUF'), 4);
  assert.equal(paramsFromName('unsloth/Qwen3-30B-A3B-GGUF'), 30);
  assert.equal(activeFromName('unsloth/Qwen3-30B-A3B-GGUF'), 3);
  assert.equal(paramsFromName('google/gemma-3-270m-it-GGUF'), 0.27);
  assert.equal(paramsFromName('a/gemma-3n-E4B-it-GGUF'), 4);
  assert.equal(paramsFromName('x/model-without-size'), null);
});

test('the number Hugging Face reports wins, unless it contradicts the name', () => {
  assert.equal(resolveParams({ id: 'a/B-7B-GGUF', gguf: { total: 7.2e9 } }), 7.2);
  assert.equal(resolveParams({ id: 'a/B-7B-GGUF', gguf: { total: 70e9 } }), 7);
});

test('what a 4 GB GPU / 16 GB RAM machine can run', () => {
  assert.equal(fit(1).level, 'gpu');
  assert.equal(fit(4).level, 'gpu');
  assert.ok(['partial', 'slow'].includes(fit(8).level));
  assert.equal(fit(14).level, 'slow');
  assert.equal(fit(30).level, 'no');
  assert.equal(fit(70).level, 'no');
});

test('no GPU -> CPU only, too little RAM -> too large', () => {
  assert.equal(assessFit({ sizeBytes: 3 * GB, paramsB: 4, specs: { vramTotal: 0, ramTotal: 16 * GB } }).level, 'cpu');
  assert.equal(assessFit({ sizeBytes: 3 * GB, paramsB: 4, specs: { vramTotal: 0, ramTotal: 6 * GB } }).level, 'no');
});

test('a quantised KV cache needs less memory', () => {
  const t = { sizeBytes: 3 * GB, paramsB: 4, ctx: 8192, specs };
  assert.ok(assessFit({ ...t, kv: 'q8_0' }).needBytes < assessFit({ ...t, kv: 'f16' }).needBytes);
});

test('recommends the best quant that still fits on the GPU', () => {
  const files = [['Q2_K', 1.6], ['Q4_K_M', 2.6], ['Q6_K', 3.4], ['Q8_0', 4.4]].map(([quant, g]) => ({ file: `m-${quant}.gguf`, quant, size: g * GB }));
  files.push({ file: 'mmproj-F16.gguf', quant: 'F16', size: 0.6 * GB, mmproj: true });
  const pick = recommend(files, (f) => assessFit({ sizeBytes: f.size, paramsB: 4, specs }));
  assert.equal(pick, 'm-Q4_K_M.gguf');
});
