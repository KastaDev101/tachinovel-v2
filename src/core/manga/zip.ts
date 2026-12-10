/**
 * A small ZIP reader with a raw-DEFLATE decoder (RFC 1951), for Aidoku source packages (.aix) in the core context,
 * which has no zlib, DecompressionStream or Node. Written from the RFCs/APPNOTE; stored (0) and deflated (8) entries
 * only, no ZIP64, no encryption. Limits keep a hostile file from eating memory.
 */
import { utf8Decode } from '../media/host.ts';

export class ZipError extends Error {
  readonly code = 'BAD_ARCHIVE';
}

export const MAX_ENTRY_BYTES = 32 * 1024 * 1024;

// ---- inflate ----

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

/** Canonical Huffman table: counts per length and symbols sorted by code. */
interface Huffman {
  counts: Uint16Array;
  symbols: Uint16Array;
}

function huffman(lengths: ArrayLike<number>, n: number): Huffman {
  const counts = new Uint16Array(16);
  for (let i = 0; i < n; i++) {
    const l = lengths[i] ?? 0;
    counts[l] = counts[l]! + 1;
  }
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1]! + counts[i - 1]!;
  const symbols = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    const l = lengths[i] ?? 0;
    if (l) {
      symbols[offs[l]!] = i;
      offs[l] = offs[l]! + 1;
    }
  }
  return { counts, symbols };
}

class Bits {
  pos = 0;
  private bit = 0;
  private cnt = 0;
  private readonly src: Uint8Array;

  constructor(src: Uint8Array) {
    this.src = src;
  }

  need(n: number): number {
    while (this.cnt < n) {
      if (this.pos >= this.src.length) throw new ZipError('The archive ends early');
      this.bit |= this.src[this.pos++]! << this.cnt;
      this.cnt += 8;
    }
    const v = this.bit & ((1 << n) - 1);
    this.bit >>>= n;
    this.cnt -= n;
    return v;
  }

  align(): void {
    this.bit = 0;
    this.cnt = 0;
  }

  decode(h: Huffman): number {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= this.need(1);
      const count = h.counts[len]!;
      if (code - count < first) return h.symbols[index + (code - first)]!;
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new ZipError('Bad Huffman code in the archive');
  }
}

let fixed: { lit: Huffman; dist: Huffman } | null = null;
function fixedTables(): { lit: Huffman; dist: Huffman } {
  if (!fixed) {
    const l = new Uint8Array(288);
    l.fill(8, 0, 144);
    l.fill(9, 144, 256);
    l.fill(7, 256, 280);
    l.fill(8, 280, 288);
    fixed = { lit: huffman(l, 288), dist: huffman(new Uint8Array(30).fill(5), 30) };
  }
  return fixed;
}

