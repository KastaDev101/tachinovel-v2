/**
 * ERO › Downloads, the app's queue: the engine (download-queue.ts) wired to the native downloader
 * (GalleryDownloader.swift) and the media service. It runs in the core (core.ts: native timers, `__native.transfers`),
 * so it moves on to the next post with the screen off and the page frozen. App builds whose core can't drive the
 * native downloader run the same code in the page (src/ui/media/download-queue.ts, TachiNative as the transfers).
 *
 *   media.sources → media.post → media.video (per video) → native files (photos, videos, cover) → media.downloadAdd
 *   → each video measured beside the queue (transfers.videoInfo → media.downloadUpdate)
 *
 * Things only the page keeps (ERO › Download Problems, the queue log) are handed over through `problem` / `log`.
 */
import type { MediaPost, MediaPostDetail, MediaStream } from './contract.ts';
import { createDownloadQueue, DlError, FINISHING_MAX_MS, HIDDEN_WATCHDOG_MS, MAX_LANES, type DlItem, type DlResult, type RunControl } from './download-queue.ts';
import { FOREGROUND_ONLY, FOREGROUND_ONLY_MESSAGE } from '../download-codes.ts';
import { sleep, type Timers } from '../downloads/timers.ts';

export interface DlSource {
  id: string;
  imageHeaders?: Record<string, string>;
}
/** A file the native side left out (GalleryDownloadSkip). */
export interface NativeSkip {
  name: string;
  code: string;
  message: string;
  detail?: Record<string, string>;
}
export interface NativeStatus {
  active: boolean;
  done: number;
  total: number;
  fraction: number;
  /** Bytes received by the running download (saved files + in flight); absent from older native sides. */
  bytes?: number;
  /** From the folder's manifest: true = every file saved or skipped; false = partly; absent = no manifest (older). */
  complete?: boolean;
  /** Files listed in the manifest and not on disk. */
  missing?: number;
  files: { name: string; bytes: number }[];
}
export interface NativeFilesRequest {
  id: string;
  files: { url: string; headers: Record<string, string>; name: string; retag?: boolean; hls?: boolean }[];
  cellular: boolean;
  /** HLS pieces fetched at once inside this post's lane (1-4; Manhwa chapters leave it out). */
  parallel?: number;
  site: string;
  connections: number;
  gapMs: number;
}
export interface NativeFilesResult {
  dir: string;
  files: { name: string; path: string; bytes: number; problem?: string }[];
  skipped?: NativeSkip[];
}
/** The native downloader as the runner uses it (the core's `__native.transfers`, or TachiNative in the page). */
export interface GalleryTransfers {
  /** Progress arrives through `onProgress` (the runner's own, for this id; `done` = files saved so far). */
  files(req: NativeFilesRequest, onProgress: (fraction: number, bytes?: number, done?: number) => void): Promise<NativeFilesResult>;
  cancel(id: string, keep: boolean): Promise<unknown>;
  status(id: string): Promise<NativeStatus>;
  active(): Promise<string[]>;
  videoInfo?(id: string, name: string): Promise<{ width: number; height: number; duration?: number; fps?: number } | null>;
}
/** An ERO › Download Problems record (src/ui/media/download-problems.ts keeps them). */
export interface ProblemNote {
  id: string;
  sourceId: string;
  postId: string;
  title: string;
  code: string;
  message: string;
  detail: Record<string, string>;
  tries: number;
  /** 'fps60': the post is saved; making its 60 fps version failed (fps60.ts). */
  outcome: 'retrying' | 'gave-up' | 'partial' | 'fps60';
  post: MediaPost;
  at: number;
}
export type QueueLogKind = 'retry' | 'skip' | 'adopt' | 'drop' | 'watchdog' | 'cancel' | 'clean' | 'format' | 'pause';

