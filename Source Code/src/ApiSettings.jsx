import { useCallback, useEffect, useState } from 'react';
import { call as E, cleanError as clean } from './util.js';

const randomKey = () => 'ciel-' + [...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, '0')).join('');

function snippet(lang, { url, key, model }) {
  const k = key || 'not-needed';
  if (lang === 'curl') {
    return `curl ${url}/chat/completions \\
  -H "Content-Type: application/json"${key ? ` \\\n  -H "Authorization: Bearer ${k}"` : ''} \\
  -d '{
    "model": "${model}",
    "messages": [{ "role": "user", "content": "Hello!" }]
  }'

# answer from one of your libraries: add "library": "Course notes" to the body`;
  }
  if (lang === 'python') {
    return `from openai import OpenAI

client = OpenAI(base_url="${url}", api_key="${k}")

reply = client.chat.completions.create(
    model="${model}",
    messages=[{"role": "user", "content": "Hello!"}],
    # answer from one of your libraries:
    # extra_body={"library": "Course notes"},
)
print(reply.choices[0].message.content)`;
  }
  return `import OpenAI from 'openai';

const client = new OpenAI({ baseURL: '${url}', apiKey: '${k}' });

const reply = await client.chat.completions.create({
  model: '${model}',
  messages: [{ role: 'user', content: 'Hello!' }],
  // answer from one of your libraries:
  // library: 'Course notes',
});
console.log(reply.choices[0].message.content);`;
}

// Settings → API: let other programs (a Discord bot, scripts) use Ciel's models and libraries.
export default function ApiSettings({ settings }) {
  const [st, setSt] = useState(null);
  const [port, setPort] = useState('');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [lang, setLang] = useState('javascript');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');

  const load = useCallback(async (first) => {
    try {
      const s = await E('apiStatus');
      setSt(s);
      if (first) { setPort(String(s.port)); setKey(s.key); }
    } catch (e) { setError(clean(e)); }
  }, []);
  useEffect(() => {
    load(true);
    const t = setInterval(() => load(false), 5000);
    return () => clearInterval(t);
  }, [load]);

  const apply = async (patch) => {
    setError('');
    try {
      const s = await E('apiSet', patch);
      setSt(s);
      setPort(String(s.port));
      setKey(s.key);
    } catch (e) { setError(clean(e)); }
  };
  const copy = (text, id) => navigator.clipboard.writeText(text).then(() => { setCopied(id); setTimeout(() => setCopied(''), 1500); });

  if (!st) return <div className="card"><p className="muted">Loading…</p></div>;
  const dirty = String(st.port) !== port.trim() || st.key !== key.trim();
  const code = snippet(lang, { url: st.url, key: st.key, model: settings.model || 'your-model' });

  return (
    <>
      <div className="card">
        <h2>Local API</h2>
        <p className="muted">
          Lets other programs on this computer, such as your Discord bot or a script, use the models and libraries in Ciel. It speaks the
          same language as the OpenAI API, so most apps and libraries work by changing only the address.
        </p>
        <label className="switch">
          <input type="checkbox" checked={st.enabled} onChange={(e) => apply({ enabled: e.target.checked })} />
          Turn on the API
        </label>
        <p className={st.error ? 'bad' : st.running ? 'ok' : 'muted'}>
          {st.error || (st.running ? `Running at ${st.url}` : 'Off')}
          {st.running && st.served ? ` · ${st.served} request${st.served === 1 ? '' : 's'} so far` : ''}
        </p>

        <div className="api-grid">
          <label className="inline-field">
            Port
            <input value={port} inputMode="numeric" onChange={(e) => setPort(e.target.value)} />
          </label>
          <label className="inline-field">
            API key (optional)
            <span className="inline">
              <input type={showKey ? 'text' : 'password'} value={key} placeholder="No key: only programs on this computer can connect" onChange={(e) => setKey(e.target.value)} />
              <button onClick={() => setShowKey((v) => !v)}>{showKey ? 'Hide' : 'Show'}</button>
              <button onClick={() => { setKey(randomKey()); setShowKey(true); }}>Generate</button>
            </span>
          </label>
        </div>
        {dirty && (
          <div className="inline wrap">
            <button className="primary" onClick={() => apply({ port: port.trim(), key: key.trim() })}>Apply</button>
            <button onClick={() => { setPort(String(st.port)); setKey(st.key); }}>Undo</button>
          </div>
        )}

        <label className="switch">
          <input type="checkbox" checked={st.lan} disabled={!st.key} onChange={(e) => apply({ lan: e.target.checked })} />
          Allow other devices on my network (needs a key)
        </label>
        {st.lanUrls.length > 0 && <p className="muted small">Other devices can use {st.lanUrls.join(' or ')}</p>}
        {st.lanNeedsKey && <p className="muted warn">Set a key and click Apply first. Without a key the API stays on this computer only.</p>}
        <label className="switch">
          <input type="checkbox" checked={st.thinking} onChange={(e) => apply({ thinking: e.target.checked })} />
          Let the model think before answering (slower; a request can override this with "think": true or false)
        </label>
        <p className="muted small">
          Without a key, web pages in your browser are blocked from using the API, so a website can't use your models or documents.
          Requests share the model with your chats: they take turns, and the model loads when the first request arrives.
        </p>
        {error && <div className="error">{error}</div>}
      </div>

      <div className="card">
        <h2>Connect an app</h2>
        <p className="muted">
          Address <code>{st.url}</code> · model <code>{settings.model || 'your-model'}</code> (leave the model empty to use whichever is selected in Ciel).
          Add <code>"library": "name"</code> to a chat request to answer from one of your libraries; the passages used come back in <code>ciel_sources</code>.
        </p>
        <div className="inline wrap">
          <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language">
            <option value="javascript">JavaScript</option>
            <option value="python">Python</option>
            <option value="curl">curl</option>
          </select>
          <button onClick={() => copy(code, 'code')}>{copied === 'code' ? 'Copied' : 'Copy'}</button>
          <button onClick={() => copy(st.url, 'url')}>{copied === 'url' ? 'Copied' : 'Copy address'}</button>
        </div>
        <pre className="code-sample">{code}</pre>
        <p className="muted small">
          Also available: <code>GET /v1/models</code>, <code>POST /v1/embeddings</code>, <code>GET /v1/libraries</code> and{' '}
          <code>POST /v1/libraries/search</code> with <code>{'{ "library", "query", "top_k" }'}</code> for searching without chatting.
        </p>
      </div>
    </>
  );
}
