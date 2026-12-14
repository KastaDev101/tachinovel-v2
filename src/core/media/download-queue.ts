/**
 * ERO › Downloads: the ONE global download queue's engine. Every download tap (a tile, a post page, Saved › Download
 * All) only adds posts to it, in the order tapped. It runs in the core (src/core/media/download-runner.ts, wired in
 * core.ts), so it keeps going with the screen off; the page shows it (src/ui/media/download-queue.ts). It is kept in
 * the app's own storage, so it resumes by itself after the app restarts (a post the native side is still downloading
 * is adopted, not started again).
 *
 * Several posts download at once, chosen so a whole batch finishes soonest:
 *  - per source (host): its own limit (the adapter's rate hint, default 3), taken in turn so one slow site never
 *    holds up the others; tap order within a source; a 429/503 halves that source's lanes and waits out Retry-After;
 *  - in total: a throughput controller (LaneController) starts at 3 lanes, adds one while each added lane raises the
 *    bytes per second (5 s windows) by more than 10%, steps back at the plateau, drops one on errors; at most 8
 *    (3 on cellular, 2 on a hot phone); "Wi-Fi only" (default) holds new starts on cellular;
 *  - the mix: one large post always running (the largest first), small ones beside it so progress shows.
 *
 * Per post: up to 3 tries with a growing pause; a post that fails 3 times is skipped with its reason, and the queue
 * goes on. A full iPhone (NO_SPACE) or a step that needs the app on screen (FOREGROUND_ONLY: a site's own page render
 * while the app is in the background) waits without using up a try. Native side: GalleryDownloader.swift (files and
 * byte-range chunks already saved are kept, so a retry resumes).
 *
 * Phases (owner 2026-12-14: ~100 X downloads left out with WATCHDOG "No progress for a minute"): a try tells the queue
 * what it is doing (RunControl.phase). Only 'download' (bytes moving) is judged by the no-progress watchdog (a minute,
 * with the native side's second opinion; 5 minutes while the app is in the background, where iOS may hold a transfer
 * back). The other phases are known waits with their own upper bound (PHASE_MAX_MS): getting the post page or the video
 * address (their calls time out first), waiting out a site's rate-limit window (its known end + 30 s), finishing
 * (checking / rewriting a saved file, 45 min), recording. A site's "slow down" (429/503, an adapter's rate-limit error
 * with its window's end) makes the whole source wait for that end and never uses a try (up to MAX_THROTTLES). A post
 * whose 3 tries failed only for passing reasons (the watchdog, a timeout, the network, an expired address, a rate
 * limit) is not left out: it waits ROUND_WAIT_MS (5, 15, 30, 60 min) and gets 3 more tries each time (4 more rounds),
 * shown as "waiting to retry". Every failure records the phase it was in (Download Problems: `phase`, `phase.for`).
 *
 * No app imports beyond types and timers (injected), so tests drive it with fakes.
 */
import type { MediaPost } from './contract.ts';
import { FOREGROUND_ONLY, FOREGROUND_WAIT_MS, NO_SPACE, NO_SPACE_MESSAGE, NO_SPACE_WAIT_MS } from '../download-codes.ts';
import { every, sleep, type Timers } from '../downloads/timers.ts';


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
  /** Waiting for the app to come back on screen (FOREGROUND_ONLY). Not kept across a restart. */
  waitsForApp?: boolean;
  /** Rounds of 3 tries used up for passing reasons (watchdog, timeout, network, expired address, rate limit). Kept. */
  rounds?: number;
  /** The next round starts at this time (epoch ms): "waiting to retry". Kept across a restart. */
  retryAt?: number;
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
  /** A site's "slow down" with its window's end (ms from now), and why ('rate-limited'). */
  retryAfterMs?: number;
  reason?: string;
  constructor(message: string, code: string, fatal = false, detail: Record<string, string> = {}) {
    super(message);
    this.code = code;
    this.fatal = fatal;
    this.detail = detail;
  }
}

type AbortWhy = 'pause' | 'remove' | 'stop' | 'watchdog';

/**
 * What a try is doing. 'download' = bytes moving (the only phase the no-progress watchdog judges); the rest are known
 * waits with their own upper bound (PHASE_MAX_MS). A try that never names a phase is judged as 'download' throughout.
 */
export type DlPhase = 'start' | 'site-wait' | 'post' | 'address' | 'download' | 'finishing' | 'record';

