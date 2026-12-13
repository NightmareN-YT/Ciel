'use strict';
// Reads what the GPU-layer planner needs from a GGUF file's header: layer count, attention shape,
// and the exact size of every layer's weights (from the tensor table). Only the header is read.
const fs = require('fs');

const FIXED = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
const WANTED = /^(general\.architecture|general\.alignment)$|\.(block_count|embedding_length|context_length|full_attention_interval)$|\.attention\.(head_count|head_count_kv|key_length|value_length)$/;

class Reader {
  constructor(fd, size) { this.fd = fd; this.size = size; this.pos = 0; this.win = Buffer.alloc(0); this.start = 0; }
  need(n) {
    if (this.pos >= this.start && this.pos + n <= this.start + this.win.length) return;
    const len = Math.min(Math.max(n, 1 << 20), this.size - this.pos);
    const buf = Buffer.alloc(Math.max(len, 0));
    const got = len > 0 ? fs.readSync(this.fd, buf, 0, len, this.pos) : 0;
    this.win = buf.subarray(0, got);
    this.start = this.pos;
    if (got < n) throw new Error('GGUF header is truncated');
  }
  at() { return this.pos - this.start; }
  u8() { this.need(1); const v = this.win[this.at()]; this.pos += 1; return v; }
  i8() { this.need(1); const v = this.win.readInt8(this.at()); this.pos += 1; return v; }
  u16() { this.need(2); const v = this.win.readUInt16LE(this.at()); this.pos += 2; return v; }
  i16() { this.need(2); const v = this.win.readInt16LE(this.at()); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.win.readUInt32LE(this.at()); this.pos += 4; return v; }
  i32() { this.need(4); const v = this.win.readInt32LE(this.at()); this.pos += 4; return v; }
  f32() { this.need(4); const v = this.win.readFloatLE(this.at()); this.pos += 4; return v; }
  u64() { this.need(8); const v = Number(this.win.readBigUInt64LE(this.at())); this.pos += 8; return v; }
  i64() { this.need(8); const v = Number(this.win.readBigInt64LE(this.at())); this.pos += 8; return v; }
  f64() { this.need(8); const v = this.win.readDoubleLE(this.at()); this.pos += 8; return v; }
  str() {
    const n = this.u64();
    if (n > 1 << 26) throw new Error('GGUF string too long');
    this.need(n);
    const s = this.win.toString('utf8', this.at(), this.at() + n);
    this.pos += n;
    return s;
  }
  skipStr() { const n = this.u64(); this.pos += n; } // read the length first: `pos += u64()` would use the old pos
  skip(n) { this.pos += n; }
}

function scalar(r, t) {
  switch (t) {
    case 0: return r.u8();
    case 1: return r.i8();
    case 2: return r.u16();
    case 3: return r.i16();
    case 4: return r.u32();
    case 5: return r.i32();
    case 6: return r.f32();
    case 7: return r.u8() !== 0;
    case 8: return r.str();
    case 10: return r.u64();
    case 11: return r.i64();
    case 12: return r.f64();
    default: throw new Error('Unknown GGUF value type ' + t);
  }
}

// keep=false skips the value without decoding it (tokenizer tables are huge)
function value(r, t, keep) {
  if (t !== 9) {
    if (keep) return scalar(r, t);
    if (t === 8) r.skipStr(); else r.skip(FIXED[t] ?? 0);
    return undefined;
  }
  const et = r.u32();
  const n = r.u64();
  if (keep && FIXED[et] && et !== 7) return Array.from({ length: n }, () => scalar(r, et));
  if (FIXED[et]) r.skip(n * FIXED[et]);
  else for (let i = 0; i < n; i++) value(r, et, false);
  return undefined;
}

function readGgufInfo(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const r = new Reader(fd, size);
    r.need(24);
    if (r.win.toString('latin1', 0, 4) !== 'GGUF') throw new Error('Not a GGUF file');
    r.skip(4);
    const version = r.u32();
    if (version < 2) throw new Error('Unsupported GGUF version ' + version);
    const tensorCount = r.u64();
    const kvCount = r.u64();

    const kv = {};
    for (let i = 0; i < kvCount; i++) {
      const key = r.str();
      const t = r.u32();
      const keep = WANTED.test(key);
      const v = value(r, t, keep);
      if (keep) kv[key] = v;
    }

    const tensors = [];
    for (let i = 0; i < tensorCount; i++) {
      const name = r.str();
      const nd = r.u32();
      r.skip(8 * nd);
      r.u32(); // tensor type
      tensors.push({ name, offset: r.u64() });
    }
    const align = Number(kv['general.alignment']) || 32;
    const dataStart = Math.ceil(r.pos / align) * align;

    tensors.sort((a, b) => a.offset - b.offset);
    const arch = kv['general.architecture'];
    const layers = Number(kv[`${arch}.block_count`]) || 0;
    const blocks = new Array(layers).fill(0);
    let output = 0;
    let embed = 0;
    tensors.forEach((t, i) => {
      const bytes = (i + 1 < tensors.length ? tensors[i + 1].offset : size - dataStart) - t.offset;
      const m = t.name.match(/^blk\.(\d+)\./);
      if (m) { if (+m[1] < layers) blocks[+m[1]] += bytes; }
      else if (t.name.startsWith('output')) output += bytes;
      else if (t.name.startsWith('token_embd')) embed += bytes;
    });
    if (!output) output = embed; // tied embeddings: the output projection reuses the token matrix

    return {
      arch, layers, blocks, output, embed,
      nHead: kv[`${arch}.attention.head_count`],
      nKv: kv[`${arch}.attention.head_count_kv`] ?? kv[`${arch}.attention.head_count`],
      keyLen: kv[`${arch}.attention.key_length`],
      valLen: kv[`${arch}.attention.value_length`],
      nEmbd: kv[`${arch}.embedding_length`],
      fullAttnInterval: kv[`${arch}.full_attention_interval`],
      ctxTrain: kv[`${arch}.context_length`],
      fileSize: size,
    };
  } finally {
    fs.closeSync(fd);
  }
}

const cache = new Map(); // path -> { mtimeMs, info }
function ggufInfo(file) {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.info;
  const info = readGgufInfo(file);
  cache.set(file, { mtimeMs: st.mtimeMs, info });
  return info;
}

module.exports = { readGgufInfo, ggufInfo };
