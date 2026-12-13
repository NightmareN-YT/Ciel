'use strict';
// Small helpers shared by the engine modules.
const fs = require('fs');
const net = require('net');
const path = require('path');
const { execFile } = require('child_process');

const GB = 1073741824;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "Qwen3.5-4B-Q4_K_M.gguf" -> "Q4_K_M"; "Qwen3.5-4B-Q4_K_M" -> "4B"
const quantOf = (f) => {
  const m = f.match(/(?:^|[-_.])((?:I?Q\d(?:_[A-Z0-9]+)*)|BF16|F16|F32)(?=[-_.]|$)/i);
  return m ? m[1].toUpperCase() : '';
};
const paramsOf = (f) => {
  const m = f.match(/(?:^|[-_.])(\d+(?:\.\d+)?[BM])(?=[-_.]|$)/i);
  return m ? m[1].toUpperCase() : '';
};
const safeSize = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
const inside = (dir, p) => { const r = path.relative(dir, p); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// Durations like "5m", "30s", 300 (seconds) or -1 (never) -> milliseconds (Infinity = never unload)
function parseKeepAlive(v) {
  if (v === undefined || v === null || v === '') return 5 * 60e3;
  if (typeof v === 'number') return v < 0 ? Infinity : v * 1000;
  const m = String(v).trim().match(/^(-?\d+(?:\.\d+)?)(ms|s|m|h)?$/);
  if (!m) return 5 * 60e3;
  const n = parseFloat(m[1]);
  if (n < 0) return Infinity;
  return n * { ms: 1, s: 1000, m: 60e3, h: 3600e3 }[m[2] || 's'];
}

function getPort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

const hasNvidia = () =>
  new Promise((resolve) =>
    execFile('nvidia-smi', ['-L'], { windowsHide: true, timeout: 4000 }, (err) => resolve(!err))
  );

module.exports = { GB, sleep, quantOf, paramsOf, safeSize, inside, parseKeepAlive, getPort, hasNvidia };
