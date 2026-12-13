import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { buildHistory, estimateNext, withSummary } from './context.js';
import { chunkTranscript, compactRange, plainLine, summaryMessages } from './compact.js';
import { composeSystem, estTokens } from './prompt.js';

export const DEFAULT_CALIB = 1.15; // real token counts run a bit above the character-based estimate

// Everything that happens when you talk to the model: building the request, streaming the reply,
// thinking limits, trimming and compacting the conversation, and the token meter.
export function useChat(chat, settings, onChange) {
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(null); // 'compacting' | 'thinking' | 'answering'
  const [error, setError] = useState('');
  const [notices, setNotices] = useState([]);
  const abortRef = useRef(null);
  const skipRef = useRef(false);
  const autoRef = useRef(false);
  const stoppedRef = useRef(false);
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

  /* ---------- compacting ---------- */

  // One request whose whole reply is collected. Returns null on failure or Stop.
  async function ask(messages) {
    let text = '';
    const h = api.chat({
      model: settings.model,
      messages,
      think: false,
      options: { temperature: 0.3, top_p: 0.9, top_k: 20, num_ctx: ctx },
      keepAlive: settings.keepAlive,
      onChunk: (c) => { text += c.message?.content || ''; },
    });
    abortRef.current = h.abort;
    const err = await h.done;
    if (err || stoppedRef.current) return null;
    return text.trim() || null;
  }

  // Summarise everything older than the newest `compactKeep` messages of `messages`.
  async function compactMessages(messages, chatId) {
    const { summary: prev, upTo: start } = sumRef.current;
    const end = compactRange(messages, start, Math.max(2, +settings.compactKeep || 4));
    if (end == null) return null;

    const chunks = chunkTranscript(messages.slice(start, end).map(plainLine), Math.floor(ctx * 0.45 * 3.4));
    const opts = { words: +settings.compactWords || 150, extra: settings.compactInstructions };
    let summary = prev;
    for (const ch of chunks) {
      summary = await ask(summaryMessages(summary, ch, opts));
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
      keepAlive: settings.keepAlive,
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
          // Learn how far the estimate is from the engine's real count. Skip small counts: those
          // usually mean part of the prompt was served from the engine's prompt cache.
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

  // Returns true when the message was accepted (so the composer can clear itself).
  async function send(text, atts) {
    if ((!text && !atts.length) || busy) return false;
    if (!settings.model) { setError('Pick a model first.'); return false; }

    const userMsg = { role: 'user', content: text };
    const imgs = atts.filter((a) => a.kind === 'image');
    const fls = atts.filter((a) => a.kind === 'text');
    if (imgs.length) userMsg.images = imgs.map((a) => a.data);
    if (fls.length) userMsg.files = fls.map((a) => ({ name: a.name, text: a.text, truncated: a.truncated }));

    setError('');
    setNotices([]);
    setBusy(true);
    stoppedRef.current = false;
    sumRef.current = { summary: chat.summary || '', upTo: chat.summaryUpTo || 0 };

    const chatId = chat.id;
    const base = [...chat.messages, userMsg];
    onChange(chatId, {
      title: chat.messages.length ? chat.title : (text || atts[0].name).slice(0, 48),
      messages: base,
    });
    finishSend(chatId, base).catch((e) => {
      setError(String(e?.message || e));
      abortRef.current = null;
      setBusy(false);
      setPhase(null);
    });
    return true;
  }

  async function finishSend(chatId, base) {
    // Auto-compact when the prompt is about to fill the space available for it.
    if (settings.autoCompact) {
      const budget = ctx - reserveFor(settings.think);
      const projected =
        estimateNext(withSummary(system, sumRef.current.summary), base, sumRef.current.upTo) * calibRef.current;
      if (projected > (budget * (+settings.compactAt || 80)) / 100) {
        setPhase('compacting');
        const r = await compactMessages(base.slice(0, -1), chatId); // the new message stays untouched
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

  /* ---------- token meter ---------- */

  const nextRaw = useMemo(
    () => estimateNext(withSummary(system, chat.summary), chat.messages, upTo),
    [system, chat.messages, chat.summary, upTo]
  );
  const baseTokens = Math.round(nextRaw * (chat.calib ?? DEFAULT_CALIB)); // what the next request carries, before your draft
  const budget = ctx - reserveFor(settings.think);
  const canCompact = chat.messages.length - upTo > Math.max(2, +settings.compactKeep || 4);

  return { busy, phase, error, notices, send, stop, skipThinking, compactNow, baseTokens, budget, canCompact, ctx };
}
