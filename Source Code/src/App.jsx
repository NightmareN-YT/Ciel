import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Chat from './Chat.jsx';
import ModelsPage from './ModelsPage.jsx';
import { JobsChip } from './Downloads.jsx';
import { useJobs } from './useJobs.js';
import Settings from './Settings.jsx';
import { api, gb, store } from './api.js';
import { DEFAULTS, newChat } from './defaults.js';

const sameModels = (a, b) =>
  a.length === b.length && a.every((m, i) => m.name === b[i].name && m.size === b[i].size);
// Stats change constantly; only re-render when a displayed (0.1 GB) value changes.
const statSig = (s) => (s ? [s.gpu && Math.round(s.gpu.used / 1.07e8), Math.round(s.ram.used / 1.07e8)].join() : '');

export default function App() {
  const [settings, setSettings] = useState(null);
  const [chats, setChats] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const [models, setModels] = useState([]);
  const [online, setOnline] = useState(false);
  const [drawer, setDrawer] = useState(null);
  const [view, setView] = useState('chat'); // 'chat' | 'models'
  const [version, setVersion] = useState(0); // bumps whenever a download/install finishes
  const [stats, setStats] = useState(null);
  const [query, setQuery] = useState('');
  const engineRef = useRef('builtin');
  engineRef.current = settings?.engine;

  // load
  useEffect(() => {
    (async () => {
      const s = (await store.get('settings')) || {};
      const c = await store.get('chats');
      setSettings({
        ...DEFAULTS,
        ...s,
        identity: { ...DEFAULTS.identity, ...(s.identity || {}) },
        options: { ...DEFAULTS.options, ...(s.options || {}) },
        personas: s.personas?.length ? s.personas : DEFAULTS.personas,
      });
      const list = c && c.length ? c : [newChat()];
      setChats(list);
      setActiveId(list[0].id);
    })();
  }, []);

  // stop Electron from navigating to a file dropped outside the composer
  useEffect(() => {
    const stop = (e) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); };
  }, []);

  // persist
  useEffect(() => {
    if (!settings) return;
    const t = setTimeout(() => store.set('settings', settings), 300);
    return () => clearTimeout(t);
  }, [settings]);
  useEffect(() => {
    if (!chats) return;
    const t = setTimeout(() => store.set('chats', chats), 500);
    return () => clearTimeout(t);
  }, [chats]);

  const refresh = useCallback(async (force) => {
    if (document.hidden && force !== true) return; // no polling while minimised
    const ok = await api.ping();
    setOnline(ok);
    // built-in models are files on disk, so they are listed even before the engine is installed
    const list = ok || engineRef.current !== 'ollama' ? await api.models() : [];
    setModels((prev) => (sameModels(prev, list) ? prev : list));
  }, []);

  // Downloads and installs live here, above every page, so they keep running (and stay visible)
  // when you leave the Models page.
  const jobs = useJobs({ onFinished: () => { setVersion((v) => v + 1); refresh(true); } });
  useEffect(() => {
    if (!settings) return;
    // settings are saved to the main process after a short delay, so wait a moment after an engine change
    const first = setTimeout(() => refresh(true), 450);
    const t = setInterval(refresh, 6000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [settings?.host, settings?.engine, !!settings, refresh]);

  useEffect(() => {
    if (!settings) return;
    const tick = async () => {
      if (document.hidden) return;
      const next = await api.stats();
      setStats((prev) => (statSig(prev) === statSig(next) ? prev : next));
    };
    tick();
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, [!!settings]);

  // pick a model automatically the first time
  useEffect(() => {
    if (settings && models.length && !models.some((m) => m.name === settings.model)) {
      const pick = models.find((m) => /qwen/i.test(m.name)) || models[0];
      setSettings((s) => ({ ...s, model: pick.name }));
    }
  }, [models, settings]);

  const updateChat = useCallback((id, patch) => {
    setChats((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch, updated: Date.now() } : c)));
  }, []);

  const filtered = useMemo(() => {
    if (!chats) return [];
    const q = query.trim().toLowerCase();
    const list = [...chats].sort((a, b) => b.updated - a.updated);
    return q ? list.filter((c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.content.toLowerCase().includes(q))) : list;
  }, [chats, query]);

  if (!settings || !chats) return null;
  const active = chats.find((c) => c.id === activeId) || chats[0];

  // engine + a model + a test load, as one queued task
  const startSetup = () => {
    jobs.enqueue({
      key: 'setup',
      title: 'Setting up Ciel',
      run: (cb) =>
        window.shell.task('setup', { backend: settings.backend }, (p) =>
          p.result ? setSettings((s) => ({ ...s, model: p.result.model })) : cb(p)
        ),
      doneMessage: 'Ready. Your model is loaded and selected: go back to the chat and say hi.',
    });
    setView('models');
  };

  const addChat = () => {
    setView('chat');
    const c = newChat();
    setChats((cs) => [c, ...cs]);
    setActiveId(c.id);
  };
  const removeChat = (id) => {
    const rest = chats.filter((c) => c.id !== id);
    const next = rest.length ? rest : [newChat()];
    setChats(next);
    if (id === active.id) setActiveId(next[0].id);
  };
  const exportChat = () => {
    const md = `# ${active.title}\n\n` + active.messages
      .map((m) => `**${m.role === 'user' ? 'You' : settings.model}**\n\n${m.content}`)
      .join('\n\n---\n\n');
    window.shell.saveFile(`${active.title.replace(/[^\w\- ]+/g, '').trim() || 'chat'}.md`, md);
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <span className={'dot ' + (online ? 'on' : 'off')} title={online ? 'Engine ready' : settings.engine === 'ollama' ? 'Ollama is not reachable' : 'Engine not installed'} />
          Ciel
        </div>
        <button className="primary" onClick={addChat}>New chat</button>
        <input className="search" placeholder="Search chats" value={query} onChange={(e) => setQuery(e.target.value)} />
        <nav className="chats">
          {filtered.map((c) => (
            <div key={c.id} className={'chat-item' + (c.id === active.id ? ' active' : '')} onClick={() => { setActiveId(c.id); setView('chat'); }}>
              <span>{c.title}</span>
              <button className="x" title="Delete chat" onClick={(e) => { e.stopPropagation(); removeChat(c.id); }}>×</button>
            </div>
          ))}
        </nav>
        <JobsChip jobs={jobs} onOpen={() => setView('models')} />
        <div className="side-foot">
          <button onClick={() => setView('models')} className={view === 'models' ? 'on' : ''}>Models</button>
          <button onClick={() => setDrawer('settings')}>Settings</button>
        </div>
      </aside>

      <main>
        {view === 'models' ? (
          <ModelsPage
            settings={settings}
            setSettings={setSettings}
            jobs={jobs}
            version={version}
            models={models}
            refresh={() => refresh(true)}
            startSetup={startSetup}
            onBack={() => setView('chat')}
          />
        ) : (
          <>
        <header className="top">
          <select value={settings.model} onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))} aria-label="Model">
            {models.length === 0 && <option value="">{settings.model || 'No models'}</option>}
            {models.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
          <select value={settings.personaId} onChange={(e) => setSettings((s) => ({ ...s, personaId: e.target.value }))} aria-label="Persona">
            {settings.personas.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label className="switch">
            <input type="checkbox" checked={settings.think} onChange={(e) => setSettings((s) => ({ ...s, think: e.target.checked }))} />
            Thinking
          </label>
          <span className="grow" />
          {stats && (
            <span className="meter">
              {stats.gpu ? `VRAM ${gb(stats.gpu.used)}/${gb(stats.gpu.total)} GB · ` : ''}
              RAM {gb(stats.ram.used)}/{gb(stats.ram.total)} GB
            </span>
          )}
          <button onClick={exportChat} disabled={!active.messages.length}>Export</button>
        </header>

        {!online && settings.engine === 'ollama' && (
          <div className="banner">
            Can't reach Ollama at {settings.host}.
            <button onClick={async () => { await api.startOllama(); setTimeout(() => refresh(true), 1500); }}>Start Ollama</button>
          </div>
        )}
        {!online && settings.engine !== 'ollama' && (
          <div className="banner">
            The built-in engine isn't installed yet.
            <button onClick={startSetup} disabled={jobs.keys.has('setup')}>{jobs.keys.has('setup') ? 'Setting up…' : 'Set up'}</button>
          </div>
        )}

        <Chat key={active.id} chat={active} settings={settings} onChange={updateChat} />
          </>
        )}
      </main>

      {drawer && (
        <>
          <div className="scrim" onClick={() => setDrawer(null)} />
          <aside className="drawer">
            <div className="drawer-head">
              <strong>Settings</strong>
              <button onClick={() => setDrawer(null)}>Close</button>
            </div>
            <Settings settings={settings} setSettings={setSettings} />
          </aside>
        </>
      )}
    </div>
  );
}
