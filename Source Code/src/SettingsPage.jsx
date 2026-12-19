import { useMemo, useState } from 'react';
import AgentSettings from './AgentSettings.jsx';
import ContextSize from './ContextSize.jsx';
import PageHeader from './PageHeader.jsx';
import Tabs from './Tabs.jsx';
import { composeSystem, estTokens } from './prompt.js';
import { PRESETS as COLOR_PRESETS, cleanColors, contrast } from './theme.js';

const SAMPLING_PRESETS = {
  'Thinking, general': { temperature: 1.0, top_p: 0.95, top_k: 20, presence_penalty: 1.5 },
  'Thinking, coding': { temperature: 0.6, top_p: 0.95, top_k: 20, presence_penalty: 0 },
  'No thinking': { temperature: 0.7, top_p: 0.8, top_k: 20, presence_penalty: 1.5 },
};

const TABS = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'you', label: 'You and personas' },
  { id: 'generation', label: 'Generation' },
  { id: 'context', label: 'Context' },
  { id: 'engine', label: 'Engine' },
  { id: 'agent', label: 'Agent' },
];

const THEMES = [
  { id: 'dark', label: 'Dark', note: 'Easy on the eyes at night' },
  { id: 'light', label: 'Light', note: 'Bright and clean' },
  { id: 'custom', label: 'Custom', note: 'Pick your own colors' },
];

const COLOR_FIELDS = [
  ['bg', 'Background'],
  ['text', 'Text'],
  ['accent', 'Accent (buttons, highlights)'],
  ['think', 'Thinking'],
];

export default function SettingsPage({ settings, setSettings, onBack, onOpenSkills }) {
  const [tab, setTab] = useState('appearance');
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

  const colors = cleanColors(settings.customColors);
  const setColor = (k, v) => set({ customColors: { ...colors, [k]: v } });
  const lowText = contrast(colors.text, colors.bg) < 4.5;
  const lowAccent = contrast(colors.accent, colors.bg) < 3;

  return (
    <div className="page">
      <PageHeader title="Settings" onBack={onBack} />
      <Tabs tabs={TABS} value={tab} onChange={setTab} />

      {tab === 'agent' && <AgentSettings settings={settings} set={set} setSettings={setSettings} onOpenSkills={onOpenSkills} />}

      {tab === 'appearance' && (
        <>
          <div className="card">
            <h2>Theme</h2>
            <div className="theme-grid" role="radiogroup" aria-label="Theme">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  role="radio"
                  aria-checked={settings.theme === t.id}
                  className={'theme-card' + (settings.theme === t.id ? ' on' : '')}
                  onClick={() => set({ theme: t.id })}
                >
                  <span className={'swatch swatch-' + t.id}>
                    <i /><i /><i />
                  </span>
                  <strong>{t.label}</strong>
                  <span className="muted">{t.note}</span>
                </button>
              ))}
            </div>
          </div>

          {settings.theme === 'custom' && (
            <div className="card">
              <h2>Custom colors</h2>
              <p className="muted">Start from a preset, then adjust any color. Changes apply right away.</p>
              <div className="inline wrap preset-row">
                {Object.entries(COLOR_PRESETS).map(([name, c]) => (
                  <button key={name} className="preset" onClick={() => set({ customColors: { ...c } })}>
                    <span className="dots">
                      <i style={{ background: c.bg }} /><i style={{ background: c.text }} /><i style={{ background: c.accent }} />
                    </span>
                    {name}
                  </button>
                ))}
              </div>
              <div className="color-grid">
                {COLOR_FIELDS.map(([k, label]) => (
                  <label key={k} className="color-field">
                    <span>{label}</span>
                    <span className="color-input">
                      <input type="color" value={colors[k]} onChange={(e) => setColor(k, e.target.value)} />
                      <code>{colors[k]}</code>
                    </span>
                  </label>
                ))}
              </div>
              {lowText && <p className="msgline warn">The text color is hard to read on this background. Try more contrast.</p>}
              {lowAccent && <p className="msgline warn">The accent color is hard to see on this background.</p>}
            </div>
          )}
        </>
      )}

      {tab === 'you' && (
        <>
          <div className="card">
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
          </div>

          <div className="card">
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
              <textarea rows={5} value={persona.prompt} placeholder="Variables: {{date}}, {{time}}, {{user_name}}"
                onChange={(e) => editPersona({ prompt: e.target.value })} />
            </label>
          </div>

          <div className="card">
            <h2>System prompt preview</h2>
            <pre className="info">{preview || '(empty, no system message will be sent)'}</pre>
            <p className={'muted' + (share > 0.2 ? ' warn' : '')}>
              About {tokens} tokens, {Math.round(share * 100)}% of the {settings.options.num_ctx}-token context.
              {share > 0.2 && ' That leaves less room for the conversation. Consider shortening it.'}
            </p>
          </div>
        </>
      )}

      {tab === 'generation' && (
        <div className="card">
          <h2>Generation</h2>
          <div className="inline wrap presets">
            {Object.entries(SAMPLING_PRESETS).map(([name, vals]) => (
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
            <ContextSize settings={settings} setOpt={setOpt} />
            <label>Keep loaded for<input value={settings.keepAlive} placeholder="5m" onChange={(e) => set({ keepAlive: e.target.value })} /></label>
          </div>
          <p className="muted">
            Max thinking tokens cuts a runaway thought short and makes the model answer directly (0 turns this off).
            A larger context uses more VRAM.
          </p>
        </div>
      )}

      {tab === 'context' && (
        <div className="card">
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
        </div>
      )}

      {tab === 'engine' && (
        <div className="card">
          <h2>Engine</h2>
          <div className="grid2">
            <label>GPU backend
              <select value={settings.backend} onChange={(e) => set({ backend: e.target.value })}>
                <option value="auto">Auto</option>
                <option value="cuda">CUDA (NVIDIA)</option>
                <option value="vulkan">Vulkan (any GPU)</option>
                <option value="cpu">CPU only</option>
              </select>
            </label>
            <label>GPU layers
              <select
                value={settings.gpuLayers === 'auto' ? 'auto' : 'manual'}
                onChange={(e) => set({ gpuLayers: e.target.value === 'auto' ? 'auto' : /^\d+$/.test(String(settings.gpuLayers)) ? settings.gpuLayers : 20 })}
              >
                <option value="auto">Auto (best for this PC and model)</option>
                <option value="manual">Manual</option>
              </select>
            </label>
            {settings.gpuLayers !== 'auto' && (
              <label>Layers on the GPU<input type="number" min="0" value={settings.gpuLayers}
                onChange={(e) => set({ gpuLayers: e.target.value })} /></label>
            )}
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
          <label>Use my own llama-server.exe (optional)<input value={settings.enginePath} placeholder="C:\path\to\llama-server.exe"
            onChange={(e) => set({ enginePath: e.target.value })} /></label>
          <p className="muted">
            <strong>Auto</strong> measures your free VRAM every time a model loads and puts as many layers on the GPU as fit
            together with the context memory, so a model that is too big for the GPU still runs as fast as it can.
            If the GPU still runs out of memory, Ciel retries with fewer layers.
          </p>
          <p className="muted">
            The backend picks CUDA on NVIDIA cards and switches to Vulkan or CPU by itself if one doesn't work on your PC.
            Changes here apply the next time a model loads.
          </p>
        </div>
      )}
    </div>
  );
}
