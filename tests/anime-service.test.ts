/**
 * The Anime engine end to end in Node: the lazy bundle's createAnimeService (real cheerio + adapter sandbox) with the
 * FAKE site's adapter (tests/fixtures/anime-demo/demo-site.js) answered from memory, never a real site. Library,
 * progress, history, prefs and settings live in memory stores.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeEntry } from '../src/core/anime/contract.ts';
import { animeWireError } from '../src/core/anime/wire.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';

const ADAPTER = readFileSync(path.join(import.meta.dirname, 'fixtures', 'anime-demo', 'demo-site.js'), 'utf8');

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
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const SHOWS = Array.from({ length: 25 }, (_, i) => ({
  key: `show-${i}`,
  title: { english: `Show ${i}`, romaji: `Shou ${i}` },
  cover: i === 3 ? 'javascript:alert(1)' : `https://img.anime.test/c/${i}.jpg`,
  format: i % 5 === 0 ? 'MOVIE' : 'TV',
  status: i % 2 ? 'RELEASING' : 'FINISHED',
  year: 2020 + (i % 6),
  episodes: 12,
  ids: { mal: [1000 + i], anilist: String(2000 + i), imdb: 'tt0012345', junk: 5 },
  adult: i === 7,
  genres: i % 2 ? ['Action'] : ['Horror'],
}));

const SRT_AS_VTT = ['1', '00:00:01,000 --> 00:00:03,500', '{\\an8}Top line', '', '2', '00:00:04,000 --> 00:00:06,000', '<i>Hello</i> & <script>x</script>', ''].join('\n');

/** The fake site's routes. */
function fakeSite(log: string[]) {
  return (url: string): { status: number; text: string } => {
    log.push(url);
    const u = new URL(url);
    const json = (v: unknown): { status: number; text: string } => ({ status: 200, text: JSON.stringify(v) });
    if (u.host === 'api.aniskip.com') {
      return json({ found: true, results: [{ skipType: 'op', interval: { startTime: 85, endTime: 175 } }, { skipType: 'ed', interval: { startTime: 1300, endTime: 1390 } }, { skipType: 'op', interval: { startTime: 86, endTime: 176 } }] });
    }
    if (u.host !== 'anime.test') return { status: 404, text: '' };
    const p = u.pathname;
    if (p === '/home') return json({ shelves: [{ id: 'trend', name: 'Trending', items: SHOWS.slice(0, 8) }, { id: 'empty', name: 'Empty', items: [] }] });
    if (p === '/list') {
      const f = JSON.parse(u.searchParams.get('f') ?? '{}') as Record<string, unknown>;
      const q = (u.searchParams.get('q') ?? '').toLowerCase();
      let list = SHOWS.filter((s) => !q || s.title.english.toLowerCase().includes(q));
      if (Array.isArray(f['genres'])) list = list.filter((s) => (f['genres'] as string[]).every((g) => s.genres.includes(g)));
      if (f['adult'] === 'false') list = list.filter((s) => !s.adult);
      const start = Number(u.searchParams.get('cursor')) || 0;
      // A duplicate on every page and a broken row: the engine drops both.
      const items = [...list.slice(start, start + 10), list[start], { title: { english: 'no key' } }];
      return json({ items, hasNext: start + 10 < list.length, next: String(start + 10), echo: f });
    }
    if (p === '/recent') return json({ items: [{ key: 'show-1', title: { english: 'Show 1' }, episode: 3, at: 1_765_000_000, audio: 'sub' }, { key: 'not-in-lib', title: { english: 'X' }, episode: 1, at: 1_765_000_100 }] });
    const m = /^\/show\/([^/]+)(\/episodes(?:\/(\d+))?)?$/.exec(p);
    if (m) {
      const s = SHOWS.find((x) => x.key === m[1]) ?? { ...SHOWS[0], key: m[1] as string, title: { english: `Show ${m[1]}` } };
      if (!m[2]) return json({ ...s, description: 'A made-up show.', seasons: [{ key: s.key, title: s.title, number: 1 }, { key: 'x', title: {} }], recommendations: SHOWS.slice(1, 3) });
      if (!m[3])
        return json({
          items: [
            ...Array.from({ length: 12 }, (_, i) => ({ number: 12 - i, title: `Ep ${12 - i}`, image: `/still/${i}.jpg`, duration: 1440, filler: i === 2 })),
            { number: 3, title: 'dupe' },
            { title: 'no number' },
          ],
        });
      const ep = Number(m[3]);
      const subs = [{ url: 'https://cdn.anime.test/sub/en.vtt', lang: 'en', label: 'English', format: 'vtt' }];
      return json({
        number: ep,
        variants: [
          { audio: 'sub', subs: 'soft', provider: 'Rewrite', rewrite: { segmentOrigin: 'https://seg.anime.test', playlistQuery: { skip: '1' }, dropQuery: ['token'] }, servers: [{ name: 'R', streams: [{ url: 'https://r.anime.test/m.m3u8' }] }], subtitles: subs },
          {
            audio: 'sub',
            subs: 'soft',
            provider: 'Main',
            thumbnailsVtt: 'https://cdn.anime.test/thumbs.vtt',
            servers: [{ name: 'A', streams: [{ url: 'http://insecure.anime.test/x.m3u8' }, { url: 'https://cdn.anime.test/a.m3u8', type: 'hls', headers: { Referer: 'https://anime.test/', Cookie: 'secret', 'X-Evil': 'y', 'User-Agent': 'UA\r\nInjected: 1' } }] }],
            subtitles: [...subs, { url: 'ftp://bad/sub.vtt', label: 'bad' }],
          },
          { audio: 'dub', subs: 'none', provider: 'Main', servers: [{ name: 'A', streams: [{ url: 'https://cdn.anime.test/d.m3u8' }] }], subtitles: [] },
          { audio: 'dub', subs: 'soft', provider: 'Empty', servers: [{ name: 'A', streams: [] }], subtitles: [] },
        ],
        // Only show-0 gives skip times; the others fall back to AniSkip.
        skips: m[1] === 'show-0' ? [{ kind: 'intro', start: 60, end: 150 }, { kind: 'intro', start: 61, end: 149 }, { kind: 'outro', start: 1300, end: 1380 }, { kind: 'bogus', start: 1, end: 2 }] : [],
      });
    }
    if (u.host === 'anime.test' && p === '/watch/gated') return { status: 200, text: '<html></html>' };
    return { status: 404, text: '' };
  };
}

