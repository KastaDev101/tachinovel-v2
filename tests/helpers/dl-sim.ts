/**
 * A deterministic stand-in world for the ERO download queue (src/core/media/download-runner.ts): a virtual clock, a
 * fake native downloader with a shared line speed, and a fake rate-limited site shaped like the X adapter's pacing
 * (per-operation windows with a reserve; a spent window throws the adapter's busy error with the window's end, a near
 * end is slept out inside the call). Nothing real is contacted: addresses are *.example.test, posts are made up.
 *
 * The runner factory is passed in, so the same scenarios run against this tree and against an older copy (the
 * comparison script in the report extracts the previous commit's files).
 */

export interface VClock {
  timers: { set(ms: number, fn: () => void): unknown; clear(id: unknown): void };
  now(): number;
  /** Runs every timer due within `ms` of virtual time, letting promises settle between them. */
  advance(ms: number): Promise<void>;
  /** Advances until `done()` or `maxMs` passed; returns the virtual time used. */
  until(done: () => boolean, maxMs: number, stepMs?: number): Promise<number>;
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

export function vclock(start = 1_000_000_000): VClock {
  let t = start;
  let seq = 0;
  const q = new Map<number, { at: number; fn: () => void }>();
  const timers = {
    set(ms: number, fn: () => void): unknown {
      const id = ++seq;
      q.set(id, { at: t + Math.max(0, ms), fn });
      return id;
    },
    clear(id: unknown): void {
      q.delete(id as number);
    },
  };
  async function advance(ms: number): Promise<void> {
    const end = t + ms;
    for (;;) {
      await flush();
      await flush();
      let best: [number, { at: number; fn: () => void }] | null = null;
      for (const e of q) if (e[1].at <= end && (!best || e[1].at < best[1].at || (e[1].at === best[1].at && e[0] < best[0]))) best = e;
      if (!best) break;
      q.delete(best[0]);
      t = Math.max(t, best[1].at);
      best[1].fn();
    }
    t = end;
    await flush();
  }
  async function until(done: () => boolean, maxMs: number, stepMs = 1000): Promise<number> {
    const t0 = t;
    while (!done() && t - t0 < maxMs) await advance(stepMs);
    return t - t0;
  }
  return { timers, now: () => t, advance, until };
}

export interface NativeOpts {
  /** The line's speed, shared by every flowing transfer (bytes/s). */
  rateBps: number;
  /** Bytes of each post's video. */
  size: (id: string) => number;
  /** Byte-range chunks (saved chunks survive a cancel with keep / a failure) instead of one whole-file request. */
  ranged: boolean;
  /** A transfer started while the app is in the background gets no data for this long (iOS discretionary start). */
  backgroundHoldMs?: number;
  /** [from, to) virtual times with no data at all (Wi-Fi drop); the transfer resumes afterwards by itself. */
  outages?: [number, number][];
  /** A video address older than this is refused (HTTP 403) on each new request (a signed CDN link). */
  urlLifeMs?: number;
  /** After the last byte: the format check / rewrite (no progress) before the call answers. */
  finishingMs?: number;
  /** Progress events only this often (late / coalesced delivery); the status still shows live bytes. */
  eventEveryMs?: number;
}

const CHUNK = 33_554_432;

interface Job {
  id: string;
  url: string;
  total: number;
  bytes: number;
  startedAt: number;
  hidden: boolean;
  finishing: boolean;
  lastEvent: number;
  onProgress: (f: number, bytes?: number, done?: number) => void;
  resolve: (r: { dir: string; files: { name: string; path: string; bytes: number }[] }) => void;
  reject: (e: unknown) => void;
}

export interface FakeNative {
  transfers: {
    files(req: { id: string; files: { url: string; name: string }[] }, onProgress: (f: number, bytes?: number, done?: number) => void): Promise<{ dir: string; files: { name: string; path: string; bytes: number }[] }>;
    cancel(id: string, keep: boolean): Promise<unknown>;
    status(id: string): Promise<{ active: boolean; done: number; total: number; fraction: number; bytes?: number; files: { name: string; bytes: number }[] }>;
    active(): Promise<string[]>;
  };
  /** Requests started (whole files and chunks), and how many were refused as expired. */
  stats: { requests: number; expired: number; restartedBytes: number; completed: number };
  saved: Map<string, number>;
}

export function fakeNative(clock: VClock, o: NativeOpts, hidden: () => boolean, withBytes = true): FakeNative {
  const jobs = new Map<string, Job>();
  const saved = new Map<string, number>();
  const stats = { requests: 0, expired: 0, restartedBytes: 0, completed: 0 };
  const issued = (url: string): number => Number(/[?&]t=(\d+)/.exec(url)?.[1] ?? clock.now());
  const expired = (url: string): boolean => o.urlLifeMs !== undefined && clock.now() - issued(url) > o.urlLifeMs;
  const inOutage = (t: number): boolean => (o.outages ?? []).some(([a, b]) => t >= a && t < b);
  let loop: unknown = null;
  const fail = (j: Job, code: string, message: string): void => {
    jobs.delete(j.id);
    saved.set(j.id, o.ranged ? Math.floor(j.bytes / CHUNK) * CHUNK : 0);
    j.reject(Object.assign(new Error(message), { code, detail: { http: code.slice(5), route: o.ranged ? 'byte-range chunks' : 'whole file' } }));
  };
  const step = (): void => {
    loop = null;
    const t = clock.now();
    const flowing = [...jobs.values()].filter((j) => !j.finishing && !inOutage(t) && !(j.hidden && t - j.startedAt < (o.backgroundHoldMs ?? 0)));
    const share = flowing.length ? (o.rateBps * 0.25) / flowing.length : 0;
    for (const j of flowing) {
      const before = j.bytes;
      j.bytes = Math.min(j.total, j.bytes + share);
      // Each new chunk is a new request: a refused (expired) address fails the download there.
      if (o.ranged && Math.floor(before / CHUNK) !== Math.floor(j.bytes / CHUNK) && j.bytes < j.total) {
        stats.requests++;
        if (expired(j.url)) {
          stats.expired++;
          j.bytes = Math.floor(j.bytes / CHUNK) * CHUNK;
          fail(j, 'HTTP_403', 'v01.mp4: the server answered HTTP 403');
          continue;
        }
      }
      if (t - j.lastEvent >= (o.eventEveryMs ?? 250)) {
        j.lastEvent = t;
        j.onProgress((j.bytes / j.total) * 0.5, j.bytes, 0);
      }
      if (j.bytes >= j.total) {
        j.finishing = true;
        j.onProgress(0.99, j.total, 2);
        clock.timers.set(o.finishingMs ?? 0, () => {
          if (jobs.get(j.id) !== j) return;
          jobs.delete(j.id);
          saved.set(j.id, j.total);
          stats.completed++;
          j.onProgress(1, j.total, 2);
          j.resolve({ dir: `/dl/${j.id}`, files: [{ name: 'v01.mp4', path: `/dl/${j.id}/v01.mp4`, bytes: j.total }, { name: 'cover.jpg', path: `/dl/${j.id}/cover.jpg`, bytes: 1000 }] });
        });
      }
    }
    if (jobs.size) loop = clock.timers.set(250, step);
  };
  const transfers: FakeNative['transfers'] = {
    files(req, onProgress) {
      return new Promise((resolve, reject) => {
        if (jobs.has(req.id)) return reject(Object.assign(new Error('BUSY'), { code: 'BUSY' }));
        const url = req.files.find((f) => f.name.startsWith('v'))?.url ?? '';
        const total = o.size(req.id);
        const have = saved.get(req.id) ?? 0;
        if (have >= total) {
          resolve({ dir: `/dl/${req.id}`, files: [{ name: 'v01.mp4', path: '', bytes: total }] });
          return;
        }
        stats.requests++;
        const j: Job = { id: req.id, url, total, bytes: have, startedAt: clock.now(), hidden: hidden(), finishing: false, lastEvent: clock.now(), onProgress, resolve, reject };
        jobs.set(req.id, j);
        onProgress((have / total) * 0.5, have, 0);
        if (expired(url)) {
          stats.expired++;
          fail(j, 'HTTP_403', 'v01.mp4: the server answered HTTP 403');
          return;
        }
        if (loop === null) loop = clock.timers.set(250, step);
      });
    },
    cancel(id, keep) {
      const j = jobs.get(id);
      if (j) {
        jobs.delete(id);
        const kept = keep && o.ranged ? Math.floor(j.bytes / CHUNK) * CHUNK : 0;
        stats.restartedBytes += j.bytes - kept;
        saved.set(id, kept);
        j.reject(Object.assign(new Error('Download cancelled'), { code: 'CANCELLED' }));
      } else if (!keep) saved.delete(id);
      return Promise.resolve(true);
    },
    status(id) {
      const j = jobs.get(id);
      const bytes = j?.bytes ?? 0;
      return Promise.resolve({
        active: !!j,
        done: j?.finishing ? 2 : 0,
        total: 2,
        fraction: j ? Math.min(0.99, j.finishing ? 1 : (j.bytes / j.total) * 0.5) : 0,
        ...(withBytes && j ? { bytes } : {}),
        files: [],
      });
    },
    active: () => Promise.resolve([...jobs.keys()]),
  };
  return { transfers, stats, saved };
}

export interface SiteOpts {
  /** Post-page calls allowed per window (the X adapter's TweetResultByRestId budget). */
  limit: number;
  windowMs: number;
  /** Calls kept back (the adapter never spends its last ones on background work). */
  reserve: number;
  /** Time each call takes. */
  callMs: number;
  /** Extra time the video-address call takes (a slow site / its own pacing queue). */
  addressMs?: number;
  /** Videos per post. */
  videos?: number;
}

/** The media service calls as the runner makes them, over a rate-limited made-up site. */
export function fakeSite(clock: VClock, o: SiteOpts, sourceId = 'sitex-media') {
  let remaining = o.limit;
  let reset = clock.now() + o.windowMs;
  const stats = { postCalls: 0, busy: 0, sleptMs: 0 };
  const sleep = (ms: number): Promise<void> => new Promise((r) => void clock.timers.set(ms, r));
  const spend = async (): Promise<void> => {
    for (let pass = 0; pass < 2; pass++) {
      if (clock.now() >= reset) {
        remaining = o.limit;
        reset = clock.now() + o.windowMs;
      }
      if (remaining > o.reserve) {
        remaining--;
        return;
      }
      const wait = reset - clock.now();
      if (pass === 0 && wait <= 8000) {
        stats.sleptMs += wait + 300;
        await sleep(wait + 300);
        continue;
      }
      stats.busy++;
      throw Object.assign(new Error(`X is busy (rate limit): try again in ${Math.max(1, Math.ceil(wait / 60_000))} min`), { code: 'PLUGIN', reason: 'rate-limited', retryable: true, retryAfterMs: Math.max(0, Math.round(wait)) });
    }
  };
  async function call<T>(method: string, args?: Record<string, unknown>): Promise<T> {
    const a = args ?? {};
    switch (method) {
      case 'media.sources':
        return [{ id: sourceId }] as T;
      case 'media.sourceRate':
        return { maxConcurrent: 1 } as T;
      case 'media.downloadPace':
        return { connections: 1, gapMs: 0 } as T;
      case 'media.post': {
        stats.postCalls++;
        await spend();
        await sleep(o.callMs);
        const n = o.videos ?? 1;
        return { id: a.postId, title: `Post ${String(a.postId)}`, hasVideo: true, photos: [], videos: Array.from({ length: n }, (_, i) => ({ ref: `${String(a.postId)}:${i}` })), groups: [] } as T;
      }
      case 'media.video':
        await sleep(o.callMs + (o.addressMs ?? 0));
        return { url: `https://video.example.test/${String(a.ref)}.mp4?t=${clock.now()}`, type: 'mp4' } as T;
      case 'media.downloads':
        return [] as T;
      case 'media.lengths':
        return {} as T;
      default:
        return undefined as T;
    }
  }
  return { call, stats };
}
