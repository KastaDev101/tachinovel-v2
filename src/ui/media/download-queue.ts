/**
 * ERO › Downloads: the ONE global download queue. Every download tap (a tile, a post page, Saved › Download All) only
 * adds posts to it, in the order tapped, and it keeps going while any screen is open or closed. It is kept in the
 * app's own storage, so it resumes by itself after the app or the page restarts (a post the native side is still
 * downloading is adopted, not started again).
 *
 * Several posts download at once, chosen so a whole batch finishes soonest:
 *  - per source (host): its own limit (the adapter's rate hint, default 3), taken in turn so one slow site never
 *    holds up the others; tap order within a source; a 429/503 halves that source's lanes and waits out Retry-After;
 *  - in total: a throughput controller (LaneController) starts at 3 lanes, adds one while each added lane raises the
 *    bytes per second (5 s windows) by more than 10%, steps back at the plateau, drops one on errors; at most 8
 *    (3 on cellular, 2 on a hot phone); "Wi-Fi only" (default) holds new starts on cellular;
 *  - the mix: one large post always running (the largest first), small ones beside it so progress shows.
 *
 * A finished post's videos are measured (size, frame rate: download-measure.ts) for the Downloads quality pill; nothing
 * is re-encoded on the phone afterwards. Per post: up to 3 tries with a growing pause; a minute
 * without progress (the watchdog) stops that try; a post that fails 3 times is skipped with its reason, and the queue
 * goes on. Native side: GalleryDownloader.swift (files already saved are kept and skipped, so a retry resumes).
 *
 * The engine (createDownloadQueue) has no app imports of its own beyond types, so tests drive it with fakes.
 */
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { MediaPost, MediaPostDetail, MediaStream } from '../../core/media/contract.ts';
import { NO_SPACE, NO_SPACE_MESSAGE, NO_SPACE_WAIT_MS } from '../../core/download-codes.ts';
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { afterDownload } from './download-measure.ts';
import { problemDetailOf, recordDownloadProblem } from './download-problems.ts';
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
  /** Expected bytes (from the list data), for the large/small mix and the time left. */
  size?: number;
  /** Not before this time (a retry's pause, or its site asked to slow down). Not kept across a restart. */
  waitUntil?: number;
  /** Moved to the front: starts in the next free lane. */
  front?: boolean;
  /** Times its site said "slow down" (429/503) for it; the first two don't use up a try. */
  throttles?: number;
}
export interface DlResult {
  skipped: number;
  reason?: string;
  /** Saved, with something to say (GalleryHLS.swift: "Saved at 1080p: the 1440p copy uses VP9, …"). */
  note?: string;
}
export interface DlState {
  /** The first running post (older callers), and its progress. */
  current: DlItem | null;
  fraction: number;
  /** Every post downloading now, with its progress. */
  running: readonly DlRunning[];
  waiting: readonly DlItem[];
  paused: boolean;
  /** Posts finished (or skipped) since the queue was last empty: "Downloading done+1 of total". */
  done: number;
  total: number;
  /** The last post skipped after its tries, and why. */
  lastSkip: { title: string; reason: string } | null;
  /** Posts allowed at once right now (the throughput controller's choice under the caps). */
  lanes: number;
  /** Bytes per second over the last windows (0 while nothing runs). */
  rate: number;
  /** About how many seconds are left, when it can tell. */
  etaSec: number | null;
  /** Why nothing new starts (e.g. "Waiting for Wi-Fi"), or null. */
  blocked: string | null;
}

/**
 * A failure; `fatal`: trying again can't help (nothing to save, the source is gone). `detail`: where it failed
 * (the native GalleryDownloadFailure.detail plus the page's own step), for ERO › Download Problems.
 */
export class DlError extends Error {
  readonly code: string;
  readonly fatal: boolean;
  readonly detail: Record<string, string>;
  constructor(message: string, code: string, fatal = false, detail: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.fatal = fatal;
    this.detail = detail;
  }
}

