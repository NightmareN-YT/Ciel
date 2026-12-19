// Pure helpers for "compact chat": which messages to summarise and what to ask the model.

// One line of transcript for the summariser (no thinking, no file bodies).
export function plainLine(m) {
  // tool traffic is summarised briefly: the summary should keep what was done, not the raw output
  if (m.role === 'tool') return `Tool ${m.name || ''} result: ${(m.content || '').slice(0, 300)}`;
  if (m.tool_calls?.length) {
    const calls = m.tool_calls.map((c) => `${c.function?.name}(${(c.function?.arguments || '').slice(0, 120)})`).join(', ');
    return `Assistant used tools: ${calls}${m.content ? ` and said: ${m.content.slice(0, 1500)}` : ''}`;
  }
  const extra = [
    m.files?.length ? `files: ${m.files.map((f) => f.name).join(', ')}` : '',
    m.images?.length ? `${m.images.length} image(s)` : '',
  ].filter(Boolean).join('; ');
  return `${m.role === 'user' ? 'User' : 'Assistant'}: ${(m.content || '').slice(0, 1500)}${extra ? ` [${extra}]` : ''}`;
}

// Index up to which messages get summarised (exclusive), keeping the newest `keep` messages
// word for word and never splitting a turn. null when there is nothing to summarise.
export function compactRange(messages, start, keep) {
  let end = messages.length - keep;
  while (end > start && messages[end].role !== 'user') end--;
  return end > start ? end : null;
}

// Group transcript lines into chunks that fit the model's window.
export function chunkTranscript(lines, maxChars) {
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    if (cur && cur.length + line.length > maxChars) { chunks.push(cur); cur = ''; }
    cur += line + '\n';
  }
  if (cur) chunks.push(cur);
  return chunks;
}

// The request that rolls a new piece of conversation into the running summary.
export function summaryMessages(prev, chunk, { words = 150, extra = '' } = {}) {
  const more = String(extra || '').trim();
  return [
    { role: 'system', content: 'You write compact, factual summaries of conversations. Output only the summary.' },
    {
      role: 'user',
      content:
        `Existing summary:\n${prev || '(none yet)'}\n\nNew part of the conversation:\n${chunk}\n\n` +
        `Rewrite the summary so it covers both, in at most ${words} words, as short bullet points. ` +
        `Keep goals, decisions, names, facts, numbers, preferences, code and file names, and unfinished tasks. ` +
        `Drop greetings and filler.${more ? '\n' + more : ''}`,
    },
  ];
}
