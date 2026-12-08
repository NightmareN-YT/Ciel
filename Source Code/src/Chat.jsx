import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Message from './Message.jsx';
import { ArrowUp, Paperclip, Stop } from './icons.jsx';
import { api } from './api.js';
import { ACCEPT, readAttachment } from './attach.js';
import { buildHistory, estimateNext, withSummary } from './context.js';
import { IMAGE_TOKENS, composeSystem, estTokens } from './prompt.js';

const MAX_INPUT_HEIGHT = 200;
const DEFAULT_CALIB = 1.15; // real token counts run a bit above the character-based estimate

// One line of transcript for the summariser (no thinking, no file bodies).
function plainLine(m) {
  const extra = [
    m.files?.length ? `files: ${m.files.map((f) => f.name).join(', ')}` : '',
    m.images?.length ? `${m.images.length} image(s)` : '',
  ].filter(Boolean).join('; ');
  return `${m.role === 'user' ? 'User' : 'Assistant'}: ${(m.content || '').slice(0, 1500)}${extra ? ` [${extra}]` : ''}`;
}

function Chat({ chat, settings, onChange }) {
  const [input, setInput] = useState('');
  const [atts, setAtts] = useState([]);
  const [dragging, setDragging] = useState(false);
  const [caps, setCaps] = useState(null); // model capabilities from Ollama, e.g. ['completion','vision','thinking']
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(null); // 'compacting' | 'thinking' | 'answering'
  const [error, setError] = useState('');
  const [notices, setNotices] = useState([]);
  const abortRef = useRef(null);
  const skipRef = useRef(false);
  const autoRef = useRef(false);
  const stoppedRef = useRef(false);
  const scrollRef = useRef(null);
  const stickRef = useRef(true);
  const fileRef = useRef(null);
  const inputRef = useRef(null);
  const calibRef = useRef(chat.calib ?? DEFAULT_CALIB);
  const sumRef = useRef({ summary: chat.summary || '', upTo: chat.summaryUpTo || 0 });

  const ctx = +settings.options.num_ctx;
  const upTo = chat.summaryUpTo || 0;
  const persona = settings.personas.find((p) => p.id === settings.personaId);
  const system = useMemo(
    () => composeSystem({ persona, identity: settings.identity, note: chat.note }),
    [persona, settings.identity, chat.note]
  );
  const addNotice = (t) => setNotices((n) => (n.includes(t) ? n : [...n, t]));
  const reserveFor = (think) =>
    Math.min(Math.round(ctx * 0.65), (+settings.answerReserve || 768) + (think ? +settings.maxThinkTokens || 1500 : 0));

  // keep the summary bookkeeping in step with the stored chat (e.g. after "Undo")
  useEffect(() => {
    sumRef.current = { summary: chat.summary || '', upTo: chat.summaryUpTo || 0 };
  }, [chat.summary, chat.summaryUpTo]);

  // Stop any running stream when this chat is closed/switched away.
  useEffect(() => () => abortRef.current?.(), []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [chat.messages]);

  // Grow the input with its content, up to a limit.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, MAX_INPUT_HEIGHT) + 'px';
  }, [input]);

  // Does the selected model accept images?
  useEffect(() => {
    let on = true;
    setCaps(null);
    if (settings.model) api.show(settings.model).then((d) => on && setCaps(d?.capabilities || null));
    return () => { on = false; };
  }, [settings.model]);
  const canSee = caps ? caps.includes('vision') : true; // unknown -> allow

  async function addFiles(list) {
    setError('');
    for (const f of Array.from(list)) {
      try {
        if (f.type.startsWith('image/') && !canSee) {
          throw new Error(`${settings.model} can't read images. Choose a model with vision.`);
        }
        const a = await readAttachment(f, ctx);
        setAtts((x) => [...x, a]);
      } catch (e) {
        setError(`${f.name || 'Image'}: ${e.message}`);
      }
    }
  }

  /* ---------- compacting ---------- */

  // One non-streaming-style call: collects the reply text. Returns null on failure or Stop.
  async function ask(messages) {
    let text = '';
    const h = api.chat({
      model: settings.model,
      messages,
      think: false,
      options: { temperature: 0.3, top_p: 0.9, top_k: 20, num_ctx: ctx },
      keep_alive: settings.keepAlive,
      onChunk: (c) => { text += c.message?.content || ''; },
    });
    abortRef.current = h.abort;
    const err = await h.done;
    if (err || stoppedRef.current) return null;
    return text.trim() || null;
  }

  async function summarize(prev, chunk) {
    const words = +settings.compactWords || 150;
    const extra = settings.compactInstructions?.trim();
    return ask([
      { role: 'system', content: 'You write compact, factual summaries of conversations. Output only the summary.' },
      {
        role: 'user',
        content:
          `Existing summary:\n${prev || '(none yet)'}\n\nNew part of the conversation:\n${chunk}\n\n` +
          `Rewrite the summary so it covers both, in at most ${words} words, as short bullet points. ` +
          `Keep goals, decisions, names, facts, numbers, preferences, code and file names, and unfinished tasks. ` +
          `Drop greetings and filler.${extra ? '\n' + extra : ''}`,
      },
    ]);
  }

  // Summarise everything older than the newest `compactKeep` messages of `messages`.
  async function compactMessages(messages, chatId) {
    const { summary: prev, upTo: start } = sumRef.current;
    const keep = Math.max(2, +settings.compactKeep || 4);
    let end = messages.length - keep;
    while (end > start && messages[end].role !== 'user') end--; // keep a whole turn
    if (end <= start) return null;

    const maxChars = Math.floor(ctx * 0.45 * 3.4);
    const chunks = [];
    let cur = '';
    for (const line of messages.slice(start, end).map(plainLine)) {
      if (cur && cur.length + line.length > maxChars) { chunks.push(cur); cur = ''; }
      cur += line + '\n';
    }
    if (cur) chunks.push(cur);

    let summary = prev;
    for (const ch of chunks) {
      summary = await summarize(summary, ch);
      if (!summary) return null;
    }
    sumRef.current = { summary, upTo: end };
    onChange(chatId, { summary, summaryUpTo: end });
    return { summary, count: end - start };
  }

  async function compactNow() {
    if (busy) return;
    setBusy(true);
    setPhase('compacting');
    setError('');
    setNotices([]);
    stoppedRef.current = false;
    const r = await compactMessages(chat.messages, chat.id);
    addNotice(
      r
        ? `Compacted ${r.count} messages into a summary of about ${estTokens(r.summary)} tokens.`
        : 'Nothing to compact yet, or the summary could not be made.'
    );
    abortRef.current = null;
    setBusy(false);
    setPhase(null);
  }

  /* ---------- chatting ---------- */

  async function run(base, think, chatId) {
    let content = '';
    let thinking = '';
    let tStart = null;
    let tEnd = null;
    let stats = null;
    let frame = 0;

    const commit = () => {
      frame = 0;
      onChange(chatId, {
        messages: [
          ...base,
          {
            role: 'assistant',
            content,
            thinking,
            thinkSecs: tStart ? Math.round(((tEnd ?? Date.now()) - tStart) / 100) / 10 : null,
            stats,
          },
        ],
      });
    };
    // Chunks arrive faster than the screen refreshes: draw at most once per frame.
    const push = (now) => {
      if (now) {
        cancelAnimationFrame(frame);
        commit();
      } else if (!frame) {
        frame = requestAnimationFrame(commit);
      }
    };
    push(true);

    // Fit the conversation into the window (system prompt + summary + newest messages).
    const built = buildHistory({
      system: withSummary(system, sumRef.current.summary),
      messages: base,
      upTo: sumRef.current.upTo,
      ctx,
      reserve: reserveFor(think),
      calib: calibRef.current,
    });
    if (built.dropped > 0) {
      addNotice(
        `${built.dropped} older message${built.dropped > 1 ? 's were' : ' was'} left out to fit the context window. Use Compact chat to keep a summary of them.`
      );
    }

    const o = settings.options;
    const handle = api.chat({
      model: settings.model,
      messages: built.messages,
      think,
      options: {
        temperature: +o.temperature,
        top_p: +o.top_p,
        top_k: +(o.top_k ?? 20),
        presence_penalty: +(o.presence_penalty ?? 0),
        num_ctx: ctx,
      },
      keep_alive: settings.keepAlive,
      onChunk: (c) => {
        const m = c.message || {};
        if (m.thinking) {
          if (!tStart) tStart = Date.now();
          thinking += m.thinking;
          setPhase('thinking');
          const cap = +settings.maxThinkTokens;
          if (cap > 0 && think && !skipRef.current && estTokens(thinking) > cap) {
            skipRef.current = true; // thinking ran too long: stop it and answer directly
            autoRef.current = true;
            abortRef.current?.();
          }
        }
        if (m.content) {
          if (tStart && !tEnd) tEnd = Date.now();
          content += m.content;
          setPhase('answering');
        }
        if (c.done) {
          if (tStart && !tEnd) tEnd = Date.now();
          stats = {
            tokens: c.eval_count,
            tps: c.eval_duration ? c.eval_count / (c.eval_duration / 1e9) : null,
            prompt: c.prompt_eval_count,
          };
          // Learn how far the estimate is from Ollama's real count. Skip small counts: those
          // usually mean part of the prompt was served from Ollama's cache.
          if (c.prompt_eval_count && built.estimate > 0 && c.prompt_eval_count >= 0.7 * built.estimate) {
            const ratio = c.prompt_eval_count / built.estimate;
            calibRef.current = Math.min(2.5, Math.max(0.9, 0.6 * calibRef.current + 0.4 * ratio));
          }
        }
        push();
      },
    });
    abortRef.current = handle.abort;
    const err = await handle.done;
    if (tStart && !tEnd) tEnd = Date.now();
    push(true);
    return { err, content, thinking };
  }

  async function send() {
    const text = input.trim();
    if ((!text && !atts.length) || busy) return;
    if (!settings.model) return setError('Pick a model first.');

    const userMsg = { role: 'user', content: text };
    const imgs = atts.filter((a) => a.kind === 'image');
    const fls = atts.filter((a) => a.kind === 'text');
    if (imgs.length) userMsg.images = imgs.map((a) => a.data);
    if (fls.length) userMsg.files = fls.map((a) => ({ name: a.name, text: a.text, truncated: a.truncated }));

    setInput('');
    setAtts([]);
    setError('');
    setNotices([]);
    setBusy(true);
    stickRef.current = true;
    stoppedRef.current = false;
    sumRef.current = { summary: chat.summary || '', upTo: chat.summaryUpTo || 0 };

    const chatId = chat.id;
    const base = [...chat.messages, userMsg];
    onChange(chatId, {
      title: chat.messages.length ? chat.title : (text || atts[0].name).slice(0, 48),
      messages: base,
    });

    // Auto-compact when the prompt is about to fill the space available for it.
    if (settings.autoCompact) {
      const budget = ctx - reserveFor(settings.think);
      const projected =
        estimateNext(withSummary(system, sumRef.current.summary), base, sumRef.current.upTo) * calibRef.current;
      if (projected > (budget * (+settings.compactAt || 80)) / 100) {
        setPhase('compacting');
        const r = await compactMessages(chat.messages, chatId); // the new message stays untouched
        if (r) addNotice(`Older messages were compacted automatically (${r.count} messages became a short summary).`);
      }
    }
    if (stoppedRef.current) {
      abortRef.current = null;
      setBusy(false);
      setPhase(null);
      return;
    }

    setPhase(settings.think ? 'thinking' : 'answering');
    let think = settings.think;
    let r;
    for (;;) {
      r = await run(base, think, chatId);
      if (skipRef.current) {
        skipRef.current = false;
        think = false;
        if (autoRef.current) {
          autoRef.current = false;
          addNotice('Thinking ran past the limit, so the model answered directly. You can change the limit in Settings.');
        }
        continue;
      }
      if (r.err && think && /think/i.test(r.err)) { think = false; continue; } // model can't think
      break;
    }
    if (r.err) {
      setError(r.err);
      if (!r.content && !r.thinking) onChange(chatId, { messages: base });
    }
    onChange(chatId, { calib: calibRef.current });
    abortRef.current = null;
    setBusy(false);
    setPhase(null);
  }

  const stop = () => {
    stoppedRef.current = true;
    abortRef.current?.();
  };
  const skipThinking = () => {
    skipRef.current = true;
    abortRef.current?.();
  };

  /* ---------- meter ---------- */

  const nextRaw = useMemo(
    () => estimateNext(withSummary(system, chat.summary), chat.messages, upTo),
    [system, chat.messages, chat.summary, upTo]
  );
  const calib = chat.calib ?? DEFAULT_CALIB;
  const used = Math.round(
    (nextRaw + estTokens(input) + atts.reduce((n, a) => n + (a.kind === 'image' ? IMAGE_TOKENS : a.tokens), 0)) * calib
  );
  const budget = ctx - reserveFor(settings.think);
  const barClass = used > budget ? ' warn' : used > (budget * (+settings.compactAt || 80)) / 100 ? ' soft' : '';
  const last = chat.messages[chat.messages.length - 1];
  const lastIndex = chat.messages.length - 1;
  const canSend = !!input.trim() || atts.length > 0;
  const canCompact = chat.messages.length - upTo > Math.max(2, +settings.compactKeep || 4);

  return (
    <section
      className="chat"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={(e) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}
    >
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
            <textarea
              rows={3}
              value={chat.note}
              placeholder="Extra instructions that apply only to this chat"
              onChange={(e) => onChange(chat.id, { note: e.target.value })}
            />
          </details>

          {chat.messages.length === 0 && (
            <div className="empty">
              <h1>{settings.model || 'Pick a model to begin'}</h1>
              <p>Runs on this computer through Ollama. Nothing leaves your machine.</p>
            </div>
          )}

          {chat.messages.map((m, i) => {
            const live = busy && i === lastIndex;
            return (
              <Fragment key={i}>
                {chat.summary && i === upTo && (
                  <div className="divider">
                    <details>
                      <summary>Earlier messages were compacted into a summary</summary>
                      <p>{chat.summary}</p>
                      <button className="link" onClick={() => onChange(chat.id, { summary: '', summaryUpTo: 0 })}>
                        Undo compaction
                      </button>
                    </details>
                  </div>
                )}
                <Message m={m} dim={i < upTo} live={live} phase={live ? phase : null} />
              </Fragment>
            );
          })}
          {notices.map((n) => <div key={n} className="notice">{n}</div>)}
          {error && <div className="error">{error}</div>}
        </div>
      </div>

      <div className="composer-wrap">
        <div className="column">
          <div className={'composer' + (dragging ? ' drag' : '')}>
            {atts.length > 0 && (
              <div className="chips att">
                {atts.map((a) => (
                  <span key={a.id} className="chip">
                    {a.kind === 'image' && <img src={'data:image/jpeg;base64,' + a.data} alt="" />}
                    {a.name}
                    {a.kind === 'text' && <em>{a.truncated ? 'truncated · ' : ''}~{a.tokens} tokens</em>}
                    <button
                      className="x"
                      title="Remove"
                      aria-label={`Remove ${a.name}`}
                      onClick={() => setAtts((x) => x.filter((y) => y.id !== a.id))}
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="composer-row">
              <input
                ref={fileRef}
                type="file"
                multiple
                accept={ACCEPT}
                hidden
                onChange={(e) => { addFiles(e.target.files); e.target.value = ''; }}
              />
              <button
                className="icon-btn"
                title="Attach images or files"
                aria-label="Attach images or files"
                onClick={() => fileRef.current?.click()}
              >
                <Paperclip />
              </button>
              <textarea
                ref={inputRef}
                rows={1}
                value={input}
                placeholder={dragging ? 'Drop files to attach' : 'Message Ciel'}
                onChange={(e) => setInput(e.target.value)}
                onPaste={(e) => {
                  const imgs = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
                  if (imgs.length) { e.preventDefault(); addFiles(imgs); }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="composer-actions">
                {busy && phase === 'thinking' && (
                  <button className="text-btn" onClick={skipThinking} title="Stop thinking and answer directly">
                    Skip thinking
                  </button>
                )}
                {busy ? (
                  <button className="send primary" onClick={stop} title="Stop" aria-label="Stop">
                    <Stop />
                  </button>
                ) : (
                  <button className="send primary" onClick={send} disabled={!canSend} title="Send (Enter)" aria-label="Send">
                    <ArrowUp />
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className={'ctxbar' + barClass}>
            <div style={{ width: Math.min(100, (used / ctx) * 100) + '%' }} />
          </div>
          <div className={'ctxline' + (barClass ? ' warn' : '')}>
            {phase === 'compacting' ? 'Compacting older messages… ' : ''}
            ~{used} of {ctx} tokens
            {used > budget && ' · older messages will be left out'}
            {last?.stats?.prompt ? ` · last prompt ${last.stats.prompt}` : ''}
            {!canSee ? ' · no vision' : ''}
            {' · '}
            <button className="link" onClick={compactNow} disabled={busy || !canCompact}>Compact chat</button>
          </div>
        </div>
      </div>
    </section>
  );
}

// Only re-render when this chat, the settings, or the callback change (not on status polling).
export default memo(Chat);
