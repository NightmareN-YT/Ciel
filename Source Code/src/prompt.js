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

// Convert a stored chat message into what the engine's chat request expects.
// full=false swaps attachments for short placeholders so old files/images stop costing tokens.
export function toApi(m, full = true) {
  let content = m.content || '';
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
  return out;
}

// Estimated tokens of one API message (content + chat-template overhead + images).
export const apiTokens = (a) => estTokens(a.content) + 4 + (a.images?.length || 0) * IMAGE_TOKENS;
