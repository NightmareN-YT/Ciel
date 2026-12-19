import { useState } from 'react';
import { MIN_AGENT_CTX } from './useChat.js';
import { call as E, cleanError } from './util.js';

// Skills and tools only work with tools turned on and a big enough context. When they are off, say so (and why)
// where it matters, with a one-click fix, instead of leaving skills silently doing nothing.
export default function ToolsStatus({ settings, setSettings }) {
  const ctx = +settings.options.num_ctx;
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  if (settings.agent && ctx >= MIN_AGENT_CTX) return msg ? <p className="msgline">{msg}</p> : null;

  const setCtx = (n) => setSettings((s) => ({ ...s, options: { ...s.options, num_ctx: n } }));
  const fix = async () => {
    setBusy(true);
    let target = 8192;
    try {
      const s = await E('ctxSuggest', { name: settings.model }); // the most that keeps the model on the GPU, at least 8192
      target = Math.max(8192, Math.min(s.recommended || 8192, 32768));
    } catch (e) {
      setMsg(`Could not check your GPU (${cleanError(e)}), so the context was set to 8192.`);
    }
    setCtx(target);
    setBusy(false);
    setMsg(`Context size is now ${target}. Skills and tools are on.`);
  };

  return (
    <div className="notice" role="status">
      {!settings.agent ? (
        <>
          Tools and skills are turned off, so the model can't use skills, files or Python.{' '}
          <button className="link" onClick={() => setSettings((s) => ({ ...s, agent: true }))}>Turn on</button>
        </>
      ) : (
        <>
          Skills aren't working yet: the context size is {ctx} and tools need at least {MIN_AGENT_CTX} (they add about 1,500 tokens to every request).{' '}
          <button className="link" disabled={busy} onClick={fix}>{busy ? 'Checking…' : 'Fix it'}</button>
        </>
      )}
    </div>
  );
}
