'use strict';
// Your hardware: GPU, memory, disk.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

module.exports = function createSystem(env) {
  const { app, dialog, getWin, modelsDir } = env;

  // NVIDIA memory right now, in bytes ({ total, free }), or null when it can't be read.
  const gpuMemory = () =>
    new Promise((resolve) =>
      execFile(
        'nvidia-smi',
        ['--query-gpu=memory.total,memory.free', '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: 4000 },
        (err, out) => {
          if (err) return resolve(null);
          const [total, free] = out.trim().split('\n')[0].split(',').map((s) => parseFloat(s) * 1048576);
          resolve(Number.isFinite(total) && Number.isFinite(free) ? { total, free } : null);
        }
      )
    );

  // Hardware summary used by the "can it run?" check.
  async function specs() {
    const cpus = os.cpus();
    let gpu = await new Promise((resolve) =>
      execFile(
        'nvidia-smi',
        ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits'],
        { windowsHide: true, timeout: 4000 },
        (err, out) => {
          if (err) return resolve(null);
          const [name, total, driver] = out.trim().split('\n')[0].split(',').map((s) => s.trim());
          resolve({ name, vendor: 'NVIDIA', vramTotal: parseFloat(total) * 1048576, driver });
        }
      )
    );
    if (!gpu && process.platform === 'win32') {
      gpu = await new Promise((resolve) =>
        execFile(
          'powershell',
          ['-NoProfile', '-Command', '(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name'],
          { windowsHide: true, timeout: 8000 },
          (err, out) => resolve(err || !String(out).trim() ? null : { name: String(out).trim(), vendor: '', vramTotal: 0 })
        )
      );
    }
    return {
      gpu,
      ramTotal: os.totalmem(),
      ramFree: os.freemem(),
      cpuName: cpus[0]?.model?.trim() || '',
      cpuThreads: cpus.length,
      defaultModelsDir: path.join(app.getPath('userData'), 'models'),
    };
  }

  function diskFree(dir) {
    let d = dir || modelsDir();
    while (d && !fs.existsSync(d)) {
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
    try {
      const s = fs.statfsSync(d);
      return { free: s.bavail * s.bsize, total: s.blocks * s.bsize, at: d };
    } catch {
      return { free: 0, total: 0, at: d };
    }
  }

  async function pickFolder() {
    const r = await dialog.showOpenDialog(getWin(), { properties: ['openDirectory', 'createDirectory'] });
    return r.canceled ? null : r.filePaths[0];
  }

  return { gpuMemory, specs, diskFree, pickFolder };
};
