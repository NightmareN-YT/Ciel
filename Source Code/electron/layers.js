'use strict';
// How many layers of a model to put on the GPU, given the free VRAM, the context size and the KV-cache type.
const GiB = 1073741824;
const KV_BYTES = { f16: 2, q8_0: 34 / 32, q4_0: 18 / 32 }; // bytes per cached value

// KV-cache bytes one token needs in layer i (0 for layers without attention).
function kvBytesPerToken(info, i, kv) {
  const nKv = Array.isArray(info.nKv) ? info.nKv[i] ?? 0 : info.nKv;
  if (!nKv) return 0;
  const keyLen = info.keyLen || (info.nEmbd && info.nHead ? info.nEmbd / info.nHead : 128);
  const valLen = info.valLen || keyLen;
  return (keyLen + valLen) * nKv * (KV_BYTES[kv] ?? 2);
}

// llama.cpp offloads the LAST n layers; n above the layer count also moves the output projection.
function planLayers({ info, ctx, kv = 'f16', vramBytes, mmprojBytes = 0, overheadBytes = 0.4 * GiB }) {
  const L = info.layers;
  const hasKv = (i) => !info.fullAttnInterval || (i + 1) % info.fullAttnInterval === 0; // hybrid models
  const cost = (i) => info.blocks[i] + (hasKv(i) ? kvBytesPerToken(info, i, kv) * ctx : 0);
  const fixed = overheadBytes + mmprojBytes;
  const budget = vramBytes - fixed;

  let all = info.output;
  for (let i = 0; i < L; i++) all += cost(i);
  if (all <= budget) return { ngl: L + 1, layersOnGpu: L, totalLayers: L, full: true, estBytes: all + fixed };

  let used = 0;
  let n = 0;
  for (let i = L - 1; i >= 0; i--) {
    const c = cost(i);
    if (used + c > budget) break;
    used += c;
    n++;
  }
  return { ngl: n, layersOnGpu: n, totalLayers: L, full: false, estBytes: used + fixed };
}

module.exports = { planLayers, kvBytesPerToken };
