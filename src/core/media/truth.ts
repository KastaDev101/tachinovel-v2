/**
 * What a video's resolution really is (owner 2026-12-12: "sometimes this 1440p doesn't actually feel like 1440p ...
 * determine if there's an error"). A site's own number (list, post page) is a claim; this keeps what was proven:
 *   stream  the stream's own best version (an HLS multivariant playlist's top RESOLUTION, read by media.video);
 *   play    the picture the player decoded (the page's <video> videoWidth/videoHeight on the top version or a single
 *           file, the native player's presentationSize on the top version);
 *   file    a download's saved file (read natively after it lands).
 * A proven size replaces the site's claim on every tile (lists, Search All, Saved, Recent, Likes, Downloads), in the
 * quality sort and the quality filter. `soft`: the bitrate can't fill the picture (variants.ts detailCheck), so the
 * badge says "~720p" for a "1440p" that carries 720p detail. Kept in media/heights-true.json (device only).
 */
import { URL } from '@v1/plugin-host/polyfills/url.ts';
import type { MediaHttpResponse, MediaStream } from './contract.ts';
import { detailCheck } from './detail.ts';
import { type HlsRung, parseMultivariant } from './variants.ts';

export type TruthHow = 'stream' | 'play' | 'file';
export const TRUTH_HOWS: readonly TruthHow[] = ['stream', 'play', 'file'];

export interface Truth {
  /** Shorter side in pixels. */
  h: number;
  /** Longer side, when known. */
  w?: number;
  how: TruthHow;
  /** Bits per second the check used, when known. */
  br?: number;
  fps?: number;
  /** CODECS, when known. */
  c?: string;
  /** Proven low detail: the shorter side its bitrate can fill (badge "~720p"). */
  soft?: number;
}

export const TRUTH_FILE = 'media/heights-true.json';
/** Remembered posts (oldest dropped first). */
export const MAX_TRUTHS = 20_000;

const RANK: Record<TruthHow, number> = { stream: 1, play: 2, file: 2 };

function num(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
}

/** A stored or reported truth, checked (untrusted input), or null. */
export function cleanTruth(o: unknown): Truth | null {
  const x = o as Partial<Truth> | null;
  if (!x || typeof x !== 'object') return null;
  const h = num(x.h, 16, 16384);
  const how = TRUTH_HOWS.includes(x.how as TruthHow) ? (x.how as TruthHow) : null;
  if (h === undefined || !how) return null;
  const w = num(x.w, 16, 16384);
  const br = num(x.br, 1000, 1e10);
  const fps = num(x.fps, 1, 1000);
  const soft = num(x.soft, 16, 16384);
  return {
    h: Math.round(h),
    ...(w !== undefined ? { w: Math.round(w) } : {}),
    how,
    ...(br !== undefined ? { br: Math.round(br) } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(typeof x.c === 'string' && x.c.length <= 120 ? { c: x.c } : {}),
    ...(soft !== undefined && soft < h ? { soft: Math.round(soft) } : {}),
  };
}

export function truthsFrom(raw: unknown): Map<string, Truth> {
  const m = new Map<string, Truth>();
  if (raw && typeof raw === 'object')
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const t = cleanTruth(v);
      if (t) m.set(k, t);
    }
  return m;
}

export function truthsJson(m: Map<string, Truth>): string {
  return JSON.stringify(Object.fromEntries(m));
}

/**
 * A report of what a video really is: width/height (either order), how it was proven, the video's place in its post
 * (0 = the post's first video), and the bitrate/fps/codecs when known. The soft check runs here.
 */
export interface TruthReport {
  width: number;
  height: number;
  how: TruthHow;
  index: number;
  bitrate?: number;
  fps?: number;
  codecs?: string;
}

