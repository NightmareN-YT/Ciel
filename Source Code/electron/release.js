'use strict';
// Shared by the app (engine.js) and the build step (scripts/fetch-engine.js):
// finding the newest llama.cpp release, downloading, and unpacking it.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const UA = { 'User-Agent': 'Ciel-Desktop' };

function findFile(dir, name) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const r = findFile(p, name);
      if (r) return r;
    } else if (e.name.toLowerCase() === name) return p;
  }
  return null;
}

function extractZip(zip, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const run = (cmd, args) =>
    new Promise((resolve, reject) =>
      execFile(cmd, args, { windowsHide: true, maxBuffer: 1 << 24 }, (err, _o, stderr) =>
        err ? reject(new Error(String(stderr || err.message).slice(0, 300))) : resolve()
      )
    );
  // tar ships with Windows 10+ and is much faster than Expand-Archive
  return run('tar', ['-xf', zip, '-C', dest])
    .catch(() =>
      run('powershell', [
        '-NoProfile', '-Command',
        `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`,
      ])
    )
    .catch(() => run('unzip', ['-o', '-q', zip, '-d', dest]));
}

async function downloadFile(url, dest, emit, signal, label) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = dest + '.part';
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  const headers = { ...UA };
  if (have) headers.Range = `bytes=${have}-`;
  const res = await fetch(url, { headers, signal, redirect: 'follow' });
  if (res.status === 416) { fs.renameSync(part, dest); return; } // already complete
  if (!res.ok && res.status !== 206) {
    const hint = res.status === 401 || res.status === 403 ? ' This file may need a Hugging Face login.' : '';
    throw new Error(`Download failed (HTTP ${res.status}).${hint}`);
  }
  const resumed = res.status === 206;
  if (!resumed) have = 0;
  const total = have + Number(res.headers.get('content-length') || 0);
  const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
  let done = have;
  let last = 0;
  try {
    for await (const chunk of res.body) {
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
      done += chunk.length;
      const now = Date.now();
      if (now - last > 250) { last = now; emit({ status: label, completed: done, total }); }
    }
  } finally {
    await new Promise((r) => out.end(r));
  }
  fs.renameSync(part, dest);
  emit({ status: label, completed: total || done, total: total || done });
}

  const GH = 'https://github.com/ggml-org/llama.cpp';
  const GH_API = 'https://api.github.com/repos/ggml-org/llama.cpp';
  const rethrowAbort = (e) => { if (e.name === 'AbortError') throw e; };

  // Build tags, newest first. llama.cpp publishes its prebuilt binaries under "bNNNN" tags; the
  // "v1.x.y" releases are library releases without binaries, and GitHub's "latest" points at those,
  // so /releases/latest cannot be used. The release feed and pages are plain web pages (not the
  // rate-limited API); the API is only a last resort.
  async function candidateTags(signal) {
    const tags = new Set();
    const grab = (text) => {
      for (const m of text.matchAll(/releases\/tag\/(b\d+)(?=["'<\s&?#])/g)) tags.add(m[1]);
    };
    // The newest tags are sometimes published before (or without) their binaries, so collect enough
    // of them to reach one that has files: the feed holds ~10, each releases page ~10 more.
    for (const url of [`${GH}/releases.atom`, `${GH}/releases`, `${GH}/releases?page=2`, `${GH}/releases?page=3`, `${GH}/releases?page=4`, `${GH}/tags`]) {
      try {
        const r = await fetch(url, { headers: UA, signal });
        if (r.ok) grab(await r.text());
      } catch (e) { rethrowAbort(e); }
      if (tags.size >= 40) break;
    }
    if (!tags.size) {
      try {
        const r = await fetch(`${GH_API}/releases?per_page=30`, { headers: { ...UA, Accept: 'application/vnd.github+json' }, signal });
        const j = await r.json();
        if (Array.isArray(j)) for (const rel of j) if (/^b\d+$/.test(rel.tag_name)) tags.add(rel.tag_name);
      } catch (e) { rethrowAbort(e); }
    }
    return [...tags].sort((x, y) => Number(y.slice(1)) - Number(x.slice(1)));
  }

  async function listAssets(tag, signal) {
    const dl = (name) => ({ name, url: `${GH}/releases/download/${tag}/${encodeURIComponent(name)}` });
    try {
      // the same asset list the release page shows (plain web page, not the API)
      const r = await fetch(`${GH}/releases/expanded_assets/${tag}`, { headers: UA, signal });
      if (r.ok) {
        const html = await r.text();
        const names = [...new Set([...html.matchAll(/releases\/download\/[^/"']+\/([^"'?#<>\s]+\.zip)/g)].map((m) => decodeURIComponent(m[1])))];
        return names.map(dl); // the page answered: an empty list means no binaries yet, so skip the API
      }
    } catch (e) { rethrowAbort(e); }
    try {
      const r = await fetch(`${GH_API}/releases/tags/${tag}`, { headers: { ...UA, Accept: 'application/vnd.github+json' }, signal });
      const j = await r.json();
      if (j.assets?.length) return j.assets.map((a) => ({ name: a.name, url: a.browser_download_url }));
    } catch (e) { rethrowAbort(e); }
    return [];
  }

  function pickAssets(assets, backend) {
    const find = (re) => assets.find((a) => re.test(a.name));
    if (backend === 'cuda') {
      const main = find(/^llama-.*-bin-win-cuda-12[\d.]*-x64\.zip$/) || find(/^llama-.*-bin-win-cuda-[\d.]+-x64\.zip$/);
      if (!main) return null;
      const ver = main.name.match(/cuda-([\d.]+)-x64/)[1];
      const rt = assets.find((a) => /^cudart-.*win-cuda/.test(a.name) && a.name.includes(`cuda-${ver}-`));
      return rt ? [main, rt] : [main];
    }
    const one = backend === 'vulkan'
      ? find(/^llama-.*-bin-win-vulkan-x64\.zip$/)
      : find(/^llama-.*-bin-win-cpu-x64\.zip$/) || find(/^llama-.*-bin-win-avx2-x64\.zip$/);
    return one ? [one] : null;
  }

  // Last resort when no asset list can be read: probe the usual file names directly.
  async function guessAssets(tag, backend, signal) {
    const dl = (name) => ({ name, url: `${GH}/releases/download/${tag}/${encodeURIComponent(name)}` });
    const exists = async (u) => {
      try { return (await fetch(u, { method: 'HEAD', headers: UA, signal })).ok; } catch (e) { rethrowAbort(e); return false; }
    };
    if (backend === 'cuda') {
      for (const v of ['12.4', '13.1', '12.8']) {
        const main = dl(`llama-${tag}-bin-win-cuda-${v}-x64.zip`);
        if (await exists(main.url)) {
          const rt = dl(`cudart-llama-bin-win-cuda-${v}-x64.zip`);
          return (await exists(rt.url)) ? [main, rt] : [main];
        }
      }
      return [];
    }
    const a = dl(backend === 'vulkan' ? `llama-${tag}-bin-win-vulkan-x64.zip` : `llama-${tag}-bin-win-cpu-x64.zip`);
    return (await exists(a.url)) ? [a] : [];
  }


// The newest build release that actually has Windows binaries (a fresh release can be listed
// before its files are uploaded), plus its asset list. Pass { tag } to pin a release.
async function resolveRelease(signal, { tag } = {}) {
  const tags = tag ? [tag] : await candidateTags(signal);
  if (!tags.length) {
    throw new Error(
      'Could not read the llama.cpp release list. Check your internet connection, or use Settings → Engine → "Use my own llama-server.exe".'
    );
  }
  const scan = tags.slice(0, 40);
  for (let i = 0; i < scan.length; i += 4) { // 4 at a time, still newest first
    const batch = scan.slice(i, i + 4);
    const lists = await Promise.all(batch.map((t) => listAssets(t, signal)));
    for (let j = 0; j < batch.length; j++) {
      if (lists[j].some((a) => /bin-win-.*\.zip$/.test(a.name))) return { tag: batch[j], assets: lists[j] };
    }
  }
  return { tag: tags[0], assets: [] }; // asset list unavailable: file names are guessed later
}

module.exports = { UA, findFile, extractZip, downloadFile, candidateTags, listAssets, pickAssets, guessAssets, resolveRelease };
