// Core hot paths at owner-scale data, timed on a no-JIT engine (tools/bench-core.ts bundles this file and runs it under
// `node --jitless`, the stand-in for the app's JavaScriptCore core, which has no JIT). Demo data only: invented
// sources (*.test hosts, never fetched) and a synthetic store of 5,000 likes, 3,000 taste signals, a 2,000-post For
// You pool, 5,000 Saved and 300 Recently Viewed. Prints one JSON line: { case: { ms (median), runs, note } }.
import { performance } from 'node:perf_hooks';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaPost } from '../../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../../src/core/media/host.ts';
import { MediaService, sortPosts } from '../../src/core/media/service.ts';
import { TASTE_FILE, TASTE_POOL_FILE } from '../../src/core/media/taste.ts';
import * as mangaLib from '../../src/core/lazy/manga-host.ts';
import { MangaService } from '../../src/core/manga/service.ts';

const NOW = Date.UTC(2026, 11, 12, 12);
const DAY = 86_400_000;

function memStore(): FileStore & { files: Map<string, string>; writes: { path: string; bytes: number }[] } {
  const files = new Map<string, string>();
  const writes: { path: string; bytes: number }[] = [];
  return {
    files,
    writes,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      writes.push({ path: p, bytes: t.length });
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const GENRES = ['Cosplay', 'Beach', 'Studio', 'Night', 'Outdoor', 'Gym', 'Office', 'Kitchen', 'Pool', 'Car', 'Asian', 'Latina', 'Blonde', 'Redhead', 'Lingerie', 'Stockings', 'Yoga', 'Shower', 'Bedroom', 'Couple'];
const PEOPLE = Array.from({ length: 400 }, (_, i) => `Model Name ${i} Ávila`);
const SOURCES = ['aa', 'bb', 'cc'];

/** 500-post pages, each post with 6 tags; 15 pages × 1,000 genres (15,000 per source, many spelled like other sources'). */
const SRC = (id: string, salt: number): string => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const G = ${JSON.stringify(GENRES)};
  const tag = (i) => ({ kind: 'genre', id: 'g' + i, name: (i % 3 ? G[i % G.length] + ' ' : '') + 'Tag ' + (i % 997) + (i % 2 ? ' Videos' : '') });
  const mk = (i) => ({ id: 'p' + i, title: 'Post ' + i, cover: 'https://${id}.test/c/' + i + '.png', hasVideo: true, durationSec: 60 + i, height: 1080,
    groups: [tag(i), tag(i * 7 + 1), tag(i * 13 + 2), tag(i * 31 + 3), { kind: 'person', id: 'a' + (i % 400), name: 'Model Name ' + (i % 400) }, tag(i % 50)] });
  const page = (n) => ({ items: Array.from({ length: 500 }, (_, k) => mk((n - 1) * 500 + k)), hasNext: n < 50 });
  return { id: '${id}', name: '${id.toUpperCase()}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'], filters: { type: true },
    async latest(n) { return page(n); }, async search(q, n) { return page(n); },
    async groups(kind, n) { return { items: Array.from({ length: 1000 }, (_, k) => ({ kind: 'genre', id: 'g' + ((n - 1) * 1000 + k + ${salt}), name: tag((n - 1) * 1000 + k + ${salt}).name })), hasNext: n < 15 }; },
    async groupPosts(g, n) { return page(n); }, async post(pid) { return { ...mk(1), id: pid, photos: [], videos: [{ ref: 'v' }] }; },
    async resolveVideo() { return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; } }; } };`;

/** A post as the taste file / pool keep it: 2 genres + 1-2 people, video with height and length. */
function tastePost(i: number, tile: boolean): Record<string, unknown> {
  const groups = [
    { kind: 'genre', id: `g${i % 20}`, name: GENRES[i % 20] },
    { kind: 'genre', id: `g${(i * 7) % 20}`, name: GENRES[(i * 7) % 20] },
    { kind: 'person', id: `a${i % 400}`, name: PEOPLE[i % 400] },
    ...(i % 3 === 0 ? [{ kind: 'person', id: `a${(i * 13) % 400}`, name: PEOPLE[(i * 13) % 400] }] : []),
  ];
  return { id: `p${i}`, hasVideo: i % 5 !== 4, durationSec: 30 + ((i * 37) % 3000), height: [480, 720, 1080, 2160][i % 4], ...(i % 5 === 4 ? { photoCount: 12 } : {}), groups, ...(tile ? { title: `Post ${i} title text`, cover: `https://aa.test/c/${i}.jpg`, date: '2026-12-01' } : {}) };
}