function setup(opts: { bundled?: Record<string, string>; local?: ReturnType<typeof store>; synced?: ReturnType<typeof store> } = {}) {
  const log: string[] = [];
  const site = fakeSite(log);
  const cookies = new Map<string, string>();
  const warmed: string[] = [];
  let now = Date.UTC(2026, 11, 10, 12);
  let inFlight = 0;
  let maxInFlight = 0;
  const local = opts.local ?? store();
  const synced = opts.synced ?? store();
  const svc = createAnimeService({
    local,
    synced,
    get: async (url, headers) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      const r = site(url);
      return { status: r.status, url, text: r.text, headers: { 'x-sent': JSON.stringify(headers) } };
    },
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => now,
    sha256Hex: (t) => String(t.length),
    cookie: (_u, n) => cookies.get(n) ?? '',
    warmBrowser: (url) => {
      warmed.push(url);
      cookies.set('session', 'ok');
      return Promise.resolve();
    },
    ...(opts.bundled ? { readBundled: (rel: string) => opts.bundled?.[rel] ?? null } : {}),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
  });
  return { svc, log, warmed, local, synced, tick: (ms: number) => (now += ms), maxInFlight: () => maxInFlight };
}

async function installed() {
  const t = setup();
  const info = await t.svc.add({ code: ADAPTER });
  return { ...t, info };
}

