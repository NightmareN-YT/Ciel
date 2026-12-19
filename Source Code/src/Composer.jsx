import { useLayoutEffect, useRef } from 'react';
import { ArrowUp, Paperclip, Stop } from './icons.jsx';
import { ACCEPT } from './attach.js';
import { IMAGE_TOKENS, estTokens } from './prompt.js';

const MAX_INPUT_HEIGHT = 200;

// The message box: text, attachments, send/stop, and the context meter under it.
export default function Composer({
  value, onChange, onSend, onStop, onSkip, onCompact,
  busy, phase, att, ctx, baseTokens, budget, compactAt, lastPrompt, canCompact,
}) {
  const inputRef = useRef(null);
  const fileRef = useRef(null);

  // Grow the box with its content, up to a limit.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, MAX_INPUT_HEIGHT) + 'px';
  }, [value]);

  const text = value.trim();
  const canSend = !!text || att.atts.length > 0;
  const submit = async () => {
    if (!canSend || busy) return;
    if (await onSend(text, att.atts)) { onChange(''); att.clear(); }
  };

  // meter: what the next request carries, with your draft and attachments
  const used = baseTokens + Math.round(estTokens(value)) + att.atts.reduce((n, a) => n + (a.kind === 'image' ? IMAGE_TOKENS : a.tokens), 0);
  const soft = (budget * (+compactAt || 80)) / 100;
  const barClass = used > budget ? ' warn' : used > soft ? ' soft' : '';

  return (
    <div className="composer-wrap">
      <div className="column">
        <div className={'composer' + (att.dragging ? ' drag' : '')}>
          {att.atts.length > 0 && (
            <div className="chips att">
              {att.atts.map((a) => (
                <span key={a.id} className="chip">
                  {a.kind === 'image' && <img src={'data:image/jpeg;base64,' + a.data} alt="" />}
                  {a.name}
                  {a.kind === 'file' && <em>{Math.max(1, Math.round(a.size / 1024))} KB · saved to the workspace</em>}
                  {a.kind === 'text' && <em>{a.truncated ? 'truncated · ' : ''}~{a.tokens} tokens</em>}
                  <button className="x" title="Remove" aria-label={`Remove ${a.name}`} onClick={() => att.setAtts((x) => x.filter((y) => y.id !== a.id))}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <div className="composer-row">
            <input ref={fileRef} type="file" multiple accept={att.agent ? undefined : ACCEPT} hidden onChange={(e) => { att.addFiles(e.target.files); e.target.value = ''; }} />
            <button className="icon-btn" title="Attach images or files" aria-label="Attach images or files" onClick={() => fileRef.current?.click()}>
              <Paperclip />
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              value={value}
              placeholder={att.dragging ? 'Drop files to attach' : 'Message Ciel'}
              onChange={(e) => onChange(e.target.value)}
              onPaste={(e) => {
                const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
                if (imgs.length) { e.preventDefault(); att.addFiles(imgs); }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="composer-actions">
              {busy && phase === 'thinking' && (
                <button className="text-btn" onClick={onSkip} title="Stop thinking and answer directly">Skip thinking</button>
              )}
              {busy ? (
                <button className="send primary" onClick={onStop} title="Stop" aria-label="Stop"><Stop /></button>
              ) : (
                <button className="send primary" onClick={submit} disabled={!canSend} title="Send (Enter)" aria-label="Send"><ArrowUp /></button>
              )}
            </div>
          </div>
        </div>
        <div className={'ctxbar' + barClass}>
          <div style={{ width: Math.min(100, (used / ctx) * 100) + '%' }} />
        </div>
        <div className={'ctxline' + (barClass ? ' warn' : '')}>
          {phase === 'searching' ? 'Searching the library… ' : ''}
          {phase === 'compacting' ? 'Compacting older messages… ' : ''}
          ~{used} of {ctx} tokens
          {used > budget && ' · older messages will be left out'}
          {lastPrompt ? ` · last prompt ${lastPrompt}` : ''}
          {!att.canSee ? ' · no vision' : ''}
          {' · '}
          <button className="link" onClick={onCompact} disabled={busy || !canCompact}>Compact chat</button>
        </div>
      </div>
    </div>
  );
}
