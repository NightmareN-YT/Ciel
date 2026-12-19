import { useCallback, useEffect, useMemo, useState } from 'react';
import { call as E, cleanError as clean } from './util.js';

const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });

// Library → Files: every file the model made, and every file you attached, across all chats. Deleting here deletes the
// file from your computer, so the model cannot open it in any chat any more.
export default function FilesPage({ chats }) {
  const [files, setFiles] = useState(null);
  const [filter, setFilter] = useState('created'); // 'created' | 'attached' | 'all'
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(() => E('wsAll').then(setFiles).catch((e) => setError(clean(e))), []);
  useEffect(() => { load(); }, [load]);

  const titles = useMemo(() => new Map(chats.map((c) => [c.id, c.title])), [chats]);
  const shown = (files || []).filter((f) => filter === 'all' || f.kind === filter);
  const groups = useMemo(() => {
    const m = new Map();
    for (const f of shown) m.set(f.chatId, [...(m.get(f.chatId) || []), f]);
    return [...m.entries()]; // newest chat first: files are already newest first
  }, [files, filter]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (fn, ok) => {
    setError(''); setMsg('');
    try { await fn(); if (ok) setMsg(ok); } catch (e) { setError(clean(e)); }
    load();
  };
  const del = (f) => {
    if (!window.confirm(`Delete “${f.name}” from your computer?\n\nThe model will not be able to open it again, in any chat. Text from it that is already in a conversation stays in that conversation.`)) return;
    act(() => E('wsDelete', { chatId: f.chatId, path: f.path }), `Deleted “${f.name}”.`);
  };
  const total = shown.reduce((n, f) => n + f.size, 0);

  return (
    <div>
      <p className="muted">
        Files the model created for you (results) and files you attached, from all your chats. <strong>Delete</strong> removes a file
        from your computer for good, so the model can no longer see it in any chat. Your own original files are never touched: these are
        the copies Ciel keeps for each chat.
      </p>
      <div className="inline wrap">
        {[['created', 'Made by the model'], ['attached', 'Attached by you'], ['all', 'All']].map(([id, label]) => (
          <button key={id} className={filter === id ? 'primary' : ''} onClick={() => setFilter(id)}>{label}</button>
        ))}
        {files && <span className="muted">{shown.length} file{shown.length === 1 ? '' : 's'} · {size(total)}</span>}
      </div>
      {msg && <p className="msgline">{msg}</p>}
      {error && <div className="error">{error}</div>}
      {files && shown.length === 0 && <p className="muted">Nothing here yet. Ask the model to make something, for example “make a CSV of 50 fake customers”.</p>}
      {groups.map(([chatId, list]) => (
        <div key={chatId} className="card">
          <h2>{titles.get(chatId) || 'A chat that was deleted'}</h2>
          <ul className="rows">
            {list.map((f) => (
              <li key={f.path}>
                <div className="row-main">
                  <div>
                    <span className="doc-name">{f.name}</span> <span className="tag">{f.kind === 'created' ? 'made by the model' : 'attached'}</span>
                    <div className="muted small">{size(f.size)} · {when(f.mtime)} · {f.path}</div>
                  </div>
                  <div className="row-actions">
                    <button onClick={() => act(() => E('wsOpen', { chatId, path: f.path }))}>Open</button>
                    <button onClick={() => act(() => E('wsSaveAs', { chatId, path: f.path }), 'Saved a copy.')}>Save as…</button>
                    <button onClick={() => act(() => E('wsShow', { chatId, path: f.path }))}>Show in folder</button>
                    <button className="danger" onClick={() => del(f)}>Delete</button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
