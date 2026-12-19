import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const c = require('../electron/rag-core.js');

test('short text stays one chunk, long text is cut near the size limit with overlap', () => {
  assert.deepEqual(c.chunkText('Hello there, this is short.'), [{ text: 'Hello there, this is short.', page: null }]);
  const para = (n) => `Sentence number ${n} says something fairly ordinary about topic ${n}.`;
  const text = Array.from({ length: 60 }, (_, i) => para(i)).join(' ');
  const chunks = c.chunkText(text, { size: 400, overlap: 80 });
  assert.ok(chunks.length > 5);
  for (const ch of chunks) assert.ok(ch.text.length <= 400 + 80 + 2, `chunk too long: ${ch.text.length}`);
  // consecutive chunks share some words (the overlap)
  const a = chunks[0].text.split(/\s+/).slice(-4).join(' ');
  assert.ok(chunks[1].text.includes(a.split(' ').slice(-2).join(' ')));
  // nothing is lost: every sentence appears somewhere
  for (let i = 0; i < 60; i++) assert.ok(chunks.some((ch) => ch.text.includes(`number ${i} `)), `sentence ${i} missing`);
});

test('a single huge unbroken run is hard-cut, and paragraphs are kept apart', () => {
  const run = 'word '.repeat(600);
  const chunks = c.chunkText(run, { size: 500, overlap: 0 });
  assert.ok(chunks.length >= 6);
  assert.ok(chunks.every((x) => x.text.length <= 500));
  const two = c.chunkText('First paragraph here.\n\nSecond paragraph there.', { size: 1000 });
  assert.equal(two.length, 1);
  assert.match(two[0].text, /First paragraph here\.\nSecond paragraph there\./);
});

test('form feeds are page breaks: chunks carry their page and never cross one', () => {
  const chunks = c.chunkText('Page one text about apples.\f\n\nPage two text about pears.\fPage three about plums.');
  assert.deepEqual(chunks.map((x) => x.page), [1, 2, 3]);
  assert.ok(chunks[1].text.includes('pears') && !chunks[1].text.includes('apples'));
  assert.deepEqual(c.chunkText('   \n\n  \f '), []);
});

test('keyword search ranks the passage with the rare matching words first', () => {
  const texts = [
    'The cat sat on the mat and looked at the window.',
    'Rocket engines burn liquid fuel and oxidizer to produce thrust.',
    'Pasta is cooked in salted boiling water until al dente.',
  ];
  const idx = c.buildBm25(texts);
  const s = c.bm25Scores(idx, 'how does a rocket engine use fuel?');
  assert.equal(c.topIndices(s, 3, 0)[0], 1);
  assert.equal(c.topIndices(c.bm25Scores(idx, 'zzzz unknown'), 3, 0).length, 0);
  assert.deepEqual(c.tokenize('The Cat, and a DOG: 42!'), ['cat', 'dog', '42']);
});

test('vector scores, normalising and rank fusion', () => {
  const a = c.normalize([3, 4]);
  assert.ok(Math.abs(a[0] - 0.6) < 1e-6 && Math.abs(a[1] - 0.8) < 1e-6);
  const vecs = new Float32Array([1, 0, 0, 1, 0.6, 0.8]);
  const sc = c.dotScores(vecs, 2, c.normalize([1, 0]));
  assert.deepEqual([...sc].map((x) => Math.round(x * 100) / 100), [1, 0, 0.6]);
  assert.deepEqual(c.topIndices(sc, 2, -1), [0, 2]);
  // item 5 is 2nd in both lists, item 1 is 1st in one only: agreement wins
  assert.deepEqual(c.rrf([[1, 5, 2], [3, 5, 4]]).slice(0, 2), [5, 1]);
});

test('passages are trimmed to the space available, always keeping at least one', () => {
  const ps = [{ text: 'a'.repeat(300) }, { text: 'b'.repeat(300) }, { text: 'c'.repeat(100) }];
  assert.equal(c.fitPassages(ps, 500).length, 2); // 300 + 100 (the second is skipped)
  assert.equal(c.fitPassages(ps, 500)[1].text[0], 'c');
  assert.equal(c.fitPassages(ps, 100)[0].text.length, 100);
  assert.equal(c.fitPassages(ps, 0).length, 3);
});

test('prompt block numbers the passages and names the library', () => {
  const b = c.contextBlock('Notes', [{ file: 'a.pdf', page: 3, text: 'alpha' }, { file: 'b.md', page: null, text: 'beta' }]);
  assert.match(b, /library "Notes"/);
  assert.match(b, /\[1\] a\.pdf \(page 3\)\nalpha\n\n\[2\] b\.md\nbeta$/);
});

test('embedding models: file choice, prefixes and recognising them by name or architecture', () => {
  const f = (file, quant, size) => ({ file, quant, size });
  assert.equal(c.pickEmbedFile([f('m.f16.gguf', 'F16', 270), f('m.Q8_0.gguf', 'Q8_0', 146), f('m.Q4_K_M.gguf', 'Q4_K_M', 84)]), 'm.Q8_0.gguf');
  assert.equal(c.pickEmbedFile([{ ...f('x-mmproj.gguf', 'F16', 5), mmproj: true }, { ...f('a.gguf', 'Q2_K', 9), split: true }]), null);
  assert.equal(c.pickEmbedFile([f('only.gguf', '', 50), f('big.gguf', '', 90)]), 'only.gguf');
  assert.equal(c.prefixesFor('nomic-embed-text-v1.5.Q8_0').doc, 'search_document: ');
  assert.equal(c.prefixesFor('multilingual-e5-small').query, 'query: ');
  assert.deepEqual(c.prefixesFor('bge-small-en'), { doc: '', query: '' });
  for (const n of ['nomic-embed-text-v1.5.Q8_0', 'bge-small-en-v1.5', 'Qwen3-Embedding-0.6B-Q8_0', 'all-MiniLM-L6-v2']) assert.ok(c.looksEmbedding(n), n);
  for (const n of ['Qwen3.5-4B-Q4_K_M', 'gemma-3-4b-it', 'Llama-3.2-3B-Instruct']) assert.ok(!c.looksEmbedding(n), n);
  assert.ok(c.looksEmbedding('anything', 'nomic-bert'));
});
