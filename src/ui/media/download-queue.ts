/**
 * ERO › Downloads: the ONE global download queue, as the page sees it. Every download tap (a tile, a post page,
 * Saved › Download All) only adds posts to it, in the order tapped, and it keeps going while any screen is open or
 * closed, and with the screen off.
 *
 * Where it runs:
 *  - in the core (src/core/downloads/core-runners.ts) when the app can drive the native downloader from there
 *    (`downloads.runner` says gallery: true): the core is the context native keeps alive with the screen off, the
 *    page is frozen there. This page is then a view: the line arrives as events (media.dlq.state, …), actions go
 *    back as core calls (media.dlq.add / remove / toFront / pause / resume / stopAll / wifi). A line an older page
 *    kept in localStorage is handed to the core once (media.dlq.import) and cleared here.
 *  - in this page otherwise (older app builds, the PC shell): the same runner (src/core/media/download-runner.ts) on
 *    the TachiNative plugin, kept in localStorage as before.
 *
 * The engine (createDownloadQueue: lanes per source, the throughput controller, retries, the watchdog) lives in
 * src/core/media/download-queue.ts; it is re-exported here (with the page's timers) for the tests and older callers.
 * Download Problems and the queue log stay in this page's storage: the core keeps its records until collected
 * (media.dlq.drain).
 */
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { MediaPost, MediaPostDetail } from '../../core/media/contract.ts';
import { createDownloadQueue as createCoreQueue, DlError, type DlItem, type DlResult, type DlSource, type DlState, type QueueDeps } from '../../core/media/download-queue.ts';
import { createGalleryRunner, type GalleryRunner, type GalleryTransfers, type NativeFilesRequest, type NativeFilesResult, type NativeStatus, type ProblemNote } from '../../core/media/download-runner.ts';
import type { Timers } from '../../core/downloads/timers.ts';
import { callCore } from '../capacitor-client.ts';
import { onCoreEvent } from '../core-events.ts';
import { TachiNative } from '../native/prelude.ts';
import { recordDownloadProblem } from './download-problems.ts';
import { logQueue, type QueueLogKind } from './queue-log.ts';

export { DlError, isThrottle, LaneController, LARGE_BYTES, MAX_LANES, retryAfterOf } from '../../core/media/download-queue.ts';
export type { DlItem, DlResult, DlRunning, DlSource, DlState, DownloadQueue, RunControl } from '../../core/media/download-queue.ts';
export { annotate, expectedBytes, FINISHING_MAX_MS, nativeMoving, problemDetailOf, streamsLabel } from '../../core/media/download-runner.ts';
export type { NativeSkip, NativeStatus } from '../../core/media/download-runner.ts';

/** The page's timers. */
const pageTimers: Timers = {
  set: (ms, fn) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

/** The engine with the page's timers (tests, the page runner). */
export function createDownloadQueue(deps: Omit<QueueDeps, 'timers'> & { timers?: Timers }) {
  return createCoreQueue({ ...deps, timers: deps.timers ?? pageTimers });
}

// ---------------------------------------------------------------------------------------------------------------
// The page runner's native side: the TachiNative plugin (CorePlugin.swift / GalleryDownloads.swift).

interface NativeExtra {
  downloadFiles(opts: NativeFilesRequest): Promise<NativeFilesResult>;
  cancelDownload(opts: { id: string; keep?: boolean }): Promise<void>;
  downloadStatus(opts: { id: string }): Promise<NativeStatus>;
  activeDownloads(): Promise<{ ids: string[] }>;
  addListener(event: string, fn: (e: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}
const nx = TachiNative as unknown as NativeExtra;

const pageTransfers: GalleryTransfers = {
  async files(req, onProgress) {
    const sub = nx
      .addListener('galleryDownloadProgress', (e) => {
        if (e.id === req.id && typeof e.fraction === 'number') onProgress(e.fraction, typeof e.bytes === 'number' ? e.bytes : undefined, typeof e.done === 'number' ? e.done : undefined);
      })
      .catch(() => null);
    try {
      return await nx.downloadFiles(req);
    } finally {
      void sub.then((h) => h?.remove());
    }
  },
  cancel: async (id, keep) => {
    await nx.cancelDownload({ id, keep });
    return !keep;
  },
  status: (id) => nx.downloadStatus({ id }),
  active: async () => (await nx.activeDownloads()).ids,
  videoInfo: (id, name) => TachiNative.videoInfo({ id, name }),
};

const STORE_KEY = 'tachinovel.v2.downloadQueue';
const WIFI_KEY = 'tachinovel.v2.downloadWifiOnly';

function loadSaved(): { items: DlItem[]; paused: boolean } | null {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as { items?: unknown; paused?: unknown } | null;
    if (!v || !Array.isArray(v.items)) return null;
    const items = (v.items as (DlItem | null)[]).filter((x): x is DlItem => !!x && typeof x.id === 'string' && typeof x.sourceId === 'string' && !!x.post && typeof x.post.id === 'string');
    return { items, paused: v.paused === true };
  } catch {
    return null;
  }
}

function saveQueue(p: { items: DlItem[]; paused: boolean }): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(p));
  } catch {
    // storage unavailable: the line lasts until the app closes
  }
}

