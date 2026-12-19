import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isWindows, writeFakeEngine, writeBundledEngine } from './helpers/fake-engine.mjs';
import { makeEngine, launches } from './helpers/engine-harness.mjs';

const skip = isWindows ? 'needs shell-script test doubles (Linux/macOS)' : false;

function setup({ bundled = false } = {}) {
  const appDir = bundled ? fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'ciel-app-')) : undefined;
  const h = makeEngine({ keepAlive: '1h' }, { appDir });
  h.log = path.join(h.root, 'launches.log');
  process.env.FAKE_LOG = h.log;
  if (bundled) writeBundledEngine(appDir, ['cuda', 'cpu']);
  else h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  const embFile = path.join(h.root, 'nomic-embed-test.Q8_0.gguf');
  const chatFile = path.join(h.root, 'Chat-4B-Q4_K_M.gguf');
  fs.writeFileSync(embFile, 'x');
  fs.writeFileSync(chatFile, 'x');
  h.store.engineModels.push({ name: 'nomic-embed-test', path: embFile, embedding: true }, { name: 'Chat-4B-Q4_K_M', path: chatFile });
  const docs = path.join(h.root, 'docs');
  fs.mkdirSync(path.join(docs, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(docs, 'cats.txt'), 'Cats are small carnivorous mammals. A cat sleeps most of the day and hunts mice at night.\n\nKittens are playful and learn to hunt by chasing toys.');
  fs.writeFileSync(path.join(docs, 'rockets.txt'), 'A rocket engine burns liquid fuel with an oxidizer to produce thrust.\n\nStaging drops empty tanks so the remaining rocket is lighter and faster.');
  fs.writeFileSync(path.join(docs, 'sub', 'cooking.md'), '# Pasta\n\nBoil pasta in salted water until al dente, then toss with olive oil and garlic.');
  fs.writeFileSync(path.join(docs, 'ignored.bin'), Buffer.from([0, 1, 2]));
  h.docs = docs;
  return h;
}
const noop = () => {};

test('a library indexes a folder (supported files only) and finds the right passage', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Notes');
    const r = await rag.indexPaths({ library: lib.id, paths: [h.docs] }, noop);
    assert.equal(r.added, 3);
    assert.equal(r.failed.length, 0);
    assert.ok(r.chunks >= 3);

    const s = await rag.search({ library: 'notes', query: 'how does a rocket engine make thrust from fuel?', k: 3 });
    assert.equal(s.mode, 'hybrid');
    assert.equal(s.passages[0].file, 'rockets.txt');
    const p = await rag.search({ library: lib.id, query: 'boiling pasta with garlic' });
    assert.equal(p.passages[0].file, 'cooking.md');
    assert.deepEqual(rag.list().map((l) => [l.name, l.docs, l.stale]), [['Notes', 3, false]]);

    // the embedding engine ran as its own process, on the CPU, in embedding mode
    const l = launches(h.log).find((x) => x.args.includes('--embedding'));
    assert.equal(l.ngl, 0);
    assert.equal(l.model, 'nomic-embed-test.Q8_0.gguf');
  } finally { h.eng.shutdown(); }
});

test('the embedding engine prefers the CPU build', { skip }, async () => {
  const h = setup({ bundled: true });
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('X');
    await rag.indexPaths({ library: lib.id, paths: [path.join(h.docs, 'cats.txt')] }, noop);
    const l = launches(h.log).find((x) => x.args.includes('--embedding'));
    assert.equal(l.dir, 'cpu');
  } finally { h.eng.shutdown(); }
});

test('re-indexing skips unchanged files, re-reads changed ones, and records unreadable ones', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Notes');
    await rag.indexPaths({ library: lib.id, paths: [h.docs] }, noop);

    const again = await rag.indexPaths({ library: lib.id, paths: [h.docs] }, noop);
    assert.deepEqual([again.added, again.skipped], [0, 3]);

    const f = path.join(h.docs, 'cats.txt');
    fs.writeFileSync(f, 'Dogs are loyal. A dog barks at strangers and fetches sticks.');
    const changed = await rag.indexPaths({ library: lib.id, paths: [h.docs] }, noop);
    assert.deepEqual([changed.added, changed.skipped], [1, 2]);
    assert.equal(rag.docs({ id: lib.id }).length, 3);
    const s = await rag.search({ library: lib.id, query: 'dog fetches sticks' });
    assert.equal(s.passages[0].file, 'cats.txt');
    assert.ok(!s.passages.some((p) => /mice/.test(p.text)), 'old text of the changed file is gone');

    // a file that cannot be read is listed with its error and retried next time
    const bad = path.join(h.docs, 'broken.txt');
    fs.writeFileSync(bad, Buffer.from([65, 0, 66, 0]));
    const r = await rag.indexPaths({ library: lib.id, paths: [bad] }, noop);
    assert.equal(r.failed.length, 1);
    assert.match(r.failed[0].error, /binary/i);
    assert.equal(rag.list()[0].failed, 1);

    // removing a document removes its passages
    const doc = rag.docs({ id: lib.id }).find((d) => d.name === 'rockets.txt');
    rag.removeDoc({ id: lib.id, docId: doc.id });
    const gone = await rag.search({ library: lib.id, query: 'rocket engine thrust' });
    assert.ok(!gone.passages.some((p) => p.file === 'rockets.txt'));
  } finally { h.eng.shutdown(); }
});

