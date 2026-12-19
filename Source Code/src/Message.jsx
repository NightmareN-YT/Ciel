import { Fragment, memo, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { call } from './util.js';

function CodeBlock({ children }) {
  const el = Array.isArray(children) ? children[0] : children;
  const text = String(el?.props?.children ?? '').replace(/\n$/, '');
  const lang = (el?.props?.className || '').replace('language-', '');
  const [copied, setCopied] = useState(false);
  return (
    <div className="code">
      <div className="code-bar">
        <span>{lang || 'code'}</span>
        <button
          onClick={() => {
            navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

const REMARK = [remarkGfm];
const MD_COMPONENTS = { pre: CodeBlock };

const Markdown = memo(function Markdown({ text }) {
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={REMARK} components={MD_COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  );
});

function ThinkingBlock({ text, secs, live }) {
  const [manual, setManual] = useState(null); // null = follow `live`
  const open = manual ?? false; // minimised by default, click to read the reasoning
  const start = useRef(Date.now());
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [live]);

  const label = live
    ? `Thinking… ${Math.max(0, Math.round((now - start.current) / 1000))}s`
    : secs != null
    ? `Thought for ${secs < 10 ? secs.toFixed(1) : Math.round(secs)}s`
    : 'Thoughts';

  return (
    <div className={'think' + (live ? ' live' : '')}>
      <button
        className="think-head"
        onClick={() => setManual(!open)}
        aria-expanded={open}
        title={open ? 'Hide reasoning' : 'Show reasoning'}
      >
        <span className={'chev' + (open ? ' open' : '')}>›</span>
        {label}
      </button>
      {open && <div className="think-body">{text}</div>}
    </div>
  );
}

const TOOL_LABEL = {
  list_files: 'Listed files', read_file: 'Read', write_file: 'Wrote', edit_file: 'Edited', run_python: 'Ran Python',
  present_file: 'Shared', load_skill: 'Loaded skill', search_library: 'Searched library', install_skill: 'Installed skill',
};
const IMG = /\.(png|jpe?g|gif|webp|bmp)$/i;
const sizeOf = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// A file the model produced: preview for images, and buttons to open it, find it, or save a copy.
function FileCard({ chatId, f }) {
  const [thumb, setThumb] = useState(null);
  const [err, setErr] = useState('');
  const [gone, setGone] = useState(false);
  useEffect(() => {
    let on = true;
    call('wsStat', { chatId, path: f.path }).then((s) => on && setGone(!s.exists)).catch(() => {});
    if (IMG.test(f.name) && f.size < 3e6) call('wsThumb', { chatId, path: f.path }).then((u) => on && setThumb(u)).catch(() => {});
    return () => { on = false; };
  }, [chatId, f.path, f.name, f.size]);
  const run = (name) => call(name, { chatId, path: f.path }).catch((e) => setErr(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  if (gone) {
    return (
      <div className="filecard gone">
        <div className="filecard-main"><strong>{f.title || f.name}</strong><span className="muted">This file was deleted. It is no longer on your computer.</span></div>
      </div>
    );
  }
  return (
    <div className="filecard">
      {thumb && <img src={thumb} alt={f.name} />}
      <div className="filecard-main">
        <strong>{f.title || f.name}</strong>
        <span className="muted">{f.name} · {sizeOf(f.size)}</span>
        <div className="inline wrap">
          <button onClick={() => run('wsOpen')}>Open</button>
          <button onClick={() => run('wsSaveAs')}>Save as…</button>
          <button onClick={() => run('wsShow')}>Show in folder</button>
        </div>
        {err && <span className="bad">{err}</span>}
      </div>
    </div>
  );
}

// What a tool did, collapsed to one line; open it to see the code that ran and the output.
function ToolCard({ m, chatId, dim }) {
  const a = m.args || {};
  const target = a.path || a.name || a.library || a.script || (a.code ? 'code' : '');
  return (
    <div className={'toolcard' + (m.ok ? '' : ' fail') + (dim ? ' dim' : '')}>
      <details>
        <summary>
          <span className="tdot" />
          {TOOL_LABEL[m.name] || m.name}
          {target && <code>{target}</code>}
          {!m.ok && <span className="bad"> · failed</span>}
        </summary>
        {a.code && <pre className="tool-code">{a.code}</pre>}
        {a.args?.length > 0 && <div className="muted small">arguments: {a.args.join(' ')}</div>}
        <pre className="tool-out">{m.content}</pre>
      </details>
      {m.files?.map((f) => <FileCard key={f.path} chatId={chatId} f={f} />)}
    </div>
  );
}

function Message({ m, live, phase, dim, chatId }) {
  const [copied, setCopied] = useState(false);

  if (m.role === 'tool') return <ToolCard m={m} chatId={chatId} dim={dim} />;
  // a reply that is only a tool call has nothing to show: the tool card after it does
  if (m.role === 'assistant' && m.tool_calls?.length && !m.content && !m.thinking && !live) return null;

  // you: on the right
  if (m.role === 'user') {
    return (
      <div className={'msg user' + (dim ? ' dim' : '')}>
        <div className="bubble">
          {m.images?.length > 0 && (
            <div className="thumbs">
              {m.images.map((b, i) => (
                <img key={i} src={'data:image/jpeg;base64,' + b} alt="Attached image" />
              ))}
            </div>
          )}
          {m.files?.length > 0 && (
            <div className="chips">
              {m.files.map((f, i) => (
                <span key={i} className="chip">{f.name}{f.truncated ? ' (truncated)' : ''}</span>
              ))}
            </div>
          )}
          {m.wsFiles?.length > 0 && (
            <div className="chips">
              {m.wsFiles.map((f, i) => <span key={i} className="chip" title={f.path}>{f.name}</span>)}
            </div>
          )}
          {m.skill && <div className="chips"><span className="chip">skill: {m.skill}</span></div>}
          {m.content && <div className="prose plain">{m.content}</div>}
          {m.rag?.sources?.length > 0 && (
            <details className="sources">
              <summary>Used {m.rag.sources.length} passage{m.rag.sources.length > 1 ? 's' : ''} from “{m.rag.library}”</summary>
              {m.rag.sources.map((s, i) => (
                <div key={i} className="passage">
                  <div className="muted">[{i + 1}] {s.file}{s.page ? ` · page ${s.page}` : ''}</div>
                  <div>{s.text.length > 320 ? s.text.slice(0, 320) + '…' : s.text}</div>
                </div>
              ))}
            </details>
          )}
        </div>
      </div>
    );
  }

  // the model: on the left
  const s = m.stats;
  const waiting = live && !m.thinking && !m.content; // loading the model or reading the prompt
  return (
    <div className={'msg assistant' + (dim ? ' dim' : '')}>
      <div className="avatar" aria-hidden="true">C</div>
      <div className="bubble">
        {m.thinking && <ThinkingBlock text={m.thinking} secs={m.thinkSecs} live={live && phase === 'thinking'} />}
        {m.content && <Markdown text={m.content} />}
        {waiting && <span className="typing" role="status" aria-label="Ciel is working"><i /><i /><i /></span>}
        {live && phase === 'answering' && <span className="caret" />}
        {!live && m.content && (
          <div className="foot">
            {s?.tokens ? (
              <span>
                {s.tps ? `${s.tps.toFixed(1)} tok/s · ` : ''}
                {s.tokens} tokens
              </span>
            ) : null}
            <button
              onClick={() => {
                navigator.clipboard.writeText(m.content);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? 'Copied' : 'Copy reply'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// One answer from the model is one message on screen, however many steps it took: its thinking, the tools
// it used (shown as small steps) and the final text all sit in a single bubble, like a single reply.
// `ms` is a run of consecutive assistant and tool messages.
function Turn({ ms, live, phase, dim, chatId }) {
  const [copied, setCopied] = useState(false);
  const last = ms[ms.length - 1];
  const replies = ms.filter((x) => x.role === 'assistant' && x.content);
  const final = replies[replies.length - 1];
  const waiting = live && last.role === 'assistant' && !last.thinking && !last.content && !last.tool_calls?.length;
  const s = [...ms].reverse().find((x) => x.stats)?.stats;
  const steps = ms.filter((x) => x.role === 'tool').length;
  return (
    <div className={'msg assistant' + (dim ? ' dim' : '')}>
      <div className="avatar" aria-hidden="true">C</div>
      <div className="bubble turn">
        {ms.map((x, i) => {
          if (x.role === 'tool') return <ToolCard key={i} m={x} chatId={chatId} />;
          const here = live && i === ms.length - 1;
          return (
            <Fragment key={i}>
              {x.thinking && <ThinkingBlock text={x.thinking} secs={x.thinkSecs} live={here && phase === 'thinking'} />}
              {x.content && <Markdown text={x.content} />}
            </Fragment>
          );
        })}
        {waiting && <span className="typing" role="status" aria-label="Ciel is working"><i /><i /><i /></span>}
        {live && phase === 'answering' && last.role === 'assistant' && <span className="caret" />}
        {!live && final && (
          <div className="foot">
            {s?.tokens ? <span>{s.tps ? `${s.tps.toFixed(1)} tok/s · ` : ''}{s.tokens} tokens</span> : null}
            {steps > 0 && <span>{steps} step{steps > 1 ? 's' : ''}</span>}
            <button
              onClick={() => {
                navigator.clipboard.writeText(final.content);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              {copied ? 'Copied' : 'Copy reply'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

// Finished messages keep the same object, so they skip re-rendering while a reply streams.
export const TurnView = memo(
  Turn,
  (a, b) => a.live === b.live && a.phase === b.phase && a.dim === b.dim && a.chatId === b.chatId && a.ms.length === b.ms.length && a.ms.every((x, i) => x === b.ms[i])
);
export default memo(Message);
