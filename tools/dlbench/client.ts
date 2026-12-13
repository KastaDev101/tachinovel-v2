/**
 * The download bench's clients (tools/bench-downloads.ts): one HTTP helper and the two schedulers it compares, both
 * over real sockets to the local test sites (tools/dlbench/server.ts).
 *
 *   before  how build 435 fetched (GalleryDownloader.swift before 2026-12-12): a post's files one after another, each
 *           whole on one connection; HLS 4 pieces at once.
 *   after   a faithful model of the new GalleryDownloader.swift: all posts of a site share its budget, counted
 *           request by request (fewest open first), the site's gap between request starts, big videos as byte-range
 *           chunks (1 MB probe, then the rest of GalleryDownloadPlan.missing on free connections, a cut chunk tried
 *           again on its own 1 s / 2 s later), HLS pieces at once = what the site has free. The rules are the TS
 *           mirror (src/core/download-plan.ts) pinned to the Swift by tests/download-plan.test.ts; the loop mirrors
 *           GalleryDownloader.pumpSite.
 * A 429/503 waits its Retry-After and asks again (the page queue does the same with the whole post; files already
 * saved are skipped, so the cost is the same); a cut whole file starts over (what the background session does).
 */
import http from 'node:http';
import * as plan from '../../src/core/download-plan.ts';

export interface Got {
  status: number;
  headers: http.IncomingHttpHeaders;
  bytes: number;
  body?: Buffer;
}

const agents = new Map<string, http.Agent>();
function agentFor(url: string): http.Agent {
  const origin = new URL(url).origin;
  let a = agents.get(origin);
  if (!a) agents.set(origin, (a = new http.Agent({ keepAlive: true, maxSockets: 64 })));
  return a;
}
export function closeAgents(): void {
  for (const a of agents.values()) a.destroy();
  agents.clear();
}

/** One GET; `onHeaders` as soon as the status line arrives. Rejects on a cut connection (fewer bytes than promised). */
export function get(url: string, o: { range?: plan.ByteRange; keep?: boolean; onHeaders?: (status: number, h: http.IncomingHttpHeaders) => void } = {}): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: agentFor(url), headers: o.range ? { Range: plan.rangeHeader(o.range), 'Accept-Encoding': 'identity' } : {} }, (res) => {
      o.onHeaders?.(res.statusCode ?? 0, res.headers);
      const parts: Buffer[] = [];
      let n = 0;
      res.on('data', (c: Buffer) => {
        n += c.length;
        if (o.keep) parts.push(c);
      });
      res.on('end', () => {
        const want = Number(res.headers['content-length'] ?? n);
        if (n !== want) return reject(Object.assign(new Error('cut short'), { code: 'CUT' }));
        resolve({ status: res.statusCode ?? 0, headers: res.headers, bytes: n, ...(o.keep ? { body: Buffer.concat(parts) } : {}) });
      });
      res.on('error', (e) => reject(Object.assign(e, { code: 'CUT' })));
    });
    req.on('error', (e) => reject(Object.assign(e, { code: 'CUT' })));
  });
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const retryAfter = (g: Got): number => Number(g.headers['retry-after'] ?? 1) * 1000;

export interface Tally {
  requests: number;
  waits: number; // 429/503 answers waited out
  retries: number; // cut connections tried again
  bytes: number;
  firstFileMs?: number;
}
export const tally = (): Tally => ({ requests: 0, waits: 0, retries: 0, bytes: 0 });

/** A whole file: asked again after a 429/503 (its Retry-After) or a cut connection (from the start). */
export async function wholeFile(url: string, t: Tally): Promise<number> {
  for (;;) {
    t.requests++;
    try {
      const g = await get(url);
      if (g.status === 429 || g.status === 503) {
        t.waits++;
        await sleep(retryAfter(g));
        continue;
      }
      if (g.status !== 200) throw new Error(`HTTP ${g.status}`);
      t.bytes += g.bytes;
      return g.bytes;
    } catch (err) {
      if ((err as { code?: string }).code !== 'CUT') throw err;
      t.retries++;
    }
  }
}

export interface FileJob {
  url: string;
  /** A big video: byte-range chunks when the share allows 2+. */
  video?: boolean;
}

/** build 435: one file after another, each whole. */
export async function postBefore(files: FileJob[], t: Tally, t0: number): Promise<void> {
  for (const f of files) {
    await wholeFile(f.url, t);
    t.firstFileMs ??= performance.now() - t0;
  }
}

interface Ranged {
  url: string;
  total?: number;
  pending: plan.ByteRange[];
  saved: plan.ByteRange[];
  inFlight: number;
  tries: Map<string, number>;
}
interface Post {
  files: FileJob[];
  order: number;
  next: number;
  wholes: number; // whole files in flight
  ranged: Ranged[];
  done: number;
  resolve: () => void;
  reject: (e: Error) => void;
  failed: boolean;
}

/**
 * The new GalleryDownloader's site (GalleryDownloader.pumpSite): every post of the site shares `budget` requests open
 * at once and `gapMs` between two request starts; while fewer are open, the post with the fewest open (then the
 * oldest) starts one more: a chunk of its video under way, else its next file.
 */