describe('anime sources', () => {
  it('installs an adapter, cleans its info, refuses a wrong format', async () => {
    const { svc, info } = await installed();
    expect(info).toMatchObject({ id: 'demo-site', name: 'Demo Site', kind: 'js', adult: true, can: { home: true, recent: true, schedule: true, findByIds: false } });
    expect(info?.imageHeaders).toEqual({ Referer: 'https://anime.test/' });
    expect(info?.filters.map((f) => f.id)).toEqual(['sort', 'genres', 'year', 'adult']);
    expect((await svc.sources()).map((s) => s.id)).toEqual(['demo-site']);
    await expect(svc.add({ code: "module.exports = { format: 'tachinovel-manga/1', create() { return {}; } };" })).rejects.toThrow(/not a TachiNovel anime source/);
    await expect(svc.add({ code: "module.exports = { format: 'tachinovel-anime/1', create() { return { id: 'Bad Id' }; } };" })).rejects.toThrow(/id must be/);
    expect(await svc.remove('demo-site')).toEqual({ removed: true });
    expect(await svc.sources()).toEqual([]);
  });

  it('installs the sources packed into the app file once per app file', async () => {
    const local = store();
    const bundled = { 'index.json': JSON.stringify(['demo-site.js', '../evil.js', 'missing.js']), 'demo-site.js': ADAPTER };
    const a = setup({ bundled, local });
    expect((await a.svc.sources()).map((s) => s.id)).toEqual(['demo-site']);
    const marker = local.files.get('anime/bundled.json');
    expect(marker).toBeTruthy();
    // Same app file, new launch: not installed again (the marker matches).
    local.files.delete('anime/sources/index.json');
    const b = setup({ bundled, local });
    expect(await b.svc.sources()).toEqual([]);
  });

  it('a packed source that leaves the app file is uninstalled; a user-added one and the library show (with progress) stay', async () => {
    const local = store();
    const synced = store();
    const a = setup({ bundled: { 'index.json': JSON.stringify(['demo-site.js']), 'demo-site.js': ADAPTER }, local, synced });
    expect((await a.svc.sources()).map((s) => s.id)).toEqual(['demo-site']);
    await a.svc.add({ code: ADAPTER.replace(/id: 'demo-site'/g, "id: 'own-site'") });
    await a.svc.libraryAdd('demo-site', { key: 'k', title: { english: 'Kept Show' }, ids: {}, status: 'FINISHED', episodes: 3 });
    await a.svc.progressSet({ sourceId: 'demo-site', key: 'k', episode: 1, position: 600, duration: 1440 });
    const b = setup({ bundled: { 'index.json': '[]', 'retired.json': JSON.stringify(['demo-site.js']) }, local, synced });
    expect((await b.svc.sources()).map((s) => s.id)).toEqual(['own-site']);
    expect((await b.svc.libraryGet()).entries.find((e) => e.sourceId === 'demo-site')).toMatchObject({ key: 'k', name: 'Kept Show' });
    expect((await b.svc.progressGet('demo-site', 'k')).episodes['1']?.position).toBe(600);
  });

  it('a packed icon (icons.json) is marked in the list and sent once by anime.icons, read once per launch (audit M4)', async () => {
    const icon = 'data:image/png;base64,iVBORw0KGgoAAAA=';
    let reads = 0;
    const bundled = { 'index.json': JSON.stringify(['demo-site.js']), 'demo-site.js': ADAPTER, 'icons.json': JSON.stringify({ version: 1, icons: { 'demo-site': icon } }) };
    const counted = new Proxy(bundled, { get: (t, k: string) => (k === 'icons.json' && (reads += 1), t[k as keyof typeof t]) });
    const { svc } = setup({ bundled: counted });
    const first = (await svc.sources())[0];
    expect(first?.bundledIcon).toBe(true);
    expect(JSON.stringify(first)).not.toContain('base64'); // the list stays small
    expect(svc.icons()).toEqual({ icons: { 'demo-site': icon } });
    await svc.sources();
    expect(reads).toBe(1);
    // Without a packed icon the source has none (the letter badge shows).
    const plain = await setup({ bundled: { 'index.json': bundled['index.json'], 'demo-site.js': ADAPTER } }).svc.sources();
    expect(plain[0]?.icon).toBeUndefined();
    expect(plain[0]?.bundledIcon).toBeUndefined();
  });

  it('a packed source that failed to install is tried again next launch; one removed by hand stays removed', async () => {
    const local = store();
    const write = local.writeText.bind(local);
    let failTwo = true;
    local.writeText = (p, t) => (failTwo && p === 'anime/sources/demo-two.js' ? Promise.reject(new Error('disk full')) : write(p, t));
    const bundled = { 'index.json': JSON.stringify(['demo-site.js', 'demo-two.js']), 'demo-site.js': ADAPTER, 'demo-two.js': ADAPTER.replace("id: 'demo-site'", "id: 'demo-two'") };
    const a = setup({ bundled, local });
    expect((await a.svc.sources()).map((s) => s.id)).toEqual(['demo-site']);
    expect(JSON.parse(local.files.get('anime/bundled.json') ?? '{}')).not.toHaveProperty('fingerprint');
    expect(await a.svc.remove('demo-site')).toEqual({ removed: true });
    failTwo = false;
    const b = setup({ bundled, local });
    expect(await b.svc.syncBundled()).toBe(1);
    expect((await b.svc.sources()).map((s) => s.id)).toEqual(['demo-two']);
    expect(JSON.parse(local.files.get('anime/bundled.json') ?? '{}')).toHaveProperty('fingerprint');
    const c = setup({ bundled, local });
    expect(await c.svc.syncBundled()).toBe(0);
  });

  it('a damaged packed-sources marker installs again', async () => {
    const local = store();
    local.files.set('anime/bundled.json', '{not json');
    const a = setup({ bundled: { 'index.json': JSON.stringify(['demo-site.js']), 'demo-site.js': ADAPTER }, local });
    expect(await a.svc.syncBundled()).toBe(1);
  });
});

