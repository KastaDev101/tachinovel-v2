/**
 * Web Novels downloads run several chapters at once (tools/v1-novel-download-pool.ts patches v1's DownloadService and
 * its per-site limits at build time; owner 2026-12-12 "allow 2-3 for novels"). This bundles the REAL v1 service and
 * net with the same patch plugin the core build uses and drives them with an in-memory store and fake sites (no
 * network): lanes, every chapter saved once in the manifest, a network failure pausing every lane, lanes spread over
 * sources; per site 3 background requests, 2 after a 429, 1 while the owner uses the site, Retry-After held, the
 * owner's requests ahead of every waiting download.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { v1PatchPlugin, v1Src } from '../tools/v1.ts';
import { NOVEL_DOWNLOAD_LANES, NOVEL_SITE_REQUESTS, novelDownloadPoolPatches, novelSiteRequestPatches } from '../tools/v1-novel-download-pool.ts';

interface Service {
  enqueue(novel: { pluginId: string; path: string }, paths: string[]): void;
  setFetcher(f: (key: string, novel: unknown, chapterPath: string) => Promise<{ html: string; title?: string }>): void;
  idle(): Promise<void>;
  downloadedSet(key: string): Promise<ReadonlySet<string>>;
  readonly pending: number;
  readonly isPaused: boolean;
}
type ServiceCtor = new (ctx: unknown, library: unknown, novels: unknown) => Service;
interface Req {
  url: string;
}
interface Res {
  url: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}
interface Client {
  request(req: Req): Promise<Res>;
}
interface NetLike extends Client {
  lane(lane: 'interactive' | 'background'): Client;
}
type CreateNet = (platform: unknown, options?: unknown) => NetLike;

let dir = '';
let DownloadService: ServiceCtor;
let createNet: CreateNet;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'tn-novel-pool-'));
  const out = path.join(dir, 'downloads.mjs');
  const entry = path.join(v1Src(), 'script/services/downloads.ts').replace(/\\/g, '/');
  const net = path.join(v1Src(), 'script/services/net.ts').replace(/\\/g, '/');
  await esbuild.build({
    stdin: { contents: `export { DownloadService } from '${entry}';\nexport { createNet } from '${net}';`, resolveDir: v1Src(), loader: 'ts' },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
    plugins: [v1PatchPlugin([...novelDownloadPoolPatches(), ...novelSiteRequestPatches()])],
  });
  writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  ({ DownloadService, createNet } = (await import(pathToFileURL(out).href)) as { DownloadService: ServiceCtor; createNet: CreateNet });
}, 60_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function store(): FileStore & { files: Map<string, string> } {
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
    remove: (p) => void files.delete(p),
    move: (a, b) => {
      const v = files.get(a);
      if (v !== undefined) files.set(b, v);
      files.delete(a);
    },
    list: (d) => [...files.keys()].filter((k) => k.startsWith(`${d}/`)).map((k) => k.slice(d.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

function service(): { s: Service; events: { name: string; data: unknown }[] } {
  const local = store();
  const synced = store();
  const events: { name: string; data: unknown }[] = [];
  const env = { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now(), log: () => undefined };
  const ctx = {
    platform: { local, synced, log: () => undefined, now: () => Date.now() },
    env,
    timing: { indexWriteMs: 0 },
    events: { emit: (name: string, data: unknown) => void events.push({ name, data }) },
    settings: () => ({}),
  };
  const library = { has: () => false, update: () => Promise.resolve(), notifyChanged: () => undefined, all: () => [] };
  const novels = { known: () => Promise.resolve(null) };
  return { s: new DownloadService(ctx, library, novels), events };
}

const novel = { pluginId: 'demo', path: '/n/1' };
const key = 'demo:/n/1';

describe('Web Novels downloads in parallel (v1 patch)', () => {
  it('every patch matches the vendored v1 file exactly once', () => {
    for (const p of [...novelDownloadPoolPatches(), ...novelSiteRequestPatches()]) {
      const text = readFileSync(path.join(v1Src(), p.file), 'utf8').replace(/\r\n/g, '\n');
      expect(text.match(new RegExp(p.find.source, 'g'))?.length, p.why).toBe(1);
    }
  });

  it(`runs ${NOVEL_DOWNLOAD_LANES} chapters at once and saves each one in the manifest`, async () => {
    const { s, events } = service();
    let inFlight = 0;
    let peak = 0;
    s.setFetcher(async (_k, _n, chapterPath) => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 10));
      inFlight--;
      return { html: `<p>${chapterPath}</p>`, title: chapterPath };
    });
    const paths = Array.from({ length: 12 }, (_, i) => `/c/${i}`);
    const t0 = Date.now();
    s.enqueue(novel, paths);
    await s.idle();
    expect(peak).toBe(NOVEL_DOWNLOAD_LANES);
    expect(Date.now() - t0).toBeLessThan(12 * 10 * 0.75); // faster than one after another
    expect([...(await s.downloadedSet(key))].sort()).toEqual([...paths].sort());
    expect(s.pending).toBe(0);
    const last = events.filter((e) => e.name === 'downloads.progress').at(-1)?.data as { done: number; total: number; finished: boolean };
    expect(last).toMatchObject({ done: 12, total: 12, finished: true });
  });

  it('a free lane takes a chapter of a source no other lane is on (one novel queued after another)', async () => {
    const { s } = service();
    const order: string[] = [];
    s.setFetcher(async (_k, n, chapterPath) => {
      order.push((n as { pluginId: string }).pluginId);
      await new Promise((r) => setTimeout(r, 10));
      return { html: `<p>${chapterPath}</p>` };
    });
    // a's 9 chapters are queued first (its first 3 start at once); b's right after. Without spreading, b would
    // wait until a ran out; with it, the first lane that frees up goes to b.
    s.enqueue({ pluginId: 'a', path: '/n' }, Array.from({ length: 9 }, (_, i) => `/c/${i}`));
    s.enqueue({ pluginId: 'b', path: '/n' }, Array.from({ length: 9 }, (_, i) => `/c/${i}`));
    await s.idle();
    expect(order.indexOf('b')).toBe(NOVEL_DOWNLOAD_LANES);
    expect((await s.downloadedSet('a:/n')).size + (await s.downloadedSet('b:/n')).size).toBe(18);
  });

  it('network failures pause every lane; the chapters stay queued for later', async () => {
    const { s } = service();
    s.setFetcher(() => Promise.reject(Object.assign(new Error('offline'), { code: 'NETWORK' })));
    s.enqueue(novel, Array.from({ length: 8 }, (_, i) => `/c/${i}`));
    await s.idle();
    expect(s.isPaused).toBe(true);
    expect(s.pending).toBe(8);
    expect((await s.downloadedSet(key)).size).toBe(0);
  });
});

/** A fake site behind the REAL patched v1 net: counts background requests open at once; scripted answers. */
function site(answer: (url: string) => { status?: number; headers?: Record<string, string>; ms?: number } = () => ({})) {
  let now = 0;
  const open = { background: 0, peak: 0, all: 0, allPeak: 0 };
  const order: string[] = [];
  const platform = {
    http: {
      request: async (req: Req): Promise<Res> => {
        const a = answer(req.url);
        open.all++;
        open.allPeak = Math.max(open.allPeak, open.all);
        order.push(req.url);
        await new Promise((r) => setTimeout(r, a.ms ?? 20));
        open.all--;
        return { url: req.url, status: a.status ?? 200, headers: a.headers ?? {}, body: 'ok' };
      },
      requestBytes: () => Promise.reject(new Error('unused')),
    },
    sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
    log: () => undefined,
    now: () => Date.now() + now,
  };
  const net = createNet(platform, { retries: 0 });
  const bg = net.lane('background');
  /** Background requests, counting how many are open at once (the limiter's view). */
  const background = (n: number, tag = 'd'): Promise<Res[]> =>
    Promise.all(
      Array.from({ length: n }, async (_, i) => {
        const res = bg.request({ url: `https://s.test/${tag}${i}` });
        return res;
      }),
    );
  return { net, open, order, background, advance: (ms: number) => void (now += ms) };
}

