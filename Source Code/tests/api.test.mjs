import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { isWindows, writeFakeEngine } from './helpers/fake-engine.mjs';
import { makeEngine } from './helpers/engine-harness.mjs';

const skip = isWindows ? 'needs shell-script test doubles (Linux/macOS)' : false;
const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); });

async function setup(patch = {}) {
  const h = makeEngine({ keepAlive: '1h' });
  h.last = path.join(h.root, 'last-request.json');
  process.env.FAKE_LAST_REQUEST = h.last;
  h.store.settings.enginePath = writeFakeEngine(path.join(h.root, 'eng'));
  const emb = path.join(h.root, 'nomic-embed-test.Q8_0.gguf');
  const chat = path.join(h.root, 'Chat-4B-Q4_K_M.gguf');
  fs.writeFileSync(emb, 'x');
  fs.writeFileSync(chat, 'x');
  h.store.engineModels.push({ name: 'nomic-embed-test', path: emb, embedding: true }, { name: 'Chat-4B-Q4_K_M', path: chat });
  const port = await freePort();
  await h.eng._test.api.apply({ enabled: true, port, ...patch });
  h.base = `http://127.0.0.1:${port}`;
  h.get = (p, headers) => fetch(h.base + p, { headers });
  h.post = (p, body, headers) => fetch(h.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  h.close = () => { h.eng.shutdown(); };
  return h;
}

test('lists models with their type, and answers a health check', { skip }, async () => {
  const h = await setup();
  try {
    assert.equal((await (await h.get('/')).json()).ok, true);
    const j = await (await h.get('/v1/models')).json();
    assert.deepEqual(j.data.map((m) => [m.id, m.ciel.type]), [['nomic-embed-test', 'embedding'], ['Chat-4B-Q4_K_M', 'chat']]);
    assert.equal((await h.get('/v1/models/Chat-4B-Q4_K_M')).status, 200);
    assert.equal((await h.get('/v1/models/nope')).status, 404);
    assert.equal((await h.get('/v1/whatever')).status, 404);
  } finally { h.close(); }
});

test('chat completions: plain, streamed, thinking off by default, unknown model', { skip }, async () => {
  const h = await setup();
  try {
    const r = await h.post('/v1/chat/completions', { model: 'Chat-4B-Q4_K_M', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.choices[0].message.content, 'Hello world');
    const sent = JSON.parse(fs.readFileSync(h.last, 'utf8'));
    assert.equal(sent.chat_template_kwargs.enable_thinking, false);
    assert.equal(sent.model, 'Chat-4B-Q4_K_M');

    // no model name = the first chat model; "think" turns thinking on
    await h.post('/v1/chat/completions', { messages: [{ role: 'user', content: 'hi' }], think: true });
    assert.equal(JSON.parse(fs.readFileSync(h.last, 'utf8')).chat_template_kwargs.enable_thinking, true);

    const s = await h.post('/v1/chat/completions', { model: 'default', stream: true, messages: [{ role: 'user', content: 'hi' }] });
    assert.match(s.headers.get('content-type'), /event-stream/);
    const text = await s.text();
    assert.match(text, /data: \{/);
    assert.match(text, /\[DONE\]/);

    const bad = await h.post('/v1/chat/completions', { model: 'nomic-embed-test', messages: [{ role: 'user', content: 'x' }] });
    assert.equal(bad.status, 404);
    assert.equal((await bad.json()).error.code, 'model_not_found');
    assert.equal((await h.post('/v1/chat/completions', { model: 'Chat-4B-Q4_K_M' })).status, 400);
  } finally { h.close(); }
});

test('answering from a library: passages go into the system message and come back as sources', { skip }, async () => {
  const h = await setup();
  try {
    const rag = h.eng._test.rag;
    const lib = rag.create('Notes');
    const f = path.join(h.root, 'rockets.txt');
    fs.writeFileSync(f, 'A rocket engine burns liquid fuel with an oxidizer to produce thrust.');
    await rag.indexPaths({ library: lib.id, paths: [f] }, () => {});

    const body = { model: 'Chat-4B-Q4_K_M', library: 'Notes', messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'what makes thrust in a rocket engine?' }] };
    const j = await (await h.post('/v1/chat/completions', body)).json();
    assert.equal(j.ciel_sources[0].file, 'rockets.txt');
    const sent = JSON.parse(fs.readFileSync(h.last, 'utf8'));
    assert.equal(sent.library, undefined);
    assert.equal(sent.messages[0].role, 'system');
    assert.match(sent.messages[0].content, /^Be brief\.\n\nUse these numbered passages from the user's library "Notes"/);
    assert.match(sent.messages[0].content, /\[1\] rockets\.txt\nA rocket engine/);

    const s = await (await h.post('/v1/chat/completions', { ...body, stream: true })).text();
    assert.match(s.split('\n')[0], /"ciel_sources":\[\{"file":"rockets.txt"/);

    const missing = await h.post('/v1/chat/completions', { ...body, library: 'Nope' });
    assert.equal(missing.status, 404);

    const found = await (await h.post('/v1/libraries/search', { library: 'Notes', query: 'liquid fuel oxidizer', top_k: 2 })).json();
    assert.equal(found.passages[0].file, 'rockets.txt');
    const libs = await (await h.get('/v1/libraries')).json();
    assert.deepEqual(libs.data.map((l) => [l.name, l.documents]), [['Notes', 1]]);
  } finally { h.close(); }
});

test('embeddings: arrays, base64, and any model name falls back to the embedding model', { skip }, async () => {
  const h = await setup();
  try {
    const j = await (await h.post('/v1/embeddings', { model: 'text-embedding-3-small', input: ['rocket fuel', 'pasta water'] })).json();
    assert.equal(j.object, 'list');
    assert.equal(j.data.length, 2);
    assert.equal(j.data[1].index, 1);
    assert.equal(j.data[0].embedding.length, 32);
    const norm = Math.hypot(...j.data[0].embedding);
    assert.ok(Math.abs(norm - 1) < 1e-4, 'vectors are normalised');
    assert.equal(j.model, 'nomic-embed-test');

    const b = await (await h.post('/v1/embeddings', { input: 'rocket fuel', encoding_format: 'base64' })).json();
    const buf = Buffer.from(b.data[0].embedding, 'base64');
    assert.equal(buf.length, 32 * 4);
    assert.ok(Math.abs(new Float32Array(buf.buffer, buf.byteOffset, 32)[0] - j.data[0].embedding[0]) < 1e-6);

    assert.equal((await h.post('/v1/embeddings', { input: 5 })).status, 400);
    assert.equal((await h.post('/v1/embeddings', { input: [] })).status, 400);
  } finally { h.close(); }
});

test('without a key, web pages and foreign hosts are blocked; programs on this computer work', { skip }, async () => {
  const h = await setup();
  try {
    const raw = (headers, method = 'GET') => new Promise((resolve, reject) => {
      const u = new URL(h.base + '/v1/models');
      const req = http.request({ host: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => { res.resume(); res.on('end', () => resolve({ status: res.statusCode, cors: res.headers['access-control-allow-origin'] })); });
      req.on('error', reject);
      req.end();
    });
    assert.equal((await raw({})).status, 200);
    assert.deepEqual(await raw({ Origin: 'https://evil.example' }), { status: 403, cors: undefined });
    assert.equal((await raw({ Host: 'evil.example' })).status, 403);
    assert.equal((await raw({ Origin: 'https://evil.example' }, 'OPTIONS')).status, 403);
  } finally { h.close(); }
});

test('with a key: it is required, and browsers are then allowed', { skip }, async () => {
  const h = await setup({ key: 'ciel-secret' });
  try {
    assert.equal((await h.get('/v1/models')).status, 401);
    assert.equal((await h.get('/v1/models', { Authorization: 'Bearer wrong' })).status, 401);
    const ok = await h.get('/v1/models', { Authorization: 'Bearer ciel-secret' });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), '*');
    assert.equal((await h.get('/v1/models', { 'x-api-key': 'ciel-secret' })).status, 200);
    assert.equal((await fetch(h.base + '/v1/models', { method: 'OPTIONS' })).status, 204);
  } finally { h.close(); }
});

test('settings: network access needs a key, bad ports and busy ports are explained, off stops the server', { skip }, async () => {
  const h = await setup();
  try {
    const api = h.eng._test.api;
    let s = await api.apply({ lan: true });
    assert.equal(s.lanNeedsKey, true);
    assert.deepEqual(s.lanUrls, []);
    await assert.rejects(api.apply({ port: 80 }), /between 1024 and 65535/);

    const blocker = net.createServer();
    await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
    s = await api.apply({ port: blocker.address().port });
    assert.equal(s.running, false);
    assert.match(s.error, /already in use/);
    blocker.close();

    const port = await freePort();
    s = await api.apply({ port, enabled: true });
    assert.equal(s.running, true);
    assert.equal(s.url, `http://127.0.0.1:${port}/v1`);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
    s = await api.apply({ enabled: false });
    assert.equal(s.running, false);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
    assert.equal(h.store.api.enabled, false);
  } finally { h.close(); }
});

test('the chat screen and the API take turns with the model', { skip }, async () => {
  const h = await setup();
  try {
    const order = [];
    const ex = h.eng._test.rt.exclusive;
    const a = ex(async () => { order.push('a1'); await new Promise((r) => setTimeout(r, 60)); order.push('a2'); });
    const b = ex(async () => { order.push('b'); });
    const ac = new AbortController();
    ac.abort();
    const c = ex(async () => { order.push('never'); }, ac.signal);
    await a; await b;
    await assert.rejects(c, { name: 'AbortError' });
    assert.deepEqual(order, ['a1', 'a2', 'b']);
  } finally { h.close(); }
});
