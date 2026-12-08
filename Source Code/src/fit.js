// "Can this PC run it?" estimates. These are rules of thumb (about +/-20%), not measurements.
const GB = 1073741824;
const KV_FACTOR = { f16: 1, q8_0: 0.53, q4_0: 0.28 };

// Parameter count in billions from a repo name like "Qwen3-30B-A3B-GGUF" or "gemma-270M".
export function paramsFromName(name = '') {
  const s = String(name).replace(/^.*\//, '');
  const m = s.match(/(?:^|[-_.\s])E?(\d+(?:\.\d+)?)([BM])(?=[-_.\s]|$)/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2].toUpperCase() === 'M' ? n / 1000 : n;
}

// Active parameters of a mixture-of-experts model ("...-A3B"), or null.
export function activeFromName(name = '') {
  const m = String(name).match(/(?:^|[-_.\s])A(\d+(?:\.\d+)?)B(?=[-_.\s]|$)/i);
  return m ? parseFloat(m[1]) : null;
}

// Prefer the number Hugging Face reports, unless it disagrees wildly with the name.
export function resolveParams(m) {
  const byName = paramsFromName(m.id);
  let byGguf = m.gguf?.total ? m.gguf.total / 1e9 : null;
  if (byGguf && (byGguf < 0.05 || byGguf > 2000)) byGguf = null;
  if (byGguf && byName && (byGguf > byName * 3 || byGguf < byName / 3)) return byName;
  return byGguf || byName || null;
}

// A Q4_K_M file is about 0.6 GB per billion parameters.
export const estimateQ4Bytes = (paramsB) => Math.round(paramsB * 0.606e9);

export function assessFit({ sizeBytes, mmprojBytes = 0, paramsB, ctx = 4096, kv = 'f16', specs = {} }) {
  if (!sizeBytes) return { level: 'unknown', label: 'Size unknown', needBytes: 0, share: 0 };
  const p = paramsB || Math.max(0.3, sizeBytes / 0.606e9);
  const kvBytes = 0.03 * 1048576 * p * (KV_FACTOR[kv] ?? 1) * ctx; // context memory
  const need = sizeBytes + kvBytes + 0.3 * GB + mmprojBytes; // weights + context + buffers (+ vision)
  const vram = Math.max(0, (specs.vramTotal || 0) - 0.3 * GB); // leave a little for Windows
  const ram = Math.max(0, (specs.ramTotal || 0) - 4 * GB); // leave room for Windows and other apps
  const base = { needBytes: need, kvBytes, vramBytes: vram, ramBytes: ram };

  if (vram >= need) return { ...base, level: 'gpu', label: 'Runs fully on GPU', share: 1 };
  if (vram >= GB && need <= vram + ram) {
    const share = vram / need;
    return { ...base, level: share >= 0.5 ? 'partial' : 'slow', label: `Runs, ${Math.round(share * 100)}% on GPU (slower)`, share };
  }
  if (vram < GB && need <= ram) return { ...base, level: 'cpu', label: 'Runs on CPU only (slow)', share: 0 };
  return { ...base, level: 'no', label: 'Too large for this PC', share: 0 };
}

export const canRun = (fit) => ['gpu', 'partial', 'slow', 'cpu'].includes(fit.level);

// Picks the best quality file that still runs fully on the GPU, else the smallest that runs at all.
export function recommend(files, fitOf) {
  const quality = (f) => /^(IQ?[4-8]|Q[4-8]|BF16|F16)/i.test(f.quant || '');
  const ok = files.filter((f) => !f.mmproj && !f.split && f.size);
  const gpu = ok.filter((f) => fitOf(f).level === 'gpu' && quality(f)).sort((a, b) => b.size - a.size);
  if (gpu.length) return gpu[0].file;
  const any = ok.filter((f) => canRun(fitOf(f)));
  const q4 = any.find((f) => /^Q4_K_M$/i.test(f.quant || ''));
  if (q4) return q4.file;
  any.sort((a, b) => a.size - b.size);
  return any.length ? any[0].file : null;
}

export const SIZE_BUCKETS = {
  any: () => true,
  xs: (b) => b != null && b <= 2.5,
  s: (b) => b != null && b > 2.5 && b <= 4.9,
  m: (b) => b != null && b > 4.9 && b <= 9.9,
  l: (b) => b != null && b > 9.9 && b <= 20.9,
  xl: (b) => b != null && b > 20.9,
};
export const fmtParams = (b) => (b == null ? '' : b < 1 ? `${Math.round(b * 1000)}M` : `${+b.toFixed(1)}B`);
