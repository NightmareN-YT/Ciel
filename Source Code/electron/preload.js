const { contextBridge, ipcRenderer } = require('electron');

let counter = 0;
const streamListeners = new Map();
const taskListeners = new Map();

ipcRenderer.on('engine:chunk', (_e, id, obj) => streamListeners.get(id)?.onChunk(obj));
ipcRenderer.on('engine:end', (_e, id, err) => {
  const l = streamListeners.get(id);
  streamListeners.delete(id);
  l?.onEnd(err || null);
});
ipcRenderer.on('task:event', (_e, id, payload) => taskListeners.get(id)?.onEvent(payload));
ipcRenderer.on('task:end', (_e, id, err) => {
  const l = taskListeners.get(id);
  taskListeners.delete(id);
  l?.onEnd(err || null);
});

contextBridge.exposeInMainWorld('shell', {
  // saved settings and chats
  get: (key) => ipcRenderer.invoke('store:get', key),
  set: (key, value) => ipcRenderer.invoke('store:set', key, value),

  // engine: quick calls (models, status, load/unload, hardware, ...)
  engine: (name, args) => ipcRenderer.invoke('engine:call', name, args),
  json: (method, path, body) => ipcRenderer.invoke('engine:json', method, path, body),

  // streaming chat: { done: Promise<string|null>, abort() }
  stream: (path, body, onChunk) => {
    const id = ++counter;
    const done = new Promise((resolve) => {
      streamListeners.set(id, { onChunk: onChunk || (() => {}), onEnd: resolve });
    });
    ipcRenderer.send('engine:stream', id, path, body);
    return { done, abort: () => ipcRenderer.send('engine:abort', id) };
  },

  // long-running work with progress (install, download, setup): { done, abort() }
  task: (name, args, onEvent) => {
    const id = ++counter;
    const done = new Promise((resolve) => {
      taskListeners.set(id, { onEvent: onEvent || (() => {}), onEnd: resolve });
    });
    ipcRenderer.send('task:start', id, name, args);
    return { done, abort: () => ipcRenderer.send('task:abort', id) };
  },

  stats: () => ipcRenderer.invoke('sys:stats'),
  extract: (name, bytes) => ipcRenderer.invoke('file:extract', name, bytes),
  saveFile: (name, content) => ipcRenderer.invoke('file:save', name, content),
});
