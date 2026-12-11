/**
 * A video's length and resolution read from the video itself, for sources that never state them (neither on the list
 * nor on the post page). Cheap: an HLS playlist is text (the #EXTINF segment lengths add up; a multivariant playlist's
 * RESOLUTION gives the size); an MP4 is read with small byte-range requests box by box until the 'moov' box, whose
 * 'mvhd' holds timescale and duration and whose tracks' 'tkhd' hold width and height.
 * Never downloads the video: at most PROBE_READS ranged reads of at most PROBE_CHUNK bytes each.
 */
import type { MediaHttpResponse, MediaStream } from './contract.ts';
import { base64ToBytes } from './host.ts';
import { URL } from '@v1/plugin-host/polyfills/url.ts';

export interface ProbeDeps {
  get(url: string, headers: Record<string, string>): Promise<MediaHttpResponse>;
  getBytes(url: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, string>; base64: string }>;
}

const PROBE_CHUNK = 64 * 1024;
const PROBE_READS = 6;
/** Longer than any real clip: a parse that says more is wrong. */
const MAX_SECONDS = 24 * 3600;

function u32(b: Uint8Array, o: number): number {
  return ((b[o] as number) * 0x1000000 + (((b[o + 1] as number) << 16) | ((b[o + 2] as number) << 8) | (b[o + 3] as number))) >>> 0;
}
function u64(b: Uint8Array, o: number): number {
  return u32(b, o) * 0x100000000 + u32(b, o + 4);
}
function typeAt(b: Uint8Array, o: number): string {
  return String.fromCharCode(b[o] as number, b[o + 1] as number, b[o + 2] as number, b[o + 3] as number);
}

/** Seconds from an 'mvhd' box body (after its 8-byte header), or undefined. */
export function mvhdSeconds(b: Uint8Array, o: number): number | undefined {
  if (o + 32 > b.length) return undefined;
  const version = b[o] as number;
  const scale = version === 1 ? u32(b, o + 20) : u32(b, o + 12);
  const dur = version === 1 ? (o + 32 <= b.length ? u64(b, o + 24) : 0) : u32(b, o + 16);
  if (!scale || !dur) return undefined;
  const s = dur / scale;
  return s > 0 && s < MAX_SECONDS ? Math.round(s) : undefined;
}

/** Looks for 'mvhd' inside a 'moov' that starts at `o` of `b` (the moov's own header included). */
export function moovSeconds(b: Uint8Array, o: number): number | undefined {
  const end = Math.min(b.length, o + Math.max(8, u32(b, o) || b.length));
  let p = o + 8;
  while (p + 8 <= end) {
    const size = u32(b, p);
    if (typeAt(b, p + 4) === 'mvhd') return mvhdSeconds(b, p + 8);
    if (size < 8) return undefined;
    p += size;
  }
  return undefined;
}

/** What a probe found: seconds, and the shorter side of the picture (1080 for a 1920x1080 or a 1080x1920 video). */
export interface ProbeFacts {
  durationSec?: number;
  height?: number;
}

/** The shorter side from a 'tkhd' box body (after its 8-byte header): 16.16 fixed width and height. */
export function tkhdShortSide(b: Uint8Array, o: number, end: number): number | undefined {
  const at = o + ((b[o] as number) === 1 ? 88 : 76);
  if (at + 8 > Math.min(end, b.length)) return undefined;
  const w = u32(b, at) / 65536;
  const h = u32(b, at + 4) / 65536;
  return w >= 16 && h >= 16 && w <= 16384 && h <= 16384 ? Math.round(Math.min(w, h)) : undefined;
}

/** Seconds and the largest picture's shorter side inside a 'moov' that starts at `o` of `b`. */
export function moovFacts(b: Uint8Array, o: number): ProbeFacts {
  const end = Math.min(b.length, o + Math.max(8, u32(b, o) || b.length));
  const out: ProbeFacts = {};
  let p = o + 8;
  while (p + 8 <= end) {
    const size = u32(b, p);
    const type = typeAt(b, p + 4);
    if (type === 'mvhd') {
      const sec = mvhdSeconds(b, p + 8);
      if (sec !== undefined) out.durationSec = sec;
    } else if (type === 'trak') {
      // tkhd is the trak's first child.
      const q = p + 8;
      if (q + 8 <= end && typeAt(b, q + 4) === 'tkhd') {
        const side = tkhdShortSide(b, q + 8, Math.min(end, q + u32(b, q)));
        if (side !== undefined && (out.height === undefined || side > out.height)) out.height = side;
      }
    }
    if (size < 8) break;
    p += size;
  }
  return out;
}

/** The largest RESOLUTION's shorter side in a multivariant playlist, or undefined. */
export function hlsShortSide(text: string): number | undefined {
  let best: [number, number] | undefined;
  for (const m of text.matchAll(/RESOLUTION=(\d+)x(\d+)/gi)) {
    const w = Number(m[1]);
    const h = Number(m[2]);
    if (w > 0 && h > 0 && (!best || w * h > best[0] * best[1])) best = [w, h];
  }
  return best ? Math.min(best[0], best[1]) : undefined;
}

