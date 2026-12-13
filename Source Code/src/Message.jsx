import { memo, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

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

function Message({ m, live, phase, dim }) {
  const [copied, setCopied] = useState(false);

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
          {m.content && <div className="prose plain">{m.content}</div>}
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

// Finished messages keep the same object, so they skip re-rendering while a reply streams.
export default memo(Message);