type AbortWhy = 'pause' | 'remove' | 'stop' | 'watchdog';
export interface RunControl {
  /** 0-1 over the post's files, and the bytes received so far for this try; also feeds the watchdog. */
  progress(fraction: number, bytes?: number): void;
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
  log(kind: 'retry' | 'skip' | 'adopt' | 'watchdog' | 'cancel' | 'pause', id: string, why: string): void;
  /** True while posts download or wait for their turn. */
  busy?(on: boolean): void;
  finished?(item: DlItem, result: DlResult): void;
  /** A try failed for a reason worth keeping (not a pause, stop, removal or full iPhone); `final`: the post is left out. */
  failed?(item: DlItem, err: unknown, final: boolean): void;
  hidden?(): boolean;
  /** The source's own limit of posts at once (its adapter's rate hint); default 3. */
  hostCap?(sourceId: string): number | Promise<number>;
  /** The hard cap of posts at once right now: 8, fewer on cellular or a hot phone. */
  laneCap?(): number;
  /** Why nothing new may start now (e.g. "Waiting for Wi-Fi"), or null. */
  blocked?(): string | null;
  /** Expected bytes of a post (list data), for the mix of large and small posts and the time left. */
  sizeOf?(item: DlItem): number;
  now?(): number;
  watchdogMs?: number;
  backoffMs?: readonly number[];
  maxTries?: number;
  /** Lanes to start with (3) and the throughput window (5 s). */
  startLanes?: number;
  windowMs?: number;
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

/** A site said "slow down" (429 / 503): the host's lanes halve and it waits out Retry-After. */
export function isThrottle(err: unknown): boolean {
  return /^(HTTP_429|HTTP_503|THROTTLED)$/.test(codeOf(err));
}

/** Retry-After in ms from a failure's message ("retry after 30 s"), if it says. */
export function retryAfterOf(err: unknown): number | undefined {
  const m = /retry after (\d+(?:\.\d+)?) ?s/i.exec(messageOf(err));
  return m ? Math.min(600_000, Number(m[1]) * 1000) : undefined;
}

/** A post at or above this expected size counts as large (kept running one at a time, largest first). */
export const LARGE_BYTES = 50e6;
export const MAX_LANES = 8;

/**
 * The global throughput controller: one decision per window (5 s) from the bytes received in it. Adds a lane while
 * each added lane still raises throughput by more than 10%; at the plateau it steps back to the last lane that
 * helped and stays; it drops a lane when throughput falls by 30% or errors show up, and probes one more lane again
 * after a minute at the plateau.
 */
export class LaneController {
  target: number;
  private prev = 0;
  private lastUp = false;
  private plateau = false;
  private plateauRate = 0;
  private quiet = 0;

  constructor(start = 3) {
    this.target = start;
  }

  observe(o: { rate: number; saturated: boolean; errors: number; cap: number }): number {
    const cap = Math.max(1, o.cap);
    if (this.target > cap) this.target = cap;
    if (o.errors > 0) {
      this.target = Math.max(1, this.target - 1);
      this.lastUp = false;
      this.plateau = true;
      this.plateauRate = o.rate;
      this.quiet = 0;
      this.prev = o.rate;
      return this.target;
    }
    // Fewer posts than lanes (the line is running dry): the window says nothing about more lanes.
    if (!o.saturated) return this.target;
    if (this.lastUp) {
      this.lastUp = false;
      if (o.rate > this.prev * 1.1) {
        if (this.target < cap) {
          this.target++;
          this.lastUp = true;
        } else {
          this.atPlateau(o.rate);
        }
      } else {
        // The added lane didn't help: back to the one that did, and stay.
        this.target = Math.max(1, this.target - 1);
        this.atPlateau(this.prev);
      }
    } else if (!this.plateau) {
      if (this.target < cap) {
        this.target++;
        this.lastUp = true;
      } else {
        this.atPlateau(o.rate);
      }
    } else if (this.plateauRate > 0 && o.rate < this.plateauRate * 0.7) {
      this.target = Math.max(1, this.target - 1);
      this.plateauRate = o.rate;
      this.quiet = 0;
    } else if (++this.quiet >= 12 && this.target < cap) {
      this.quiet = 0;
      this.target++;
      this.lastUp = true;
    }
    this.prev = o.rate;
    return this.target;
  }

