/**
 * Video shapes the app has seen (owner, 2026-12-12: "you click into a video post and it reformats when it plays"): a
 * player box is laid out at the shape it will have before the first frame, so nothing moves when the video starts.
 * Learned from every video that played (post page, Watch feed, downloads), per video and per source (a site's usual
 * shape for videos never played yet), kept on this phone (localStorage, the newest 3,000 videos).
 *
 * Best guess for a video, in order: its own learned shape > the stream's top version (HLS RESOLUTION) > the source's
 * usual shape (2+ videos seen) > the caller's default (16:9 on a post page, the screen's for a reel).
 */
import type { MediaStream } from '../../core/media/contract.ts';

const KEY = 'tachinovel.v2.videoShapes';
const MAX_VIDEOS = 3000;
/** Shapes per source kept for its usual shape. */
const PER_SOURCE = 24;

interface Shapes {
  /** "sourceId|postId|index" → width / height. */
  v: Record<string, number>;
  /** sourceId → the last shapes seen there. */
  s: Record<string, number[]>;
}

let mem: Shapes | null = null;
let saveTimer = 0;

function shapes(): Shapes {
  if (mem) return mem;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Shapes | null;
    mem = raw && typeof raw === 'object' && raw.v && raw.s ? raw : { v: {}, s: {} };
  } catch {
    mem = { v: {}, s: {} };
  }
  return mem;
}

const ok = (ar: number | undefined): ar is number => typeof ar === 'number' && Number.isFinite(ar) && ar > 0.2 && ar < 5;

/** A video's own shape, as played before. */
export function knownAspect(sourceId: string, postId: string, index = 0): number | undefined {
  const ar = shapes().v[`${sourceId}|${postId}|${index}`];
  return ok(ar) ? ar : undefined;
}

/** The source's usual video shape (the median of its recent videos), once two were seen. */
export function sourceAspect(sourceId: string): number | undefined {
  const list = shapes().s[sourceId];
  if (!list || list.length < 2) return undefined;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** The stream's top version's shape, when its playlist says (HLS RESOLUTION). */
export function streamAspect(s: MediaStream | undefined): number | undefined {
  const top = s?.variants?.reduce<{ width?: number; height?: number; bandwidth: number } | undefined>((a, r) => (r.width && r.height && (!a || r.bandwidth > a.bandwidth) ? r : a), undefined);
  return top?.width && top.height ? top.width / top.height : undefined;
}

/** The best guess before the video has a frame (see the header); `fallback` when nothing is known. */
export function bestAspect(sourceId: string, postId: string, index: number, fallback: number, stream?: MediaStream): number {
  return knownAspect(sourceId, postId, index) ?? streamAspect(stream) ?? sourceAspect(sourceId) ?? fallback;
}

/** A video showed its real size: remembered for it and its source. */
export function learnAspect(sourceId: string, postId: string, index: number, w: number, h: number): void {
  if (!(w > 0 && h > 0) || !sourceId || !postId) return;
  const ar = Math.round((w / h) * 10000) / 10000;
  const all = shapes();
  const k = `${sourceId}|${postId}|${index}`;
  if (all.v[k] === ar) return;
  delete all.v[k];
  all.v[k] = ar;
  const keys = Object.keys(all.v);
  for (let i = 0; i < keys.length - MAX_VIDEOS; i++) delete all.v[keys[i] as string];
  const list = (all.s[sourceId] ??= []);
  list.push(ar);
  if (list.length > PER_SOURCE) list.splice(0, list.length - PER_SOURCE);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(all));
    } catch {
      // storage full: shapes are kept for this run only
    }
  }, 1000);
}
