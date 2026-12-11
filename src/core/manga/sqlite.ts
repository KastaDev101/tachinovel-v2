/**
 * A small read-only SQLite 3 file reader (table b-trees only) for backups of other apps (Tachimanga's tachimanga.db),
 * in the core context, which has no SQLite. Written from the file-format spec (sqlite.org/fileformat2.html):
 * UTF-8 databases, table b-trees with overflow pages, records with every serial type. Indexes, WAL files and
 * UTF-16 databases are not read. Lives in the lazy manga-host bundle.
 */
import { utf8Decode } from '../media/host.ts';

export class SqliteError extends Error {
  readonly code = 'BAD_ARCHIVE';
}

/** A column value: INTEGER (a decimal string past 2^53, so 64-bit ids stay exact), REAL, TEXT, BLOB or NULL. */
export type SqlValue = number | string | Uint8Array | null;

export interface SqliteTable {
  name: string;
  rootPage: number;
  columns: string[];
  /** The INTEGER PRIMARY KEY column (stored as the rowid), or -1. */
  rowidColumn: number;
}

const be16 = (b: Uint8Array, p: number): number => (b[p]! << 8) | b[p + 1]!;
const be32 = (b: Uint8Array, p: number): number => ((b[p]! << 24) | (b[p + 1]! << 16) | (b[p + 2]! << 8) | b[p + 3]!) >>> 0;

/** Column names (in order) and the rowid alias of a CREATE TABLE statement. */
export function parseCreateTable(sql: string): { columns: string[]; rowidColumn: number } {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open < 0 || close < open) throw new SqliteError('Unreadable table definition');
  const body = sql.slice(open + 1, close);
  const parts: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '[') quote = ']';
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  const columns: string[] = [];
  let rowidColumn = -1;
  for (const raw of parts) {
    const def = raw.trim();
    const m = /^("([^"]*)"|`([^`]*)`|\[([^\]]*)\]|([^\s]+))\s*(.*)$/s.exec(def);
    if (!m) continue;
    const name = m[2] ?? m[3] ?? m[4] ?? m[5] ?? '';
    if (!m[2] && !m[3] && !m[4] && /^(constraint|primary|unique|check|foreign)$/i.test(name)) continue;
    const rest = m[6] ?? '';
    if (/^integer\b/i.test(rest) && /\bprimary\s+key\b/i.test(rest) && !/\bdesc\b/i.test(rest)) rowidColumn = columns.length;
    columns.push(name);
  }
  return { columns, rowidColumn };
}

export class SqliteFile {
  private readonly b: Uint8Array;
  private readonly pageSize: number;
  private readonly usable: number;
  private readonly pages: number;
  private schema: Map<string, SqliteTable> | null = null;

  constructor(bytes: Uint8Array) {
    if (bytes.length < 512 || utf8Decode(bytes.subarray(0, 15)) !== 'SQLite format 3') throw new SqliteError('Not an SQLite database');
    const ps = be16(bytes, 16);
    this.pageSize = ps === 1 ? 65536 : ps;
    if (this.pageSize < 512 || (this.pageSize & (this.pageSize - 1)) !== 0) throw new SqliteError('Bad database page size');
    this.usable = this.pageSize - bytes[20]!;
    if (be32(bytes, 56) > 1) throw new SqliteError('Only UTF-8 databases can be read');
    this.b = bytes;
    this.pages = Math.floor(bytes.length / this.pageSize);
  }

  private page(n: number): number {
    if (n < 1 || n > this.pages) throw new SqliteError('The database refers past its end');
    return (n - 1) * this.pageSize;
  }

  private varint(p: number): [number, number] {
    let v = 0;
    for (let i = 0; i < 8; i++) {
      const c = this.b[p + i]!;
      v = v * 128 + (c & 0x7f);
      if (c < 0x80) return [v, p + i + 1];
    }
    return [v * 256 + this.b[p + 8]!, p + 9];
  }

  /** Every row of the b-tree rooted at `root`: [rowid, payload]. */
  private *rows(root: number): Generator<[number, Uint8Array]> {
    const stack = [root];
    let guard = 0;
    while (stack.length) {
      if (++guard > this.pages + 16) throw new SqliteError('The database has a loop');
      const n = stack.pop()!;
      const base = this.page(n);
      const h = base + (n === 1 ? 100 : 0);
      const type = this.b[h]!;
      const cells = be16(this.b, h + 3);
      if (type === 0x05) {
        // interior: children in order, right-most last (pushed in reverse so rows come out in rowid order)
        const kids: number[] = [];
        for (let i = 0; i < cells; i++) kids.push(be32(this.b, base + be16(this.b, h + 12 + i * 2)));
        kids.push(be32(this.b, h + 8));
        for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
      } else if (type === 0x0d) {
        for (let i = 0; i < cells; i++) {
          const [size, p1] = this.varint(base + be16(this.b, h + 8 + i * 2));
          const [rowid, p2] = this.varint(p1);
          yield [rowid, this.payload(p2, size)];
        }
      } else throw new SqliteError('Unexpected database page');
    }
  }

