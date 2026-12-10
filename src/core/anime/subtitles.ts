/**
 * Subtitles and seek thumbnails for the anime player (pure: the core converts with it, the UI's web player and the
 * tests use it too).
 *
 * Sites name their files ".vtt" while many are SRT inside (numbered cues, comma decimals, no WEBVTT header) carrying
 * ASS override tags such as {\an8} (a top line) and <i>. Everything is sniffed by its bytes and converted to one cue
 * shape (contract.ts AnimeCue): times in seconds, text with only <i>/<b>/<u> markup (the rest escaped), a line
 * (top/bottom) and an alignment. toWebVtt() writes them back as proper WebVTT with positions.
 *
 * ASS tier 1 (this file): Dialogue lines with their style's alignment and the inline \an / \i / \b / \u tags; vector
 * drawings (\p1) are dropped. Full ASS rendering (libass) is a later tier, only once a source actually serves .ass.
 */
import type { AnimeCue, AnimeThumb } from './contract.ts';

export type SubtitleFormat = 'vtt' | 'srt' | 'ass';

const MAX_CUES = 20_000;
const MAX_TEXT = 600;

export function sniffSubtitle(text: string): SubtitleFormat | null {
  const t = text.replace(/^\uFEFF/, '').trimStart();
  if (/^WEBVTT/.test(t)) return 'vtt';
  if (/^\[Script Info\]/i.test(t) || (/\[Events\]/i.test(t) && /^Dialogue:/m.test(t))) return 'ass';
  if (/\d{1,2}:\d{2}(?::\d{2})?[,.]\d{1,3}\s*-->\s*\d/.test(t)) return 'srt';
  return null;
}

/** "01:02:03,456" | "02:03.456" | "1:02:03.45" (ASS centiseconds) → seconds; NaN when unreadable. */
export function parseTime(s: string): number {
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?\s*$/.exec(s);
  if (!m) return Number.NaN;
  const frac = m[4] ? Number(`0.${m[4]}`) : 0;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + frac;
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0');
}

