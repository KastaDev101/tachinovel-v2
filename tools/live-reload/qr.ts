/**
 * A small QR code encoder for the console (tools/dev-phone.ts prints the pairing link as a QR code the iPhone Camera
 * scans). Byte mode, error correction M (or L when M doesn't fit), versions 1-10 (up to 213 bytes at L): plenty for
 * `tachinovel://live?host=…&code=…`. Follows ISO/IEC 18004 the way Project Nayuki's MIT qrcodegen does (same masks,
 * penalty rules, format/version bits); written from the spec here because the repo takes no new dependencies.
 */

type Level = 'L' | 'M';

/** [ec codewords per block, blocks in group 1, data codewords each, blocks in group 2, data codewords each]. */
const BLOCKS: Record<Level, readonly (readonly [number, number, number, number, number])[]> = {
  L: [
    [7, 1, 19, 0, 0],
    [10, 1, 34, 0, 0],
    [15, 1, 55, 0, 0],
    [20, 1, 80, 0, 0],
    [26, 1, 108, 0, 0],
    [18, 2, 68, 0, 0],
    [20, 2, 78, 0, 0],
    [24, 2, 97, 0, 0],
    [30, 2, 116, 0, 0],
    [18, 2, 68, 2, 69],
  ],
  M: [
    [10, 1, 16, 0, 0],
    [16, 1, 28, 0, 0],
    [26, 1, 44, 0, 0],
    [18, 2, 32, 0, 0],
    [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0],
    [18, 4, 31, 0, 0],
    [22, 2, 38, 2, 39],
    [22, 3, 36, 2, 37],
    [26, 4, 43, 1, 44],
  ],
};
const ALIGN: readonly (readonly number[])[] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const FORMAT_BITS: Record<Level, number> = { L: 1, M: 0 };

function gfMul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function rsDivisor(degree: number): number[] {
  const result: number[] = new Array<number>(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMul(result[j] ?? 0, root);
      if (j + 1 < degree) result[j] = (result[j] ?? 0) ^ (result[j + 1] ?? 0);
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data: readonly number[], divisor: readonly number[]): number[] {
  const result: number[] = divisor.map(() => 0);
  for (const b of data) {
    const factor = b ^ (result.shift() ?? 0);
    result.push(0);
    divisor.forEach((coef, i) => {
      result[i] = (result[i] ?? 0) ^ gfMul(coef, factor);
    });
  }
  return result;
}

const getBit = (x: number, i: number): boolean => ((x >>> i) & 1) !== 0;

function dataCapacity(version: number, level: Level): number {
  const [, g1, d1, g2, d2] = BLOCKS[level][version - 1] ?? [0, 0, 0, 0, 0];
  return g1 * d1 + g2 * d2;
}

/** Data codewords: mode, count, bytes, terminator, padding. */
function encodeData(bytes: Uint8Array, version: number, level: Level): number[] {
  const bits: number[] = [];
  const push = (value: number, len: number): void => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  const capBits = dataCapacity(version, level) * 8;
  push(0, Math.min(4, capBits - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capBits; pad ^= 0xec ^ 0x11) push(pad, 8);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((acc, b) => (acc << 1) | b, 0));
  return out;
}

function withEcc(data: readonly number[], version: number, level: Level): number[] {
  const [ec, g1, d1, g2, d2] = BLOCKS[level][version - 1] ?? [0, 0, 0, 0, 0];
  const divisor = rsDivisor(ec);
  const blocks: { dat: number[]; ecc: number[] }[] = [];
  let k = 0;
  for (const [count, len] of [
    [g1, d1],
    [g2, d2],
  ] as const) {
    for (let b = 0; b < count; b++) {
      const dat = data.slice(k, k + len);
      k += len;
      blocks.push({ dat, ecc: rsRemainder(dat, divisor) });
    }
  }
  const out: number[] = [];
  const maxLen = Math.max(...blocks.map((b) => b.dat.length));
  for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.dat.length) out.push(b.dat[i] ?? 0);
  for (let i = 0; i < ec; i++) for (const b of blocks) out.push(b.ecc[i] ?? 0);
  return out;
}

class Matrix {
  readonly size: number;
  readonly dark: boolean[][];
  readonly fn: boolean[][];
  readonly version: number;

  constructor(version: number) {
    this.version = version;
    this.size = version * 4 + 17;
    this.dark = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.fn = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }

  setFn(x: number, y: number, dark: boolean): void {
    const row = this.dark[y];
    const fnRow = this.fn[y];
    if (!row || !fnRow || x < 0 || x >= this.size) return;
    row[x] = dark;
    fnRow[x] = true;
  }

