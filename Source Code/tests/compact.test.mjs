import test from 'node:test';
import assert from 'node:assert/strict';
import { compactRange, chunkTranscript, plainLine, summaryMessages } from '../src/compact.js';

const conv = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i }));

test('which messages get summarised: everything but the newest ones, never splitting a turn', () => {
  const m = conv(10); // user, assistant, user, assistant ...
  assert.equal(compactRange(m, 0, 4), 6);
  assert.equal(m[6].role, 'user');
  assert.equal(compactRange(m, 0, 5), 4, 'moves back to the start of a turn');
  assert.equal(compactRange(m, 6, 4), null, 'nothing new to summarise');
  assert.equal(compactRange(conv(3), 0, 4), null);
});

test('transcript lines: files and images are named, long text is cut', () => {
  assert.equal(plainLine({ role: 'user', content: 'hi', files: [{ name: 'a.txt' }, { name: 'b.md' }], images: ['x'] }), 'User: hi [files: a.txt, b.md; 1 image(s)]');
  assert.equal(plainLine({ role: 'assistant', content: 'y'.repeat(5000) }).length, 'Assistant: '.length + 1500);
});

test('chunks stay under the size limit and keep every line', () => {
  const lines = Array.from({ length: 50 }, (_, i) => 'line ' + i + ' ' + 'x'.repeat(100));
  const chunks = chunkTranscript(lines, 1000);
  assert.ok(chunks.length > 4);
  assert.ok(chunks.every((c) => c.length <= 1000 + 120));
  assert.equal(chunks.join('').split('\n').filter(Boolean).length, 50);
});

test('the summary request carries the old summary, the new text, the length and your own instructions', () => {
  const [sys, user] = summaryMessages('- old', 'User: hi\n', { words: 80, extra: 'Keep code.' });
  assert.equal(sys.role, 'system');
  assert.match(user.content, /- old/);
  assert.match(user.content, /User: hi/);
  assert.match(user.content, /at most 80 words/);
  assert.match(user.content, /Keep code\.$/);
  assert.match(summaryMessages('', 'x', {})[1].content, /\(none yet\)/);
});
