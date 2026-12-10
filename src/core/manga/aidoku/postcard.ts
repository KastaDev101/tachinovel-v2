/**
 * postcard wire format (https://docs.rs/postcard, the serde format aidoku-rs uses between sources and the app), written
 * from its specification: unsigned ints as LEB128 varints, signed ints zigzag + varint, u8/i8/bool as one byte, f32/f64
 * little-endian, strings and sequences/maps length-prefixed, Option as 0 | 1 + value, enums as a varint variant index
 * followed by the variant's fields, structs as their fields in order.
 */
import { utf8Decode, utf8Encode } from '../../media/host.ts';

export class PostcardError extends Error {
  readonly code = 'POSTCARD';
}

export class Writer {
  private buf = new Uint8Array(256);
  private n = 0;

  private room(k: number): void {
    if (this.n + k <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.n + k));
    next.set(this.buf.subarray(0, this.n));
    this.buf = next;
  }

  bytes(): Uint8Array {
    return this.buf.slice(0, this.n);
  }

  /** Run `f` on this writer and return it (builds one value inline). */
  also(f: (w: this) => void): this {
    f(this);
    return this;
  }

  u8(v: number): this {
    this.room(1);
    this.buf[this.n++] = v & 0xff;
    return this;
  }

  bool(v: boolean): this {
    return this.u8(v ? 1 : 0);
  }

  /** Unsigned varint (u16/u32/usize); values up to 2^53. */
  varint(v: number): this {
    if (!Number.isInteger(v) || v < 0) throw new PostcardError(`varint needs a non-negative integer, got ${v}`);
    let x = v;
    while (x >= 0x80) {
      this.u8((x % 0x80) | 0x80);
      x = Math.floor(x / 0x80);
    }
    return this.u8(x);
  }

  /** i32 (zigzag). */
  i32(v: number): this {
    const z = ((v << 1) ^ (v >> 31)) >>> 0;
    return this.varint(z);
  }

  /** i64 (zigzag) from a JS number (safe integers). */
  i64(v: number): this {
    const big = BigInt(Math.trunc(v));
    const z = big >= 0n ? big * 2n : -big * 2n - 1n;
    let x = z;
    while (x >= 0x80n) {
      this.u8(Number(x & 0x7fn) | 0x80);
      x >>= 7n;
    }
    return this.u8(Number(x));
  }

  f32(v: number): this {
    this.room(4);
    new DataView(this.buf.buffer).setFloat32(this.n, v, true);
    this.n += 4;
    return this;
  }

  f64(v: number): this {
    this.room(8);
    new DataView(this.buf.buffer).setFloat64(this.n, v, true);
    this.n += 8;
    return this;
  }

  raw(b: Uint8Array): this {
    this.room(b.length);
    this.buf.set(b, this.n);
    this.n += b.length;
    return this;
  }

  str(s: string): this {
    const b = utf8Encode(s);
    return this.varint(b.length).raw(b);
  }

  option<T>(v: T | undefined | null, write: (w: this, v: T) => void): this {
    if (v === undefined || v === null) return this.u8(0);
    this.u8(1);
    write(this, v);
    return this;
  }

  seq<T>(items: readonly T[], write: (w: this, v: T) => void): this {
    this.varint(items.length);
    for (const it of items) write(this, it);
    return this;
  }

  strings(items: readonly string[]): this {
    return this.seq(items, (w, s) => w.str(s));
  }

  map(m: Record<string, string>): this {
    const keys = Object.keys(m);
    this.varint(keys.length);
    for (const k of keys) this.str(k).str(m[k] ?? '');
    return this;
  }
}

export class Reader {
  private p = 0;
  private readonly b: Uint8Array;

  constructor(b: Uint8Array) {
    this.b = b;
  }

  get done(): boolean {
    return this.p >= this.b.length;
  }

  get offset(): number {
    return this.p;
  }

  u8(): number {
    if (this.p >= this.b.length) throw new PostcardError('postcard: unexpected end of data');
    return this.b[this.p++]!;
  }

  bool(): boolean {
    const v = this.u8();
    if (v > 1) throw new PostcardError(`postcard: bad bool ${v}`);
    return v === 1;
  }

  varint(): number {
    let result = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      const byte = this.u8();
      result += (byte & 0x7f) * mul;
      if (byte < 0x80) return result;
      mul *= 0x80;
    }
    throw new PostcardError('postcard: varint too long');
  }

  i32(): number {
    const z = this.varint();
    return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
  }

  i64(): number {
    let x = 0n;
    let shift = 0n;
    for (let i = 0; i < 10; i++) {
      const byte = BigInt(this.u8());
      x |= (byte & 0x7fn) << shift;
      if (byte < 0x80n) return Number((x & 1n) === 0n ? x >> 1n : -((x + 1n) >> 1n));
      shift += 7n;
    }
    throw new PostcardError('postcard: varint too long');
  }

  f32(): number {
    if (this.p + 4 > this.b.length) throw new PostcardError('postcard: unexpected end of data');
    const v = new DataView(this.b.buffer, this.b.byteOffset).getFloat32(this.p, true);
    this.p += 4;
    return v;
  }

  f64(): number {
    if (this.p + 8 > this.b.length) throw new PostcardError('postcard: unexpected end of data');
    const v = new DataView(this.b.buffer, this.b.byteOffset).getFloat64(this.p, true);
    this.p += 8;
    return v;
  }

  str(): string {
    const n = this.varint();
    if (this.p + n > this.b.length) throw new PostcardError('postcard: string runs past the end');
    const s = utf8Decode(this.b.subarray(this.p, this.p + n));
    this.p += n;
    return s;
  }

  option<T>(read: (r: this) => T): T | undefined {
    const tag = this.u8();
    if (tag === 0) return undefined;
    if (tag !== 1) throw new PostcardError(`postcard: bad option tag ${tag}`);
    return read(this);
  }

  seq<T>(read: (r: this) => T, max = 100_000): T[] {
    const n = this.varint();
    if (n > max) throw new PostcardError(`postcard: ${n} items is too many`);
    const out: T[] = [];
    for (let i = 0; i < n; i++) out.push(read(this));
    return out;
  }

  strings(): string[] {
    return this.seq((r) => r.str());
  }

  map(): Record<string, string> {
    const n = this.varint();
    const out: Record<string, string> = {};
    for (let i = 0; i < n; i++) {
      const k = this.str();
      out[k] = this.str();
    }
    return out;
  }
}