describe('anime browse', () => {
  it('pages the catalogue by cursor, drops duplicates and broken rows, cleans URLs and ids', async () => {
    const { svc } = await installed();
    await svc.setSettings({ adult: false });
    const p1 = await svc.list({ sourceId: 'demo-site' });
    expect(p1.items).toHaveLength(10); // the site's page of 10 (adult hidden by the sent filter), duplicate and keyless row dropped
    expect(p1).toMatchObject({ hasNext: true, next: '10' });
    const s0 = p1.items[0] as AnimeEntry;
    expect(s0.ids).toEqual({ mal: 1000, anilist: 2000, imdb: 'tt0012345' });
    expect(p1.items.find((e) => e.key === 'show-3')?.cover).toBeUndefined();
    expect(p1.items.some((e) => e.key === 'show-7')).toBe(false);
    const p3 = await svc.list({ sourceId: 'demo-site', next: '20' });
    expect(p3.hasNext).toBe(false);
    expect(p3.next).toBeUndefined();
  });

  it('passes only declared filters, in their shape; adult titles only with the setting on', async () => {
    const { svc, log } = await installed();
    await svc.setSettings({ adult: false });
    await svc.list({ sourceId: 'demo-site', filters: { genres: ['Action'], year: [2026, 2021], nope: 'x', sort: 'score' } as never });
    const f = JSON.parse(new URL(log[log.length - 1] as string).searchParams.get('f') ?? '{}') as Record<string, unknown>;
    expect(f).toEqual({ sort: 'score', genres: ['Action'], year: [2021, 2026], adult: 'false' });
    await svc.setSettings({ adult: true });
    const p = await svc.list({ sourceId: 'demo-site' });
    expect(p.items.some((e) => e.key === 'show-7')).toBe(true);
  });

  it('search, home shelves (empty ones dropped)', async () => {
    const { svc } = await installed();
    expect((await svc.list({ sourceId: 'demo-site', query: 'show 2' })).items.map((e) => e.key)).toContain('show-2');
    const home = await svc.home('demo-site');
    expect(home.map((h) => h.id)).toEqual(['trend']);
  });

  it('paces requests to the adapter hint', async () => {
    const t = await installed();
    await Promise.all(Array.from({ length: 6 }, (_, i) => t.svc.list({ sourceId: 'demo-site', query: `q${i}` })));
    expect(t.maxInFlight()).toBeLessThanOrEqual(2);
  });
});

