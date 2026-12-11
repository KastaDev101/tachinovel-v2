/**
 * The shared fetch path (src/core/net + media/rate.ts) against a real local server that answers 429 above N requests a
 * second (owner rule: adapt to each site's limits instead of hitting them; the user never sees the limit).
 *   - pacing: after the first pushback the group stays under the limit, and a new launch (same memory file) never
 *     hits it at all;
 *   - instant from cache: a fresh page never reaches the network; while the host pushes back, or answers 429/5xx, or
 *     can't be reached, the copy is answered (no error), even from a cold start (disk);
 *   - conditional requests: a stale copy costs a 304, not a body; identical GETs in flight share one request.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { MediaHttpResponse } from '../src/core/media/contract.ts';
import { ChallengeGate, RATE_DEFAULTS, RateGroup } from '../src/core/media/rate.ts';
import { CACHE, HttpCache, freshness, keyHash } from '../src/core/net/http-cache.ts';
import { StoredRateMemory } from '../src/core/net/rate-memory.ts';

const LIMIT = 10; // requests a second the server allows

function memoryStore(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => {
      files.delete(p);
    },
    move: (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => null,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const timer = { set: (ms: number, cb: () => void) => setTimeout(cb, ms) as unknown as number, clear: (id: number) => clearTimeout(id) };

let server: Server;
let base = '';
/** Arrival times of every request the server got, and its answers. */
const log: { at: number; path: string; status: number }[] = [];
let down = false;
let pushOk = false;
let checkOn = true;

