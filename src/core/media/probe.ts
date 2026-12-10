/**
 * A video's length read from the video itself, for sources that never state it (neither on the list nor on
 * the post page). Cheap: an HLS playlist is text (the #EXTINF segment lengths add up); an MP4 is read with
 * small byte-range requests box by box until the 'moov' box, whose 'mvhd' holds timescale and duration.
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

async function hlsLength(s: MediaStream, d: ProbeDeps): Promise<number | undefined> {
  const h = s.headers ?? {};
  let url = s.url;
  let text = (await d.get(url, h)).text;
  // A master playlist: its first variant is a media playlist with the segment lengths.
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const line = text.split(/\r?\n/).find((l, i, all) => i > 0 && /#EXT-X-STREAM-INF/.test(all[i - 1] ?? '') && l.trim() && !l.startsWith('#'));
    if (!line) return undefined;
    url = new URL(line.trim(), url).toString();
    text = (await d.get(url, h)).text;
  }
  return hlsSeconds(text);
}

async function mp4Length(s: MediaStream, d: ProbeDeps): Promise<number | undefined> {
  const h = s.headers ?? {};
  let offset = 0;
  for (let reads = 0; reads < PROBE_READS; reads++) {
    const r = await d.getBytes(s.url, { ...h, Range: `bytes=${offset}-${offset + PROBE_CHUNK - 1}` });
    // A server that ignores Range sends the whole file from 0: still fine to read once, but never walk it.
    if (r.status !== 206 && !(r.status === 200 && offset === 0)) return undefined;
    const b = base64ToBytes(r.base64);
    let p = 0;
    let next = -1;
    while (p + 8 <= b.length) {
      let size = u32(b, p);
      const type = typeAt(b, p + 4);
      if (size === 1 && p + 16 <= b.length) size = u64(b, p + 8);
      if (type === 'moov') {
        const sec = moovSeconds(b, p);
        if (sec !== undefined) return sec;
        // The moov is cut off by the chunk: read it from its start next.
        next = offset + p;
        if (next === offset) return undefined;
        break;
      }
      if (size < 8) return undefined;
      if (p + size > b.length) {
        next = offset + p + size; // the box after this one is outside the chunk
        break;
      }
      p += size;
    }
    if (next < 0 || r.status === 200) return undefined;
    offset = next;
  }
  return undefined;
}

/** The stream's length in seconds, or undefined when it can't be read cheaply. */
export async function probeLength(s: MediaStream, d: ProbeDeps): Promise<number | undefined> {
  try {
    return s.type === 'hls' ? await hlsLength(s, d) : await mp4Length(s, d);
  } catch {
    return undefined;
  }
}
