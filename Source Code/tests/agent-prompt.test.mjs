// How tool traffic, workspace files and skills appear in the conversation sent to the model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { apiTokens, toApi } from '../src/prompt.js';
import { buildHistory, liveApi } from '../src/context.js';
import { compactRange, plainLine } from '../src/compact.js';

const call = { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"uploads/a.pdf"}' } };
const turn = (n) => [
  { role: 'user', content: `question ${n}` },
  { role: 'assistant', content: '', tool_calls: [{ ...call, id: `c${n}` }] },
  { role: 'tool', tool_call_id: `c${n}`, name: 'read_file', content: `output ${n} ` + 'x'.repeat(3000), ok: true },
  { role: 'assistant', content: `answer ${n}` },
];

test('tool calls and results keep their shape; old results shrink to a note', () => {
  assert.deepEqual(toApi({ role: 'assistant', content: '', tool_calls: [call] }).tool_calls, [call]);
  const m = { role: 'tool', tool_call_id: 'c1', name: 'read_file', content: 'y'.repeat(3000), ok: true, args: { path: 'a' }, files: [] };
  assert.deepEqual(Object.keys(toApi(m, true)).sort(), ['content', 'role', 'tool_call_id']);
  assert.equal(toApi(m, true).content.length, 3000);
  const old = toApi(m, false).content;
  assert.ok(old.length < 300 && /removed to save space/.test(old));
  assert.equal(toApi({ ...m, content: 'short' }, false).content, 'short');
});

test('only the newest turns carry full tool output', () => {
  const msgs = [...turn(1), ...turn(2), ...turn(3), ...turn(4)];
  const live = liveApi(msgs, 0);
  const tools = live.filter((m) => m.role === 'tool');
  assert.equal(tools.length, 4);
  assert.match(tools[0].content, /removed to save space/);
  assert.match(tools[1].content, /removed to save space/);
  assert.equal(tools[2].content.length > 3000, true);
  assert.equal(tools[3].content.length > 3000, true);
});

test('attached workspace files and the /skill command are described to the model', () => {
  const m = { role: 'user', content: 'make it smaller', wsFiles: [{ name: 'photo.png', path: 'uploads/photo.png' }], skill: 'images' };
  const c = toApi(m, true).content;
  assert.match(c, /make it smaller/);
  assert.match(c, /use the "images" skill: call load_skill/);
  assert.match(c, /- photo\.png \(saved in the workspace as uploads\/photo\.png\)/);
  assert.match(toApi(m, false).content, /uploads\/photo\.png/); // the path stays known on later turns
  assert.doesNotMatch(toApi(m, false).content, /load_skill/);
});

test('tool calls count towards the token estimate', () => {
  const plain = apiTokens({ role: 'assistant', content: '' });
  assert.ok(apiTokens({ role: 'assistant', content: '', tool_calls: [call] }) > plain + 10);
});

test('trimming and compacting never cut inside a tool exchange', () => {
  const msgs = [...turn(1), ...turn(2), ...turn(3)];
  for (let ctx = 300; ctx <= 4000; ctx += 100) {
    const h = buildHistory({ system: 'sys', messages: msgs, upTo: 0, ctx, reserve: 100, calib: 1 });
    const roles = h.messages.filter((m) => m.role !== 'system').map((m) => m.role);
    assert.equal(roles[0], 'user', `ctx ${ctx}: starts with ${roles[0]}`);
    // every tool result still has the assistant message that asked for it right before it
    h.messages.forEach((m, i) => { if (m.role === 'tool') assert.ok(h.messages[i - 1].tool_calls || h.messages[i - 1].role === 'tool', `ctx ${ctx}`); });
  }
  for (let keep = 1; keep <= 10; keep++) {
    const end = compactRange(msgs, 0, keep);
    if (end != null) assert.equal(msgs[end].role, 'user', `keep ${keep}`);
  }
});

test('the summary transcript describes tool use briefly', () => {
  assert.match(plainLine({ role: 'assistant', content: '', tool_calls: [call] }), /^Assistant used tools: read_file\(\{"path":"uploads\/a\.pdf"\}\)$/);
  const t = plainLine({ role: 'tool', name: 'read_file', content: 'z'.repeat(5000) });
  assert.ok(t.startsWith('Tool read_file result: ') && t.length < 400);
});
