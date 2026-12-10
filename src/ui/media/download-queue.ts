/**
 * ERO › Downloads: the ONE global download queue. Every download tap (a tile, a post page, Saved › Download All) only
 * adds posts to it, in the order tapped; it downloads strictly one post at a time, first in first out, and keeps going
 * while any screen is open or closed. It is kept in the app's own storage, so it resumes by itself after the app or
 * the page restarts (a post the native side is still downloading is adopted, not started again).
 *
 * Downloads never wait on Enhance: a finished post is measured and handed to the enhance queue (enhance-queue.ts),
 * which runs later, on its own, only while no download runs. Per post: up to 3 tries with a growing pause; a minute
 * without progress (the watchdog) stops that try; a post that fails 3 times is skipped with its reason, and the queue
 * goes on. Native side: GalleryDownloads.swift (files already saved are kept and skipped, so a retry resumes).
 *
 * The engine (createDownloadQueue) has no app imports of its own beyond types, so tests drive it with fakes.
 */
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { MediaPost, MediaPostDetail, MediaStream } from '../../core/media/contract.ts';
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { afterDownload, enhanceBusyFor, setDownloadActive } from './enhance-queue.ts';
import { logQueue } from './queue-log.ts';

/** The parts of a gallery source the queue needs. */
export interface DlSource {
  id: string;
  imageHeaders?: Record<string, string>;
}
export interface DlItem {
  /** The download id (folder name), e.g. "site3_12345". */
  id: string;
  sourceId: string;
  post: MediaPost;
  /** Tries used so far (kept across a restart). */
  tries: number;
  added: number;
}
export interface DlResult {
  skipped: number;
  reason?: string;
}
export interface DlState {
  current: DlItem | null;
  fraction: number;
  waiting: readonly DlItem[];
  paused: boolean;
  /** Posts finished (or skipped) since the queue was last empty: "Downloading done+1 of total". */
  done: number;
  total: number;
  /** The last post skipped after its tries, and why. */
  lastSkip: { title: string; reason: string } | null;
}

/** A failure; `fatal`: trying again can't help (nothing to save, the source is gone). */
export class DlError extends Error {
  readonly code: string;
  readonly fatal: boolean;
  constructor(message: string, code: string, fatal = false) {
    super(message);
    this.code = code;
    this.fatal = fatal;
  }
}

type AbortWhy = 'pause' | 'remove' | 'stop' | 'watchdog';
export interface RunControl {
  /** 0-1 over the post's files; also feeds the watchdog. */
  progress(fraction: number): void;
  /** True once this try was given up (watchdog, pause, remove): stop before the next native call. */
  aborted(): boolean;
}
interface Persisted {
  items: DlItem[];
  paused: boolean;
}
export interface QueueDeps {
  run(item: DlItem, ctl: RunControl): Promise<DlResult>;
  /** Stops the native work of a try (watchdog/pause keep the saved files; remove/stop may delete them). */
  abort(item: DlItem, why: AbortWhy): Promise<void>;
  /** After the last try failed: deletes what a never-recorded post left behind. */
  discard(item: DlItem): Promise<void>;
  /** Second opinion before the watchdog fires: true when the native side still moves (events can be late). */
  moving?(item: DlItem): Promise<boolean>;
  load(): Persisted | null;
  save(p: Persisted): void;
  log(kind: 'retry' | 'skip' | 'adopt' | 'watchdog' | 'cancel', id: string, why: string): void;
  /** True while a post downloads (enhance stays off meanwhile). */
  busy?(on: boolean): void;
  finished?(item: DlItem, result: DlResult): void;
  hidden?(): boolean;
  watchdogMs?: number;
  backoffMs?: readonly number[];
  maxTries?: number;
}

interface Waiter {
  promise: Promise<DlResult>;
  resolve(r: DlResult): void;
  reject(e: unknown): void;
}

function codeOf(err: unknown): string {
  const e = err as { code?: unknown } | null;
  return typeof e?.code === 'string' ? e.code : '';
}

function messageOf(err: unknown): string {
  return String((err as { message?: unknown } | null)?.message ?? err);
}