export interface GalleryRunnerDeps {
  /** The media service's calls (media.sources, media.post, media.video, media.downloadPace, …). */
  call<T>(method: string, args?: Record<string, unknown>): Promise<T>;
  transfers: GalleryTransfers;
  store: { load(): { items: DlItem[]; paused: boolean } | null; save(p: { items: DlItem[]; paused: boolean }): void };
  /** "Download on Wi-Fi only" (default on). */
  wifiOnly(): boolean;
  timers: Timers;
  now(): number;
  log(kind: QueueLogKind, id: string, why: string): void;
  problem(p: ProblemNote): void;
  busy?(on: boolean): void;
  /** A post moved (bytes arrived) or finished: the screen-off keep-alive's sign of life. */
  moved?(): void;
  finished?(id: string, r: DlResult): void;
  /** A post left the line without being saved (skipped after its tries, removed, cancelled). */
  failed?(id: string, err: unknown): void;
  measured?(id: string): void;
  /** Steps that need the app on screen were refused since `mark` (src/core/downloads/foreground.ts). */
  foreground?: { mark(): number; refusedSince(mark: number): boolean };
  hidden?(): boolean;
  /**
   * The runner's timers keep running in the background (the core's native timers): the watchdog judges there too, with
   * HIDDEN_WATCHDOG_MS (iOS may hold a transfer back for a while). The page runner leaves it out (its timers sleep).
   */
  timersRunHidden?: boolean;
  watchdogMs?: number;
}

const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err));
const isUnimplemented = (err: unknown): boolean => codeOf(err) === 'UNIMPLEMENTED' || /not implemented/i.test(messageOf(err));

/** A failure's detail (native GalleryDownloadFailure.detail, or a plugin rejection's data.detail) as strings. */
export function problemDetailOf(err: unknown): Record<string, string> {
  const e = err as { detail?: unknown; data?: { detail?: unknown } } | null;
  const raw = e?.detail ?? e?.data?.detail;
  const out: Record<string, string> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      out[k] = (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 600);
    }
  }
  return out;
}

/** The same failure with the runner's own context added to its detail (message, code and `fatal` unchanged). */
export function annotate(err: unknown, extra: Record<string, string>): DlError {
  const detail = { ...problemDetailOf(err) };
  for (const [k, v] of Object.entries(extra)) if (detail[k] === undefined) detail[k] = v;
  const out = new DlError(messageOf(err), codeOf(err) || 'FAILED', err instanceof DlError && err.fatal, detail);
  if (err instanceof DlError) {
    if (err.retryAfterMs !== undefined) out.retryAfterMs = err.retryAfterMs;
    if (err.reason !== undefined) out.reason = err.reason;
  }
  return out;
}

/** "hls ×1, mp4 ×2, photos 14" for a failure's detail. */
export function streamsLabel(files: { kind: 'photo' | 'video'; hls?: boolean; name: string }[]): string {
  const hls = files.filter((f) => f.hls).length;
  const whole = files.filter((f) => f.kind === 'video' && !f.hls).length;
  const photos = files.filter((f) => f.kind === 'photo' && !f.name.startsWith('cover.')).length;
  const bits = [hls ? `hls ×${hls}` : '', whole ? `video file ×${whole}` : '', photos ? `photos ${photos}` : ''].filter(Boolean);
  return bits.join(', ') || 'cover only';
}

export { FINISHING_MAX_MS };

/** A site's rate-limit window ending within this is waited out inside the try ('site-wait'); a longer one ends it. */
export const IN_PLACE_WAIT_MS = 90_000;

/** An address the site no longer accepts (an expired or refused signed link): a fresh one is asked once per try. */
const EXPIRED = /^HTTP_(401|403|410)$/;

/**
 * An adapter's own "rate limit reached" (reason 'rate-limited', with the window's end as retryAfterMs, e.g. the X
 * adapter's spent operation window) as the queue's THROTTLED: the source waits for that end and no try is used.
 */
