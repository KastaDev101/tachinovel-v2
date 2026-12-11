/**
 * Static Swift checks that run on the PC (no Mac here: CI compiles Swift and runs SwiftLint), so two classes of CI
 * failure show up in `npx vitest run` first (tests/swift-static.test.ts):
 *
 *   - SwiftLint type_body_length (.swiftlint.yml: warning at 400, and every violation fails, tools/swift-quality.ts):
 *     the lines of a class/struct/enum/actor body, excluding blank and comment-only lines, nested types included.
 *     Extensions and protocols don't count (SwiftLint's default excluded_types), so a split goes into an extension.
 *   - SwiftLint line_length (build 422: a 239-character line in NativeHTTP.swift failed the ios-compile job): every
 *     line within .swiftlint.yml's line_length warning, read from the config, URLs not counted (ignores_urls).
 *   - "sending 'self' risks causing data races" in a Capacitor plugin: a CAPPlugin isn't Sendable and isn't
 *     main-actor isolated, so a `MainActor.assumeIsolated { … }` block that uses `self` or the plugin's `bridge`
 *     (implicitly `self.bridge`) sends self into the main actor. Capture first: `let bridge = self.bridge`.
 *
 * Not a Swift parser: a small scanner that blanks comments and string contents (string interpolation is code), then
 * matches braces. Checked against SwiftLint's own numbers in tests/swift-static.test.ts.
 *
 *   node tools/swift-static.ts      prints the longest type bodies and any plugin self-sends
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { isReportOnly } from './swift-quality.ts';

const root = path.resolve(import.meta.dirname, '..');

/** SwiftLint's type_body_length warning (.swiftlint.yml). */
export const TYPE_BODY_LIMIT = 400;

/**
 * The source with comments turned into spaces and string contents into 'x' (so a string line still counts as code
 * and its braces don't), newlines kept. Interpolations (`\( … )`) stay code, nested strings included.
 */
export function maskSwift(src: string): string {
  const out: string[] = [];
  // Stack of contexts: 'code' (with the paren depth that ends an interpolation), or a string (single or triple quote).
  type Ctx = { kind: 'code'; parens: number } | { kind: 'str'; triple: boolean; hashes: number };
  const stack: Ctx[] = [{ kind: 'code', parens: 0 }];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ctx = stack[stack.length - 1]!;
    const c = src[i]!;
    if (ctx.kind === 'code') {
      if (c === '/' && src[i + 1] === '/') {
        while (i < n && src[i] !== '\n') { out.push(' '); i++; }
        continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        let depth = 0;
        while (i < n) {
          if (src[i] === '/' && src[i + 1] === '*') { depth++; out.push('  '); i += 2; continue; }
          if (src[i] === '*' && src[i + 1] === '/') { depth--; out.push('  '); i += 2; if (depth === 0) break; continue; }
          out.push(src[i] === '\n' ? '\n' : ' ');
          i++;
        }
        continue;
      }
      if (c === '#' || c === '"') {
        let j = i;
        while (src[j] === '#') j++;
        if (src[j] === '"') {
          const hashes = j - i;
          const triple = src.startsWith('"""', j);
          const len = hashes + (triple ? 3 : 1);
          out.push(src.slice(i, i + len));
          i += len;
          stack.push({ kind: 'str', triple, hashes });
          continue;
        }
      }
      if (c === '(') ctx.parens++;
      if (c === ')') {
        if (ctx.parens === 0 && stack.length > 1) {
          // End of an interpolation: back into its string.
          stack.pop();
          out.push(')');
          i++;
          continue;
        }
        ctx.parens--;
      }
      out.push(c);
      i++;
      continue;
    }
    // In a string.
    const close = ctx.triple ? '"""' : '"';
    const closer = close + '#'.repeat(ctx.hashes);
    const escape = '\\' + '#'.repeat(ctx.hashes);
    if (src.startsWith(escape, i)) {
      const after = src[i + escape.length];
      if (after === '(') {
        out.push(escape + '(');
        i += escape.length + 1;
        stack.push({ kind: 'code', parens: 0 });
        continue;
      }
      out.push('x'.repeat(escape.length + 1));
      i += escape.length + 1;
      continue;
    }
    if (src.startsWith(closer, i)) {
      out.push(closer);
      i += closer.length;
      stack.pop();
      continue;
    }
    out.push(c === '\n' ? '\n' : /\s/.test(c) ? c : 'x');
    i++;
  }
  return out.join('');
}

export interface TypeBody {
  kind: string;
  name: string;
  /** 1-based line of the declaration. */
  line: number;
  /** Body lines that aren't blank or comment-only (SwiftLint's count). */
  lines: number;
}

const DECL = /(?<![\w.])(class|struct|enum|actor)\s+([A-Za-z_]\w*)/g;
const NOT_TYPES = new Set(['func', 'var', 'let', 'subscript', 'init', 'case', 'protocol']);

/** Every class/struct/enum/actor in the file with its body length. */
export function typeBodies(src: string): TypeBody[] {
  const masked = maskSwift(src);
  const lineStarts = [0];
  for (let i = 0; i < masked.length; i++) if (masked[i] === '\n') lineStarts.push(i + 1);
  const lineOf = (pos: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo; // 0-based
  };
  const maskedLines = masked.split('\n');
  const out: TypeBody[] = [];
  for (const m of masked.matchAll(DECL)) {
    if (NOT_TYPES.has(m[2]!)) continue;
    const open = masked.indexOf('{', m.index + m[0].length);
    if (open < 0) continue;
    // A declaration ends at its `{`; a `;`, `=` or newline-separated statement first means this wasn't one (e.g. `class func`).
    const between = masked.slice(m.index + m[0].length, open);
    if (/[;=]/.test(between)) continue;
    let depth = 0;
    let close = -1;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '{') depth++;
      else if (masked[i] === '}' && --depth === 0) { close = i; break; }
    }
    if (close < 0) continue;
    const first = lineOf(open);
    const last = lineOf(close);
    let lines = 0;
    for (let l = first + 1; l < last; l++) if (maskedLines[l]!.trim() !== '') lines++;
    out.push({ kind: m[1]!, name: m[2]!, line: lineOf(m.index) + 1, lines });
  }
  return out;
}

