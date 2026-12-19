'use strict';
// Skills: folders with a SKILL.md (name + description + instructions) and optional scripts and reference files,
// in the open Agent Skills format, so skills written for other agents work here too.
//
// Skills start unloaded: the model only hears their names. Loading one (you, or the model asking and you approving)
// installs the libraries it lists in requirements.txt, into a folder of its own, and from then on the model gets its
// full instructions with load_skill; scripts and references are read or run only when needed.
//   built-in skills   <app>/skills/            ship with Ciel, read-only
//   your skills       <app data>/skills/       imported or created; a skill here replaces a built-in one with the same name
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const AdmZip = require('adm-zip');

const NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// One package per line: a name, optional [extras], optional version limits. No options, URLs or files: nothing in a
// requirements.txt can point pip somewhere else or run a command.
const REQ_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9,._-]+\])?\s*(((==|>=|<=|~=|!=|<|>)\s*[A-Za-z0-9.*+!_-]+)\s*,?\s*)*(;\s*[A-Za-z0-9_.'" =<>!]+)?$/;

// requirements.txt text -> ['pandas>=2', ...] or throws
function parseRequirements(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\s+#.*$/, '').trim();
    if (!line || line.startsWith('#')) continue;
    if (!REQ_RE.test(line) || /(^|[\s;])(-|--)|:\/\/|@|\.\.|\\|\//.test(line)) throw new Error(`requirements.txt has a line that is not allowed: "${line.slice(0, 60)}". Only plain package names with version limits are accepted.`);
    out.push(line);
  }
  if (out.length > 30) throw new Error('requirements.txt lists too many packages (the limit is 30).');
  return out;
}
const MAX_BODY = 24000;
const MAX_INDEX = 4000;

// SKILL.md text -> { meta, body } or throws a readable error
function parseSkill(text) {
  const m = String(text).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n([\s\S]*))?$/);
  if (!m) throw new Error('SKILL.md must start with a "---" block containing name and description.');
  let meta;
  try {
    meta = yaml.load(m[1]);
  } catch (e) {
    // A very common slip: a colon inside the description ("Does X: a, b and c"), which YAML needs quoted.
    // If the header is just simple "key: value" lines, read it that way instead of refusing the skill.
    const lenient = {};
    for (const line of m[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z][\w-]*):[ \t]*(.*)$/);
      if (kv) lenient[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, '$2');
    }
    if (!lenient.name || !lenient.description) throw new Error(`The header of SKILL.md is not valid YAML: ${String(e.message).split('\n')[0]}`);
    meta = lenient;
  }
  if (!meta || typeof meta !== 'object') throw new Error('The header of SKILL.md is empty.');
  const name = String(meta.name ?? '').trim();
  const description = String(meta.description ?? '').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('The skill needs a "name".');
  if (name.length > 64 || !NAME_RE.test(name)) throw new Error('The name may only use lowercase letters, numbers and single hyphens (at most 64 characters).');
  if (!description) throw new Error('The skill needs a "description" saying what it does and when to use it.');
  if (description.length > 1024) throw new Error('The description is longer than 1024 characters.');
  return { meta: { ...meta, name, description }, body: (m[2] || '').trim() };
}

