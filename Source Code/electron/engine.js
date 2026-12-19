'use strict';
// The built-in engine: runs llama.cpp's llama-server as a hidden child process.
// This file only wires the pieces together:
//   env.js          paths and settings          models.js       the models you have
//   runtime.js      which engine, the server    huggingface.js  browse and download
//   gguf.js/layers.js  auto GPU layers          install.js      newer engine builds
//   chat.js         chat requests               setup.js        one-click setup
//   system.js       your hardware               release.js      GitHub release finder
//   embedder.js     text -> vectors             rag.js, rag-core.js  the Library (documents + search)
//   api.js          the local OpenAI-compatible API
const fs = require('fs');
const createEnv = require('./env');
const createModels = require('./models');
const createHuggingFace = require('./huggingface');
const createSystem = require('./system');
const createRuntime = require('./runtime');
const createInstaller = require('./install');
const createChat = require('./chat');
const createEmbedder = require('./embedder');
const createRag = require('./rag');
const createApi = require('./api');
const createPyenv = require('./pyenv');
const createSkills = require('./skills');
const createTools = require('./tools');
const createSetup = require('./setup');
const { pickQuant, fitLevel, paramsFromName } = createSetup;
const { quantOf, paramsOf, parseKeepAlive } = require('./util');

module.exports = function createEngine(deps) {
  const env = createEnv(deps);
  const models = createModels(env);
  const system = createSystem(env);
  const hf = createHuggingFace(env, models);
  const runtime = createRuntime(env, models, system);
  const installer = createInstaller(env, runtime);
  const setupApi = createSetup(env, { models, hf, runtime, installer, system });
  const { chat } = createChat(env, runtime);
  const embedder = createEmbedder(env, models, runtime);
  const rag = createRag(env, { models, hf, embedder });
  const api = createApi(env, { models, runtime, rag, embedder });
  const pyenv = createPyenv(env);
  const skills = createSkills(env);
  const tools = createTools(env, { rag, skills, pyenv });

  async function removeModel(args) {
    if (runtime.current()?.name === args.name) await runtime.stop();
    if (embedder.running() === args.name) await embedder.stop();
    return models.removeModel(args);
  }

  // Quick requests from the chat screen. Paths are internal names, not a public API.
  async function json(method, p, body) {
    const ok = (d) => ({ ok: true, status: 200, data: d, error: null });
    const bad = (error, status = 400) => ({ ok: false, status, data: null, error });
    try {
      switch (p) {
        case '/version':
          return runtime.exePath() ? ok({ version: 'built-in' }) : bad('The engine is not installed.', 0);
        case '/models':
          return ok({ models: models.registry().map(models.toListItem) });
        case '/info': {
          const m = models.find(body?.model);
          if (!m) return bad('Model not found.', 404);
          return ok({
            capabilities: ['completion', ...(m.mmproj ? ['vision'] : [])],
            details: { family: 'gguf', format: 'gguf', parameter_size: paramsOf(m.name), quantization_level: quantOf(m.name) },
            parameters: `file ${m.path}${m.mmproj ? `\nvision file ${m.mmproj}` : ''}`,
          });
        }
        default:
          return bad('Unknown request.');
      }
    } catch (e) {
      return bad(String(e.message || e), 500);
    }
  }

  // Calls from the Models and Settings pages.
  async function call(name, args = {}) {
    switch (name) {
      case 'status': return runtime.status();
      case 'models': return models.listModels();
      case 'pickModels': return models.pickModels();
      case 'removeModel': return removeModel(args);
      case 'load':
        await runtime.exclusive(() => runtime.ensure(args.name, env.ctxDefault()));
        runtime.scheduleIdle(env.settings().keepAlive);
        return runtime.status();
      case 'unload': await runtime.exclusive(() => runtime.stop()); return true;
      case 'useBundled':
        await runtime.stop();
        fs.rmSync(env.root(), { recursive: true, force: true }); // drop the downloaded update
        env.data().engineFailed = [];
        env.persist();
        return runtime.status();
      case 'hfFiles': return hf.files(args.repo);
      case 'hfList': return hf.list(args);
      case 'specs': return system.specs();
      case 'diskFree': return system.diskFree(args.dir);
      case 'pickFolder': return system.pickFolder();
      case 'openModelsDir':
        fs.mkdirSync(env.modelsDir(), { recursive: true });
        await env.shell.openPath(env.modelsDir());
        return true;
      // the Library
      case 'ragList': return rag.list();
      case 'ragCreate': return rag.create(args.name);
      case 'ragRename': return rag.rename(args);
      case 'ragRemove': return rag.remove(args);
      case 'ragDocs': return rag.docs(args);
      case 'ragRemoveDoc': return rag.removeDoc(args);
      case 'ragPickFiles': return rag.pickFiles();
      case 'ragStatus': return rag.status();
      case 'ragSetEmbedModel': return rag.setEmbedModel(args);
      case 'ragSearch': return rag.search(args);
      // context size
      case 'ctxSuggest': return runtime.ctxSuggest(args.name);
      // tools, the chat workspace and Python
      case 'toolDescribe': return tools.describe();
      case 'toolRun': return tools.run(args);
      case 'toolCancel': return tools.cancel(args);
      case 'wsSave': return tools.save(args);
      case 'wsOpen': return tools.open(args);
      case 'wsShow': return tools.show(args);
      case 'wsThumb': return tools.thumb(args);
      case 'wsSaveAs': return tools.saveAs(args);
      case 'wsRemove': return tools.removeWorkspace(args);
      case 'wsFolder': return tools.folder(args);
      case 'pyStatus': return pyenv.status();
      case 'pySetCustom': return pyenv.setCustom(args.path);
      case 'pyRemove': return pyenv.remove();
      // skills
      case 'skillList': return skills.list();
      case 'skillRaw': return skills.raw(args);
      case 'skillUnload': return skills.unload(args);
      case 'wsAll': return tools.listAll();
      case 'wsDelete': return tools.deleteFile(args);
      case 'wsStat': return tools.stat(args);
      case 'skillCreate': return skills.create(args);
      case 'skillSave': return skills.save(args);
      case 'skillRemove': return skills.remove(args);
      case 'skillImport': return skills.importFrom(args);
      case 'skillPickZip': {
        const r = await env.dialog.showOpenDialog(env.getWin(), { properties: ['openFile'], filters: [{ name: 'Skill', extensions: ['zip', 'skill'] }] });
        return r.canceled ? null : r.filePaths[0];
      }
      case 'skillDirs': return skills.dirs();
      // the local API
      case 'apiStatus': return api.status();
      case 'apiSet': return api.apply(args);
      default: throw new Error('Unknown engine call: ' + name);
    }
  }

  // Long-running work with progress events (install, download, setup).
  async function task(name, args = {}, emit, signal) {
    if (name === 'install') { await installer.installEngine(args, emit, signal); return; }
    if (name === 'download') {
      const model = await hf.download(args, emit, signal);
      if (args.role === 'embedding') rag.noteEmbedModel(model); // the first embedding model you get becomes the one Library uses
      return;
    }
    if (name === 'skill-load') { emit({ status: 'Starting' }); emit({ result: await skills.activate(args.name, { emit, signal, pyenv }) }); return; }
    if (name === 'py-install') { emit({ result: await pyenv.install(emit, signal) }); return; }
    if (name === 'rag-index') { emit({ result: await rag.indexPaths(args, emit, signal) }); return; }
    if (name === 'rag-reindex') { emit({ result: await rag.reindex(args, emit, signal) }); return; }
    if (name === 'setup') return setupApi.setup(args, emit, signal);
    throw new Error('Unknown task: ' + name);
  }

  return {
    json, chat, call, task, exePath: runtime.exePath,
    startApi: () => api.start(),
    shutdown() { api.shutdown(); embedder.shutdown(); runtime.shutdown(); },
    _test: {
      rag, embedder, api, models, rt: runtime, tools, skills, pyenv,
      parseKeepAlive, quantOf, paramsOf, resolveEngine: runtime.resolveEngine, gpuPlan: runtime.gpuPlan,
      pickQuant, fitLevel, paramsFromName,
    },
  };
};