/** "Download on Wi-Fi only" (default on; kept in this page's storage and its backups, pushed to the core). */
export function wifiOnly(): boolean {
  try {
    return localStorage.getItem(WIFI_KEY) !== '0';
  } catch {
    return true;
  }
}
export function setWifiOnly(on: boolean): void {
  try {
    localStorage.setItem(WIFI_KEY, on ? '1' : '0');
  } catch {
    // storage unavailable: the default stays
  }
  if (mode === 'core') void callCore('media.dlq.wifi', { on }).catch(() => undefined);
  else page?.queue.poke();
}

/** The PC shell test's shorter watchdog (localStorage, 2-60 s); the phone keeps the minute. */
function testWatchdogMs(): number | undefined {
  try {
    const v = Number(localStorage.getItem('tachinovel.v2.dlWatchdogMs'));
    return v >= 2000 && v <= 60_000 ? v : undefined;
  } catch {
    return undefined;
  }
}

const finishedListeners = new Set<(id: string, r: DlResult) => void>();
const measuredListeners = new Set<(id: string) => void>();
const watchers = new Set<() => void>();
const notify = (): void => {
  for (const w of [...watchers]) w();
};

function makePageRunner(): GalleryRunner {
  const watchdogMs = testWatchdogMs();
  const r = createGalleryRunner({
    call: (m, a) => callCore(m, a),
    transfers: pageTransfers,
    store: { load: loadSaved, save: saveQueue },
    wifiOnly,
    timers: pageTimers,
    now: () => Date.now(),
    log: (kind, id, why) => logQueue('dl', kind, id, why),
    problem: (p) => void recordDownloadProblem(p),
    // Screen-off downloads: while posts wait or download, native keeps the app running in the background
    // (core downloads.active → DownloadKeepAlive.swift).
    busy: (on) => {
      void Promise.resolve()
        .then(() => callCore('downloads.active', { kind: 'gallery', active: on }))
        .catch(() => undefined);
    },
    finished: (id, res) => {
      for (const fn of finishedListeners) fn(id, res);
    },
    measured: (id) => {
      for (const fn of measuredListeners) fn(id);
    },
    hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
    ...(watchdogMs ? { watchdogMs } : {}),
  });
  r.queue.watchers.add(notify);
  return r;
}

// ---------------------------------------------------------------------------------------------------------------
// Which side runs the line, decided once (by the first call that needs it).

type Mode = 'page' | 'core';
let mode: Mode | null = null;
let modeAsk: Promise<Mode> | null = null;
let page: GalleryRunner | null = null;

const EMPTY: DlState = { current: null, fraction: 0, running: [], waiting: [], paused: false, done: 0, total: 0, lastSkip: null, lanes: 0, rate: 0, etaSec: null, blocked: null };

/** The core's line as last heard (core mode). */
let mirror: DlState = EMPTY;
interface PendingAdd {
  sourceId: string;
  post: MediaPost;
  detail?: MediaPostDetail;
  front?: boolean;
  sent?: boolean;
}
/** Posts added here that the core hasn't listed yet (or, before the side is known, not handed to either). */
const pending = new Map<string, PendingAdd>();
interface Waiter {
  resolve(r: DlResult): void;
  reject(e: unknown): void;
}
const waiters = new Map<string, Waiter[]>();
const waitFor = (id: string): Promise<DlResult> =>
  new Promise<DlResult>((resolve, reject) => {
    const list = waiters.get(id) ?? [];
    list.push({ resolve, reject });
    waiters.set(id, list);
  });
