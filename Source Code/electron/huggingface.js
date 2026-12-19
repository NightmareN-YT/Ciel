'use strict';
// Browsing and downloading models from Hugging Face.
const path = require('path');
const { UA, downloadFile } = require('./release');
const { quantOf } = require('./util');

module.exports = function createHuggingFace(env, models) {
  const { data, persist, modelsDir } = env;

  // Files of one repository (top level only).
  async function files(repo) {
    const r = await fetch(`https://huggingface.co/api/models/${repo}/tree/main`, { headers: UA });
    if (!r.ok) throw new Error(`Could not list files for ${repo} (HTTP ${r.status}).`);
    return (await r.json())
      .filter((f) => f.type === 'file' && /\.gguf$/i.test(f.path))
      .map((f) => ({
        file: f.path,
        size: f.lfs?.size ?? f.size ?? 0,
        quant: quantOf(f.path),
        mmproj: /mmproj/i.test(f.path),
        split: /-\d{5}-of-\d{5}/.test(f.path),
      }));
  }

  // Browsable list of GGUF repositories (search and sort are done by Hugging Face).
  async function list({ q = '', sort = 'downloads', limit = 100, embedding = false } = {}) {
    const sorts = ['downloads', 'likes', 'lastModified', 'trendingScore', 'createdAt'];
    const mk = (srt, expand) => {
      const p = new URLSearchParams();
      if (String(q).trim()) p.set('search', String(q).trim());
      p.set('filter', 'gguf');
      if (embedding) p.set('pipeline_tag', 'feature-extraction');
      p.set('sort', srt);
      p.set('direction', '-1');
      p.set('limit', String(Math.min(300, Math.max(10, +limit || 100))));
      const extra = expand
        ? ['downloads', 'likes', 'lastModified', 'tags', 'pipeline_tag', 'gguf'].map((f) => `&expand[]=${f}`).join('')
        : '';
      return `https://huggingface.co/api/models?${p}${extra}`;
    };
    const srt = sorts.includes(sort) ? sort : 'downloads';
    let r = null;
    // richest request first, then simpler ones if Hugging Face rejects a parameter
    for (const url of [mk(srt, true), mk(srt, false), mk('downloads', false)]) {
      r = await fetch(url, { headers: UA });
      if (r.ok) break;
    }
    if (!r.ok) throw new Error(`Hugging Face request failed (HTTP ${r.status}).`);
    return (await r.json()).map((m) => ({
      id: m.id || m.modelId,
      downloads: m.downloads || 0,
      likes: m.likes || 0,
      updated: m.lastModified || m.createdAt || '',
      tags: m.tags || [],
      pipeline: m.pipeline_tag || '',
      gguf: m.gguf ? { total: m.gguf.total, arch: m.gguf.architecture, ctx: m.gguf.context_length } : null,
    }));
  }

  // Downloads one file into the models folder and registers it. Returns the model name
  // (null for a vision file, which is attached to the repository's models instead).
  async function download({ repo, file, role }, emit, signal) {
    const dest = path.join(modelsDir(), repo.replace('/', '__'), path.basename(file));
    const url = `https://huggingface.co/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}`;
    await downloadFile(url, dest, emit, signal, `Downloading ${path.basename(file)}`);
    if (/mmproj/i.test(file)) {
      (data().engineMmproj ||= {})[repo] = dest;
      for (const m of models.registry()) if (m.repo === repo) m.mmproj = dest;
      persist();
      return null;
    }
    const entry = { name: path.basename(file, '.gguf'), path: dest, repo, source: 'download' };
    if (role === 'embedding') entry.embedding = true;
    return models.addModel(entry).name;
  }

  return { files, list, download };
};
