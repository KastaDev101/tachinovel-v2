/**
 * A tiny WebAssembly assembler for tests (no Rust or wabt on the PC): enough of the MVP binary format to hand-write the
 * demo Aidoku source (tests/helpers/aidoku-demo-source.ts). Code is a flat token list:
 *   ['local.get', 'x', 'i32.const', 5, 'i32.add', 'call', '$helper', 'i32.store8', 0]
 * Memory ops take one immediate (the offset; natural alignment). block/loop/if have no result type.
 */

type ValType = 'i32' | 'i64' | 'f32' | 'f64';
export type Token = string | number | bigint;

const VAL: Record<ValType, number> = { i32: 0x7f, i64: 0x7e, f32: 0x7d, f64: 0x7c };

type Imm = 'none' | 'u32' | 's32' | 's64' | 'f32' | 'f64' | 'mem' | 'block' | 'func' | 'local' | 'global';
const OPS: Record<string, [number, Imm, number?]> = {
  unreachable: [0x00, 'none'],
  nop: [0x01, 'none'],
  block: [0x02, 'block'],
  loop: [0x03, 'block'],
  if: [0x04, 'block'],
  else: [0x05, 'none'],
  end: [0x0b, 'none'],
  br: [0x0c, 'u32'],
  br_if: [0x0d, 'u32'],
  return: [0x0f, 'none'],
  call: [0x10, 'func'],
  drop: [0x1a, 'none'],
  select: [0x1b, 'none'],
  'local.get': [0x20, 'local'],
  'local.set': [0x21, 'local'],
  'local.tee': [0x22, 'local'],
  'global.get': [0x23, 'global'],
  'global.set': [0x24, 'global'],
  'i32.load': [0x28, 'mem', 2],
  'i32.load8_u': [0x2d, 'mem', 0],
  'i32.store': [0x36, 'mem', 2],
  'f32.store': [0x38, 'mem', 2],
  'i32.store8': [0x3a, 'mem', 0],
  'i32.const': [0x41, 's32'],
  'i64.const': [0x42, 's64'],
  'f32.const': [0x43, 'f32'],
  'f64.const': [0x44, 'f64'],
  'i32.eqz': [0x45, 'none'],
  'i32.eq': [0x46, 'none'],
  'i32.ne': [0x47, 'none'],
  'i32.lt_s': [0x48, 'none'],
  'i32.lt_u': [0x49, 'none'],
  'i32.gt_s': [0x4a, 'none'],
  'i32.ge_s': [0x4e, 'none'],
  'i32.ge_u': [0x4f, 'none'],
  'i64.eqz': [0x50, 'none'],
  'f64.lt': [0x63, 'none'],
  'i32.add': [0x6a, 'none'],
  'i32.sub': [0x6b, 'none'],
  'i32.mul': [0x6c, 'none'],
  'i32.div_u': [0x6e, 'none'],
  'i32.rem_u': [0x70, 'none'],
  'i32.and': [0x71, 'none'],
  'i32.or': [0x72, 'none'],
  'i32.shl': [0x74, 'none'],
  'i32.shr_u': [0x76, 'none'],
  'i64.and': [0x83, 'none'],
  'i64.or': [0x84, 'none'],
  'i64.xor': [0x85, 'none'],
  'i64.shl': [0x86, 'none'],
  'i64.shr_s': [0x87, 'none'],
  'i64.shr_u': [0x88, 'none'],
  'i32.wrap_i64': [0xa7, 'none'],
  'i64.trunc_f64_s': [0xb0, 'none'],
  'f32.convert_i32_s': [0xb2, 'none'],
};

