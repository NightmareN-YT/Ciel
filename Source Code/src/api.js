const J = (method, path, body) => window.shell.json(method, path, body);

export const store = {
  get: (k) => window.shell.get(k),
  set: (k, v) => window.shell.set(k, v),
};

export const api = {
  ping: async () => (await J('GET', '/version')).ok, // is the engine installed?
  models: async () => {
    const r = await J('GET', '/models');
    return r.ok ? r.data.models || [] : [];
  },
  running: async () => {
    const r = await J('GET', '/running');
    return r.ok ? r.data.models || [] : [];
  },
  show: async (name) => {
    const r = await J('POST', '/info', { model: name });
    return r.ok ? r.data : null;
  },
  remove: (name) => J('POST', '/remove', { model: name }),
  load: (name, keepAlive = '5m') => J('POST', '/load', { model: name, keepAlive }),
  unload: () => J('POST', '/unload', {}),
  chat: ({ onChunk, ...body }) => window.shell.stream('/chat', body, onChunk),
  stats: () => window.shell.stats(),
};

export const gb = (bytes) => (bytes / 1073741824).toFixed(1);
