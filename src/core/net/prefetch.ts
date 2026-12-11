/**
 * Idle prefetch: work that makes the next screen open instantly (the next listing page, the details and chapter list
 * of the tiles on screen, the next chapter's pages), run at the lowest priority:
 *   - one job at a time for the whole app, at least GAP_MS apart (spread out, never a burst);
 *   - a job starts only when its source is idle (`idle()`: nothing of the owner's in flight, no backoff, no check), and
 *     is dropped if that doesn't happen within WAIT_MS;
 *   - a new screen (another `scope`) drops every job still waiting from the old one (the owner moved on);
 *   - at most MAX_QUEUE waiting; a job already kept fresh is skipped by the caller.
 * Its requests go through the same learned per-host pace as everything else (rate.ts). Whether to prefetch at all on
 * cellular, Low Data Mode or Low Power Mode is decided by the page (src/ui/net-policy.ts).
 */
export const PREFETCH = { GAP_MS: 400, WAIT_MS: 30_000, POLL_MS: 250, MAX_QUEUE: 16 };

interface Job {
  scope: string;
  key: string;
  idle: () => boolean;
  run: () => Promise<unknown>;
  at: number;
  resolve: (v: unknown) => void;
}

export class Prefetcher {
  private queue: Job[] = [];
  private running = false;
  private lastEnd = Number.NEGATIVE_INFINITY;
  private scope = '';
  private wakeId: number | undefined;
  readonly stats = { run: 0, dropped: 0, failed: 0 };
  private readonly now: () => number;
  private readonly timer: { set(ms: number, cb: () => void): number; clear(id: number): void };

  constructor(now: () => number, timer: { set(ms: number, cb: () => void): number; clear(id: number): void }) {
    this.now = now;
    this.timer = timer;
  }

  /**
   * Queues a job; resolves with its result, or undefined when it was dropped or failed (prefetch never throws).
   * Same key already waiting: that job's promise.
   */
  add(scope: string, key: string, idle: () => boolean, run: () => Promise<unknown>): Promise<unknown> {
    if (scope !== this.scope) {
      this.scope = scope;
      this.dropWhere((j) => j.scope !== scope);
    }
    const same = this.queue.find((j) => j.key === key);
    if (same) return new Promise((r) => (same.resolve = chain(same.resolve, r)));
    return new Promise((resolve) => {
      this.queue.push({ scope, key, idle, run, at: this.now(), resolve });
      while (this.queue.length > PREFETCH.MAX_QUEUE) {
        this.stats.dropped++;
        this.queue.shift()?.resolve(undefined);
      }
      this.pump();
    });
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
    const j = gap <= 0 ? this.queue.find((x) => x.idle()) : undefined;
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