export function asThrottle(err: unknown): DlError | null {
  const e = err as { reason?: unknown; retryAfterMs?: unknown; code?: unknown } | null;
  if (e?.reason !== 'rate-limited' && e?.code !== 'RATE_LIMITED') return null;
  const ms = typeof e.retryAfterMs === 'number' && Number.isFinite(e.retryAfterMs) && e.retryAfterMs >= 0 ? e.retryAfterMs : undefined;
  const out = new DlError(messageOf(err), 'THROTTLED', false, { ...problemDetailOf(err), ...(ms !== undefined ? { 'site.retryAfter': `${Math.round(ms / 1000)} s` } : {}) });
  out.reason = 'rate-limited';
  if (ms !== undefined) out.retryAfterMs = ms;
  return out;
}

/**
 * The watchdog's second opinion from the native status: moving when its numbers changed since the last look, or while
 * the native side is still active with every file done (the post's checking phase sends no progress; a minute of it
 * used to be taken for a stall, which cancelled the post and, after 3 tries, deleted it).
 */
export function nativeMoving(st: Pick<NativeStatus, 'active' | 'done' | 'total' | 'fraction' | 'bytes'>, before: string | undefined, finishingSince: number | undefined, now: number): { moving: boolean; mark: string; finishing: boolean } {
  // Bytes when the native side reports them (a multi-GB file moves less than 0.0001 of its fraction per look on a
  // slow line), else the fraction finely.
  const mark = `${st.active}/${st.done}/${typeof st.bytes === 'number' && st.bytes > 0 ? `b${st.bytes}` : st.fraction.toFixed(6)}`;
  const finishing = st.active && st.total > 0 && st.done >= st.total;
  if (finishing) return { moving: finishingSince === undefined || now - finishingSince < FINISHING_MAX_MS, mark, finishing };
  return { moving: st.active && before !== mark, mark, finishing };
}

/** Expected bytes of a post from its list data: a video by its length (about 0.6 MB a second), else its photos. */
export function expectedBytes(post: MediaPost): number {
  if (post.hasVideo) return post.durationSec && post.durationSec > 0 ? post.durationSec * 0.6e6 : 60e6;
  return Math.max(1, post.photoCount ?? 10) * 0.8e6;
}

