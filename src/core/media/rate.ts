/**
 * Adaptive request pacing per site host (media sources). Every HTTP call an adapter makes goes through its source's
 * RateGroup: at most `cur` requests in flight per host, starts at least `minGapMs` apart. `cur` starts at 4 (or the
 * adapter's max when lower), drops by half on 429/503 or a timeout (and waits out Retry-After; a 429/503 is retried
 * up to twice), and climbs back by one after a run of fast successes, up to the adapter's declared max
 * (MediaAdapter.rate, default 6 at once, 50 ms apart). An adapter's own throttling (ctx.sleep) runs inside its calls, so this never makes it go faster.
 */
import type { MediaHttpResponse } from './contract.ts';

export interface RateTimer {
  set(ms: number, cb: () => void): number;
  clear(id: number): void;
}

export interface RateHint {
  maxConcurrent?: number;
  minGapMs?: number;
}

export const RATE_DEFAULTS = { maxConcurrent: 6, minGapMs: 50, start: 4, upAfter: 8, fastMs: 2500, retries: 2, backoffMs: 2000, maxBackoffMs: 60_000 };

/** Retry-After as milliseconds (seconds or an HTTP date); undefined when missing or unreadable. */
export function retryAfterMs(h: Record<string, string> | undefined, now: number): number | undefined {
  const v = h?.['retry-after'] ?? h?.['Retry-After'];
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const s = Number(v.trim());
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const t = Date.parse(v);
  return Number.isFinite(t) ? Math.max(0, t - now) : undefined;
}

class HostRate {
  cur: number;
  inFlight = 0;
  backoffUntil = 0;
  private lastStart = Number.NEGATIVE_INFINITY;
  private okRun = 0;
  private queue: (() => void)[] = [];
  private wakeId: number | undefined;
  /** Highest number of requests ever in flight at once (tests). */
  peak = 0;

  private readonly g: RateGroup;

  constructor(g: RateGroup, max: number) {
    this.g = g;
    this.cur = Math.min(RATE_DEFAULTS.start, max);
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push(() => {
        this.inFlight++;
        this.peak = Math.max(this.peak, this.inFlight);
        this.lastStart = this.g.now();
        task()
          .then(resolve, reject)
          .finally(() => {
            this.inFlight--;
            this.pump();
          });
      });
      this.pump();
    });
  }

  private pump(): void {
    const t = this.g.timer;
    while (this.queue.length && this.inFlight < this.cur) {
      const now = this.g.now();
      const wait = t ? Math.max(this.backoffUntil - now, this.lastStart + this.g.minGapMs - now) : 0;
      if (wait > 0) {
        if (this.wakeId === undefined && t)
          this.wakeId = t.set(wait, () => {
            this.wakeId = undefined;
            this.pump();
          });
        return;
      }
      this.queue.shift()?.();
    }
  }

  /** A 429/503: half the requests in flight, wait out Retry-After (or a short default). */
  slowDown(afterMs: number | undefined): void {
    this.cur = Math.max(1, Math.floor(this.cur / 2));
    this.okRun = 0;
    const ms = Math.min(RATE_DEFAULTS.maxBackoffMs, afterMs ?? RATE_DEFAULTS.backoffMs);
    this.backoffUntil = Math.max(this.backoffUntil, this.g.now() + ms);
  }

  ok(): void {
    if (++this.okRun < RATE_DEFAULTS.upAfter) return;
    this.okRun = 0;
    if (this.cur < this.g.max) {
      this.cur++;
      this.pump();
    }
  }

  setMax(max: number): void {
    this.cur = Math.min(this.cur, max);
  }
}

/** One source's pacing: a HostRate per host it calls. */
export class RateGroup {
  max = RATE_DEFAULTS.maxConcurrent;
  minGapMs = RATE_DEFAULTS.minGapMs;
  private hosts = new Map<string, HostRate>();

  readonly now: () => number;
  readonly timer: RateTimer | undefined;

  constructor(now: () => number, timer: RateTimer | undefined) {
    this.now = now;
    this.timer = timer;
  }

  /** The adapter's hint (MediaAdapter.rate), clamped to 1–8 requests and 0–5 s gaps. */
  setHint(h: unknown): void {
    const o = (h && typeof h === 'object' ? h : {}) as RateHint;
    const m = typeof o.maxConcurrent === 'number' && Number.isFinite(o.maxConcurrent) ? Math.round(o.maxConcurrent) : RATE_DEFAULTS.maxConcurrent;
    const gap = typeof o.minGapMs === 'number' && Number.isFinite(o.minGapMs) ? o.minGapMs : RATE_DEFAULTS.minGapMs;
    this.max = Math.min(8, Math.max(1, m));
    this.minGapMs = Math.min(5000, Math.max(0, gap));
    for (const r of this.hosts.values()) r.setMax(this.max);
  }

  private host(url: string): HostRate {
    const k = /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';
    let r = this.hosts.get(k);
    if (!r) {
      r = new HostRate(this, this.max);
      this.hosts.set(k, r);
    }
    return r;
  }

  /** An HTTP call under the host's pacing; 429/503 slow the host down and are retried up to twice. */
  async fetch(url: string, call: () => Promise<MediaHttpResponse>): Promise<MediaHttpResponse> {
    const r = this.host(url);
    for (let attempt = 0; ; attempt++) {
      let took = 0;
      const res = await r
        .run(async () => {
          const t0 = this.now();
          try {
            return await call();
          } finally {
            took = this.now() - t0;
          }
        })
        .catch((err: unknown) => {
          // A request that timed out: the site is struggling, ask less of it.
          const e = err as { code?: unknown; message?: unknown } | null;
          if (e?.code === 'TIMEOUT' || (typeof e?.message === 'string' && /timed? ?out/i.test(e.message))) r.slowDown(undefined);
          throw err;
        });
      if (res.status !== 429 && res.status !== 503) {
        // Only quick, good answers raise the allowance.
        if (res.status < 400 && took < RATE_DEFAULTS.fastMs) r.ok();
        return res;
      }
      r.slowDown(retryAfterMs(res.headers, this.now()));
      if (attempt >= RATE_DEFAULTS.retries) return res;
    }
  }

  /** Pages a list may read at once from this source: the main host's current allowance. */
  window(): number {
    let w = 0;
    for (const r of this.hosts.values()) w = Math.max(w, r.cur);
    return w || Math.min(RATE_DEFAULTS.start, this.max);
  }

  stats(): { inFlight: number; backoffUntil?: number; peak: number } {
    let inFlight = 0;
    let until = 0;
    let peak = 0;
    for (const r of this.hosts.values()) {
      inFlight += r.inFlight;
      until = Math.max(until, r.backoffUntil);
      peak = Math.max(peak, r.peak);
    }
    return { inFlight, peak, ...(until > this.now() ? { backoffUntil: until } : {}) };
  }
}
