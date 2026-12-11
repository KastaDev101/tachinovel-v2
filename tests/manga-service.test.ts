/**
 * MangaService end to end in Node: an Aidoku package and a JS adapter installed, browsed, read and tracked against
 * the FAKE site (tests/helpers/aidoku-demo-source.ts), with library, progress, history and updates in memory stores.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { MangaService, mangaWireError, newestFirst, type MangaServiceDeps } from '../src/core/manga/service.ts';
import { ResultCache } from '../src/core/net/result-cache.ts';
import { Prefetcher } from '../src/core/net/prefetch.ts';
import { DEMO_FILTERS, DEMO_SOURCE_JSON, demoAix, demoSourceWasm, fakeSite, makeZip } from './helpers/aidoku-demo-source.ts';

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
    readBase64: (p) => Promise.resolve(files.get(`b64:${p}`) ?? null),
    writeBase64: (p, t) => {
      files.set(`b64:${p}`, t);
      return Promise.resolve();
    },
    exists: (p) => files.has(p) || files.has(`b64:${p}`),
    remove: (p) => {
      files.delete(p);
      files.delete(`b64:${p}`);
    },
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const JS_SOURCE = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'test.js', name: 'JS Demo', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false, browser: 'pages',
  async popular(page) { const r = await ctx.http.get('https://manga.test/list/popular?page=' + page); const $ = ctx.html.load(r.text);
    return { items: $('.manga').toArray().map((e) => ({ key: $(e).attr('data-key'), title: $(e).attr('data-title') })), hasNext: false }; },
  async latest() { if (!ctx.cookie('https://manga.test/', 'session')) throw new Error('NEEDS_BROWSER: https://manga.test/latest');
    return { items: [{ key: 'gated', title: 'Behind the session' }], hasNext: false }; },
  async search(q) { return { items: [{ key: q, title: q }], hasNext: false }; },
  async details(key) { return { key, title: 'JS ' + key, genres: [], status: 'ongoing' }; },
  async chapters() { return [{ key: 'j1', name: 'One', number: 1 }, { key: 'web', name: 'Reader only', number: 2 }]; },
  async pages(ch) { if (ch === 'web') throw new Error('NEEDS_BROWSER: https://manga.test/read/web');
    return [{ url: 'https://manga.test/broken/j1.jpg', fallback: 'https://manga.test/thumb/j1.jpg' }]; },
}; } };`;

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');

function setup(opts: { local?: ReturnType<typeof store>; synced?: ReturnType<typeof store>; bundled?: Record<string, string>; warmPasses?: boolean; net?: MangaServiceDeps['net'] } = {}) {
  const site = fakeSite();
  const local = opts.local ?? store();
  const synced = opts.synced ?? store();
  const bundled = opts.bundled;
  let now = Date.UTC(2026, 11, 10, 12);
  const cookies = new Map<string, string>();
  const warmed: string[] = [];
  const checks: string[] = [];
  const gets: string[] = [];
  const deps: MangaServiceDeps = {
    local,
    synced,
    loadLib: () => Promise.resolve(lib),
    get: (url) => {
      gets.push(url);
      const r = site.get(url);
      return Promise.resolve({ status: r.status, url, text: r.body, headers: {} });
    },
    getBytes: (req) => {
      gets.push(req.url);
      if (req.url.includes('/broken/')) return Promise.resolve({ status: 404, url: req.url, headers: { 'content-type': 'text/html' }, base64: b64('<html>gone</html>') });
      if (/\.(jpg|webp)$/.test(req.url)) return Promise.resolve({ status: 200, url: req.url, headers: { 'content-type': 'image/jpeg' }, base64: b64('JPEG') });
      const r = site.get(req.url);
      return Promise.resolve({ status: r.status, url: req.url, headers: { 'content-type': 'text/html' }, base64: b64(r.body) });
    },
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => now,
    cookie: (_u, n) => cookies.get(n) ?? '',
    warmBrowser: (url) => {
      warmed.push(url);
      if (opts.warmPasses) cookies.set('session', '1');
      return Promise.resolve();
    },
    solveChallenge: (url) => {
      checks.push(url);
      cookies.set('session', '1');
      return Promise.resolve(true);
    },
    ...(bundled ? { readBundled: (rel: string) => bundled[rel] ?? null } : {}),
    ...(opts.net ? { net: opts.net } : {}),
  };
  const svc = new MangaService(deps);
  return { svc, site, local, synced, warmed, checks, gets, tick: (ms: number) => (now += ms) };
}

const tower = { key: 'moon-tower', title: 'Moon Tower' };

describe('MangaService parsed-result cache + idle prefetch', () => {
  it('a revisit and a prefetched series cost no site request', async () => {
    const timers = { set: (ms: number, cb: () => void) => setTimeout(cb, ms) as unknown as number, clear: (id: number) => clearTimeout(id) };
    const net = { results: new ResultCache({ now: () => Date.now() }), prefetch: new Prefetcher(() => Date.now(), timers) };
    const { svc, gets } = setup({ net });
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.list({ sourceId: 'test.demo', listing: 'popular' });
    const n = gets.length;
    expect((await svc.list({ sourceId: 'test.demo', listing: 'popular' })).entries).toHaveLength(3);
    expect(gets.length).toBe(n);
    // The tile on screen, prefetched as ONE job (details + chapter list): opening it afterwards reads nothing from the site.
    expect((await svc.prefetch({ sourceId: 'test.demo', kind: 'series', items: [tower] })).queued).toBe(1);
    expect(net.prefetch.waiting() + net.prefetch.stats.run).toBeLessThanOrEqual(1);
    for (let i = 0; i < 40 && net.prefetch.waiting() > 0; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 100));
    const m = gets.length;
    expect(m).toBeGreaterThan(n);
    await svc.details('test.demo', tower);
    await svc.chapters('test.demo', tower);
    expect(gets.length).toBe(m);
    // Already fresh: nothing queued.
    expect((await svc.prefetch({ sourceId: 'test.demo', kind: 'series', items: [tower] })).queued).toBe(0);
  });
});

describe('MangaService', () => {
  it('installs an Aidoku package and a JS adapter; lists, removes', async () => {
    const { svc, local } = setup();
    const a = await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    expect(a).toMatchObject({ id: 'test.demo', kind: 'aidoku', version: '3' });
    const j = await svc.add({ code: JS_SOURCE });
    expect(j).toMatchObject({ id: 'test.js', kind: 'js' });
    expect((await svc.sources()).map((s) => s.id)).toEqual(['test.demo', 'test.js']);
    expect(local.exists('manga/sources/test.demo.aix')).toBe(true);
    expect(await svc.remove('test.js')).toEqual({ removed: true });
    expect((await svc.sources()).map((s) => s.id)).toEqual(['test.demo']);
  });

  it('a fresh service rebuilds sources from storage', async () => {
    const { svc, local, synced } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    const again = setup({ local, synced }).svc;
    const r = await again.list({ sourceId: 'test.demo', listing: 'popular' });
    expect(r.entries).toHaveLength(3);
  });

  it('browse, search, details, chapters, pages and images through manga.* calls', async () => {
    const { svc } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.add({ code: JS_SOURCE });
    expect((await svc.list({ sourceId: 'test.demo' })).entries.map((e) => e.key)).toEqual(['pop-1', 'pop-2', 'pop-3']);
    expect((await svc.list({ sourceId: 'test.demo', query: 'moon' })).entries).toHaveLength(2);
    expect((await svc.list({ sourceId: 'test.js', listing: 'popular' })).entries.map((e) => e.title)).toEqual(['Popular One', 'Popular Two', 'Popular Three']);
    const d = await svc.details('test.demo', tower);
    expect(d).toMatchObject({ title: 'Moon Tower', inLibrary: false, viewer: 'webtoon' });
    const chapters = await svc.chapters('test.demo', tower);
    expect(chapters.map((c) => [c.key, c.read])).toEqual([
      ['c3', false],
      ['c2', false],
      ['c1', false],
    ]);
    await expect(svc.pages('test.demo', tower, chapters[1])).rejects.toThrow(/locked/);
    const pages = await svc.pages('test.demo', tower, chapters[0]);
    expect(pages).toHaveLength(2);
    expect(await svc.image('test.demo', pages[0]?.url)).toEqual({ dataUrl: `data:image/jpeg;base64,${b64('JPEG')}` });
    await expect(svc.list({ sourceId: 'nope' })).rejects.toThrow(/not installed/);
  });

  it('library, categories, progress, history and unread counts', async () => {
    const { svc, synced, tick } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    const entry = await svc.libraryAdd('test.demo', { ...tower, cover: 'https://manga.test/c.webp' }, ['Reading']);
    expect(entry).toMatchObject({ sourceId: 'test.demo', key: 'moon-tower', categories: ['Reading'] });
    const chapters = await svc.chapters('test.demo', tower);
    let lib = await svc.libraryGet();
    expect(lib.categories).toEqual(['Reading']);
    // c2 is locked (paid): counted as a chapter, never as unread.
    expect(lib.entries[0]).toMatchObject({ chapterCount: 3, unread: 2, latestChapterAt: Date.UTC(2026, 11, 1) });
    tick(1000);
    const p = await svc.progressSet({ sourceId: 'test.demo', key: 'moon-tower', chapter: chapters[2]!, page: 9, pages: 10 });
    expect(p.read).toBe(true);
    await svc.progressSet({ sourceId: 'test.demo', key: 'moon-tower', chapter: chapters[0]!, page: 3, pages: 10 });
    lib = await svc.libraryGet();
    expect(lib.entries[0]?.unread).toBe(1);
    const again = await svc.chapters('test.demo', tower);
    expect(again.find((c) => c.key === 'c1')?.read).toBe(true);
    expect(again.find((c) => c.key === 'c3')).toMatchObject({ read: false, page: 3, pages: 10 });
    expect((await svc.progressMark('test.demo', 'moon-tower', [chapters[0], chapters[1]], true)).changed).toBe(2);
    expect((await svc.libraryGet()).entries[0]?.unread).toBe(0);
    const hist = await svc.historyList();
    expect(hist).toHaveLength(1);
    // pages: History shows "Page 4 of 10" (and Finished on the last page).
    expect(hist[0]).toMatchObject({ key: 'moon-tower', chapterKey: 'c3', page: 3, pages: 10, cover: 'https://manga.test/c.webp' });
    await svc.setCategory('test.demo', 'moon-tower', ['Done', 'Default']);
    expect((await svc.libraryGet()).entries[0]?.categories).toEqual(['Done']);
    expect((await svc.setCategories(['Done'])).categories).toEqual(['Done']);
    expect(await svc.historyRemove({ all: true })).toEqual({ removed: 1 });
    expect(await svc.libraryRemove('test.demo', 'moon-tower')).toEqual({ removed: true });
    // Writes land in the synced store (iCloud on the phone).
    await new Promise((r) => setTimeout(r, 0));
    expect([...synced.files.keys()].sort()).toEqual(['manga/history.json', 'manga/library.json', 'manga/progress.json']);
  });

  it('updates: new chapters on the site become update rows, but never on the first look', async () => {
    const { svc, site } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.libraryAdd('test.demo', tower);
    expect(await svc.checkUpdates()).toEqual({ checked: 1, newChapters: 0, failed: 0 });
    expect(await svc.updatesList()).toEqual([]);
    const page = site.pages.get('/manga/moon-tower') ?? '';
    site.pages.set('/manga/moon-tower', page.replace('<ul>', '<ul><li class="chapter" data-key="c4" data-date="2026-12-09">Chapter 4</li>'));
    expect(await svc.checkUpdates()).toEqual({ checked: 1, newChapters: 1, failed: 0 });
    const ups = await svc.updatesList();
    expect(ups).toHaveLength(1);
    expect(ups[0]).toMatchObject({ sourceId: 'test.demo', key: 'moon-tower', chapterKey: 'c4', chapterNumber: 4, date: Date.UTC(2026, 11, 9) });
    expect((await svc.libraryGet()).entries[0]).toMatchObject({ chapterCount: 4, unread: 3 });
  });

  it('updates list carries the read state of each found chapter, so New Chapters drops a series once it is read (wiring audit)', async () => {
    const { svc, site } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.libraryAdd('test.demo', tower);
    await svc.checkUpdates();
    const page = site.pages.get('/manga/moon-tower') ?? '';
    site.pages.set('/manga/moon-tower', page.replace('<ul>', '<ul><li class="chapter" data-key="c4" data-date="2026-12-09">Chapter 4</li>'));
    await svc.checkUpdates();
    expect((await svc.updatesList())[0]?.read).toBeUndefined();
    const c4 = (await svc.chapters('test.demo', tower)).find((c) => c.key === 'c4');
    await svc.progressMark('test.demo', 'moon-tower', [c4], true);
    expect((await svc.updatesList())[0]).toMatchObject({ chapterKey: 'c4', read: true });
  });

  it('the update check reads a series status about weekly: a finished series lands under Completed and Only Ongoing skips it (wiring audit)', async () => {
    const { svc, site, tick } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.libraryAdd('test.demo', tower);
    await svc.checkUpdates();
    expect((await svc.libraryGet()).entries[0]?.status).toBe('ongoing');
    const page = site.pages.get('/manga/moon-tower') ?? '';
    site.pages.set('/manga/moon-tower', page.replace('<h1>', '<span class="completed"></span><h1>'));
    await svc.checkUpdates();
    // Within the week: not read again.
    expect((await svc.libraryGet()).entries[0]?.status).toBe('ongoing');
    tick(8 * 86_400_000);
    await svc.checkUpdates();
    expect((await svc.libraryGet()).entries[0]?.status).toBe('completed');
    expect((await svc.updateUnits({ ongoingOnly: true })).length).toBe(0);
  });

  it('remove: its update rows go; Undo (re-add soon after) brings the entry back as it was (wiring audit)', async () => {
    const { svc, site, tick } = setup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.libraryAdd('test.demo', tower, ['Reading']);
    await svc.checkUpdates();
    const page = site.pages.get('/manga/moon-tower') ?? '';
    site.pages.set('/manga/moon-tower', page.replace('<ul>', '<ul><li class="chapter" data-key="c4" data-date="2026-12-09">Chapter 4</li>'));
    await svc.checkUpdates();
    const before = (await svc.libraryGet()).entries[0];
    expect(await svc.updatesList()).toHaveLength(1);
    tick(60_000);
    await svc.libraryRemove('test.demo', 'moon-tower');
    expect(await svc.updatesList()).toEqual([]);
    tick(5_000);
    const back = await svc.libraryAdd('test.demo', tower, ['Reading']);
    expect(back).toMatchObject({ addedAt: before?.addedAt, chapterCount: 4, unread: 3, categories: ['Reading'] });
    // Its known chapters came back too: the next check finds nothing new (no flood of rows).
    expect(await svc.checkUpdates()).toMatchObject({ newChapters: 0 });
    // Long after a removal, adding it again is a new entry.
    await svc.libraryRemove('test.demo', 'moon-tower');
    tick(10 * 60_000);
    expect((await svc.libraryAdd('test.demo', tower)).addedAt).toBeGreaterThan(before?.addedAt ?? 0);
  });

  it('NEEDS_BROWSER: the hidden web view warms the session and the call is retried', async () => {
    const { svc, warmed } = setup({ warmPasses: true });
    await svc.add({ code: JS_SOURCE });
    expect((await svc.list({ sourceId: 'test.js', listing: 'latest' })).entries.map((e) => e.key)).toEqual(['gated']);
    expect(warmed).toEqual(['https://manga.test/latest']);
  });

  it('NEEDS_BROWSER that a person must pass: CLOUDFLARE bot-check, then manga.verify opens that page and the retry works', async () => {
    const { svc, warmed, checks } = setup();
    await svc.add({ code: JS_SOURCE });
    const err = await svc.list({ sourceId: 'test.js', listing: 'latest' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'CLOUDFLARE', reason: 'bot-check' });
    expect(warmed).toHaveLength(1);
    expect(await svc.verify('test.js')).toEqual({ passed: true });
    expect(checks).toEqual(['https://manga.test/latest']);
    expect((await svc.list({ sourceId: 'test.js', listing: 'latest' })).entries).toHaveLength(1);
  });

  it('reader-only chapters come back as one web page; images fall back to the second copy', async () => {
    const { svc } = setup();
    await svc.add({ code: JS_SOURCE });
    const m = { key: 'k', title: 'K' };
    // The adapter lists oldest first (1, 2): the list comes back newest first.
    const chapters = await svc.chapters('test.js', m);
    expect(chapters.map((c) => c.key)).toEqual(['web', 'j1']);
    chapters.reverse();
    expect(await svc.pages('test.js', m, chapters[1])).toEqual([{ index: 0, web: 'https://manga.test/read/web' }]);
    const [page] = await svc.pages('test.js', m, chapters[0]);
    expect(page).toMatchObject({ url: 'https://manga.test/broken/j1.jpg', fallback: 'https://manga.test/thumb/j1.jpg' });
    await expect(svc.image('test.js', page?.url)).rejects.toThrow(/404/);
    expect(await svc.image('test.js', page?.url, undefined, page?.fallback)).toEqual({ dataUrl: `data:image/jpeg;base64,${b64('JPEG')}` });
  });

  it('engine errors map onto the bridge vocabulary', () => {
    const lockedErr = mangaWireError(Object.assign(new Error('x'), { name: 'MangaSourceError', kind: 'LOGIN' }));
    expect(lockedErr).toMatchObject({ code: 'LOCKED', reason: 'needs-account' });
    expect(mangaWireError(Object.assign(new Error('x'), { code: 'UNSUPPORTED' }))).toMatchObject({ code: 'PLUGIN', reason: 'unsupported' });
    expect(mangaWireError(Object.assign(new Error('x'), { code: 'NOT_FOUND' }))).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('bundled sources install once per app file', async () => {
    const bundled: Record<string, string> = {
      'index.json': JSON.stringify(['demo.aix.b64', 'js-demo.js', '../evil.js']),
      'demo.aix.b64': Buffer.from(demoAix()).toString('base64'),
      'js-demo.js': JS_SOURCE,
    };
    const first = setup({ bundled });
    expect((await first.svc.sources()).map((s) => s.id).sort()).toEqual(['test.demo', 'test.js']);
    // The same app file on the next launch: nothing to install.
    const next = setup({ bundled, local: first.local });
    expect(await next.svc.syncBundled()).toBe(0);
    expect((await next.svc.sources()).map((s) => s.id).sort()).toEqual(['test.demo', 'test.js']);
  });

  it('a packed icon (icons.json) is marked in the list and sent once by manga.icons; others keep their own (audit M4)', async () => {
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAA=';
    const bundled: Record<string, string> = {
      'index.json': JSON.stringify(['demo.aix.b64', 'js-demo.js']),
      'demo.aix.b64': Buffer.from(demoAix()).toString('base64'),
      'js-demo.js': JS_SOURCE,
      'icons.json': JSON.stringify({ version: 1, icons: { 'test.js': icon, 'test.svg': 'data:image/svg+xml;base64,PHN2Zz4=' } }),
    };
    const { svc, local } = setup({ bundled });
    const list = await svc.sources();
    expect(list.find((s) => s.id === 'test.js')?.bundledIcon).toBe(true);
    expect(JSON.stringify(list)).not.toContain(icon); // every list reply stays small
    expect(list.find((s) => s.id === 'test.demo')?.bundledIcon).toBeUndefined();
    expect(svc.icons()).toEqual({ icons: { 'test.js': icon } }); // the SVG one is never packed
    // Only the answer carries it: the stored index stays small.
    expect(local.files.get('manga/sources/index.json')).not.toContain(JSON.stringify(icon));
    // No icons.json (or a broken one): no packed icon.
    expect((await setup({ bundled: { ...bundled, 'icons.json': '{nope' } }).svc.sources()).find((s) => s.id === 'test.js')?.bundledIcon).toBeUndefined();
  });

  it('a bundled source that failed is tried again next launch; one removed by hand stays removed; a damaged marker reinstalls', async () => {
    const bundled: Record<string, string> = {
      'index.json': JSON.stringify(['demo.aix.b64', 'js-demo.js']),
      'demo.aix.b64': Buffer.from(demoAix()).toString('base64'),
      'js-demo.js': JS_SOURCE,
    };
    const local = store();
    const write = local.writeText.bind(local);
    let failJs = true;
    local.writeText = (p, t) => (failJs && p === 'manga/sources/test.js.js' ? Promise.reject(new Error('disk full')) : write(p, t));
    const first = setup({ bundled, local });
    expect((await first.svc.sources()).map((s) => s.id)).toEqual(['test.demo']);
    expect(await first.svc.remove('test.demo')).toEqual({ removed: true });
    failJs = false;
    const next = setup({ bundled, local });
    expect(await next.svc.syncBundled()).toBe(1);
    expect((await next.svc.sources()).map((s) => s.id)).toEqual(['test.js']);
    expect(await setup({ bundled, local }).svc.syncBundled()).toBe(0);
    // A damaged marker (the old code's JSON.parse threw and failed the whole sync): install again.
    local.files.set('manga/bundled.json', '{not json');
    expect(await setup({ bundled, local }).svc.syncBundled()).toBe(2);
  });
});

describe('chapter order (wiring audit)', () => {
  it('an oldest-first list is turned newest first; newest-first, unnumbered and mixed lists stay as the source gave them', () => {
    const n = (...xs: (number | undefined)[]) => xs.map((x, i) => ({ key: `k${i}`, ...(x !== undefined ? { number: x } : {}) }));
    expect(newestFirst(n(1, 2, 3)).map((c) => c.number)).toEqual([3, 2, 1]);
    expect(newestFirst(n(3, 2, 1)).map((c) => c.number)).toEqual([3, 2, 1]);
    expect(newestFirst(n(undefined, undefined, 1)).map((c) => c.key)).toEqual(['k0', 'k1', 'k2']);
    expect(newestFirst(n(5)).map((c) => c.number)).toEqual([5]);
    // A notice numbered 0 on top of a newest-first list doesn't flip it.
    expect(newestFirst(n(0, 9, 8, 7, 6, 5, 4, 3, 2, 1)).map((c) => c.number)).toEqual([0, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  });
});

describe('MangaService: sources that leave the app file (owner parks them)', () => {
  const JS_TWO = JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'test.two', name: 'JS Two'");
  const USER_JS = JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'user.own', name: 'Added By Hand'");
  const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

  it('uninstalls a bundled source whose file left; user-added sources and the library series (with progress) stay', async () => {
    const bundled: Record<string, string> = { 'index.json': JSON.stringify(['js-demo.js', 'js-two.js']), 'js-demo.js': JS_SOURCE, 'js-two.js': JS_TWO };
    const first = setup({ bundled });
    expect((await first.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'test.two']);
    await first.svc.add({ code: USER_JS });
    await first.svc.libraryAdd('test.two', { key: 'k1', title: 'Parked Series' });
    await first.svc.progressSet({ sourceId: 'test.two', key: 'k1', chapter: { key: 'j1', number: 1 }, page: 4, pages: 10 });
    await flush();
    // The next app file no longer carries js-two.js.
    const next = setup({ bundled: { 'index.json': JSON.stringify(['js-demo.js']), 'js-demo.js': JS_SOURCE }, local: first.local, synced: first.synced });
    expect((await next.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'user.own']);
    expect(next.local.files.has('manga/sources/test.two.js')).toBe(false);
    const lib = await next.svc.libraryGet();
    expect(lib.entries.find((e) => e.sourceId === 'test.two')).toMatchObject({ key: 'k1', title: 'Parked Series' });
    expect((await next.svc.progressGet('test.two', 'k1')).chapters['j1']).toMatchObject({ page: 4 });
    // The launch after: nothing left to do, the user's own source is still there.
    const again = setup({ bundled: { 'index.json': JSON.stringify(['js-demo.js']), 'js-demo.js': JS_SOURCE }, local: first.local, synced: first.synced });
    expect(await again.svc.syncBundled()).toBe(0);
    expect((await again.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'user.own']);
  });

  it('keeps a bundled source the user replaced by hand when its file leaves', async () => {
    const bundled: Record<string, string> = { 'index.json': JSON.stringify(['js-demo.js', 'js-two.js']), 'js-demo.js': JS_SOURCE, 'js-two.js': JS_TWO };
    const first = setup({ bundled });
    await first.svc.sources();
    await first.svc.add({ code: JS_TWO.replace("version: '1.0'", "version: '2.0'") });
    const next = setup({ bundled: { 'index.json': JSON.stringify(['js-demo.js']), 'js-demo.js': JS_SOURCE }, local: first.local });
    expect((await next.svc.sources()).find((s) => s.id === 'test.two')?.version).toBe('2.0');
  });

  it('Aidoku packages too: a parked one is uninstalled (wrapped base64 compares by bytes); one replaced by hand stays (audit L2)', async () => {
    const b64 = Buffer.from(demoAix()).toString('base64');
    const wrapped = `${b64.replace(/.{76}/g, '$&\n')}\n`; // line breaks in the packed text, as some tools write it
    const parkedApp = { 'index.json': JSON.stringify(['js-demo.js']), 'js-demo.js': JS_SOURCE };
    const first = setup({ bundled: { 'index.json': JSON.stringify(['demo.aix.b64', 'js-demo.js']), 'demo.aix.b64': wrapped, 'js-demo.js': JS_SOURCE } });
    expect((await first.svc.sources()).map((s) => s.id).sort()).toEqual(['test.demo', 'test.js']);
    const next = setup({ bundled: parkedApp, local: first.local });
    expect((await next.svc.sources()).map((s) => s.id)).toEqual(['test.js']);
    // Replaced by hand with another package (same id): kept when the packed one leaves.
    const own = makeZip({
      'Payload/source.json': JSON.stringify(DEMO_SOURCE_JSON),
      'Payload/filters.json': JSON.stringify(DEMO_FILTERS),
      'Payload/main.wasm': demoSourceWasm(),
      'Payload/notes.txt': 'my own build',
    });
    const mine = setup({ bundled: { 'index.json': JSON.stringify(['demo.aix.b64', 'js-demo.js']), 'demo.aix.b64': b64, 'js-demo.js': JS_SOURCE } });
    await mine.svc.sources();
    await mine.svc.add({ aixBase64: Buffer.from(own).toString('base64') }, { silent: true });
    const later = setup({ bundled: parkedApp, local: mine.local });
    expect((await later.svc.sources()).map((s) => s.id).sort()).toEqual(['test.demo', 'test.js']);
  });

  it('an older marker (no ids): the parked file maps to its source by name; other sources stay', async () => {
    const local = store();
    const first = setup({ local });
    const parked = JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'msite99-manga', name: 'Parked'");
    await first.svc.add({ code: parked });
    await first.svc.add({ code: USER_JS });
    await first.svc.add({ code: JS_SOURCE });
    // What builds up to 415 wrote: a fingerprint and the file list only.
    local.files.set('manga/bundled.json', JSON.stringify({ fingerprint: 'old', at: 1, files: ['js-demo.js', 'msite99.js'] }));
    const next = setup({ local, bundled: { 'index.json': JSON.stringify(['js-demo.js']), 'js-demo.js': JS_SOURCE } });
    expect((await next.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'user.own']);
    expect(JSON.parse(local.files.get('manga/bundled.json') ?? '{}')).toMatchObject({ v: 2, ids: { 'js-demo.js': 'test.js' } });
  });

  it('an adapter marked trial passes trial / trialRank into the source info (Candidates); others carry neither', async () => {
    const { svc } = setup();
    await svc.add({ code: JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'msite97-manga', name: 'Cand', trial: true, trialRank: 3") });
    await svc.add({ code: JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'msite96-manga', name: 'NoRank', trial: true, trialRank: 'x'") });
    await svc.add({ code: JS_SOURCE });
    const list = await svc.sources();
    expect(list.find((s) => s.id === 'msite97-manga')).toMatchObject({ trial: true, trialRank: 3 });
    expect(list.find((s) => s.id === 'msite96-manga')).toMatchObject({ trial: true });
    expect(list.find((s) => s.id === 'msite96-manga')?.trialRank).toBeUndefined();
    expect(list.find((s) => s.id === 'test.js')?.trial).toBeUndefined();
  });

  it("an adapter's groups reach the source info (known names only); none = no field (General)", async () => {
    const { svc } = setup();
    await svc.add({ code: JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'msite95-manga', name: 'Rom', groups: ['romance', 'nope']") });
    await svc.add({ code: JS_SOURCE });
    const list = await svc.sources();
    expect(list.find((s) => s.id === 'msite95-manga')?.groups).toEqual(['romance']);
    expect(list.find((s) => s.id === 'test.js')?.groups).toBeUndefined();
  });

  it('retired.json: a source parked before the marker knew it is uninstalled once; a copy added by hand later stays', async () => {
    const local = store();
    const first = setup({ local });
    const parked = JS_SOURCE.replace("id: 'test.js', name: 'JS Demo'", "id: 'msite98-manga', name: 'Parked Early'");
    await first.svc.add({ code: parked });
    await first.svc.add({ code: USER_JS });
    await first.svc.add({ code: JS_SOURCE });
    await first.svc.libraryAdd('msite98-manga', { key: 'k9', title: 'Kept Series' });
    await flush();
    // Build 415 wrote a marker for an app file that already lacked msite98.js (it never lists it).
    local.files.set('manga/bundled.json', JSON.stringify({ fingerprint: 'same-app-file', at: 1, files: ['js-demo.js'] }));
    const app = { 'index.json': JSON.stringify(['js-demo.js']), 'retired.json': JSON.stringify(['msite98.js', '../bad.js']), 'js-demo.js': JS_SOURCE };
    const next = setup({ local, synced: first.synced, bundled: app });
    expect((await next.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'user.own']);
    expect((await next.svc.libraryGet()).entries.find((e) => e.sourceId === 'msite98-manga')).toMatchObject({ key: 'k9', title: 'Kept Series' });
    expect(JSON.parse(local.files.get('manga/bundled.json') ?? '{}')).toMatchObject({ v: 2, retired: ['msite98.js'] });
    // The owner adds it again by hand: the next launches (same or a new app file) leave it alone.
    const hand = setup({ local, synced: first.synced, bundled: app });
    await hand.svc.add({ code: parked });
    expect(await setup({ local, bundled: app }).svc.syncBundled()).toBe(0);
    const newer = { ...app, 'index.json': JSON.stringify(['js-demo.js', 'js-two.js']), 'js-two.js': JS_TWO };
    expect((await setup({ local, bundled: newer }).svc.sources()).map((s) => s.id).sort()).toEqual(['msite98-manga', 'test.js', 'test.two', 'user.own']);
  });

  it('an unreadable file that is still listed is not uninstalled', async () => {
    const bundled: Record<string, string> = { 'index.json': JSON.stringify(['js-demo.js', 'js-two.js']), 'js-demo.js': JS_SOURCE, 'js-two.js': JS_TWO };
    const first = setup({ bundled });
    await first.svc.sources();
    const next = setup({ bundled: { 'index.json': bundled['index.json'] ?? '', 'js-demo.js': JS_SOURCE }, local: first.local });
    expect((await next.svc.sources()).map((s) => s.id).sort()).toEqual(['test.js', 'test.two']);
  });
});