function uleb(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function sleb(v: bigint): number[] {
  const out: number[] = [];
  for (;;) {
    const b = Number(v & 0x7fn);
    v >>= 7n;
    if ((v === 0n && (b & 0x40) === 0) || (v === -1n && (b & 0x40) !== 0)) {
      out.push(b);
      return out;
    }
    out.push(b | 0x80);
  }
}

const enc = (s: string): number[] => [...new TextEncoder().encode(s)];
const name = (s: string): number[] => [...uleb(enc(s).length), ...enc(s)];
const vec = (items: number[][]): number[] => [...uleb(items.length), ...items.flat()];
const section = (id: number, body: number[]): number[] => (body.length ? [id, ...uleb(body.length), ...body] : []);

interface Fn {
  name: string;
  params: [string, ValType][];
  results: ValType[];
  locals: [string, ValType][];
  body: Token[];
  export: boolean;
}

export class WasmBuilder {
  private types: string[] = [];
  private imports: { mod: string; name: string; type: number; fname: string }[] = [];
  private funcs: Fn[] = [];
  private globals: { name: string; init: number }[] = [];
  private data: { offset: number; bytes: number[] }[] = [];
  private strings = new Map<string, [number, number]>();
  private dataEnd = 256;
  private memPages: number;

  constructor(memPages = 2) {
    this.memPages = memPages;
  }

  private typeIndex(params: ValType[], results: ValType[]): number {
    const key = `${params.join(',')}>${results.join(',')}`;
    let i = this.types.indexOf(key);
    if (i < 0) i = this.types.push(key) - 1;
    return i;
  }

  import(mod: string, field: string, params: ValType[], results: ValType[] = []): this {
    this.imports.push({ mod, name: field, type: this.typeIndex(params, results), fname: `${mod}.${field}` });
    return this;
  }

  global(n: string, init = 0): this {
    this.globals.push({ name: n, init });
    return this;
  }

  /** A UTF-8 string in a data segment; returns tokens pushing its pointer and length. */
  str(text: string): Token[] {
    let at = this.strings.get(text);
    if (!at) {
      const bytes = enc(text);
      at = [this.dataEnd, bytes.length];
      this.data.push({ offset: this.dataEnd, bytes });
      this.dataEnd += bytes.length;
      this.strings.set(text, at);
    }
    return ['i32.const', at[0], 'i32.const', at[1]];
  }

  func(n: string, params: [string, ValType][], results: ValType[], locals: [string, ValType][], body: Token[], exported = false): this {
    this.funcs.push({ name: n, params, results, locals, body, export: exported });
    return this;
  }

  build(): Uint8Array {
    const fnIndex = new Map<string, number>();
    this.imports.forEach((im, i) => fnIndex.set(im.fname, i));
    this.funcs.forEach((f, i) => fnIndex.set(f.name, this.imports.length + i));
    const globalIndex = new Map(this.globals.map((g, i) => [g.name, i]));
    const fnTypes = this.funcs.map((f) =>
      this.typeIndex(
        f.params.map((p) => p[1]),
        f.results,
      ),
    );
    const code = this.funcs.map((f) => {
      const localIndex = new Map<string, number>([...f.params, ...f.locals].map(([n], i) => [n, i]));
      const out: number[] = [];
      const toks = f.body;
      for (let i = 0; i < toks.length; i++) {
        const op = toks[i];
        if (typeof op !== 'string' || !OPS[op]) throw new Error(`${f.name}: unknown op ${String(op)} at ${i}`);
        const [byte, imm, align] = OPS[op];
        out.push(byte);
        const arg = (): Token => {
          const v = toks[++i];
          if (v === undefined) throw new Error(`${f.name}: ${op} needs an argument`);
          return v;
        };
        switch (imm) {
          case 'none':
            break;
          case 'block':
            out.push(0x40);
            break;
          case 'u32':
            out.push(...uleb(Number(arg())));
            break;
          case 's32':
            out.push(...sleb(BigInt(Number(arg()) | 0)));
            break;
          case 's64':
            out.push(...sleb(BigInt(arg())));
            break;
          case 'f32': {
            const b = new Uint8Array(4);
            new DataView(b.buffer).setFloat32(0, Number(arg()), true);
            out.push(...b);
            break;
          }
          case 'f64': {
            const b = new Uint8Array(8);
            new DataView(b.buffer).setFloat64(0, Number(arg()), true);
            out.push(...b);
            break;
          }
          case 'mem':
            out.push(align ?? 0, ...uleb(Number(arg())));
            break;
          case 'func': {
            const t = String(arg());
            const idx = fnIndex.get(t.replace(/^\$/, ''));
            if (idx === undefined) throw new Error(`${f.name}: no function ${t}`);
            out.push(...uleb(idx));
            break;
          }
          case 'local': {
            const t = arg();
            const idx = typeof t === 'number' ? t : localIndex.get(String(t));
            if (idx === undefined) throw new Error(`${f.name}: no local ${String(t)}`);
            out.push(...uleb(idx));
            break;
          }
          case 'global': {
            const idx = globalIndex.get(String(arg()));
            if (idx === undefined) throw new Error(`${f.name}: no global`);
            out.push(...uleb(idx));
            break;
          }
        }
      }
      out.push(0x0b);
      const locals = f.locals.map(([, t]) => [1, VAL[t]]);
      const body = [...vec(locals), ...out];
      return [...uleb(body.length), ...body];
    });
    const types = this.types.map((k) => {
      const [p, r] = k.split('>') as [string, string];
      const ps = p ? p.split(',').map((t) => VAL[t as ValType]) : [];
      const rs = r ? r.split(',').map((t) => VAL[t as ValType]) : [];
      return [0x60, ...uleb(ps.length), ...ps, ...uleb(rs.length), ...rs];
    });
    const exports = [
      [...name('memory'), 0x02, 0],
      ...this.funcs.flatMap((f, i) => (f.export ? [[...name(f.name), 0x00, ...uleb(this.imports.length + i)]] : [])),
    ];
    return new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
      ...section(1, vec(types)),
      ...section(2, vec(this.imports.map((im) => [...name(im.mod), ...name(im.name), 0x00, ...uleb(im.type)]))),
      ...section(3, vec(fnTypes.map((t) => uleb(t)))),
      ...section(5, vec([[0x00, ...uleb(this.memPages)]])),
      ...section(6, vec(this.globals.map((g) => [0x7f, 0x01, 0x41, ...sleb(BigInt(g.init)), 0x0b]))),
      ...section(7, vec(exports)),
      ...section(10, vec(code)),
      ...section(11, vec(this.data.map((d) => [0x00, 0x41, ...sleb(BigInt(d.offset)), 0x0b, ...uleb(d.bytes.length), ...d.bytes]))),
    ]);
  }
}