  drawFunctionPatterns(level: Level): void {
    const s = this.size;
    for (let i = 0; i < s; i++) {
      this.setFn(6, i, i % 2 === 0);
      this.setFn(i, 6, i % 2 === 0);
    }
    for (const [cx, cy] of [
      [3, 3],
      [s - 4, 3],
      [3, s - 4],
    ] as const) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          const x = cx + dx;
          const y = cy + dy;
          if (x >= 0 && x < s && y >= 0 && y < s) this.setFn(x, y, dist !== 2 && dist !== 4);
        }
      }
    }
    const pos = ALIGN[this.version - 1] ?? [];
    const n = pos.length;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        if ((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0)) continue;
        const cx = pos[i] ?? 0;
        const cy = pos[j] ?? 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.setFn(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    this.drawFormat(level, 0);
    this.drawVersion();
  }

  drawFormat(level: Level, mask: number): void {
    const data = (FORMAT_BITS[level] << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const s = this.size;
    for (let i = 0; i <= 5; i++) this.setFn(8, i, getBit(bits, i));
    this.setFn(8, 7, getBit(bits, 6));
    this.setFn(8, 8, getBit(bits, 7));
    this.setFn(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i++) this.setFn(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i++) this.setFn(s - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i++) this.setFn(8, s - 15 + i, getBit(bits, i));
    this.setFn(8, s - 8, true);
  }

  drawVersion(): void {
    if (this.version < 7) return;
    let rem = this.version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (this.version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const a = this.size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.setFn(a, b, getBit(bits, i));
      this.setFn(b, a, getBit(bits, i));
    }
  }

  drawCodewords(codewords: readonly number[]): void {
    const s = this.size;
    let i = 0;
    for (let right = s - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < s; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? s - 1 - vert : vert;
          const row = this.dark[y];
          if (row && !this.fn[y]?.[x] && i < codewords.length * 8) {
            row[x] = getBit(codewords[i >>> 3] ?? 0, 7 - (i & 7));
            i++;
          }
        }
      }
    }
  }

  applyMask(mask: number): void {
    for (let y = 0; y < this.size; y++) {
      const row = this.dark[y];
      if (!row) continue;
      for (let x = 0; x < this.size; x++) {
        if (this.fn[y]?.[x]) continue;
        let invert: boolean;
        switch (mask) {
          case 0:
            invert = (x + y) % 2 === 0;
            break;
          case 1:
            invert = y % 2 === 0;
            break;
          case 2:
            invert = x % 3 === 0;
            break;
          case 3:
            invert = (x + y) % 3 === 0;
            break;
          case 4:
            invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
            break;
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0;
            break;
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
            break;
          default:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
        }
        if (invert) row[x] = !row[x];
      }
    }
  }

  /** ISO 18004 penalty (lower is easier to scan). */
  penalty(): number {
    const s = this.size;
    const at = (x: number, y: number): boolean => this.dark[y]?.[x] === true;
    let score = 0;
    const lines = (get: (i: number, j: number) => boolean): void => {
      for (let i = 0; i < s; i++) {
        let run = 1;
        for (let j = 1; j <= s; j++) {
          if (j < s && get(i, j) === get(i, j - 1)) run++;
          else {
            if (run >= 5) score += run - 2;
            run = 1;
          }
        }
        // finder-like 1:1:3:1:1 with four light modules on one side
        for (let j = 0; j + 10 < s; j++) {
          const seq = Array.from({ length: 11 }, (_, k) => get(i, j + k));
          const a = [true, false, true, true, true, false, true, false, false, false, false];
          if (seq.every((v, k) => v === a[k]) || seq.every((v, k) => v === a[10 - k])) score += 40;
        }
      }
    };
    lines((i, j) => at(j, i));
    lines((i, j) => at(i, j));
    let darkCount = 0;
    for (let y = 0; y < s; y++) {
      for (let x = 0; x < s; x++) {
        if (at(x, y)) darkCount++;
        if (x + 1 < s && y + 1 < s && at(x, y) === at(x + 1, y) && at(x, y) === at(x, y + 1) && at(x, y) === at(x + 1, y + 1)) score += 3;
      }
    }
    const total = s * s;
    return score + (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
  }
}

/** The text as a QR matrix (true = dark), smallest version that fits, M preferred. */
export function qrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  for (let version = 1; version <= 10; version++) {
    for (const level of ['M', 'L'] as const) {
      if (bytes.length + (version < 10 ? 2 : 3) > dataCapacity(version, level)) continue;
      const codewords = withEcc(encodeData(bytes, version, level), version, level);
      let best: Matrix | null = null;
      let bestScore = Infinity;
      for (let mask = 0; mask < 8; mask++) {
        const m = new Matrix(version);
        m.drawFunctionPatterns(level);
        m.drawCodewords(codewords);
        m.applyMask(mask);
        m.drawFormat(level, mask);
        const score = m.penalty();
        if (score < bestScore) {
          best = m;
          bestScore = score;
        }
      }
      if (best) return best.dark;
    }
  }
  throw new Error(`Too long for a console QR code (${bytes.length} bytes)`);
}

/**
 * Two module rows per text line with half blocks. Light modules print as blocks (white on a dark console), dark ones
 * as spaces, with a 2-module quiet zone: the polarity a phone camera expects on a dark terminal.
 */
export function qrToText(matrix: readonly (readonly boolean[])[], quiet = 2): string {
  const size = matrix.length;
  const dark = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < size && y < size && matrix[y]?.[x] === true;
  const lines: string[] = [];
  for (let y = -quiet; y < size + quiet; y += 2) {
    let line = '';
    for (let x = -quiet; x < size + quiet; x++) {
      const top = !dark(x, y);
      const bottom = !dark(x, y + 1) && y + 1 < size + quiet;
      line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
