import { apiTokens, toApi } from './prompt.js';

export const withSummary = (system, summary) =>
  summary
    ? `${system ? system + '\n\n' : ''}Summary of the earlier conversation (older messages were compacted to save space):\n${summary}`
    : system;

// Messages after the compacted part, converted for the API. Attachments are re-sent only for
// the turn they were added plus one follow-up; older ones become short placeholders.
export function liveApi(messages, upTo) {
  const out = new Array(Math.max(0, messages.length - upTo));
  let usersAfter = 0;
  for (let i = messages.length - 1; i >= upTo; i--) {
    out[i - upTo] = toApi(messages[i], usersAfter <= 1);
    if (messages[i].role === 'user') usersAfter++;
  }
  return out;
}

const sum = (list) => list.reduce((n, a) => n + apiTokens(a), 0);

// Raw (uncalibrated) estimate of what the next request will contain.
export function estimateNext(system, messages, upTo) {
  return (system ? apiTokens({ content: system }) : 0) + sum(liveApi(messages, upTo));
}

// Fit the conversation into the context window: keep the system prompt and the newest
// messages, drop the oldest ones first. Always keeps the latest message.
export function buildHistory({ system, messages, upTo, ctx, reserve, calib }) {
  const live = liveApi(messages, upTo);
  const sys = system ? { role: 'system', content: system } : null;
  const budget = ctx - reserve;
  let total = sys ? apiTokens(sys) * calib : 0;
  // the turn being answered (from your last message on) is always kept whole: when the model is in the
  // middle of using tools, cutting it would leave a tool result without the call that produced it
  let turn = live.length - 1;
  for (let i = live.length - 1; i >= 0; i--) if (live[i].role === 'user') { turn = i; break; }
  let start = live.length;
  for (let i = live.length - 1; i >= 0; i--) {
    const cost = apiTokens(live[i]) * calib;
    if (i < turn && total + cost > budget) break;
    total += cost;
    start = i;
  }
  while (start < turn && live[start].role !== 'user') start++; // begin with a user turn
  const kept = live.slice(start);
  // still too big: shorten the oldest tool outputs of this turn (the newest message stays untouched)
  const used = () => ((sys ? apiTokens(sys) : 0) + sum(kept)) * calib;
  for (let i = 0; i < kept.length - 1 && used() > budget; i++) {
    const m = kept[i];
    if (m.role === 'tool' && m.content.length > 400) {
      kept[i] = { ...m, content: `${m.content.slice(0, 300)}\n…[earlier tool output removed to save space]` };
    }
  }
  return {
    messages: sys ? [sys, ...kept] : kept,
    dropped: start,
    estimate: (sys ? apiTokens(sys) : 0) + sum(kept), // raw, for calibration
  };
}