/** Types whose body length SwiftLint would flag (respecting `swiftlint:disable` of type_body_length in the file). */
export function longTypes(src: string, limit = TYPE_BODY_LIMIT): TypeBody[] {
  if (/swiftlint:disable(?::next)?\s+(?:[\w\s]*\s)?type_body_length/.test(src) || /swiftlint:disable all/.test(src)) return [];
  return typeBodies(src).filter((t) => t.lines > limit);
}

/**
 * SwiftLint line_length as .swiftlint.yml sets it (`warning:` and `error:`), read from the config so the two can't
 * drift. Strict mode (tools/swift-quality.ts) fails on every violation, so the warning limit is what fails CI.
 */
export function lineLengthLimits(config: string): { warning: number; error: number } {
  const block = /^line_length:\n((?:[ \t]+.*\n?)+)/m.exec(config.replace(/\r\n/g, '\n'))?.[1] ?? '';
  const num = (key: string): number => Number(new RegExp(`^\\s+${key}:\\s*(\\d+)`, 'm').exec(block)?.[1] ?? NaN);
  return { warning: num('warning'), error: num('error') };
}

export interface LongLine {
  /** 1-based line number. */
  line: number;
  length: number;
}

/**
 * Lines SwiftLint's line_length would flag: length in characters (code points; SwiftLint counts grapheme clusters,
 * so this is never lower), with URLs left out (`ignores_urls: true`), honouring `swiftlint:disable` of the rule.
 */
export function longLines(src: string, limit: number): LongLine[] {
  if (/swiftlint:disable(?::next)?\s+(?:[\w\s]*\s)?line_length/.test(src) || /swiftlint:disable all/.test(src)) return [];
  const out: LongLine[] = [];
  src.replace(/\r\n/g, '\n').split('\n').forEach((text, i) => {
    const length = [...text.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"')\]]+/gi, '')].length;
    if (length > limit) out.push({ line: i + 1, length });
  });
  return out;
}

export interface SelfSend {
  /** 1-based line of the `MainActor.assumeIsolated` block. */
  line: number;
  reason: string;
}

/**
 * In a file with a nonisolated CAPPlugin class: `MainActor.assumeIsolated` blocks that use `self`, or the plugin's
 * `bridge` with no `let bridge =` capture earlier in the same function.
 */
export function pluginSelfSends(src: string): SelfSend[] {
  const masked = maskSwift(src);
  const plugin = /(?:^|\n)([^\n]*)\bclass\s+\w+\s*:\s*CAPPlugin\b/.exec(masked);
  if (!plugin || /@MainActor/.test(plugin[1]!)) return [];
  const out: SelfSend[] = [];
  for (const m of masked.matchAll(/MainActor\.assumeIsolated\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    let depth = 0;
    let close = open;
    for (let i = open; i < masked.length; i++) {
      if (masked[i] === '{') depth++;
      else if (masked[i] === '}' && --depth === 0) { close = i; break; }
    }
    const body = masked.slice(open, close);
    const line = masked.slice(0, m.index).split('\n').length;
    if (/(?<![\w.])self(?![\w])/.test(body)) {
      out.push({ line, reason: 'uses self' });
      continue;
    }
    if (/(?<![\w.])bridge(?![\w:])/.test(body)) {
      const fnStart = masked.lastIndexOf('func ', m.index);
      const before = masked.slice(fnStart < 0 ? 0 : fnStart, m.index);
      if (!/\blet\s+bridge\s*=/.test(before)) out.push({ line, reason: 'uses the plugin\'s bridge (self.bridge) without `let bridge = self.bridge` first' });
    }
  }
  return out;
}

/** The app's own Swift files that SwiftLint and the warning gate enforce (.swiftlint.yml `included`, minus report-only). */
export function enforcedSwiftFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(path.join(root, dir)).sort()) {
      const rel = `${dir}/${name}`;
      if (rel === 'ios/App/App/public') continue;
      if (statSync(path.join(root, rel)).isDirectory()) walk(rel);
      else if (name.endsWith('.swift') && !isReportOnly(rel)) out.push(rel);
    }
  };
  walk('ios/App/App');
  walk('ios/App/AppUITests');
  return out;
}

if (import.meta.main) {
  const rows: string[] = [];
  const { warning } = lineLengthLimits(readFileSync(path.join(root, '.swiftlint.yml'), 'utf8'));
  for (const file of enforcedSwiftFiles()) {
    const src = readFileSync(path.join(root, file), 'utf8');
    for (const l of longLines(src, warning)) rows.push(`LINE\t${file}:${l.line} ${l.length} characters (limit ${warning})`);
    for (const t of typeBodies(src)) if (t.lines > TYPE_BODY_LIMIT - 60) rows.push(`${t.lines}\t${file}:${t.line} ${t.kind} ${t.name}`);
    for (const s of pluginSelfSends(src)) rows.push(`SELF\t${file}:${s.line} ${s.reason}`);
  }
  console.log(rows.sort().reverse().join('\n') || 'nothing near the limits');
}
