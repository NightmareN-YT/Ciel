import { useEffect, useMemo, useState } from 'react';
import Browse from './Browse.jsx';
import Downloads from './Downloads.jsx';
import Installed from './Installed.jsx';
import ApiSettings from './ApiSettings.jsx';
import PageHeader from './PageHeader.jsx';
import Tabs from './Tabs.jsx';
import { GB, call as E, cleanError as clean, gb } from './util.js';


// One page for everything about models: your PC, installed models, browsing and downloading.
export default function ModelsPage({ settings, setSettings, jobs, version, refresh, startSetup, onBack }) {
  const [tab, setTab] = useState('installed');
  const [specs, setSpecs] = useState(null);
  const [disk, setDisk] = useState({ free: 0, total: 0 });
  const [installed, setInstalled] = useState([]);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');

  const folder = settings.modelsDir || specs?.defaultModelsDir || '';

  // hardware, with an optional manual VRAM value (for GPUs Ciel can't read)
  const effSpecs = useMemo(() => {
    if (!specs) return null;
    const manual = +settings.vramGB;
    return { vramTotal: manual > 0 ? manual * GB : specs.gpu?.vramTotal || 0, ramTotal: specs.ramTotal };
  }, [specs, settings.vramGB]);

  const reload = async () => {
    try {
      setInstalled(await E('models'));
      setStatus(await E('status'));
      refresh();
    } catch (e) { setError(clean(e)); }
  };
  const loadSpecs = () => E('specs').then(setSpecs).catch((e) => setError(clean(e)));

  useEffect(() => { loadSpecs(); }, []);
  useEffect(() => {
    reload(); // also runs whenever a download or install finishes (version changes)
    const t = setInterval(() => E('status').then(setStatus).catch(() => {}), 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  useEffect(() => { E('diskFree', { dir: folder }).then(setDisk).catch(() => {}); }, [folder, version]);

  async function chooseFolder() {
    try {
      const p = await E('pickFolder');
      if (p) setSettings((s) => ({ ...s, modelsDir: p }));
    } catch (e) { setError(clean(e)); }
  }

  const gpuName = specs?.gpu?.name;
  return (
    <div className="page">
      <PageHeader title="Models" onBack={onBack} />

      <div className="card">
        <div className="specs">
          <span><strong>GPU</strong> {gpuName ? `${gpuName}${effSpecs?.vramTotal ? ` · ${gb(effSpecs.vramTotal)} GB VRAM` : ''}` : 'not detected'}</span>
          <span><strong>RAM</strong> {specs ? `${gb(specs.ramTotal)} GB` : '…'}</span>
          <span><strong>CPU</strong> {specs ? `${specs.cpuThreads} threads` : '…'}</span>
          <span><strong>Context</strong> {settings.options.num_ctx} · KV {settings.kvCache || 'f16'}</span>
        </div>
        {specs && !specs.gpu?.vramTotal && (
          <label className="inline-field">
            My GPU's VRAM (GB)
            <input type="number" min="0" step="0.5" value={settings.vramGB || ''} placeholder="e.g. 8"
              onChange={(e) => setSettings((s) => ({ ...s, vramGB: e.target.value }))} />
          </label>
        )}
        <div className="folder">
          <span className="muted">Models folder</span>
          <code title={folder}>{folder}</code>
          <button onClick={chooseFolder}>Choose folder…</button>
          <button onClick={() => E('openModelsDir')}>Open</button>
          <span className="muted">{disk.free ? `${gb(disk.free)} GB free` : ''}</span>
        </div>
        <p className="muted small">
          "Can it run?" checks are estimates (about ±20%): model size + context memory + buffers, against your VRAM and RAM with
          room kept for Windows. Changing the folder doesn't move models you already have.
        </p>
      </div>

      <Downloads jobs={jobs} />
      {error && <div className="error">{error}</div>}

      <Tabs
        tabs={[
          { id: 'installed', label: 'Installed', badge: installed.length },
          { id: 'browse', label: 'Browse and download' },
          { id: 'api', label: 'Local API' },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === 'installed' ? (
        <Installed settings={settings} setSettings={setSettings} status={status} installed={installed} reload={reload}
          jobs={jobs} startSetup={startSetup} onBrowse={() => setTab('browse')} />
      ) : tab === 'browse' ? (
        <Browse settings={settings} specs={effSpecs} disk={disk} installed={installed} jobs={jobs}
          engineReady={!!status?.installed} onRefresh={() => { loadSpecs(); reload(); }} />
      ) : (
        <ApiSettings settings={settings} />
      )}
    </div>
  );
}