function isUnimplemented(err: unknown): boolean {
  return codeOf(err) === 'UNIMPLEMENTED' || /not implemented|unimplemented/i.test(messageOf(err));
}

export function createDownloadQueue(deps: QueueDeps) {
  const watchdogMs = deps.watchdogMs ?? 60_000;
  const backoff = deps.backoffMs ?? [3000, 15_000, 45_000];
  const maxTries = deps.maxTries ?? 3;
  let items: DlItem[] = [];
  let paused = false;
  let current: DlItem | null = null;
  let fraction = 0;
  let done = 0;
  let lastSkip: DlState['lastSkip'] = null;
  let pumping = false;
  let started = false;
  /** Why the current try is being given up, set before its native work is stopped. */
  let abortWhy: AbortWhy | null = null;
  let kill: ((why: AbortWhy) => void) | null = null;
  let wake: (() => void) | null = null;
  const waiters = new Map<string, Waiter>();
  const watchers = new Set<() => void>();
  let notifyAt = 0;
  let busyNow = false;
  const setBusy = (on: boolean): void => {
    if (busyNow === on) return;
    busyNow = on;
    deps.busy?.(on);
  };
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;

  const changed = (): void => {
    notifyAt = Date.now();
    if (notifyTimer) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    for (const w of watchers) w();
  };
  /** Progress ticks: at most about twice a second. */
  const changedSoon = (): void => {
    if (notifyTimer) return;
    const wait = Math.max(0, 450 - (Date.now() - notifyAt));
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      changed();
    }, wait);
  };
  const persist = (): void => deps.save({ items: items.map((x) => ({ ...x })), paused });

  const waiterFor = (id: string): Waiter => {
    let w = waiters.get(id);
    if (!w) {
      let resolve!: (r: DlResult) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<DlResult>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      promise.catch(() => undefined); // nobody may be listening (a resumed post): never an unhandled rejection
      w = { promise, resolve, reject };
      waiters.set(id, w);
    }
    return w;
  };
  const settle = (id: string, r: { ok: DlResult } | { err: unknown }): void => {
    const w = waiters.get(id);
    if (!w) return;
    waiters.delete(id);
    if ('ok' in r) w.resolve(r.ok);
    else w.reject(r.err);
  };
  const cancelled = (): DlError => new DlError('Download cancelled', 'CANCELLED');

  const drop = (id: string): void => {
    items = items.filter((x) => x.id !== id);
  };

  /** One try of `item`: resolves or rejects once, even when the native side never answers. */
  const attempt = (item: DlItem): Promise<DlResult> =>
    new Promise<DlResult>((resolve, reject) => {
      let last = Date.now();
      let over = false;
      const end = (): boolean => {
        if (over) return false;
        over = true;
        clearInterval(timer);
        kill = null;
        return true;
      };
      kill = (why) => {
        if (!end()) return;
        reject(new DlError(why === 'watchdog' ? 'No progress for a minute' : 'Download stopped', why === 'watchdog' ? 'WATCHDOG' : 'ABORTED'));
        void deps.abort(item, why).catch(() => undefined);
      };
      const timer = setInterval(
        () => {
          if (over) return;
          if (deps.hidden?.()) {
            last = Date.now(); // timers sleep in the background: never judge a try by time spent there
            return;
          }
          if (Date.now() - last < watchdogMs) return;
          const check = deps.moving ? deps.moving(item).catch(() => false) : Promise.resolve(false);
          void check.then((moving) => {
            if (over) return;
            if (moving) {
              last = Date.now();
              return;
            }
            deps.log('watchdog', item.id, 'no progress for a minute');
            kill?.('watchdog');
          });
        },
        Math.max(250, Math.min(5000, watchdogMs / 4)),
      );
      const ctl: RunControl = {
        progress: (f) => {
          if (over) return;
          last = Date.now();
          if (current?.id === item.id) {
            fraction = Math.min(1, Math.max(0, f));
            changedSoon();
          }
        },
        aborted: () => over,
      };
      deps.run(item, ctl).then(
        (r) => {
          if (end()) resolve(r);
        },
        (e: unknown) => {
          if (end()) reject(e instanceof Error ? e : new DlError(messageOf(e), codeOf(e) || 'FAILED'));
        },
      );
    });

  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(t);
        wake = null;
        resolve();
      };
    });

  /** Runs the first post until it is done, skipped, removed or paused. */
  const runFirst = async (item: DlItem): Promise<void> => {
    for (;;) {
      abortWhy = null;
      item.tries++;
      persist();
      try {
        const r = await attempt(item);
        drop(item.id);
        done++;
        persist();
        settle(item.id, { ok: r });
        deps.finished?.(item, r);
        return;
      } catch (err) {
        const why = abortWhy as AbortWhy | null;
        abortWhy = null;
        if (why === 'pause') {
          item.tries = Math.max(0, item.tries - 1); // a pause is not a failed try
          persist();
          return;
        }
        if (why === 'remove' || why === 'stop' || !items.some((x) => x.id === item.id)) {
          settle(item.id, { err: cancelled() });
          return;
        }
        if (codeOf(err) === 'CANCELLED') {
          // Cancelled on the native side by someone else (a tile's stop): the post leaves the line.
          deps.log('cancel', item.id, 'cancelled');
          drop(item.id);
          persist();
          settle(item.id, { err });
          return;
        }
        const fatal = (err instanceof DlError && err.fatal) || isUnimplemented(err);
        if (fatal || item.tries >= maxTries) {
          const reason = messageOf(err);
          deps.log('skip', item.id, `${fatal ? '' : `after ${item.tries} tries: `}${reason}`);
          lastSkip = { title: item.post.title || 'A post', reason };
          drop(item.id);
          done++;
          persist();
          await deps.discard(item).catch(() => undefined);
          settle(item.id, { err });
          return;
        }
        deps.log('retry', item.id, `try ${item.tries} of ${maxTries} failed: ${messageOf(err)}`);
        fraction = 0;
        changed();
        await sleep(backoff[Math.min(item.tries - 1, backoff.length - 1)] ?? 3000);
        if (!items.some((x) => x.id === item.id)) {
          settle(item.id, { err: cancelled() }); // removed or stopped while waiting
          return;
        }
        if (paused || items[0]?.id !== item.id) return; // paused or moved back while waiting
      }
    }
  };

  const pump = async (): Promise<void> => {
    if (pumping || !started) return;
    pumping = true;
    try {
      while (!paused && items.length) {
        const item = items[0] as DlItem;
        current = item;
        fraction = 0;
        setBusy(true);
        changed();
        await runFirst(item);
        current = null;
        fraction = 0;
        changed();
      }
    } finally {
      pumping = false;
      current = null;
      if (!items.length) done = 0;
      setBusy(false);
      changed();
    }
  };

  /** Gives up the current try for `why` (its native work stops). */
  const abortCurrent = (why: AbortWhy): void => {
    if (!current) return;
    abortWhy = why;
    if (kill) kill(why);
    else wake?.(); // between tries: wake the backoff wait so the loop sees the change now
  };

  const api = {
    watchers,
    /** Loads the saved line and starts it (once). */
    start(): void {
      if (started) return;
      started = true;
      const saved = deps.load();
      if (saved) {
        const have = new Set(items.map((x) => x.id));
        items = [...saved.items.filter((x) => x && typeof x.id === 'string' && !have.has(x.id)), ...items];
        paused = paused || saved.paused;
        if (saved.items.length) deps.log('adopt', saved.items[0]?.id ?? '', `resumed ${saved.items.length} queued after a restart`);
      }
      changed();
      void pump();
    },
    /**
     * Adds a post at the end. 'queued': it was already in line (nothing added). `ahead`: posts before it.
     * `done` settles when it is downloaded (rejects when it is skipped, removed or cancelled).
     */
    add(item: Omit<DlItem, 'tries' | 'added'>): { status: 'added' | 'queued'; ahead: number; done: Promise<DlResult> } {
      const at = items.findIndex((x) => x.id === item.id);
      if (at >= 0) return { status: 'queued', ahead: at, done: waiterFor(item.id).promise };
      items.push({ ...item, tries: 0, added: Date.now() });
      persist();
      changed();
      const w = waiterFor(item.id);
      void pump();
      return { status: 'added', ahead: items.length - 1, done: w.promise };
    },
    has(id: string): boolean {
      return items.some((x) => x.id === id);
    },
    /** Resolves when `id` finishes (or rejects); undefined when it isn't in line. */
    waitFor(id: string): Promise<DlResult> | undefined {
      return items.some((x) => x.id === id) ? waiterFor(id).promise : undefined;
    },
    state(): DlState {
      return { current, fraction, waiting: items.filter((x) => x !== current), paused, done, total: done + items.length, lastSkip };
    },
    remove(id: string): void {
      if (!items.some((x) => x.id === id)) return;
      if (current?.id === id) {
        drop(id);
        persist();
        abortCurrent('remove');
      } else {
        drop(id);
        persist();
        settle(id, { err: cancelled() });
      }
      changed();
    },
    /** Moves a waiting post to the front: next after the current one (never interrupts it). */
    toFront(id: string): void {
      const at = items.findIndex((x) => x.id === id);
      if (at < 0 || items[at] === current) return;
      const [x] = items.splice(at, 1);
      if (!x) return;
      items.splice(current ? 1 : 0, 0, x);
      persist();
      changed();
    },
    pause(): void {
      if (paused) return;
      paused = true;
      persist();
      abortCurrent('pause');
      changed();
    },
    resume(): void {
      if (!paused) return;
      paused = false;
      persist();
      changed();
      void pump();
    },
    /** Empties the line and stops the current post. */
    stopAll(): void {
      const ids = items.map((x) => x.id);
      const cur = current?.id;
      items = [];
      paused = false;
      persist();
      if (cur) abortCurrent('stop');
      for (const id of ids) if (id !== cur) settle(id, { err: cancelled() });
      changed();
    },
    /** The native side cancelled `id` (a tile or post page tapped stop): a waiting post leaves the line. */
    cancelledNatively(id: string): void {
      if (!items.some((x) => x.id === id)) return;
      if (current?.id === id) return; // its own try rejects CANCELLED and is handled there
      drop(id);
      persist();
      deps.log('cancel', id, 'cancelled while waiting');
      settle(id, { err: cancelled() });
      changed();
    },
    /** Resolves once nothing runs and nothing waits (or the line is paused). For tests. */
    async idle(): Promise<void> {
      while (pumping || (!paused && items.length)) await new Promise((r) => setTimeout(r, 5));
    },
  };
  return api;
}

