const { contextBridge, ipcRenderer } = require('electron');

let counter = 0;
const listeners = new Map();

ipcRenderer.on('ollama:chunk', (_e, id, obj) => listeners.get(id)?.onChunk(obj));
ipcRenderer.on('ollama:end', (_e, id, err) => {
  const l = listeners.get(id);
  listeners.delete(id);
  l?.onEnd(err || null);
});

const taskListeners = new Map();
ipcRenderer.on('task:event', (_e, id, payload) => taskListeners.get(id)?.onEvent(payload));
ipcRenderer.on('task:end', (_e, id, err) => {
  const l = taskListeners.get(id);
  taskListeners.delete(id);
  l?.onEnd(err || null);
});

contextBridge.exposeInMainWorld('shell', {
  // built-in engine
  engine: (name, args) => ipcRenderer.invoke('engine:call', name, args),
  // long-running work with progress: { done: Promise<string|null>, abort() }
  task: (name, args, onEvent) => {
    const id = ++counter;
    const done = new Promise((resolve) => {
      taskListeners.set(id, { onEvent: onEvent || (() => {}), onEnd: resolve });
    });
    ipcRenderer.send('task:start', id, name, args);
    return { done, abort: () => ipcRenderer.send('task:abort', id) };
  },
  get: (key) => ipcRenderer.invoke('store:get', key),
  set: (key, value) => ipcRenderer.invoke('store:set', key, value),
  json: (method, path, body) => ipcRenderer.invoke('ollama:json', method, path, body),
  // Returns { done: Promise<string|null>, abort() }. `done` resolves with an error message or null.
  stream: (path, body, onChunk) => {
    const id = ++counter;
    const done = new Promise((resolve) => {
      listeners.set(id, { onChunk: onChunk || (() => {}), onEnd: resolve });
    });
    ipcRenderer.send('ollama:stream', id, path, body);
    return { done, abort: () => ipcRenderer.send('ollama:abort', id) };
  },
  startOllama: () => ipcRenderer.invoke('ollama:start'),
  stats: () => ipcRenderer.invoke('sys:stats'),
  extract: (name, bytes) => ipcRenderer.invoke('file:extract', name, bytes),
  saveFile: (name, content) => ipcRenderer.invoke('file:save', name, content),
});
