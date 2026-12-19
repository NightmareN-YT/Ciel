'use strict';
// The list of models you have (files on disk) and how they are added and removed.
const fs = require('fs');
const path = require('path');
const { quantOf, paramsOf, safeSize, inside } = require('./util');
const { looksEmbedding } = require('./rag-core');
const { ggufInfo } = require('./gguf');

module.exports = function createModels(env) {
  const { data, persist, getWin, dialog, modelsDir } = env;
  const registry = () => (data().engineModels ||= []);

  function addModel(e) {
    const list = registry();
    const existing = list.find((m) => m.path === e.path);
    if (existing) {
      for (const k of ['mmproj', 'repo']) if (e[k] && !existing[k]) existing[k] = e[k];
      persist();
      return existing;
    }
    let name = e.name;
    let i = 2;
    while (list.some((m) => m.name === name)) name = `${e.name} (${i++})`;
    const entry = { ...e, name, size: safeSize(e.path), added: Date.now() };
    if (typeof entry.embedding !== 'boolean') {
      let arch = '';
      try { arch = ggufInfo(e.path).arch || ''; } catch {}
      entry.embedding = looksEmbedding(name, arch);
    }
    const mm = e.repo && data().engineMmproj?.[e.repo];
    if (!entry.mmproj && mm && fs.existsSync(mm)) entry.mmproj = mm;
    list.push(entry);
    persist();
    return entry;
  }

  const find = (name) => registry().find((m) => m.name === name);

  // everything the Models page shows
  const listModels = () =>
    registry().map((m) => ({
      ...m,
      quant: quantOf(m.name),
      params: paramsOf(m.name),
      embedding: !!m.embedding,
      managed: inside(modelsDir(), m.path),
      missing: !fs.existsSync(m.path),
    }));

  // the short form the chat screen needs
  const toListItem = (m) => ({
    name: m.name,
    embedding: !!m.embedding,
    size: m.size || safeSize(m.path),
    details: { family: 'gguf', format: 'gguf', parameter_size: paramsOf(m.name), quantization_level: quantOf(m.name) },
  });

  function removeModel({ name, deleteFile }) {
    const list = registry();
    const m = list.find((x) => x.name === name);
    if (!m) return false;
    data().engineModels = list.filter((x) => x !== m);
    if (deleteFile && inside(modelsDir(), m.path)) {
      try { fs.unlinkSync(m.path); } catch {}
      if (m.mmproj && inside(modelsDir(), m.mmproj) && !data().engineModels.some((x) => x.mmproj === m.mmproj)) {
        try { fs.unlinkSync(m.mmproj); } catch {}
      }
    }
    persist();
    return true;
  }

  async function pickModels() {
    const r = await dialog.showOpenDialog(getWin(), {
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'GGUF models', extensions: ['gguf'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled) return [];
    return r.filePaths.map((p) => addModel({ name: path.basename(p, '.gguf'), path: p, source: 'file' }).name);
  }

  return { registry, find, addModel, listModels, toListItem, removeModel, pickModels };
};
