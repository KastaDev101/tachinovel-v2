/**
 * Screen-off downloads, step 2 (owner 2026-12-13: "i just need it to work with the screen off"): the ERO, Manhwa and
 * Anime queues run in the core (src/core/downloads/core-runners.ts), the context native keeps alive with the screen off,
 * not in the web page iOS freezes there. Each queue is driven here with NO page at all: the BUILT core in the JSC-like
 * vm with a stand-in native downloader (tests/helpers/mock-transfers.ts), plus the shared runners on their own.
 *
 * Proven: every queue moves on to the next post / chapter / episode by itself after one finishes; the ERO line
 * survives a relaunch (its core file) and takes in an older page's localStorage line once; a step only the app on
 * screen can do (a site's page render / hidden browser) is refused in the background while downloads have work, and
 * the item waits without using a try, then goes when the app is back; older app builds (no `transfers`) keep the page
 * runners. Made-up adapters for made-up sites (*.test); nothing real is contacted.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createGalleryRunner, type GalleryTransfers } from '../src/core/media/download-runner.ts';
import type { DlItem } from '../src/core/media/download-queue.ts';
import { createForegroundGuard } from '../src/core/downloads/foreground.ts';
import { FOREGROUND_ONLY, FOREGROUND_ONLY_MESSAGE } from '../src/core/download-codes.ts';
import { buildAll } from '../tools/build.ts';
import { mockTransfers } from './helpers/mock-transfers.ts';
import { type CoreHarness, type Route, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
let www: string;

const MANGA = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'qa.manga', name: 'QA Manga', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
  async popular(page) { return { items: [{ key: 'a', title: 'A' }], hasNext: false }; },
  async latest(page) { return this.popular(page); },
  async search(q) { return this.popular(1); },
  async details(key) { return { key, title: 'T ' + key, genres: [], status: 'ongoing' }; },
  async chapters(key) { return [{ key: 'c3', name: 'Three', number: 3 }, { key: 'c2', name: 'Two', number: 2 }, { key: 'c1', name: 'One', number: 1 }]; },
  async pages(ch) { return [{ url: 'https://manga.test/p/' + ch + '-1.png' }, { url: 'https://manga.test/p/' + ch + '-2.png' }]; },
}; } };`;

const MEDIA = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return {
  id: 'qa-media', name: 'QA Media', site: 'https://media.test', version: '1.0',
  async latest(page) { return { items: [], hasNext: false }; },
  async search(q) { return this.latest(1); },
  async groups() { return { items: [], hasNext: false }; },
  async groupPosts() { return { items: [], hasNext: false }; },
  async post(id) { return { id, title: 'Post ' + id, photos: [{ url: 'https://media.test/i/' + id + '-1.jpg' }, { url: 'https://media.test/i/' + id + '-2.jpg' }], videos: [] }; },
  async resolveVideo() { return null; },
}; } };`;

const ANIME = `module.exports = { format: 'tachinovel-anime/1', create(ctx) { return {
  id: 'qa-anime', name: 'QA Anime', site: 'https://anime.test', version: '1.0', lang: 'en', adult: false,
  async home() { return []; },
  async catalogue() { return { items: [], hasNext: false }; },
  async search() { return { items: [], hasNext: false }; },
  async details(key) { return { key, title: { english: 'Show ' + key } }; },
  async episodes(key) { return [{ number: 1 }, { number: 2 }, { number: 3 }]; },
  async sources(key, ep) { return { number: ep, variants: [{ audio: 'sub', subs: 'none', provider: 'Main', servers: [{ name: 'A', streams: [{ url: 'https://cdn.anime.test/' + key + '/' + ep + '.m3u8', type: 'hls' }] }], subtitles: [] }] }; },
}; } };`;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const router = (req: { url: string }): Route | undefined => (/^https:\/\/manga\.test\/p\//.test(req.url) ? { bytes: PNG, headers: { 'content-type': 'image/png' } } : undefined);

async function until<T>(what: string, fn: () => Promise<T | null | undefined | false>, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

const post = (id: string) => ({ id, title: `Post ${id}`, hasVideo: false, photoCount: 2 });

beforeAll(async () => {
  www = path.join(root, '.cache', 'test-www-core-runners');
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
}, 180_000);

describe('the queues run in the core with no page attached (built core, stand-in native downloader)', () => {
  let h: CoreHarness;
  let m: ReturnType<typeof mockTransfers>;
  beforeAll(async () => {
    m = mockTransfers();
    h = startCoreInVm({ wwwDir: www, routes: {}, router, transfers: m.transfers, animeTransfers: m.animeTransfers });
    await h.call('manga.add', { code: MANGA });
    await h.call('media.add', { code: MEDIA });
    await h.call('anime.add', { code: ANIME });
  });
  afterAll(() => h?.dispose());

  it('says which queues run here', async () => {
    expect(await h.call('downloads.runner')).toMatchObject({ gallery: true, manga: true, anime: true });
  });

  it('Manhwa: three chapters queued, the core saves each and starts the next by itself', async () => {
    await h.call('manga.downloads.settings', { wifiOnly: false });
    const chapters = [1, 2, 3].map((n) => ({ key: `c${n}`, title: `Chapter ${n}`, number: n }));
    const r = await h.call<{ added: number }>('manga.downloads.add', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' }, chapters });
    expect(r.added).toBe(3);
    const done = await until('3 saved chapters', async () => {
      const s = await h.call<{ queue: unknown[]; series: { chapters: number }[] }>('manga.downloads.list');
      return s.queue.length === 0 && (s.series[0]?.chapters ?? 0) === 3 ? s : null;
    });
    expect(done.series[0]?.chapters).toBe(3);
    // Every chapter went to the native downloader first (named with its site's allowance), then fill took the rest.
    const mangaReqs = m.control.files.filter((f) => f.id.startsWith('mg-'));
    expect(mangaReqs).toHaveLength(3);
    expect(mangaReqs[0]).toMatchObject({ site: 'manga:qa.manga', cellular: true });
    // The keep-alive heard the queue move and stop.
    expect(h.downloadActivity).toContainEqual({ kind: 'manga', active: true });
    expect(h.downloadActivity.filter((x) => x.kind === 'manga').at(-1)).toEqual({ kind: 'manga', active: false });
    expect(h.downloadPulses.count).toBeGreaterThan(0);
  });

  it('Anime: three episodes, one at a time: each native finish starts the next', async () => {
    const r = await h.call<{ added: number }>('anime.downloads.add', { sourceId: 'qa-anime', key: 'show', name: 'Show', episodes: [{ number: 1 }, { number: 2 }, { number: 3 }] });
    expect(r.added).toBe(3);
    await until('3 saved episodes', async () => {
      const s = await h.call<{ items: { status: string }[] }>('anime.downloads.list');
      return s.items.length === 3 && s.items.every((x) => x.status === 'done');
    });
    expect(m.control.animeStarts.map((x) => x.url)).toEqual(['https://cdn.anime.test/show/1.m3u8', 'https://cdn.anime.test/show/2.m3u8', 'https://cdn.anime.test/show/3.m3u8']);
    expect(h.downloadActivity.filter((x) => x.kind === 'anime').at(-1)).toEqual({ kind: 'anime', active: false });
  });

  it('ERO: posts added in one call; three run at once, and each one that finishes lets the next one start', async () => {
    await h.call('media.dlq.wifi', { on: false });
    // The first three are held natively (a site's own limit is 3 at once): the fourth and fifth must wait for a lane.
    const held = new Set(['qa-media_p1', 'qa-media_p2', 'qa-media_p3']);
    m.control.onFiles = (req) => (held.has(req.id) ? 'hold' : undefined);
    const ids = ['p1', 'p2', 'p3', 'p4', 'p5'].map((x) => `qa-media_${x}`);
    const add = await h.call<{ statuses: string[] }>('media.dlq.add', { posts: ids.map((id) => ({ id, sourceId: 'qa-media', post: post(id.slice(9)) })) });
    expect(add.statuses).toEqual(['added', 'added', 'added', 'added', 'added']);
    const started = (): string[] => m.control.files.map((f) => f.id).filter((id) => id.startsWith('qa-media_p'));
    await until('three posts running natively', () => Promise.resolve(started().length === 3));
    await new Promise((r) => setTimeout(r, 300));
    expect(started()).toEqual(['qa-media_p1', 'qa-media_p2', 'qa-media_p3']);
    const before = await h.call<{ running: unknown[]; waiting: unknown[] }>('media.dlq.state');
    expect([before.running.length, before.waiting.length]).toEqual([3, 2]);
    // One finishes: the next one starts by itself (no page, no call).
    m.control.release('qa-media_p1');
    await until('p4 started after p1 finished', () => Promise.resolve(started().includes('qa-media_p4')));
    m.control.release('qa-media_p2');
    m.control.release('qa-media_p3');
    const listed = await until('5 posts in Downloads', async () => {
      const d = await h.call<{ id: string }[]>('media.downloads');
      return d.filter((x) => x.id.startsWith('qa-media_p')).length === 5 ? d : null;
    });
    expect(listed.map((x) => x.id).filter((id) => id.startsWith('qa-media_p')).sort()).toEqual(ids);
    expect(m.control.files.find((f) => f.id === 'qa-media_p1')?.files.map((f) => f.name)).toEqual(['p001.jpg', 'p002.jpg']);
    // Outcomes a sleeping page missed can be asked for.
    const settled = await h.call<Record<string, { ok: boolean }>>('media.dlq.settled', { ids: ['qa-media_p1', 'qa-media_p5'] });
    expect(settled['qa-media_p1']?.ok).toBe(true);
    expect(settled['qa-media_p5']?.ok).toBe(true);
    await until('the gallery queue idle', () => Promise.resolve(h.downloadActivity.filter((x) => x.kind === 'gallery').at(-1)?.active === false));
    m.control.onFiles = undefined;
  });

  it('ERO: an older page’s localStorage line is taken in once (the migration)', async () => {
    const items: Partial<DlItem>[] = [{ id: 'qa-media_old1', sourceId: 'qa-media', post: post('old1'), tries: 1, added: 5 }, { id: 'bad' }];
    expect(await h.call('media.dlq.import', { items, paused: false })).toEqual({ imported: 1 });
    expect(await h.call('media.dlq.import', { items, paused: false })).toEqual({ imported: 0 });
    await until('the old post downloaded', async () => (await h.call<{ id: string }[]>('media.downloads')).some((x) => x.id === 'qa-media_old1'));
  });
});

describe('older app builds and relaunches', () => {
  it('without `__native.transfers` the core runs nothing and the page keeps its runners', async () => {
    const h = startCoreInVm({ wwwDir: www, routes: {} });
    try {
      expect(await h.call('downloads.runner')).toMatchObject({ gallery: false, manga: false, anime: false });
      expect((await h.callRaw('media.dlq.state')).ok).toBe(false);
    } finally {
      h.dispose();
    }
  });

  it('the ERO line survives a relaunch: posts still waiting are downloaded by the next launch', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-dlq-'));
    try {
      const m1 = mockTransfers();
      m1.control.onFiles = () => 'hold';
      const a = startCoreInVm({ wwwDir: www, routes: {}, dataDir, transfers: m1.transfers, animeTransfers: m1.animeTransfers });
      await a.call('media.add', { code: MEDIA });
      await a.call('media.dlq.wifi', { on: false });
      await a.call('media.dlq.add', { posts: ['r1', 'r2'].map((id) => ({ id: `qa-media_${id}`, sourceId: 'qa-media', post: post(id) })) });
      await until('the line written', async () => ((await a.call<{ waiting: unknown[]; running: unknown[] }>('media.dlq.state')).running.length > 0 ? true : null));
      await new Promise((r) => setTimeout(r, 400)); // the queue file is written 250 ms after a change
      a.dispose();
      const m2 = mockTransfers();
      const b = startCoreInVm({ wwwDir: www, routes: {}, dataDir, transfers: m2.transfers, animeTransfers: m2.animeTransfers });
      try {
        // No call to the line: the core starts it a moment after launch by itself.
        await until('both posts downloaded after the relaunch', async () => ((await b.call<{ id: string }[]>('media.downloads')).length === 2 ? true : null));
        expect(m2.control.files.map((f) => f.id).sort()).toEqual(['qa-media_r1', 'qa-media_r2']);
      } finally {
        b.dispose();
      }
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('steps that need the app on screen wait for it (no try used)', () => {
  it('the guard refuses only in the background while downloads have work', async () => {
    let front = true;
    let busy = false;
    const g = createForegroundGuard({ inForeground: () => front, downloadsBusy: () => busy });
    const render = g.wrap((url: string) => Promise.resolve(`page ${url}`));
    await expect(render('a')).resolves.toBe('page a');
    front = false;
    await expect(render('b')).resolves.toBe('page b'); // background, but nothing downloading: the owner's own call
    busy = true;
    const mark = g.mark();
    await expect(render('c')).rejects.toMatchObject({ code: FOREGROUND_ONLY, message: FOREGROUND_ONLY_MESSAGE });
    expect(g.refusedSince(mark)).toBe(true);
    expect(g.refusedSince(g.mark())).toBe(false);
  });

  it('ERO: a post whose page needs the app waits without a try, then goes when the app is back', async () => {
    let front = false;
    const g = createForegroundGuard({ inForeground: () => front, downloadsBusy: () => true });
    const renderPost = g.wrap((id: string) => Promise.resolve({ id, title: 'T', photos: [{ url: `https://media.test/i/${id}.jpg` }], videos: [] }));
    const saved: Record<string, unknown>[] = [];
    let store: { items: DlItem[]; paused: boolean } | null = null;
    const transfers: GalleryTransfers = {
      files: (req) => Promise.resolve({ dir: '/d', files: req.files.map((f) => ({ name: f.name, path: `/d/${f.name}`, bytes: 10 })), skipped: [] }),
      cancel: () => Promise.resolve(true),
      status: () => Promise.resolve({ active: false, done: 0, total: 0, fraction: 0, files: [] }),
      active: () => Promise.resolve([]),
    };
    const r = createGalleryRunner({
      call: async <T,>(method: string, args?: Record<string, unknown>): Promise<T> => {
        if (method === 'media.sources') return [{ id: 's1' }] as T;
        if (method === 'media.post') return (await renderPost(String(args?.postId))) as T;
        if (method === 'media.downloadAdd') saved.push(args ?? {});
        if (method === 'media.downloads') return saved.map((x) => ({ id: x.id })) as T;
        return null as T;
      },
      transfers,
      store: { load: () => store, save: (p) => void (store = JSON.parse(JSON.stringify(p)) as typeof store) },
      wifiOnly: () => false,
      timers: { set: (ms, fn) => setTimeout(fn, ms), clear: (id) => clearTimeout(id as NodeJS.Timeout) },
      now: () => Date.now(),
      log: () => undefined,
      problem: () => undefined,
      foreground: g,
    });
    r.start();
    const res = r.add({ sourceId: 's1', post: post('x'), id: 's1_x' });
    await until('the post waiting for the app', () => Promise.resolve(r.queue.state().waiting.some((x) => x.id === 's1_x' && x.waitsForApp === true)));
    const waiting = r.queue.state().waiting.find((x) => x.id === 's1_x');
    expect(waiting?.tries).toBe(0);
    expect(saved).toHaveLength(0);
    front = true;
    r.queue.appInFront();
    await expect(res.done).resolves.toMatchObject({ skipped: 0 });
    expect(saved).toHaveLength(1);
    r.queue.stopAll();
  });
});
