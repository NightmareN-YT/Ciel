#!/usr/bin/env node
'use strict';
// Downloads the llama.cpp engine once, at build time, so it can ship inside Ciel's installer.
//   npm run fetch-engine                      CUDA + Vulkan + CPU builds (about 700 MB unpacked)
//   npm run fetch-engine -- --backends=vulkan,cpu   smaller installer, no NVIDIA-specific build
//   npm run fetch-engine -- --force           fetch again even if already present
//   npm run fetch-engine -- --tag=b1234       pin a specific llama.cpp release
// Result: engine/<backend>/llama-server.exe (+ DLLs) and engine/bundled.json.
const fs = require('fs');
const path = require('path');
const R = require('../electron/release');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.CIEL_ENGINE_DIR || path.join(ROOT, 'engine');
const CACHE = process.env.CIEL_CACHE_DIR || path.join(ROOT, '.cache', 'engine-downloads');

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const mb = (n) => (n / 1048576).toFixed(0);

function progress(label, write) {
  let last = 0;
  return (p) => {
    const now = Date.now();
    if (now - last < 500 && p.completed !== p.total) return;
    last = now;
    const pct = p.total ? ` ${Math.round((p.completed / p.total) * 100)}%` : '';
    write(`\r  ${label}${pct} (${mb(p.completed)} MB)   `);
  };
}

async function main(argv = process.argv.slice(2), { quiet = false } = {}) {
  const log = quiet ? () => {} : (...a) => console.log(...a);
  const write = quiet ? () => {} : (t) => process.stdout.write(t);
  const opt = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const backends = String(opt.backends || 'cuda,vulkan,cpu').split(',').map((s) => s.trim()).filter(Boolean);
  const manifest = path.join(OUT, 'bundled.json');

  const have = readJson(manifest);
  const complete = have && backends.every((b) => have.backends?.[b] && fs.existsSync(path.join(OUT, have.backends[b])));
  if (complete && !opt.force && !opt.tag) {
    log(`Engine already bundled: llama.cpp ${have.tag} (${Object.keys(have.backends).join(', ')}). Use --force to fetch again.`);
    return have;
  }

  log('Finding the latest llama.cpp release…');
  const { tag, assets } = await R.resolveRelease(undefined, { tag: typeof opt.tag === 'string' ? opt.tag : undefined });
  log(`llama.cpp ${tag} (${assets.filter((a) => /bin-win-/.test(a.name)).length} Windows files listed)`);

  fs.mkdirSync(OUT, { recursive: true });
  for (const d of fs.readdirSync(OUT, { withFileTypes: true })) {
    if (d.isDirectory() && !backends.includes(d.name)) fs.rmSync(path.join(OUT, d.name), { recursive: true, force: true });
  }
  fs.mkdirSync(CACHE, { recursive: true });

  const result = { tag, backends: {} };
  for (const b of backends) {
    const want = R.pickAssets(assets, b) || (await R.guessAssets(tag, b));
    if (!want?.length) throw new Error(`No ${b} build was found in llama.cpp release ${tag}. Windows files seen: ${assets.map((a) => a.name).filter((n) => /bin-win-/.test(n)).join(', ') || 'none'}.`);
    const dest = path.join(OUT, b);
    fs.rmSync(dest, { recursive: true, force: true });
    log(`\n${b}:`);
    for (const a of want) {
      const zip = path.join(CACHE, a.name);
      await R.downloadFile(a.url, zip, progress(a.name, write), undefined, a.name);
      write(`\n  unpacking…`);
      await R.extractZip(zip, dest);
      fs.unlinkSync(zip);
      write(' done\n');
    }
    const exe = R.findFile(dest, 'llama-server.exe') || R.findFile(dest, 'llama-server');
    if (!exe) throw new Error(`Unpacked the ${b} build but could not find llama-server.exe.`);
    // only llama-server is used: drop the other command-line tools to keep the installer smaller
    for (const f of fs.readdirSync(path.dirname(exe))) {
      if (/\.exe$/i.test(f) && f.toLowerCase() !== 'llama-server.exe') fs.unlinkSync(path.join(path.dirname(exe), f));
    }
    result.backends[b] = path.relative(OUT, exe);
  }
  fs.writeFileSync(manifest, JSON.stringify(result, null, 2));

  const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
  log(`\nBundled llama.cpp ${tag}: ${backends.join(', ')} (${mb(size(OUT))} MB in engine/)`);
  return result;
}

if (require.main === module) main().catch((e) => { console.error('\n' + e.message); process.exit(1); });
module.exports = { main };
