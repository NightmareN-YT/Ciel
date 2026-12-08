import { useMemo, useState } from 'react';
import { composeSystem, estTokens } from './prompt.js';
import { api } from './api.js';
import { DEFAULTS } from './defaults.js';

const PRESETS = {
  'Thinking, general': { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 1.5 },
  'Thinking, coding': { temperature: 0.6, top_p: 0.95, top_k: 20, presence_penalty: 0 },
  'No thinking': { temperature: 0.7, top_p: 0.8, top_k: 20, presence_penalty: 1.5 },
};

export default function Settings({ settings, setSettings }) {
  const [hostMsg, setHostMsg] = useState('');
  const set = (patch) => setSettings((s) => ({ ...s, ...patch }));
  const setIdentity = (patch) => setSettings((s) => ({ ...s, identity: { ...s.identity, ...patch } }));
  const setOpt = (patch) => setSettings((s) => ({ ...s, options: { ...s.options, ...patch } }));

  const persona = settings.personas.find((p) => p.id === settings.personaId) || settings.personas[0];
  const editPersona = (patch) =>
    setSettings((s) => ({ ...s, personas: s.personas.map((p) => (p.id === persona.id ? { ...p, ...patch } : p)) }));
  const addPersona = () => {
    const id = crypto.randomUUID();
    setSettings((s) => ({ ...s, personas: [...s.personas, { id, name: 'New persona', prompt: '' }], personaId: id }));
  };
  const deletePersona = () => {
    if (persona.id === 'default') return;
    setSettings((s) => ({ ...s, personas: s.personas.filter((p) => p.id !== persona.id), personaId: 'default' }));
  };

  const preview = useMemo(
    () => composeSystem({ persona, identity: settings.identity, note: '' }),
    [persona, settings.identity]
  );
  const tokens = estTokens(preview);
  const share = tokens / +settings.options.num_ctx;

  return (
    <div className="panel">
      <h2>About you</h2>
      <p className="muted">Sent with every chat as part of the system prompt.</p>
      <label>Name<input value={settings.identity.name} onChange={(e) => setIdentity({ name: e.target.value })} /></label>
      <label>About you
        <textarea rows={4} value={settings.identity.about} placeholder="Who you are, what you work on, what the model should know about you"
          onChange={(e) => setIdentity({ about: e.target.value })} />
      </label>
      <label>Reply style<input value={settings.identity.tone} placeholder="e.g. short and direct, no filler"
        onChange={(e) => setIdentity({ tone: e.target.value })} /></label>
      <label>Rules
        <textarea rows={3} value={settings.identity.rules} placeholder="One rule per line"
          onChange={(e) => setIdentity({ rules: e.target.value })} />
      </label>

      <h2>Personas</h2>
      <div className="inline">
        <select value={persona.id} onChange={(e) => set({ personaId: e.target.value })}>
          {settings.personas.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <button onClick={addPersona}>New</button>
        <button className="danger" onClick={deletePersona} disabled={persona.id === 'default'}>Delete</button>
      </div>
      <label>Persona name<input value={persona.name} onChange={(e) => editPersona({ name: e.target.value })} /></label>
      <label>Persona prompt
        <textarea rows={4} value={persona.prompt} placeholder="Variables: {{date}}, {{time}}, {{user_name}}"
          onChange={(e) => editPersona({ prompt: e.target.value })} />
      </label>

      <h3>System prompt preview</h3>
      <pre className="info">{preview || '(empty, no system message will be sent)'}</pre>
      <p className={'muted' + (share > 0.2 ? ' warn' : '')}>
        About {tokens} tokens, {Math.round(share * 100)}% of the {settings.options.num_ctx}-token context.
        {share > 0.2 && ' That leaves less room for the conversation. Consider shortening it.'}
      </p>

      <h2>Generation</h2>
      <div className="inline presets">
        {Object.entries(PRESETS).map(([name, vals]) => (
          <button key={name} onClick={() => setOpt(vals)}>{name}</button>
        ))}
      </div>
      <p className="muted">Presets use the sampling values recommended for Qwen3.5. Pick one that matches whether Thinking is on.</p>
      <div className="grid2">
        <label>Temperature<input type="number" min="0" max="2" step="0.05" value={settings.options.temperature}
          onChange={(e) => setOpt({ temperature: e.target.value })} /></label>
        <label>Top p<input type="number" min="0" max="1" step="0.05" value={settings.options.top_p}
          onChange={(e) => setOpt({ top_p: e.target.value })} /></label>
        <label>Top k<input type="number" min="0" step="1" value={settings.options.top_k ?? 20}
          onChange={(e) => setOpt({ top_k: e.target.value })} /></label>
        <label>Presence penalty<input type="number" min="0" max="2" step="0.1" value={settings.options.presence_penalty ?? 0}
          onChange={(e) => setOpt({ presence_penalty: e.target.value })} /></label>
        <label>Max thinking tokens<input type="number" min="0" step="100" value={settings.maxThinkTokens}
          onChange={(e) => set({ maxThinkTokens: e.target.value })} /></label>
        <label>Context size
          <select value={settings.options.num_ctx} onChange={(e) => setOpt({ num_ctx: +e.target.value })}>
            {[2048, 3072, 4096, 6144, 8192, 12288, 16384].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <label>Keep loaded for<input value={settings.keepAlive} placeholder="5m" onChange={(e) => set({ keepAlive: e.target.value })} /></label>
      </div>
      <p className="muted">Max thinking tokens cuts a runaway thought short and makes the model answer directly (0 turns this off). A larger context uses more VRAM. If the model starts running partly on the CPU, lower it.</p>

      <h2>Context</h2>
      <p className="muted">Ciel fits each chat into the context window by leaving out the oldest messages. Auto-compact summarises them first, so the gist is kept.</p>
      <label className="check">
        <input type="checkbox" checked={settings.autoCompact} onChange={(e) => set({ autoCompact: e.target.checked })} />
        Auto-compact long chats
      </label>
      <div className="grid2">
        <label>Compact at (% of space)<input type="number" min="30" max="100" step="5" value={settings.compactAt}
          onChange={(e) => set({ compactAt: e.target.value })} /></label>
        <label>Keep last messages<input type="number" min="2" max="20" value={settings.compactKeep}
          onChange={(e) => set({ compactKeep: e.target.value })} /></label>
        <label>Summary length (words)<input type="number" min="40" max="500" step="10" value={settings.compactWords}
          onChange={(e) => set({ compactWords: e.target.value })} /></label>
        <label>Reply room (tokens)<input type="number" min="256" step="128" value={settings.answerReserve}
          onChange={(e) => set({ answerReserve: e.target.value })} /></label>
      </div>
      <label>Custom summary instructions
        <textarea rows={3} value={settings.compactInstructions} placeholder="Optional. For example: always keep code snippets and file names."
          onChange={(e) => set({ compactInstructions: e.target.value })} />
      </label>
      <p className="muted">"Reply room" plus the max thinking tokens is space reserved for the answer. With a small context window, raising the context size makes compaction less frequent.</p>

      <h2>Engine</h2>
      <label>Run models with
        <select value={settings.engine} onChange={(e) => set({ engine: e.target.value, model: '' })}>
          <option value="builtin">Built-in engine (no Ollama needed)</option>
          <option value="ollama">Ollama</option>
        </select>
      </label>
      {settings.engine !== 'ollama' && (
        <>
          <div className="grid2">
            <label>GPU backend
              <select value={settings.backend} onChange={(e) => set({ backend: e.target.value })}>
                <option value="auto">Auto</option>
                <option value="cuda">CUDA (NVIDIA)</option>
                <option value="vulkan">Vulkan (any GPU)</option>
                <option value="cpu">CPU only</option>
              </select>
            </label>
            <label>GPU layers<input type="number" min="0" value={settings.gpuLayers}
              onChange={(e) => set({ gpuLayers: e.target.value })} /></label>
            <label>KV cache
              <select value={settings.kvCache} onChange={(e) => set({ kvCache: e.target.value })}>
                <option value="f16">f16 (best quality)</option>
                <option value="q8_0">q8_0 (about half the memory)</option>
                <option value="q4_0">q4_0 (smallest)</option>
              </select>
            </label>
          </div>
          <label>Models folder<input value={settings.modelsDir} placeholder="Default: Ciel's app data folder"
            onChange={(e) => set({ modelsDir: e.target.value })} /></label>
          <label>Ollama models folder (for import)<input value={settings.ollamaDir} placeholder="Default: OLLAMA_MODELS or ~/.ollama/models"
            onChange={(e) => set({ ollamaDir: e.target.value })} /></label>
          <label>Use my own llama-server.exe (optional)<input value={settings.enginePath} placeholder="C:\path\to\llama-server.exe"
            onChange={(e) => set({ enginePath: e.target.value })} /></label>
          <p className="muted">Auto picks CUDA on NVIDIA cards and switches to Vulkan or CPU by itself if a backend doesn't work on your PC. Changes here apply the next time a model loads.</p>
        </>
      )}

      {settings.engine === 'ollama' && (
        <>
      <h2>Connection</h2>
      <label>Ollama address<input value={settings.host} onChange={(e) => set({ host: e.target.value })} /></label>
      <div className="inline">
        <button onClick={async () => setHostMsg((await api.ping()) ? 'Connected' : "Can't reach Ollama at this address")}>Test</button>
        <button onClick={async () => { const r = await api.startOllama(); setHostMsg(r.ok ? 'Start requested' : r.error); }}>Start Ollama</button>
        <button onClick={() => set({ host: DEFAULTS.host })}>Reset</button>
      </div>
      {hostMsg && <p className="msgline">{hostMsg}</p>}
        </>
      )}
    </div>
  );
}
