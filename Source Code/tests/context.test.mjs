import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistory, liveApi, withSummary } from '../src/context.js';
import { apiTokens, toApi } from '../src/prompt.js';

const turns = () => {
  const msgs = [];
  for (let i = 0; i < 12; i++) {
    msgs.push({ role: 'user', content: 'question ' + i + ' ' + 'x'.repeat(400) });
    msgs.push({ role: 'assistant', content: 'answer ' + i + ' ' + 'y'.repeat(800), thinking: 'never sent' });
  }
  msgs.push({ role: 'user', content: 'final question' });
  return msgs;
};

test('attachments are re-sent for the turn they were added and one follow-up, then become placeholders', () => {
  const msgs = turns();
  msgs[2] = { role: 'user', content: 'look', images: ['AAAA'], files: [{ name: 'a.txt', text: 'z'.repeat(2000) }] };
  msgs[22] = { role: 'user', content: 'recent', images: ['BBBB'] };
  const live = liveApi(msgs, 0);
  assert.ok(!live[2].images);
  assert.match(live[2].content, /a\.txt \(sent earlier/);
  assert.ok(live[22].images, 'the previous turn still carries its image');
});

test('history is trimmed oldest first, keeps the system prompt and the newest message', () => {
  const r = buildHistory({ system: 'sys '.repeat(50), messages: turns(), upTo: 0, ctx: 4096, reserve: 2000, calib: 1.15 });
  const total = r.messages.reduce((n, a) => n + apiTokens(a) * 1.15, 0);
  assert.ok(total <= 4096 - 2000 + 1);
  assert.equal(r.messages[0].role, 'system');
  assert.equal(r.messages[1].role, 'user');
  assert.equal(r.messages.at(-1).content, 'final question');
  assert.ok(r.dropped > 0);
  assert.ok(!r.messages.some((m) => 'thinking' in m));
});

test('the newest message is kept even when nothing else fits', () => {
  const r = buildHistory({ system: '', messages: turns(), upTo: 0, ctx: 300, reserve: 200, calib: 1 });
  assert.equal(r.messages.length, 1);
  assert.equal(r.messages[0].content, 'final question');
});

test('compacted messages are replaced by the summary', () => {
  assert.match(withSummary('SYS', '- goal A'), /^SYS\n\nSummary of the earlier conversation.*\n- goal A$/s);
  assert.equal(buildHistory({ system: '', messages: turns(), upTo: 20, ctx: 99999, reserve: 0, calib: 1 }).messages.length, 5);
});

test('image-only messages get a default prompt', () => {
  assert.equal(toApi({ role: 'user', content: '', images: ['A'] }).content, 'Describe this image.');
});