/** Seconds → "hh:mm:ss.mmm" (WebVTT). */
export function vttTime(t: number): string {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(ms % 1000, 3)}`;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '‎', rlm: '‏' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

const escapeText = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

interface Placement {
  line: AnimeCue['line'];
  align: AnimeCue['align'];
}

/** ASS numpad alignment (\anN, style Alignment) → line + align. 4-6 (middle) show at the bottom. */
export function placementOfAn(n: number): Placement {
  const line = n >= 7 ? 'top' : 'bottom';
  const col = (n - 1) % 3;
  return { line, align: col === 0 ? 'left' : col === 2 ? 'right' : 'center' };
}

/** Legacy SSA \aN: 1-3 bottom, 5-7 top, 9-11 middle; left/center/right by N mod 4. */
function placementOfLegacyA(n: number): Placement {
  const line = n >= 5 && n <= 7 ? 'top' : 'bottom';
  const col = n % 4;
  return { line, align: col === 1 ? 'left' : col === 3 ? 'right' : 'center' };
}

/**
 * One cue's raw text → { markup, placement found in its tags }. Keeps <i>/<b>/<u> (also from ASS \i1 \b1 \u1),
 * turns \N into line breaks, drops every other tag, escapes the rest and balances the kept tags.
 */
export function cleanCueText(raw: string): { text: string; an?: Placement; drawing: boolean } {
  let an: Placement | undefined;
  let drawing = false;
  let s = raw.replace(/\{([^}]*)\}/g, (_all, body: string) => {
    let out = '';
    const n = /\\an([1-9])/.exec(body);
    if (n) an = placementOfAn(Number(n[1]));
    else {
      const a = /\\a(\d{1,2})(?![a-z])/.exec(body);
      if (a) an = placementOfLegacyA(Number(a[1]));
    }
    if (/\\p[1-9]/.test(body)) drawing = true;
    for (const t of body.matchAll(/\\([ibu])(\d+)/g)) {
      const tag = t[1] as string;
      const on = Number(t[2]) > 0;
      out += on ? `<${tag}>` : `</${tag}>`;
    }
    return out;
  });
  s = s.replace(/\\N|\\n/g, '\n').replace(/\\h/g, ' ');
  const parts = s.split(/(<\/?[a-zA-Z][^<>]*>)/);
  const stack: string[] = [];
  let out = '';
  for (const part of parts) {
    const tag = /^<(\/?)([ibu])(?:\s[^>]*)?>$/i.exec(part);
    if (tag) {
      const name = (tag[2] as string).toLowerCase();
      if (tag[1]) {
        const at = stack.lastIndexOf(name);
        if (at < 0) continue;
        // Close inner tags first so the markup stays nested.
        for (let i = stack.length - 1; i >= at; i--) out += `</${stack[i]}>`;
        const reopen = stack.splice(at).slice(1);
        for (const r of reopen) out += `<${r}>`;
        stack.push(...reopen);
      } else if (!stack.includes(name)) {
        stack.push(name);
        out += `<${name}>`;
      }
      continue;
    }
    if (/^<\/?[a-zA-Z][^<>]*>$/.test(part)) continue; // <font>, <c.yellow>, <v Name>, <ruby>…: dropped
    out += escapeText(decodeEntities(part));
  }
  for (let i = stack.length - 1; i >= 0; i--) out += `</${stack[i]}>`;
  const text = out
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .filter((l) => l.replace(/<\/?[ibu]>/g, '').trim() !== '')
    .join('\n')
    .replace(/<([ibu])><\/\1>/g, '')
    .slice(0, MAX_TEXT);
  return { text, ...(an ? { an } : {}), drawing };
}

/** WebVTT cue settings → placement (line under 50% or a non-negative line number = top; align). */
function placementOfSettings(settings: string): Placement | undefined {
  let line: Placement['line'] | undefined;
  let align: Placement['align'] | undefined;
  const l = /(?:^|\s)line:(-?\d+(?:\.\d+)?)(%?)/.exec(settings);
  if (l) {
    const v = Number(l[1]);
    line = l[2] ? (v < 50 ? 'top' : 'bottom') : v >= 0 ? 'top' : 'bottom';
  }
  const a = /(?:^|\s)align:(start|left|center|middle|end|right)/.exec(settings);
  if (a) align = a[1] === 'start' || a[1] === 'left' ? 'left' : a[1] === 'end' || a[1] === 'right' ? 'right' : 'center';
  if (!line && !align) return undefined;
  return { line: line ?? 'bottom', align: align ?? 'center' };
}

function finish(cues: AnimeCue[]): AnimeCue[] {
  return cues
    .filter((c) => Number.isFinite(c.start) && Number.isFinite(c.end) && c.end > c.start && c.text)
    .sort((a, b) => a.start - b.start || a.end - b.end)
    .slice(0, MAX_CUES);
}

/** SRT, or WebVTT (header, NOTE/STYLE/REGION blocks and cue settings understood). */
export function parseTimedText(text: string): AnimeCue[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues: AnimeCue[] = [];
  let i = 0;
  const timing = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)(.*)$/;
  while (i < lines.length && cues.length < MAX_CUES) {
    const line = lines[i] ?? '';
    const m = timing.exec(line);
    if (!m) {
      // A NOTE / STYLE / REGION block: skip to the next blank line.
      if (/^(NOTE|STYLE|REGION)\b/.test(line)) while (i < lines.length && (lines[i] ?? '').trim() !== '') i++;
      i++;
      continue;
    }
    const body: string[] = [];
    i++;
    while (i < lines.length && (lines[i] ?? '').trim() !== '' && !timing.test(lines[i] ?? '')) {
      body.push(lines[i] ?? '');
      i++;
    }
    // A bare number right before the next timing line is the next SRT cue's index, not text.
    if (body.length > 1 && /^\d+$/.test((body[body.length - 1] ?? '').trim()) && timing.test(lines[i] ?? '')) body.pop();
    const clean = cleanCueText(body.join('\n'));
    if (clean.drawing) continue;
    const place = clean.an ?? placementOfSettings(m[3] ?? '') ?? { line: 'bottom', align: 'center' };
    cues.push({ start: parseTime(m[1] as string), end: parseTime(m[2] as string), text: clean.text, line: place.line, align: place.align });
  }
  return finish(cues);
}

/** ASS / SSA tier 1: Dialogue lines with their style's alignment. */
export function parseAss(text: string): AnimeCue[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  let section = '';
  let styleFormat: string[] = [];
  let eventFormat: string[] = [];
  const styleAlign = new Map<string, Placement>();
  const cues: AnimeCue[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) {
      section = (sec[1] as string).toLowerCase();
      continue;
    }
    const kv = /^([A-Za-z]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    const key = (kv[1] as string).toLowerCase();
    const value = kv[2] as string;
    if (key === 'format') {
      const fields = value.split(',').map((f) => f.trim().toLowerCase());
      if (section.includes('style')) styleFormat = fields;
      else if (section === 'events') eventFormat = fields;
      continue;
    }
    if (key === 'style' && section.includes('style')) {
      const parts = value.split(',');
      const name = parts[styleFormat.indexOf('name')]?.trim() ?? '';
      const align = Number(parts[styleFormat.indexOf('alignment')]);
      if (name && Number.isFinite(align) && align >= 1) styleAlign.set(name.toLowerCase(), section.includes('v4+') || styleFormat.length === 0 ? placementOfAn(align) : placementOfLegacyA(align));
      continue;
    }
    if (key !== 'dialogue' || section !== 'events' || cues.length >= MAX_CUES) continue;
    const fmt = eventFormat.length ? eventFormat : ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
    const textAt = fmt.indexOf('text');
    // Text is the last field and may hold commas: split only the fields before it.
    const parts: string[] = [];
    let rest = value;
    for (let f = 0; f < fmt.length - 1; f++) {
      const c = rest.indexOf(',');
      if (c < 0) break;
      parts.push(rest.slice(0, c));
      rest = rest.slice(c + 1);
    }
    parts.push(rest);
    const start = parseTime(parts[fmt.indexOf('start')] ?? '');
    const end = parseTime(parts[fmt.indexOf('end')] ?? '');
    const style = (parts[fmt.indexOf('style')] ?? '').trim().toLowerCase().replace(/^\*/, '');
    const clean = cleanCueText(parts[textAt >= 0 ? textAt : parts.length - 1] ?? '');
    if (clean.drawing) continue;
    const place = clean.an ?? styleAlign.get(style) ?? { line: 'bottom', align: 'center' };
    cues.push({ start, end, text: clean.text, line: place.line, align: place.align });
  }
  return finish(cues);
}

/** Any supported file → cues (null when it is none of them). */
export function parseSubtitle(text: string, hint?: SubtitleFormat): { cues: AnimeCue[]; from: SubtitleFormat } | null {
  const from = sniffSubtitle(text) ?? (hint === 'ass' && /Dialogue:/.test(text) ? 'ass' : null);
  if (!from) return null;
  return { cues: from === 'ass' ? parseAss(text) : parseTimedText(text), from };
}

/** Cues → a proper WebVTT file (top lines and alignment as cue settings). */
export function toWebVtt(cues: readonly AnimeCue[]): string {
  let out = 'WEBVTT\n\n';
  for (const c of cues) {
    let settings = '';
    if (c.line === 'top') settings += ' line:5%';
    if (c.align === 'left') settings += ' align:left';
    else if (c.align === 'right') settings += ' align:right';
    out += `${vttTime(c.start)} --> ${vttTime(c.end)}${settings}\n${c.text}\n\n`;
  }
  return out;
}

/** The cues showing at `t` (several when they overlap), top ones first. */
export function cuesAt(cues: readonly AnimeCue[], t: number): AnimeCue[] {
  // Binary search for the first cue starting after t, then walk back over the ones still showing.
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((cues[mid] as AnimeCue).start <= t) lo = mid + 1;
    else hi = mid;
  }
  const out: AnimeCue[] = [];
  for (let i = lo - 1; i >= 0 && out.length < 6; i--) {
    const c = cues[i] as AnimeCue;
    if (c.end > t) out.unshift(c);
    if (t - c.start > 120) break; // cues longer than 2 minutes are not looked for
  }
  return out.sort((a, b) => (a.line === b.line ? 0 : a.line === 'top' ? -1 : 1));
}

export interface CueSpan {
  text: string;
  i: boolean;
  b: boolean;
  u: boolean;
}

/** A cue's markup → lines of styled spans (for drawing it without innerHTML). */
export function cueSpans(markup: string): CueSpan[][] {
  // Styles carry over line breaks (<i>one\ntwo</i> is italic on both lines).
  const st = { i: false, b: false, u: false };
  return markup.split('\n').map((line) => {
    const spans: CueSpan[] = [];
    for (const part of line.split(/(<\/?[ibu]>)/)) {
      const tag = /^<(\/?)([ibu])>$/.exec(part);
      if (tag) {
        st[tag[2] as 'i' | 'b' | 'u'] = !tag[1];
        continue;
      }
      if (part) spans.push({ text: decodeEntities(part), ...st });
    }
    return spans;
  });
}

/** `rel` against `base` (an https URL), without the URL global (the core has none). */
export function resolveUrl(base: string, rel: string): string {
  const r = rel.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(r)) return r;
  const m = /^([a-z][a-z0-9+.-]*:)\/\/([^/?#]*)([^?#]*)/i.exec(base);
  if (!m) return r;
  const [, scheme, host, path] = m as unknown as [string, string, string, string];
  if (r.startsWith('//')) return `${scheme}${r}`;
  if (r.startsWith('/')) return `${scheme}//${host}${r}`;
  const dir = path.slice(0, path.lastIndexOf('/') + 1) || '/';
  const parts: string[] = [];
  for (const seg of `${dir}${r}`.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return `${scheme}//${host}${parts.join('/').replace(/^(?!\/)/, '/')}`;
}

