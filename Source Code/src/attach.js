import { estTokens } from './prompt.js';

export const ACCEPT =
  'image/*,.pdf,.docx,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.toml,.ini,.log,.html,.css,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.h,.cs,.go,.rs,.rb,.php,.sql,.sh,.ps1,.bat';

// Shrink and re-encode as JPEG so images are small to store and quick for the model to encode.
async function toJpegBase64(file, max = 1024) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.85).split(',')[1];
}

// With tools on, any file can be attached: it is saved into the chat's workspace and the model reads it
// with its tools (so scanned PDFs, spreadsheets, archives and huge files work too).
export async function readAttachment(file, ctxTokens, { agent = false } = {}) {
  const name = file.name || 'pasted-image.png';
  const ext = name.split('.').pop().toLowerCase();
  const id = crypto.randomUUID();

  if (file.type.startsWith('image/')) {
    return { id, kind: 'image', name, data: await toJpegBase64(file), file };
  }
  if (agent) return { id, kind: 'file', name, file, size: file.size, tokens: 30 };

  let text;
  if (ext === 'pdf' || ext === 'docx') {
    const r = await window.shell.extract(name, await file.arrayBuffer());
    if (r.error) throw new Error(r.error);
    text = r.text;
  } else {
    if (file.size > 2_000_000) throw new Error('File is larger than 2 MB.');
    text = await file.text();
    if (text.includes('\u0000')) throw new Error("This looks like a binary file, which isn't supported.");
  }

  text = (text || '').trim();
  if (!text) {
    throw new Error(ext === 'pdf' ? 'No text found. Scanned PDFs need OCR, which is not built in yet.' : 'No readable text found.');
  }

  // keep a single file from swallowing the whole context window
  const maxChars = Math.floor(ctxTokens * 0.6 * 3.6);
  let truncated = false;
  if (text.length > maxChars) {
    text = text.slice(0, maxChars);
    truncated = true;
  }
  return { id, kind: 'text', name, text, truncated, tokens: estTokens(text) };
}