/** How long the native side may report "every file saved, now checking" (format checks, a passthrough rewrite or a
 *  re-encode of a long video: GalleryNormalize.swift) before the try is taken as stuck. */
export const FINISHING_MAX_MS = 45 * 60_000;

/** The longest a try may stay in each known-wait phase (its own calls time out well before: 20-60 s). */
export const PHASE_MAX_MS: Record<Exclude<DlPhase, 'download'>, number> = {
  start: 3 * 60_000,
  'site-wait': 20 * 60_000,
  post: 3 * 60_000,
  address: 3 * 60_000,
  finishing: FINISHING_MAX_MS,
  record: 3 * 60_000,
};

/** No data for this long while the app is in the background (iOS may hold a transfer back for a while there). */
export const HIDDEN_WATCHDOG_MS = 5 * 60_000;
/** A site's "slow down" never uses a try, up to this many times per post (then it counts like any failure). */
export const MAX_THROTTLES = 30;
/** Pauses before each further round of 3 tries for a post that failed only for passing reasons. */
export const ROUND_WAIT_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 30 * 60_000, 60 * 60_000];

export interface RunControl {
  /** 0-1 over the post's files, and the bytes received so far for this try; also feeds the watchdog. */
  progress(fraction: number, bytes?: number): void;
  /**
   * What the try does now (a new phase starts its own clock). `until`: a known wait's end (site-wait: the rate
   * window's reset). `http`: the last HTTP status seen, for the failure's record.
   */
  phase(p: DlPhase, info?: { until?: number; http?: number }): void;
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
  /**
   * While true the app is in the background. Without `hiddenWatchdogMs` (the page: its timers sleep there) the
   * watchdog doesn't judge; with it (the core: its timers run with the screen off) it judges with that longer limit.
   */
  hiddenWatchdogMs?: number;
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
  /** Timers (the core's native ones, or the page's setTimeout). */
  timers: Timers;
  watchdogMs?: number;
  backoffMs?: readonly number[];
  maxTries?: number;
  /** Pauses before each further round of tries (passing failures); [] = none (left out after the first round). */
  roundWaitMs?: readonly number[];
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

/**
 * A site said "slow down": a 429 / 503, the runner's THROTTLED, or an adapter's own rate-limit error (reason
 * 'rate-limited', e.g. the X adapter's spent operation window): the host's lanes halve and it waits out the end.
 */
export function isThrottle(err: unknown): boolean {
  if (/^(HTTP_429|HTTP_503|THROTTLED)$/.test(codeOf(err))) return true;
  return (err as { reason?: unknown } | null)?.reason === 'rate-limited';
}

/** The longest wait taken from a site (an X rate window is 15 min, clamped to 20 by its adapter). */
const RETRY_AFTER_MAX_MS = 30 * 60_000;

/** Retry-After in ms: a failure's own `retryAfterMs`, else its message ("retry after 30 s"), if it says. */
export function retryAfterOf(err: unknown): number | undefined {
  const own = (err as { retryAfterMs?: unknown } | null)?.retryAfterMs;
  if (typeof own === 'number' && Number.isFinite(own) && own >= 0) return Math.min(RETRY_AFTER_MAX_MS, own);
  const m = /retry after (\d+(?:\.\d+)?) ?s/i.exec(messageOf(err));
  return m ? Math.min(RETRY_AFTER_MAX_MS, Number(m[1]) * 1000) : undefined;
}

/**
 * A failure that says nothing about the post itself, so it never leaves the post out for good: the watchdog, a
 * timeout, the network, an expired or refused address (403 / 410: a fresh one is asked next try), a site's "slow down".
 */
export function isPassing(err: unknown): boolean {
  return isThrottle(err) || /^(WATCHDOG|TIMEOUT|NETWORK|HTTP_403|HTTP_410|HTTP_408)$/.test(codeOf(err));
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
  kill: ((why: AbortWhy, message?: string) => void) | null;
  phase: DlPhase;
  phaseAt: number;
  /** A known wait's end (site-wait). */
  phaseUntil?: number;
  /** When bytes last grew. */
  dataAt: number;
  /** The last HTTP status the try reported. */
  http?: number;
  /** (time, bytes) of the last ~15 s, for the speed. */
  samples: [number, number][];
  /** The app was in the background when the try failed. */
  hidden?: boolean;
}

export interface DlRunning {
  item: DlItem;
  fraction: number;
  bytes: number;
  /** What the try is doing now (the card shows "getting the address", "waiting for the site", …). */
  phase?: DlPhase;
  /** A known wait's end (site-wait). */
  until?: number;
}

/** "812.4 MB", "1.92 GB". */
function mb(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}

/** "45 s", "3 min". */
function secs(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 120 ? `${s} s` : `${Math.round(s / 60)} min`;
}

const PHASE_WORDS: Record<DlPhase, string> = {
  start: 'starting',
  'site-wait': 'waiting for the site (rate limit)',
  post: 'getting the post page',
  address: 'getting the video address',
  download: 'downloading',
  finishing: 'finishing (checking the saved file)',
  record: 'recording in Downloads',
};

/** Bytes per second over the run's recent samples. */
function speedOf(run: Pick<Run, 'samples'>): number {
  const a = run.samples[0];
  const b = run.samples[run.samples.length - 1];
  if (!a || !b || b[0] - a[0] < 1000) return 0;
  return Math.max(0, ((b[1] - a[1]) * 1000) / (b[0] - a[0]));
}

/**
 * Where a try was, for Download Problems and the queue log (technical, no content): "downloading 812.4 of ~4096.0 MB
 * at 1.9 MB/s", "getting the video address", "waiting for the site (rate limit) · 4 min left".
 */
export function phaseLine(run: Pick<Run, 'phase' | 'phaseUntil' | 'bytes' | 'fraction' | 'samples'>, t: number): string {
  const words = PHASE_WORDS[run.phase];
  if (run.phase === 'site-wait' && run.phaseUntil) return `${words} · ${secs(Math.max(0, run.phaseUntil - t))} left`;
  if (run.phase !== 'download') return words;
  if (run.bytes <= 0) return `${words} · no data yet`;
  const total = run.fraction > 0.002 ? run.bytes / run.fraction : 0;
  const speed = speedOf(run);
  return `${words} ${mb(run.bytes)}${total > run.bytes ? ` of ~${mb(total)}` : ''}${speed > 0 ? ` at ${speed >= 1e6 ? `${(speed / 1e6).toFixed(1)} MB/s` : `${Math.round(speed / 1e3)} KB/s`}` : ''}`;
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
  const timers = deps.timers;
  let notifyTimer: unknown = null;
  let wakeTimer: unknown = null;
  let wakeAt = 0;
  let ticker: { stop(): void } | null = null;
  // Throughput: bytes and errors in the current window; the last window's rate (bytes/s, smoothed).
  let windowBytes = 0;
  let windowErrors = 0;
  let rate = 0;
  const finishes: number[] = [];

  const changed = (): void => {
    notifyAt = now();
    if (notifyTimer) {
      timers.clear(notifyTimer);
      notifyTimer = null;
    }
    for (const w of watchers) w();
  };
  /** Progress ticks: at most about twice a second. */
  const changedSoon = (): void => {
    if (notifyTimer) return;
    const wait = Math.max(0, 450 - (now() - notifyAt));
    notifyTimer = timers.set(wait, () => {
      notifyTimer = null;
      changed();
    });
  };
  const persist = (): void => deps.save({ items: items.map(({ waitUntil: _w, front: _f, waitsForApp: _a, ...x }) => ({ ...x })), paused });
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
    if (running.size && !ticker) ticker = every(timers, windowMs, tick);
    else if (!running.size && ticker) {
      ticker.stop();
      ticker = null;
      windowBytes = 0;
      windowErrors = 0;
    }
  };

