/**
 * Adaptive request pacing per site host (media, manga and anime sources). Every HTTP call an adapter makes goes through
 * its source's RateGroup: at most `cur` requests in flight per host, starts at least `gapMs` apart. `cur` starts at 4
 * (or the adapter's max when lower), drops by half on 429/503 or a timeout (and waits out Retry-After; a 429/503 is
 * retried up to twice), and climbs back by one after a run of fast successes, up to the adapter's declared max
 * (MediaAdapter.rate, default 6 at once, 50 ms apart). An adapter's own throttling (ctx.sleep) runs inside its calls,
 * so this never makes it go faster.
 * The request RATE is learned too (owner rule: adapt to each site's limits instead of hitting them): a 429 measures the
 * starts of the last second, paces the host at 80 % of that and remembers 90 % of it as a ceiling for 6 hours; the gap
 * then shrinks 15 % per run of fast successes, never past the ceiling. What a host taught (allowance, gap, ceiling) is
 * kept across launches (RateMemory, net/rates.json), so the next launch starts at the learned pace.
 * GETs go through the shared response cache first (net/http-cache.ts) when the group has one: a fresh copy never
 * reaches the network, and while a host pushes back (backoff) a cached copy is answered instead of waiting or failing.
 */
import type { MediaHttpResponse } from './contract.ts';
import type { HttpCache } from '../net/http-cache.ts';

/** What a host taught, kept across launches. */
export interface LearnedRate {
  cur: number;
  gapMs: number;
  /** Requests a second the host allowed last time it pushed back (90 % of what it 429'd at). */
  ceilingRps?: number;
  /** When it was learned (epoch ms): forgotten after RATE_DEFAULTS.memoryMs. */
  at: number;
}

/** Where learned rates live (net/rate-memory.ts); keyed by host. */
export interface RateMemory {
  load(host: string): LearnedRate | undefined;
  save(host: string, r: LearnedRate): void;
}

/** A GET's request headers, so the cache can key it and send its validators; body = a POST (never cached). */
export interface FetchMeta {
  headers: Record<string, string>;
  body?: string;
}

/** A body that is a bot check / CAPTCHA page rather than the site's content (markers only; nothing else is read). */
export function isChallengeBody(status: number, text: string): boolean {
  if (status !== 403 && status !== 429 && status !== 503) return false;
  const head = text.slice(0, 20_000);
  return /cf-turnstile|challenges\.cloudflare\.com|cf_chl_|<title>\s*Just a moment|hcaptcha\.com|h-captcha|g-recaptcha|recaptcha\/api|ddos-guard|captcha-delivery/i.test(head);
}

/** The app's verify error (CLOUDFLARE + bot-check): the screens offer the check sheet for `url`. */
function verifyError(url: string): Error {
  return Object.assign(new Error('The site shows a check a person has to pass: open it once, then try again'), { code: 'CLOUDFLARE', reason: 'bot-check', retryable: true, url });
}

/**
 * Hosts that answered with a check a person must pass. Shared by every source's group (one per app): while a host is
 * blocked no request goes to it (each one fails at once with the verify error, so the screens show the check sheet,
 * and the cache answers what it has), except one probe at most every PROBE_MS to notice it cleared. A passed check
 * (media.verify / manga.verify) clears it at once.
 */
export class ChallengeGate {
  static readonly PROBE_MS = 20_000;
  private readonly hosts = new Map<string, { since: number; lastProbe: number; err: unknown }>();
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  blocked(host: string): boolean {
    return this.hosts.has(host);
  }

  /** May a request go out now? Blocked hosts let one probe through every PROBE_MS. */
  admit(host: string): { ok: true; probe: boolean } | { ok: false; err: unknown } {
    const h = this.hosts.get(host);
    if (!h) return { ok: true, probe: false };
    const t = this.now();
    if (t - h.lastProbe >= ChallengeGate.PROBE_MS) {
      h.lastProbe = t;
      return { ok: true, probe: true };
    }
    return { ok: false, err: h.err };
  }

  block(host: string, err: unknown): void {
    const t = this.now();
    const h = this.hosts.get(host);
    if (h) h.err = err;
    else this.hosts.set(host, { since: t, lastProbe: t, err });
  }

