// The chat screen (src/prompt.js) and the API (electron/rag-core.js) both put library passages into
// the prompt. This keeps them identical, and checks how a message with passages is sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { contextBlock, toApi } from '../src/prompt.js';

const require = createRequire(import.meta.url);
const core = require('../electron/rag-core.js');

const passages = [
  { file: 'notes.pdf', page: 4, text: 'Alpha line one.\nAlpha line two.' },
  { file: 'todo.md', page: null, text: 'Beta' },
];

test('the chat screen and the API write the passages the same way', () => {
  assert.equal(contextBlock('Course notes', passages), core.contextBlock('Course notes', passages));
});

test('a message with passages sends them before the question, and older turns drop them', () => {
  const m = { role: 'user', content: 'What is alpha?', rag: { library: 'Course notes', sources: passages } };
  const full = toApi(m, true).content;
  assert.ok(full.startsWith(contextBlock('Course notes', passages)));
  assert.ok(full.endsWith('\n\n---\nQuestion: What is alpha?'));
  assert.equal(toApi(m, false).content, 'What is alpha?');
  assert.equal(toApi({ role: 'user', content: 'plain' }, true).content, 'plain');
});