export type DownloadQueue = ReturnType<typeof createDownloadQueue>;

// ---------------------------------------------------------------------------------------------------------------
// The app's queue, wired to the native downloader (GalleryDownloads.swift) and the core.

/** Native calls newer than src/ui/native/prelude.ts's list (an older build rejects them UNIMPLEMENTED). */
interface NativeExtra {
  downloadFiles(opts: {
    id: string;
    files: { url: string; headers: Record<string, string>; name: string; retag?: boolean; hls?: boolean }[];
  }): Promise<{ dir: string; files: { name: string; path: string; bytes: number; convert?: boolean; problem?: string }[]; skipped?: { name: string; code: string; message: string }[] }>;
  cancelDownload(opts: { id: string; keep?: boolean }): Promise<void>;
  deleteDownload(opts: { id: string }): Promise<void>;
  downloadStatus(opts: { id: string }): Promise<NativeStatus>;
  activeDownloads(): Promise<{ ids: string[] }>;
  addListener(event: string, fn: (e: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}
export interface NativeStatus {
  active: boolean;
  done: number;
  total: number;
  fraction: number;
  /** From the folder's manifest: true = every file saved or skipped; false = partly; absent = no manifest (older). */
  complete?: boolean;
  /** Files listed in the manifest and not on disk. */
  missing?: number;
  files: { name: string; bytes: number }[];
}
const nx = TachiNative as unknown as NativeExtra;

const STORE_KEY = 'tachinovel.v2.downloadQueue';
const SOURCES_TTL = 60_000;
let sourcesCache: { at: number; list: DlSource[] } | null = null;
/** Post pages already loaded when the post was tapped (used once, never stored). */
const details = new Map<string, MediaPostDetail>();
const finishedListeners = new Set<(id: string, r: DlResult) => void>();

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DlError(message, 'TIMEOUT')), ms);
  });
  return Promise.race([p, limit]).finally(() => clearTimeout(timer));
}

