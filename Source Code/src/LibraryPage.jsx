import { useCallback, useEffect, useState } from 'react';
import Downloads from './Downloads.jsx';
import PageHeader from './PageHeader.jsx';
import { call as E, cleanError as clean } from './util.js';

const TOP_K = [3, 4, 5, 6, 8, 10];
const ago = (t) => {
  if (!t) return '';
  const m = Math.floor((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} d ago`;
};

// One library: its documents, adding more, and a box to try a search.
function Library({ lib, jobs, settings, reload, report }) {
  const [open, setOpen] = useState(false);
  const [docs, setDocs] = useState([]);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState(null);
  const [searching, setSearching] = useState(false);
  const [name, setName] = useState(null); // while renaming
  const indexing = jobs.keys.has('rag:' + lib.id);

  const loadDocs = useCallback(() => E('ragDocs', { id: lib.id }).then(setDocs).catch((e) => report(clean(e))), [lib.id, report]);
  useEffect(() => { if (open) loadDocs(); }, [open, lib.chunks, lib.docs, loadDocs]);

  const index = (task, args, title) =>
    jobs.enqueue({
      key: 'rag:' + lib.id,
      title,
      run: (cb) =>
        window.shell.task(task, { library: lib.id, ...args }, (p) => {
          if (!p.result) return cb(p);
          const r = p.result;
          report(
            `${lib.name}: ${r.added} added, ${r.skipped} unchanged` +
              (r.failed.length ? `, ${r.failed.length} could not be read (${r.failed.slice(0, 3).map((f) => `${f.name}: ${f.error}`).join('; ')}${r.failed.length > 3 ? '; …' : ''})` : '') + '.'
          );
        }),
      doneMessage: 'Done. Pick this library in a chat to use it.',
    });

  const add = async (pick) => {
    try {
      const picked = await pick();
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (paths.length) index('rag-index', { paths }, `Indexing “${lib.name}”`);
    } catch (e) { report(clean(e)); }
  };

  const doSearch = async () => {
    if (!q.trim()) return;
    setSearching(true);
    try { setHits(await E('ragSearch', { library: lib.id, query: q, k: +settings.ragTopK || 5 })); } catch (e) { report(clean(e)); }
    setSearching(false);
  };

  const act = async (fn) => {
    try { await fn(); } catch (e) { report(clean(e)); }
    reload();
  };

  return (
    <div className="card lib">
      <div className="row-main">
        <div>
          {name === null ? <strong>{lib.name}</strong> : (
            <span className="inline">
              <input autoFocus value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && act(async () => { await E('ragRename', { id: lib.id, name }); setName(null); })} />
              <button onClick={() => act(async () => { await E('ragRename', { id: lib.id, name }); setName(null); })}>Save</button>
              <button onClick={() => setName(null)}>Cancel</button>
            </span>
          )}
          <div className="muted">
            {lib.docs} document{lib.docs === 1 ? '' : 's'} · {lib.chunks} passages{lib.updated ? ` · updated ${ago(lib.updated)}` : ''}
            {lib.failed ? ` · ${lib.failed} unreadable` : ''}
          </div>
        </div>
        <div className="row-actions">
          <button className="primary" disabled={indexing} onClick={() => add(() => E('ragPickFiles'))}>Add files…</button>
          <button disabled={indexing} onClick={() => add(() => E('pickFolder'))}>Add folder…</button>
        </div>
      </div>

      {indexing && <p className="muted">Indexing… you can leave this page; progress shows in the sidebar.</p>}
      {lib.stale && (
        <div className="notice">
          Your embedding model changed since this library was indexed, so searches only match exact words until you re-index.
          <button className="link" disabled={indexing} onClick={() => index('rag-reindex', {}, `Re-indexing “${lib.name}”`)}> Re-index now</button>
        </div>
      )}

      <div className="inline wrap">
        <button onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? 'Hide documents' : 'Show documents'}</button>
        <button disabled={indexing || !lib.docs} onClick={() => index('rag-reindex', {}, `Re-indexing “${lib.name}”`)} title="Read every document again">Re-index</button>
        <button onClick={() => setName(lib.name)}>Rename</button>
        <button className="danger" onClick={() => window.confirm(`Delete the library “${lib.name}”? Your original files are not touched.`) && act(() => E('ragRemove', { id: lib.id }))}>Delete</button>
      </div>

      {open && (
        <ul className="rows lib-docs">
          {docs.length === 0 && <li className="muted">No documents yet. Add files or a folder.</li>}
          {docs.map((d) => (
            <li key={d.id}>
              <div className="row-main">
                <div>
                  <span className="doc-name" title={d.path}>{d.name}</span>
                  {d.error ? <span className="bad"> · {d.error}</span> : <span className="muted"> · {d.chunks} passages</span>}
                  {d.missing && <span className="muted"> · original file moved or deleted</span>}
                </div>
                <button className="link" onClick={() => act(async () => { await E('ragRemoveDoc', { id: lib.id, docId: d.id }); loadDocs(); })}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {lib.chunks > 0 && (
        <div className="lib-test">
          <div className="inline">
            <input value={q} placeholder="Try a search to see what the model would be given" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()} />
            <button onClick={doSearch} disabled={searching || !q.trim()}>{searching ? 'Searching…' : 'Search'}</button>
          </div>
          {hits && (
            <div className="hits">
              {hits.note && <p className="muted warn">{hits.note}</p>}
              {hits.passages.length === 0 && <p className="muted">Nothing found.</p>}
              {hits.passages.map((p, i) => (
                <div key={i} className="passage">
                  <div className="muted">[{i + 1}] {p.file}{p.page ? ` · page ${p.page}` : ''} · relevance {p.score}</div>
                  <div>{p.text.length > 420 ? p.text.slice(0, 420) + '…' : p.text}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// "Library": collections of your documents the model can answer from. Everything stays on this computer.
export default function LibraryPage({ settings, setSettings, jobs, version, onBack, onChanged, embedded = false }) {
  const [libs, setLibs] = useState([]);
  const [emb, setEmb] = useState(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      setLibs(await E('ragList'));
      setEmb(await E('ragStatus'));
      onChanged?.();
    } catch (e) { setError(clean(e)); }
  }, [onChanged]);
  useEffect(() => { reload(); }, [version, reload]);
  const report = useCallback((t) => { setError(''); setMsg(t); }, []);

  const create = async () => {
    setError('');
    try {
      await E('ragCreate', { name });
      setName('');
      reload();
    } catch (e) { setError(clean(e)); }
  };
  const pickModel = async (n) => {
    try { setEmb(await E('ragSetEmbedModel', { name: n })); reload(); } catch (e) { setError(clean(e)); }
  };

  return (
    <div className={embedded ? '' : 'page'}>
      {!embedded && <PageHeader title="Library" onBack={onBack} />}
      <p className="muted">
        Add your documents (PDF, Word, text, Markdown, code) and the model can answer from them. Ciel finds the passages that match your
        question and gives them to the model, with the file and page, so you can check where an answer came from. Pick a library at the top
        of a chat to use it. Everything stays on this computer.
      </p>

      <div className="card">
        <h2>Search model</h2>
        {emb?.model ? (
          <div className="inline wrap">
            <select value={emb.model} onChange={(e) => pickModel(e.target.value)} aria-label="Embedding model">
              {emb.models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
            </select>
            <span className="muted">Turns text into numbers for searching by meaning. Runs on the CPU, so it doesn't use your GPU memory.</span>
          </div>
        ) : (
          <p>
            Ciel downloads a small search model (about 150 MB) the first time you add documents. You can pick a different one under
            Models → Browse and download → Embedding models.
          </p>
        )}
        <label className="inline-field">
          Passages given to the model per question
          <select value={settings.ragTopK} onChange={(e) => setSettings((s) => ({ ...s, ragTopK: +e.target.value }))}>
            {TOP_K.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <p className="muted small">More passages means more of your documents are visible to the model, but uses more of the context window. Ciel keeps them within about a third of it.</p>
      </div>

      <Downloads jobs={jobs} />
      {msg && <p className="msgline">{msg}</p>}
      {error && <div className="error">{error}</div>}

      <h2>Your libraries</h2>
      <div className="card">
        <div className="inline">
          <input value={name} placeholder="Name a new library, e.g. Course notes" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && name.trim() && create()} />
          <button className="primary" disabled={!name.trim()} onClick={create}>Create</button>
        </div>
      </div>
      {libs.length === 0 && <p className="muted">No libraries yet. Create one above, then add files or a folder.</p>}
      {libs.map((l) => <Library key={l.id} lib={l} jobs={jobs} settings={settings} reload={reload} report={report} />)}
    </div>
  );
}
