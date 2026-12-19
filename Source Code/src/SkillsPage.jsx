import { Fragment, useCallback, useEffect, useState } from 'react';
import PageHeader from './PageHeader.jsx';
import ToolsStatus from './ToolsStatus.jsx';
import { call as E, cleanError as clean, runTask } from './util.js';

// Skills: instructions (and scripts) for kinds of tasks. The model sees each skill's name and description and
// loads the full instructions only when a request matches. Same format as other agents (a folder with SKILL.md).
export default function SkillsPage({ onBack, settings, setSettings, embedded = false }) {
  const [skills, setSkills] = useState([]);
  const [edit, setEdit] = useState(null); // { name, text, source, files, error }
  const [draft, setDraft] = useState('');
  const [creating, setCreating] = useState({ name: '', description: '' });
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(null); // { name, text } while a skill is being loaded

  // Loading installs the libraries the skill needs (and Python itself the first time), then turns it on.
  const load = async (s) => {
    setError(''); setMsg('');
    setBusy({ name: s.name, text: 'Starting' });
    try {
      if (s.requirements.length) {
        const py = await E('pyStatus');
        if (!py.installed) {
          const r = await runTask('py-install', {}, (p) => setBusy({ name: s.name, text: `Setting up Python (one time): ${p.status}` }));
          if (r.error) throw new Error(r.error);
        }
      }
      const r = await runTask('skill-load', { name: s.name }, (p) => setBusy({ name: s.name, text: p.status }));
      if (r.error) throw new Error(r.error);
      setMsg(`“${s.name}” is loaded. The model can use it now.`);
    } catch (e) { setError(`Could not load “${s.name}”: ${clean(e)}`); }
    setBusy(null);
    load_();
  };

  const load_ = useCallback(() => E('skillList').then(setSkills).catch((e) => setError(clean(e))), []);
  useEffect(() => { load_(); }, [load_]);

  const act = async (fn, ok) => {
    setError(''); setMsg('');
    try { const r = await fn(); if (ok) setMsg(typeof ok === 'function' ? ok(r) : ok); await load_(); return r; } catch (e) { setError(clean(e)); }
  };
  const open = (name) => act(async () => { const r = await E('skillRaw', { name }); setEdit(r); setDraft(r.text); });
  const dirty = edit && draft !== edit.text;

  return (
    <div className={embedded ? '' : 'page'}>
      {!embedded && <PageHeader title="Skills" onBack={onBack} />}
      {settings && <ToolsStatus settings={settings} setSettings={setSettings} />}
      <p className="muted">
        A skill teaches the model how to do one kind of task well, for example converting images or editing Word files. Skills start
        <strong> unloaded</strong>: the model only knows their names. <strong>Load</strong> one and Ciel installs the libraries it needs (in a folder
        of its own, so skills never interfere with each other), and the model gets its instructions when a request matches. If the model
        wants a skill that isn't loaded, it asks you first. Type <code>/skill-name</code> at the start of a message to use one directly.
        Skills use the open SKILL.md format, so skills written for other tools work here.
      </p>
      {msg && <p className="msgline">{msg}</p>}
      {error && <div className="error">{error}</div>}

      {edit ? (
        <div className="card">
          <div className="row-main">
            <div><strong>{edit.name}</strong> <span className="tag">{edit.source === 'user' ? 'yours' : 'built in'}</span></div>
            <button onClick={() => setEdit(null)}>Close</button>
          </div>
          {edit.error && <div className="error">{edit.error}</div>}
          <textarea className="skill-editor" rows={18} value={draft} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
          <div className="inline wrap">
            <button className="primary" disabled={!dirty} onClick={() => act(async () => { const r = await E('skillSave', { name: edit.name, text: draft }); setEdit(r); setDraft(r.text); }, 'Saved.')}>Save</button>
            <button disabled={!dirty} onClick={() => setDraft(edit.text)}>Undo changes</button>
          </div>
          {edit.source === 'builtin' && <p className="muted small">Saving a built-in skill makes your own copy, which replaces it. Remove your copy to go back to the original.</p>}
          {edit.files.length > 0 && <p className="muted small">Also in this skill: {edit.files.join(', ')}</p>}
          <p className="muted small">Folder: {edit.dir}</p>
        </div>
      ) : (
        <>
          <div className="card">
            <h2>Add a skill</h2>
            <div className="inline wrap">
              <button onClick={async () => { const p = await E('pickFolder'); if (p) act(() => E('skillImport', { path: p }), (r) => `Added “${r.name}”.`); }}>Import a folder…</button>
              <button onClick={async () => { const p = await E('skillPickZip'); if (p) act(() => E('skillImport', { path: p }), (r) => `Added “${r.name}”.`); }}>Import a .zip…</button>
            </div>
            <p className="muted small">Only add skills from people you trust: a skill can tell the model to run code. You are still asked before any code runs.</p>
            <div className="inline wrap">
              <input value={creating.name} placeholder="new-skill-name" onChange={(e) => setCreating({ ...creating, name: e.target.value })} />
              <input value={creating.description} placeholder="What it does and when to use it" onChange={(e) => setCreating({ ...creating, description: e.target.value })} />
              <button disabled={!creating.name.trim()} onClick={() => act(async () => { const r = await E('skillCreate', creating); setCreating({ name: '', description: '' }); setEdit(r); setDraft(r.text); })}>Create</button>
            </div>
            <p className="muted small">Or ask the model: “help me create a skill for …” (it uses the skill-creator skill).</p>
          </div>

          {[['Loaded', skills.filter((s) => s.loaded)], ['Available to load', skills.filter((s) => !s.loaded)]].map(([title, group]) => (
            group.length > 0 && (
              <Fragment key={title}>
                <h2>{title} ({group.length})</h2>
                {group.map((s) => (
                  <div key={s.name} className="card skill">
                    <div className="row-main">
                      <div>
                        <strong>{s.name}</strong> <span className="tag">{s.source === 'user' ? 'yours' : 'built in'}</span>
                        {s.error ? <div className="bad">{s.error}</div> : <div className="muted">{s.description}</div>}
                        {!s.error && !s.loaded && (
                          <div className="muted small">{s.requirements.length ? `Installs: ${s.requirements.join(', ')}` : 'Nothing to install.'}</div>
                        )}
                        {busy?.name === s.name && <div className="muted small" role="status">{busy.text}…</div>}
                      </div>
                      <div className="row-actions">
                        {!s.error && !s.loaded && <button className="primary" disabled={!!busy} onClick={() => load(s)}>{busy?.name === s.name ? 'Loading…' : 'Load'}</button>}
                        {!s.error && s.loaded && (
                          <button disabled={!!busy} title="Turn it off and delete the libraries it installed" onClick={() => act(() => E('skillUnload', { name: s.name }), `“${s.name}” is unloaded and its libraries are deleted.`)}>Unload</button>
                        )}
                        <button onClick={() => open(s.name)}>{s.source === 'user' ? 'Edit' : 'View'}</button>
                        {s.source === 'user' && (
                          <button className="danger" onClick={() => window.confirm(`Remove the skill “${s.name}”?`) && act(() => E('skillRemove', { name: s.name }))}>Remove</button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </Fragment>
            )
          ))}
          {skills.length === 0 && <p className="muted">No skills yet.</p>}
        </>
      )}
    </div>
  );
}
