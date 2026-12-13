'use strict';
// Downloading a newer engine build than the one built into Ciel (or installing one if none is bundled).
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { findFile, extractZip, downloadFile, pickAssets, guessAssets, resolveRelease } = require('./release');
const { hasNvidia } = require('./util');

const backendError = (msg) => Object.assign(new Error(msg), { backendFailed: true });
const rethrowAbort = (e) => { if (e.name === 'AbortError') throw e; };

module.exports = function createInstaller(env, runtime) {
  const { settings, root } = env;

  async function installBackend(rel, backend, emit, signal) {
    let want = pickAssets(rel.assets, backend);
    if (!want) want = await guessAssets(rel.tag, backend, signal);
    if (!want?.length) throw backendError(`No ${backend} build was found in llama.cpp release ${rel.tag}.`);

    await runtime.stop();
    const dest = path.join(root(), `${rel.tag}-${backend}`);
    fs.rmSync(dest, { recursive: true, force: true }); // fresh folder, never mix builds
    const tmp = path.join(root(), 'downloads');
    fs.mkdirSync(tmp, { recursive: true });
    for (const a of want) {
      const zip = path.join(tmp, a.name);
      await downloadFile(a.url, zip, emit, signal, `Downloading ${a.name}`);
      emit({ status: `Unpacking ${a.name}…` });
      await extractZip(zip, dest);
      fs.unlinkSync(zip);
    }
    const exe = findFile(dest, 'llama-server.exe') || findFile(dest, 'llama-server');
    if (!exe) throw backendError('Unpacked the engine but could not find llama-server.exe.');

    emit({ status: `Testing the ${backend} engine…` });
    await new Promise((resolve, reject) =>
      execFile(exe, ['--version'], { cwd: path.dirname(exe), windowsHide: true, timeout: 20000 }, (err, so, se) =>
        err ? reject(backendError(`The ${backend} engine would not start: ${String(se || so || err.message).slice(-300)}`)) : resolve()
      )
    );
    fs.writeFileSync(path.join(root(), 'current.json'), JSON.stringify({ tag: rel.tag, backend, exe }));
    for (const d of fs.readdirSync(root(), { withFileTypes: true })) {
      if (d.isDirectory() && d.name !== 'downloads' && path.join(root(), d.name) !== dest) {
        try { fs.rmSync(path.join(root(), d.name), { recursive: true, force: true }); } catch {}
      }
    }
  }

  // With "auto" it picks the GPU backend and falls back (CUDA -> Vulkan -> CPU) if a build does not run
  // on this machine. Returns the backend that ended up working.
  async function installEngine(args, emit, signal) {
    emit({ status: 'Checking the latest llama.cpp release…' });
    const rel = await resolveRelease(signal);

    const chosen = args.backend || settings().backend || 'auto';
    let first = chosen;
    if (chosen === 'auto') first = (await hasNvidia()) ? 'cuda' : 'vulkan';
    const chain = chosen === 'auto' ? [first, ...['vulkan', 'cpu'].filter((b) => b !== first)] : [first];

    let last = null;
    for (const b of chain) {
      try {
        await installBackend(rel, b, emit, signal);
        return b;
      } catch (e) {
        rethrowAbort(e);
        if (!e.backendFailed) throw e; // network/disk problems are not fixed by another backend
        last = e;
        emit({ status: `${b} did not work (${e.message.split('\n')[0]}). Trying another backend…` });
      }
    }
    throw last;
  }

  return { installEngine };
};