/** A seek-preview sprite map (WebVTT cues whose text is "<image>#xywh=x,y,w,h") → thumbs with absolute URLs. */
export function parseThumbnails(text: string, baseUrl: string): AnimeThumb[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  const out: AnimeThumb[] = [];
  const timing = /^\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)\s*-->\s*((?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d{1,3})?)/;
  for (let i = 0; i < lines.length && out.length < 5000; i++) {
    const m = timing.exec(lines[i] ?? '');
    if (!m) continue;
    const ref = (lines[i + 1] ?? '').trim();
    const x = /^(.*?)#xywh=(\d+),(\d+),(\d+),(\d+)$/.exec(ref);
    const start = parseTime(m[1] as string);
    const end = parseTime(m[2] as string);
    if (!ref || !Number.isFinite(start) || !Number.isFinite(end)) continue;
    const url = resolveUrl(baseUrl, x ? (x[1] as string) : ref);
    if (!/^https?:\/\//i.test(url)) continue;
    out.push(x ? { start, end, url, x: Number(x[2]), y: Number(x[3]), w: Number(x[4]), h: Number(x[5]) } : { start, end, url, x: 0, y: 0, w: 0, h: 0 });
  }
  return out;
}

/** The thumb covering `t` (binary search over sorted thumbs). */
export function thumbAt(thumbs: readonly AnimeThumb[], t: number): AnimeThumb | null {
  let lo = 0;
  let hi = thumbs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const th = thumbs[mid] as AnimeThumb;
    if (t < th.start) hi = mid - 1;
    else if (t >= th.end) lo = mid + 1;
    else return th;
  }
  return null;
}
