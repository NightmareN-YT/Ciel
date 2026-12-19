import { useCallback, useEffect, useState } from 'react';
import ToolsStatus from './ToolsStatus.jsx';
import { call as E, cleanError as clean, pct } from './util.js';

// Settings → Agent: tools, running code, and the Python that skills use.
export default function AgentSettings({ settings, set, setSettings, onOpenSkills }) {
  const [py, setPy] = useState(null);
  const [progress, setProgress] = useState(null);
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(() => E('pyStatus').then((s) => { setPy(s); setCustom((c) => c || (s.source === 'custom' ? s.path : '')); }).catch((e) => setError(clean(e))), []);
  useEffect(() => { load(); }, [load]);

  const install = () => {
    setError('');
    setProgress({ status: 'Starting' });
    window.shell.task('py-install', {}, (p) => {
      if (p.end) { setProgress(null); p.error ? setError(p.error) : setMsg('Python is ready.'); load(); return; }
      if (p.status) setProgress(p);
    });
  };
  const act = async (fn, ok) => {
    setError(''); setMsg('');
    try { await fn(); if (ok) setMsg(ok); } catch (e) { setError(clean(e)); }
    load();
  };
  const n = progress ? pct(progress) : null;

  return (
    <>
      <div className="card">
        <h2>Tools and skills</h2>
        <ToolsStatus settings={settings} setSettings={setSettings} />
        <p className="muted">
          With tools on, the model can read and create files in a private folder for each chat, run Python to convert or edit them,
          search your libraries, and use skills. Attach any kind of file and ask for what you need.
        </p>
        <label className="switch">
          <input type="checkbox" checked={!!settings.agent} onChange={(e) => set({ agent: e.target.checked })} />
          Let the model use tools
        </label>
        <p className="muted small">
          Tools add roughly 1,500 tokens to every request, so they switch off by themselves when the context is smaller than 6,144 tokens.
          They work best with models that support tool calling (most recent Qwen, Llama, Gemma and Mistral models do).
        </p>
        <label className="inline-field">
          When the model wants to run code
          <select value={settings.codeApproval} onChange={(e) => set({ codeApproval: e.target.value })}>
            <option value="ask">Ask me first (recommended)</option>
            <option value="auto">Run it without asking</option>
          </select>
        </label>
        <label className="inline-field">
          Most steps the model may take for one message
          <input type="number" min="1" max="50" value={settings.maxSteps} onChange={(e) => set({ maxSteps: Math.max(1, Math.min(50, +e.target.value || 12)) })} />
        </label>
        <p className="muted small">
          Reading, writing and listing files only ever touch the chat's own folder. Running code is the one thing that needs your approval, because
          a program can do anything you can. It runs with a clean environment, no internet access by default, and a time limit, but that is not a
          full sandbox: don't turn on "run it without asking" for content you don't trust.
        </p>
        <button onClick={onOpenSkills}>Manage skills (Library → Skills)…</button>
      </div>

      <div className="card">
        <h2>Python</h2>
        <p className="muted">Skills and "run Python" use their own copy of Python, so nothing on your system is changed.</p>
        {py && (
          <p className={py.installed ? 'ok' : 'muted'}>
            {py.installed
              ? `Ready${py.version ? ` · Python ${py.version}` : ''}${py.source === 'custom' ? ' · your own Python' : ''}`
              : py.supported ? 'Not installed yet. It downloads automatically the first time a model needs it (about 60 MB).' : 'Automatic setup is not available on this system. Choose your own Python below.'}
          </p>
        )}
        {py?.installed && (
          <p className="muted small">This Python starts empty. Each skill installs the libraries it needs when you load it (Library → Skills).</p>
        )}
        {progress ? (
          <p className="muted">{progress.status}{progress.steps ? ` (step ${progress.step} of ${progress.steps})` : ''}{n != null ? ` · ${n}%` : ''}</p>
        ) : (
          <div className="inline wrap">
            {py?.source !== 'custom' && py?.supported && (
              <button className={py.installed ? '' : 'primary'} onClick={install}>{py.installed ? 'Reinstall' : 'Install Python now'}</button>
            )}
            {py?.installed && py.source === 'managed' && (
              <button onClick={() => window.confirm('Remove the downloaded Python? It can be installed again later.') && act(() => E('pyRemove'))}>Remove</button>
            )}
          </div>
        )}
        <label className="inline-field">
          Or use your own Python (python.exe or python3)
          <span className="inline">
            <input value={custom} placeholder="Leave empty to use Ciel's own" onChange={(e) => setCustom(e.target.value)} />
            <button onClick={() => act(() => E('pySetCustom', { path: custom }), custom ? 'Using your Python.' : 'Using Ciel\'s own Python.')}>Save</button>
          </span>
        </label>
        <p className="muted small">If you use your own Python it needs pip: skills install their libraries into their own folders with it.</p>
        {msg && <p className="msgline">{msg}</p>}
        {error && <div className="error">{error}</div>}
      </div>
    </>
  );
}
