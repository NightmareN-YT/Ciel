// Fake GitHub and Hugging Face for tests. It reproduces the real-world trap: GitHub's newest release is
// "v1.1.1" (no binaries), the next build tag has no files uploaded yet, and only an older bNNNN tag carries them.
import { makeZip } from './zip.mjs';
import { SERVER_SOURCE } from './fake-engine.mjs';

export function engineZips() {
  const exe = (extra = []) => [
    { name: 'llama-server', data: SERVER_SOURCE, mode: 0o755 },
    { name: 'ggml.dll', data: 'dll' },
    { name: 'llama-cli.exe', data: 'x' },
    { name: 'llama-bench.exe', data: 'x' },
    ...extra,
  ];
  return {
    'llama-b9999-bin-win-cuda-12.4-x64.zip': makeZip(exe()),
    'cudart-llama-bin-win-cuda-12.4-x64.zip': makeZip([{ name: 'cudart64_12.dll', data: 'rt' }]),
    'llama-b9999-bin-win-vulkan-x64.zip': makeZip(exe()),
    'llama-b9999-bin-win-cpu-x64.zip': makeZip(exe()),
  };
}

export const GGUF_FILES = [
  { type: 'file', path: 'Qwen3.5-4B-Q2_K.gguf', lfs: { size: 1.9e9 } },
  { type: 'file', path: 'Qwen3.5-4B-Q4_K_M.gguf', lfs: { size: 2.7e9 } },
  { type: 'file', path: 'Qwen3.5-4B-Q5_K_M.gguf', lfs: { size: 3.1e9 } },
  { type: 'file', path: 'Qwen3.5-4B-Q8_0.gguf', lfs: { size: 4.5e9 } },
  { type: 'file', path: 'mmproj-F16.gguf', lfs: { size: 0.6e9 } },
];

// mode: { pageFail, listFail, apiLimited, tags }. Returns { log, mode, restore }.
export function installMock(zips = engineZips(), mode = {}) {
  const real = globalThis.fetch;
  const m = { pageFail: false, listFail: false, apiLimited: true, tags: ['v1.1.1', 'b10000', 'b9999', 'b9998'], ...mode };
  const log = [];
  const names = Object.keys(zips);
  const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s });
  const hasFiles = (t) => t === 'b9999';

  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.startsWith('http://127.0.0.1')) return real(url, opts); // the engine's own server
    log.push(`${opts.method || 'GET'} ${u}`);
    let x;
    if (u === 'https://github.com/ggml-org/llama.cpp/releases.atom') {
      if (m.pageFail) return new Response('x', { status: 500 });
      return new Response(`<feed>${m.tags.map((t) => `<entry><link rel="alternate" href="https://github.com/ggml-org/llama.cpp/releases/tag/${t}"/></entry>`).join('')}</feed>`);
    }
    if (u === 'https://github.com/ggml-org/llama.cpp/releases' || u === 'https://github.com/ggml-org/llama.cpp/tags') {
      if (m.pageFail) return new Response('x', { status: 500 });
      return new Response(m.tags.map((t) => `<a href="/ggml-org/llama.cpp/releases/tag/${t}">${t}</a>`).join('\n'));
    }
    if (u === 'https://github.com/ggml-org/llama.cpp/releases/latest') {
      return { status: 302, ok: false, url: u, headers: new Headers({ location: '/ggml-org/llama.cpp/releases/tag/v1.1.1' }) };
    }
    if ((x = u.match(/\/releases\/expanded_assets\/([^/?#]+)/))) {
      if (m.pageFail || m.listFail) return new Response('x', { status: 500 });
      if (!hasFiles(x[1])) return new Response(`<a href="/ggml-org/llama.cpp/archive/refs/tags/${x[1]}.zip">Source code (zip)</a>`);
      return new Response(names.map((n) => `<a href="/ggml-org/llama.cpp/releases/download/${x[1]}/${n}">${n}</a>`).join('\n'));
    }
    if (u.startsWith('https://api.github.com/')) {
      if (m.apiLimited) return json({ message: 'API rate limit exceeded for 1.2.3.4.' }, 403);
      if (u.includes('/releases?per_page')) return json(m.tags.map((t) => ({ tag_name: t })));
      if ((x = u.match(/\/releases\/tags\/([^/?#]+)/))) {
        return json({ assets: hasFiles(x[1]) ? names.map((n) => ({ name: n, browser_download_url: `https://github.com/ggml-org/llama.cpp/releases/download/${x[1]}/${n}` })) : [] });
      }
    }
    if ((x = u.match(/\/releases\/download\/([^/]+)\/(.+)$/))) {
      const n = decodeURIComponent(x[2]);
      if (!hasFiles(x[1]) || !zips[n]) return new Response('nope', { status: 404 });
      return opts.method === 'HEAD' ? new Response(null, { status: 200 }) : new Response(zips[n]);
    }
    if (u.startsWith('https://huggingface.co/api/models?')) return json([{ id: 'unsloth/Qwen3.5-4B-GGUF', downloads: 9000, likes: 10, tags: [], gguf: { total: 4.2e9 } }]);
    if (u.startsWith('https://huggingface.co/api/models/') && u.endsWith('/tree/main')) return json(GGUF_FILES);
    if (u.includes('huggingface.co/') && u.includes('/resolve/main/')) return new Response(Buffer.from('GGUFfake-model-bytes'));
    throw new Error('unexpected fetch ' + u);
  };
  return { log, mode: m, restore: () => { globalThis.fetch = real; } };
}
