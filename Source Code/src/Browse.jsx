import { useEffect, useMemo, useState } from 'react';
import { GB, call as E, cleanError as clean, gb } from './util.js';
import { SIZE_BUCKETS, activeFromName, assessFit, canRun, estimateQ4Bytes, fmtParams, recommend, resolveParams } from './fit.js';


const SORTS = [
  ['downloads', 'Most downloaded'],
  ['trendingScore', 'Trending'],
  ['likes', 'Most liked'],
  ['lastModified', 'Recently updated'],
];
const SIZES = [
  ['any', 'Any size'],
  ['xs', 'Up to 2B'],
  ['s', '3–4B'],
  ['m', '5–9B'],
  ['l', '10–20B'],
  ['xl', '21B and up'],
];
const FITS = [
  ['can', 'Can run on this PC'],
  ['gpu', 'Fully on GPU (fast)'],
  ['any', 'Show everything'],
];

const isVision = (m) => m.pipeline === 'image-text-to-text' || m.tags.includes('image-text-to-text');
const ago = (iso) => {
  if (!iso) return '';
  const d = Math.floor((Date.now() - new Date(iso)) / 86400000);
  return d < 1 ? 'today' : d < 30 ? `${d}d ago` : d < 365 ? `${Math.floor(d / 30)}mo ago` : `${Math.floor(d / 365)}y ago`;
};

function Files({ repo, paramsB, fitCtx, disk, jobs, installedFiles, onDownload }) {
  const [files, setFiles] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    let on = true;
    E('hfFiles', { repo }).then((f) => on && setFiles(f)).catch((e) => on && setErr(clean(e)));
    return () => { on = false; };
  }, [repo]);

  if (err) return <p className="msgline">{err}</p>;
  if (!files) return <p className="muted">Loading files…</p>;
  if (!files.length) return <p className="muted">No .gguf files at the top level of this repository.</p>;

  const vision = files.filter((f) => f.mmproj);
  const models = files.filter((f) => !f.mmproj).sort((a, b) => a.size - b.size);
  const fitOf = (f) => assessFit({ sizeBytes: f.size, paramsB, ...fitCtx });
  const best = recommend(models, fitOf);
  const room = (f) => f.size > Math.max(0, disk.free - 0.5 * GB);

  const row = (f, fit) => {
    const active = jobs.keys.has(`dl:${repo}/${f.file}`);
    return (
      <li key={f.file}>
        <div className="row-main">
          <div>
            {f.file}
            {f.file === best && <span className="tag">best for your PC</span>}
            {installedFiles.has(f.file) && <span className="tag">installed</span>}
            <div className="muted">
              {gb(f.size)} GB{f.quant ? ` · ${f.quant}` : ''}
              {f.split ? ' · split into parts, not supported yet' : ''}
              {room(f) ? ` · not enough disk space (${gb(disk.free)} GB free)` : ''}
            </div>
          </div>
          <div className="row-actions">
            {fit && <span className={'fit ' + fit.level} title={`Needs about ${gb(fit.needBytes)} GB`}>{fit.label}</span>}
            <button disabled={f.split || room(f) || active || installedFiles.has(f.file)} onClick={() => onDownload(repo, f.file)}>
              {active ? 'In downloads' : 'Download'}
            </button>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="files">
      <ul className="rows compact">{models.map((f) => row(f, fitOf(f)))}</ul>
      {vision.length > 0 && (
        <>
          <p className="muted">Vision files (needed to send images to this model):</p>
          <ul className="rows compact">{vision.map((f) => row(f, null))}</ul>
        </>
      )}
    </div>
  );
}

