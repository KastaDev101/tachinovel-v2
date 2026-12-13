/**
 * npm run bench:downloads — how fast each kind of download finishes, before (build 435's way) and after (this
 * round's), against local made-up sites that behave like real ones (tools/dlbench/server.ts: per-connection
 * bandwidth caps, latency per request, connection limits with 503s, occasional 429s and dropped connections). No real
 * site is ever contacted; everything is on 127.0.0.1.
 *
 * What runs for real: the Manhwa core engine (src/core/manga/downloads.ts, MangaDownloads.fill) through the real
 * request pacing (src/core/media/rate.ts RateGroup), the Web Novels v1 DownloadService (bundled from vendor/v1 with
 * and without tools/v1-novel-download-pool.ts).
 * What is a model: the Swift downloader (no Mac here), mirrored in tools/dlbench/client.ts from the same rules
 * (src/core/download-plan.ts) and the same scheduling (GalleryDownloader.pumpSite: a site's downloads share its budget).
 *
 *   node tools/bench-downloads.ts [--quick] [--out=docs/perf/2026-12-12/downloads-bench.json]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { MangaDownloads, type MangaDownloadsDeps } from '../src/core/manga/downloads.ts';
import { RateGroup } from '../src/core/media/rate.ts';
import * as plan from '../src/core/download-plan.ts';
import { closeAgents, createSite, get, hls, postAfter, postBefore, tally, type FileJob, type Tally } from './dlbench/client.ts';
import { startHost, type BenchHost, type HostOptions } from './dlbench/server.ts';
import { v1PatchPlugin, v1Src } from './v1.ts';
import { NOVEL_SITE_REQUESTS, novelDownloadPoolPatches, novelSiteRequestPatches } from './v1-novel-download-pool.ts';

const root = path.resolve(import.meta.dirname, '..');
const quick = process.argv.includes('--quick');
const outArg = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const MB = 1_000_000;
const scale = quick ? 0.5 : 1;

interface Row {
  kind: string;
  sim: string;
  before: Measure;
  after: Measure;
  floorMs: number;
  floorWhy: string;
  /** Web Novels: the owner opens 2 chapters mid-download (1 s and 2 s in): each one's time (ms), the downloads' total. */
  owner?: { opensBefore: number[]; opensAfter: number[]; totalBeforeMs: number; totalAfterMs: number; aloneMs?: number };
}
interface Measure {
  ms: number;
  mbps: number;
  firstMs: number;
  requests: number;
  waits: number;
  retries: number;
  serverMaxOpen: number;
  serverLimit: number;
  /** 503s the site sent for going past its limit (0 = the client stayed within it). */
  serverOver: number;
}

function measure(t: Tally, ms: number, host: BenchHost | BenchHost[], limit: number): Measure {
  const hs = Array.isArray(host) ? host : [host];
  return {
    ms: Math.round(ms),
    mbps: Math.round((t.bytes / MB / (ms / 1000)) * 10) / 10,
    firstMs: Math.round(t.firstFileMs ?? ms),
    requests: t.requests,
    waits: t.waits,
    retries: t.retries,
    serverMaxOpen: Math.max(...hs.map((h) => h.stats.maxActive)),
    serverLimit: limit,
    serverOver: hs.reduce((n, h) => n + h.stats.over, 0),
  };
}

async function timed(host: BenchHost | BenchHost[], limit: number, run: (t: Tally, t0: number) => Promise<void>): Promise<Measure> {
  for (const h of Array.isArray(host) ? host : [host]) h.reset();
  const t = tally();
  const t0 = performance.now();
  await run(t, t0);
  return measure(t, performance.now() - t0, host, limit);
}

const desc = (o: HostOptions): string =>
  `${o.bytesPerSec / MB} MB/s per connection, ${o.latencyMs} ms per request, ${o.maxActive} open at most (503 past it), ${Math.round((o.p429 ?? 0) * 100)}% 429, ${Math.round((o.pDrop ?? 0) * 100)}% dropped${o.ranges === false ? ', no byte ranges' : ''}`;