module.exports = function createSkills(env) {
  const { app, data, persist } = env;
  const builtinDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'skills') : path.join(app.getAppPath(), 'skills'));
  const userDir = () => path.join(app.getPath('userData'), 'skills');
  const loadedNames = () => data().skills?.loaded || [];
  const pkgDir = (name) => path.join(app.getPath('userData'), 'runtime', 'skill-packages', name);
  const stamp = (reqs) => reqs.join('\n');
  const installedOk = (name, reqs) => {
    if (!reqs.length) return true;
    try { return fs.readFileSync(path.join(pkgDir(name), '.ciel-installed'), 'utf8') === stamp(reqs); } catch { return false; }
  };

  function readDir(dir, source) {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch {}
    return names.map((folder) => {
      const skillDir = path.join(dir, folder);
      try {
        const { meta } = parseSkill(fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8'));
        if (meta.name !== folder) throw new Error(`The name "${meta.name}" must match the folder name "${folder}".`);
        let requirements = [];
        try { requirements = parseRequirements(fs.readFileSync(path.join(skillDir, 'requirements.txt'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        return { name: meta.name, description: meta.description, license: meta.license || '', source, dir: skillDir, requirements };
      } catch (e) {
        const msg = e.code === 'ENOENT' ? 'There is no SKILL.md in this folder.' : e.message;
        return { name: folder, description: '', source, dir: skillDir, error: msg };
      }
    });
  }

  // all skills; one of yours replaces a built-in one with the same name
  function all() {
    const map = new Map();
    for (const s of readDir(builtinDir(), 'builtin')) map.set(s.name, s);
    for (const s of readDir(userDir(), 'user')) map.set(s.name, s);
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  // loaded = turned on (and its libraries installed); the rest are available to load
  const list = () => all().map((s) => ({ ...s, loaded: !s.error && loadedNames().includes(s.name) && installedOk(s.name, s.requirements || []) }));
  const usable = () => list().filter((s) => s.loaded);
  const find = (name) => list().find((s) => s.name === String(name || '').trim().toLowerCase() && !s.error);
  const get = (name) => usable().find((s) => s.name === String(name || '').trim().toLowerCase());

  // the part of the system prompt that tells the model which skills exist
  function index() {
    const skills = list().filter((s) => !s.error);
    if (!skills.length) return '';
    const cut = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
    const loaded = skills.filter((s) => s.loaded);
    const rest = skills.filter((s) => !s.loaded);
    let out = 'You have skills: ready-made instructions for kinds of tasks. When a request matches one, call load_skill with its name FIRST and follow what it says, instead of improvising.';
    if (loaded.length) out += '\nLoaded skills:\n' + loaded.map((s) => `- ${s.name}: ${cut(s.description, 300)}`).join('\n');
    if (rest.length) {
      out += '\nSkills not loaded yet (calling load_skill asks the user for permission and installs what the skill needs):\n' + rest.map((s) => `- ${s.name}: ${cut(s.description, 90)}`).join('\n');
    }
    return out.length > MAX_INDEX + 1500 ? out.slice(0, MAX_INDEX + 1500) : out;
  }

  function filesOf(dir) {
    const out = [];
    const walk = (d, depth) => {
      if (depth > 3 || out.length >= 60) return;
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else if (e.name !== 'SKILL.md' || d !== dir) out.push(path.relative(dir, p).split(path.sep).join('/'));
      }
    };
    try { walk(dir, 0); } catch {}
    return out;
  }

  function load(name) {
    const s = get(name);
    if (!s) {
      const known = find(name);
      if (known) throw Object.assign(new Error(`The skill "${known.name}" is not loaded yet.`), { code: 'not_loaded' });
      const names = list().filter((x) => !x.error).map((x) => x.name).join(', ') || 'none';
      throw new Error(`There is no skill called "${name}". Available: ${names}.`);
    }
    const { body } = parseSkill(fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8'));
    return { name: s.name, body: body.length > MAX_BODY ? body.slice(0, MAX_BODY) + '\n…(shortened)' : body, files: filesOf(s.dir).map((f) => `skills/${s.name}/${f}`) };
  }

  // "skills/<name>/<file>" -> the real path, for reading and running only
  function resolve(virtual) {
    const parts = String(virtual).replace(/\\/g, '/').split('/').filter(Boolean);
    if (parts[0] !== 'skills') return null;
    if (parts.length === 1) return userDir();
    const s = usable().find((x) => x.name === parts[1]);
    if (!s) {
      throw new Error(find(parts[1]) ? `The skill "${parts[1]}" is not loaded yet. Call load_skill with its name first.` : `There is no skill called "${parts[1]}".`);
    }
    const abs = path.resolve(s.dir, ...parts.slice(2));
    const rel = path.relative(s.dir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('That path is outside the skill.');
    return abs;
  }

  /* ---------- loading and unloading ---------- */
  const setLoaded = (name, on) => {
    const set = new Set(loadedNames());
    if (on) set.add(name); else set.delete(name);
    data().skills = { ...(data().skills || {}), loaded: [...set] };
    persist();
  };

  // Install what the skill needs, then turn it on. `pyenv` is passed in (it needs Python to exist).
  async function activate(name, { emit = () => {}, signal, pyenv, pipArgs } = {}) {
    const s = find(name);
    if (!s) throw new Error(`There is no skill called "${name}".`);
    const reqs = s.requirements || [];
    if (reqs.length && !installedOk(s.name, reqs)) {
      if (!pyenv?.exe()) throw Object.assign(new Error('Python is not set up yet.'), { code: 'no_python' });
      emit({ status: `Installing ${reqs.length} package${reqs.length > 1 ? 's' : ''} for ${s.name}` });
      await pyenv.installPackages(pkgDir(s.name), reqs, { emit, signal, pipArgs });
      fs.writeFileSync(path.join(pkgDir(s.name), '.ciel-installed'), stamp(reqs));
    }
    setLoaded(s.name, true);
    return list();
  }

  // Turn a skill off and delete the libraries it installed.
  function unload({ name }) {
    setLoaded(name, false);
    fs.rmSync(pkgDir(name), { recursive: true, force: true });
    return list();
  }
  const isLoaded = (name) => !!get(name);
  const needsPython = (name) => !!(find(name)?.requirements?.length);
  // folders of installed libraries, for PYTHONPATH: one skill's, or all loaded ones'
  const packagePaths = (only) => (only ? [only] : usable().map((s) => s.name)).filter((n) => (find(n)?.requirements || []).length).map(pkgDir);

  function raw({ name }) {
    const s = all().find((x) => x.name === name);
    if (!s) throw new Error('Skill not found.');
    let text = '';
    try { text = fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8'); } catch {}
    return { name: s.name, source: s.source, dir: s.dir, text, files: filesOf(s.dir), error: s.error || '', requirements: s.requirements || [] };
  }

  const TEMPLATE = (name, description) =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nWrite the instructions the model should follow here: the steps, the rules, examples, and which scripts to run.\n`;

  function create({ name, description }) {
    const n = String(name || '').trim().toLowerCase();
    if (!NAME_RE.test(n) || n.length > 64) throw new Error('Use lowercase letters, numbers and hyphens for the name, for example "meeting-notes".');
    if (readDir(userDir(), 'user').some((s) => s.name === n)) throw new Error('You already have a skill with that name.');
    const dir = path.join(userDir(), n);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), TEMPLATE(n, String(description || 'Describe what this skill does and when to use it.').replace(/\n/g, ' ')));
    setLoaded(n, true); // you made it yourself: no libraries to install, so it is ready
    return raw({ name: n });
  }

  // saving edits to one of your skills (a built-in one is copied to yours first, so it can be changed)
  function save({ name, text }) {
    const { meta } = parseSkill(text);
    if (meta.name !== name) throw new Error('Keep the name the same as the folder name. To rename a skill, create a new one.');
    const dir = path.join(userDir(), name);
    const builtin = path.join(builtinDir(), name);
    if (!fs.existsSync(dir) && fs.existsSync(builtin)) fs.cpSync(builtin, dir, { recursive: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), text);
    return raw({ name });
  }

  function remove({ name }) {
    const dir = path.join(userDir(), name);
    if (!NAME_RE.test(name) || !fs.existsSync(dir)) throw new Error('Only skills you added can be removed.');
    fs.rmSync(dir, { recursive: true, force: true });
    if (!all().some((s) => s.name === name)) { setLoaded(name, false); fs.rmSync(pkgDir(name), { recursive: true, force: true }); }
    return list();
  }

  // copy a skill folder in after checking it; refuses anything that is not a valid skill
  function installFolder(src) {
    const { meta } = parseSkill(fs.readFileSync(path.join(src, 'SKILL.md'), 'utf8'));
    let reqs = [];
    try { reqs = parseRequirements(fs.readFileSync(path.join(src, 'requirements.txt'), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    const dest = path.join(userDir(), meta.name);
    fs.mkdirSync(userDir(), { recursive: true });
    fs.rmSync(dest, { recursive: true, force: true });
    fs.cpSync(src, dest, { recursive: true, filter: (s) => !path.basename(s).startsWith('.') });
    fs.rmSync(pkgDir(meta.name), { recursive: true, force: true }); // a new version: its libraries are installed again
    setLoaded(meta.name, reqs.length === 0); // ready at once when it needs nothing; otherwise you approve the install
    return meta.name;
  }

  // a folder, or a .zip with the skill at its top or inside a single folder
  function importFrom({ path: p }) {
    const src = String(p || '');
    if (!fs.existsSync(src)) throw new Error('That path does not exist.');
    let name;
    if (fs.statSync(src).isDirectory()) {
      if (!fs.existsSync(path.join(src, 'SKILL.md'))) throw new Error('There is no SKILL.md in that folder.');
      name = installFolder(src);
    } else if (/\.(zip|skill)$/i.test(src)) {
      const zip = new AdmZip(src);
      const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'ciel-skill-'));
      try {
        for (const e of zip.getEntries()) {
          const target = path.resolve(tmp, e.entryName);
          const rel = path.relative(tmp, target);
          if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('The zip file contains an unsafe path.');
          if (e.isDirectory) { fs.mkdirSync(target, { recursive: true }); continue; }
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, e.getData());
        }
        let top = tmp;
        if (!fs.existsSync(path.join(top, 'SKILL.md'))) {
          const dirs = fs.readdirSync(tmp, { withFileTypes: true }).filter((d) => d.isDirectory());
          if (dirs.length === 1 && fs.existsSync(path.join(tmp, dirs[0].name, 'SKILL.md'))) top = path.join(tmp, dirs[0].name);
          else throw new Error('There is no SKILL.md in that zip file.');
        }
        name = installFolder(top);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    } else {
      throw new Error('Choose a skill folder or a .zip file.');
    }
    return { name, skills: list() };
  }

  return { list, usable, get, find, index, load, resolve, activate, unload, isLoaded, needsPython, packagePaths, setLoaded, raw, create, save, remove, importFrom, installFolder, dirs: () => ({ builtin: builtinDir(), user: userDir() }), parseSkill };
};
module.exports.parseSkill = parseSkill;
module.exports.parseRequirements = parseRequirements;