  /** One try of `item`: resolves or rejects once, even when the native side never answers. */
  const attempt = (item: DlItem, run: Run): Promise<DlResult> =>
    new Promise<DlResult>((resolve, reject) => {
      let last = now();
      let tickAt = last;
      let over = false;
      let asking = false;
      const end = (): boolean => {
        if (over) return false;
        over = true;
        timer.stop();
        run.kill = null;
        return true;
      };
      run.kill = (why, message) => {
        if (!end()) return;
        reject(new DlError(why === 'watchdog' ? (message ?? 'No progress for a minute') : 'Download stopped', why === 'watchdog' ? 'WATCHDOG' : 'ABORTED'));
        void deps.abort(item, why).catch(() => undefined);
      };
      const stuck = (message: string, log: string): void => {
        deps.log('watchdog', item.id, log);
        run.why = 'watchdog';
        run.kill?.('watchdog', message);
      };
      const judge = (): void => {
        if (over) return;
        const t = now();
        const gap = Math.max(0, t - tickAt);
        tickAt = t;
        const hidden = deps.hidden?.() === true;
        run.hidden = hidden;
        if (hidden && !deps.hiddenWatchdogMs) {
          // The page's timers sleep in the background: never judge a try by time spent there.
          last = t;
          run.phaseAt += gap;
          return;
        }
        if (run.phase !== 'download') {
          // A known wait: judged by its own upper bound only (a rate window's end + 30 s, the calls' own timeouts …).
          const max = PHASE_MAX_MS[run.phase];
          const limit = run.phase === 'site-wait' && run.phaseUntil ? Math.min(max, Math.max(0, run.phaseUntil - run.phaseAt) + 30_000) : max;
          if (t - run.phaseAt <= limit) return;
          stuck(`Stuck ${secs(t - run.phaseAt)} ${PHASE_WORDS[run.phase]}`, `stuck ${secs(t - run.phaseAt)} ${PHASE_WORDS[run.phase]}`);
          return;
        }
        const limit = hidden ? (deps.hiddenWatchdogMs ?? watchdogMs) : watchdogMs;
        if (t - last < limit || asking) return;
        asking = true;
        const check = deps.moving ? deps.moving(item).catch(() => false) : Promise.resolve(false);
        void check.then((moving) => {
          asking = false;
          if (over) return;
          if (moving) {
            last = now();
            return;
          }
          const quiet = now() - run.dataAt;
          stuck(
            hidden ? `No data for ${secs(limit)} with the app in the background` : limit === 60_000 ? 'No progress for a minute' : `No progress for ${secs(limit)}`,
            `no progress for ${secs(Math.min(quiet, now() - run.phaseAt))} ${phaseLine(run, now())}${hidden ? ' (app in the background)' : ''}`,
          );
        });
      };
      const timer = every(timers, Math.max(250, Math.min(5000, watchdogMs / 4)), judge);
      const ctl: RunControl = {
        progress: (f, bytes) => {
          if (over) return;
          const t = now();
          last = t;
          run.fraction = Math.min(1, Math.max(0, f));
          if (typeof bytes === 'number' && bytes > run.bytes) {
            windowBytes += bytes - run.bytes;
            run.bytes = bytes;
            run.dataAt = t;
            run.samples.push([t, bytes]);
            while (run.samples.length > 2 && t - (run.samples[0]?.[0] ?? t) > 15_000) run.samples.shift();
          }
          changedSoon();
        },
        phase: (p, info) => {
          if (over) return;
          if (typeof info?.http === 'number') run.http = info.http;
          if (p === run.phase && info?.until === run.phaseUntil) return;
          const t = now();
          run.phase = p;
          run.phaseAt = t;
          run.phaseUntil = info?.until;
          last = t; // the new phase starts its own clock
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

  /** The failure with where the try was (phase, time in it, bytes, speed, HTTP status) added to its detail. */
  const withPhase = (err: unknown, run: Run): unknown => {
    const t = now();
    const extra: Record<string, string> = {
      phase: phaseLine(run, t),
      'phase.for': secs(t - run.phaseAt),
      ...(run.bytes > 0 ? { 'try.bytes': String(run.bytes), 'try.lastData': `${secs(t - run.dataAt)} ago` } : {}),
      ...(run.http ? { 'try.http': String(run.http) } : {}),
      ...(run.hidden ? { 'app.background': 'yes' } : {}),
      ...(run.item.rounds ? { round: String(run.item.rounds + 1) } : {}),
    };
    const e = err as { detail?: unknown; message?: unknown } | null;
    const base = e && typeof e.detail === 'object' && e.detail ? (e.detail as Record<string, string>) : {};
    const detail = { ...base };
    for (const [k, v] of Object.entries(extra)) if (detail[k] === undefined) detail[k] = v;
    if (err instanceof DlError) {
      const out = new DlError(err.message, err.code, err.fatal, detail);
      if (err.retryAfterMs !== undefined) out.retryAfterMs = err.retryAfterMs;
      if (err.reason !== undefined) out.reason = err.reason;
      return out;
    }
    if (err instanceof Error) return Object.assign(err, { detail });
    return new DlError(messageOf(err), codeOf(err) || 'FAILED', false, detail);
  };

  /** One try of one post; afterwards the post is done, skipped, waiting for a retry, or back in line (pause). */
  const runOne = async (item: DlItem): Promise<void> => {
    const t0 = now();
    const run: Run = { item, fraction: 0, bytes: 0, startedAt: t0, why: null, kill: null, phase: 'download', phaseAt: t0, dataAt: t0, samples: [] };
    running.set(item.id, run);
    const host = hostOf(item.sourceId);
    host.inFlight++;
    item.front = false;
    item.tries++;
    if (item.retryAt) delete item.retryAt;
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
    } catch (raw) {
      const why = run.why;
      const err = withPhase(raw, run);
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
      } else if (codeOf(err) === FOREGROUND_ONLY) {
        // A step only the app on screen can do (a site's own page render): it waits for the app, no try used.
        item.tries = Math.max(0, item.tries - 1);
        item.waitUntil = now() + FOREGROUND_WAIT_MS;
        item.waitsForApp = true;
        deps.log('pause', item.id, messageOf(err));
        persist();
      } else if (isThrottle(err) && (item.throttles ?? 0) < MAX_THROTTLES) {
        // The site said slow down (a 429, or its rate window is spent): not the post's fault, so no try is used; the
        // whole source waits for the window's end, so the posts behind it never burn their tries on it either.
        windowErrors++;
        item.throttles = (item.throttles ?? 0) + 1;
        item.tries = Math.max(0, item.tries - 1);
        item.waitUntil = throttled(item.sourceId, err);
        deps.log('pause', item.id, `${messageOf(err)}: that site waits ${secs(item.waitUntil - now())} and gets fewer downloads at once for a while (${phaseLine(run, now())})`);
        persist();
      } else {
        const fatal = (err instanceof DlError && err.fatal) || isUnimplemented(err);
        const rounds = item.rounds ?? 0;
        const roundWait = (deps.roundWaitMs ?? ROUND_WAIT_MS)[rounds];
        if (!fatal && item.tries >= maxTries && isPassing(err) && roundWait !== undefined) {
          // Every try failed for passing reasons only: not left out; another round of tries after a long pause.
          windowErrors++;
          item.rounds = rounds + 1;
          item.tries = 0;
          item.retryAt = now() + roundWait;
          item.waitUntil = item.retryAt;
          deps.log('retry', item.id, `try ${maxTries} of ${maxTries} failed (${codeOf(err) || 'FAILED'} while ${phaseLine(run, now())}): ${messageOf(err)}; waiting ${secs(roundWait)} to retry (round ${rounds + 2} of ${(deps.roundWaitMs ?? ROUND_WAIT_MS).length + 1})`);
          deps.failed?.(item, err, false);
          persist();
        } else if (fatal || item.tries >= maxTries) {
          const reason = messageOf(err);
          deps.log('skip', item.id, `${fatal ? '' : `after ${item.tries} tries: `}${reason} (${codeOf(err) || 'FAILED'} while ${phaseLine(run, now())})`);
          deps.failed?.(item, err, true);
          lastSkip = { title: item.post.title || 'A post', reason };
          drop(item.id);
          done++;
          persist();
          // What a passing failure saved stays (Retry resumes it); anything else that was never recorded goes.
          if (fatal || !isPassing(err)) await deps.discard(item).catch(() => undefined);
          settle(item.id, { err });
        } else {
          windowErrors++;
          if (isThrottle(err)) item.waitUntil = throttled(item.sourceId, err);
          deps.log('retry', item.id, `try ${item.tries} of ${maxTries} failed (${codeOf(err) || 'FAILED'} while ${phaseLine(run, now())}): ${messageOf(err)}`);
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
      if (wakeTimer) timers.clear(wakeTimer);
      wakeAt = next;
      wakeTimer = timers.set(Math.max(10, next - t), () => {
        wakeTimer = null;
        schedule();
      });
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
        const back = saved.items.filter((x) => x && typeof x.id === 'string' && !have.has(x.id));
        // A post waiting for its next round keeps waiting after a restart.
        for (const x of back) if (typeof x.retryAt === 'number' && x.retryAt > now()) x.waitUntil = x.retryAt;
        items = [...back, ...items];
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
      const runs: DlRunning[] = [...running.values()].map((r) => ({ item: r.item, fraction: r.fraction, bytes: r.bytes, phase: r.phase, ...(r.phaseUntil ? { until: r.phaseUntil } : {}) }));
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
    /** The app is on screen again: posts waiting for it go now. */
    appInFront(): void {
      for (const x of items) {
        if (!x.waitsForApp) continue;
        x.waitsForApp = false;
        x.waitUntil = 0;
      }
      schedule();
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
      while (running.size || (!paused && items.length)) await sleep(timers, 5);
    },
  };
  return api;
}

export type DownloadQueue = ReturnType<typeof createDownloadQueue>;
