'use strict';
// The pure parts of the Library (RAG): splitting text into chunks, keyword (BM25) and vector scoring,
// combining the two rankings, and the prompt block. No files, no network: easy to test.

/* ---------- which files can be indexed ---------- */
const TEXT_EXT = new Set([
  '.txt', '.md', '.markdown', '.rst', '.log', '.csv', '.tsv', '.json', '.jsonl', '.yaml', '.yml', '.toml', '.ini',
  '.xml', '.html', '.htm', '.tex', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.py', '.java', '.c', '.h', '.cpp',
  '.hpp', '.cs', '.go', '.rs', '.rb', '.php', '.sh', '.bat', '.ps1', '.sql', '.css', '.scss', '.kt', '.swift', '.lua',
]);
const DOC_EXT = new Set(['.pdf', '.docx']);
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'dist', 'build', 'venv', 'env', 'target', 'out']);
const isSupported = (ext) => TEXT_EXT.has(ext) || DOC_EXT.has(ext);

/* ---------- chunking ---------- */
const tailOf = (s, overlap) => {
  if (!overlap || s.length <= overlap) return overlap ? s : '';
  const t = s.slice(-overlap);
  const i = t.search(/\s/);
  return i >= 0 ? t.slice(i + 1) : t;
};

// Cut a long run of text at spaces so no piece is longer than `size`.
function hardSplit(s, size) {
  const out = [];
  let rest = s;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(' ', size);
    if (cut < size * 0.5) cut = size;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

// Paragraphs first, then sentences, then hard cuts: every unit is at most `size` characters.
function toUnits(block, size) {
  const units = [];
  for (const para of block.split(/\n{2,}/)) {
    const p = para.replace(/[ \t]+/g, ' ').replace(/\n[ \t]+/g, '\n').trim();
    if (!p) continue;
    if (p.length <= size) { units.push(p); continue; }
    for (const sent of p.split(/(?<=[.!?。])\s+|\n/)) {
      const t = sent.trim();
      if (!t) continue;
      if (t.length <= size) units.push(t);
      else units.push(...hardSplit(t, size));
    }
  }
  return units;
}

function pack(units, size, overlap) {
  const chunks = [];
  let cur = '';
  let carry = '';
  for (const u of units) {
    if (cur.length > carry.length && cur.length + 1 + u.length > size) {
      chunks.push(cur);
      carry = tailOf(cur, overlap);
      cur = carry;
    }
    cur = cur ? cur + '\n' + u : u;
  }
  if (cur.length > carry.length || (!chunks.length && cur)) chunks.push(cur);
  return chunks;
}

// text -> [{ text, page }]. A form feed (\f) marks a page break (the PDF reader adds them);
// chunks never cross a page, and `page` is null for text without pages.
function chunkText(text, { size = 1000, overlap = 150 } = {}) {
  const pages = String(text || '').replace(/\r\n?/g, '\n').split('\f');
  const out = [];
  pages.forEach((pg, i) => {
    for (const t of pack(toUnits(pg, size), size, overlap)) {
      if (t.trim().length >= 12 || (pages.length === 1 && t.trim())) out.push({ text: t, page: pages.length > 1 ? i + 1 : null });
    }
  });
  return out;
}

/* ---------- keyword search (BM25) ---------- */
const STOP = new Set(('a an and are as at be but by for from has have he her his i if in into is it its of on or our she so ' +
  'that the their them then there these they this to was we were what when which who will with you your').split(' '));

const tokenize = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w)));

function buildBm25(texts) {
  const docs = texts.map((t) => {
    const tf = new Map();
    let n = 0;
    for (const w of tokenize(t)) { tf.set(w, (tf.get(w) || 0) + 1); n++; }
    return { tf, n };
  });
  const df = new Map();
  for (const d of docs) for (const w of d.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
  const avg = docs.reduce((a, d) => a + d.n, 0) / Math.max(1, docs.length);
  return { docs, df, avg, N: docs.length };
}

function bm25Scores(index, query, k1 = 1.4, b = 0.75) {
  const scores = new Float64Array(index.N);
  const terms = [...new Set(tokenize(query))];
  for (const w of terms) {
    const df = index.df.get(w);
    if (!df) continue;
    const idf = Math.log(1 + (index.N - df + 0.5) / (df + 0.5));
    for (let i = 0; i < index.N; i++) {
      const d = index.docs[i];
      const f = d.tf.get(w);
      if (!f) continue;
      scores[i] += (idf * f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.n) / (index.avg || 1)));
    }
  }
  return scores;
}