  private atPlateau(rate: number): void {
    this.plateau = true;
    this.plateauRate = rate;
    this.quiet = 0;
  }
}

interface Host {
  max: number;
  cur: number;
  inFlight: number;
  until: number;
  okRun: number;
  /** When it last said "slow down": only posts started after it count toward getting lanes back. */
  throttledAt: number;
}

interface Run {
  item: DlItem;
  fraction: number;
  bytes: number;
  startedAt: number;
  why: AbortWhy | null;
  kill: ((why: AbortWhy) => void) | null;
}

export interface DlRunning {
  item: DlItem;
  fraction: number;
  bytes: number;
}

export function createDownloadQueue(deps: QueueDeps) {
  const now = (): number => (deps.now ? deps.now() : Date.now());
  const watchdogMs = deps.watchdogMs ?? 60_000;
  const backoff = deps.backoffMs ?? [3000, 15_000, 45_000];
  const maxTries = deps.maxTries ?? 3;
  const windowMs = deps.windowMs ?? 5000;
  const sizeOf = (x: DlItem): number => x.size ?? deps.sizeOf?.(x) ?? 0;
  const controller = new LaneController(deps.startLanes ?? 3);
  let items: DlItem[] = [];
  let paused = false;
  let done = 0;
  let lastSkip: DlState['lastSkip'] = null;
  let started = false;
  const running = new Map<string, Run>();
  const hosts = new Map<string, Host>();
  let lastHost = '';
  const waiters = new Map<string, Waiter>();
  const watchers = new Set<() => void>();
  let notifyAt = 0;
  let busyNow = false;
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeAt = 0;
  let ticker: ReturnType<typeof setInterval> | null = null;
  // Throughput: bytes and errors in the current window; the last window's rate (bytes/s, smoothed).
  let windowBytes = 0;
  let windowErrors = 0;
  let rate = 0;
  const finishes: number[] = [];

  const changed = (): void => {
    notifyAt = now();
    if (notifyTimer) {
      clearTimeout(notifyTimer);
      notifyTimer = null;
    }
    for (const w of watchers) w();
  };
  /** Progress ticks: at most about twice a second. */
  const changedSoon = (): void => {
    if (notifyTimer) return;
    const wait = Math.max(0, 450 - (now() - notifyAt));
    notifyTimer = setTimeout(() => {
      notifyTimer = null;
      changed();
    }, wait);
  };
  const persist = (): void => deps.save({ items: items.map(({ waitUntil: _w, front: _f, ...x }) => ({ ...x })), paused });
  const blockedNow = (): string | null => deps.blocked?.() ?? null;
  const refreshBusy = (): void => {
    const on = running.size > 0 || (!paused && items.length > 0 && !blockedNow());
    if (busyNow === on) return;
    busyNow = on;
    deps.busy?.(on);
  };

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

  // --- Hosts (sources): their own cap, halved on 429/503 and waiting out Retry-After, back up after successes.

  const hostOf = (sourceId: string): Host => {
    let h = hosts.get(sourceId);
    if (!h) {
      h = { max: 3, cur: 3, inFlight: 0, until: 0, okRun: 0, throttledAt: 0 };
      hosts.set(sourceId, h);
      const set = (n: number): void => {
        const cap = Math.max(1, Math.min(MAX_LANES, Math.floor(Number.isFinite(n) ? n : 3)));
        const host = hosts.get(sourceId);
        if (!host) return;
        host.cur = Math.min(cap, host.cur === host.max ? cap : host.cur);
        host.max = cap;
        schedule();
      };
      const cap = deps.hostCap?.(sourceId);
      if (typeof cap === 'number') {
        h.max = h.cur = Math.max(1, Math.min(MAX_LANES, Math.floor(cap)));
      } else if (cap) {
        h.max = h.cur = 1; // until the source's own limit is known, one at a time
        void cap.then(set, () => set(3));
      }
    }
    return h;
  };
  const hostFree = (sourceId: string, t: number): boolean => {
    const h = hostOf(sourceId);
    return h.inFlight < h.cur && h.until <= t;
  };
  const throttled = (sourceId: string, err: unknown): number => {
    const h = hostOf(sourceId);
    h.cur = Math.max(1, Math.floor(h.cur / 2));
    h.okRun = 0;
    h.throttledAt = now();
    h.until = Math.max(h.until, now() + (retryAfterOf(err) ?? 15_000));
    return h.until;
  };
  /** Four posts in a row that started after the last "slow down" finished fine: one lane back. */
  const hostOk = (sourceId: string, startedAt: number): void => {
    const h = hostOf(sourceId);
    if (startedAt < h.throttledAt) return;
    if (++h.okRun >= 4 && h.cur < h.max) {
      h.cur++;
      h.okRun = 0;
    }
  };

  // --- Throughput windows.

  const tick = (): void => {
    const r = (windowBytes * 1000) / windowMs;
    rate = rate > 0 ? rate * 0.4 + r * 0.6 : r;
    const t = now();
    const waitingReady = items.some((x) => !running.has(x.id) && (x.waitUntil ?? 0) <= t && hostFree(x.sourceId, t));
    const saturated = running.size >= controller.target && waitingReady;
    controller.observe({ rate: r, saturated, errors: windowErrors, cap: deps.laneCap?.() ?? MAX_LANES });
    windowBytes = 0;
    windowErrors = 0;
    changedSoon();
    schedule();
  };
  const ensureTicker = (): void => {
    if (running.size && !ticker) ticker = setInterval(tick, windowMs);
    else if (!running.size && ticker) {
      clearInterval(ticker);
      ticker = null;
      windowBytes = 0;
      windowErrors = 0;
    }
  };

  /** One try of `item`: resolves or rejects once, even when the native side never answers. */
  const attempt = (item: DlItem, run: Run): Promise<DlResult> =>
    new Promise<DlResult>((resolve, reject) => {
      let last = now();
      let over = false;
      const end = (): boolean => {
        if (over) return false;
        over = true;
        clearInterval(timer);
        run.kill = null;
        return true;
      };
      run.kill = (why) => {
        if (!end()) return;
        reject(new DlError(why === 'watchdog' ? 'No progress for a minute' : 'Download stopped', why === 'watchdog' ? 'WATCHDOG' : 'ABORTED'));
        void deps.abort(item, why).catch(() => undefined);
      };
      const timer = setInterval(
        () => {
          if (over) return;
          if (deps.hidden?.()) {
            last = now(); // timers sleep in the background: never judge a try by time spent there
            return;
          }
          if (now() - last < watchdogMs) return;
          const check = deps.moving ? deps.moving(item).catch(() => false) : Promise.resolve(false);
          void check.then((moving) => {
            if (over) return;
            if (moving) {
              last = now();
              return;
            }
            deps.log('watchdog', item.id, 'no progress for a minute');
            run.why = 'watchdog';
            run.kill?.('watchdog');
          });
        },
        Math.max(250, Math.min(5000, watchdogMs / 4)),
      );
      const ctl: RunControl = {
        progress: (f, bytes) => {
          if (over) return;
          last = now();
          run.fraction = Math.min(1, Math.max(0, f));
          if (typeof bytes === 'number' && bytes > run.bytes) {
            windowBytes += bytes - run.bytes;
            run.bytes = bytes;
          }
          changedSoon();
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

  /** One try of one post; afterwards the post is done, skipped, waiting for a retry, or back in line (pause). */
  const runOne = async (item: DlItem): Promise<void> => {
    const run: Run = { item, fraction: 0, bytes: 0, startedAt: now(), why: null, kill: null };
    running.set(item.id, run);
    const host = hostOf(item.sourceId);
    host.inFlight++;
    item.front = false;
    item.tries++;
    persist();
    ensureTicker();
    refreshBusy();
    changed();
    try {
      const r = await attempt(item, run);
      drop(item.id);
      done++;
      finishes.push(now());
      if (finishes.length > 30) finishes.shift();
      hostOk(item.sourceId, run.startedAt);
      persist();
      settle(item.id, { ok: r });
      deps.finished?.(item, r);
    } catch (err) {
      const why = run.why;
      if (why === 'pause') {
        item.tries = Math.max(0, item.tries - 1); // a pause is not a failed try
        persist();
      } else if (why === 'remove' || why === 'stop' || !items.some((x) => x.id === item.id)) {
        settle(item.id, { err: cancelled() });
      } else if (codeOf(err) === 'CANCELLED') {
        // Cancelled on the native side by someone else (a tile's stop): the post leaves the line.
        deps.log('cancel', item.id, 'cancelled');
        drop(item.id);
        persist();
        settle(item.id, { err });
      } else if (codeOf(err) === NO_SPACE) {
        // A full iPhone (GalleryDownloader.swift): the post waits for free space without using up a try, instead of
        // three quick failures and a skip.
        item.tries = Math.max(0, item.tries - 1);
        item.waitUntil = now() + NO_SPACE_WAIT_MS;
        deps.log('pause', item.id, NO_SPACE_MESSAGE);
        persist();
      } else if (isThrottle(err) && (item.throttles ?? 0) < 2) {
        // The site said slow down: not the post's fault, so no try is used (twice); the whole host waits.
        windowErrors++;
        item.throttles = (item.throttles ?? 0) + 1;
        item.tries = Math.max(0, item.tries - 1);
        item.waitUntil = throttled(item.sourceId, err);
        deps.log('pause', item.id, `${messageOf(err)}: that site gets fewer downloads at once for a while`);
        persist();
      } else {
        const fatal = (err instanceof DlError && err.fatal) || isUnimplemented(err);
        if (fatal || item.tries >= maxTries) {
          const reason = messageOf(err);
          deps.log('skip', item.id, `${fatal ? '' : `after ${item.tries} tries: `}${reason}`);
          deps.failed?.(item, err, true);
          lastSkip = { title: item.post.title || 'A post', reason };
          drop(item.id);
          done++;
          persist();
          await deps.discard(item).catch(() => undefined);
          settle(item.id, { err });
        } else {
          windowErrors++;
          if (isThrottle(err)) item.waitUntil = throttled(item.sourceId, err);
          deps.log('retry', item.id, `try ${item.tries} of ${maxTries} failed: ${messageOf(err)}`);
          deps.failed?.(item, err, false);
          item.waitUntil = Math.max(item.waitUntil ?? 0, now() + (backoff[Math.min(item.tries - 1, backoff.length - 1)] ?? 3000));
          persist();
        }
      }
    } finally {
      running.delete(item.id);
      host.inFlight = Math.max(0, host.inFlight - 1);
      if (!items.length) {
        done = 0;
        finishes.length = 0;
      }
      ensureTicker();
      schedule();
      changed();
    }
  };

  /** The next post to start, or null: a moved-to-front post first; then the largest large post when none runs
   * (longest first, so a big file never ends up alone at the end); then the next source in turn, in tap order. */
  const pick = (t: number): DlItem | null => {
    const ready = items.filter((x) => !running.has(x.id) && (x.waitUntil ?? 0) <= t && hostFree(x.sourceId, t));
    if (!ready.length) return null;
    const front = ready.find((x) => x.front);
    if (front) return front;
    const largeRunning = [...running.values()].some((r) => sizeOf(r.item) >= LARGE_BYTES);
    if (!largeRunning) {
      let best: DlItem | null = null;
      for (const x of ready) if (sizeOf(x) >= LARGE_BYTES && (!best || sizeOf(x) > sizeOf(best))) best = x;
      if (best) return best;
    }
    const order: string[] = [];
    for (const x of ready) if (!order.includes(x.sourceId)) order.push(x.sourceId);
    const host = order[(order.indexOf(lastHost) + 1) % order.length] ?? order[0] ?? '';
    lastHost = host;
    const mine = ready.filter((x) => x.sourceId === host);
    // A large post already runs: small ones go first so progress shows; else plain tap order.
    return (largeRunning ? mine.find((x) => sizeOf(x) < LARGE_BYTES) : undefined) ?? mine[0] ?? null;
  };

  /** Fills free lanes; sets a timer for the next post whose wait (retry, host backoff) ends. */
  function schedule(): void {
    if (!started) return;
    const t = now();
    const cap = Math.max(1, Math.min(deps.laneCap?.() ?? MAX_LANES, controller.target));
    if (!paused && !blockedNow()) {
      while (running.size < cap) {
        const next = pick(t);
        if (!next) break;
        void runOne(next);
      }
    }
    // Wake up when a waiting post may go.
    let next = Infinity;
    if (!paused) {
      for (const x of items) {
        if (running.has(x.id)) continue;
        const at = Math.max(x.waitUntil ?? 0, hostOf(x.sourceId).until);
        if (at > t) next = Math.min(next, at);
      }
    }
    if (Number.isFinite(next) && (!wakeTimer || next < wakeAt)) {
      if (wakeTimer) clearTimeout(wakeTimer);
      wakeAt = next;
      wakeTimer = setTimeout(
        () => {
          wakeTimer = null;
          schedule();
        },
        Math.max(10, next - t),
      );
    }
    refreshBusy();
  }

  const killAll = (why: AbortWhy): void => {
    for (const r of running.values()) {
      r.why = why;
      r.kill?.(why);
    }
  };

  /** Seconds left: from posts finished per second once a few are done, else from bytes and the current rate. */
  const etaSec = (): number | null => {
    if (!items.length) return null;
    if (finishes.length >= 3) {
      const first = finishes[0] ?? 0;
      const span = (now() - first) / 1000;
      if (span > 1) return Math.round((items.length * span) / (finishes.length - 1 || 1));
    }
    if (rate <= 0) return null;
    let left = 0;
    for (const x of items) left += Math.max(0, sizeOf(x) - (running.get(x.id)?.bytes ?? 0));
    return left > 0 ? Math.round(left / rate) : null;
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
      schedule();
    },
    /**
     * Adds a post at the end. 'queued': it was already in line (nothing added). `ahead`: posts before it.
     * `done` settles when it is downloaded (rejects when it is skipped, removed or cancelled).
     */
    add(item: Omit<DlItem, 'tries' | 'added'>): { status: 'added' | 'queued'; ahead: number; done: Promise<DlResult> } {
      const at = items.findIndex((x) => x.id === item.id);
      if (at >= 0) return { status: 'queued', ahead: at, done: waiterFor(item.id).promise };
      items.push({ ...item, tries: 0, added: now() });
      persist();
      changed();
      const w = waiterFor(item.id);
      schedule();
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
      const runs: DlRunning[] = [...running.values()].map((r) => ({ item: r.item, fraction: r.fraction, bytes: r.bytes }));
      const first = runs[0];
      return {
        current: first?.item ?? null,
        fraction: first?.fraction ?? 0,
        running: runs,
        waiting: items.filter((x) => !running.has(x.id)),
        paused,
        done,
        total: done + items.length,
        lastSkip,
        lanes: Math.max(1, Math.min(deps.laneCap?.() ?? MAX_LANES, controller.target)),
        rate: running.size ? rate : 0,
        etaSec: etaSec(),
        blocked: items.length ? blockedNow() : null,
      };
    },
    remove(id: string): void {
      if (!items.some((x) => x.id === id)) return;
      drop(id);
      persist();
      const r = running.get(id);
      if (r) {
        r.why = 'remove';
        r.kill?.('remove');
      } else settle(id, { err: cancelled() });
      changed();
      schedule();
    },
    /** Moves a waiting post to the front: it starts in the next free lane (never interrupts a running one). */
    toFront(id: string): void {
      const at = items.findIndex((x) => x.id === id);
      const x = items[at];
      if (!x || running.has(id)) return;
      items.splice(at, 1);
      const firstWaiting = items.findIndex((y) => !running.has(y.id));
      items.splice(firstWaiting < 0 ? items.length : firstWaiting, 0, x);
      x.front = true;
      x.waitUntil = 0;
      persist();
      changed();
      schedule();
    },
    pause(): void {
      if (paused) return;
      paused = true;
      persist();
      killAll('pause');
      changed();
      refreshBusy();
    },
    resume(): void {
      if (!paused) return;
      paused = false;
      persist();
      changed();
      schedule();
    },
    /** Empties the line and stops every running post. */
    stopAll(): void {
      const ids = items.map((x) => x.id).filter((id) => !running.has(id));
      items = [];
      paused = false;
      persist();
      killAll('stop');
      for (const id of ids) settle(id, { err: cancelled() });
      changed();
      refreshBusy();
    },
    /** The native side cancelled `id` (a tile or post page tapped stop): a waiting post leaves the line. */
    cancelledNatively(id: string): void {
      if (!items.some((x) => x.id === id) || running.has(id)) return; // a running try rejects CANCELLED itself
      drop(id);
      persist();
      deps.log('cancel', id, 'cancelled while waiting');
      settle(id, { err: cancelled() });
      changed();
    },
    /** Re-checks what may start (network, heat or Wi-Fi changed). */
    poke(): void {
      schedule();
      changed();
    },
    /** One throughput window now (tests drive it with a fake clock). */
    tick,
    /** Resolves once nothing runs and nothing waits (or the line is paused). For tests with real timers. */
    async idle(): Promise<void> {
      while (running.size || (!paused && items.length)) await new Promise((r) => setTimeout(r, 5));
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
    /** false: Wi-Fi only (requests never use cellular). */
    cellular?: boolean;
    /** HLS pieces fetched at once inside this post's lane (builds up to 435; 1-4). */
    parallel?: number;
    /** The site this post belongs to: its downloads share `connections` and `gapMs` (counted natively). */
    site?: string;
    /** Requests open at once for all of the site's downloads together (src/core/download-plan.ts siteBudget). */
    connections?: number;
    /** The least time between two requests to the site. */
    gapMs?: number;
  }): Promise<{ dir: string; files: { name: string; path: string; bytes: number; problem?: string }[]; skipped?: NativeSkip[] }>;
  cancelDownload(opts: { id: string; keep?: boolean }): Promise<void>;
  deleteDownload(opts: { id: string }): Promise<void>;
  downloadStatus(opts: { id: string }): Promise<NativeStatus>;
  activeDownloads(): Promise<{ ids: string[] }>;
  addListener(event: string, fn: (e: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}
/** A file the native side left out (GalleryDownloadSkip); `detail` from app builds after 432. */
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
const measuredListeners = new Set<(id: string) => void>();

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
async function nativeDownload(id: string, files: FileSpec[], ctl: RunControl, site: { site: string; connections: number; gapMs: number }): ReturnType<NativeExtra['downloadFiles']> {
  const sub = nx
    .addListener('galleryDownloadProgress', (e) => {
      if (e.id === id && typeof e.fraction === 'number') ctl.progress(e.fraction, typeof e.bytes === 'number' ? e.bytes : undefined);
    })
    .catch(() => null);
  try {
    for (let round = 0; round < 4; round++) {
      if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
      try {
        const list = files.map(({ url, headers, name, retag, hls }) => ({ url, headers, name, ...(retag ? { retag } : {}), ...(hls ? { hls } : {}) }));
        return await nx.downloadFiles({ id, files: list, cellular: !wifiOnly(), parallel: Math.min(4, site.connections), ...site });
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

/** The same failure with the page's own context added to its detail (message, code and `fatal` unchanged). */
export function annotate(err: unknown, extra: Record<string, string>): DlError {
  const detail = { ...problemDetailOf(err) };
  for (const [k, v] of Object.entries(extra)) if (detail[k] === undefined) detail[k] = v;
  return new DlError(messageOf(err), codeOf(err) || 'FAILED', err instanceof DlError && err.fatal, detail);
}

/** "hls ×1, mp4 ×2, photos 14" for a failure's detail. */
export function streamsLabel(files: { kind: 'photo' | 'video'; hls?: boolean; name: string }[]): string {
  const hls = files.filter((f) => f.hls).length;
  const whole = files.filter((f) => f.kind === 'video' && !f.hls).length;
  const photos = files.filter((f) => f.kind === 'photo' && !f.name.startsWith('cover.')).length;
  const bits = [hls ? `hls ×${hls}` : '', whole ? `video file ×${whole}` : '', photos ? `photos ${photos}` : ''].filter(Boolean);
  return bits.join(', ') || 'cover only';
}

async function runNative(item: DlItem, ctl: RunControl): Promise<DlResult> {
  let step = 'source';
  let streams = '';
  try {
    return await runNativeSteps(item, ctl, (s) => (step = s), (s) => (streams = s));
  } catch (err) {
    throw annotate(err, { 'page.step': step, ...(streams ? { streams } : {}) });
  }
}

async function runNativeSteps(item: DlItem, ctl: RunControl, at: (step: string) => void, saw: (streams: string) => void): Promise<DlResult> {
  const source = await sourceFor(item.sourceId);
  if (!source) throw new DlError('Its gallery source was removed', 'NO_SOURCE', true);
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  at('post page');
  const d = details.get(item.id) ?? (await withTimeout(callCore<MediaPostDetail>('media.post', { sourceId: item.sourceId, postId: item.post.id, peek: true }), 60_000, 'The post took too long to load'));
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  at('video address');
  const files = await filesOf(source, item.post, d, ctl);
  saw(streamsLabel(files));
  if (!files.length) throw new DlError('Nothing to download in this post.', 'EMPTY', true);
  ctl.progress(0);
  at('native download');
  // The site's allowance: its posts downloading at once share it natively, request by request (GalleryDownloader).
  const pace = await callCore<{ connections?: number; gapMs?: number } | null>('media.downloadPace', { sourceId: item.sourceId }).catch(() => null);
  const site = { site: `media:${item.sourceId}`, connections: pace?.connections ?? 2, gapMs: pace?.gapMs ?? 0 };
  const res = await nativeDownload(item.id, files, ctl, site);
  if (ctl.aborted()) throw new DlError('Download stopped', 'ABORTED');
  const skipped = res.skipped ?? [];
  // Every video and photo was left out (at most the cover saved): keep nothing and say why.
  if (skipped.length && !res.files.some((f) => !f.name.startsWith('cover.'))) {
    await nx.deleteDownload({ id: item.id }).catch(() => undefined);
    const first = skipped[0];
    throw new DlError(first?.message ?? 'This video can’t be downloaded.', first?.code ?? 'SKIPPED', true, { ...(first?.detail ?? {}), ...(first ? { file: first.name } : {}) });
  }
  // Saved, but some videos were left out: each one is kept in Download Problems too.
  for (const sk of skipped) noteSkipped(item, sk, skipped.length);
  at('record');
  for (const f of res.files) if (f.problem) logQueue('dl', 'format', `${item.id}/${f.name}`, f.problem);
  const note = res.files.find((f) => f.problem?.startsWith('Saved at '))?.problem;
  const kinds = new Map(files.map((f) => [f.name, f.kind]));
  const len =
    d.durationSec ??
    item.post.durationSec ??
    (d.videos.length ? ((await callCore<Record<string, number> | null>('media.lengths', { sourceId: item.sourceId, ids: [item.post.id] }).catch(() => null)) ?? {})[item.post.id] : undefined);
  const keep: MediaPost = { ...item.post, ...(len !== undefined ? { durationSec: len } : {}), ...(item.post.cover || !d.cover ? {} : { cover: d.cover }), ...(d.photos.length ? { photoCount: d.photos.length } : {}) };
  await callCore('media.downloadAdd', { sourceId: item.sourceId, post: keep, id: item.id, files: res.files.map((f) => ({ name: f.name, bytes: f.bytes, kind: kinds.get(f.name) ?? 'photo' })) });
  details.delete(item.id);
  // Measure each video (size, frame rate) for the Downloads quality pill, beside the queue: the lane is free for the
  // next post at once (measuring reads the saved files, never the network; it used to hold the lane up to 45 s).
  const measured = res.files.map((f) => ({ name: f.name, kind: kinds.get(f.name) ?? 'photo' }));
  if (measured.some((f) => f.kind === 'video'))
    void withTimeout(afterDownload(item.id, measured), 45_000, 'measuring took too long')
      .catch(() => undefined)
      .then(() => {
        for (const fn of measuredListeners) fn(item.id);
      });
  const reason = skipped[0]?.message;
  return { skipped: skipped.length, ...(reason ? { reason } : {}), ...(note ? { note } : {}) };
}

/** How long the native side may report "every file saved, now checking" (format checks, a passthrough rewrite or a
 *  re-encode of a long video: GalleryNormalize.swift) before the watchdog may judge it stalled. */
export const FINISHING_MAX_MS = 45 * 60_000;

/**
 * The watchdog's second opinion from downloadStatus: moving when its numbers changed since the last look, or while
 * the native side is still active with every file done (the post's checking phase sends no progress; a minute of it
 * used to be taken for a stall, which cancelled the post and, after 3 tries, deleted it).
 */
export function nativeMoving(st: Pick<NativeStatus, 'active' | 'done' | 'total' | 'fraction'>, before: string | undefined, finishingSince: number | undefined, now: number): { moving: boolean; mark: string; finishing: boolean } {
  const mark = `${st.active}/${st.done}/${st.fraction.toFixed(4)}`;
  const finishing = st.active && st.total > 0 && st.done >= st.total;
  if (finishing) return { moving: finishingSince === undefined || now - finishingSince < FINISHING_MAX_MS, mark, finishing };
  return { moving: st.active && before !== mark, mark, finishing };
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
const finishingSince = new Map<string, number>();

// --- Per-source caps, network and heat.

const capCache = new Map<string, Promise<number>>();
/** The source's own limit of downloads at once (its adapter's rate hint), default 3. */
function hostCapOf(sourceId: string): Promise<number> {
  let p = capCache.get(sourceId);
  if (!p) {
    p = callCore<{ maxConcurrent?: number }>('media.sourceRate', { sourceId })
      .then((r) => (typeof r?.maxConcurrent === 'number' && r.maxConcurrent >= 1 ? Math.min(MAX_LANES, Math.floor(r.maxConcurrent)) : 3))
      .catch(() => 3);
    capCache.set(sourceId, p);
  }
  return p;
}

const WIFI_KEY = 'tachinovel.v2.downloadWifiOnly';
/** "Download on Wi-Fi only" (default on). */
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
  downloadQueue.poke();
}

/** From powerState / "galleryPowerState" (GalleryPower.swift): cellular only (no Wi-Fi), and the heat. */
const net = { cellular: false, thermal: 'nominal' as string };

/** Expected bytes of a post from its list data: a video by its length (about 0.6 MB a second), else its photos. */
export function expectedBytes(post: MediaPost): number {
  if (post.hasVideo) return post.durationSec && post.durationSec > 0 ? post.durationSec * 0.6e6 : 60e6;
  return Math.max(1, post.photoCount ?? 10) * 0.8e6;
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

/** A video the native side left out of a post that was otherwise saved: kept in Download Problems ('partial'). */
function noteSkipped(item: DlItem, sk: NativeSkip, count: number): void {
  recordDownloadProblem({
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
  });
}

/** A failed try of a post, kept in Download Problems (the toast and the queue log are short-lived). */
function noteFailure(item: DlItem, err: unknown, final: boolean): void {
  recordDownloadProblem({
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
  });
}

/** Retry a post left out after its tries (ERO › Downloads' failed list, Download Problems). */
export function retryFailedDownload(o: { id: string; sourceId: string; post: MediaPost }): { status: 'added' | 'queued'; done: Promise<DlResult> } {
  const r = downloadQueue.add({ id: o.id, sourceId: o.sourceId, post: o.post, size: expectedBytes(o.post), front: true });
  return { status: r.status, done: r.done };
}

export const downloadQueue = createDownloadQueue({
  run: runNative,
  abort: async (item, why) => {
    // A watchdog or pause keeps what is saved (the next try resumes); remove/stop deletes a post never recorded.
    const keep = why === 'watchdog' || why === 'pause' || (await listedIds()).has(item.id);
    await nx.cancelDownload({ id: item.id, keep });
  },
  discard: async (item) => {
    if ((await listedIds()).has(item.id)) {
      await nx.cancelDownload({ id: item.id, keep: true }).catch(() => undefined);
      return;
    }
    await nx.cancelDownload({ id: item.id }).catch(() => undefined);
  },
  moving: async (item) => {
    const st = await nx.downloadStatus({ id: item.id });
    const r = nativeMoving(st, lastSeen.get(item.id), finishingSince.get(item.id), Date.now());
    lastSeen.set(item.id, r.mark);
    if (!r.finishing) finishingSince.delete(item.id);
    else if (!finishingSince.has(item.id)) finishingSince.set(item.id, Date.now());
    return r.moving;
  },
  load: loadSaved,
  save: saveQueue,
  log: (kind, id, why) => logQueue('dl', kind, id, why),
  failed: noteFailure,
  finished: (item, r) => {
    for (const fn of finishedListeners) fn(item.id, r);
  },
  hidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden',
  hostCap: (sourceId) => hostCapOf(sourceId),
  laneCap: () => (net.thermal === 'serious' || net.thermal === 'critical' ? 2 : net.cellular ? 3 : MAX_LANES),
  blocked: () => (net.cellular && wifiOnly() ? 'Waiting for Wi-Fi' : null),
  sizeOf: (item) => expectedBytes(item.post),
  watchdogMs: testWatchdogMs(),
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
  const r = downloadQueue.add({ id: o.id, sourceId: o.source.id, post: o.post, size: expectedBytes(o.post) });
  const st = downloadQueue.state();
  return { status: r.status, inLine: st.waiting.length + st.running.length, done: r.done };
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
  // Network (Wi-Fi only, fewer lanes on cellular) and heat (2 lanes when hot), pushed by GalleryPower.swift.
  const power = TachiNative as unknown as {
    powerState?: () => Promise<Record<string, unknown>>;
  };
  const takePower = (e: Record<string, unknown>): void => {
    if (typeof e.cellular === 'boolean') net.cellular = e.cellular;
    if (typeof e.thermal === 'string') net.thermal = e.thermal;
    downloadQueue.poke();
  };
  void nx.addListener('galleryPowerState', takePower).catch(() => undefined);
  void Promise.resolve(power.powerState?.())
    .then((p) => {
      if (p) takePower(p);
    })
    .catch(() => undefined);
  const go = (): void => {
    if (autoStarted) return;
    autoStarted = true;
    startDownloadQueue();
  };
  window.setTimeout(go, 1200);
}
