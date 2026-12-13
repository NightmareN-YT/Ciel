import test from 'node:test';
import assert from 'node:assert/strict';
import { createJobs } from '../src/jobs.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fake = (ms, err = null, events = []) => (emit) => {
  let timer;
  const done = new Promise((res) => { timer = setTimeout(() => res(err), ms); });
  events.forEach((e, i) => setTimeout(() => emit(e), 5 * (i + 1)));
  return { done, abort: () => clearTimeout(timer) };
};
const abortable = () => () => { let res; const done = new Promise((r) => (res = r)); return { done, abort: () => res(null) }; };

function setup() {
  const state = { list: [], finished: [] };
  const mgr = createJobs({ onChange: (l) => (state.list = l), onFinished: (j, e) => state.finished.push([j.title, e]) });
  state.st = () => state.list.map((j) => `${j.title}:${j.status}`).join(' | ');
  return { mgr, state };
}

test('jobs run one at a time, in order, with progress and results', async () => {
  const { mgr, state } = setup();
  mgr.enqueue({ key: 'a', title: 'A', run: fake(40, null, [{ status: 'x', completed: 5, total: 10 }]), doneMessage: 'A done' });
  mgr.enqueue({ key: 'b', title: 'B', run: fake(10, 'disk full') });
  mgr.enqueue({ key: 'c', title: 'C', run: abortable() });
  assert.equal(state.st(), 'A:running | B:queued | C:queued');
  await sleep(20);
  assert.equal(state.list[0].progress.completed, 5);
  await sleep(60);
  assert.equal(state.st(), 'A:done | B:error | C:running');
  assert.equal(state.list[0].message, 'A done');
  assert.equal(state.list[1].message, 'disk full');
});

test('the same key cannot be queued twice, but can again once it finished', async () => {
  const { mgr, state } = setup();
  assert.ok(mgr.enqueue({ key: 'a', title: 'A', run: fake(10) }));
  assert.equal(mgr.enqueue({ key: 'a', title: 'A again', run: fake(1) }), null);
  await sleep(30);
  assert.ok(mgr.enqueue({ key: 'a', title: 'A2', run: fake(1) }));
  await sleep(20);
  assert.equal(state.st(), 'A:done | A2:done');
});

test('cancelling a running job ends it as cancelled and the queue moves on', async () => {
  const { mgr, state } = setup();
  mgr.enqueue({ key: 'c', title: 'C', run: abortable() });
  mgr.enqueue({ key: 'd', title: 'D', run: fake(10) });
  mgr.cancel(state.list[0].id);
  await sleep(30);
  assert.equal(state.st(), 'C:cancelled | D:done');
});

test('cancelling a waiting job means it never starts', async () => {
  const { mgr, state } = setup();
  mgr.enqueue({ key: 'e', title: 'E', run: abortable() });
  mgr.enqueue({ key: 'f', title: 'F', run: fake(1) });
  mgr.cancel(state.list[1].id);
  mgr.cancel(state.list[0].id);
  await sleep(20);
  assert.equal(state.st(), 'E:cancelled | F:cancelled');
});

test('a job that throws becomes an error and does not block the queue; finished jobs can be cleared', async () => {
  const { mgr, state } = setup();
  mgr.enqueue({ title: 'G', run: () => { throw new Error('boom'); } });
  mgr.enqueue({ title: 'H', run: fake(1) });
  await sleep(20);
  assert.equal(state.st(), 'G:error | H:done');
  assert.equal(state.list[0].message, 'boom');
  mgr.clearFinished();
  assert.equal(state.list.length, 0);
});