function fileExt(url: string, fallback: string): string {
  let path: string;
  try {
    path = new URL(url, 'https://x/').pathname;
  } catch {
    return fallback;
  }
  const e = /\.([a-z0-9]{2,4})$/i.exec(path)?.[1]?.toLowerCase();
  return e && ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'mp4', 'm4v', 'mov'].includes(e) ? e : fallback;
}

async function sourceFor(id: string): Promise<DlSource | undefined> {
  if (!sourcesCache || Date.now() - sourcesCache.at > SOURCES_TTL) {
    const list = await withTimeout(callCore<DlSource[]>('media.sources'), 30_000, 'The gallery sources took too long to load');
    sourcesCache = { at: Date.now(), list: Array.isArray(list) ? list : [] };
  }
  return sourcesCache.list.find((s) => s.id === id);
}

type FileSpec = { url: string; headers: Record<string, string>; name: string; kind: 'photo' | 'video'; retag?: boolean; hls?: boolean };

/** The post's videos (whole files, or HLS saved as one MP4 natively), photos and cover, as download specs. */
async function filesOf(source: DlSource, post: MediaPost, d: MediaPostDetail, ctl: RunControl): Promise<FileSpec[]> {
  const headers: Record<string, string> = source.imageHeaders ?? {};
  const files: FileSpec[] = [];
  for (let i = 0; i < d.videos.length; i++) {
    const v = d.videos[i];
    if (!v) continue;
    const s = await withTimeout(callCore<MediaStream>('media.video', { sourceId: source.id, ref: v.ref }), 60_000, 'The video address took too long to load');
    if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
    const n = String(i + 1).padStart(2, '0');
    if (s.type === 'hls') files.push({ url: s.url, headers: s.headers ?? {}, name: `v${n}.mp4`, kind: 'video', hls: true });
    else files.push({ url: s.url, headers: s.headers ?? {}, name: `v${n}.${fileExt(s.url, 'mp4')}`, kind: 'video', ...(s.retag ? { retag: true } : {}) });
  }
  d.photos.forEach((ph, i) => files.push({ url: ph.url, headers, name: `p${String(i + 1).padStart(3, '0')}.${fileExt(ph.url, 'jpg')}`, kind: 'photo' }));
  // The cover too (cover.*), so the Downloads tile has a picture offline even for a video-only post.
  const coverUrl = post.cover ?? d.cover;
  if (files.length && coverUrl && /^https:/i.test(coverUrl)) files.push({ url: coverUrl, headers, name: `cover.${fileExt(coverUrl, 'jpg')}`, kind: 'photo' });
  return files;
}

