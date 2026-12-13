'use strict';
// The built-in engine: runs llama.cpp's llama-server as a hidden child process.
// This file only wires the pieces together:
//   env.js          paths and settings          models.js       the models you have
//   runtime.js      which engine, the server    huggingface.js  browse and download
//   gguf.js/layers.js  auto GPU layers          install.js      newer engine builds
//   chat.js         chat requests               setup.js        one-click setup
//   system.js       your hardware               release.js      GitHub release finder
const fs = require('fs');
const createEnv = require('./env');
const createModels = require('./models');
const createHuggingFace = require('./huggingface');
const createSystem = require('./system');
const createRuntime = require('./runtime');
const createInstaller = require('./install');
const createChat = require('./chat');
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

  async function removeModel(args) {
    if (runtime.current()?.name === args.name) await runtime.stop();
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
        await runtime.ensure(args.name, env.ctxDefault());
        runtime.scheduleIdle(env.settings().keepAlive);
        return runtime.status();
      case 'unload': await runtime.stop(); return true;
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
      default: throw new Error('Unknown engine call: ' + name);
    }
  }

  // Long-running work with progress events (install, download, setup).
  async function task(name, args = {}, emit, signal) {
    if (name === 'install') { await installer.installEngine(args, emit, signal); return; }
    if (name === 'download') { await hf.download(args, emit, signal); return; }
    if (name === 'setup') return setupApi.setup(args, emit, signal);
    throw new Error('Unknown task: ' + name);
  }

  return {
    json, chat, call, task, shutdown: runtime.shutdown, exePath: runtime.exePath,
    _test: {
      parseKeepAlive, quantOf, paramsOf, resolveEngine: runtime.resolveEngine, gpuPlan: runtime.gpuPlan,
      pickQuant, fitLevel, paramsFromName,
    },
  };
};