// "Browse and download" tab. `specs` is { vramTotal, ramTotal } in bytes.
export default function Browse({ settings, specs, disk, installed, jobs, engineReady, onRefresh }) {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('downloads');
  const [size, setSize] = useState('any');
  const [fit, setFit] = useState('can');
  const [vision, setVision] = useState(false);
  const [hideInstalled, setHideInstalled] = useState(false);
  const [limit, setLimit] = useState(100);
  const [open, setOpen] = useState(null);
  const [kind, setKind] = useState('chat'); // 'chat' | 'embedding' (embedding models power Library search)
  const embed = kind === 'embedding';

  const ctx = +settings.options.num_ctx || 4096;
  const kv = settings.kvCache || 'f16';
  const fitCtx = useMemo(() => ({ ctx, kv, specs }), [ctx, kv, specs]);

  const loadList = async () => {
    setLoading(true);
    setError('');
    try { setList(await E('hfList', { q: query, sort, limit, embedding: embed })); } catch (e) { setError(clean(e)); }
    setLoading(false);
  };
  // reload only when the search inputs change (loadList is recreated every render)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { loadList(); }, [query, sort, limit, kind]);

  const installedRepos = useMemo(() => new Set(installed.map((m) => m.repo).filter(Boolean)), [installed]);
  const installedFiles = useMemo(() => new Set(installed.map((m) => m.path.split(/[\\/]/).pop())), [installed]);

  const rows = useMemo(
    () =>
      list.map((m) => {
        const paramsB = resolveParams(m);
        const est = paramsB ? estimateQ4Bytes(paramsB) : 0;
        return {
          ...m,
          paramsB,
          est,
          fit: specs ? assessFit({ sizeBytes: est, paramsB, ...fitCtx }) : { level: 'unknown', label: 'Checking your PC…' },
          vision: isVision(m),
          installed: installedRepos.has(m.id),
        };
      }),
    [list, specs, fitCtx, installedRepos]
  );

  // embedding models are all small and run on the CPU, so the size and fit filters don't apply to them
  const shown = rows.filter(
    (r) =>
      embed ? !hideInstalled || !r.installed :
      SIZE_BUCKETS[size](r.paramsB) &&
      (fit === 'any' || (fit === 'gpu' ? r.fit.level === 'gpu' : canRun(r.fit) || r.fit.level === 'unknown')) &&
      (!vision || r.vision) &&
      (!hideInstalled || !r.installed)
  );

  const download = (repo, file) =>
    jobs.enqueue({
      key: `dl:${repo}/${file}`,
      title: `Downloading ${file}`,
      run: (cb) => window.shell.task('download', { repo, file, role: embed ? 'embedding' : undefined }, cb),
      doneMessage: embed
        ? `${file} downloaded. Find it under Installed, then choose "Use for Library".`
        : `${file} downloaded. Find it under Installed, then Load and Use it.`,
    });

  return (
    <div>
      {!engineReady && (
        <p className="msgline">The engine isn't installed yet, so downloaded models can't run until you set it up (Installed tab).</p>
      )}
      <div className="hub-controls">
        <div className="inline">
          <select className="kind" value={kind} onChange={(e) => { setKind(e.target.value); setOpen(null); }} aria-label="Kind of model">
            <option value="chat">Chat models</option>
            <option value="embedding">Embedding models (Library)</option>
          </select>
          <input value={q} placeholder={embed ? 'Search embedding models, e.g. nomic, bge, e5, qwen3 embedding' : 'Search models, e.g. qwen, gemma, llama, coder'}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && setQuery(q.trim())} />
          <button className="primary" onClick={() => setQuery(q.trim())}>Search</button>
          <button onClick={() => { onRefresh(); loadList(); }} disabled={loading}>Refresh</button>
        </div>
        <div className="filters">
          <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
            {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {!embed && (
            <>
              <select value={size} onChange={(e) => setSize(e.target.value)} aria-label="Model size">
                {SIZES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <select value={fit} onChange={(e) => setFit(e.target.value)} aria-label="Fit">
                {FITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
              <label className="check"><input type="checkbox" checked={vision} onChange={(e) => setVision(e.target.checked)} /> Vision</label>
            </>
          )}
          <label className="check"><input type="checkbox" checked={hideInstalled} onChange={(e) => setHideInstalled(e.target.checked)} /> Hide installed</label>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {embed && (
        <p className="muted">
          Embedding models turn your documents into numbers so Library can search by meaning. They are small (about 50–600 MB) and run on
          the CPU, so they don't take GPU memory from your chat model. Ciel already downloads one automatically the first time you add
          documents; this is for choosing a different one (for example a multilingual one).
        </p>
      )}
      <p className="muted">
        {loading ? 'Loading…' : `Showing ${shown.length} of ${list.length} models${query ? ` for “${query}”` : ''}`}
      </p>

      <ul className="rows">
        {shown.map((m) => (
          <li key={m.id}>
            <button className="hub-row" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>
              <div>
                <strong>{m.id}</strong>
                {m.vision && <span className="tag">vision</span>}
                {m.installed && <span className="tag">installed</span>}
                <div className="muted">
                  {m.paramsB ? `${fmtParams(m.paramsB)} params` : 'size not listed'}
                  {activeFromName(m.id) ? ` (${fmtParams(activeFromName(m.id))} active)` : ''}
                  {m.est ? ` · about ${gb(m.est)} GB at Q4` : ''} · {m.downloads.toLocaleString()} downloads · {m.likes.toLocaleString()} likes
                  {m.updated ? ` · updated ${ago(m.updated)}` : ''}
                </div>
              </div>
              {embed ? <span className="fit gpu">Small, runs on CPU</span> : <span className={'fit ' + m.fit.level}>{m.fit.label}</span>}
            </button>
            {open === m.id && (
              <Files repo={m.id} paramsB={m.paramsB} fitCtx={fitCtx} disk={disk} jobs={jobs}
                installedFiles={installedFiles} onDownload={download} />
            )}
          </li>
        ))}
      </ul>
      {!loading && shown.length === 0 && !error && (
        <p className="muted">Nothing matches these filters. Try “Show everything”, a wider size range, or a different search.</p>
      )}
      {!loading && list.length >= limit && <button onClick={() => setLimit((n) => n + 100)}>Load more</button>}
    </div>
  );
}