/** Raw DEFLATE → bytes. `expected` (the ZIP's uncompressed size) presizes the output and caps it. */
export function inflateRaw(src: Uint8Array, expected?: number, max = MAX_ENTRY_BYTES): Uint8Array {
  let out = new Uint8Array(Math.min(max, expected ?? src.length * 4 + 1024));
  let o = 0;
  const grow = (need: number): void => {
    if (o + need <= out.length) return;
    if (o + need > max) throw new ZipError('An archive entry is too big');
    const next = new Uint8Array(Math.min(max, Math.max(out.length * 2, o + need)));
    next.set(out.subarray(0, o));
    out = next;
  };
  const b = new Bits(src);
  let last = 0;
  while (!last) {
    last = b.need(1);
    const type = b.need(2);
    if (type === 0) {
      b.align();
      const p = b.pos;
      if (p + 4 > src.length) throw new ZipError('The archive ends early');
      const len = src[p]! | (src[p + 1]! << 8);
      const nlen = src[p + 2]! | (src[p + 3]! << 8);
      if ((len ^ 0xffff) !== nlen) throw new ZipError('Bad stored block in the archive');
      if (p + 4 + len > src.length) throw new ZipError('The archive ends early');
      grow(len);
      out.set(src.subarray(p + 4, p + 4 + len), o);
      o += len;
      b.pos = p + 4 + len;
      continue;
    }
    let lit: Huffman;
    let dist: Huffman;
    if (type === 1) ({ lit, dist } = fixedTables());
    else if (type === 2) {
      const hlit = b.need(5) + 257;
      const hdist = b.need(5) + 1;
      const hclen = b.need(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]!] = b.need(3);
      const clh = huffman(cl, 19);
      const lens = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist; ) {
        const sym = b.decode(clh);
        if (sym < 16) lens[i++] = sym;
        else {
          let rep: number;
          let val = 0;
          if (sym === 16) {
            if (i === 0) throw new ZipError('Bad code lengths in the archive');
            val = lens[i - 1]!;
            rep = 3 + b.need(2);
          } else if (sym === 17) rep = 3 + b.need(3);
          else rep = 11 + b.need(7);
          if (i + rep > hlit + hdist) throw new ZipError('Bad code lengths in the archive');
          lens.fill(val, i, i + rep);
          i += rep;
        }
      }
      lit = huffman(lens.subarray(0, hlit), hlit);
      dist = huffman(lens.subarray(hlit), hdist);
    } else throw new ZipError('Bad block type in the archive');
    for (;;) {
      const sym = b.decode(lit);
      if (sym < 256) {
        grow(1);
        out[o++] = sym;
      } else if (sym === 256) break;
      else {
        const li = sym - 257;
        if (li >= 29) throw new ZipError('Bad length code in the archive');
        const len = LEN_BASE[li]! + b.need(LEN_EXTRA[li]!);
        const di = b.decode(dist);
        if (di >= 30) throw new ZipError('Bad distance code in the archive');
        const d = DIST_BASE[di]! + b.need(DIST_EXTRA[di]!);
        if (d > o) throw new ZipError('Bad distance in the archive');
        grow(len);
        for (let k = 0; k < len; k++, o++) out[o] = out[o - d]!;
      }
    }
  }
  return out.subarray(0, o);
}

// ---- zip ----

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  offset: number;
}

const u16 = (b: Uint8Array, p: number): number => b[p]! | (b[p + 1]! << 8);
const u32 = (b: Uint8Array, p: number): number => (b[p]! | (b[p + 1]! << 8) | (b[p + 2]! << 16) | (b[p + 3]! << 24)) >>> 0;


/** The central directory's entries (files only). */
export function zipEntries(zip: Uint8Array): ZipEntry[] {
  let eocd = -1;
  for (let p = zip.length - 22; p >= Math.max(0, zip.length - 22 - 65_535); p--) {
    if (u32(zip, p) === 0x06054b50) {
      eocd = p;
      break;
    }
  }
  if (eocd < 0) throw new ZipError('Not a zip file');
  const count = u16(zip, eocd + 10);
  let p = u32(zip, eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (p + 46 > zip.length || u32(zip, p) !== 0x02014b50) throw new ZipError('Bad zip directory');
    const method = u16(zip, p + 10);
    const compressedSize = u32(zip, p + 20);
    const size = u32(zip, p + 24);
    const nameLen = u16(zip, p + 28);
    const extraLen = u16(zip, p + 30);
    const commentLen = u16(zip, p + 32);
    const offset = u32(zip, p + 42);
    const name = utf8Decode(zip.subarray(p + 46, p + 46 + nameLen));
    if (!name.endsWith('/')) out.push({ name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** One entry's bytes. */
export function zipRead(zip: Uint8Array, e: ZipEntry): Uint8Array {
  if (e.size > MAX_ENTRY_BYTES) throw new ZipError(`${e.name} is too big`);
  const p = e.offset;
  if (p + 30 > zip.length || u32(zip, p) !== 0x04034b50) throw new ZipError('Bad zip entry');
  const start = p + 30 + u16(zip, p + 26) + u16(zip, p + 28);
  const data = zip.subarray(start, start + e.compressedSize);
  if (e.method === 0) return data;
  if (e.method === 8) return inflateRaw(data, e.size);
  throw new ZipError(`${e.name}: compression method ${e.method} is not supported`);
}

/** Every file of a zip by name (each at most MAX_ENTRY_BYTES; at most `maxFiles`). */
export function unzip(zip: Uint8Array, maxFiles = 64): Map<string, Uint8Array> {
  const entries = zipEntries(zip);
  if (entries.length > maxFiles) throw new ZipError('The archive has too many files');
  return new Map(entries.map((e) => [e.name, zipRead(zip, e)]));
}