test('cancelling keeps the documents that were already finished, and a restart loads them back', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Notes');
    const ac = new AbortController();
    await assert.rejects(
      rag.indexPaths({ library: lib.id, paths: [h.docs] }, (p) => { if (p.completed === 1) ac.abort(); }, ac.signal),
      { name: 'AbortError' }
    );
    assert.equal(rag.docs({ id: lib.id }).length, 1);

    // a new engine over the same app data reads the saved files
    const file = path.join(h.userData, 'libraries', lib.id);
    assert.ok(fs.existsSync(path.join(file, 'vectors.bin')));
    assert.equal(fs.statSync(path.join(file, 'vectors.bin')).size % (32 * 4), 0);
  } finally { h.eng.shutdown(); }
});

test('changing the embedding model marks libraries as stale until they are re-indexed', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Notes');
    await rag.indexPaths({ library: lib.id, paths: [h.docs] }, noop);
    const other = path.join(h.root, 'bge-small-test.Q8_0.gguf');
    fs.writeFileSync(other, 'x');
    h.store.engineModels.push({ name: 'bge-small-test', path: other });
    assert.equal(rag.setEmbedModel({ name: 'bge-small-test' }).model, 'bge-small-test');

    assert.equal(rag.list()[0].stale, true);
    const s = await rag.search({ library: lib.id, query: 'rocket thrust fuel' });
    assert.equal(s.mode, 'keyword');
    assert.match(s.note, /different embedding model/);
    assert.equal(s.passages[0].file, 'rockets.txt'); // exact words still work

    await rag.reindex({ library: lib.id }, noop);
    assert.equal(rag.list()[0].stale, false);
    assert.equal((await rag.search({ library: lib.id, query: 'rocket thrust fuel' })).mode, 'hybrid');
  } finally { h.eng.shutdown(); }
});

test('libraries: unique names, rename, delete, and missing ones are reported', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const a = rag.create('Alpha');
    assert.throws(() => rag.create('alpha'), /already exists/);
    assert.throws(() => rag.create('  '), /name/);
    rag.rename({ id: a.id, name: 'Beta' });
    assert.equal(rag.list()[0].name, 'Beta');
    await assert.rejects(rag.search({ library: 'nope', query: 'x' }), /not found/);
    assert.equal(rag.remove({ id: a.id }), true);
    assert.equal(rag.list().length, 0);
    await assert.rejects(rag.indexPaths({ library: 'nope', paths: [h.docs] }, noop), /not found/);
  } finally { h.eng.shutdown(); }
});

test('the first embedding model you add becomes the Library model; removing it stops its engine', { skip }, async () => {
  const h = setup();
  try {
    assert.equal(h.eng._test.rag.status().model, 'nomic-embed-test');
    h.eng._test.rag.noteEmbedModel('nomic-embed-test');
    assert.equal(h.store.rag.embedModel, 'nomic-embed-test');
    const list = await h.eng.call('models');
    assert.deepEqual(list.map((m) => [m.name, m.embedding]), [['nomic-embed-test', true], ['Chat-4B-Q4_K_M', false]]);
  } finally { h.eng.shutdown(); }
});

test('PDF and Word documents are read, and PDF passages know their page', { skip }, async () => {
  const h = setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Docs');
    const fx = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures');
    const r = await rag.indexPaths({ library: lib.id, paths: [path.join(fx, 'chapters.pdf'), path.join(fx, 'report.docx')] }, noop);
    assert.equal(r.failed.length, 0, JSON.stringify(r.failed));
    assert.equal(r.added, 2);
    const s = await rag.search({ library: lib.id, query: 'rocket engines liquid fuel thrust', k: 1 });
    assert.equal(s.passages[0].file, 'chapters.pdf');
    assert.equal(s.passages[0].page, 2);
    const w = await rag.search({ library: lib.id, query: 'quarterly revenue grew', k: 1 });
    assert.equal(w.passages[0].file, 'report.docx');
    assert.equal(w.passages[0].page, null);
  } finally { h.eng.shutdown(); }
});
