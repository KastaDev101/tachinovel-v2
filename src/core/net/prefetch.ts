/**
 * Idle prefetch: work that makes the next screen open instantly (the next listing page, the details and chapter list
 * of the tiles on screen, the next chapter's pages), run at the lowest priority:
 *   - one job at a time for the whole app, at least GAP_MS apart (spread out, never a burst);
 *   - a job starts only when its source is idle (`idle()`: nothing of the owner's in flight, no backoff, no check), and
 *     is dropped if that doesn't happen within WAIT_MS;
 *   - a new screen (another `scope`) drops every job still waiting from the old one (the owner moved on), except the
 *     core's next-page read-ahead: the newest LATER_KEEP of those move to the new screen (the list stays under the
 *     series page and the reader he opened from it, and he comes back to scroll it; a source allowing ~2 requests a
 *     second needs ~4 s for the tiles' jobs alone, so the next page rarely ran before the first tap);
 *   - at most MAX_QUEUE waiting; a job already kept fresh is skipped by the caller;
 *   - a screen's own jobs (the tiles in view: the likely next tap) go ahead of the core's next-page read-ahead, which
 *     also waits LATER_MS after it was queued (the new screen asks for its tiles first), but at most LATER_MAX_MS on
 *     the screen it was queued for: then it runs next (a source pacing ~2 requests a second needs ~7 s for four
 *     tiles' details and episode lists, longer than the owner takes to scroll to the end of the first page).
 * Its requests go through the same learned per-host pace as everything else (rate.ts). Whether to prefetch at all on
 * cellular, Low Data Mode or Low Power Mode is decided by the page (src/ui/net-policy.ts).
 */
export const PREFETCH = { GAP_MS: 400, WAIT_MS: 30_000, POLL_MS: 250, MAX_QUEUE: 16, LATER_KEEP: 2, LATER_MS: 700, LATER_MAX_MS: 2500, ADOPT_MS: 3000 };

interface Job {
  scope: string;
  /** The result keys this job reads (one job may read several: a series' details and its chapter list). */
  keys: string[];
  idle: () => boolean;
  run: () => Promise<unknown>;
  /** The core's own read-ahead (scope null): waits behind the screen's jobs. */
  later: boolean;
  /** A read-ahead carried over to a newer screen: it stays behind that screen's jobs. */
  moved?: boolean;
  at: number;
  resolve: (v: unknown) => void;
}

export class Prefetcher {
  private queue: Job[] = [];
  private running = false;
  private lastEnd = Number.NEGATIVE_INFINITY;
  private scope = '';
  private wakeId: number | undefined;
  readonly stats = { run: 0, dropped: 0, failed: 0, claimed: 0 };
  private readonly now: () => number;
  private readonly timer: { set(ms: number, cb: () => void): number; clear(id: number): void };

  constructor(now: () => number, timer: { set(ms: number, cb: () => void): number; clear(id: number): void }) {
    this.now = now;
    this.timer = timer;
  }

  /**
   * Queues a job; resolves with its result, or undefined when it was dropped or failed (prefetch never throws).
   * Same key already waiting: that job's promise. `scope` null = the current screen's (the core's own read-ahead).
   * Several keys = one job reading all of them at once (one slot, one GAP_MS).
   */
  add(scope: string | null, key: string | string[], idle: () => boolean, run: () => Promise<unknown>): Promise<unknown> {
    const keys = typeof key === 'string' ? [key] : key;
    const later = scope === null;
    scope ??= this.scope;
    if (scope !== this.scope) {
      this.scope = scope;
      // The core's own next-page read-ahead (the newest few) moves along: still behind the new screen's own jobs.
      // One queued in the last ADOPT_MS is the listing that drew this screen: it is this screen's own.
      const t = this.now();
      const kept = this.queue.filter((j) => j.later).slice(-PREFETCH.LATER_KEEP);
      for (const j of kept) {
        j.scope = scope;
        j.moved ||= t - j.at >= PREFETCH.ADOPT_MS;
      }
      this.dropWhere((j) => j.scope !== scope);
    }
    const same = this.queue.find((j) => j.keys.some((x) => keys.includes(x)));
    if (same) return new Promise((r) => (same.resolve = chain(same.resolve, r)));
    return new Promise((resolve) => {
      const job = { scope, keys, idle, run, later, at: this.now(), resolve };
      const i = later ? -1 : this.queue.findIndex((x) => x.later);
      this.queue.splice(i < 0 ? this.queue.length : i, 0, job);
      while (this.queue.length > PREFETCH.MAX_QUEUE) {
        // The oldest waiting job goes.
        const old = this.queue.reduce((a, x) => (x.at < a.at ? x : a));
        this.queue = this.queue.filter((x) => x !== old);
        this.stats.dropped++;
        old.resolve(undefined);
      }
      this.pump();
    });
  }

  /**
   * The owner asked for this item himself: a job still waiting for it is answered by his call (it never runs). One
   * already running is joined by the result cache (one request for both).
   */
  claim(key: string, answer: Promise<unknown>): void {
    const j = this.queue.find((x) => x.keys.includes(key));
    if (!j) return;
    // A job reading other things too still runs for those (the owner's own call answers this one; the job joins it).
    if (j.keys.length > 1) {
      j.keys = j.keys.filter((x) => x !== key);
      this.stats.claimed++;
      return;
    }
    this.queue = this.queue.filter((x) => x !== j);
    this.stats.claimed++;
    answer.then(j.resolve, () => j.resolve(undefined));
  }

  /** Drops everything waiting (the app went to the background, a refresh). */
  cancel(): void {
    this.dropWhere(() => true);
  }

  waiting(): number {
    return this.queue.length;
  }

  private dropWhere(f: (j: Job) => boolean): void {
    const keep: Job[] = [];
    for (const j of this.queue) {
      if (f(j)) {
        this.stats.dropped++;
        j.resolve(undefined);
      } else keep.push(j);
    }
    this.queue = keep;
  }

  private pump(): void {
    if (this.running || this.wakeId !== undefined || !this.queue.length) return;
    const t = this.now();
    // Expired: waited too long for an idle moment.
    this.dropWhere((j) => t - j.at > PREFETCH.WAIT_MS);
    const gap = this.lastEnd + PREFETCH.GAP_MS - t;
    const due = (x: Job): boolean => x.later && !x.moved && t - x.at >= PREFETCH.LATER_MAX_MS;
    const ready = (x: Job): boolean => (!x.later || t - x.at >= PREFETCH.LATER_MS) && x.idle();
    const j = gap <= 0 ? (this.queue.find((x) => due(x) && x.idle()) ?? this.queue.find(ready)) : undefined;
    if (!j) {
      if (!this.queue.length) return;
      this.wakeId = this.timer.set(Math.max(gap, PREFETCH.POLL_MS), () => {
        this.wakeId = undefined;
        this.pump();
      });
      return;
    }
    this.queue = this.queue.filter((x) => x !== j);
    this.running = true;
    this.stats.run++;
    void j
      .run()
      .then(
        (v) => j.resolve(v),
        () => {
          this.stats.failed++;
          j.resolve(undefined);
        },
      )
      .finally(() => {
        this.running = false;
        this.lastEnd = this.now();
        this.pump();
      });
  }
}

function chain(a: (v: unknown) => void, b: (v: unknown) => void): (v: unknown) => void {
  return (v) => {
    a(v);
    b(v);
  };
}