function settleWaiters(id: string, ok: boolean, value: unknown): void {
  const list = waiters.get(id);
  if (!list) return;
  waiters.delete(id);
  for (const w of list) {
    if (ok) w.resolve(value as DlResult);
    else if (value instanceof Error) w.reject(value);
    else {
      const e = (value ?? {}) as { message?: string; code?: string; detail?: Record<string, string> };
      w.reject(new DlError(e.message ?? 'The download stopped', e.code ?? 'FAILED', false, e.detail && typeof e.detail === 'object' ? e.detail : {}));
    }
  }
}

const inMirror = (id: string): boolean => mirror.running.some((r) => r.item.id === id) || mirror.waiting.some((x) => x.id === id);

/** Posts this page waits on that left the core's line while the page slept (no event reaches a frozen page). */
let askingSettled = false;
async function catchUpSettled(): Promise<void> {
  if (askingSettled) return;
  const gone = [...waiters.keys()].filter((id) => !inMirror(id) && !pending.has(id));
  if (!gone.length) return;
  askingSettled = true;
  try {
    const out = await callCore<Record<string, { ok: boolean; result?: DlResult; error?: unknown }> | null>('media.dlq.settled', { ids: gone });
    // Its Download Problems record first, so a failure's toast opens it.
    if (Object.values(out ?? {}).some((o) => !o.ok)) await drain();
    for (const [id, o] of Object.entries(out ?? {})) settleWaiters(id, o.ok, o.ok ? o.result : o.error);
  } catch {
    // asked again with the next state
  } finally {
    askingSettled = false;
  }
}

function takeState(s: unknown): void {
  const st = s as DlState | null;
  if (!st || !Array.isArray(st.running) || !Array.isArray(st.waiting)) return;
  mirror = st;
  for (const [id, p] of [...pending]) if (p.sent && inMirror(id)) pending.delete(id);
  notify();
  void catchUpSettled();
}

/**
 * Download Problems records, queue log lines and measured posts the core kept for this page. Callers that ask while
 * one is on its way get a fresh one after it (what the core added meanwhile is taken too).
 */
let draining: Promise<void> | null = null;
let drainAgain = false;
function drain(): Promise<void> {
  if (draining) {
    drainAgain = true;
    return draining;
  }
  draining = (async () => {
    do {
      drainAgain = false;
      try {
        const out = await callCore<{ problems?: ProblemNote[]; log?: { kind: QueueLogKind; id: string; why: string }[]; measured?: string[] } | null>('media.dlq.drain');
        for (const p of out?.problems ?? []) recordDownloadProblem(p);
        for (const l of out?.log ?? []) logQueue('dl', l.kind, l.id, l.why);
        for (const id of out?.measured ?? []) for (const fn of measuredListeners) fn(id);
      } catch {
        // collected next time
      }
    } while (drainAgain);
  })().finally(() => {
    draining = null;
  });
  return draining;
}

/** Adds waiting to go out, in one call (Download All of hundreds of posts = one crossing). */
let flushQueued = false;
function flushAdds(): void {
  if (flushQueued) return;
  flushQueued = true;
  void Promise.resolve().then(async () => {
    flushQueued = false;
    const batch = [...pending].filter(([, p]) => !p.sent);
    if (!batch.length) return;
    for (const [, p] of batch) p.sent = true;
    try {
      const r = await callCore<{ statuses: string[]; state: DlState } | null>('media.dlq.add', {
        posts: batch.map(([id, p]) => ({ id, sourceId: p.sourceId, post: p.post, ...(p.detail ? { detail: p.detail } : {}), ...(p.front ? { front: true } : {}) })),
      });
      // 'invalid' never lists: its waiters end now.
      r?.statuses.forEach((s, i) => {
        const id = batch[i]?.[0];
        if (s !== 'invalid' || !id) return;
        pending.delete(id);
        settleWaiters(id, false, { message: 'This post can’t be downloaded', code: 'INVALID_ARGS' });
      });
      if (r?.state) takeState(r.state);
    } catch (err) {
      for (const [id] of batch) {
        pending.delete(id);
        settleWaiters(id, false, { message: err instanceof Error ? err.message : String(err), code: 'FAILED' });
      }
      notify();
    }
  });
}