/** Equal files on C connections: ceil(n/C) rounds of (latency + size/bw). */
const floorFiles = (n: number, size: number, c: number, o: HostOptions): number => Math.ceil(n / c) * (o.latencyMs + (size / o.bytesPerSec) * 1000);
/** One big file on C connections (a 1 MB probe first, then the rest split C ways). */
const floorBig = (size: number, c: number, o: HostOptions): number => 2 * o.latencyMs + (size / (c * o.bytesPerSec)) * 1000;

async function main(): Promise<void> {
  const cdnO: HostOptions = { bytesPerSec: 4 * MB, latencyMs: 150, maxActive: 6, p429: 0.01, pDrop: 0.01, seed: 7 };
  const pacedO: HostOptions = { bytesPerSec: 3 * MB, latencyMs: 300, maxActive: 2, p429: 0.02, seed: 11 };
  const plainO: HostOptions = { bytesPerSec: 4 * MB, latencyMs: 150, maxActive: 6, ranges: false, seed: 3 };
  const novelO: HostOptions = { bytesPerSec: 1 * MB, latencyMs: 250, maxActive: 3, p429: 0.01, seed: 5 };
  const cdn = await startHost(cdnO);
  const paced = await startHost(pacedO);
  const plain = await startHost(plainO);
  const novels = await Promise.all([1, 2, 3].map((s) => startHost({ ...novelO, seed: s })));
  const rows: Row[] = [];
  const say = (r: Row): void => {
    rows.push(r);
    console.log(`${r.kind}: ${r.before.ms} ms -> ${r.after.ms} ms (${(r.before.ms / r.after.ms).toFixed(1)}x), floor ${Math.round(r.floorMs)} ms, server max open ${r.before.serverMaxOpen}/${r.after.serverMaxOpen} of ${r.after.serverLimit}`);
  };
  const SITE = plan.siteBudget(undefined); // 6

  // 1. One big MP4.
  {
    const size = Math.round(64 * MB * scale);
    const files: FileJob[] = [{ url: `${cdn.origin}/file/${size}/v01.mp4`, video: true }];
    const before = await timed(cdn, 6, (t, t0) => postBefore(files, t, t0));
    const after = await timed(cdn, 6, (t, t0) => postAfter(files, SITE, 0, t, t0));
    say({ kind: `ERO video, one ${size / MB} MB MP4`, sim: desc(cdnO), before, after, floorMs: floorBig(size, SITE, cdnO), floorWhy: '6 connections x 4 MB/s' });
  }
  // 2. The same on a server without byte ranges.
  {
    const size = Math.round(32 * MB * scale);
    const files: FileJob[] = [{ url: `${plain.origin}/file/${size}/v01.mp4`, video: true }];
    const before = await timed(plain, 6, (t, t0) => postBefore(files, t, t0));
    const after = await timed(plain, 6, (t, t0) => postAfter(files, SITE, 0, t, t0));
    say({ kind: `ERO video, ${size / MB} MB MP4 from a server without byte ranges`, sim: desc(plainO), before, after, floorMs: plainO.latencyMs + (size / plainO.bytesPerSec) * 1000, floorWhy: 'one connection is all such a server allows for one file' });
  }
  // 3. A photo set.
  {
    const n = Math.round(30 * scale);
    const size = 400_000;
    const files: FileJob[] = Array.from({ length: n }, (_, i) => ({ url: `${cdn.origin}/img/${size}/p${i}.jpg` }));
    const before = await timed(cdn, 6, (t, t0) => postBefore(files, t, t0));
    const after = await timed(cdn, 6, (t, t0) => postAfter(files, SITE, 0, t, t0));
    say({ kind: `ERO photo set, ${n} photos x 400 KB`, sim: desc(cdnO), before, after, floorMs: floorFiles(n, size, SITE, cdnO), floorWhy: '6 at once; each photo = one latency + its transfer' });
  }
  // 4. HLS.
  {
    const n = Math.round(90 * scale);
    const piece = 600_000;
    const url = `${cdn.origin}/hls/${n}/${piece}/index.m3u8`;
    const before = await timed(cdn, 6, (t, t0) => hls(url, 4, t, t0).then(() => void (t.firstFileMs = performance.now() - t0)));
    const after = await timed(cdn, 6, (t, t0) => hls(url, plan.hlsWindow(SITE, piece), t, t0).then(() => void (t.firstFileMs = performance.now() - t0)));
    say({ kind: `ERO HLS stream, ${n} pieces x 600 KB`, sim: desc(cdnO), before, after, floorMs: cdnO.latencyMs + floorFiles(n, piece, SITE, cdnO), floorWhy: 'playlist, then 6 pieces at once' });
  }
  // 5. Download All: several photo posts of one site (the page queue runs 3 posts of a site at once).
  {
    const posts = 6;
    const per = Math.round(15 * scale);
    const size = 400_000;
    const list = Array.from({ length: posts }, (_, p) => Array.from({ length: per }, (_, i): FileJob => ({ url: `${cdn.origin}/img/${size}/a${p}_${i}.jpg` })));
    const pool = async (one: (files: FileJob[], id: string) => Promise<void>): Promise<void> => {
      let next = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (next < list.length) {
            const p = next++;
            await one(list[p]!, `post${p}`);
          }
        }),
      );
    };
    const before = await timed(cdn, 6, (t, t0) => pool((files) => postBefore(files, t, t0)));
    const after = await timed(cdn, 6, (t, t0) => {
      const site = createSite(SITE, 0, t, t0);
      return pool((files) => site.run(files));
    });
    say({ kind: `ERO Download All, ${posts} photo posts x ${per} photos, one site`, sim: desc(cdnO), before, after, floorMs: floorFiles(posts * per, size, SITE, cdnO), floorWhy: 'the site gets 6 at once in all, whatever the posts' });
  }
  // 6. A site that asks for 2 at once and 250 ms between requests.
  {
    const vid = Math.round(24 * MB * scale);
    const files: FileJob[] = [{ url: `${paced.origin}/file/${vid}/v01.mp4`, video: true }, ...Array.from({ length: 10 }, (_, i) => ({ url: `${paced.origin}/img/300000/p${i}.jpg` }))];
    const before = await timed(paced, 2, (t, t0) => postBefore(files, t, t0));
    const after = await timed(paced, 2, (t, t0) => postAfter(files, plan.siteBudget(2), 250, t, t0));
    say({ kind: `ERO post on a slow, strict site (declares 2 at once, 250 ms apart): ${vid / MB} MB video + 10 photos`, sim: desc(pacedO), before, after, floorMs: ((vid + 3 * MB) / (2 * pacedO.bytesPerSec)) * 1000 + Math.ceil(13 / 2) * pacedO.latencyMs, floorWhy: 'the site allows 2 connections x 3 MB/s; 13 requests (probe + 2 chunks + 10 photos) at 300 ms each, 2 at a time' });
  }
  // 7. Manhwa: one chapter natively, then three chapters at once.
  {
    const n = Math.round(50 * scale);
    const size = 350_000;
    const pages = (c: number): FileJob[] => Array.from({ length: n }, (_, i) => ({ url: `${cdn.origin}/img/${size}/c${c}_${i}.jpg` }));
    let before = await timed(cdn, 6, (t, t0) => postBefore(pages(0), t, t0));
    let after = await timed(cdn, 6, (t, t0) => postAfter(pages(0), SITE, 0, t, t0));
    say({ kind: `Manhwa chapter, ${n} pages x 350 KB (native)`, sim: desc(cdnO), before, after, floorMs: floorFiles(n, size, SITE, cdnO), floorWhy: '6 at once (the source allows 6)' });
    before = await timed(cdn, 6, (t, t0) => Promise.all([1, 2, 3].map((c) => postBefore(pages(c), t, t0))).then(() => undefined));
    after = await timed(cdn, 6, (t, t0) => {
      const site = createSite(SITE, 0, t, t0);
      return Promise.all([1, 2, 3].map((c) => site.run(pages(c)))).then(() => undefined);
    });
    say({ kind: `Manhwa, 3 chapters at once x ${n} pages`, sim: desc(cdnO), before, after, floorMs: floorFiles(3 * n, size, SITE, cdnO), floorWhy: 'the source gets 6 at once in all' });
  }
  // 8. Manhwa pages the core fetches (MangaDownloads.fill through the real RateGroup).
  {
    const n = Math.round(40 * scale);
    const size = 350_000;
    const run = async (withPace: boolean): Promise<Measure> =>
      timed(cdn, 6, async (t, t0) => {
        const timers = new Map<number, ReturnType<typeof setTimeout>>();
        let tid = 0;
        const g = new RateGroup(() => Date.now(), {
          set: (ms, f) => {
            const id = ++tid;
            timers.set(
              id,
              setTimeout(() => {
                timers.delete(id);
                f();
              }, ms),
            );
            return id;
          },
          clear: (id) => {
            clearTimeout(timers.get(id));
            timers.delete(id);
          },
        });
        const files = new Map<string, Map<string, string>>();
        const slot = (): MangaDownloadsDeps['state'] => {
          let v: string | null = null;
          return {
            read: () => Promise.resolve(v),
            write: (x) => {
              v = x;
              return Promise.resolve();
            },
          };
        };
        const deps: MangaDownloadsDeps = {
          state: slot(),
          settings: slot(),
          folder: {
            ids: () => [...files.keys()],
            size: (id, name) => files.get(id)?.get(name)?.length ?? 0,
            write: (id, name, b64) => {
              const m = files.get(id) ?? new Map<string, string>();
              m.set(name, b64);
              files.set(id, m);
            },
            read: (id, name) => files.get(id)?.get(name) ?? null,
            readBase64: (id, name) => files.get(id)?.get(name) ?? null,
            remove: (id) => void files.delete(id),
          },
          now: () => Date.now(),
          log: () => undefined,
          chapter: (_s, _m, key) => Promise.resolve({ key }),
          pages: () => Promise.resolve(Array.from({ length: n }, (_, i) => ({ index: i, url: `${cdn.origin.replace('http:', 'https:')}/img/${size}/f${i}.jpg` }))),
          image: (_s, url) =>
            g.background(async () => {
              let got = 0;
              const res = await g.fetch(url, async () => {
                for (;;) {
                  t.requests++;
                  try {
                    const r = await get(url.replace('https:', 'http:'));
                    if (r.status === 429 || r.status === 503) t.waits++;
                    got = r.bytes;
                    return { status: r.status, url, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, String(v)])), text: '' };
                  } catch {
                    t.retries++;
                  }
                }
              });
              if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'NETWORK' });
              t.bytes += got;
              t.firstFileMs ??= performance.now() - t0;
              return { base64: 'aGk=', type: 'image/jpeg' };
            }),
          cap: () => Promise.resolve(4),
          ...(withPace ? { pace: () => Promise.resolve({ connections: plan.siteBudget(g.max), gapMs: 0 }) } : {}),
        };
        const dl = new MangaDownloads(deps);
        await dl.add({ sourceId: 's', manga: { key: 'k', title: 'T' }, chapters: [{ key: 'c1', name: 'Ch 1' }] });
        const s = await dl.start();
        // A 429/503 fails the fill like on the phone; the page runner tries the chapter again (saved pages kept).
        for (let i = 0; i < 6; i++) {
          try {
            await dl.fill(s!.item.id);
            break;
          } catch {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      });
    const before = await run(false);
    const after = await run(true);
    say({ kind: `Manhwa pages through the core (fill), ${n} pages x 350 KB`, sim: desc(cdnO), before, after, floorMs: floorFiles(n, size, 4, cdnO), floorWhy: 'the core’s pacing (src/core/media/rate.ts, not this lane’s) starts a site at 4 at once' });
  }
  // 9. Web Novels: the real v1 DownloadService and v1 net (its per-site limits), as built before and after the patches.
  {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tn-dlbench-'));
    try {
      const build = async (patched: boolean): Promise<NovelBundle> => {
        const out = path.join(dir, `dl-${patched ? 'after' : 'before'}.mjs`);
        const entry = path.join(v1Src(), 'script/services/downloads.ts').replace(/\\/g, '/');
        const net = path.join(v1Src(), 'script/services/net.ts').replace(/\\/g, '/');
        await esbuild.build({
          stdin: { contents: `export { DownloadService } from '${entry}';\nexport { createNet } from '${net}';`, resolveDir: v1Src(), loader: 'ts' },
          bundle: true,
          format: 'esm',
          platform: 'node',
          outfile: out,
          logLevel: 'silent',
          plugins: patched ? [v1PatchPlugin([...novelDownloadPoolPatches(), ...novelSiteRequestPatches()])] : [],
        });
        writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
        return (await import(pathToFileURL(out).href)) as NovelBundle;
      };
      const Before = await build(false);
      const After = await build(true);
      const per = Math.round(30 * scale);
      for (const sites of [1, 3]) {
        const hosts = novels.slice(0, sites);
        let opens: number[] = [];
        const run = (b: NovelBundle, owner = false): Promise<Measure> =>
          timed(hosts, 3, async (t, t0) => {
            const net = b.createNet({
              http: {
                request: async (req: { url: string }) => {
                  t.requests++;
                  try {
                    const r = await get(req.url, { keep: true });
                    if (r.status === 429 || r.status === 503) t.waits++;
                    else t.bytes += r.bytes;
                    return { url: req.url, status: r.status, headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, String(v)])), body: r.body?.toString() ?? '' };
                  } catch (err) {
                    t.retries++;
                    throw err;
                  }
                },
                requestBytes: () => Promise.reject(new Error('unused')),
              },
              sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
              log: () => undefined,
              now: () => Date.now(),
            });
            const s = novelService(b.DownloadService);
            // The chapter fetcher v1 uses for downloads: the plugin's request on the background lane.
            s.setFetcher(async (_k, novel, chapterPath) => {
              const res = await net.lane('background').request({ url: `${(novel as { pluginId: string }).pluginId}/novel/${chapterPath.slice(3)}` });
              if (res.status !== 200) throw Object.assign(new Error(`HTTP ${res.status}`), { code: 'NETWORK' });
              t.firstFileMs ??= performance.now() - t0;
              return { html: res.body, title: chapterPath };
            });
            for (const h of hosts) s.enqueue({ pluginId: h.origin, path: '/n' }, Array.from({ length: Math.round(per / sites) }, (_, i) => `/c/${i}`));
            if (owner) {
              // The owner opens a chapter of the same site 1 s in, and the next one 2 s in: how long each takes.
              opens = [];
              for (const [at, n] of [
                [1000, 998],
                [2000, 999],
              ] as const) {
                setTimeout(() => {
                  const a = performance.now();
                  void net.request({ url: `${hosts[0]!.origin}/novel/${n}` }).then(() => void opens.push(Math.round(performance.now() - a)));
                }, at);
              }
            }
            await s.idle();
          });
        const before = await run(Before);
        const after = await run(After);
        let owner: Row['owner'];
        if (sites === 1) {
          const b = await run(Before, true);
          const opensBefore = opens;
          const a = await run(After, true);
          owner = { opensBefore, opensAfter: opens, totalBeforeMs: b.ms, totalAfterMs: a.ms };
        }
        const chapters = Math.round(per / sites) * sites;
        const chapterMs = novelO.latencyMs + (30_000 / novelO.bytesPerSec) * 1000;
        say({
          kind: `Web Novels, ${chapters} chapters ${sites === 1 ? 'of one novel' : `of ${sites} novels on ${sites} sites`}`,
          sim: desc(novelO),
          before,
          after,
          floorMs: Math.ceil(chapters / (sites * NOVEL_SITE_REQUESTS)) * chapterMs,
          floorWhy: `${NOVEL_SITE_REQUESTS} requests per site at once (owner 2026-12-12), each one latency + its page`,
          ...(owner ? { owner: { ...owner, aloneMs: Math.round(chapterMs) } } : {}),
        });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  closeAgents();
  await Promise.all([cdn, paced, plain, ...novels].map((h) => h.close()));
  const out = outArg ?? path.join(root, 'docs/perf/2026-12-12/downloads-bench.json');
  writeFileSync(out, `${JSON.stringify({ at: new Date().toISOString(), quick, rows }, null, 2)}\n`);
  console.log(`\n| Kind | Before | After | x faster | Floor | After vs floor | Max open (limit) | 503s for the limit |\n|---|---|---|---|---|---|---|---|`);
  for (const r of rows)
    console.log(
      `| ${r.kind} | ${(r.before.ms / 1000).toFixed(2)} s | ${(r.after.ms / 1000).toFixed(2)} s | ${(r.before.ms / r.after.ms).toFixed(1)}x | ${(r.floorMs / 1000).toFixed(2)} s | ${(r.after.ms / r.floorMs).toFixed(2)}x | ${r.after.serverMaxOpen} (${r.after.serverLimit}) | ${r.after.serverOver} |`,
    );
  for (const r of rows)
    if (r.owner)
      console.log(
        `${r.kind}, owner reading meanwhile: his 2 chapters took ${r.owner.opensBefore.join(' + ')} ms before, ${r.owner.opensAfter.join(' + ')} ms after (alone ${r.owner.aloneMs} ms); downloads ${r.owner.totalBeforeMs} -> ${r.owner.totalAfterMs} ms`,
      );
  console.log(`\nwrote ${path.relative(root, out)}`);
}