  clear(host?: string): void {
    if (host === undefined) this.hosts.clear();
    else this.hosts.delete(host);
  }
}

export interface RateTimer {
  set(ms: number, cb: () => void): number;
  clear(id: number): void;
}

export interface RateHint {
  maxConcurrent?: number;
  minGapMs?: number;
}

export const RATE_DEFAULTS = {
  maxConcurrent: 6,
  minGapMs: 50,
  start: 4,
  upAfter: 8,
  fastMs: 2500,
  retries: 2,
  /** A Retry-After longer than this is not waited out in place (the answer goes back; the host still waits). */
  retryAfterMaxMs: 10_000,
  backoffMs: 2000,
  maxBackoffMs: 60_000,
  /** After a 429: pace at this share of the rate it happened at, and remember RATE_CEILING of it as the ceiling. */
  paceShare: 0.8,
  ceilingShare: 0.9,
  /** The learned gap shrinks by this factor after `gapDownAfter` fast successes in a row (never past the ceiling). */
  gapDown: 0.85,
  gapDownAfter: 20,
  /** Longest learned gap (a host that 429s even at 1 request every 5 s waits out Retry-After instead). */
  maxGapMs: 5000,
  /** What a host taught is forgotten after this long. */
  memoryMs: 6 * 3600_000,
  /**
   * Starts the owner may make back to back on a host that never pushed back: a background start never leaves him
   * waiting out the gap (he takes the next start at once; background then waits until it is paid back, so the
   * host's pace over time is unchanged). A host that pushed back (429/503, a learned gap, a lowered allowance) gets 1.
   */
  ownerBurst: 2,
  /**
   * Extra requests the owner may have in flight beyond the allowance on a host that never pushed back, so background
   * requests already running never make his tap wait for a free slot (never past maxConcurrent's ceiling of 6).
   */
  ownerSlots: 1,
};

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
  /** Learned spacing between starts (ms; at least the adapter's minGapMs). */
  gapMs = 0;
  /** Requests a second this host allowed (from its last 429), and when that was learned. */
  ceilingRps: number | undefined;
  ceilingAt = 0;
  /** Starts in hand (one comes back per gap, up to burst()); the owner needs 1, background a full hand. */
  private tokens = Number.POSITIVE_INFINITY;
  private tokensAt = 0;
  private okRun = 0;
  private gapRun = 0;
  /** Start times of the last second or so (the rate a 429 happened at). */
  private starts: number[] = [];
  /**
   * Waiting starts, the owner's first (first come first within each): a request made while one of the owner's calls
   * runs (RateGroup.owner) is his; one made while none runs is background work (read-ahead, lookups). A background
   * start waits behind every owner request queued and does not start at all while one of the owner's runs here.
   */
  private queue: { go: () => void; bg: boolean }[] = [];
  private userInFlight = 0;
  private wakeId: number | undefined;
  /** Highest number of requests ever in flight at once (tests). */
  peak = 0;

  private readonly g: RateGroup;
  private readonly key: string;

  constructor(g: RateGroup, max: number, key: string) {
    this.g = g;
    this.key = key;
    this.cur = Math.min(RATE_DEFAULTS.start, max);
    const learned = g.memory?.load(key);
    if (learned && g.now() - learned.at < RATE_DEFAULTS.memoryMs) {
      this.cur = Math.max(1, Math.min(max, Math.round(learned.cur)));
      this.gapMs = Math.min(RATE_DEFAULTS.maxGapMs, Math.max(0, learned.gapMs));
      if (learned.ceilingRps && learned.ceilingRps > 0) {
        this.ceilingRps = learned.ceilingRps;
        this.ceilingAt = learned.at;
      }
    }
  }

  run<T>(task: () => Promise<T>): Promise<T> {
    const bg = !this.g.ownerActive();
    return new Promise<T>((resolve, reject) => {
      const go = (): void => {
        this.inFlight++;
        if (!bg) this.userInFlight++;
        this.peak = Math.max(this.peak, this.inFlight);
        const now = this.g.now();
        this.starts.push(now);
        while (this.starts.length && now - (this.starts[0] ?? now) > 1000) this.starts.shift();
        task()
          .then(resolve, reject)
          .finally(() => {
            this.inFlight--;
            if (!bg) this.userInFlight--;
            this.pump();
          });
      };
      const i = bg ? -1 : this.queue.findIndex((x) => x.bg);
      this.queue.splice(i < 0 ? this.queue.length : i, 0, { go, bg });
      this.pump();
    });
  }

  /** Spacing in force: the learned gap, the ceiling's, and the adapter's own minimum. */
  private gap(): number {
    const ceiling = this.ceilingRps && this.g.now() - this.ceilingAt < RATE_DEFAULTS.memoryMs ? 1000 / this.ceilingRps : 0;
    return Math.max(this.g.minGapMs, this.gapMs, ceiling);
  }

  /** 1 on a host that pushed back (a learned gap or ceiling, strikes, a wait, a lowered allowance), else ownerBurst. */
  private burst(): number {
    const taught = this.gap() > this.g.minGapMs || this.strikes > 0 || this.pushback() || this.cur < Math.min(RATE_DEFAULTS.start, this.g.max);
    return taught ? 1 : Math.max(1, RATE_DEFAULTS.ownerBurst);
  }

  /** Brings the starts in hand up to date; returns the hand's size. */
  private refill(now: number): number {
    const cap = this.burst();
    const gap = this.gap();
    this.tokens = gap <= 0 ? cap : Math.min(cap, this.tokens + (now - this.tokensAt) / gap);
    this.tokensAt = now;
    return cap;
  }

  private pump(): void {
    const t = this.g.timer;
    while (this.queue.length) {
      const head = this.queue[0];
      // Background waits while any of the owner's requests runs here (the queue's head is background only when no
      // owner request waits). The owner may go ownerSlots past the allowance while background requests hold it.
      if (head?.bg && this.userInFlight > 0) return;
      const extra = head?.bg || this.burst() < 2 ? 0 : Math.min(RATE_DEFAULTS.ownerSlots, this.inFlight - this.userInFlight);
      if (this.inFlight >= Math.min(Math.max(this.cur, RATE_DEFAULTS.maxConcurrent), this.cur + extra)) return;
      const now = this.g.now();
      let wait = 0;
      if (t) {
        // Background needs a full hand, the owner one start: after a background start he still starts at once.
        const hand = this.refill(now);
        const need = head?.bg ? hand : 1;
        wait = Math.max(this.backoffUntil - now, (need - this.tokens) * this.gap());
      }
      if (wait > 0) {
        if (this.wakeId === undefined && t)
          this.wakeId = t.set(wait, () => {
            this.wakeId = undefined;
            this.pump();
          });
        return;
      }
      if (t) this.tokens -= 1;
      this.queue.shift()?.go();
    }
  }

  /** Waiting out a site's pushback, or a queue twice the allowance: a cached answer beats waiting (net/http-cache.ts). */
  limited(): boolean {
    return this.backoffUntil > this.g.now() || this.queue.length >= Math.max(2, this.cur * 2) || !!this.g.gate?.blocked(this.key);
  }

  /** Anything running or waiting here, or the host pushing back (idle prefetch waits for none). */
  busy(): boolean {
    return this.inFlight > 0 || this.queue.length > 0 || this.limited();
  }

  /** The site pushing back (a 429/503 wait) or a check blocking it. */
  pushback(): boolean {
    return this.backoffUntil > this.g.now() || !!this.g.gate?.blocked(this.key);
  }

  /** The owner's own requests running or waiting here (background work steps aside for them). */
  userBusy(): boolean {
    return this.userInFlight > 0 || this.queue.some((x) => !x.bg);
  }

  /** Consecutive pushbacks without Retry-After (each doubles the wait). */
  strikes = 0;
  readonly host = (): string => this.key;

  /**
   * A 429/503: half the requests in flight, wait out Retry-After (or a short default). A 429 also paces the host at 80 %
   * of the rate it happened at and remembers 90 % of that as its ceiling.
   */
  slowDown(afterMs: number | undefined, tooMany = false): void {
    this.cur = Math.max(1, Math.floor(this.cur / 2));
    this.okRun = 0;
    this.gapRun = 0;
    // No Retry-After: 2 s, then 4, 8, ... up to a minute while the host keeps pushing back.
    if (afterMs === undefined) this.strikes++;
    const ms = Math.min(RATE_DEFAULTS.maxBackoffMs, afterMs ?? RATE_DEFAULTS.backoffMs * 2 ** Math.max(0, this.strikes - 1));
    this.backoffUntil = Math.max(this.backoffUntil, this.g.now() + ms);
    if (tooMany) {
      const now = this.g.now();
      const rps = Math.max(1, this.starts.filter((s) => now - s <= 1000).length);
      this.gapMs = Math.min(RATE_DEFAULTS.maxGapMs, Math.max(this.gapMs, 1000 / (rps * RATE_DEFAULTS.paceShare)));
      const ceiling = rps * RATE_DEFAULTS.ceilingShare;
      this.ceilingRps = this.ceilingRps && now - this.ceilingAt < RATE_DEFAULTS.memoryMs ? Math.min(this.ceilingRps, ceiling) : ceiling;
      this.ceilingAt = now;
    }
    this.remember();
  }

  ok(): void {
    this.strikes = 0;
    if (++this.gapRun >= RATE_DEFAULTS.gapDownAfter && this.gapMs > 0) {
      this.gapRun = 0;
      this.gapMs = this.gapMs * RATE_DEFAULTS.gapDown < 1 ? 0 : this.gapMs * RATE_DEFAULTS.gapDown;
      this.remember();
      this.pump();
    }
    if (++this.okRun < RATE_DEFAULTS.upAfter) return;
    this.okRun = 0;
    if (this.cur < this.g.max) {
      this.cur++;
      this.remember();
      this.pump();
    }
  }

  setMax(max: number): void {
    this.cur = Math.min(this.cur, max);
  }

  /** Keeps what this host taught (only once it taught something: a host never pushed back has nothing to keep). */
  private remember(): void {
    const m = this.g.memory;
    if (!m || (this.gapMs <= 0 && this.ceilingRps === undefined && this.cur >= Math.min(RATE_DEFAULTS.start, this.g.max))) return;
    m.save(this.key, { cur: this.cur, gapMs: Math.round(this.gapMs), ...(this.ceilingRps ? { ceilingRps: Math.round(this.ceilingRps * 100) / 100 } : {}), at: this.g.now() });
  }
}

