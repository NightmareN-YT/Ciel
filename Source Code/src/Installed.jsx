import { useState } from 'react';
import { gb } from './api.js';

const E = (name, args) => window.shell.engine(name, args);
const clean = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

// "Installed" tab: the engine, and the models you can use right now.
export default function Installed({ settings, setSettings, status, installed, reload, jobs, startSetup, onBrowse }) {
  const [msg, setMsg] = useState('');

  const act = async (fn, ok) => {
    setMsg('');
    try {
      const r = await fn();
      if (ok) setMsg(typeof ok === 'function' ? ok(r) : ok);
    } catch (e) { setMsg(clean(e)); }
    reload();
  };

  const installEngine = () =>
    jobs.enqueue({
      key: 'install',
      title: 'Installing the engine',
      run: (cb) => window.shell.task('install', { backend: settings.backend }, cb),
      doneMessage: 'Engine installed.',
    });

  const remove = async (m) => {
    if (!window.confirm(`Remove ${m.name} from Ciel?`)) return;
    const del = m.managed && window.confirm('Also delete the model file from disk?');
    act(() => E('removeModel', { name: m.name, deleteFile: del }), `Removed ${m.name}`);
  };

  const setupRunning = jobs.keys.has('setup');
  const installing = jobs.keys.has('install');

  return (
    <div>
      {(!status?.installed || installed.length === 0) && (
        <div className="card setup">
          <strong>Quick setup</strong>
          <p>
            {status?.installed
              ? 'One click: uses a model you already have (including your Ollama models) or downloads one that fits this PC, then loads it to make sure it works.'
              : 'One click: installs the engine for your GPU, uses your Ollama models or downloads one that fits this PC, then loads it to make sure it works.'}
          </p>
          <button className="primary" onClick={startSetup} disabled={setupRunning}>
            {setupRunning ? 'Setting up…' : 'Set up everything'}
          </button>
        </div>
      )}

      <h2>Engine</h2>
      <div className="card">
        {status?.installed ? (
          <p>
            <strong>Ready</strong>
            {status.source === 'custom'
              ? ' · using your own llama-server.exe'
              : status.source === 'downloaded'
              ? ` · updated copy, llama.cpp ${status.tag} (${status.backend})`
              : ` · built into Ciel, llama.cpp ${status.tag} (${status.backend})`}
            {status.running ? ` · loaded: ${status.running.name}` : ' · no model loaded'}
          </p>
        ) : (
          <p>The engine that runs models on this computer isn't installed yet.</p>
        )}
        <div className="inline wrap">
          <button className={status?.installed ? '' : 'primary'} onClick={installEngine} disabled={installing}>
            {installing ? 'Installing…' : status?.installed ? 'Check for a newer engine' : 'Install engine'}
          </button>
          {status?.source === 'downloaded' && status?.bundled?.length > 0 && (
            <button onClick={() => act(() => E('useBundled'), 'Switched back to the engine built into Ciel.')}>
              Use the built-in version
            </button>
          )}
          {status?.running && <button onClick={() => act(() => E('unload'))}>Unload model</button>}
        </div>
        {!status?.installed && (
          <p className="muted">
            This build of Ciel doesn't include the engine, so it will be downloaded: the NVIDIA CUDA build is roughly 600 MB,
            Vulkan about 50 MB. You can also point Settings at your own llama-server.exe.
          </p>
        )}
      </div>

      {msg && <p className="msgline">{msg}</p>}

      <h2>Your models</h2>
      {installed.length === 0 && (
        <p className="muted">
          No models yet. Add a .gguf file, import from Ollama, or <button className="link" onClick={onBrowse}>browse and download one</button>.
        </p>
      )}
      <ul className="rows">
        {installed.map((m) => {
          const loaded = status?.running?.name === m.name;
          return (
            <li key={m.name}>
              <div className="row-main">
                <div>
                  <strong>{m.name}</strong>
                  {settings.model === m.name && <span className="tag">in use</span>}
                  {m.mmproj && <span className="tag">vision</span>}
                  <div className="muted">
                    {gb(m.size)} GB{m.params ? ` · ${m.params}` : ''}{m.quant ? ` · ${m.quant}` : ''}
                    {m.missing ? ' · file missing' : loaded ? ' · loaded' : ''}
                  </div>
                </div>
                <div className="row-actions">
                  <button onClick={() => setSettings((s) => ({ ...s, model: m.name }))}>Use</button>
                  {loaded ? (
                    <button onClick={() => act(() => E('unload'))}>Unload</button>
                  ) : (
                    <button disabled={m.missing} onClick={() => act(() => E('load', { name: m.name }), `Loaded ${m.name}`)}>Load</button>
                  )}
                  <button className="danger" onClick={() => remove(m)}>Remove</button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      <div className="inline wrap">
        <button className="primary" onClick={onBrowse}>Browse and download models</button>
        <button onClick={() => act(() => E('pickModels'), (r) => (r.length ? `Added ${r.join(', ')}` : ''))}>Add .gguf file…</button>
        <button
          onClick={() =>
            act(
              () => E('importOllama'),
              (r) => `Imported ${r.added} model(s) from ${r.folder}. If one fails to load, download a GGUF of it instead.`
            )
          }
        >
          Import from Ollama
        </button>
        <button onClick={() => act(() => E('openModelsDir'))}>Open models folder</button>
      </div>
    </div>
  );
}