/** The sum of #EXTINF lengths of a media playlist, or undefined. */
export function hlsSeconds(text: string): number | undefined {
  let sum = 0;
  let n = 0;
  for (const m of text.matchAll(/#EXTINF:\s*([\d.]+)/g)) {
    sum += Number(m[1]);
    n++;
  }
  return n && sum > 0 && sum < MAX_SECONDS ? Math.round(sum) : undefined;
}

async function hlsFacts(s: MediaStream, d: ProbeDeps): Promise<ProbeFacts> {
  const h = s.headers ?? {};
  let url = s.url;
  let text = (await d.get(url, h)).text;
  let height: number | undefined;
  // A master playlist: its sizes, and its first variant is a media playlist with the segment lengths.
  if (/#EXT-X-STREAM-INF/.test(text)) {
    height = hlsShortSide(text);
    const line = text.split(/\r?\n/).find((l, i, all) => i > 0 && /#EXT-X-STREAM-INF/.test(all[i - 1] ?? '') && l.trim() && !l.startsWith('#'));
    if (!line) return height !== undefined ? { height } : {};
    url = new URL(line.trim(), url).toString();
    text = (await d.get(url, h)).text;
  }
  const sec = hlsSeconds(text);
  return { ...(sec !== undefined ? { durationSec: sec } : {}), ...(height !== undefined ? { height } : {}) };
}

/** Bytes of each later track header read when the moov runs past the chunk (a 'trak' header plus its 'tkhd'). */
const TRAK_HEAD = 256;

/**
 * The picture's shorter side from the tracks of a moov that runs past the chunk read (a big moov whose video track
 * comes after an audio track with long tables): each track header past the chunk is read by itself, TRAK_HEAD bytes,
 * within `reads` ranged reads. `moovAt` / `moovSize`: the moov's place in the file; `b` holds the file from `bAt`.
 */
async function laterTrackSide(s: MediaStream, d: ProbeDeps, moovAt: number, moovSize: number, b: Uint8Array, bAt: number, reads: number): Promise<number | undefined> {
  const h = s.headers ?? {};
  const end = moovAt + moovSize;
  let best: number | undefined;
  let at = moovAt + 8;
  for (let n = 0; n < 16 && at + 8 <= end; n++) {
    let buf = b;
    let o = at - bAt;
    if (o < 0 || o + TRAK_HEAD > b.length) {
      if (reads-- <= 0) break;
      const r = await d.getBytes(s.url, { ...h, Range: `bytes=${at}-${at + TRAK_HEAD - 1}` });
      if (r.status !== 206) break;
      buf = base64ToBytes(r.base64);
      o = 0;
      if (buf.length < 16) break;
    }
    const size = u32(buf, o);
    if (size < 8) break;
    if (typeAt(buf, o + 4) === 'trak' && typeAt(buf, o + 12) === 'tkhd') {
      const side = tkhdShortSide(buf, o + 16, Math.min(buf.length, o + 8 + u32(buf, o + 8)));
      if (side !== undefined && (best === undefined || side > best)) best = side;
    }
    at += size;
  }
  return best;
}

async function mp4Facts(s: MediaStream, d: ProbeDeps): Promise<ProbeFacts> {
  const h = s.headers ?? {};
  let offset = 0;
  for (let reads = 0; reads < PROBE_READS; reads++) {
    const r = await d.getBytes(s.url, { ...h, Range: `bytes=${offset}-${offset + PROBE_CHUNK - 1}` });
    // A server that ignores Range sends the whole file from 0: still fine to read once, but never walk it.
    if (r.status !== 206 && !(r.status === 200 && offset === 0)) return {};
    const b = base64ToBytes(r.base64);
    let p = 0;
    let next = -1;
    while (p + 8 <= b.length) {
      let size = u32(b, p);
      const type = typeAt(b, p + 4);
      if (size === 1 && p + 16 <= b.length) size = u64(b, p + 8);
      if (type === 'moov') {
        const facts = moovFacts(b, p);
        if (facts.durationSec !== undefined) {
          // The video track's header can sit past the chunk: read just those headers.
          if (facts.height === undefined && p + size > b.length) {
            const side = await laterTrackSide(s, d, offset + p, size, b, offset, PROBE_READS - reads - 1);
            if (side !== undefined) facts.height = side;
          }
          return facts;
        }
        // The moov is cut off by the chunk: read it from its start next.
        next = offset + p;
        if (next === offset) return facts;
        break;
      }
      if (size < 8) return {};
      if (p + size > b.length) {
        next = offset + p + size; // the box after this one is outside the chunk
        break;
      }
      p += size;
    }
    if (next < 0 || r.status === 200) return {};
    offset = next;
  }
  return {};
}

/** The stream's length and size, as far as they can be read cheaply. */
export async function probeFacts(s: MediaStream, d: ProbeDeps): Promise<ProbeFacts> {
  try {
    return s.type === 'hls' ? await hlsFacts(s, d) : await mp4Facts(s, d);
  } catch {
    return {};
  }
}

/** The stream's length in seconds, or undefined when it can't be read cheaply. */
export async function probeLength(s: MediaStream, d: ProbeDeps): Promise<number | undefined> {
  return (await probeFacts(s, d)).durationSec;
}
