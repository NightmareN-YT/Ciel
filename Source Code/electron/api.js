'use strict';
// Ciel's local API: an OpenAI-compatible server so other programs (a Discord bot, scripts, other
// apps) can use the models and libraries you have in Ciel.
//   GET  /v1/models                 models you have (chat and embedding)
//   POST /v1/chat/completions       chat, streaming or not; add "library": "name" to answer from a library
//   POST /v1/embeddings             vectors from the embedding model
//   GET  /v1/libraries              your libraries
//   POST /v1/libraries/search       search a library without chatting: { library, query, top_k }
// It listens on this computer only unless you turn on network access (which needs an API key).
const http = require('http');
const os = require('os');
const crypto = require('crypto');
const { once } = require('events');
const core = require('./rag-core');

const DEFAULTS = { enabled: false, port: 8420, lan: false, key: '', thinking: false };
const MAX_BODY = 64 * 1048576;
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

const errBody = (message, type = 'invalid_request_error', code = null) => ({ error: { message, type, code } });

module.exports = function createApi(env, { models, runtime, rag, embedder }) {
  const { data, persist } = env;
  const cfg = () => ({ ...DEFAULTS, ...(data().api || {}) });
  let server = null;
  const state = { running: false, error: '', served: 0, last: 0, host: '' };

  /* ---------- small helpers ---------- */
  const json = (res, status, obj, extra = {}) => {
    if (res.headersSent) return res.end();
    res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
    res.end(JSON.stringify(obj));
  };
  const fail = (res, status, message, type, code) => json(res, status, errBody(message, type, code));

  async function readJson(req) {
    const parts = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > MAX_BODY) throw Object.assign(new Error('The request is too large.'), { status: 413 });
      parts.push(c);
    }
    if (!n) return {};
    try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw Object.assign(new Error('The request body is not valid JSON.'), { status: 400 }); }
  }

  const sameKey = (given, key) => {
    const a = Buffer.from(String(given));
    const b = Buffer.from(String(key));
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };

  function lastUserText(messages) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== 'user') continue;
      if (typeof m.content === 'string') return m.content;
      if (Array.isArray(m.content)) return m.content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
    }
    return '';
  }

  function withContext(messages, library, passages) {
    if (!passages.length) return messages;
    const block = core.contextBlock(library, passages);
    const first = messages[0];
    if (first?.role === 'system' && typeof first.content === 'string') {
      return [{ ...first, content: `${first.content}\n\n${block}` }, ...messages.slice(1)];
    }
    return [{ role: 'system', content: block }, ...messages];
  }

  // The chat model named in a request. An empty name (or "default") means the one selected in Ciel.
  function chatModel(name) {
    const list = models.registry().filter((m) => !embedder.isEmbedding(m));
    const want = String(name || '').trim();
    if (!want || want === 'default' || want === 'ciel') {
      return list.find((m) => m.name === env.settings().model) || list[0] || null;
    }
    const low = want.toLowerCase().replace(/\.gguf$/, '');
    return list.find((m) => m.name === want) || list.find((m) => m.name.toLowerCase() === low) || null;
  }

  const modelObject = (m) => ({
    id: m.name,
    object: 'model',
    created: Math.floor((m.added || Date.now()) / 1000),
    owned_by: 'ciel',
    ciel: { type: embedder.isEmbedding(m) ? 'embedding' : 'chat', vision: !!m.mmproj },
  });

  /* ---------- endpoints ---------- */
  async function chatCompletions(res, body, ac) {
    if (!Array.isArray(body.messages) || !body.messages.length) return fail(res, 400, '"messages" must be a non-empty array.', 'invalid_request_error', 'invalid_messages');
    const m = chatModel(body.model);
    if (!m) return fail(res, 404, `The model "${body.model}" does not exist. Use GET /v1/models to see the models you have.`, 'invalid_request_error', 'model_not_found');
    const c = cfg();
    const ctx = env.ctxDefault();

    let messages = body.messages;
    let sources = null;
    const lib = body.library ?? body.ciel?.library;
    if (lib) {
      let r;
      try {
        r = await rag.search({
          library: lib,
          query: lastUserText(messages),
          k: body.ciel?.top_k ?? env.settings().ragTopK ?? 5,
          maxChars: Math.floor(ctx * 0.35 * 3.4),
          signal: ac.signal,
        });
      } catch (e) {
        if (e.name === 'AbortError') return;
        return fail(res, /not found/i.test(e.message) ? 404 : 500, e.message, 'invalid_request_error', 'library_error');
      }
      sources = r.passages;
      messages = withContext(messages, r.library, r.passages);
    }

    const up = { ...body, messages, model: m.name };
    delete up.library;
    delete up.ciel;
    delete up.think;
    if (!up.chat_template_kwargs) up.chat_template_kwargs = { enable_thinking: body.think ?? body.ciel?.think ?? c.thinking };
    const stream = !!body.stream;

    await runtime.exclusive(async () => {
      const s = await runtime.ensure(m.name, ctx);
      runtime.clearIdle();
      try {
        const upRes = await fetch(`http://127.0.0.1:${s.port}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(up),
          signal: ac.signal,
        });
        if (!upRes.ok) {
          res.writeHead(upRes.status, { 'Content-Type': 'application/json' });
          return res.end(await upRes.text());
        }
        if (!stream) {
          const j = await upRes.json();
          if (sources) j.ciel_sources = sources;
          return json(res, 200, j);
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        if (sources) {
          const first = { id: 'ciel-sources', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: m.name, choices: [], ciel_sources: sources };
          res.write(`data: ${JSON.stringify(first)}\n\n`);
        }
        for await (const chunk of upRes.body) {
          if (!res.write(chunk)) await once(res, 'drain');
        }
        res.end();
      } finally {
        runtime.scheduleIdle(env.settings().keepAlive);
      }
    }, ac.signal);
  }

  async function embeddings(res, body, ac) {
    let input = body.input;
    if (typeof input === 'string') input = [input];
    if (!Array.isArray(input) || !input.length || !input.every((x) => typeof x === 'string')) {
      return fail(res, 400, '"input" must be a string or an array of strings.', 'invalid_request_error', 'invalid_input');
    }
    if (input.length > 256) return fail(res, 400, 'Send at most 256 inputs per request.', 'invalid_request_error', 'too_many_inputs');
    // OpenAI clients send names like "text-embedding-3-small": anything that isn't one of your embedding models uses the default
    const named = body.model ? models.find(body.model) : null;
    const model = named && embedder.isEmbedding(named) ? named.name : undefined;
    await rag.ensureEmbedModel(() => {}, ac.signal); // downloads the default embedding model the first time
    const r = await embedder.embed(input, { model, signal: ac.signal });
    const b64 = body.encoding_format === 'base64';
    json(res, 200, {
      object: 'list',
      data: r.vectors.map((v, index) => ({
        object: 'embedding',
        index,
        embedding: b64 ? Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64') : Array.from(v),
      })),
      model: r.model,
      usage: { prompt_tokens: r.tokens, total_tokens: r.tokens },
    });
  }

  async function route(req, res, ac) {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname.replace(/\/+$/, '').replace(/^\/v1(?=\/|$)/, '') || '/';
    const get = req.method === 'GET';
    const post = req.method === 'POST';

    if (get && p === '/') return json(res, 200, { name: 'Ciel', ok: true, openai_base_url: '/v1' });
    if (get && p === '/models') return json(res, 200, { object: 'list', data: models.registry().map(modelObject) });
    if (get && p.startsWith('/models/')) {
      const m = models.find(decodeURIComponent(p.slice(8)));
      return m ? json(res, 200, modelObject(m)) : fail(res, 404, 'Model not found.', 'invalid_request_error', 'model_not_found');
    }
    if (get && p === '/libraries') {
      return json(res, 200, { object: 'list', data: rag.list().map((l) => ({ id: l.id, name: l.name, documents: l.docs, passages: l.chunks })) });
    }
    if (post) {
      const body = await readJson(req);
      state.served++;
      state.last = Date.now();
      if (p === '/chat/completions') return chatCompletions(res, body, ac);
      if (p === '/embeddings') return embeddings(res, body, ac);
      if (p === '/libraries/search') {
        try {
          const r = await rag.search({ library: body.library, query: body.query, k: body.top_k, signal: ac.signal });
          return json(res, 200, r);
        } catch (e) {
          if (e.name === 'AbortError') return;
          return fail(res, /not found/i.test(e.message) ? 404 : 500, e.message, 'invalid_request_error', 'library_error');
        }
      }
    }
    return fail(res, 404, `Unknown endpoint: ${req.method} ${url.pathname}`, 'invalid_request_error', 'unknown_endpoint');
  }

  async function handle(req, res) {
    const c = cfg();
    const cors = c.key; // browsers may call the API only when a key protects it
    if (cors) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type, x-api-key');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(cors ? 204 : 403);
      return res.end();
    }
    if (!c.key) {
      // No key: only programs on this computer. A web page in your browser (it sends an Origin header)
      // or a rebinding trick (a foreign Host header) must not be able to use your models or libraries.
      if (req.headers.origin) return fail(res, 403, 'Requests from web pages are blocked. Set an API key in Ciel → Settings → API to allow them.', 'permission_error', 'browser_blocked');
      if (!LOCAL_HOST.test(req.headers.host || '')) return fail(res, 403, 'Unexpected Host header.', 'permission_error', 'bad_host');
    } else {
      const given = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-api-key'] || '';
      if (!sameKey(given, c.key)) return fail(res, 401, 'Missing or wrong API key.', 'authentication_error', 'invalid_api_key');
    }

    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      await route(req, res, ac);
    } catch (e) {
      if (e.name === 'AbortError' || ac.signal.aborted) return res.writableEnded ? undefined : res.end();
      const msg = e.message === 'fetch failed' ? "The engine isn't responding." : String(e.message || e);
      if (res.headersSent) return res.end();
      fail(res, e.status || 500, msg, e.status && e.status < 500 ? 'invalid_request_error' : 'server_error');
    }
  }

  /* ---------- start, stop, settings ---------- */
  const lanAddresses = () =>
    Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);

  function stop() {
    const s = server;
    server = null;
    state.running = false;
    if (!s) return Promise.resolve();
    return new Promise((resolve) => {
      s.close(() => resolve());
      s.closeAllConnections?.();
    });
  }

  async function start() {
    await stop();
    const c = cfg();
    state.error = '';
    if (!c.enabled) return;
    const lan = c.lan && !!c.key; // network access only ever with a key
    state.host = lan ? '0.0.0.0' : '127.0.0.1';
    await new Promise((resolve) => {
      const s = http.createServer((req, res) => { handle(req, res); });
      s.requestTimeout = 0; // chats can take a long time
      s.once('error', (e) => {
        state.error = e.code === 'EADDRINUSE' ? `Port ${c.port} is already in use. Pick another port.` : String(e.message || e);
        resolve();
      });
      s.listen(c.port, state.host, () => { server = s; state.running = true; resolve(); });
    });
  }

  function status() {
    const c = cfg();
    const lan = c.lan && !!c.key;
    return {
      enabled: c.enabled, running: state.running, error: state.error, port: c.port, lan: c.lan, key: c.key, thinking: c.thinking,
      url: `http://127.0.0.1:${c.port}/v1`,
      lanUrls: lan && state.running ? lanAddresses().map((a) => `http://${a}:${c.port}/v1`) : [],
      lanNeedsKey: c.lan && !c.key,
      served: state.served, last: state.last,
    };
  }

  async function apply(patch = {}) {
    const next = { ...cfg(), ...patch };
    next.port = Math.round(+next.port);
    if (!(next.port >= 1024 && next.port <= 65535)) throw new Error('The port must be a number between 1024 and 65535.');
    next.key = String(next.key || '').trim();
    data().api = { enabled: !!next.enabled, port: next.port, lan: !!next.lan, key: next.key, thinking: !!next.thinking };
    persist();
    await start();
    return status();
  }

  return { start, stop, status, apply, shutdown: () => { server?.close(); server?.closeAllConnections?.(); } };
};