interface NovelBundle {
  DownloadService: new (...a: unknown[]) => NovelService;
  createNet(platform: unknown, options?: unknown): { request(req: { url: string }): Promise<{ status: number; body: string }>; lane(l: 'background'): { request(req: { url: string }): Promise<{ status: number; body: string }> } };
}

interface NovelService {
  enqueue(novel: { pluginId: string; path: string }, paths: string[]): void;
  setFetcher(f: (key: string, novel: unknown, chapterPath: string) => Promise<{ html: string; title?: string }>): void;
  idle(): Promise<void>;
}

function novelService(Ctor: new (...a: unknown[]) => NovelService): NovelService {
  const mem = (): Record<string, unknown> => {
    const files = new Map<string, string>();
    return {
      root: '/mem',
      isSynced: false,
      readText: (p: string) => Promise.resolve(files.get(p) ?? null),
      writeText: (p: string, t: string) => {
        files.set(p, t);
        return Promise.resolve();
      },
      readBase64: () => Promise.resolve(null),
      writeBase64: () => Promise.resolve(),
      exists: (p: string) => files.has(p),
      remove: (p: string) => void files.delete(p),
      move: () => undefined,
      list: () => [],
      size: () => 0,
      modifiedAt: () => 0,
      mkdirp: () => undefined,
      absolute: (p: string) => p,
    };
  };
  const ctx = {
    platform: { local: mem(), synced: mem(), log: () => undefined, now: () => Date.now() },
    env: { sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), now: () => Date.now(), log: () => undefined },
    timing: { indexWriteMs: 0 },
    events: { emit: () => undefined },
    settings: () => ({}),
  };
  return new Ctor(ctx, { has: () => false, update: () => Promise.resolve(), notifyChanged: () => undefined, all: () => [] }, { known: () => Promise.resolve(null) });
}

await main();
