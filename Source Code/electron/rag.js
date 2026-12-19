'use strict';
// The Library (RAG): collections of your documents, split into chunks and stored with their vectors
// in plain files under <app data>/libraries/<id>/. Search combines meaning (vectors) and exact words (BM25).
//   lib.json       name, embedding model, document list
//   chunks.json    [{ d: document id, p: page or null, t: text }]
//   vectors.bin    one normalised Float32 row per chunk, in the same order
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const core = require('./rag-core');

const DEFAULT_REPO = 'nomic-ai/nomic-embed-text-v1.5-GGUF';
const MAX_FILES = 5000;
const MAX_TEXT_BYTES = 8 * 1048576;
const MAX_DOC_BYTES = 60 * 1048576;
const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

module.exports = function createRag(env, { models, hf, embedder }) {
  const { app, dialog, getWin, data, persist } = env;
  const root = () => path.join(app.getPath('userData'), 'libraries');
  const dirOf = (id) => path.join(root(), id);
  const cfg = () => (data().rag ||= {});
  const cache = new Map(); // id -> loaded library

  /* ---------- files on disk ---------- */
  const writeAtomic = (file, buf) => {
    fs.writeFileSync(file + '.tmp', buf);
    fs.renameSync(file + '.tmp', file);
  };

  function readMeta(id) {
    try { return JSON.parse(fs.readFileSync(path.join(dirOf(id), 'lib.json'), 'utf8')); } catch { return null; }
  }

  function load(id) {
    if (cache.has(id)) return cache.get(id);
    const meta = readMeta(id);
    if (!meta) return null;
    let chunks = [];
    let vecs = new Float32Array(0);
    try { chunks = JSON.parse(fs.readFileSync(path.join(dirOf(id), 'chunks.json'), 'utf8')); } catch {}
    try {
      const b = fs.readFileSync(path.join(dirOf(id), 'vectors.bin'));
      vecs = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength - (b.byteLength % 4)));
    } catch {}
    const lib = { meta, chunks, vecs, pending: [], bm25: null };
    if (meta.dim && vecs.length !== chunks.length * meta.dim) { // damaged files: start the index over
      lib.chunks = [];
      lib.vecs = new Float32Array(0);
      lib.meta.docs = [];
    }
    cache.set(id, lib);
    return lib;
  }

  // vectors added during indexing are kept as separate rows; this joins them into one array
  function settle(lib) {
    if (!lib.pending.length) return;
    const dim = lib.meta.dim;
    const out = new Float32Array(lib.vecs.length + lib.pending.length * dim);
    out.set(lib.vecs, 0);
    lib.pending.forEach((r, i) => out.set(r, lib.vecs.length + i * dim));
    lib.vecs = out;
    lib.pending = [];
  }

  function save(lib) {
    settle(lib);
    fs.mkdirSync(dirOf(lib.meta.id), { recursive: true });
    lib.meta.chunkCount = lib.chunks.length;
    lib.meta.updated = Date.now();
    writeAtomic(path.join(dirOf(lib.meta.id), 'chunks.json'), JSON.stringify(lib.chunks));
    writeAtomic(path.join(dirOf(lib.meta.id), 'vectors.bin'), Buffer.from(lib.vecs.buffer, lib.vecs.byteOffset, lib.vecs.byteLength));
    writeAtomic(path.join(dirOf(lib.meta.id), 'lib.json'), JSON.stringify(lib.meta));
  }

  function removeDocChunks(lib, docId) {
    settle(lib);
    const dim = lib.meta.dim || 0;
    const keep = [];
    lib.chunks.forEach((c, i) => { if (c.d !== docId) keep.push(i); });
    const vecs = new Float32Array(keep.length * dim);
    keep.forEach((src, j) => vecs.set(lib.vecs.subarray(src * dim, (src + 1) * dim), j * dim));
    lib.chunks = keep.map((i) => lib.chunks[i]);
    lib.vecs = vecs;
    lib.bm25 = null;
    lib.meta.docs = lib.meta.docs.filter((d) => d.id !== docId);
  }

  const wipe = (lib) => {
    lib.chunks = [];
    lib.vecs = new Float32Array(0);
    lib.pending = [];
    lib.bm25 = null;
    lib.meta.docs = [];
    lib.meta.dim = 0;
  };

  // by id or by name (the API uses names); only the library found is loaded into memory
  function find(ref) {
    const key = String(ref || '').trim();
    if (!key) return null;
    if (/^[0-9a-f]{12}$/.test(key) && readMeta(key)) return load(key);
    for (const id of listIds()) {
      const m = readMeta(id);
      if (m && m.name.toLowerCase() === key.toLowerCase()) return load(id);
    }
    return null;
  }
  const listIds = () => {
    try { return fs.readdirSync(root()).filter((d) => fs.existsSync(path.join(root(), d, 'lib.json'))); } catch { return []; }
  };

  /* ---------- reading documents ---------- */
  async function extract(file) {
    const ext = path.extname(file).toLowerCase();
    const size = fs.statSync(file).size;
    if (size > MAX_DOC_BYTES) throw new Error('The file is too large (over 60 MB).');
    if (ext === '.pdf') {
      const pdf = require('pdf-parse/lib/pdf-parse.js');
      const pagerender = (page) =>
        page.getTextContent({ normalizeWhitespace: false, disableCombineTextItems: false }).then((tc) => {
          let lastY;
          let text = '';
          for (const it of tc.items) {
            text += lastY === it.transform[5] || !lastY ? it.str : '\n' + it.str;
            lastY = it.transform[5];
          }
          return text + '\f'; // page break, so passages can say which page they came from
        });
      // a fresh Uint8Array: the old PDF reader misreads the shared memory pool Node uses for small files
      const r = await pdf(new Uint8Array(fs.readFileSync(file)), { pagerender });
      if (!r.text.replace(/[\f\s]/g, '')) throw new Error('No readable text found (a scanned PDF?).');
      return r.text;
    }
    if (ext === '.docx') {
      const mammoth = require('mammoth');
      return (await mammoth.extractRawText({ buffer: fs.readFileSync(file) })).value;
    }
    if (size > MAX_TEXT_BYTES) throw new Error('The file is too large for a text file (over 8 MB).');
    const buf = fs.readFileSync(file);
    if (buf.subarray(0, 4096).includes(0)) throw new Error('This looks like a binary file.');
    let text = buf.toString('utf8');
    if (ext === '.html' || ext === '.htm') {
      text = text.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ');
    }
    return text;
  }

  // Files and folders -> a flat list of supported files.
  function collectFiles(paths) {
    const out = new Map();
    const walk = (dir, depth) => {
      if (depth > 12 || out.size >= MAX_FILES) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith('.') || core.SKIP_DIRS.has(e.name)) continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.isFile() && core.isSupported(path.extname(e.name).toLowerCase())) add(p);
      }
    };
    const add = (p) => {
      try {
        const st = fs.statSync(p);
        out.set(p, { path: p, name: path.basename(p), size: st.size, mtime: Math.round(st.mtimeMs) });
      } catch {}
    };
    for (const p of paths || []) {
      try {
        const st = fs.statSync(p);
        if (st.isDirectory()) walk(p, 0);
        else if (st.isFile()) add(p); // a file you pick yourself is tried even with an unusual extension
      } catch {}
    }
    return [...out.values()];
  }

  /* ---------- embedding model ---------- */
  function noteEmbedModel(name) {
    if (!cfg().embedModel && name) { cfg().embedModel = name; persist(); }
  }

  async function findDefaultEmbed() {
    try {
      const file = core.pickEmbedFile(await hf.files(DEFAULT_REPO));
      if (file) return { repo: DEFAULT_REPO, file };
    } catch {}
    // the usual repository is unavailable: look for the most downloaded small embedding model
    const list = await hf.list({ q: 'embedding', sort: 'downloads', limit: 30, embedding: true });
    for (const r of list.slice(0, 8)) {
      try {
        const files = (await hf.files(r.id)).filter((f) => f.size < 800e6);
        const file = core.pickEmbedFile(files);
        if (file) return { repo: r.id, file };
      } catch {}
    }
    throw new Error('Could not find an embedding model to download. Pick one in Models → Browse and download → Embedding models.');
  }

  // The embedding model to use. Downloads one the first time (this is the "auto on first use").
  async function ensureEmbedModel(emit, signal) {
    let m = embedder.current();
    if (m) return m;
    emit({ status: 'Downloading the embedding model (one time)' });
    const { repo, file } = await findDefaultEmbed();
    const name = await hf.download({ repo, file, role: 'embedding' }, emit, signal);
    noteEmbedModel(name);
    m = models.find(name);
    if (!m) throw new Error('The embedding model was downloaded but could not be found.');
    return m;
  }

  /* ---------- indexing ---------- */
  async function indexPaths({ library, paths, force }, emit, signal) {
    const lib = find(library);
    if (!lib) throw new Error('Library not found.');
    emit({ status: 'Looking for documents' });
    let files = collectFiles(paths);
    if (!files.length) throw new Error('No supported documents were found (PDF, Word, text, Markdown, code).');
    const model = await ensureEmbedModel(emit, signal);

    // a different embedding model means the old vectors no longer match: start over with all documents
    if (lib.chunks.length && lib.meta.embedModel && lib.meta.embedModel !== model.name) {
      const old = lib.meta.docs.map((d) => d.path).filter((p) => fs.existsSync(p));
      wipe(lib);
      files = collectFiles([...old, ...files.map((f) => f.path)]);
      force = true;
    }
    lib.meta.embedModel = model.name;
    const pre = embedder.prefixes(model.name);
    const result = { added: 0, skipped: 0, failed: [], chunks: 0 };
    let sinceSave = 0;

    try {
      for (let i = 0; i < files.length; i++) {
        if (signal?.aborted) throw abortError();
        const f = files[i];
        emit({ status: `Reading ${f.name}`, completed: i, total: files.length, unit: 'files' });
        const prev = lib.meta.docs.find((d) => d.path === f.path);
        if (prev && !force && !prev.error && prev.size === f.size && prev.mtime === f.mtime) { result.skipped++; continue; }
        if (prev) removeDocChunks(lib, prev.id);
        const doc = { id: crypto.randomBytes(5).toString('hex'), path: f.path, name: f.name, size: f.size, mtime: f.mtime, chunks: 0 };
        try {
          const chunks = core.chunkText(await extract(f.path));
          if (!chunks.length) throw new Error('No readable text found.');
          emit({ status: `Embedding ${f.name} (${chunks.length} passages)`, completed: i, total: files.length, unit: 'files' });
          const { vectors } = await embedder.embed(chunks.map((c) => pre.doc + c.text), { signal });
          if (!lib.meta.dim) lib.meta.dim = vectors[0].length;
          if (vectors[0].length !== lib.meta.dim) throw new Error('The embedding size changed. Use Re-index.');
          chunks.forEach((c, j) => {
            lib.chunks.push({ d: doc.id, p: c.page, t: c.text });
            lib.pending.push(vectors[j]);
          });
          lib.bm25 = null;
          doc.chunks = chunks.length;
          result.added++;
          result.chunks += chunks.length;
        } catch (e) {
          if (e.name === 'AbortError' || signal?.aborted) throw abortError();
          doc.error = String(e.message || e).slice(0, 200);
          result.failed.push({ name: f.name, error: doc.error });
        }
        lib.meta.docs.push(doc);
        if (++sinceSave >= 20) { save(lib); sinceSave = 0; }
      }
      emit({ status: 'Saving', completed: files.length, total: files.length, unit: 'files' });
    } finally {
      save(lib); // also when cancelled: finished documents are kept
    }
    return result;
  }

  async function reindex({ library }, emit, signal) {
    const lib = find(library);
    if (!lib) throw new Error('Library not found.');
    const paths = lib.meta.docs.map((d) => d.path).filter((p) => fs.existsSync(p));
    if (!paths.length) throw new Error('The original files are no longer there, so there is nothing to re-index.');
    wipe(lib);
    return indexPaths({ library: lib.meta.id, paths, force: true }, emit, signal);
  }

  /* ---------- searching ---------- */
  async function search({ library, query, k = 5, maxChars = 0, signal }) {
    const lib = find(library);
    if (!lib) throw new Error(`Library "${library}" was not found.`);
    const name = lib.meta.name;
    settle(lib);
    const q = String(query || '').trim();
    if (!lib.chunks.length || !q) return { library: name, passages: [], mode: 'empty' };

    const kk = Math.min(20, Math.max(1, Math.round(+k) || 5));
    const pool = Math.max(kk * 4, 20);
    const lists = [];
    let vec = null;
    let mode = 'keyword';
    let note = '';
    const model = embedder.current();
    const stale = !!lib.meta.embedModel && lib.meta.embedModel !== model?.name;
    if (stale) note = 'This library was indexed with a different embedding model, so only exact words were searched. Re-index it for better results.';
    else if (model) {
      try {
        const pre = embedder.prefixes(model.name);
        const { vectors } = await embedder.embed([pre.query + q], { signal });
        if (vectors[0].length === lib.meta.dim) {
          vec = core.dotScores(lib.vecs, lib.meta.dim, vectors[0]);
          lists.push(core.topIndices(vec, pool, -1));
          mode = 'hybrid';
        }
      } catch (e) {
        if (e.name === 'AbortError' || signal?.aborted) throw abortError();
        note = `Meaning search failed (${e.message}), so only exact words were searched.`;
      }
    }
    lib.bm25 ||= core.buildBm25(lib.chunks.map((c) => c.t));
    const kw = core.bm25Scores(lib.bm25, q);
    const kwList = core.topIndices(kw, pool, 0);
    if (kwList.length) lists.push(kwList);

    const names = new Map(lib.meta.docs.map((d) => [d.id, d.name]));
    const best = core.rrf(lists).slice(0, kk).map((i) => ({
      file: names.get(lib.chunks[i].d) || 'unknown',
      page: lib.chunks[i].p,
      text: lib.chunks[i].t,
      score: Math.round((vec ? vec[i] : Math.min(1, kw[i] / 10)) * 1000) / 1000,
    }));
    return { library: name, passages: core.fitPassages(best, maxChars), mode, note };
  }

  /* ---------- the Library page ---------- */
  const summary = (meta) => {
    const model = embedder.current();
    return {
      id: meta.id,
      name: meta.name,
      docs: meta.docs.length,
      failed: meta.docs.filter((d) => d.error).length,
      chunks: meta.chunkCount || 0,
      updated: meta.updated || meta.created,
      embedModel: meta.embedModel || '',
      stale: !!(meta.chunkCount && meta.embedModel && meta.embedModel !== model?.name),
    };
  };

  function list() {
    return listIds().map(readMeta).filter(Boolean).sort((a, b) => (b.updated || 0) - (a.updated || 0)).map(summary);
  }

  function create(name) {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Give the library a name.');
    if (listIds().map(readMeta).some((m) => m?.name.toLowerCase() === clean.toLowerCase())) throw new Error('A library with that name already exists.');
    const meta = { id: crypto.randomBytes(6).toString('hex'), name: clean, created: Date.now(), updated: Date.now(), embedModel: '', dim: 0, chunkCount: 0, docs: [] };
    fs.mkdirSync(dirOf(meta.id), { recursive: true });
    writeAtomic(path.join(dirOf(meta.id), 'lib.json'), JSON.stringify(meta));
    return summary(meta);
  }

  function rename({ id, name }) {
    const lib = find(id);
    if (!lib) throw new Error('Library not found.');
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Give the library a name.');
    if (listIds().map(readMeta).some((m) => m && m.id !== lib.meta.id && m.name.toLowerCase() === clean.toLowerCase())) throw new Error('A library with that name already exists.');
    lib.meta.name = clean;
    save(lib);
    return summary(lib.meta);
  }

  function remove({ id }) {
    const lib = find(id);
    if (!lib) return false;
    cache.delete(lib.meta.id);
    fs.rmSync(dirOf(lib.meta.id), { recursive: true, force: true });
    return true;
  }

  const docs = ({ id }) => {
    const lib = find(id);
    if (!lib) throw new Error('Library not found.');
    return lib.meta.docs.map((d) => ({ ...d, missing: !fs.existsSync(d.path) }));
  };

  function removeDoc({ id, docId }) {
    const lib = find(id);
    if (!lib) throw new Error('Library not found.');
    removeDocChunks(lib, docId);
    if (!lib.chunks.length) lib.meta.dim = 0;
    save(lib);
    return summary(lib.meta);
  }

  async function pickFiles() {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: 'Documents', extensions: [...core.DOC_EXT, ...core.TEXT_EXT].map((e) => e.slice(1)) },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return r.canceled ? [] : r.filePaths;
  }

  function status() {
    const cur = embedder.current();
    return {
      model: cur?.name || '',
      chosen: cfg().embedModel || '',
      models: embedder.installed().map((m) => ({ name: m.name, size: m.size })),
      running: embedder.running(),
    };
  }

  function setEmbedModel({ name }) {
    const m = models.find(name);
    if (!m) throw new Error('Model not found.');
    m.embedding = true; // choosing it here makes it an embedding model, whatever its name looks like
    cfg().embedModel = m.name;
    persist();
    embedder.stop();
    return status();
  }

  return {
    list, create, rename, remove, docs, removeDoc, pickFiles, status, setEmbedModel, noteEmbedModel,
    search, indexPaths, reindex, ensureEmbedModel, extract, _test: { collectFiles, extract },
  };
};
