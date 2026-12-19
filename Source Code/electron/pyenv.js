'use strict';
// The Python that skills and the run_python tool use. Ciel downloads its own copy the first time it is
// needed (python-build-standalone, about 40 MB) into <app data>/runtime, so nothing on your system is touched.
// It has no libraries of its own: each skill installs the ones it needs into its own folder when you load it.
// A Python of your own can be chosen instead (data().pyPath).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const GH = 'https://github.com/astral-sh/python-build-standalone';
const UA = { 'User-Agent': 'Ciel-Desktop' };
const PY_MINOR = '3.12'; // widely supported by binary wheels
const abortError = () => Object.assign(new Error('Aborted'), { name: 'AbortError' });

function triple(platform = process.platform, arch = process.arch) {
  const cpu = arch === 'arm64' ? 'aarch64' : arch === 'x64' ? 'x86_64' : null;
  if (!cpu) return null;
  if (platform === 'win32') return `${cpu}-pc-windows-msvc`;
  if (platform === 'darwin') return `${cpu}-apple-darwin`;
  if (platform === 'linux') return `${cpu}-unknown-linux-gnu`;
  return null;
}

module.exports = function createPyenv(env) {
  const { app, data, persist } = env;
  const root = () => path.join(app.getPath('userData'), 'runtime');
  const homeDir = () => path.join(root(), 'python');
  const managedExe = () => path.join(homeDir(), process.platform === 'win32' ? 'python.exe' : path.join('bin', 'python3'));
  const infoFile = () => path.join(homeDir(), 'ciel-runtime.json');

  const customPath = () => (data().pyPath || '').trim();
  function exe() {
    const c = customPath();
    if (c) return fs.existsSync(c) ? c : null;
    return fs.existsSync(managedExe()) && fs.existsSync(infoFile()) ? managedExe() : null;
  }

  function status() {
    const c = customPath();
    let info = null;
    try { info = JSON.parse(fs.readFileSync(infoFile(), 'utf8')); } catch {}
    return {
      installed: !!exe(),
      source: c ? 'custom' : 'managed',
      path: exe() || '',
      version: c ? '' : info?.version || '',
      supported: !!triple(),
    };
  }

  function setCustom(p) {
    const v = String(p || '').trim();
    if (v && !fs.existsSync(v)) throw new Error('That file does not exist.');
    data().pyPath = v;
    persist();
    return status();
  }

  /* ---------- finding the download ---------- */
  async function getText(url, signal) {
    const r = await fetch(url, { headers: UA, signal });
    if (!r.ok) throw new Error(`Could not reach ${url} (HTTP ${r.status}).`);
    return r.text();
  }

  // The newest release that has our file. Some releases are published before their files are uploaded,
  // so look through several.
  async function findAsset(signal) {
    const t = triple();
    if (!t) throw new Error(`Python can't be set up automatically on this system (${process.platform} ${process.arch}). Choose your own Python in Settings.`);
    const feed = await getText(`${GH}/releases.atom`, signal);
    const tags = [...new Set([...feed.matchAll(/releases\/tag\/([\w.-]+)/g)].map((m) => m[1]))].slice(0, 15);
    const re = new RegExp(`cpython-${PY_MINOR.replace('.', '\\.')}\\.\\d+\\+\\d+-${t}-install_only\\.tar\\.gz`);
    for (const tag of tags) {
      let html = '';
      try { html = await getText(`${GH}/releases/expanded_assets/${tag}`, signal); } catch (e) { if (e.name === 'AbortError') throw e; continue; }
      const name = html.match(re)?.[0];
      if (name) return { tag, name, url: `${GH}/releases/download/${tag}/${name}` };
    }
    throw new Error('Could not find a Python download. Check your internet connection and try again.');
  }

  /* ---------- installing ---------- */
  const run = (cmd, args, { signal, onLine, cwd } = {}) =>
    new Promise((resolve, reject) => {
      const p = spawn(cmd, args, { cwd, windowsHide: true });
      let out = '';
      const feed = (d) => {
        out = (out + d).slice(-4000);
        for (const l of String(d).split(/\r?\n/)) if (l.trim()) onLine?.(l.trim());
      };
      p.stdout.on('data', feed);
      p.stderr.on('data', feed);
      p.on('error', reject);
      const onAbort = () => p.kill();
      signal?.addEventListener('abort', onAbort, { once: true });
      p.on('exit', (code) => {
        signal?.removeEventListener('abort', onAbort);
        if (signal?.aborted) return reject(abortError());
        code === 0 ? resolve(out) : reject(new Error(`${path.basename(cmd)} failed (exit ${code}).\n${out.trim().split('\n').slice(-6).join('\n')}`));
      });
    });

  async function install(emit, signal) {
    emit({ status: 'Looking for Python', step: 1, steps: 3 });
    const a = await findAsset(signal);
    const dir = root();
    fs.mkdirSync(dir, { recursive: true });
    const archive = path.join(dir, a.name + '.part');

    emit({ status: `Downloading Python (${a.name.match(/cpython-([\d.]+)/)[1]})`, step: 1, steps: 3 });
    const res = await fetch(a.url, { headers: UA, signal });
    if (!res.ok) throw new Error(`The Python download failed (HTTP ${res.status}).`);
    const total = +res.headers.get('content-length') || 0;
    let done = 0;
    const hash = crypto.createHash('sha256');
    const counter = async function* (src) {
      for await (const chunk of src) {
        done += chunk.length;
        hash.update(chunk);
        emit({ status: 'Downloading Python', step: 1, steps: 3, completed: done, total });
        yield chunk;
      }
    };
    await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(archive), { signal });

    // verify against the checksum file published with it, when there is one
    try {
      const sum = (await getText(a.url + '.sha256', signal)).match(/\b[a-f0-9]{64}\b/i)?.[0];
      if (sum && sum.toLowerCase() !== hash.digest('hex')) throw new Error('The Python download is corrupted (checksum mismatch). Try again.');
    } catch (e) {
      if (/checksum/.test(e.message) || e.name === 'AbortError') { fs.rmSync(archive, { force: true }); throw e; }
    }

    emit({ status: 'Unpacking Python', step: 2, steps: 3 });
    fs.rmSync(homeDir(), { recursive: true, force: true });
    const staging = path.join(dir, 'unpack');
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(staging, { recursive: true });
    await run('tar', ['-xzf', archive, '-C', staging], { signal });
    fs.renameSync(path.join(staging, 'python'), homeDir());
    fs.rmSync(staging, { recursive: true, force: true });
    fs.rmSync(archive, { force: true });

    emit({ status: 'Checking Python', step: 3, steps: 3 });
    const version = (await run(managedExe(), ['--version'])).trim().replace(/^Python /, '');
    await run(managedExe(), ['-m', 'pip', '--version']); // pip comes with it: skills use it to install their libraries
    fs.writeFileSync(infoFile(), JSON.stringify({ version, tag: a.tag, installedAt: Date.now() }));
    return status();
  }

  function remove() {
    fs.rmSync(homeDir(), { recursive: true, force: true });
    return status();
  }

  // Install a skill's libraries into its own folder (pip --target). Only prebuilt wheels: a source package would
  // run its build script, which is code from the internet running before you have seen anything. `lines` must
  // already be checked by skills.parseRequirements. `pipArgs` is for tests (a local wheel folder).
  async function installPackages(target, lines, { emit = () => {}, signal, pipArgs = [] } = {}) {
    const e = exe();
    if (!e) throw new Error('Python is not set up yet.');
    fs.rmSync(target, { recursive: true, force: true });
    fs.mkdirSync(target, { recursive: true });
    const args = ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-warn-script-location', '--only-binary=:all:', '--target', target, ...pipArgs, ...lines];
    try {
      await run(e, args, {
        signal,
        onLine: (l) => /^(Collecting|Downloading|Installing|Successfully)/.test(l) && emit({ status: l.length > 90 ? l.slice(0, 90) + '…' : l }),
      });
    } catch (err) {
      fs.rmSync(target, { recursive: true, force: true });
      throw err;
    }
  }

  return { exe, status, install, remove, setCustom, installPackages, _test: { triple, findAsset } };
};
module.exports.triple = triple;
