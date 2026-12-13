/**
 * Download speed rules shared by the page (ERO and Manhwa download queues) and the PC download bench
 * (tools/bench-downloads.ts). The chunk / window / gap rules mirror the native downloader's
 * ios/App/App/Native/Shell/GalleryDownloadPlan.swift; tests/download-plan.test.ts pins every constant and formula
 * to the Swift text, so the two cannot drift.
 *
 *   site budget  requests open at once for all of one site's running downloads together: at most SITE_CONNECTIONS
 *                (6, what a browser opens per site) or the site's own declared lower limit (siteBudget). The native
 *                downloader counts them request by request (GalleryDownloader.pumpSite), so they never pass it.
 *   chunks       a big video is fetched as byte ranges over free connections, cut into whole rounds (every connection
 *                busy to the end); saved chunks survive a cut-off run
 *   HLS window   pieces in flight: what the site has free, never more than fit in 64 MB of memory
 *   gap          the site's pace: the least time between two requests to it
 */

export const MAX_CONNECTIONS = 8;
export const DEFAULT_CONNECTIONS = 4;
/** Connections every running download of one site may use together (a browser's own per-site limit). */
export const SITE_CONNECTIONS = 6;
export const PROBE_BYTES = 1_048_576;
export const MIN_CHUNK_BYTES = 1_048_576;
export const MAX_CHUNK_BYTES = 33_554_432;
export const HLS_HELD_BYTES = 67_108_864;
export const MAX_GAP_MS = 60_000;

export type ByteRange = readonly [start: number, end: number]; // inclusive

export function connections(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_CONNECTIONS;
  return Math.min(MAX_CONNECTIONS, Math.max(1, Math.floor(raw)));
}

export function gap(raw: number | undefined): number {
  return Math.min(MAX_GAP_MS, Math.max(0, Math.floor(raw ?? 0)));
}

/** Chunk size for `rest` bytes over `budget` connections: fewest chunks of <= 32 MB, whole rounds, >= 1 MB. */
export function chunkSize(rest: number, budget: number): number {
  const conns = connections(budget);
  const fewest = Math.ceil(rest / MAX_CHUNK_BYTES);
  const count = Math.max(1, Math.ceil(fewest / conns)) * conns;
  return Math.max(MIN_CHUNK_BYTES, Math.ceil(rest / count));
}

function cut(start: number, end: number, size: number): ByteRange[] {
  const out: ByteRange[] = [];
  for (let at = start; at <= end; ) {
    const last = Math.min(end, at + size - 1);
    out.push([at, last]);
    at = last + 1;
  }
  return out;
}

/** The ranges still to fetch of a `total`-byte file, given the saved ones (GalleryDownloadPlan.missing). */
export function missing(total: number, have: readonly ByteRange[], budget: number): ByteRange[] {
  if (total <= 0) return [];
  const gaps: ByteRange[] = [];
  let at = 0;
  for (const r of [...have].sort((a, b) => a[0] - b[0])) {
    if (!(r[0] >= at && r[1] < total)) continue;
    if (r[0] > at) gaps.push([at, r[0] - 1]);
    at = r[1] + 1;
  }
  if (at < total) gaps.push([at, total - 1]);
  const size = chunkSize(gaps.reduce((n, g) => n + g[1] - g[0] + 1, 0), budget);
  return gaps.flatMap((g) => cut(g[0], g[1], size));
}

/** Ranges merged where one ends right before the next starts (GalleryDownloadPlan.merge). */
export function merge(ranges: readonly ByteRange[]): ByteRange[] {
  const out: ByteRange[] = [];
  for (const r of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && last[1] + 1 === r[0]) out[out.length - 1] = [last[0], r[1]];
    else out.push(r);
  }
  return out;
}

export function tiles(total: number, ranges: readonly ByteRange[]): boolean {
  let at = 0;
  for (const r of [...ranges].sort((a, b) => a[0] - b[0])) {
    if (r[0] !== at) return false;
    at = r[1] + 1;
  }
  return at === total && total > 0;
}

export function contentRange(header: string | null | undefined): { range: ByteRange; total: number } | null {
  const text = (header ?? '').trim().toLowerCase();
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(text);
  if (!m) return null;
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  const total = Number(m[3]);
  if (!(total > 0) || lo > hi || hi >= total) return null;
  return { range: [lo, hi], total };
}

export function rangeHeader(r: ByteRange): string {
  return `bytes=${r[0]}-${r[1]}`;
}

export function chunkName(name: string, total: number, r: ByteRange): string {
  return `.${name}.r${total}_${r[0]}-${r[1]}.chunk`;
}

export function parseChunk(file: string, name: string): { total: number; range: ByteRange } | null {
  const head = `.${name}.r`;
  if (!file.startsWith(head) || !file.endsWith('.chunk')) return null;
  const m = /^(\d+)_(\d+)-(\d+)$/.exec(file.slice(head.length, -6));
  if (!m) return null;
  const total = Number(m[1]);
  const lo = Number(m[2]);
  const hi = Number(m[3]);
  return lo <= hi && hi < total ? { total, range: [lo, hi] } : null;
}

export function hlsWindow(budget: number, avgPiece: number): number {
  const piece = Math.max(65_536, avgPiece > 0 ? avgPiece : 2_097_152);
  const fits = Math.max(1, Math.floor(HLS_HELD_BYTES / piece));
  return Math.max(1, Math.min(connections(budget), fits));
}

/** Seconds before the next request may start. */
export function wait(lastStart: number, gapMs: number, now: number): number {
  if (gapMs <= 0 || lastStart <= 0) return 0;
  return Math.max(0, lastStart + gapMs / 1000 - now);
}

/**
 * A site's connection budget: SITE_CONNECTIONS, or the site's own declared limit when lower (never more than a
 * browser opens, never more than the site asked for).
 */
export function siteBudget(declared: number | undefined): number {
  return typeof declared === 'number' && Number.isFinite(declared) && declared >= 1 ? Math.min(SITE_CONNECTIONS, Math.floor(declared)) : SITE_CONNECTIONS;
}