const sleepMs = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A download of `id` the native side is still running (after a page reload): follow it until it ends. */
async function adopt(id: string, ctl: RunControl): Promise<void> {
  logQueue('dl', 'adopt', id, 'still running natively: following it');
  for (;;) {
    if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
    const st = await nx.downloadStatus({ id }).catch((err: unknown) => (isUnimplemented(err) ? null : undefined));
    if (st === null) return void (await sleepMs(3000)); // an older build: just try again a little later
    if (st && !st.active) return;
    if (st) ctl.progress(st.fraction);
    await sleepMs(2000);
  }
}

/** downloadFiles; a BUSY id (still running natively) is adopted, then asked again (finished files return at once). */
async function nativeDownload(id: string, files: FileSpec[], ctl: RunControl): ReturnType<NativeExtra['downloadFiles']> {
  const sub = nx
    .addListener('galleryDownloadProgress', (e) => {
      if (e.id === id && typeof e.fraction === 'number') ctl.progress(e.fraction);
    })
    .catch(() => null);
  try {
    for (let round = 0; round < 4; round++) {
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      try {
        return await nx.downloadFiles({ id, files: files.map(({ url, headers, name, retag, hls }) => ({ url, headers, name, ...(retag ? { retag } : {}), ...(hls ? { hls } : {}) })) });
      } catch (err) {
        if (codeOf(err) !== 'BUSY') throw err;
        await adopt(id, ctl);
      }
    }
    throw new DlError('This download stayed busy', 'BUSY');
  } finally {
    void sub.then((h) => h?.remove());
  }
}

