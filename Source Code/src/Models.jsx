import { useEffect, useState } from 'react';
import { api, gb } from './api.js';

export function OllamaModels({ models, refresh, settings, setSettings, jobs }) {
  const [running, setRunning] = useState([]);
  const [pullName, setPullName] = useState('');
  const [msg, setMsg] = useState('');
  const [info, setInfo] = useState({});
  const [form, setForm] = useState({ name: '', from: '', system: '', num_ctx: 4096, num_gpu: 99 });

  const loadRunning = async () => setRunning(await api.running());
  useEffect(() => {
    loadRunning();
    const t = setInterval(loadRunning, 4000);
    return () => clearInterval(t);
  }, []);

  const pull = () => {
    const name = pullName.trim();
    if (!name) return;
    setMsg('');
    jobs.enqueue({ key: `pull:${name}`, title: `Pulling ${name}`, run: (cb) => api.pull(name, cb), doneMessage: `Pulled ${name}` });
    setPullName('');
  };

  const createModel = () => {
    const f = form;
    if (!f.name.trim() || !f.from) return setMsg('Give the new model a name and pick a base model.');
    setMsg('');
    jobs.enqueue({
      key: `create:${f.name.trim()}`,
      title: `Creating ${f.name.trim()}`,
      run: (cb) =>
        api.create(
          { model: f.name.trim(), from: f.from, system: f.system || undefined, parameters: { num_ctx: +f.num_ctx, num_gpu: +f.num_gpu } },
          cb
        ),
      doneMessage: `Created ${f.name.trim()}`,
    });
  };

  async function remove(name) {
    if (!window.confirm(`Delete ${name} from disk?`)) return;
    const r = await api.remove(name);
    setMsg(r.ok ? `Deleted ${name}` : r.error);
    refresh();
  }

  async function toggleInfo(name) {
    if (info[name]) return setInfo((i) => ({ ...i, [name]: null }));
    const d = await api.show(name);
    setInfo((i) => ({ ...i, [name]: d || { error: 'No details available' } }));
  }

  return (
    <div className="panel">
      <h2>Installed models</h2>
      {models.length === 0 && <p className="muted">No models yet. Pull one below, for example a Qwen tag from the Ollama library.</p>}
      <ul className="rows">
        {models.map((m) => {
          const run = running.find((r) => r.name === m.name);
          const d = info[m.name];
          return (
            <li key={m.name}>
              <div className="row-main">
                <div>
                  <strong>{m.name}</strong>
                  {settings.model === m.name && <span className="tag">in use</span>}
                  <div className="muted">
                    {gb(m.size)} GB
                    {m.details?.parameter_size ? ` · ${m.details.parameter_size}` : ''}
                    {m.details?.quantization_level ? ` · ${m.details.quantization_level}` : ''}
                    {run ? ` · loaded, ${run.size ? Math.round((run.size_vram / run.size) * 100) : 0}% on GPU` : ''}
                  </div>
                </div>
                <div className="row-actions">
                  <button onClick={() => setSettings((s) => ({ ...s, model: m.name }))}>Use</button>
                  {run ? (
                    <button onClick={async () => { await api.unload(m.name); loadRunning(); }}>Unload</button>
                  ) : (
                    <button onClick={async () => { await api.load(m.name, settings.keepAlive); loadRunning(); }}>Load</button>
                  )}
                  <button onClick={() => toggleInfo(m.name)}>{d ? 'Hide' : 'Info'}</button>
                  <button className="danger" onClick={() => remove(m.name)}>Delete</button>
                </div>
              </div>
              {d && (
                <pre className="info">
                  {d.error ||
                    [
                      d.capabilities ? `capabilities: ${d.capabilities.join(', ')}` : '',
                      d.details ? `family: ${d.details.family}  format: ${d.details.format}` : '',
                      d.parameters ? `\n${d.parameters}` : '',
                    ]
                      .filter(Boolean)
                      .join('\n')}
                </pre>
              )}
            </li>
          );
        })}
      </ul>

      <h2>Pull a model</h2>
      <div className="inline">
        <input
          value={pullName}
          placeholder="model:tag"
          onChange={(e) => setPullName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && pull()}
        />
        <button className="primary" onClick={pull}>Pull</button>
      </div>

      <h2>Create a custom model</h2>
      <p className="muted">Bakes a system prompt and settings into a new model from an existing one (like a Modelfile).</p>
      <label>Name<input value={form.name} placeholder="my-model" onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
      <label>Base model
        <select value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })}>
          <option value="">Choose…</option>
          {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
        </select>
      </label>
      <label>System prompt<textarea rows={3} value={form.system} onChange={(e) => setForm({ ...form, system: e.target.value })} /></label>
      <div className="inline">
        <label>num_ctx<input type="number" value={form.num_ctx} onChange={(e) => setForm({ ...form, num_ctx: e.target.value })} /></label>
        <label>num_gpu<input type="number" value={form.num_gpu} onChange={(e) => setForm({ ...form, num_gpu: e.target.value })} /></label>
      </div>
      <button className="primary" onClick={createModel}>Create model</button>
      {msg && <p className="msgline">{msg}</p>}
    </div>
  );
}