describe('anime series', () => {
  it('details, episodes sorted and de-duplicated with relative stills resolved away', async () => {
    const { svc } = await installed();
    const d = await svc.details('demo-site', 'show-1');
    expect(d).toMatchObject({ key: 'show-1', inLibrary: false, genres: ['Action'], description: 'A made-up show.' });
    expect(d.seasons).toHaveLength(1);
    expect(d.recommendations?.map((r) => r.key)).toEqual(['show-1', 'show-2']);
    const eps = await svc.episodes('demo-site', 'show-1');
    expect(eps.map((e) => e.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(eps[0]?.image).toBeUndefined(); // "/still/..." is not an http(s) URL
    expect(eps.find((e) => e.number === 10)?.filler).toBe(true);
    expect(eps.every((e) => e.watched === false)).toBe(true);
  });

  it('a takedown reads as removed; NEEDS_BROWSER loads the page once and retries; LOGIN asks for an account', async () => {
    const t = await installed();
    const removed = await t.svc.details('demo-site', 'gone').catch((e: unknown) => animeWireError(e));
    expect(removed).toMatchObject({ code: 'NOT_FOUND', reason: 'removed', retryable: false });
    const gated = await t.svc.details('demo-site', 'gated');
    expect(gated.key).toBe('gated');
    expect(t.warmed).toEqual(['https://anime.test/watch/gated']);
    const login = await t.svc.details('demo-site', 'members').catch((e: unknown) => animeWireError(e));
    expect(login).toMatchObject({ code: 'LOCKED', reason: 'needs-account' });
  });

  it('streams: https only, safe headers only, rewrite providers last, empty variants dropped, site skips cleaned', async () => {
    const { svc } = await installed();
    const s = await svc.streams({ sourceId: 'demo-site', key: 'show-0', episode: 2, mal: 1000 });
    expect(s.variants.map((v) => `${v.audio}/${v.provider}`)).toEqual(['sub/Main', 'dub/Main', 'sub/Rewrite']);
    const main = s.variants[0];
    expect(main?.servers[0]?.streams).toEqual([{ url: 'https://cdn.anime.test/a.m3u8', type: 'hls', headers: { Referer: 'https://anime.test/' } }]);
    expect(main?.subtitles.map((x) => x.url)).toEqual(['https://cdn.anime.test/sub/en.vtt']);
    expect(s.variants[2]?.rewrite).toEqual({ segmentOrigin: 'https://seg.anime.test', playlistQuery: { skip: '1' }, dropQuery: ['token'] });
    expect(s.skipsFrom).toBe('site');
    expect(s.skips).toEqual([
      { kind: 'intro', start: 60, end: 150 },
      { kind: 'outro', start: 1300, end: 1380 },
    ]);
  });

  it('AniSkip fills in skip times by MAL id when the site has none (once, cached)', async () => {
    const t = await installed();
    const s = await t.svc.streams({ sourceId: 'demo-site', key: 'show-1', episode: 3, mal: 1001, length: 1440 });
    expect(s.skipsFrom).toBe('aniskip');
    expect(s.skips).toEqual([
      { kind: 'intro', start: 85, end: 176 },
      { kind: 'outro', start: 1300, end: 1390 },
    ]);
    const calls = t.log.filter((u) => u.includes('aniskip')).length;
    await t.svc.streams({ sourceId: 'demo-site', key: 'show-1', episode: 3, mal: 1001, length: 1440 });
    expect(t.log.filter((u) => u.includes('aniskip')).length).toBe(calls);
    expect(t.log.find((u) => u.includes('aniskip'))).toContain('/1001/3?');
    // No MAL id: no skips, no AniSkip call.
    const none = await t.svc.streams({ sourceId: 'demo-site', key: 'show-2', episode: 1 });
    expect(none.skips).toEqual([]);
  });
});

describe('anime subtitles and thumbnails through the engine', () => {
  it('converts an SRT served as .vtt (with {\\an8} and HTML) into cues and clean WebVTT', async () => {
    const t = setup();
    await t.svc.add({ code: ADAPTER });
    // The fake CDN: answer the subtitle file.
    const svc = createAnimeService({
      local: store(),
      synced: store(),
      get: (url) => Promise.resolve({ status: 200, url, text: url.endsWith('.vtt') && url.includes('thumbs') ? 'WEBVTT\n\n00:00.000 --> 00:10.000\nsprite.jpg#xywh=0,0,160,90\n' : SRT_AS_VTT, headers: {} }),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => 0,
    });
    const r = await svc.subtitle('demo-site', 'https://cdn.anime.test/sub/en.vtt', { Referer: 'https://anime.test/' });
    expect(r.from).toBe('srt');
    expect(r.cues).toEqual([
      { start: 1, end: 3.5, text: 'Top line', line: 'top', align: 'center' },
      { start: 4, end: 6, text: '<i>Hello</i> &amp; x', line: 'bottom', align: 'center' },
    ]);
    expect(r.vtt.startsWith('WEBVTT')).toBe(true);
    expect(r.vtt).toContain('00:00:01.000 --> 00:00:03.500 line:5%');
    const thumbs = await svc.thumbnails('demo-site', 'https://cdn.anime.test/v/thumbs.vtt');
    expect(thumbs).toEqual([{ start: 0, end: 10, url: 'https://cdn.anime.test/v/sprite.jpg', x: 0, y: 0, w: 160, h: 90 }]);
    await expect(svc.subtitle('demo-site', 'http://cdn.anime.test/a.vtt')).rejects.toThrow(/https/);
  });
});

describe('anime library, progress, history', () => {
  const entry = (k: string): AnimeEntry => ({ key: k, title: { english: `Show ${k}` }, ids: { mal: 5 }, status: 'FINISHED', episodes: 3 });

  it('Undo of a remove (re-added within minutes) brings the show back as it was; later it is a new entry (wiring audit)', async () => {
    const t = await installed();
    const svc = t.svc;
    const first = await svc.libraryAdd('demo-site', entry('u'), 'paused');
    t.tick(60_000);
    await svc.progressSet({ sourceId: 'demo-site', key: 'u', episode: 1, position: 1430, duration: 1440 });
    const before = (await svc.libraryGet()).entries.find((e) => e.key === 'u');
    await svc.libraryRemove('demo-site', 'u');
    t.tick(3000);
    const back = await svc.libraryAdd('demo-site', { key: 'u', title: { english: 'Show u' }, ids: {} }, before?.list);
    expect(back).toMatchObject({ addedAt: first.addedAt, list: before?.list, watched: 1, lastWatchedAt: before?.lastWatchedAt });
    await svc.libraryRemove('demo-site', 'u');
    t.tick(10 * 60_000);
    expect((await svc.libraryAdd('demo-site', entry('u'))).addedAt).toBeGreaterThan(first.addedAt);
  });

  it('adds to Plan to Watch, moves to Watching on play, counts watched, moves on to the next episode, completes', async () => {
    const t = await installed();
    const svc = t.svc;
    const row = await svc.libraryAdd('demo-site', entry('a'));
    expect(row).toMatchObject({ list: 'planning', watched: 0, name: 'Show a' });
    // Halfway through episode 1.
    await svc.progressSet({ sourceId: 'demo-site', key: 'a', episode: 1, position: 600, duration: 1440 });
    let lib = (await svc.libraryGet()).entries[0];
    expect(lib).toMatchObject({ list: 'watching', watched: 0, nextEpisode: 1 });
    expect(lib?.nextProgress).toBeCloseTo(600 / 1440);
    // At the outro start (late in the episode): watched.
    t.tick(1000);
    const p = await svc.progressSet({ sourceId: 'demo-site', key: 'a', episode: 1, position: 1310, duration: 1440, outroStart: 1300 });
    expect(p.watched).toBe(true);
    lib = (await svc.libraryGet()).entries[0];
    expect(lib).toMatchObject({ watched: 1, nextEpisode: 2 });
    expect(lib?.nextProgress).toBeUndefined();
    await svc.progressMark('demo-site', 'a', [2, 3], true);
    lib = (await svc.libraryGet()).entries[0];
    expect(lib).toMatchObject({ watched: 3, list: 'completed' });
    expect(lib?.nextEpisode).toBeUndefined();
    // Unmark: back to an episode to watch.
    await svc.progressMark('demo-site', 'a', [3], false);
    expect((await svc.libraryGet()).entries[0]).toMatchObject({ watched: 2, nextEpisode: 3 });
  });

  it('an early "outro" is bad data and does not count as watched', async () => {
    const { svc } = await installed();
    const p = await svc.progressSet({ sourceId: 'demo-site', key: 'b', episode: 1, position: 300, duration: 1440, outroStart: 200 });
    expect(p.watched).toBe(false);
  });

  it('episode list carries watched marks and progress; history keeps one row per episode, newest first', async () => {
    const t = await installed();
    const svc = t.svc;
    await svc.progressSet({ sourceId: 'demo-site', key: 'show-1', episode: 2, position: 720, duration: 1440, name: 'Show 1', episodeTitle: 'Ep 2' });
    t.tick(10);
    await svc.progressSet({ sourceId: 'demo-site', key: 'show-1', episode: 1, position: 1400, duration: 1440, name: 'Show 1' });
    t.tick(10);
    await svc.progressSet({ sourceId: 'demo-site', key: 'show-1', episode: 2, position: 800, duration: 1440, name: 'Show 1' });
    const eps = await svc.episodes('demo-site', 'show-1');
    expect(eps.find((e) => e.number === 1)).toMatchObject({ watched: true, progress: 1 });
    expect(eps.find((e) => e.number === 2)).toMatchObject({ watched: false, position: 800 });
    const h = await svc.historyList();
    expect(h.map((x) => x.episode)).toEqual([2, 1]);
    expect(h[0]).toMatchObject({ name: 'Show 1', position: 800 });
    // History's trash button removes the one episode row it sits on (wiring audit 2026-12-11).
    expect(await svc.historyRemove({ sourceId: 'demo-site', key: 'show-1', episode: 1 })).toEqual({ removed: 1 });
    expect((await svc.historyList()).map((x) => x.episode)).toEqual([2]);
    expect(await svc.historyRemove({ sourceId: 'demo-site', key: 'show-1' })).toEqual({ removed: 1 });
    // Progress survives clearing history.
    expect((await svc.progressGet('demo-site', 'show-1')).episodes['2']?.position).toBe(800);
  });

  it('prefs remember sub/dub and subtitle language per series; settings are clamped', async () => {
    const { svc } = await installed();
    expect(await svc.prefsGet('demo-site', 'a')).toEqual({});
    expect(await svc.prefsSet('demo-site', 'a', { audio: 'dub', subLang: 'es', junk: 1 })).toEqual({ audio: 'dub', subLang: 'es' });
    expect(await svc.prefsSet('demo-site', 'a', { audio: 'nope' })).toEqual({ audio: 'dub', subLang: 'es' });
    const s0 = await svc.settings();
    // 18+ titles on by default (Settings › Anime › Show 18+ Titles), downloads at 1080p over Wi-Fi only.
    expect(s0).toMatchObject({ audio: 'sub', subtitles: true, autoNext: true, countdown: 5, adult: true, downloadQuality: '1080', downloadWifiOnly: true });
    const s1 = await svc.setSettings({ countdown: 99, qualityWifi: '4k', style: { size: 'large', color: 'red' }, downloadQuality: '8k', downloadWifiOnly: 'yes' });
    expect(s1).toMatchObject({ downloadQuality: '1080', downloadWifiOnly: true });
    expect(await svc.setSettings({ downloadQuality: '720', downloadWifiOnly: false })).toMatchObject({ downloadQuality: '720', downloadWifiOnly: false });
    expect(s1.countdown).toBe(15);
    expect(s1.qualityWifi).toBe('auto');
    expect(s1.style).toMatchObject({ size: 'large', color: '#ffffff' });
  });

  it('updates: the recent feed filtered to library shows, with watched marks', async () => {
    const { svc } = await installed();
    await svc.libraryAdd('demo-site', entry('show-1'));
    const u = await svc.updates();
    expect(u.map((x) => `${x.key}#${x.episode}`)).toEqual(['show-1#3']);
    expect(u[0]?.watched).toBe(false);
    await svc.progressMark('demo-site', 'show-1', [3], true);
    expect((await svc.updates())[0]?.watched).toBe(true);
  });

  it('keeps state in the synced store; a new engine reads it back', async () => {
    const synced = store();
    const a = setup({ synced });
    await a.svc.add({ code: ADAPTER });
    await a.svc.libraryAdd('demo-site', entry('z'), 'paused');
    await new Promise((r) => setTimeout(r, 5));
    expect([...synced.files.keys()]).toContain('anime/library.json');
    const b = setup({ synced });
    expect((await b.svc.libraryGet()).entries.map((e) => `${e.key}:${e.list}`)).toEqual(['z:paused']);
  });
});

describe('AnimeService: a packed source that leaves the app file', () => {
  it('is uninstalled on the next launch; a source added by hand stays', async () => {
    const local = store();
    const two = ADAPTER.replace("id: 'demo-site'", "id: 'demo-two'");
    const own = ADAPTER.replace("id: 'demo-site'", "id: 'demo-own'");
    const a = setup({ bundled: { 'index.json': JSON.stringify(['demo-site.js', 'demo-two.js']), 'demo-site.js': ADAPTER, 'demo-two.js': two }, local });
    expect((await a.svc.sources()).map((s) => s.id).sort()).toEqual(['demo-site', 'demo-two']);
    await a.svc.add({ code: own });
    const b = setup({ bundled: { 'index.json': JSON.stringify(['demo-site.js']), 'demo-site.js': ADAPTER }, local });
    expect((await b.svc.sources()).map((s) => s.id).sort()).toEqual(['demo-own', 'demo-site']);
  });
});