function fileExt(url: string, fallback: string): string {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*([^?#]*)/i.exec(url)?.[1] ?? url.split(/[?#]/)[0] ?? '';
  const e = /\.([a-z0-9]{2,4})$/i.exec(path)?.[1]?.toLowerCase();
  return e && ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'mp4', 'm4v', 'mov'].includes(e) ? e : fallback;
}

type FileSpec = { url: string; headers: Record<string, string>; name: string; kind: 'photo' | 'video'; retag?: boolean; hls?: boolean };

/** Network and heat (GalleryPower.swift): cellular only (no Wi-Fi), and the phone's temperature. */
export interface PowerNow {
  cellular?: unknown;
  thermal?: unknown;
}

export function createGalleryRunner(d: GalleryRunnerDeps) {
  const SOURCES_TTL = 60_000;
  let sourcesCache: { at: number; list: DlSource[] } | null = null;
  /** Post pages already loaded when the post was tapped (used once, never stored). */
  const details = new Map<string, MediaPostDetail>();
  const net = { cellular: false, thermal: 'nominal' };
  const lastSeen = new Map<string, string>();
  const finishingSince = new Map<string, number>();
  const capCache = new Map<string, Promise<number>>();

  const withTimeout = <T>(p: Promise<T>, ms: number, message: string): Promise<T> => {
    let timer: unknown = null;
    const limit = new Promise<never>((_, reject) => {
      timer = d.timers.set(ms, () => reject(new DlError(message, 'TIMEOUT')));
    });
    return Promise.race([p, limit]).finally(() => d.timers.clear(timer));
  };

  /**
   * A site call (post page, video address) that waits out a short rate-limit window in place: the adapter said its
   * window ends within IN_PLACE_WAIT_MS, so the try shows 'site-wait' until then and asks again (up to 3 times). A
   * longer window ends the try as THROTTLED (the whole source waits; no try used).
   */
  const sitePaced = async <T>(ctl: RunControl, back: 'post' | 'address', f: () => Promise<T>): Promise<T> => {
    for (let n = 0; ; n++) {
      try {
        return await f();
      } catch (err) {
        const ms = asThrottle(err)?.retryAfterMs;
        if (ms === undefined || ms > IN_PLACE_WAIT_MS || n >= 3 || ctl.aborted()) throw err;
        ctl.phase('site-wait', { until: d.now() + ms });
        await sleep(d.timers, ms + 250);
        if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
        ctl.phase(back);
      }
    }
  };

  const sourceFor = async (id: string): Promise<DlSource | undefined> => {
    if (!sourcesCache || d.now() - sourcesCache.at > SOURCES_TTL) {
      const list = await withTimeout(d.call<DlSource[]>('media.sources'), 30_000, 'The gallery sources took too long to load');
      sourcesCache = { at: d.now(), list: Array.isArray(list) ? list : [] };
    }
    return sourcesCache.list.find((s) => s.id === id);
  };

  /** The post's videos (whole files, or HLS saved as one MP4 natively), photos and cover, as download specs. */
  const filesOf = async (source: DlSource, post: MediaPost, det: MediaPostDetail, ctl: RunControl): Promise<FileSpec[]> => {
    const headers: Record<string, string> = source.imageHeaders ?? {};
    const files: FileSpec[] = [];
    for (let i = 0; i < det.videos.length; i++) {
      const v = det.videos[i];
      if (!v) continue;
      ctl.phase('address');
      const s = await sitePaced(ctl, 'address', () => withTimeout(d.call<MediaStream>('media.video', { sourceId: source.id, ref: v.ref }), 60_000, 'The video address took too long to load'));
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      const n = String(i + 1).padStart(2, '0');
      if (s.type === 'hls') files.push({ url: s.url, headers: s.headers ?? {}, name: `v${n}.mp4`, kind: 'video', hls: true });
      else files.push({ url: s.url, headers: s.headers ?? {}, name: `v${n}.${fileExt(s.url, 'mp4')}`, kind: 'video', ...(s.retag ? { retag: true } : {}) });
    }
    det.photos.forEach((ph, i) => files.push({ url: ph.url, headers, name: `p${String(i + 1).padStart(3, '0')}.${fileExt(ph.url, 'jpg')}`, kind: 'photo' }));
    // The cover too (cover.*), so the Downloads tile has a picture offline even for a video-only post.
    const coverUrl = post.cover ?? det.cover;
    if (files.length && coverUrl && /^https:/i.test(coverUrl)) files.push({ url: coverUrl, headers, name: `cover.${fileExt(coverUrl, 'jpg')}`, kind: 'photo' });
    return files;
  };

  /** A download of `id` the native side is still running (after a restart): follow it until it ends. */
  const adopt = async (id: string, ctl: RunControl): Promise<void> => {
    d.log('adopt', id, 'still running natively: following it');
    for (;;) {
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      const st = await d.transfers.status(id).catch((err: unknown) => (isUnimplemented(err) ? null : undefined));
      if (st === null) return void (await sleep(d.timers, 3000)); // an older build: just try again a little later
      if (st && !st.active) return;
      if (st) ctl.progress(st.fraction);
      await sleep(d.timers, 2000);
    }
  };

  /** The native files; a BUSY id (still running natively) is adopted, then asked again (finished files return at once). */
  const nativeDownload = async (id: string, files: FileSpec[], ctl: RunControl, site: { site: string; connections: number; gapMs: number }): Promise<NativeFilesResult> => {
    for (let round = 0; round < 4; round++) {
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      try {
        const list = files.map(({ url, headers, name, retag, hls }) => ({ url, headers, name, ...(retag ? { retag } : {}), ...(hls ? { hls } : {}) }));
        ctl.phase('download');
        return await d.transfers.files({ id, files: list, cellular: !d.wifiOnly(), parallel: Math.min(4, site.connections), ...site }, (f, bytes, done) => {
          // Every file saved: the native side checks / rewrites them now and sends no progress (finishing).
          if (typeof done === 'number' && done >= files.length && f < 1) ctl.phase('finishing');
          ctl.progress(f, bytes);
          d.moved?.();
        });
      } catch (err) {
        if (codeOf(err) !== 'BUSY') throw err;
        ctl.phase('download');
        await adopt(id, ctl);
      }
    }
    throw new DlError('This download stayed busy', 'BUSY');
  };

  /** A video the native side left out of a post that was otherwise saved: kept in Download Problems ('partial'). */
  const noteSkipped = (item: DlItem, sk: NativeSkip, count: number): void => {
    d.problem({
      id: item.id,
      sourceId: item.sourceId,
      postId: item.post.id,
      title: item.post.title,
      code: sk.code,
      message: sk.message,
      detail: { ...(sk.detail ?? {}), file: sk.name, 'page.step': 'native download', ...(count > 1 ? { leftOut: `${count} files` } : {}) },
      tries: item.tries,
      outcome: 'partial',
      post: item.post,
      at: d.now(),
    });
  };

  /** A failed try of a post, kept in Download Problems. */
  const noteFailure = (item: DlItem, err: unknown, final: boolean): void => {
    d.problem({
      id: item.id,
      sourceId: item.sourceId,
      postId: item.post.id,
      title: item.post.title,
      code: codeOf(err) || 'FAILED',
      message: messageOf(err),
      detail: problemDetailOf(err),
      tries: item.tries,
      outcome: final ? 'gave-up' : 'retrying',
      post: item.post,
      at: d.now(),
    });
  };

  /** After a post is saved: each video's real size and frame rate, kept for the Downloads quality pill. */
  const measure = async (id: string, files: { name: string; kind: 'photo' | 'video' }[]): Promise<void> => {
    const t = d.transfers;
    if (!t.videoInfo) return;
    for (const v of files) {
      if (v.kind !== 'video') continue;
      const r = await withTimeout(t.videoInfo(id, v.name), 10_000, 'measuring took too long').catch(() => null);
      if (!r || !(r.width > 0) || !(r.height > 0)) continue;
      await d.call('media.downloadUpdate', { id, name: v.name, width: r.width, height: r.height, ...(r.fps && r.fps > 0 ? { fps: r.fps } : {}) }).catch(() => undefined);
    }
  };

  const steps = async (item: DlItem, ctl: RunControl, at: (step: string) => void, saw: (streams: string) => void): Promise<DlResult> => {
    ctl.phase('start');
    const source = await sourceFor(item.sourceId);
    if (!source) throw new DlError('Its gallery source was removed', 'NO_SOURCE', true);
    if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
    at('post page');
    ctl.phase('post');
    const det = details.get(item.id) ?? (await sitePaced(ctl, 'post', () => withTimeout(d.call<MediaPostDetail>('media.post', { sourceId: item.sourceId, postId: item.post.id, peek: true }), 60_000, 'The post took too long to load')));
    if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
    at('video address');
    const files = await filesOf(source, item.post, det, ctl);
    saw(streamsLabel(files));
    if (!files.length) throw new DlError('Nothing to download in this post.', 'EMPTY', true);
    ctl.progress(0);
    at('native download');
    // The site's allowance: its posts downloading at once share it natively, request by request (GalleryDownloader).
    const pace = await d.call<{ connections?: number; gapMs?: number } | null>('media.downloadPace', { sourceId: item.sourceId }).catch(() => null);
    const site = { site: `media:${item.sourceId}`, connections: pace?.connections ?? 2, gapMs: pace?.gapMs ?? 0 };
    let res: NativeFilesResult;
    try {
      res = await nativeDownload(item.id, files, ctl, site);
    } catch (err) {
      // The video's address expired or was refused mid-download (a signed CDN link): ask the site for a fresh one once
      // and go on in this try (the saved chunks are kept natively, so it resumes), instead of a stall or a used try.
      if (!EXPIRED.test(codeOf(err)) || !det.videos.length || ctl.aborted()) throw err;
      const http = Number(codeOf(err).slice(5));
      ctl.phase('address', { http });
      d.log('retry', item.id, `the video address was refused (HTTP ${http}): asking the site for a fresh one`);
      at('fresh video address');
      const fresh = await filesOf(source, item.post, det, ctl);
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      at('native download (fresh address)');
      res = await nativeDownload(item.id, fresh, ctl, site);
    }
    if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
    const skipped = res.skipped ?? [];
    // Every video and photo was left out (at most the cover saved): keep nothing and say why.
    if (skipped.length && !res.files.some((f) => !f.name.startsWith('cover.'))) {
      await d.transfers.cancel(item.id, false).catch(() => undefined);
      const first = skipped[0];
      throw new DlError(first?.message ?? 'This video can’t be downloaded.', first?.code ?? 'SKIPPED', true, { ...(first?.detail ?? {}), ...(first ? { file: first.name } : {}) });
    }
    // Saved, but some videos were left out: each one is kept in Download Problems too.
    for (const sk of skipped) noteSkipped(item, sk, skipped.length);
    at('record');
    ctl.phase('record');
    for (const f of res.files) if (f.problem) d.log('format', `${item.id}/${f.name}`, f.problem);
    const note = res.files.find((f) => f.problem?.startsWith('Saved at '))?.problem;
    const kinds = new Map(files.map((f) => [f.name, f.kind]));
    const len =
      det.durationSec ??
      item.post.durationSec ??
      (det.videos.length ? ((await d.call<Record<string, number> | null>('media.lengths', { sourceId: item.sourceId, ids: [item.post.id] }).catch(() => null)) ?? {})[item.post.id] : undefined);
    const keep: MediaPost = { ...item.post, ...(len !== undefined ? { durationSec: len } : {}), ...(item.post.cover || !det.cover ? {} : { cover: det.cover }), ...(det.photos.length ? { photoCount: det.photos.length } : {}) };
    await d.call('media.downloadAdd', { sourceId: item.sourceId, post: keep, id: item.id, files: res.files.map((f) => ({ name: f.name, bytes: f.bytes, kind: kinds.get(f.name) ?? 'photo' })) });
    details.delete(item.id);
    // Measured beside the queue: the lane is free for the next post at once (it reads the saved files only).
    const measured = res.files.map((f) => ({ name: f.name, kind: kinds.get(f.name) ?? 'photo' }));
    if (measured.some((f) => f.kind === 'video'))
      void withTimeout(measure(item.id, measured), 45_000, 'measuring took too long')
        .catch(() => undefined)
        .then(() => d.measured?.(item.id));
    const reason = skipped[0]?.message;
    return { skipped: skipped.length, ...(reason ? { reason } : {}), ...(note ? { note } : {}) };
  };

  const run = async (item: DlItem, ctl: RunControl): Promise<DlResult> => {
    let step = 'source';
    let streams = '';
    const mark = d.foreground?.mark() ?? 0;
    try {
      return await steps(item, ctl, (s) => (step = s), (s) => (streams = s));
    } catch (err) {
      // A step needed the app on screen while it was in the background: the post waits for the app (no try used).
      if (d.foreground?.refusedSince(mark) && codeOf(err) !== 'CANCELLED') throw new DlError(FOREGROUND_ONLY_MESSAGE, FOREGROUND_ONLY);
      const extra = { 'page.step': step, ...(streams ? { streams } : {}) };
      // The site's own rate limit (its window is spent): the queue waits for the window's end, no try used.
      const limited = asThrottle(err);
      if (limited) throw annotate(limited, extra);
      throw annotate(err, extra);
    }
  };

  const listedIds = async (): Promise<Set<string>> => new Set((await d.call<{ id: string }[]>('media.downloads').catch((): { id: string }[] => [])).map((x) => x.id));

  /** The source's own limit of downloads at once (its adapter's rate hint), default 3. */
  const hostCapOf = (sourceId: string): Promise<number> => {
    let p = capCache.get(sourceId);
    if (!p) {
      p = d
        .call<{ maxConcurrent?: number }>('media.sourceRate', { sourceId })
        .then((r) => (typeof r?.maxConcurrent === 'number' && r.maxConcurrent >= 1 ? Math.min(MAX_LANES, Math.floor(r.maxConcurrent)) : 3))
        .catch(() => 3);
      capCache.set(sourceId, p);
    }
    return p;
  };

  const queue = createDownloadQueue({
    run,
    abort: async (item, why) => {
      // A watchdog or pause keeps what is saved (the next try resumes); remove/stop deletes a post never recorded.
      const keep = why === 'watchdog' || why === 'pause' || (await listedIds()).has(item.id);
      await d.transfers.cancel(item.id, keep);
    },
    discard: async (item) => {
      await d.transfers.cancel(item.id, (await listedIds()).has(item.id)).catch(() => undefined);
    },
    moving: async (item) => {
      const st = await d.transfers.status(item.id);
      const r = nativeMoving(st, lastSeen.get(item.id), finishingSince.get(item.id), d.now());
      lastSeen.set(item.id, r.mark);
      if (!r.finishing) finishingSince.delete(item.id);
      else if (!finishingSince.has(item.id)) finishingSince.set(item.id, d.now());
      return r.moving;
    },
    load: () => d.store.load(),
    save: (p) => d.store.save(p),
    log: (kind, id, why) => d.log(kind, id, why),
    busy: (on) => d.busy?.(on),
    failed: (item, err, final) => {
      noteFailure(item, err, final);
      if (final) d.failed?.(item.id, err);
    },
    finished: (item, r) => {
      d.moved?.();
      d.finished?.(item.id, r);
    },
    ...(d.hidden ? { hidden: () => d.hidden?.() === true } : {}),
    ...(d.hidden && d.timersRunHidden ? { hiddenWatchdogMs: HIDDEN_WATCHDOG_MS } : {}),
    hostCap: (sourceId) => hostCapOf(sourceId),
    laneCap: () => (net.thermal === 'serious' || net.thermal === 'critical' ? 2 : net.cellular ? 3 : MAX_LANES),
    blocked: () => (net.cellular && d.wifiOnly() ? 'Waiting for Wi-Fi' : null),
    sizeOf: (item) => expectedBytes(item.post),
    now: () => d.now(),
    timers: d.timers,
    ...(d.watchdogMs ? { watchdogMs: d.watchdogMs } : {}),
  });

  return {
    queue,
    /** Network or heat changed (GalleryPower.swift). */
    power(p: PowerNow): void {
      if (typeof p.cellular === 'boolean') net.cellular = p.cellular;
      if (typeof p.thermal === 'string') net.thermal = p.thermal;
      queue.poke();
    },
    /** Adds a post to the line (`detail`: its page, when the screen already loaded it). */
    add(o: { sourceId: string; post: MediaPost; id: string; detail?: MediaPostDetail; front?: boolean }): { status: 'added' | 'queued'; done: Promise<DlResult> } {
      if (o.detail && !queue.has(o.id)) details.set(o.id, o.detail);
      const r = queue.add({ id: o.id, sourceId: o.sourceId, post: o.post, size: expectedBytes(o.post), ...(o.front ? { front: true } : {}) });
      return { status: r.status, done: r.done };
    },
    /**
     * Which of `ids` are truly downloaded: recorded in Downloads AND every file of the folder's manifest on disk (a post
     * cut off mid-download is not). Without a manifest (saved by an older build) the record alone counts.
     */
    async completeIds(ids: string[]): Promise<string[]> {
      const listed = await listedIds();
      const out: string[] = [];
      for (const id of ids) {
        if (!listed.has(id)) continue;
        const st = await d.transfers.status(id).catch(() => null);
        if (!st || (st.complete !== false && !(st.missing && st.missing > 0) && !st.active)) out.push(id);
      }
      return out;
    },
    /** Starts the line (once) and logs native downloads no queued post owns. */
    start(): void {
      queue.start();
      void d.transfers
        .active()
        .then((ids) => {
          for (const id of ids) if (!queue.has(id)) d.log('adopt', id, 'a native download with no queued post: left to finish');
        })
        .catch(() => undefined);
    },
  };
}

export type GalleryRunner = ReturnType<typeof createGalleryRunner>;