/* ---------- vectors ---------- */
function normalize(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / s;
  return out;
}

// Rows of `vecs` (n x dim, all normalised) against a normalised query: cosine similarity per row.
function dotScores(vecs, dim, q) {
  const n = Math.floor(vecs.length / dim);
  const out = new Float32Array(n);
  for (let r = 0; r < n; r++) {
    let s = 0;
    const o = r * dim;
    for (let j = 0; j < dim; j++) s += vecs[o + j] * q[j];
    out[r] = s;
  }
  return out;
}

// Indexes of the `n` best scores (highest first), ignoring scores at or below `floor`.
function topIndices(scores, n, floor = 0) {
  const idx = [];
  for (let i = 0; i < scores.length; i++) if (scores[i] > floor) idx.push(i);
  idx.sort((a, b) => scores[b] - scores[a]);
  return idx.slice(0, n);
}

// Reciprocal rank fusion: combines several rankings (arrays of indexes, best first) into one.
function rrf(lists, k = 60) {
  const s = new Map();
  for (const list of lists) list.forEach((id, rank) => s.set(id, (s.get(id) || 0) + 1 / (k + rank + 1)));
  return [...s.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/* ---------- what goes into the prompt ---------- */
// Keeps the best passages that fit in `maxChars` (always at least one, shortened if needed).
function fitPassages(passages, maxChars) {
  if (!maxChars || maxChars <= 0) return passages;
  const out = [];
  let used = 0;
  for (const p of passages) {
    if (used + p.text.length > maxChars) {
      if (!out.length) out.push({ ...p, text: p.text.slice(0, maxChars) });
      continue;
    }
    out.push(p);
    used += p.text.length;
  }
  return out;
}

// Mirrored in src/prompt.js for the chat screen (a test keeps the two in sync).
function contextBlock(library, passages) {
  const body = passages
    .map((p, i) => `[${i + 1}] ${p.file}${p.page ? ` (page ${p.page})` : ''}\n${p.text}`)
    .join('\n\n');
  return (
    `Use these numbered passages from the user's library "${library}" to answer. ` +
    `Cite the ones you use like [1]. If they don't contain the answer, say so instead of guessing.\n\n${body}`
  );
}

/* ---------- embedding model choice ---------- */
const prefixesFor = (name = '') =>
  /nomic/i.test(name) ? { doc: 'search_document: ', query: 'search_query: ' }
  : /(^|[-_.\s])e5([-_.\s]|$)/i.test(name) ? { doc: 'passage: ', query: 'query: ' }
  : { doc: '', query: '' };

// From a repository's files, the one to download: small and good (Q8_0, then F16, then Q4_K_M).
function pickEmbedFile(files) {
  const ok = files.filter((f) => !f.mmproj && !f.split && f.size);
  for (const q of ['Q8_0', 'F16', 'Q4_K_M']) {
    const f = ok.find((x) => (x.quant || '').toUpperCase() === q);
    if (f) return f.file;
  }
  return ok.sort((a, b) => a.size - b.size)[0]?.file || null;
}

const EMBED_NAME = /(^|[-_.\s])(embed(ding)?s?|bge|gte|e5|minilm|mxbai|nomic|bert)([-_.\s]|$)/i;
const EMBED_ARCH = new Set(['bert', 'nomic-bert', 'nomic-bert-moe', 'jina-bert-v2', 'jina-bert-v3', 'modern-bert', 'neo-bert']);
const looksEmbedding = (name = '', arch = '') => EMBED_ARCH.has(arch) || EMBED_NAME.test(name);

module.exports = {
  TEXT_EXT, DOC_EXT, SKIP_DIRS, isSupported,
  chunkText, tokenize, buildBm25, bm25Scores, normalize, dotScores, topIndices, rrf,
  fitPassages, contextBlock, prefixesFor, pickEmbedFile, looksEmbedding,
};
