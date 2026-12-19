export const IMAGE_TOKENS = 600; // rough cost of one image in context (calibrated at runtime)
export const estTokens = (s = '') => Math.ceil(s.length / 3.4);

// Layers: persona prompt -> identity profile -> per-chat note. Returns '' when all are empty.
export function composeSystem({ persona, identity, note }) {
  const parts = [];
  if (persona?.prompt?.trim()) parts.push(persona.prompt.trim());

  const who = [];
  if (identity.name?.trim()) who.push(`The user's name is ${identity.name.trim()}.`);
  if (identity.about?.trim()) who.push(identity.about.trim());
  if (identity.tone?.trim()) who.push(`Preferred reply style: ${identity.tone.trim()}`);
  if (identity.rules?.trim()) who.push(`Always follow these rules:\n${identity.rules.trim()}`);
  if (who.length) parts.push('About the user:\n' + who.join('\n'));

  if (note?.trim()) parts.push(note.trim());

  const now = new Date();
  return parts
    .join('\n\n')
    .replaceAll('{{date}}', now.toLocaleDateString(undefined, { dateStyle: 'full' }))
    .replaceAll('{{time}}', now.toLocaleTimeString())
    .replaceAll('{{user_name}}', identity.name?.trim() || 'the user');
}

// The passages a library search found, as the model should see them. Mirrors contextBlock() in
// electron/rag-core.js (used by the API); a test keeps the two identical.
export function contextBlock(library, passages) {
  const body = passages
    .map((p, i) => `[${i + 1}] ${p.file}${p.page ? ` (page ${p.page})` : ''}\n${p.text}`)
    .join('\n\n');
  return (
    `Use these numbered passages from the user's library "${library}" to answer. ` +
    `Cite the ones you use like [1]. If they don't contain the answer, say so instead of guessing.\n\n${body}`
  );
}

// Convert a stored chat message into what the engine's chat request expects.
// full=false swaps attachments for short placeholders so old files/images stop costing tokens.
export function toApi(m, full = true) {
  // a tool's result: kept in full for the recent turns, then shortened so old output stops costing tokens
  if (m.role === 'tool') {
    const c = m.content || '';
    return { role: 'tool', tool_call_id: m.tool_call_id, content: full || c.length <= 240 ? c : `${c.slice(0, 200)}\n…[earlier tool output removed to save space]` };
  }
  let content = m.content || '';
  if (m.skill && full) content = `${content}\n\n(The user asked you to use the "${m.skill}" skill: call load_skill for it first.)`.trim();
  if (m.wsFiles?.length) {
    const lines = m.wsFiles.map((f) => `- ${f.name} (saved in the workspace as ${f.path})`);
    content = [content, `[Attached files:\n${lines.join('\n')}\nRead them with read_file or process them with a skill.]`].filter(Boolean).join('\n\n');
  }
  // library passages go first, then the question; older turns drop them like old attachments
  if (m.rag?.sources?.length && full) {
    content = `${contextBlock(m.rag.library, m.rag.sources)}\n\n---\nQuestion: ${content}`;
  }
  if (m.files?.length) {
    const blocks = m.files.map((f) =>
      full
        ? `[Attached file: ${f.name}${f.truncated ? ' (truncated)' : ''}]\n\`\`\`\n${f.text}\n\`\`\``
        : `[Attached file: ${f.name} (sent earlier, not included again)]`
    );
    content = [content, ...blocks].filter(Boolean).join('\n\n');
  }
  const imgs = m.images?.length || 0;
  if (imgs && !full) {
    content = [content, `[${imgs} image${imgs > 1 ? 's' : ''} attached earlier, not included again]`]
      .filter(Boolean)
      .join('\n\n');
  }
  if (!content && imgs && full) content = 'Describe this image.';
  const out = { role: m.role, content };
  if (imgs && full) out.images = m.images;
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
  return out;
}

// Estimated tokens of one API message (content + chat-template overhead + images).
export const apiTokens = (a) =>
  estTokens(a.content) + 4 + (a.images?.length || 0) * IMAGE_TOKENS + (a.tool_calls ? estTokens(JSON.stringify(a.tool_calls)) : 0);
