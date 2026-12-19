'use strict';
// Turns text into vectors for the Library and the API. It runs a second, small llama-server
// (started with --embedding, on the CPU) so the chat model keeps all of the GPU memory.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { sleep, getPort } = require('./util');
const { normalize, prefixesFor, looksEmbedding } = require('./rag-core');
const { ggufInfo } = require('./gguf');

const BATCH = 16;
const IDLE_MS = 2 * 60e3;

module.exports = function createEmbedder(env, models, runtime) {
  const { data } = env;
  const cfg = () => (data().rag ||= {});
  let srv = null; // { proc, port, name, log() }
  let queue = Promise.resolve();
  let timer = null;

  // Is this registry entry an embedding model? (an explicit choice wins over guessing from the name)
  function isEmbedding(m) {
    if (typeof m.embedding === 'boolean') return m.embedding;
    let arch = '';
    try { arch = ggufInfo(m.path).arch || ''; } catch {}
    return looksEmbedding(m.name, arch);
  }
  const installed = () => models.registry().filter((m) => isEmbedding(m) && fs.existsSync(m.path));

  // The model to use: the one chosen in Library, else the first embedding model you have.
  function current() {
    const chosen = models.find(cfg().embedModel || '');
    if (chosen && fs.existsSync(chosen.path)) return chosen;
    return installed()[0] || null;
  }

  async function waitReady(s) {
    const t0 = Date.now();
    for (;;) {
      if (s.proc.exitCode !== null || s.failed) {
        throw new Error(`The embedding engine stopped while loading the model.\n${s.log().trim().split('\n').slice(-5).join('\n')}`);
      }
      try {
        if ((await fetch(`http://127.0.0.1:${s.port}/health`)).ok) return;
      } catch {}
      if (Date.now() - t0 > 120000) throw new Error('Loading the embedding model took too long.');
      await sleep(300);
    }
  }

  async function stop() {
    const s = srv;
    srv = null;
    clearTimeout(timer);
    if (s && s.proc.exitCode === null) {
      s.proc.kill();
      await Promise.race([new Promise((r) => s.proc.once('exit', r)), sleep(3000)]);
    }
  }

  async function start(m) {
    if (srv && srv.proc.exitCode === null && srv.name === m.name) return srv;
    await stop();
    const eng = runtime.embedEngine();
    if (!eng) throw new Error('The engine is not installed. Open Models and set it up.');
    const port = await getPort();
    const args = [
      '-m', m.path, '--host', '127.0.0.1', '--port', String(port),
      '--embedding', '-c', '2048', '-b', '2048', '-ub', '2048', '-ngl', '0', '-np', '1',
    ];
    const proc = spawn(eng.exe, args, { cwd: path.dirname(eng.exe), windowsHide: true });
    let log = '';
    const onData = (d) => { log = (log + d).slice(-3000); };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    const s = { proc, port, name: m.name, log: () => log, failed: false };
    proc.on('error', (e) => { log += `\n${e.message}`; s.failed = true; });
    proc.on('exit', () => { if (srv === s) srv = null; });
    srv = s;
    try {
      await waitReady(s);
    } catch (e) {
      await stop();
      throw e;
    }
    return s;
  }

  async function run(texts, { model, signal } = {}) {
    const m = model ? models.find(model) : current();
    if (!m || !fs.existsSync(m.path)) {
      throw new Error(model ? `Embedding model "${model}" was not found.` : 'No embedding model is installed yet.');
    }
    clearTimeout(timer);
    const s = await start(m);
    const vectors = [];
    let tokens = 0;
    try {
      for (let i = 0; i < texts.length; i += BATCH) {
        if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
        const res = await fetch(`http://127.0.0.1:${s.port}/v1/embeddings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: texts.slice(i, i + BATCH), model: m.name }),
          signal,
        });
        const txt = await res.text();
        let j;
        try { j = JSON.parse(txt); } catch { j = null; }
        if (!res.ok || !j?.data) {
          throw new Error(j?.error?.message || `The embedding engine returned an error (HTTP ${res.status}).`);
        }
        tokens += j.usage?.prompt_tokens || 0;
        for (const d of [...j.data].sort((a, b) => a.index - b.index)) {
          const e = Array.isArray(d.embedding?.[0]) ? d.embedding[0] : d.embedding;
          vectors.push(normalize(e));
        }
      }
    } finally {
      timer = setTimeout(() => stop(), IDLE_MS);
      timer.unref?.();
    }
    return { vectors, tokens, model: m.name };
  }

  // Calls run one after another, so a model switch never cuts a request short.
  function embed(texts, opts) {
    const job = queue.then(() => run(texts, opts));
    queue = job.then(() => {}, () => {});
    return job;
  }

  const shutdown = () => {
    clearTimeout(timer);
    if (srv && srv.proc.exitCode === null) srv.proc.kill();
  };

  return { embed, current, installed, isEmbedding, stop, shutdown, prefixes: (name) => prefixesFor(name || current()?.name), running: () => srv?.name || '' };
};