describe('Web Novels: requests per site (v1 net patch)', () => {
  it(`downloads get ${NOVEL_SITE_REQUESTS} requests at once on a site, never more than the site's 3 in all`, async () => {
    const s = site();
    await s.background(9);
    expect(s.open.allPeak).toBe(NOVEL_SITE_REQUESTS);
  });

  it('after a 429 the site gets 2, and nothing until its Retry-After has passed', async () => {
    let first = true;
    const s = site(() => {
      if (first) {
        first = false;
        return { status: 429, headers: { 'retry-after': '1' } };
      }
      return {};
    });
    const t0 = Date.now();
    await s.background(1, 'x'); // the 429 (retries: 0, so it comes back as is)
    await s.background(8);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(950); // held until Retry-After passed
    expect(s.open.allPeak).toBe(2);
  });

  it('while the owner uses the site a slot stays free for him: his chapter starts at once, downloads go 2 at a time', async () => {
    const s = site(() => ({ ms: 40 }));
    const downloads = s.background(12);
    await new Promise((r) => setTimeout(r, 10));
    // His first request on a busy site he hadn't used: ahead of every waiting download, after at most one of the
    // three running ones.
    let t0 = Date.now();
    await s.net.request({ url: 'https://s.test/first-chapter' });
    expect(Date.now() - t0).toBeLessThan(40 + 40 + 25);
    expect(s.order.indexOf('https://s.test/first-chapter')).toBe(NOVEL_SITE_REQUESTS);
    // From then on one slot is free: the next chapter he opens starts at once (its own 40 ms, no wait).
    await new Promise((r) => setTimeout(r, 15));
    t0 = Date.now();
    await s.net.request({ url: 'https://s.test/next-chapter' });
    expect(Date.now() - t0).toBeLessThan(40 + 25);
    s.open.allPeak = 0;
    await downloads;
    expect(s.open.allPeak).toBeLessThanOrEqual(2);
    s.advance(301_000); // 5 minutes after his last request: back to 3
    s.open.allPeak = 0;
    await s.background(9, 'later');
    expect(s.open.allPeak).toBe(NOVEL_SITE_REQUESTS);
  });

  it('a site that pushed back and is in use gets 1', async () => {
    const s = site(() => ({ status: 429 }));
    await s.background(1, 'x'); // 429 without Retry-After: no hold, but the site pushed back
    await s.net.request({ url: 'https://s.test/he-reads' });
    s.open.allPeak = 0;
    await s.background(6);
    expect(s.open.allPeak).toBe(1);
  });
});
