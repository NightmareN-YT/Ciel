import { useCallback, useEffect, useMemo, useState } from 'react';
import Chat from './Chat.jsx';
import KnowledgePage from './KnowledgePage.jsx';
import ModelsPage from './ModelsPage.jsx';
import { JobsChip } from './Downloads.jsx';
import { useJobs } from './useJobs.js';
import SettingsPage from './SettingsPage.jsx';
import { applyTheme } from './theme.js';
import { Book, Cube, Gear, Plus } from './icons.jsx';
import { api, store } from './api.js';
import { call, gb } from './util.js';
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
  const [view, setView] = useState('chat'); // 'chat' | 'library' | 'models' | 'settings'
  const [libTab, setLibTab] = useState('docs'); // on the Library page: 'docs' | 'skills' | 'files'
  const [libs, setLibs] = useState([]);
  const [version, setVersion] = useState(0); // bumps whenever a download/install finishes
  const [stats, setStats] = useState(null);
  const [query, setQuery] = useState('');

  // load
  useEffect(() => {
    (async () => {
      const saved = (await store.get('settings')) || {};
      const s = Object.fromEntries(Object.entries(saved).filter(([k]) => k in DEFAULTS)); // drop settings from older builds
      if (String(s.gpuLayers) === '99') s.gpuLayers = 'auto'; // the old default means "automatic" now
      const c = await store.get('chats');
      setSettings({
        ...DEFAULTS,
        ...s,
        customColors: { ...DEFAULTS.customColors, ...(s.customColors || {}) },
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

  // theme
  const theme = settings?.theme;
  const customColors = settings?.customColors;
  useEffect(() => {
    if (theme) applyTheme(theme, customColors);
  }, [theme, customColors]);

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
    // models are files on disk, so they are listed even before the engine is installed
    const list = await api.models();
    setModels((prev) => (sameModels(prev, list) ? prev : list));
  }, []);

  // Downloads and installs live here, above every page, so they keep running (and stay visible)
  // when you leave the Models page.
  const jobs = useJobs({ onFinished: () => { setVersion((v) => v + 1); refresh(true); } });
  const ready = !!settings;
  useEffect(() => {
    if (!ready) return;
    refresh(true);
    const t = setInterval(refresh, 6000);
    return () => clearInterval(t);
  }, [ready, refresh]);

  useEffect(() => {
    if (!ready) return;
    const tick = async () => {
      if (document.hidden) return;
      const next = await api.stats();
      setStats((prev) => (statSig(prev) === statSig(next) ? prev : next));
    };
    tick();
    const t = setInterval(tick, 3000);
    return () => clearInterval(t);
  }, [ready]);

  // embedding models are for Library search, not for chatting
  const chatModels = useMemo(() => models.filter((m) => !m.embedding), [models]);

  // pick a model automatically the first time
  useEffect(() => {
    if (settings && chatModels.length && !chatModels.some((m) => m.name === settings.model)) {
      const pick = chatModels.find((m) => /qwen/i.test(m.name)) || chatModels[0];
      setSettings((s) => ({ ...s, model: pick.name }));
    }
  }, [chatModels, settings]);

  const loadLibs = useCallback(() => call('ragList').then(setLibs).catch(() => {}), []);
  useEffect(() => { if (ready) loadLibs(); }, [ready, loadLibs, version]);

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
  const lib = libs.find((l) => l.id === active.library) || null;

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
    call('wsRemove', { chatId: id }).catch(() => {}); // the chat's workspace folder goes with it
    const rest = chats.filter((c) => c.id !== id);
    const next = rest.length ? rest : [newChat()];
    setChats(next);
    if (id === active.id) setActiveId(next[0].id);
  };
  const exportChat = () => {
    const md = `# ${active.title}\n\n` + active.messages
      .filter((m) => m.role !== 'tool' && m.content)
      .map((m) => `**${m.role === 'user' ? 'You' : settings.model}**\n\n${m.content}`)
      .join('\n\n---\n\n');
    window.shell.saveFile(`${active.title.replace(/[^\w\- ]+/g, '').trim() || 'chat'}.md`, md);
  };

  return (
    <div className="app">
      <aside className="side">
        <div className="brand">
          <span className={'dot ' + (online ? 'on' : 'off')} title={online ? 'Engine ready' : 'Engine not installed'} />
          Ciel
        </div>
        <button className="primary new-chat" onClick={addChat}><Plus /> New chat</button>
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
        <nav className="side-nav">
          <button className={'nav-btn' + (view === 'library' ? ' on' : '')} onClick={() => setView('library')}><Book /> Library</button>
          <button className={'nav-btn' + (view === 'models' ? ' on' : '')} onClick={() => setView('models')}><Cube /> Models</button>
          <button className={'nav-btn' + (view === 'settings' ? ' on' : '')} onClick={() => setView('settings')}><Gear /> Settings</button>
        </nav>
      </aside>

      <main>
        {view === 'settings' ? (
          <SettingsPage settings={settings} setSettings={setSettings} onBack={() => setView('chat')} onOpenSkills={() => { setLibTab('skills'); setView('library'); }} />
        ) : view === 'library' ? (
          <KnowledgePage tab={libTab} onTab={setLibTab} settings={settings} setSettings={setSettings} jobs={jobs} version={version} onBack={() => setView('chat')} onChanged={loadLibs} chats={chats} />
        ) : view === 'models' ? (
          <ModelsPage
            settings={settings}
            setSettings={setSettings}
            jobs={jobs}
            version={version}
            refresh={() => refresh(true)}
            startSetup={startSetup}
            onBack={() => setView('chat')}
          />
        ) : (
          <>
        <header className="top">
          <select value={settings.model} onChange={(e) => setSettings((s) => ({ ...s, model: e.target.value }))} aria-label="Model">
            {chatModels.length === 0 && <option value="">{settings.model || 'No models'}</option>}
            {chatModels.map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
          </select>
          {libs.length > 0 && (
            <select value={lib?.id || ''} onChange={(e) => updateChat(active.id, { library: e.target.value || undefined })} aria-label="Library" title="Answer from one of your libraries">
              <option value="">No library</option>
              {libs.map((l) => <option key={l.id} value={l.id}>Library: {l.name}</option>)}
            </select>
          )}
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

        {!online && (
          <div className="banner">
            The engine isn't installed yet.
            <button onClick={startSetup} disabled={jobs.keys.has('setup')}>{jobs.keys.has('setup') ? 'Setting up…' : 'Set up'}</button>
          </div>
        )}

        <Chat key={active.id} chat={active} settings={settings} setSettings={setSettings} onChange={updateChat} lib={lib} />
          </>
        )}
      </main>

    </div>
  );
}
