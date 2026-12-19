import { Fragment, memo, useEffect, useRef, useState } from 'react';
import Composer from './Composer.jsx';
import Message, { TurnView } from './Message.jsx';
import ToolsStatus from './ToolsStatus.jsx';
import { useAttachments } from './useAttachments.js';
import { useChat } from './useChat.js';

// The model wants to run code or install a skill: show exactly what, and let you decide.
function Approval({ req, onAnswer }) {
  const a = req.args || {};
  const install = req.name === 'install_skill';
  if (req.name === 'load_skill') {
    const sk = req.skill;
    return (
      <div className="approval" role="alertdialog" aria-label="Approval needed">
        <strong>The model wants to load the “{sk.name}” skill</strong>
        <p className="muted">{sk.description}</p>
        <p className="muted small">
          {sk.requirements.length ? <>Loading installs: <code>{sk.requirements.join(', ')}</code> (downloaded from the Python package index, into a folder only this skill uses; Unload deletes it).</> : 'Nothing needs to be installed.'}
          {req.needsPython ? ' Python is not set up yet, so it is downloaded first (about 40 MB, one time).' : ''}
        </p>
        <div className="inline wrap">
          <button className="primary" onClick={() => onAnswer('once')}>Load it</button>
          <button className="danger" onClick={() => onAnswer('deny')}>Don't allow</button>
        </div>
      </div>
    );
  }
  return (
    <div className="approval" role="alertdialog" aria-label="Approval needed">
      <strong>{install ? 'The model wants to install a skill' : 'The model wants to run Python'}</strong>
      {install ? (
        <p className="muted">From the folder <code>{a.path}</code> in this chat's workspace. A skill is instructions that can tell the model to run code, so only allow skills you wrote or trust.</p>
      ) : a.script ? (
        <p className="muted">Script <code>{a.script}</code>{a.args?.length ? <> with arguments <code>{a.args.join(' ')}</code></> : null}</p>
      ) : (
        <pre className="tool-code">{a.code}</pre>
      )}
      {req.needsPython && <p className="muted small">Python isn't set up yet. It will be downloaded first (about 60 MB, one time).</p>}
      <p className="muted small">It runs on this computer with no internet access, can only use this chat's folder for files, and stops after a time limit. This is not a full sandbox, so read the code if the files are from someone you don't trust.</p>
      <div className="inline wrap">
        <button className="primary" onClick={() => onAnswer('once')}>Allow once</button>
        {!install && <button onClick={() => onAnswer('chat')}>Allow for this chat</button>}
        <button className="danger" onClick={() => onAnswer('deny')}>Don't allow</button>
      </div>
    </div>
  );
}

const STARTERS = ['Explain something in simple words', 'Help me write an email', 'Summarize a text I paste', 'Brainstorm ideas with me'];

// One conversation: the messages, and the box to write the next one.
function Chat({ chat, settings, setSettings, onChange, lib }) {
  const [draft, setDraft] = useState('');
  const c = useChat(chat, settings, onChange, lib);
  const att = useAttachments({ model: settings.model, ctx: c.ctx, agent: c.agentOn });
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

  // one answer from the model (its thinking, tool steps and text) shows as one message
  const items = [];
  chat.messages.forEach((m, i) => {
    const prev = items[items.length - 1];
    if (m.role === 'user') items.push({ m, i });
    else if (prev?.ms) { prev.ms.push(m); prev.end = i; }
    else items.push({ ms: [m], i, end: i });
  });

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

          {settings.agent && !c.agentOn && <ToolsStatus settings={settings} setSettings={setSettings} />}

          {chat.messages.length === 0 && (
            <div className="empty">
              <h1>{settings.model || 'Pick a model to begin'}</h1>
              <p>Runs on this computer. Nothing leaves your machine.</p>
              {lib && <p className="msgline">Answering from your library “{lib.name}”.</p>}
              <div className="starters">
                {STARTERS.map((s) => <button key={s} onClick={() => setDraft(s)}>{s}</button>)}
              </div>
            </div>
          )}

          <div className="thread">
            {items.map((it) => {
              const i = it.i;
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
                  {it.ms ? (
                    <TurnView ms={it.ms} dim={i < upTo} live={c.busy && it.end === lastIndex} phase={c.busy && it.end === lastIndex ? c.phase : null} chatId={chat.id} />
                  ) : (
                    <Message m={it.m} dim={i < upTo} live={false} phase={null} chatId={chat.id} />
                  )}
                </Fragment>
              );
            })}
          </div>
          {c.toolNote && <div className="notice" role="status">{c.toolNote}</div>}
          {c.pending && <Approval req={c.pending} onAnswer={c.answerPending} />}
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
