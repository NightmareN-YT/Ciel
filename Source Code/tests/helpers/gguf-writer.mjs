// Builds a small but valid GGUF (v3) file for tests: metadata (including big tokenizer arrays that
// must be skipped) and a tensor table, with a sparse data section.
import fs from 'node:fs';

const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const i32 = (n) => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const str = (s) => Buffer.concat([u64(Buffer.byteLength(s)), Buffer.from(s)]);

export function writeGguf(file, o = {}) {
  const {
    arch = 'qwen3', ctxTrain = 0, layers = 4, layerBytes = 128, outputBytes = 64, embedBytes = 96,
    nHead = 8, nKv = 2, keyLen = 64, embedLen = 512, alignment = 32, fullAttnInterval, tokens = 3000,
  } = o;

  const kvs = [];
  const add = (key, type, val) => kvs.push(Buffer.concat([str(key), u32(type), val]));
  add('general.architecture', 8, str(arch));
  add('general.name', 8, str('Test model'));
  add('general.alignment', 4, u32(alignment));
  add(`${arch}.block_count`, 4, u32(layers));
  add(`${arch}.embedding_length`, 4, u32(embedLen));
  add(`${arch}.attention.head_count`, 4, u32(nHead));
  if (Array.isArray(nKv)) add(`${arch}.attention.head_count_kv`, 9, Buffer.concat([u32(4), u64(nKv.length), ...nKv.map(u32)]));
  else add(`${arch}.attention.head_count_kv`, 4, u32(nKv));
  add(`${arch}.attention.key_length`, 4, u32(keyLen));
  if (ctxTrain) add(`${arch}.context_length`, 4, u32(ctxTrain));
  if (fullAttnInterval) add(`${arch}.full_attention_interval`, 4, u32(fullAttnInterval));
  // large arrays that the reader has to skip
  add('tokenizer.ggml.tokens', 9, Buffer.concat([u32(8), u64(tokens), ...Array.from({ length: tokens }, (_, i) => str('tok' + i))]));
  add('tokenizer.ggml.token_type', 9, Buffer.concat([u32(5), u64(tokens), ...Array.from({ length: tokens }, () => i32(1))]));
  add('tokenizer.chat_template', 8, str('{{ messages }}'.repeat(50)));

  const tensors = [['token_embd.weight', embedBytes]];
  for (let i = 0; i < layers; i++) {
    tensors.push([`blk.${i}.attn_q.weight`, layerBytes / 2], [`blk.${i}.ffn_up.weight`, layerBytes / 2]);
  }
  tensors.push(['output_norm.weight', 32], ['output.weight', outputBytes - 32]);

  let off = 0;
  const infos = tensors.map(([name, bytes]) => {
    const b = Buffer.concat([str(name), u32(1), u64(bytes), u32(0), u64(off)]);
    off += bytes;
    return b;
  });

  const head = Buffer.concat([Buffer.from('GGUF'), u32(3), u64(tensors.length), u64(kvs.length), ...kvs, ...infos]);
  const dataStart = Math.ceil(head.length / alignment) * alignment;
  const fd = fs.openSync(file, 'w');
  fs.writeSync(fd, head);
  fs.ftruncateSync(fd, dataStart + off);
  fs.closeSync(fd);
  return { dataStart, total: dataStart + off };
}
