import { useEffect, useState } from 'react';
import { call as E, cleanError as clean } from './util.js';

const fmt = (n) => (n >= 1024 ? `${Math.round((n / 1024) * 10) / 10}K` : String(n));
const PRESETS = [4096, 8192, 16384, 32768, 65536, 131072, 262144];

// Context size: any number you like. "Auto-fit" picks the most that fits your GPU, "Model max" the length
// the model was trained for. Longer contexts need more memory; the notes below say what to expect.
export default function ContextSize({ settings, setOpt }) {
  const value = +settings.options.num_ctx;
  const [text, setText] = useState(String(value));
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => setText(String(value)), [value]);

  useEffect(() => {
    let on = true;
    setInfo(null);
    if (settings.model) E('ctxSuggest', { name: settings.model }).then((i) => on && setInfo(i)).catch((e) => on && setError(clean(e)));
    return () => { on = false; };
  }, [settings.model, settings.kvCache, settings.vramGB]);

  const commit = (v) => {
    const n = Math.round(+v);
    if (!Number.isFinite(n) || n < 512) { setText(String(value)); return; }
    setOpt({ num_ctx: n });
  };

  return (
    <div className="ctxsize">
      <label>Context size (tokens)
        <input type="number" min="512" step="1024" value={text} onChange={(e) => setText(e.target.value)}
          onBlur={() => commit(text)} onKeyDown={(e) => e.key === 'Enter' && commit(text)} />
      </label>
      <div className="inline wrap">
        <button disabled={!info?.recommended} onClick={() => commit(info.recommended)} title="The most that keeps the whole model on your GPU">
          Auto-fit{info?.recommended ? ` (${fmt(info.recommended)})` : ''}
        </button>
        <button disabled={!info?.trained} onClick={() => commit(info.trained)} title="The length this model was trained for">
          Model max{info?.trained ? ` (${fmt(info.trained)})` : ''}
        </button>
        {PRESETS.map((n) => <button key={n} className={n === value ? 'primary' : ''} onClick={() => commit(n)}>{fmt(n)}</button>)}
      </div>
      <p className="muted small">
        {info?.trained ? `This model was trained for ${fmt(info.trained)} tokens. ` : ''}
        {info?.known && info.fit ? `Your GPU (about ${info.vramGB} GB usable) holds the whole model with up to ${fmt(info.fit)}. ` : ''}
        {info?.known && info.partial ? 'This model does not fit entirely on your GPU, so part of it runs on the CPU. ' : ''}
        {info && !info.known ? 'Ciel could not read your GPU memory, so it suggests a safe size; set it by hand if you know better. ' : ''}
        Every extra token of context costs memory (the KV cache), so very long contexts are slower and may use RAM.
      </p>
      {info?.known && info.fit > 0 && value > info.fit && <p className="muted warn">Above {fmt(info.fit)} some of the model moves to the CPU, which is slower.</p>}
      {info?.trained > 0 && value > info.trained && <p className="muted warn">This is longer than the model was trained for, so answers may get worse on very long inputs.</p>}
      {error && <div className="error">{error}</div>}
    </div>
  );
}
