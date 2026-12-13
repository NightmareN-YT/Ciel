import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const createEngine = require('../../electron/engine.js');

// An engine wired to a temporary app-data folder, with stand-ins for Electron's app/dialog/shell.
export function makeEngine(settings = {}, { engineModels = [], appDir } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ciel-test-'));
  const userData = path.join(root, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  const app = { getPath: () => userData, isPackaged: false, getAppPath: () => appDir || path.join(root, 'app') };
  const store = { settings: { keepAlive: '1h', options: { num_ctx: 4096 }, modelsDir: path.join(root, 'models'), ...settings }, engineModels };
  const eng = createEngine({ app, dialog: {}, shell: {}, data: () => store, persist() {}, getWin: () => null });
  return { eng, store, root, userData };
}

export async function collect(eng, body) {
  const chunks = [];
  await eng.chat(body, (c) => chunks.push(c), new AbortController().signal);
  return {
    chunks,
    thinking: chunks.map((c) => c.message?.thinking || '').join(''),
    content: chunks.map((c) => c.message?.content || '').join(''),
    last: chunks.at(-1),
  };
}

export const launches = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
