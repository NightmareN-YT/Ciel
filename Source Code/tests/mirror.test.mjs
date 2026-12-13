// The "can it run?" rules exist twice: src/fit.js (screens) and electron/setup.js (automatic model choice).
// This test keeps them in agreement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { assessFit, recommend, paramsFromName } from '../src/fit.js';

const require = createRequire(import.meta.url);
const { pickQuant, paramsFromName: mainParams } = require('../electron/setup.js');
const GB = 1073741824;

test('automatic model choice agrees with the Models page recommendation', () => {
  let n = 0;
  for (const vramGB of [0, 2, 4, 6, 8, 12, 24]) for (const ramGB of [8, 16, 32]) for (const p of [1, 3, 4, 7, 8, 14, 32]) for (const ctx of [2048, 4096, 8192]) for (const kv of ['f16', 'q8_0', 'q4_0']) {
    const specs = { vramTotal: vramGB * GB, ramTotal: ramGB * GB };
    const files = [['Q2_K', 0.38], ['Q3_K_M', 0.49], ['Q4_K_M', 0.606], ['Q5_K_M', 0.71], ['Q6_K', 0.82], ['Q8_0', 1.06]]
      .map(([quant, k]) => ({ file: `m-${quant}.gguf`, quant, size: Math.round(p * k * 1e9) }));
    files.push({ file: 'mmproj-F16.gguf', quant: 'F16', size: 0.6e9, mmproj: true });
    const a = recommend(files, (f) => assessFit({ sizeBytes: f.size, paramsB: p, ctx, kv, specs }));
    const b = pickQuant(files, p, ctx, kv, specs);
    assert.equal(a, b, `vram=${vramGB} ram=${ramGB} p=${p} ctx=${ctx} kv=${kv}`);
    n++;
  }
  assert.equal(n, 1323);
});

test('both read parameter counts from names the same way', () => {
  for (const name of ['Qwen/Qwen3.5-4B-GGUF', 'x/Qwen3-30B-A3B-GGUF', 'google/gemma-3-270m-it-GGUF', 'a/gemma-3n-E4B-it', 'a/no-size']) {
    assert.equal(paramsFromName(name), mainParams(name), name);
  }
});