/** One source's pacing: a HostRate per host it calls. */
export class RateGroup {
  max = RATE_DEFAULTS.maxConcurrent;
  minGapMs = RATE_DEFAULTS.minGapMs;
  private hosts = new Map<string, HostRate>();

  readonly now: () => number;
  readonly timer: RateTimer | undefined;
  readonly memory: RateMemory | undefined;
  readonly cache: HttpCache | undefined;
  readonly gate: ChallengeGate | undefined;

  constructor(now: () => number, timer: RateTimer | undefined, opts?: { memory?: RateMemory; cache?: HttpCache; gate?: ChallengeGate }) {
    this.now = now;
    this.timer = timer;
    this.memory = opts?.memory;
    this.cache = opts?.cache;
    this.gate = opts?.gate;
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
      r = new HostRate(this, this.max, k);
      this.hosts.set(k, r);
    }
    return r;
  }

  /**
   * An HTTP call under the host's pacing. A 429/503 is never retried at once: with Retry-After the host waits it out
   * (up to RETRY_AFTER_MAX_MS) and the request goes again, up to twice; without one the host backs off (2 s doubling)
   * and slows its pace, and the answer goes back (a cached copy stands in). A check a person must pass (a challenge
   * page, or the native layer's CLOUDFLARE error) blocks the host in the shared gate: no request goes there except one
   * probe every 20 s, until it clears or the user passes the check.
   * With `meta` and a shared cache: a GET is answered from the cache when fresh (or while the host pushes back or is
   * blocked), revalidated with its validators when stale (`call` gets the extra headers), and joins an identical GET
   * already in flight; a POST ends the host's fresh windows (it may have changed them).
   */
  async fetch(url: string, call: (extra?: Record<string, string>) => Promise<MediaHttpResponse>, meta?: FetchMeta): Promise<MediaHttpResponse> {
    const cache = this.cache;
    if (cache && meta) {
      if (meta.body !== undefined) {
        const res = await this.paced(url, () => call());
        cache.forgetHost(url);
        return res;
      }
      const r = this.host(url);
      // With a copy at hand a 429/503 comes back at once (the copy is answered; the host still slows down).
      return cache.get(url, meta.headers, { limited: () => r.limited() }, (extra, hasCopy) => this.paced(url, () => call(extra), !hasCopy));
    }
    return this.paced(url, () => call());
  }

  /** A check passed (the verify sheet) or cleared: requests to the host (all hosts when none) go out again. */
  clearChallenge(host?: string): void {
    this.gate?.clear(host);
    for (const r of this.hosts.values()) if (host === undefined || r.host() === host) r.backoffUntil = 0;
  }

  private async paced(url: string, call: () => Promise<MediaHttpResponse>, mayRetry = true): Promise<MediaHttpResponse> {
    const r = this.host(url);
    const key = r.host();
    for (let attempt = 0; ; attempt++) {
      const gate = this.gate?.admit(key);
      if (gate && !gate.ok) throw gate.err;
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
          const e = err as { code?: unknown; message?: unknown } | null;
          // A check a person has to pass: the host is blocked (the screens offer the check sheet).
          if (e?.code === 'CLOUDFLARE') {
            this.gate?.block(key, err);
            r.slowDown(undefined);
          }
          // A request that timed out: the site is struggling, ask less of it.
          else if (e?.code === 'TIMEOUT' || (typeof e?.message === 'string' && /timed? ?out/i.test(e.message))) r.slowDown(undefined);
          throw err;
        });
      if (isChallengeBody(res.status, res.text)) {
        const err = verifyError(url);
        this.gate?.block(key, err);
        r.slowDown(undefined, res.status === 429);
        throw err;
      }
      if (res.status !== 429 && res.status !== 503) {
        this.gate?.clear(key);
        // Only quick, good answers raise the allowance.
        if (res.status < 400 && took < RATE_DEFAULTS.fastMs) r.ok();
        return res;
      }
      const after = retryAfterMs(res.headers, this.now());
      // No Retry-After counts as "too many" too: the pace drops either way.
      r.slowDown(after, res.status === 429 || after === undefined);
      if (!mayRetry || after === undefined || after > RATE_DEFAULTS.retryAfterMaxMs || attempt >= RATE_DEFAULTS.retries) return res;
    }
  }

  private owners = 0;
  private waiting: (() => void)[] = [];

  /**
   * One of the owner's own calls (a screen asked for it): while any runs, the requests made go ahead of background
   * ones in each host's queue, and background calls wait to start.
   */
  owner<R>(f: () => Promise<R>): Promise<R> {
    this.owners++;
    let p: Promise<R>;
    try {
      p = f();
    } catch (err) {
      this.ownerDone();
      throw err;
    }
    return p.finally(() => this.ownerDone());
  }

  private ownerDone(): void {
    if (--this.owners > 0) return;
    this.owners = 0;
    for (const w of this.waiting.splice(0)) w();
  }

  /**
   * A background call (read-ahead, list lookups): starts once none of the owner's calls runs. While it waits,
   * `handle.up()` starts it at once as one of the owner's (he asked for the same thing meanwhile).
   */
  async background<R>(f: () => Promise<R>, handle?: { up?: () => void }): Promise<R> {
    let up = false;
    while (this.owners > 0 && !up)
      await new Promise<void>((r) => {
        this.waiting.push(r);
        if (handle)
          handle.up = () => {
            up = true;
            r();
          };
      });
    if (handle) handle.up = undefined;
    return up ? this.owner(f) : f();
  }

  /** One of the owner's calls running. */
  ownerActive(): boolean {
    return this.owners > 0;
  }

  /** The owner's own requests running or waiting on any host of this source. */
  userBusy(): boolean {
    if (this.owners > 0) return true;
    for (const r of this.hosts.values()) if (r.userBusy()) return true;
    return false;
  }

  /**
   * None of the owner's calls or requests running or waiting, and no host pushing back or blocked: read-ahead may
   * start (alongside list lookups; it steps aside for any owner call that comes later).
   */
  calm(): boolean {
    if (this.owners > 0) return false;
    for (const r of this.hosts.values()) if (r.userBusy() || r.pushback()) return false;
    return true;
  }

  /** Nothing in flight or waiting on any host, no backoff, no check (net/prefetch.ts starts a job only then). */
  idle(): boolean {
    for (const r of this.hosts.values()) if (r.busy()) return false;
    return true;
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
