import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from './api.js';
import { call, cleanError, runTask } from './util.js';
import { buildHistory, estimateNext, withSummary } from './context.js';
import { chunkTranscript, compactRange, plainLine, summaryMessages } from './compact.js';
import { composeSystem, estTokens } from './prompt.js';

export const MIN_AGENT_CTX = 6144; // tools and skills need about 2000 tokens of room
const toB64 = (file) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(String(r.result).split(',')[1] || '');
  r.onerror = () => rej(r.error);
  r.readAsDataURL(file);
});

export const DEFAULT_CALIB = 1.15; // real token counts run a bit above the character-based estimate

// Everything that happens when you talk to the model: building the request, streaming the reply,
// thinking limits, trimming and compacting the conversation, and the token meter.
export function useChat(chat, settings, onChange, lib) {
  const [busy, setBusy] = useState(false);
  const [phase, setPhase] = useState(null); // 'searching' | 'compacting' | 'thinking' | 'answering'
  const [error, setError] = useState('');
  const [notices, setNotices] = useState([]);
  const [pending, setPending] = useState(null); // a tool waiting for your approval
  const [toolNote, setToolNote] = useState(''); // what a running tool is doing
  const [desc, setDesc] = useState(null); // tool definitions and the skills list, for the token meter
  const pendingRef = useRef(null);
  const allowRef = useRef(!!chat.allowCode); // "allow for this chat", also for the rest of a turn that is still running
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
  const agentOn = !!settings.agent && ctx >= MIN_AGENT_CTX;
  useEffect(() => {
    let on = true;
    if (!agentOn) { setDesc(null); return undefined; }
    call('toolDescribe').then((d) => on && setDesc(d)).catch(() => {});
    return () => { on = false; };
  }, [agentOn, chat.id, busy]); // read again after each turn: libraries and skills may have changed
  const fullSystem = desc ? `${system ? system + '\n\n' : ''}${desc.system}` : system;
  const toolTokens = desc ? estTokens(JSON.stringify(desc.tools)) : 0;
  const addNotice = (t) => setNotices((n) => (n.includes(t) ? n : [...n, t]));
  const reserveFor = (think) =>
    Math.min(Math.round(ctx * 0.65), (+settings.answerReserve || 768) + (think ? +settings.maxThinkTokens || 1500 : 0));

  useEffect(() => { allowRef.current = !!chat.allowCode; }, [chat.allowCode, chat.id]);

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

  async function run(base, think, chatId, sysText = system, tools = null) {
    let content = '';
    let thinking = '';
    let tStart = null;
    let tEnd = null;
    let stats = null;
    let toolCalls = null;
    let frame = 0;

    const current = () => ({
      role: 'assistant',
      content,
      thinking,
      thinkSecs: tStart ? Math.round(((tEnd ?? Date.now()) - tStart) / 100) / 10 : null,
      stats,
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    });
    const commit = () => {
      frame = 0;
      onChange(chatId, { messages: [...base, current()] });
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
      system: withSummary(sysText, sumRef.current.summary),
      messages: base,
      upTo: sumRef.current.upTo,
      ctx,
      reserve: reserveFor(think) + (tools ? estTokens(JSON.stringify(tools)) : 0),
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
      tools: tools || undefined,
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
        if (m.tool_calls?.length) toolCalls = m.tool_calls;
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
    return { err, content, thinking, toolCalls, msg: current() };
  }

  /* ---------- tools ---------- */

  // Wait for you to approve or refuse a tool. Resolves to 'once' | 'chat' | 'deny'.
  function askApproval(req) {
    return new Promise((resolve) => {
      pendingRef.current = (d) => { pendingRef.current = null; setPending(null); resolve(d); };
      setPending(req);
    });
  }
  const answerPending = (d) => pendingRef.current?.(d);

  // Run one tool call from the model and turn the result into a message for the conversation.
  async function executeTool(chatId, tc) {
    const name = tc.function?.name || '';
    const msg = { role: 'tool', tool_call_id: tc.id, name, args: null, content: '', ok: false };
    let args;
    try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {
      msg.content = 'The arguments were not valid JSON. Send the call again with valid JSON.';
      return msg;
    }
    msg.args = args;
    if (stoppedRef.current) { msg.content = 'Not run: the user stopped the reply.'; return msg; }

    let approved = true;
    // loading a skill installs software (its libraries), so you are asked first
    if (name === 'load_skill') {
      const sk = (await call('skillList').catch(() => [])).find((x) => x.name === String(args.name || '').trim().toLowerCase());
      if (sk && !sk.loaded && !sk.error) {
        const py = sk.requirements.length ? await call('pyStatus').catch(() => null) : null;
        if ((await askApproval({ name: 'load_skill', skill: sk, needsPython: !!py && !py.installed })) === 'deny') {
          msg.content = 'The user did not approve loading this skill.';
          return msg;
        }
        if (py && !py.installed) {
          setToolNote('Setting up Python (one time)…');
          const r = await runTask('py-install', {}, (p) => setToolNote(`Setting up Python: ${p.status}`));
          if (r.error) { setToolNote(''); msg.content = `Python could not be set up: ${r.error}`; return msg; }
        }
        setToolNote(`Installing what "${sk.name}" needs…`);
        const r = await runTask('skill-load', { name: sk.name }, (p) => setToolNote(`${sk.name}: ${p.status}`));
        if (r.error) { setToolNote(''); msg.content = `The skill could not be loaded: ${r.error}`; return msg; }
      }
    }
    const needs = name === 'install_skill' || (name === 'run_python' && settings.codeApproval !== 'auto' && !allowRef.current);
    if (needs) {
      const py = name === 'run_python' ? await call('pyStatus').catch(() => null) : null;
      const d = await askApproval({ name, args, needsPython: !!py && !py.installed });
      if (d === 'deny') { msg.content = 'The user did not approve this.'; return msg; }
      if (d === 'chat') { allowRef.current = true; onChange(chatId, { allowCode: true }); }
    }
    if (name === 'run_python') {
      const py = await call('pyStatus').catch(() => null);
      if (py && !py.installed) {
        setToolNote('Setting up Python (one time)…');
        await runTask('py-install', {}, (p) => setToolNote(`Setting up Python: ${p.status}${p.total ? ` ${Math.round((p.completed / p.total) * 100)}%` : ''}`));
      }
    }
    setToolNote(name === 'run_python' ? 'Running Python…' : `Using ${name}…`);
    try {
      const r = await call('toolRun', { chatId, name, args, approved, maxChars: Math.floor(ctx * 0.3 * 3.4) });
      msg.content = r.text || '';
      msg.ok = !!r.ok;
      if (r.files?.length) msg.files = r.files;
    } catch (e) {
      msg.content = cleanError(e);
    }
    setToolNote('');
    return msg;
  }

  // Returns true when the message was accepted (so the composer can clear itself).
  async function send(text, atts) {
    if ((!text && !atts.length) || busy) return false;
    if (!settings.model) { setError('Pick a model first.'); return false; }

    const userMsg = { role: 'user', content: text };
    // "/skill-name something": use that skill
    const slash = agentOn ? text.match(/^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/) : null;
    if (slash) {
      const known = await call('skillList').catch(() => []);
      if (known.some((s) => s.name === slash[1] && !s.error)) {
        userMsg.skill = slash[1];
        userMsg.content = (slash[2] || '').trim() || `Use the ${slash[1]} skill.`;
      }
    }
    const imgs = atts.filter((a) => a.kind === 'image');
    const fls = atts.filter((a) => a.kind === 'text');
    if (imgs.length) userMsg.images = imgs.map((a) => a.data);
    if (fls.length) userMsg.files = fls.map((a) => ({ name: a.name, text: a.text, truncated: a.truncated }));

    setError('');
    setNotices([]);
    setBusy(true);
    stoppedRef.current = false;
    sumRef.current = { summary: chat.summary || '', upTo: chat.summaryUpTo || 0 };

    if (settings.agent && !agentOn) addNotice(`Tools are off because the context size (${ctx}) is smaller than ${MIN_AGENT_CTX}. Raise it in Settings → Generation (try Auto-fit) to let the model use files, Python and skills.`);
    const chatId = chat.id;
    const base = [...chat.messages, userMsg];
    onChange(chatId, {
      title: chat.messages.length ? chat.title : (text || atts[0].name).slice(0, 48),
      messages: base,
    });
    finishSend(chatId, base, atts).catch((e) => {
      setError(String(e?.message || e));
      abortRef.current = null;
      setBusy(false);
      setPhase(null);
    });
    return true;
  }

  // Look up the passages of the chat's library that match this question. Never blocks the answer:
  // if the search fails the model just answers without them, and you are told why.
  async function retrieve(messages) {
    const q = messages[messages.length - 1].content?.trim() || '';
    if (!q) return null;
    const prev = [...messages.slice(0, -1)].reverse().find((m) => m.role === 'user')?.content?.trim();
    const query = q.length < 40 && prev ? `${prev} ${q}` : q; // a short follow-up is searched together with the question before it
    try {
      const r = await call('ragSearch', { library: lib.id, query, k: +settings.ragTopK || 5, maxChars: Math.floor(ctx * 0.35 * 3.4) });
      if (r.note) addNotice(r.note);
      if (!r.passages.length) {
        addNotice(r.mode === 'empty' ? `The library “${lib.name}” has no documents yet.` : `Nothing in “${lib.name}” matched, so the model answered without it.`);
        return null;
      }
      return { library: r.library, sources: r.passages.map((p) => ({ file: p.file, page: p.page, text: p.text, score: p.score })) };
    } catch (e) {
      addNotice(`Library search failed (${cleanError(e)}), so the model answered without it.`);
      return null;
    }
  }

  async function finishSend(chatId, base, atts = []) {
    // with tools on, attached files are saved into this chat's workspace folder for the model to open
    const saveList = agentOn ? atts.filter((a) => a.file) : [];
    if (saveList.length) {
      setToolNote('Saving attached files…');
      const wsFiles = [];
      for (const a of saveList) {
        try {
          const info = await call('wsSave', { chatId, name: a.name, b64: await toB64(a.file) });
          wsFiles.push({ name: info.name, path: info.path, size: info.size });
        } catch (e) {
          addNotice(`${a.name} could not be saved (${cleanError(e)}).`);
        }
      }
      setToolNote('');
      base = [...base.slice(0, -1), { ...base[base.length - 1], wsFiles }];
      onChange(chatId, { messages: base });
    }
    if (lib) {
      setPhase('searching');
      const rag = await retrieve(base);
      if (rag) {
        base = [...base.slice(0, -1), { ...base[base.length - 1], rag }];
        onChange(chatId, { messages: base });
      }
    }
    const d = agentOn ? await call('toolDescribe').catch(() => null) : null;
    const sysText = d ? `${system ? system + '\n\n' : ''}${d.system}` : system;
    const toolTok = d ? estTokens(JSON.stringify(d.tools)) : 0;

    // Auto-compact when the prompt is about to fill the space available for it.
    if (settings.autoCompact) {
      const budget = ctx - reserveFor(settings.think);
      const projected =
        (estimateNext(withSummary(sysText, sumRef.current.summary), base, sumRef.current.upTo) + toolTok) * calibRef.current;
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

    const maxSteps = Math.max(1, +settings.maxSteps || 12);
    let cur = base;
    let r;
    for (let step = 0; ; step++) {
      setPhase(settings.think ? 'thinking' : 'answering');
      let think = settings.think;
      for (;;) {
        r = await run(cur, think, chatId, sysText, d?.tools);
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
      if (r.err || !r.toolCalls?.length) break;
      if (stoppedRef.current || step >= maxSteps) {
        // never leave tool calls without results: keep the text, drop the calls
        if (!stoppedRef.current) addNotice(`Stopped after ${maxSteps} tool steps. Send another message to continue.`);
        onChange(chatId, { messages: [...cur, { ...r.msg, tool_calls: undefined }] });
        break;
      }
      cur = [...cur, r.msg];
      for (const tc of r.toolCalls) {
        cur = [...cur, await executeTool(chatId, tc)];
        onChange(chatId, { messages: cur });
      }
    }
    if (r.err) {
      setError(r.err);
      if (!r.content && !r.thinking) onChange(chatId, { messages: cur });
    }
    onChange(chatId, { calib: calibRef.current });
    abortRef.current = null;
    setBusy(false);
    setPhase(null);
    setToolNote('');
  }

  const stop = () => {
    stoppedRef.current = true;
    answerPending('deny');
    call('toolCancel', { chatId: chat.id }).catch(() => {});
    abortRef.current?.();
  };
  const skipThinking = () => {
    skipRef.current = true;
    abortRef.current?.();
  };

  /* ---------- token meter ---------- */

  const nextRaw = useMemo(
    () => estimateNext(withSummary(fullSystem, chat.summary), chat.messages, upTo),
    [fullSystem, chat.messages, chat.summary, upTo]
  );
  const baseTokens = Math.round((nextRaw + toolTokens) * (chat.calib ?? DEFAULT_CALIB)); // what the next request carries, before your draft
  const budget = ctx - reserveFor(settings.think);
  const canCompact = chat.messages.length - upTo > Math.max(2, +settings.compactKeep || 4);

  return { busy, phase, error, notices, send, stop, skipThinking, compactNow, baseTokens, budget, canCompact, ctx, agentOn, pending, answerPending, toolNote };
}
