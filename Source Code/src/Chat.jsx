import { Fragment, memo, useEffect, useRef, useState } from 'react';
import Composer from './Composer.jsx';
import Message from './Message.jsx';
import { useAttachments } from './useAttachments.js';
import { useChat } from './useChat.js';

const STARTERS = ['Explain something in simple words', 'Help me write an email', 'Summarize a text I paste', 'Brainstorm ideas with me'];

// One conversation: the messages, and the box to write the next one.
function Chat({ chat, settings, onChange }) {
  const [draft, setDraft] = useState('');
  const c = useChat(chat, settings, onChange);
  const att = useAttachments({ model: settings.model, ctx: c.ctx });
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const upTo = chat.summaryUpTo || 0;
  const lastIndex = chat.messages.length - 1;
  const last = chat.messages[lastIndex];
  const error = c.error || att.error;

  // follow the newest text while it streams, unless you scrolled up
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  const send = (text, atts) => {
    stickRef.current = true;
    att.clearError();
    return c.send(text, atts);
  };

  return (
    <section className="chat" {...att.dropProps}>
      <div
        className="scroll"
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="column">
          <details className="note">
            <summary>Instructions for this chat{chat.note?.trim() ? ' (set)' : ''}</summary>
            <textarea rows={3} value={chat.note} placeholder="Extra instructions that apply only to this chat"
              onChange={(e) => onChange(chat.id, { note: e.target.value })} />
          </details>

          {chat.messages.length === 0 && (
            <div className="empty">
              <h1>{settings.model || 'Pick a model to begin'}</h1>
              <p>Runs on this computer. Nothing leaves your machine.</p>
              <div className="starters">
                {STARTERS.map((s) => <button key={s} onClick={() => setDraft(s)}>{s}</button>)}
              </div>
            </div>
          )}

          <div className="thread">
            {chat.messages.map((m, i) => {
              const live = c.busy && i === lastIndex;
              return (
                <Fragment key={i}>
                  {chat.summary && i === upTo && (
                    <div className="divider">
                      <details>
                        <summary>Earlier messages were compacted into a summary</summary>
                        <p>{chat.summary}</p>
                        <button className="link" onClick={() => onChange(chat.id, { summary: '', summaryUpTo: 0 })}>Undo compaction</button>
                      </details>
                    </div>
                  )}
                  <Message m={m} dim={i < upTo} live={live} phase={live ? c.phase : null} />
                </Fragment>
              );
            })}
          </div>
          {c.notices.map((n) => <div key={n} className="notice">{n}</div>)}
          {error && <div className="error">{error}</div>}
        </div>
      </div>

      <Composer
        value={draft} onChange={setDraft} onSend={send}
        onStop={c.stop} onSkip={c.skipThinking} onCompact={c.compactNow}
        busy={c.busy} phase={c.phase} att={att} ctx={c.ctx}
        baseTokens={c.baseTokens} budget={c.budget} compactAt={settings.compactAt}
        lastPrompt={last?.stats?.prompt} canCompact={c.canCompact}
      />
    </section>
  );
}

// Only re-render when this chat, the settings, or the callback change (not on status polling).
export default memo(Chat);