let coreViewOn = false;
function startCoreView(): void {
  if (coreViewOn) return;
  coreViewOn = true;
  onCoreEvent('media.dlq.state', (p) => takeState(p));
  onCoreEvent('media.dlq.done', (p) => {
    if (typeof p.id !== 'string') return;
    const id = p.id;
    // A failure's (or a left-out video's) Download Problems record first, so its toast can open it.
    if (p.ok === true && !(p.result as DlResult | undefined)?.skipped) return settleWaiters(id, true, p.result);
    void drain().then(() => settleWaiters(id, p.ok === true, p.ok === true ? p.result : p.error));
  });
  onCoreEvent('media.dlq.finished', (p) => {
    if (typeof p.id !== 'string') return;
    for (const fn of finishedListeners) fn(p.id, (p.result ?? { skipped: 0 }) as DlResult);
  });
  onCoreEvent('media.dlq.measured', (p) => {
    if (typeof p.id === 'string') for (const fn of measuredListeners) fn(p.id);
  });
  onCoreEvent('media.dlq.outbox', () => void drain());
  void (async () => {
    await callCore('media.dlq.wifi', { on: wifiOnly() }).catch(() => undefined);
    // A line an older page kept in localStorage: handed to the core once, then gone from here.
    const old = loadSaved();
    if (old?.items.length) {
      const r = await callCore<{ imported: number } | null>('media.dlq.import', old).catch(() => null);
      if (r) {
        try {
          localStorage.removeItem(STORE_KEY);
        } catch {
          // kept; the core takes a line in only once
        }
      }
    }
    takeState(await callCore('media.dlq.state').catch(() => null));
    await drain();
  })();
}

function decide(): Promise<Mode> {
  modeAsk ??= callCore<{ gallery?: boolean } | null>('downloads.runner')
    .then(
      (r): Mode => (r?.gallery === true ? 'core' : 'page'),
      (): Mode => 'page',
    )
    .then((m) => {
      mode = m;
      if (m === 'core') {
        startCoreView();
        flushAdds();
      } else {
        const p = makePageRunner();
        page = p;
        p.start();
        // Adds made before the answer: into the page's line, in order.
        for (const [id, a] of pending) {
          const r = p.add({ id, sourceId: a.sourceId, post: a.post, ...(a.detail ? { detail: a.detail } : {}), ...(a.front ? { front: true } : {}) });
          r.done.then(
            (res) => settleWaiters(id, true, res),
            (err: unknown) => settleWaiters(id, false, err),
          );
        }
        pending.clear();
      }
      notify();
      return m;
    });
  return modeAsk;
}

/** The line as the screens read it (either side). */
export const downloadQueue = {
  watchers,
  state: (): DlState => (page ? page.queue.state() : mirror),
  has: (id: string): boolean => (page ? page.queue.has(id) : pending.has(id) || inMirror(id)),
  /** Starts (or resumes) the line: the side that runs it is asked once. */
  start(): void {
    void decide();
  },
  toFront(id: string): void {
    if (page) page.queue.toFront(id);
    else void callCore('media.dlq.toFront', { id }).catch(() => undefined);
  },
  remove(id: string): void {
    if (page) return page.queue.remove(id);
    if (pending.delete(id)) settleWaiters(id, false, { message: 'Removed from the line', code: 'ABORTED' });
    void callCore('media.dlq.remove', { id }).catch(() => undefined);
  },
  pause(): void {
    if (page) page.queue.pause();
    else void callCore('media.dlq.pause').catch(() => undefined);
  },
  resume(): void {
    if (page) page.queue.resume();
    else void callCore('media.dlq.resume').catch(() => undefined);
  },
  stopAll(): void {
    if (page) return page.queue.stopAll();
    for (const id of [...pending.keys()]) settleWaiters(id, false, { message: 'Download stopped', code: 'ABORTED' });
    pending.clear();
    void callCore('media.dlq.stopAll').catch(() => undefined);
  },
  poke(): void {
    page?.queue.poke();
  },
};

function add(o: { id: string; sourceId: string; post: MediaPost; detail?: MediaPostDetail; front?: boolean }): { status: 'added' | 'queued'; done: Promise<DlResult> } {
  if (page) return page.add(o);
  const queued = downloadQueue.has(o.id);
  const done = waitFor(o.id);
  // Already in line: a retry still moves it to the front (the engine does that for 'front').
  if (queued && !o.front) return { status: 'queued', done };
  pending.set(o.id, { sourceId: o.sourceId, post: o.post, ...(o.detail ? { detail: o.detail } : {}), ...(o.front ? { front: true } : {}) });
  if (mode === 'core') flushAdds();
  else void decide();
  notify();
  return { status: queued ? 'queued' : 'added', done };
}

/** Starts (or resumes) the line: on the phone, once, a moment after launch. */
export function startDownloadQueue(): void {
  downloadQueue.start();
}

/**
 * Adds a post to the line. Returns at once: 'added' (with how many are in line including it), 'queued' (already in
 * line). `done` settles when it is downloaded.
 */