beforeAll(async () => {
  server = createServer((req, res) => {
    const now = Date.now();
    const path = req.url ?? '/';
    const recent = log.filter((r) => now - r.at < 1000).length;
    let status = 200;
    if (down) {
      req.socket.destroy();
      return;
    }
    if (path.startsWith('/push/')) {
      // 429 without Retry-After, then fine.
      log.push({ at: now, path, status: pushOk ? 200 : 429 });
      res.writeHead(pushOk ? 200 : 429, { 'content-type': 'text/html' });
      res.end(pushOk ? `<html>page ${path}</html>` : 'busy');
      return;
    }
    if (path.startsWith('/ra/')) {
      const first = !log.some((r) => r.path === path);
      log.push({ at: now, path, status: first ? 429 : 200 });
      res.writeHead(first ? 429 : 200, first ? { 'retry-after': '0.3' } : { 'content-type': 'text/html' });
      res.end(first ? 'wait' : `<html>page ${path}</html>`);
      return;
    }
    if (path.startsWith('/chk/')) {
      log.push({ at: now, path, status: checkOn ? 429 : 200 });
      res.writeHead(checkOn ? 429 : 200, { 'content-type': 'text/html' });
      res.end(checkOn ? '<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div></body></html>' : `<html>page ${path}</html>`);
      return;
    }
    if (recent >= LIMIT) status = 429;
    else if (req.headers['if-none-match'] === `"v-${path}"`) status = 304;
    log.push({ at: now, path, status });
    if (status === 429) {
      res.writeHead(429, { 'retry-after': '1' });
      res.end('slow down');
      return;
    }
    res.writeHead(status, { etag: `"v-${path}"`, 'content-type': 'text/html' });
    res.end(status === 304 ? '' : `<html>page ${path}</html>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.close();
  server.closeAllConnections();
});

async function get(url: string, headers: Record<string, string> = {}): Promise<MediaHttpResponse> {
  const r = await fetch(url, { headers });
  const h: Record<string, string> = {};
  r.headers.forEach((v, k) => (h[k] = v));
  return { status: r.status, url: r.url, text: await r.text(), headers: h };
}

/** The most requests the server got inside any one second, from `from` on. */
function peakPerSecond(from: number): number {
  const at = log.filter((r) => r.at >= from).map((r) => r.at);
  let peak = 0;
  for (let i = 0; i < at.length; i++) {
    let n = 0;
    for (let j = i; j < at.length && (at[j] ?? 0) - (at[i] ?? 0) < 1000; j++) n++;
    peak = Math.max(peak, n);
  }
  return peak;
}

function group(memory: StoredRateMemory, cache?: HttpCache): RateGroup {
  const g = new RateGroup(() => Date.now(), timer, { memory, ...(cache ? { cache } : {}) });
  g.setHint({ maxConcurrent: 6, minGapMs: 50 }); // the defaults: up to 20 starts a second, twice the limit
  return g;
}

const pages = (tag: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${base}/${tag}/${i}`);

describe('shared fetch path vs a site that 429s above 10 requests a second', () => {
  const store = memoryStore();

  it('learns the limit from the first pushback and stays under it from then on', async () => {
    const memory = StoredRateMemory.start(store, () => Date.now());
    const g = group(memory);
    const t0 = Date.now();
    const first = await Promise.all(pages('a', 30).map((u) => g.fetch(u, () => get(u))));
    // Every page arrives (a 429 is waited out and retried), whatever the site said in between.
    expect(first.every((r) => r.status === 200)).toBe(true);
    const learnedAt = log.find((r) => r.at >= t0 && r.status === 429)?.at ?? t0;
    const firstPushbacks = log.filter((r) => r.at >= t0 && r.status === 429).length;
    expect(firstPushbacks).toBeGreaterThan(0); // twice the allowed rate: the site pushed back
    // After that one lesson: a second batch never hits the limit.
    const t1 = Date.now();
    await Promise.all(pages('b', 30).map((u) => g.fetch(u, () => get(u))));
    expect(log.filter((r) => r.at >= t1 && r.status === 429)).toHaveLength(0);
    expect(peakPerSecond(t1)).toBeLessThanOrEqual(LIMIT);
    await memory.flush();
    const kept = JSON.parse(store.files.get('net/rates.json') ?? '{}') as { hosts?: Record<string, { ceilingRps?: number }> };
    expect(kept.hosts?.[`127.0.0.1:${new URL(base).port}`]?.ceilingRps).toBeLessThan(LIMIT);
    expect(learnedAt).toBeGreaterThanOrEqual(t0);
  }, 30_000);

  it('a new launch with the kept memory never hits the limit, even on its first burst', async () => {
    await new Promise((r) => setTimeout(r, 1100)); // the server's window empties
    const memory = StoredRateMemory.start(store, () => Date.now());
    await memory.ready;
    const g = group(memory);
    const t0 = Date.now();
    const out = await Promise.all(pages('c', 30).map((u) => g.fetch(u, () => get(u))));
    expect(out.every((r) => r.status === 200)).toBe(true);
    expect(log.filter((r) => r.at >= t0 && r.status === 429)).toHaveLength(0);
    expect(peakPerSecond(t0)).toBeLessThanOrEqual(LIMIT);
  }, 30_000);

  it('answers from the cache at once: fresh, while the host pushes back, on 429/5xx and offline (cold start too)', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    const disk = memoryStore();
    let skew = 0; // ages the copies (the cache's clock only)
    const cache = new HttpCache({ now: () => Date.now() + skew, store: disk });
    const g = group(StoredRateMemory.start(memoryStore(), () => Date.now()), cache);
    const url = `${base}/feed/home`;
    const miss = await g.fetch(url, (x) => get(url, x), { headers: { Accept: 'text/html' } });
    expect(miss.status).toBe(200);
    // Fresh: no request at all, sub-millisecond scale.
    const before = log.length;
    const t = performance.now();
    const hit = await g.fetch(url, (x) => get(url, x), { headers: { Accept: 'text/html' } });
    const hitMs = performance.now() - t;
    expect(hit.headers['x-tn-cache']).toBe('fresh');
    expect(hit.text).toBe(miss.text);
    expect(log.length).toBe(before);
    expect(hitMs).toBeLessThan(5);
    // Stale + the site at its limit (429): the copy, not an error, and no wait.
    skew = CACHE.FRESH_MS + 1000;
    try {
      const burst = pages('d', 12).map((u) => get(u)); // fill the server's window past the limit (outside the app)
      await Promise.all(burst);
      const t2 = performance.now();
      const limited = await g.fetch(url, (x) => get(url, x), { headers: { Accept: 'text/html' } });
      expect(['fallback', 'limited']).toContain(limited.headers['x-tn-cache']);
      expect(limited.status).toBe(200);
      expect(limited.text).toBe(miss.text);
      expect(performance.now() - t2).toBeLessThan(500);
      // While the group is backing off, the next ask doesn't even reach the network.
      const n = log.length;
      const again = await g.fetch(url, (x) => get(url, x), { headers: { Accept: 'text/html' } });
      expect(again.headers['x-tn-cache']).toBe('limited');
      expect(log.length).toBe(n);
      // A cold start (a new cache on the same disk) with the site unreachable: yesterday's copy.
      await cache.flush();
      expect(disk.files.has(`net/http/${keyHash(`${url}\naccept:text/html`)}.json`)).toBe(true);
      down = true;
      const cold = new HttpCache({ now: () => Date.now() + skew, store: disk });
      const g2 = group(StoredRateMemory.start(memoryStore(), () => Date.now()), cold);
      const offline = await g2.fetch(url, (x) => get(url, x), { headers: { Accept: 'text/html' } });
      expect(offline.headers['x-tn-cache']).toBe('fallback');
      expect(offline.text).toBe(miss.text);
    } finally {
      down = false;
    }
  }, 30_000);

  it('revalidates a stale copy with a 304 (no body) and joins identical GETs in flight', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    let skew = 0;
    const cache = new HttpCache({ now: () => Date.now() + skew });
    const g = group(StoredRateMemory.start(memoryStore(), () => Date.now()), cache);
    const url = `${base}/series/42`;
    const t0 = Date.now();
    const many = await Promise.all(Array.from({ length: 8 }, () => g.fetch(url, (x) => get(url, x), { headers: {} })));
    expect(new Set(many.map((r) => r.text)).size).toBe(1);
    expect(log.filter((r) => r.at >= t0 && r.path === '/series/42')).toHaveLength(1);
    skew = CACHE.FRESH_MS + 1000;
    const r = await g.fetch(url, (x) => get(url, x), { headers: {} });
    expect(r.headers['x-tn-cache']).toBe('revalidated');
    expect(r.text).toBe(many[0]?.text);
    expect(log.filter((x) => x.at >= t0 && x.path === '/series/42').map((x) => x.status)).toEqual([200, 304]);
    expect(RATE_DEFAULTS.ceilingShare).toBeLessThan(1);
  }, 30_000);

  it('fresh windows: max-age (capped), default, no-cache, and the short window for no-store / Set-Cookie pages', () => {
    const r = (headers: Record<string, string>, status = 200) => ({ status, url: '', text: 'x', headers });
    expect(freshness(r({ 'cache-control': 'public, s-maxage=60' }))).toBe(60_000);
    expect(freshness(r({ 'cache-control': 'max-age=86400' }))).toBe(CACHE.MAX_FRESH_MS);
    expect(freshness(r({}))).toBe(CACHE.FRESH_MS);
    expect(freshness(r({ 'cache-control': 'no-cache' }))).toBe(0);
    expect(freshness(r({ 'cache-control': 'no-store, no-cache, must-revalidate' }))).toBe(CACHE.SHORT_FRESH_MS);
    expect(freshness(r({ 'set-cookie': 'a=b' }))).toBe(CACHE.SHORT_FRESH_MS);
    expect(freshness(r({}, 404))).toBeNull();
  });

});

describe('pushback rules: no instant retries, Retry-After honoured, a check blocks the host', () => {
  const mk = (gate?: ChallengeGate, cache?: HttpCache): RateGroup => {
    const g = new RateGroup(() => Date.now(), timer, { ...(gate ? { gate } : {}), ...(cache ? { cache } : {}) });
    g.setHint({ maxConcurrent: 4, minGapMs: 0 });
    return g;
  };
  const hits = (prefix: string): number => log.filter((r) => r.path.startsWith(prefix)).length;

  it('a 429 without Retry-After is not retried: the host backs off (doubling) and a cached copy stands in', async () => {
    await new Promise((r) => setTimeout(r, 1100));
    let skew = 0;
    const cache = new HttpCache({ now: () => Date.now() + skew });
    const g = mk(undefined, cache);
    const url = `${base}/push/list`;
    pushOk = true;
    const first = await g.fetch(url, (x) => get(url, x), { headers: {} });
    expect(first.status).toBe(200);
    pushOk = false;
    skew = CACHE.FRESH_MS + 1000;
    const before = hits('/push/');
    const t0 = Date.now();
    const r = await g.fetch(url, (x) => get(url, x), { headers: {} });
    expect(hits('/push/') - before).toBe(1); // one ask, no retry
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(r.headers['x-tn-cache']).toBe('fallback');
    expect(r.text).toBe(first.text);
    // Backing off: the next asks are answered from the copy without a request.
    const again = await g.fetch(url, (x) => get(url, x), { headers: {} });
    expect(again.headers['x-tn-cache']).toBe('limited');
    expect(hits('/push/') - before).toBe(1);
    // No copy: the 429 itself goes back, still a single request.
    const n = hits('/push/');
    const bare = mk();
    const lone = await bare.fetch(`${base}/push/other`, () => get(`${base}/push/other`));
    expect(lone.status).toBe(429);
    expect(hits('/push/') - n).toBe(1);
    expect(bare.stats().backoffUntil).toBeGreaterThan(Date.now() + 1000);
    pushOk = true;
  }, 20_000);

  it('Retry-After is waited out before the one retry', async () => {
    const g = mk();
    const url = `${base}/ra/one`;
    const t0 = Date.now();
    const r = await g.fetch(url, () => get(url));
    expect(r.status).toBe(200);
    const at = log.filter((x) => x.path === '/ra/one').map((x) => x.at);
    expect(at).toHaveLength(2);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(280);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(280);
  });

  it('a challenge page blocks the host: one request, then none (copies answered) but a probe every 20 s, cleared by a pass', async () => {
    let skew = 0;
    const gate = new ChallengeGate(() => Date.now() + skew);
    const cache = new HttpCache({ now: () => Date.now() + skew });
    const g = mk(gate, cache);
    const cached = `${base}/chk/cached`;
    checkOn = false;
    const copy = await g.fetch(cached, (x) => get(cached, x), { headers: {} });
    expect(copy.status).toBe(200);
    checkOn = true;
    skew = CACHE.FRESH_MS + 1000; // the copy is stale
    const n0 = hits('/chk/');
    const fresh = `${base}/chk/new`;
    const err = await g.fetch(fresh, (x) => get(fresh, x), { headers: {} }).catch((e: unknown) => e as { code?: string; url?: string });
    expect(err).toMatchObject({ code: 'CLOUDFLARE', url: fresh }); // the screens show the check sheet for it
    expect(hits('/chk/') - n0).toBe(1);
    // Blocked: nothing goes out. Pages without a copy fail at once with the check; the cached one is answered.
    for (let k = 0; k < 5; k++) {
      const u = `${base}/chk/p${k}`;
      await expect(g.fetch(u, (x) => get(u, x), { headers: {} })).rejects.toMatchObject({ code: 'CLOUDFLARE' });
    }
    const fromCopy = await g.fetch(cached, (x) => get(cached, x), { headers: {} });
    expect(fromCopy.text).toBe(copy.text);
    expect(hits('/chk/') - n0).toBe(1);
    // 20 s later one probe goes out (still blocked: one more request, then quiet again).
    skew += ChallengeGate.PROBE_MS + 100;
    await expect(g.fetch(`${base}/chk/probe1`, (x) => get(`${base}/chk/probe1`, x), { headers: {} })).rejects.toMatchObject({ code: 'CLOUDFLARE' });
    await expect(g.fetch(`${base}/chk/probe2`, (x) => get(`${base}/chk/probe2`, x), { headers: {} })).rejects.toMatchObject({ code: 'CLOUDFLARE' });
    expect(hits('/chk/') - n0).toBe(2);
    // The user passes the check in the sheet: requests go out again at once.
    checkOn = false;
    g.clearChallenge();
    const after = await g.fetch(`${base}/chk/after`, (x) => get(`${base}/chk/after`, x), { headers: {} });
    expect(after.status).toBe(200);
    expect(gate.blocked(new URL(base).host)).toBe(false);
  }, 20_000);

  it('a probe that finds the check gone unblocks the host by itself', async () => {
    let skew = 0;
    const gate = new ChallengeGate(() => Date.now() + skew);
    const g = mk(gate);
    checkOn = true;
    await expect(g.fetch(`${base}/chk/a`, () => get(`${base}/chk/a`))).rejects.toMatchObject({ code: 'CLOUDFLARE' });
    checkOn = false;
    skew = ChallengeGate.PROBE_MS + 100;
    // The host is still in backoff from the check (2 s); the probe waits it out, then clears the gate.
    const r = await g.fetch(`${base}/chk/b`, () => get(`${base}/chk/b`));
    expect(r.status).toBe(200);
    expect(gate.blocked(new URL(base).host)).toBe(false);
  }, 20_000);
});
