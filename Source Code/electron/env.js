'use strict';
// Paths and settings shared by every engine module.
const path = require('path');

module.exports = function createEnv({ app, dialog, shell, data, persist, getWin }) {
  const settings = () => data().settings || {};
  return {
    app, dialog, shell, data, persist, getWin, settings,
    root: () => path.join(app.getPath('userData'), 'engine'),
    modelsDir: () => (settings().modelsDir || '').trim() || path.join(app.getPath('userData'), 'models'),
    // The engine ships inside Ciel (resources/engine), written by scripts/fetch-engine.js.
    bundledRoot: () => (app.isPackaged ? path.join(process.resourcesPath, 'engine') : path.join(app.getAppPath(), 'engine')),
    ctxDefault: () => +settings().options?.num_ctx || 4096,
  };
};
