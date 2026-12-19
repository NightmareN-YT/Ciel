// Small helpers shared by the screens.
export const GB = 1073741824;
export const gb = (bytes) => (bytes / GB).toFixed(1);

// Progress { completed, total } -> whole percent, or null while the size is unknown.
export const pct = (p) => (p?.total ? Math.round((p.completed / p.total) * 100) : null);

// Calls into the engine (models, status, hardware, ...).
export const call = (name, args) => window.shell.engine(name, args);

// Run a background task (install Python, load a skill, ...) and wait for it: resolves { error } when it ends.
export const runTask = (name, args, onProgress) =>
  new Promise((resolve) => window.shell.task(name, args, (p) => { if (p.end) resolve({ error: p.error || '' }); else onProgress?.(p); }));

// Electron prefixes errors from the main process; show only the message.
export const cleanError = (e) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