/** The app's timers, held until run() (the bench decides when batched writes land). */
const timers = new Map<number, () => void>();
let timerId = 0;
const timer = { set: (_ms: number, cb: () => void): number => (timers.set(++timerId, cb), timerId), clear: (id: number): void => void timers.delete(id) };

async function setup(): Promise<{ svc: MediaService; local: ReturnType<typeof memStore> }> {
  const lib = {
    createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
      createMediaAdapter(code, { ...deps, loadHtml: () => Promise.reject(new Error('unused')), wrapHtml: () => Promise.reject(new Error('unused')), aesCbcDecrypt: () => new Uint8Array() } as unknown as MediaHostDeps, label),
  };
  const local = memStore();
  const svc = new MediaService({
    local,
    synced: memStore(),
    loadLib: () => Promise.resolve(lib),
    get: (url: string) => Promise.resolve({ status: 200, url, text: '{}', headers: {} }),
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => NOW,
    timer,
    limits: { callMs: 2000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  for (const [i, id] of SOURCES.entries()) await svc.add({ code: SRC(id, i * 7000) }, { silent: true });
  // Taste: 5,000 likes, 3,000 signals (newest first), 2,000 pool posts.
  const likes = Array.from({ length: 5000 }, (_, i) => ({ sourceId: SOURCES[i % 3], post: tastePost(i, true), at: NOW - i * 600_000 }));
  const kinds = ['save', 'end', 'dl', 'skip'];
  const signals = Array.from({ length: 3000 }, (_, i) => ({ k: kinds[i % 4], sourceId: SOURCES[i % 3], post: tastePost(5000 + i, false), at: NOW - i * 900_000 }));
  local.files.set(TASTE_FILE, JSON.stringify({ schemaVersion: 1, likes, signals, muted: ['genre:gym'] }));
  const pool = Array.from({ length: 2000 }, (_, i) => ({ sourceId: SOURCES[i % 3], post: tastePost(20_000 + i, true), at: NOW - DAY + i }));
  local.files.set(TASTE_POOL_FILE, JSON.stringify({ schemaVersion: 1, items: pool }));
  // Saved 5,000 + Recently Viewed 300 through the service (its own file format).
  const saved = Array.from({ length: 5000 }, (_, i) => ({ sourceId: SOURCES[i % 3], post: { id: `s${i}`, title: `Saved ${i}`, hasVideo: true, cover: `https://aa.test/s/${i}.jpg`, durationSec: 100 + i, height: 1080 }, at: NOW - i * 1000 }));
  local.files.set('media/saved.json', JSON.stringify({ schemaVersion: 1, items: saved }));
  return { svc, local };
}

const out: Record<string, { ms: number; runs: number; note?: string }> = {};
async function time(name: string, runs: number, fn: (i: number) => unknown, note?: string): Promise<void> {
  const ms: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    await fn(i);
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  out[name] = { ms: Math.round((ms[Math.floor(ms.length / 2)] as number) * 100) / 100, runs, ...(note ? { note } : {}) };
}

const { svc, local } = await setup();
const pick = (i: number): MediaPost => ({ id: `p${30_000 + i}`, title: `New ${i}`, hasVideo: true, cover: 'https://aa.test/x.jpg', durationSec: 300, height: 1080, groups: [{ kind: 'genre', id: 'g1', name: 'Beach' }, { kind: 'person', id: 'a1', name: PEOPLE[1] as string }] });

// First touch (file read + parse) is one-time per launch; everything after is the steady state.
await time('taste.firstLoad (likedCount)', 1, () => svc.liked(0, 0));
await time('likedHas (60 tiles)', 9, (i) => svc.likedHas(Array.from({ length: 60 }, (_, k) => `aa|p${i * 60 + k}`)));
await time('likedHas (2000 keys)', 5, () => svc.likedHas(Array.from({ length: 2000 }, (_, k) => `bb|p${k}`)));
await time('liked page (Liked grid, 60)', 9, (i) => svc.liked(i * 60, 60));
await time('forYou (Home row, 2000 pool)', 5, () => svc.forYou('all', 24));
const leanItems = Array.from({ length: 200 }, (_, i) => ({ sourceId: SOURCES[i % 3], post: tastePost(40_000 + i, false) }));
await time('tasteLean (Watch batch, 200)', 5, () => svc.tasteLean(leanItems));
await time('tasteSummary (Your Taste)', 5, () => svc.tasteSummary());
let w0 = local.writes.length;
await time('like toggle', 9, (i) => svc.like('aa', pick(i), true));
const likeWrites = local.writes.slice(w0);
w0 = local.writes.length;
await time('skip signal (Watch swipe)', 9, (i) => svc.tasteSignalFromUi('skip', 'bb', pick(100 + i)));
const skipWrites = local.writes.slice(w0);
w0 = local.writes.length;
await time('save toggle (Saved 5000)', 9, (i) => svc.save('cc', pick(200 + i), true));
const saveWrites = local.writes.slice(w0);
await time('savedHas (60 tiles)', 9, (i) => svc.savedHas(Array.from({ length: 60 }, (_, k) => `aa|s${i * 60 + k}`)));
await time('saved page (60)', 9, (i) => svc.saved({ offset: i * 60, limit: 60 }));

w0 = local.writes.length;
await time('flush (app to background)', 1, () => svc.flush());
const flushWrites = local.writes.slice(w0);
await time('genres (3 × 15,000, first build)', 1, () => svc.genres(true));
await time('genres (reopen, unchanged)', 5, () => svc.genres(false, { compact: true }));
await time('genres (rebuild after a merge)', 3, async (i) => {
  await svc.genreMerge(`tag${i + 10}`, 'cosplay');
  return svc.genres(false, { compact: true });
});
await time('latest page (500 posts, filtered)', 3, (i) => svc.latest('aa', i + 2, 'all'));

// The For You sort over a 3,000-post buffer (the scorer is built once per taste version, then memoized per item).
const buf = Array.from({ length: 3000 }, (_, i) => ({ ...(tastePost(50_000 + i, true) as unknown as MediaPost), sourceId: SOURCES[i % 3] as string }));
const scorer = await (svc as unknown as { tasteScorer(): Promise<(x: unknown) => number | undefined> }).tasteScorer();
await time('For You sort (3000 buffer)', 3, () => sortPosts([...buf] as never, 'foryou', scorer as never));

out['flush (app to background)'] = { ...(out['flush (app to background)'] as { ms: number; runs: number }), note: `${flushWrites.length} writes, ${Math.round(flushWrites.reduce((a, b) => a + b.bytes, 0) / 1024)} KB` };
// ---- Manhwa: a 300-series library, 3,000-chapter series, 200 chapters read in each -------------------------------
const MANGA_SRC = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'bench.js', name: 'Bench', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
  async popular() { return { items: [], hasNext: false }; }, async latest() { return { items: [], hasNext: false }; },
  async search(q) { return { items: [], hasNext: false }; }, async details(key) { return { key, title: 'Series ' + key, genres: [], status: 'ongoing' }; },
  async chapters(key) { return Array.from({ length: 3000 }, (_, i) => ({ key: key + '/c' + (3000 - i), name: 'Chapter ' + (3000 - i), number: 3000 - i, date: ${NOW} - i * 86400000 })); },
  async pages() { return []; } }; } };`;
const mLocal = memStore();
const mSynced = memStore();
const manga = new MangaService({
  local: mLocal,
  synced: mSynced,
  loadLib: () => Promise.resolve(mangaLib as never),
  get: (url: string) => Promise.reject(new Error(`no network: ${url}`)),
  getBytes: (req: { url: string }) => Promise.reject(new Error(`no network: ${req.url}`)),
  pickFile: () => Promise.resolve(null),
  readAbsolute: () => null,
  readAbsoluteBase64: () => null,
  confirm: () => Promise.resolve(true),
  log: () => undefined,
  now: () => NOW,
  timer,
});
await manga.add({ code: MANGA_SRC }, { silent: true });
{
  const lib = { schemaVersion: 1, categories: [], entries: {} as Record<string, unknown> };
  const known = { schemaVersion: 1, series: {} as Record<string, string[]> };
  const prog = { schemaVersion: 1, series: {} as Record<string, unknown> };
  for (let s = 0; s < 300; s++) {
    const key = `s${s}`;
    const ref = `bench.js\u0001${key}`;
    lib.entries[ref] = { sourceId: 'bench.js', key, title: `Series ${s}`, cover: `https://manga.test/c/${s}.jpg`, addedAt: NOW - s * 1000, categories: [], chapterCount: 3000, unread: 2800 };
    known.series[ref] = Array.from({ length: 3000 }, (_, i) => `${key}/c${3000 - i}`);
    const chapters: Record<string, unknown> = {};
    for (let i = 1; i <= 200; i++) chapters[`${key}/c${i}`] = { read: true, page: 0, at: NOW - i * 1000, number: i };
    prog.series[ref] = { chapters, lastChapterKey: `${key}/c200` };
  }
  mSynced.files.set('manga/library.json', JSON.stringify(lib));
  mLocal.files.set('manga/known.json', JSON.stringify(known));
  mSynced.files.set('manga/progress.json', JSON.stringify(prog));
}
await manga.libraryGet();
const allWrites = (): { path: string; bytes: number }[] => [...mLocal.writes, ...mSynced.writes];
let m0 = allWrites().length;
await time('manhwa: open series (3000 ch, library)', 5, (i) => manga.chapters('bench.js', { key: `s${i}`, title: `Series ${i}` }));
const openWrites = allWrites().slice(m0);
m0 = allWrites().length;
await time('manhwa: reader saves progress', 9, (i) => manga.progressSet({ sourceId: 'bench.js', key: 's1', chapter: { key: `s1/c${201 + i}`, number: 201 + i }, page: 3, pages: 40 }));
const progWrites = allWrites().slice(m0);
m0 = allWrites().length;
await time('manhwa: flush (app to background)', 1, () => (manga as unknown as { flush?: () => Promise<void> }).flush?.());
const mFlushWrites = allWrites().slice(m0);
await new Promise((r) => setTimeout(r, 50));
out['manhwa: open series (3000 ch, library)'] = { ...(out['manhwa: open series (3000 ch, library)'] as { ms: number; runs: number }), note: `${openWrites.length} writes, ${Math.round(openWrites.reduce((a, b) => a + b.bytes, 0) / 1024)} KB` };
out['manhwa: flush (app to background)'] = { ...(out['manhwa: flush (app to background)'] as { ms: number; runs: number }), note: `${mFlushWrites.length} writes, ${Math.round(mFlushWrites.reduce((a, b) => a + b.bytes, 0) / 1024)} KB` };
out['manhwa: reader saves progress'] = { ...(out['manhwa: reader saves progress'] as { ms: number; runs: number }), note: `${progWrites.length} writes, ${Math.round(progWrites.reduce((a, b) => a + b.bytes, 0) / 1024)} KB` };

const bytes = (w: { bytes: number }[]): string => `${w.length} writes, ${Math.round(w.reduce((a, b) => a + b.bytes, 0) / Math.max(1, w.length) / 1024)} KB each`;
out['like toggle'] = { ...(out['like toggle'] as { ms: number; runs: number }), note: bytes(likeWrites) };
out['skip signal (Watch swipe)'] = { ...(out['skip signal (Watch swipe)'] as { ms: number; runs: number }), note: bytes(skipWrites) };
out['save toggle (Saved 5000)'] = { ...(out['save toggle (Saved 5000)'] as { ms: number; runs: number }), note: bytes(saveWrites) };
console.log(JSON.stringify({ jitless: process.execArgv.includes('--jitless'), cases: out }));