  private payload(p: number, size: number): Uint8Array {
    const u = this.usable;
    const x = u - 35;
    if (size <= x) return this.b.subarray(p, p + size);
    const m = Math.floor(((u - 12) * 32) / 255) - 23;
    const k = m + ((size - m) % (u - 4));
    const local = k <= x ? k : m;
    const out = new Uint8Array(size);
    out.set(this.b.subarray(p, p + local));
    let o = local;
    let next = be32(this.b, p + local);
    let guard = 0;
    while (o < size) {
      if (!next || ++guard > this.pages) throw new SqliteError('A database record ends early');
      const base = this.page(next);
      const take = Math.min(u - 4, size - o);
      out.set(this.b.subarray(base + 4, base + 4 + take), o);
      o += take;
      next = be32(this.b, base);
    }
    return out;
  }

  /** Decode the record's columns at `want` (indexes); others are skipped. */
  private record(rec: Uint8Array, want: readonly number[], rowid: number, rowidColumn: number): SqlValue[] {
    const b = rec;
    let p = 0;
    const vi = (): number => {
      let v = 0;
      for (let i = 0; i < 8; i++) {
        const c = b[p++]!;
        v = v * 128 + (c & 0x7f);
        if (c < 0x80) return v;
      }
      return v * 256 + b[p++]!;
    };
    const headerSize = vi();
    const types: number[] = [];
    while (p < headerSize) types.push(vi());
    const offs: number[] = [];
    let o = headerSize;
    for (const t of types) {
      offs.push(o);
      o += t >= 12 ? (t - 12) >> 1 : t <= 4 ? t : t === 5 ? 6 : t === 6 || t === 7 ? 8 : 0;
    }
    return want.map((c) => {
      if (c === rowidColumn) return rowid;
      if (c < 0 || c >= types.length) return null;
      return decodeValue(b, offs[c]!, types[c]!);
    });
  }

  tables(): Map<string, SqliteTable> {
    if (this.schema) return this.schema;
    const out = new Map<string, SqliteTable>();
    for (const [rowid, rec] of this.rows(1)) {
      const [type, name, , root, sql] = this.record(rec, [0, 1, 2, 3, 4], rowid, -1);
      if (type !== 'table' || typeof name !== 'string' || typeof root !== 'number' || typeof sql !== 'string' || !root) continue;
      try {
        out.set(name.toLowerCase(), { name, rootPage: root, ...parseCreateTable(sql) });
      } catch {
        // a table we can't read the definition of is left out
      }
    }
    this.schema = out;
    return out;
  }

  /** The named columns of every row of a table, as objects; a column the table lacks (or a row predates) is null. */
  *select(table: string, columns: readonly string[]): Generator<Record<string, SqlValue>> {
    const t = this.tables().get(table.toLowerCase());
    if (!t) return;
    const lower = t.columns.map((c) => c.toLowerCase());
    const idx = columns.map((c) => lower.indexOf(c.toLowerCase()));
    for (const [rowid, rec] of this.rows(t.rootPage)) {
      const vals = this.record(rec, idx, rowid, t.rowidColumn);
      const row: Record<string, SqlValue> = {};
      columns.forEach((c, i) => (row[c] = vals[i] ?? null));
      yield row;
    }
  }
}

function decodeValue(b: Uint8Array, p: number, t: number): SqlValue {
  switch (t) {
    case 0:
      return null;
    case 8:
      return 0;
    case 9:
      return 1;
    case 7: {
      const v = new DataView(b.buffer, b.byteOffset + p, 8);
      return v.getFloat64(0, false);
    }
    case 1:
    case 2:
    case 3:
    case 4:
    case 5:
    case 6: {
      const n = t <= 4 ? t : t === 5 ? 6 : 8;
      if (n <= 6) {
        let v = 0;
        for (let i = 0; i < n; i++) v = v * 256 + b[p + i]!;
        const max = 2 ** (8 * n);
        return v >= max / 2 ? v - max : v;
      }
      let big = 0n;
      for (let i = 0; i < 8; i++) big = (big << 8n) | BigInt(b[p + i]!);
      if (big >= 1n << 63n) big -= 1n << 64n;
      return big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(big) : big.toString();
    }
    default:
      if (t >= 12 && t % 2 === 0) return b.slice(p, p + ((t - 12) >> 1));
      if (t >= 13) return utf8Decode(b.subarray(p, p + ((t - 13) >> 1)));
      throw new SqliteError('Unknown value type in the database');
  }
}
