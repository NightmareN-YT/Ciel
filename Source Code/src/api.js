const J = (method, path, body) => window.shell.json(method, path, body);

export const store = {
  get: (k) => window.shell.get(k),
  set: (k, v) => window.shell.set(k, v),
};

export const api = {
  ping: async () => (await J('GET', '/api/version')).ok,
  models: async () => {
    const r = await J('GET', '/api/tags');
    return r.ok ? r.data.models || [] : [];
  },
  running: async () => {
    const r = await J('GET', '/api/ps');
    return r.ok ? r.data.models || [] : [];
  },
  show: async (name) => {
    const r = await J('POST', '/api/show', { model: name });
    return r.ok ? r.data : null;
  },
  remove: (name) => J('DELETE', '/api/delete', { model: name }),
  load: (name, keepAlive = '5m') => J('POST', '/api/generate', { model: name, keep_alive: keepAlive }),
  unload: (name) => J('POST', '/api/generate', { model: name, keep_alive: 0 }),
  pull: (name, onProgress) => window.shell.stream('/api/pull', { model: name, stream: true }, onProgress),
  create: (body, onProgress) => window.shell.stream('/api/create', { ...body, stream: true }, onProgress),
  chat: ({ onChunk, ...body }) => window.shell.stream('/api/chat', { ...body, stream: true }, onChunk),
  startOllama: () => window.shell.startOllama(),
  stats: () => window.shell.stats(),
};

export const gb = (bytes) => (bytes / 1073741824).toFixed(1);