async function runNative(item: DlItem, ctl: RunControl): Promise<DlResult> {
  const source = await sourceFor(item.sourceId);
  if (!source) throw new DlError('Its gallery source was removed', 'NO_SOURCE', true);
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  const d = details.get(item.id) ?? (await withTimeout(callCore<MediaPostDetail>('media.post', { sourceId: item.sourceId, postId: item.post.id, peek: true }), 60_000, 'The post took too long to load'));
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  const files = await filesOf(source, item.post, d, ctl);
  if (!files.length) throw new DlError('Nothing to download in this post.', 'EMPTY', true);
  ctl.progress(0);
  const res = await nativeDownload(item.id, files, ctl);
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  const skipped = res.skipped ?? [];
  // Every video and photo was left out (at most the cover saved): keep nothing and say why.
  if (skipped.length && !res.files.some((f) => !f.name.startsWith('cover.'))) {
    await nx.deleteDownload({ id: item.id }).catch(() => undefined);
    throw new DlError(skipped[0]?.message ?? 'This video can’t be downloaded.', skipped[0]?.code ?? 'SKIPPED', true);
  }
  for (const f of res.files) if (f.problem) logQueue('dl', 'format', `${item.id}/${f.name}`, f.problem);
  const kinds = new Map(files.map((f) => [f.name, f.kind]));
  const len =
    d.durationSec ??
    item.post.durationSec ??
    (d.videos.length ? ((await callCore<Record<string, number> | null>('media.lengths', { sourceId: item.sourceId, ids: [item.post.id] }).catch(() => null)) ?? {})[item.post.id] : undefined);
  const keep: MediaPost = { ...item.post, ...(len !== undefined ? { durationSec: len } : {}), ...(item.post.cover || !d.cover ? {} : { cover: d.cover }), ...(d.photos.length ? { photoCount: d.photos.length } : {}) };
  await callCore('media.downloadAdd', { sourceId: item.sourceId, post: keep, id: item.id, files: res.files.map((f) => ({ name: f.name, bytes: f.bytes, kind: kinds.get(f.name) ?? 'photo' })) });
  details.delete(item.id);
  // Measure each video (size, frame rate) and hand it to the enhance queue; never waits for enhancing itself.
  await withTimeout(
    afterDownload(
      item.id,
      res.files.map((f) => ({ name: f.name, kind: kinds.get(f.name) ?? 'photo', ...(f.convert ? { convert: true } : {}) })),
    ),
    45_000,
    'measuring took too long',
  ).catch(() => undefined);
  const reason = skipped[0]?.message;
  return { skipped: skipped.length, ...(reason ? { reason } : {}) };
}

/** Is `id` recorded in Downloads (media.downloads)? */
async function listedIds(): Promise<Set<string>> {
  return new Set((await callCore<{ id: string }[]>('media.downloads').catch((): { id: string }[] => [])).map((x) => x.id));
}

function loadSaved(): Persisted | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Persisted | null;
    if (!v || !Array.isArray(v.items)) return null;
    return { items: v.items.filter((x) => x && typeof x.id === 'string' && typeof x.sourceId === 'string' && x.post && typeof x.post.id === 'string'), paused: v.paused === true };
  } catch {
    return null;
  }
}

function saveQueue(p: Persisted): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: the line lasts until the app closes
  }
}

const lastSeen = new Map<string, string>();

