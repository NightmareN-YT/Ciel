// Stand-ins for llama-server and nvidia-smi. They are scripts with a shebang, so the engine
// integration tests run on Linux and macOS (they are skipped on Windows).
import fs from 'node:fs';
import path from 'node:path';

export const isWindows = process.platform === 'win32';

// Behaviour is controlled with environment variables:
//   FAKE_LOG           file that gets one JSON line per launch (folder name, -ngl, -c, model)
//   FAKE_OOM_ABOVE     fail with an out-of-memory error when -ngl is above this number
//   FAKE_LAST_REQUEST  file that receives the last chat request body
// A folder whose name contains "cuda" always fails to load (like a CUDA build on an unsupported GPU),
// and a model file whose name contains "bad" fails with an architecture error.
const SERVER = `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('fake llama.cpp'); process.exit(0); }
const arg = (k) => a[a.indexOf(k) + 1] || '';
const dir = path.basename(__dirname);
if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ dir, ngl: +arg('-ngl'), ctx: +arg('-c'), model: path.basename(arg('-m')), args: a }) + '\\n');
if (dir.includes('cuda')) { console.error('ggml_cuda_init: failed to initialize CUDA'); process.exit(1); }
if (arg('-m').includes('bad')) { console.error('error loading model: unknown model architecture'); process.exit(1); }
const oom = +process.env.FAKE_OOM_ABOVE;
if (oom && +arg('-ngl') > oom) { console.error('cudaMalloc failed: out of memory'); process.exit(1); }
const port = +arg('--port');
const t0 = Date.now();
require('http').createServer((req, res) => {
  if (req.url === '/health') { res.statusCode = Date.now() - t0 > 150 ? 200 : 503; return res.end('{}'); }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (process.env.FAKE_LAST_REQUEST) fs.writeFileSync(process.env.FAKE_LAST_REQUEST, body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\\n\\n');
    send({ choices: [{ delta: { reasoning_content: 'hmm ' } }] });
    send({ choices: [{ delta: { reasoning_content: 'ok' } }] });
    send({ choices: [{ delta: { content: 'Hello ' } }] });
    send({ choices: [{ delta: { content: 'world' } }] });
    send({ choices: [], usage: { prompt_tokens: 42, completion_tokens: 4 }, timings: { predicted_ms: 100, predicted_n: 4 } });
    res.write('data: [DONE]\\n\\n');
    res.end();
  });
}).listen(port, '127.0.0.1');
`;

export const SERVER_SOURCE = SERVER;

export function writeFakeEngine(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'llama-server');
  fs.writeFileSync(file, SERVER, { mode: 0o755 });
  return file;
}

// A fake NVIDIA GPU: reads FAKE_VRAM_TOTAL / FAKE_VRAM_FREE (MiB) each time it runs.
export function writeFakeNvidiaSmi(binDir) {
  fs.mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, 'nvidia-smi');
  fs.writeFileSync(
    file,
    `#!/bin/sh
case "$*" in
  *-L*) echo "GPU 0: Fake GPU";;
  *memory.free*) echo "\${FAKE_VRAM_TOTAL:-4096}, \${FAKE_VRAM_FREE:-3500}";;
  *) echo "Fake GPU, \${FAKE_VRAM_TOTAL:-4096}, 555.10";;
esac
`,
    { mode: 0o755 }
  );
  return binDir;
}

// Engine bundle layout like scripts/fetch-engine.js produces: engine/<backend>/llama-server + bundled.json
export function writeBundledEngine(appDir, backends = ['cuda', 'vulkan', 'cpu'], tag = 'b9999') {
  const engineDir = path.join(appDir, 'engine');
  const map = {};
  for (const b of backends) {
    writeFakeEngine(path.join(engineDir, b));
    map[b] = `${b}/llama-server`;
  }
  fs.writeFileSync(path.join(engineDir, 'bundled.json'), JSON.stringify({ tag, backends: map }));
  return engineDir;
}