export function enqueueDownload(o: { source: DlSource; post: MediaPost; id: string; detail?: MediaPostDetail }): { status: 'added' | 'queued'; inLine: number; done: Promise<DlResult> } {
  const r = add({ id: o.id, sourceId: o.source.id, post: o.post, ...(o.detail ? { detail: o.detail } : {}) });
  const st = downloadQueue.state();
  const extra = page ? 0 : [...pending.keys()].filter((id) => !inMirror(id)).length;
  return { status: r.status, inLine: st.waiting.length + st.running.length + extra, done: r.done };
}

/** Retry a post left out after its tries (ERO › Downloads' failed list, Download Problems). */
export function retryFailedDownload(o: { id: string; sourceId: string; post: MediaPost }): { status: 'added' | 'queued'; done: Promise<DlResult> } {
  return add({ id: o.id, sourceId: o.sourceId, post: o.post, front: true });
}

/**
 * Retry All (ERO › Downloads' failed list, Download Problems): every left-out post back in line, in the order given,
 * each once (a post already in line, or listed twice, is not added again). Each try resumes what was saved natively
 * (whole files and byte-range chunks are kept after a passing failure). One queue-log line per post.
 */
export function retryAllFailed(list: readonly { id: string; sourceId: string; post: MediaPost }[]): { added: number; queued: number; done: Promise<DlResult>[] } {
  const seen = new Set<string>();
  let added = 0;
  let queued = 0;
  const done: Promise<DlResult>[] = [];
  for (const o of list) {
    if (seen.has(o.id)) continue;
    seen.add(o.id);
    if (downloadQueue.has(o.id)) {
      queued++;
      continue;
    }
    const r = add({ id: o.id, sourceId: o.sourceId, post: o.post });
    r.done.catch(() => undefined); // each outcome lands in Download Problems; nobody has to listen
    done.push(r.done);
    if (r.status === 'added') added++;
    else queued++;
    logQueue('dl', 'retry', o.id, 'Retry All: back in line');
  }
  return { added, queued, done };
}

export function downloadQueued(id: string): boolean {
  return downloadQueue.has(id);
}

/** Called after each post lands in Downloads (also posts resumed after a restart). */
export function onDownloadFinished(fn: (id: string, r: DlResult) => void): () => void {
  finishedListeners.add(fn);
  return () => finishedListeners.delete(fn);
}

/** Called when a landed post's videos were measured (its quality pill can show), a moment after it finished. */
export function onDownloadMeasured(fn: (id: string) => void): () => void {
  measuredListeners.add(fn);
  return () => measuredListeners.delete(fn);
}

/** Follows the current post's progress (0-1) while `id` is the one downloading. */
export function watchDownload(id: string, fn: (fraction: number) => void): () => void {
  const w = (): void => {
    const st = downloadQueue.state();
    if (st.current?.id === id) fn(st.fraction);
  };
  watchers.add(w);
  return () => watchers.delete(w);
}

/**
 * Which of `ids` are truly downloaded: recorded in Downloads AND every file of the folder's manifest on disk (a post
 * cut off mid-download is not). Without a manifest (saved by an older build) the record alone counts.
 */
export async function completeIds(ids: string[]): Promise<Set<string>> {
  const m = await decide();
  if (m === 'core') return new Set(await callCore<string[]>('media.dlq.complete', { ids }).catch((): string[] => []));
  return new Set(page ? await page.completeIds(ids) : []);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined' && Capacitor.isNativePlatform()) {
  // Page runner only (the core hears these natively): a post the native side cancelled (a tile or post page tapped
  // stop) leaves the line if it was waiting; network (Wi-Fi only, fewer lanes on cellular) and heat (2 lanes when hot)
  // from GalleryPower.swift.
  void nx
    .addListener('galleryDownloadCancelled', (e) => {
      if (typeof e.id === 'string' && e.keep !== true) page?.queue.cancelledNatively(e.id);
    })
    .catch(() => undefined);
  const power = TachiNative as unknown as { powerState?: () => Promise<Record<string, unknown>> };
  const takePower = (e: Record<string, unknown>): void => page?.power(e);
  void nx.addListener('galleryPowerState', takePower).catch(() => undefined);
  window.setTimeout(() => {
    void decide().then((m) => {
      if (m !== 'page') return;
      void Promise.resolve(power.powerState?.())
        .then((p) => {
          if (p) takePower(p);
        })
        .catch(() => undefined);
    });
  }, 1200);
}