/** The report as a Truth (null when its numbers are out of range). */
export function truthOf(r: TruthReport): Truth | null {
  const a = num(r.width, 16, 16384);
  const b = num(r.height, 16, 16384);
  if (a === undefined || b === undefined || !TRUTH_HOWS.includes(r.how)) return null;
  const br = num(r.bitrate, 1000, 1e10);
  const fps = num(r.fps, 1, 1000);
  const codecs = typeof r.codecs === 'string' && r.codecs.length <= 120 ? r.codecs.toLowerCase() : undefined;
  const check = br !== undefined ? detailCheck({ width: a, height: b, bitrate: br, ...(fps !== undefined ? { fps } : {}), ...(codecs ? { codecs } : {}) }) : undefined;
  return cleanTruth({ h: Math.min(a, b), w: Math.max(a, b), how: r.how, br, fps, c: codecs, soft: check?.low ? check.detailSide : undefined });
}

/**
 * The value to keep when `next` arrives over `old` (undefined: keep old). A decoded size or a saved file beats the
 * stream's declared one; the same kind replaces itself. A post's later video (index > 0) only ever raises the badge
 * (MediaPost.height is the post's best video), its first video sets it either way.
 */
export function mergeTruth(old: Truth | undefined, next: Truth, index: number): Truth | undefined {
  if (!old) return next;
  if (RANK[old.how] > RANK[next.how]) return undefined;
  if (index > 0 && next.h <= old.h) return undefined;
  // Same picture again without bitrate facts: keep the soft check already made.
  const kept = next.h === old.h && next.br === undefined && old.br !== undefined ? { ...next, br: old.br, ...(old.fps !== undefined ? { fps: old.fps } : {}), ...(old.soft !== undefined ? { soft: old.soft } : {}) } : next;
  return JSON.stringify(kept) === JSON.stringify(old) ? undefined : kept;
}

/** Copies the truth onto a post-like object (height; soft set or cleared). True when it changed. */
export function applyTruth(p: { height?: number; soft?: number }, t: Truth | undefined): boolean {
  if (!t) return false;
  const before = `${p.height}|${p.soft}`;
  p.height = t.h;
  if (t.soft !== undefined) p.soft = t.soft;
  else delete p.soft;
  return before !== `${p.height}|${p.soft}`;
}

/**
 * An HLS stream's versions (variants.ts), read from its multivariant playlist with the stream's own headers. Undefined
 * for a media playlist, an MP4, a failed read, or when the read takes longer than `limitMs` (the player then picks on
 * its own, as before). `wait`: the core's timer (missing in some hosts: no time limit then).
 */
export async function readVariants(
  s: MediaStream,
  get: (url: string, headers: Record<string, string>) => Promise<MediaHttpResponse>,
  limitMs: number,
  wait?: (ms: number) => Promise<void>,
): Promise<HlsRung[] | undefined> {
  if (s.type !== 'hls') return undefined;
  const read = (async (): Promise<HlsRung[] | undefined> => {
    try {
      const r = await get(s.url, s.headers ?? {});
      if (r.status < 200 || r.status >= 300 || !/#EXTM3U/.test(r.text)) return undefined;
      const rungs = parseMultivariant(r.text, r.url || s.url, URL);
      return rungs?.length ? rungs : undefined;
    } catch {
      return undefined;
    }
  })();
  if (!wait) return read;
  return Promise.race([read, wait(limitMs).then(() => undefined)]);
}

/**
 * A single-file video's average bitrate (bits per second): its total size from one 2-byte ranged read (Content-Range
 * "bytes 0-1/<total>") over its length in seconds. Undefined when the host doesn't say.
 */
export async function fileBitrate(
  url: string,
  headers: Record<string, string>,
  seconds: number,
  getBytes: (url: string, headers: Record<string, string>) => Promise<{ status: number; headers: Record<string, string> }>,
): Promise<number | undefined> {
  if (!/^https:\/\//i.test(url) || !(seconds > 0)) return undefined;
  try {
    const r = await getBytes(url, { ...headers, Range: 'bytes=0-1' });
    const range = Object.entries(r.headers).find(([k]) => k.toLowerCase() === 'content-range')?.[1] ?? '';
    const total = Number(/\/(\d+)\s*$/.exec(range)?.[1]);
    return r.status === 206 && total > 0 ? (total * 8) / seconds : undefined;
  } catch {
    return undefined;
  }
}