export const downloadQueue = createDownloadQueue({
  run: runNative,
  abort: async (item, why) => {
    // A watchdog or pause keeps what is saved (the next try resumes); remove/stop deletes a post never recorded.
    const keep = why === 'watchdog' || why === 'pause' || (await listedIds()).has(item.id) || enhanceBusyFor(item.id);
    await nx.cancelDownload({ id: item.id, keep });
  },
  discard: async (item) => {
    if ((await listedIds()).has(item.id) || enhanceBusyFor(item.id)) {
      await nx.cancelDownload({ id: item.id, keep: true }).catch(() => undefined);
      return;
    }
    await nx.cancelDownload({ id: item.id }).catch(() => undefined);
  },
  moving: async (item) => {
    const st = await nx.downloadStatus({ id: item.id });
    const mark = `${st.active}/${st.done}/${st.fraction.toFixed(4)}`;
    const before = lastSeen.get(item.id);
    lastSeen.set(item.id, mark);
    return st.active && before !== mark;
  },
  load: loadSaved,
  save: saveQueue,
  log: (kind, id, why) => logQueue('dl', kind, id, why),
  busy: (on) => setDownloadActive(on),
  finished: (item, r) => {
    for (const fn of finishedListeners) fn(item.id, r);
  },
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
});

/** Starts (or resumes) the line: on the phone, once, a moment after launch. */
export function startDownloadQueue(): void {
  downloadQueue.start();
  // A native download no queued post owns (its post was lost with a very old page state): logged, left to finish.
  void nx
    .activeDownloads()
    .then(({ ids }) => {
      for (const id of ids) if (!downloadQueue.has(id)) logQueue('dl', 'adopt', id, 'a native download with no queued post: left to finish');
    })
    .catch(() => undefined);
}

/**
 * Adds a post to the line. Returns at once: 'added' (with how many are in line including it), 'queued' (already in
 * line). `done` settles when it is downloaded.
 */
export function enqueueDownload(o: { source: DlSource; post: MediaPost; id: string; detail?: MediaPostDetail }): { status: 'added' | 'queued'; inLine: number; done: Promise<DlResult> } {
  if (o.detail && !downloadQueue.has(o.id)) details.set(o.id, o.detail);
  const r = downloadQueue.add({ id: o.id, sourceId: o.source.id, post: o.post });
  return { status: r.status, inLine: downloadQueue.state().waiting.length + (downloadQueue.state().current ? 1 : 0), done: r.done };
}

export function downloadQueued(id: string): boolean {
  return downloadQueue.has(id);
}

/** Called after each post lands in Downloads (also posts resumed after a restart). */
export function onDownloadFinished(fn: (id: string, r: DlResult) => void): () => void {
  finishedListeners.add(fn);
  return () => finishedListeners.delete(fn);
}

/** Follows the current post's progress (0-1) while `id` is the one downloading. */
export function watchDownload(id: string, fn: (fraction: number) => void): () => void {
  const w = (): void => {
    const st = downloadQueue.state();
    if (st.current?.id === id) fn(st.fraction);
  };
  downloadQueue.watchers.add(w);
  return () => downloadQueue.watchers.delete(w);
}

/**
 * Which of `ids` are truly downloaded: recorded in Downloads AND every file of the folder's manifest on disk (a post
 * cut off mid-download is not). Without a manifest (saved by an older build) the record alone counts.
 */
export async function completeIds(ids: string[]): Promise<Set<string>> {
  const listed = await listedIds();
  const out = new Set<string>();
  for (const id of ids) {
    if (!listed.has(id)) continue;
    const st = await nx.downloadStatus({ id }).catch(() => null);
    if (!st || (st.complete !== false && !(st.missing && st.missing > 0) && !st.active)) out.add(id);
  }
  return out;
}

let autoStarted = false;
if (typeof window !== 'undefined' && typeof document !== 'undefined' && Capacitor.isNativePlatform()) {
  // The native side cancelled a post (a tile or post page tapped stop): it leaves the line if it was waiting.
  void nx
    .addListener('galleryDownloadCancelled', (e) => {
      if (typeof e.id === 'string' && e.keep !== true) downloadQueue.cancelledNatively(e.id);
    })
    .catch(() => undefined);
  const go = (): void => {
    if (autoStarted) return;
    autoStarted = true;
    startDownloadQueue();
  };
  window.setTimeout(go, 1200);
}
