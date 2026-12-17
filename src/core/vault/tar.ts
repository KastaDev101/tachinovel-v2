/**
 * Uncompressed tar (POSIX ustar) for the home server's chapter packs (GET /v1/pack, CONTRACT.md "Fast transfer to the
 * phone"). The reader is streaming: chunks go in as they arrive (Range requests, resumable), each finished file comes
 * out with its SHA-256 computed on the way, so a pack is never held twice in memory. The writer serves the PC mock and
 * tests (tools/vault-mock.ts).
 */
import { Sha256 } from './bytes.ts';

export interface TarFile {
  name: string;
  data: Uint8Array;
  /** '' when the reader was told not to hash (the caller hashes natively: CryptoKit is far faster than JS here). */
  sha256: string;
}

const BLOCK = 512;

function readString(b: Uint8Array, at: number, len: number): string {
  let s = '';
  for (let i = at; i < at + len; i++) {
    const c = b[i]!;
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function readOctal(b: Uint8Array, at: number, len: number): number {
  const s = readString(b, at, len).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new Error('Bad tar header');
  return parseInt(s, 8);
}

function checksumOk(h: Uint8Array): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
  return sum === readOctal(h, 148, 8);
}

/**
 * Streaming ustar reader. Only regular files are returned (type '0' or NUL); directories and PAX/GNU long-name records
 * are refused (the server writes plain short names). Names are plain file names, optionally under one numbered folder
 * ("0/001.webp"); never "..".
 */
export class TarReader {
  private pending = new Uint8Array(0);
  private header: { name: string; size: number } | null = null;
  private body: Uint8Array | null = null;
  private bodyAt = 0;
  private hash: Sha256 | null = null;
  private skip = 0;
  private ended = false;
  private readonly hashing: boolean;
  readonly files: TarFile[] = [];

  constructor(opts: { hash?: boolean } = {}) {
    this.hashing = opts.hash !== false;
  }

  push(chunk: Uint8Array): void {
    if (this.ended || chunk.length === 0) return;
    let buf = chunk;
    if (this.pending.length) {
      buf = new Uint8Array(this.pending.length + chunk.length);
      buf.set(this.pending);
      buf.set(chunk, this.pending.length);
      this.pending = new Uint8Array(0);
    }
    let i = 0;
    while (i < buf.length && !this.ended) {
      if (this.skip > 0) {
        const n = Math.min(this.skip, buf.length - i);
        this.skip -= n;
        i += n;
        continue;
      }
      if (this.header && this.body) {
        const n = Math.min(this.header.size - this.bodyAt, buf.length - i);
        const part = buf.subarray(i, i + n);
        this.body.set(part, this.bodyAt);
        this.hash?.update(part);
        this.bodyAt += n;
        i += n;
        if (this.bodyAt === this.header.size) {
          this.files.push({ name: this.header.name, data: this.body, sha256: this.hash?.hex() ?? '' });
          this.skip = (BLOCK - (this.header.size % BLOCK)) % BLOCK;
          this.header = null;
          this.body = null;
          this.hash = null;
        }
        continue;
      }
      if (buf.length - i < BLOCK) {
        this.pending = buf.slice(i);
        return;
      }
      const h = buf.subarray(i, i + BLOCK);
      i += BLOCK;
      if (h.every((x) => x === 0)) {
        this.ended = true;
        return;
      }
      if (!checksumOk(h)) throw new Error('Bad tar header');
      const type = h[156]!;
      if (type !== 0 && type !== 48) throw new Error('Unsupported tar entry');
      const prefix = readString(h, 345, 155);
      const name = (prefix ? `${prefix}/` : '') + readString(h, 0, 100);
      // The server names a pack's files "<index of the item>/<file>" (one folder level, digits only).
      if (!/^(?:\d{1,4}\/)?[A-Za-z0-9._-]{1,120}$/.test(name) || /(?:^|\/)\.\.?$/.test(name)) throw new Error('Unsafe name in pack');
      const size = readOctal(h, 124, 12);
      if (size > 64 * 1024 * 1024) throw new Error('Pack file too big');
      this.header = { name, size };
      this.body = new Uint8Array(size);
      this.bodyAt = 0;
      this.hash = this.hashing ? new Sha256() : null;
      if (size === 0) {
        this.files.push({ name, data: this.body, sha256: this.hash?.hex() ?? '' });
        this.header = null;
        this.body = null;
        this.hash = null;
      }
    }
  }

  /** The end-of-archive block was seen (two zero blocks; one is enough to stop). */
  get done(): boolean {
    return this.ended;
  }

  /** Bytes still needed to finish the current file (0 between files). */
  get inFile(): boolean {
    return this.header !== null;
  }
}

/** Parse a whole tar. */
export function parseTar(bytes: Uint8Array): TarFile[] {
  const r = new TarReader();
  r.push(bytes);
  if (r.inFile) throw new Error('Pack ended early');
  return r.files;
}

function writeString(h: Uint8Array, at: number, s: string): void {
  for (let i = 0; i < s.length; i++) h[at + i] = s.charCodeAt(i) & 255;
}

function writeOctal(h: Uint8Array, at: number, len: number, v: number): void {
  writeString(h, at, v.toString(8).padStart(len - 1, '0'));
}

/** A ustar archive of plain files (mock server and tests). */
export function makeTar(files: readonly { name: string; data: Uint8Array }[]): Uint8Array {
  let total = BLOCK * 2;
  for (const f of files) total += BLOCK + Math.ceil(f.data.length / BLOCK) * BLOCK;
  const out = new Uint8Array(total);
  let o = 0;
  for (const f of files) {
    const h = out.subarray(o, o + BLOCK);
    writeString(h, 0, f.name);
    writeOctal(h, 100, 8, 0o644);
    writeOctal(h, 108, 8, 0);
    writeOctal(h, 116, 8, 0);
    writeOctal(h, 124, 12, f.data.length);
    writeOctal(h, 136, 12, 0);
    h[156] = 48;
    writeString(h, 257, 'ustar');
    h[262] = 0;
    writeString(h, 263, '00');
    for (let i = 148; i < 156; i++) h[i] = 32;
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += h[i]!;
    writeString(h, 148, `${sum.toString(8).padStart(6, '0')}\0 `);
    o += BLOCK;
    out.set(f.data, o);
    o += Math.ceil(f.data.length / BLOCK) * BLOCK;
  }
  return out;
}