export function createSite(budget: number, gapMs: number, t: Tally, t0: number): { run(files: FileJob[]): Promise<void> } {
  const posts: Post[] = [];
  let order = 0;
  let lastStart = 0;
  let wake: ReturnType<typeof setTimeout> | null = null;
  const used = (p: Post): number => p.wholes + p.ranged.reduce((n, r) => n + r.inFlight, 0);
  const hasWork = (p: Post): boolean => !p.failed && (p.ranged.some((r) => r.total !== undefined && r.pending.length > 0) || p.next < p.files.length);
  const fileDone = (p: Post): void => {
    p.done++;
    t.firstFileMs ??= performance.now() - t0;
    if (p.done === p.files.length) {
      posts.splice(posts.indexOf(p), 1);
      p.resolve();
    }
  };
  const fail = (p: Post, e: unknown): void => {
    p.failed = true;
    posts.splice(posts.indexOf(p), 1);
    p.reject(e instanceof Error ? e : new Error(String(e)));
  };
  const paced = (): boolean => {
    const now = performance.now() / 1000;
    const w = plan.wait(lastStart, gapMs, now);
    if (w <= 0) {
      lastStart = now;
      return true;
    }
    if (!wake)
      wake = setTimeout(() => {
        wake = null;
        pump();
      }, w * 1000);
    return false;
  };
  const chunk = (p: Post, r: Ranged, range: plan.ByteRange): void => {
    r.inFlight++;
    t.requests++;
    get(r.url, {
      range,
      onHeaders: (status, h) => {
        if (status !== 206 || r.total !== undefined) return;
        const cr = plan.contentRange(h['content-range']);
        if (!cr) return;
        // The first reply says the size: the rest of the file starts now, while the probe still arrives.
        r.total = cr.total;
        r.pending = plan.missing(cr.total, [cr.range, ...r.saved], budget);
        queueMicrotask(pump);
      },
    }).then(
      (g) => {
        r.inFlight--;
        if (g.status === 429 || g.status === 503) {
          t.waits++;
          setTimeout(() => {
            r.pending.unshift(range);
            pump();
          }, retryAfter(g));
          return pump();
        }
        t.bytes += g.bytes;
        if (g.status === 200) {
          // No ranges on this server: that answer was the whole file.
          fileDone(p);
          return pump();
        }
        const cr = plan.contentRange(g.headers['content-range']);
        r.saved.push(cr?.range ?? range);
        if (r.total !== undefined && !r.pending.length && !r.inFlight && plan.tiles(r.total, r.saved)) fileDone(p);
        pump();
      },
      (e: unknown) => {
        r.inFlight--;
        if ((e as { code?: string }).code !== 'CUT') return fail(p, e);
        const key = `${range[0]}-${range[1]}`;
        const tries = (r.tries.get(key) ?? 0) + 1;
        r.tries.set(key, tries);
        if (tries >= 3) return fail(p, new Error('a chunk failed 3 times'));
        t.retries++;
        setTimeout(() => {
          r.pending.unshift(range);
          pump();
        }, tries * 1000);
        pump();
      },
    );
  };
  const startOne = (p: Post): void => {
    const r = p.ranged.find((x) => x.total !== undefined && x.pending.length > 0);
    if (r) return chunk(p, r, r.pending.shift()!);
    const f = p.files[p.next++]!;
    if (f.video && budget >= 2) {
      const nr: Ranged = { url: f.url, pending: [], saved: [], inFlight: 0, tries: new Map() };
      p.ranged.push(nr);
      return chunk(p, nr, [0, plan.PROBE_BYTES - 1]);
    }
    p.wholes++;
    wholeFile(f.url, t).then(
      () => {
        p.wholes--;
        fileDone(p);
        pump();
      },
      (e: unknown) => fail(p, e),
    );
  };
  function pump(): void {
    while (posts.reduce((n, p) => n + used(p), 0) < budget) {
      const p = posts.filter(hasWork).sort((a, b) => used(a) - used(b) || a.order - b.order)[0];
      if (!p || !paced()) return;
      startOne(p);
    }
  }
  return {
    run(files) {
      return new Promise<void>((resolve, reject) => {
        if (!files.length) return resolve();
        posts.push({ files, order: ++order, next: 0, wholes: 0, ranged: [], done: 0, resolve, reject, failed: false });
        pump();
      });
    },
  };
}

/** One post alone on its site (createSite with one post). */
export function postAfter(files: FileJob[], budget: number, gapMs: number, t: Tally, t0: number): Promise<void> {
  return createSite(budget, gapMs, t, t0).run(files);
}

/** An HLS stream: the playlist, then its pieces with `window` at once (written in order on the phone). */
export async function hls(playlist: string, window: number, t: Tally, t0: number): Promise<void> {
  t.requests++;
  const pl = await get(playlist, { keep: true });
  const names = (pl.body?.toString() ?? '').split('\n').filter((l) => l && !l.startsWith('#'));
  const base = playlist.slice(0, playlist.lastIndexOf('/') + 1);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < names.length) {
      const i = next++;
      await wholeFile(base + names[i], t);
      if (i === 0) t.firstFileMs ??= performance.now() - t0;
    }
  };
  await Promise.all(Array.from({ length: window }, worker));
}
