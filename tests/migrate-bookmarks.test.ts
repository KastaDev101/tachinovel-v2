/**
 * Source migration, chapter/episode bookmarks and select-mode ranges (Manhwa + Anime): the pure chapter matching and
 * reading-state move (src/core/manga/migrate.ts), the services' manga.migrate / manga.bookmarks.set and anime.migrate /
 * anime.bookmarks.set on in-memory stores against the FAKE sites, bookmarks in backups (unioned on merge), and the UI's
 * range / select-all / invert helpers and preview wording. Fake data only, never a real site.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import type { MangaChapter, MangaHistoryEntry, MangaProgress } from '../src/core/manga/contract.ts';
import { chapterKeyMap, chapterTitleKey, moveHistory, numberFromTitle, planMigration } from '../src/core/manga/migrate.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';
import { animeMigrateLines, migrateLines } from '../src/ui/migrate/lines.ts';
import { migrateGroups } from '../src/ui/manga/source-groups.ts';
import { addRange, invertKeys, invertSelection, rangeKeys, selectAllOrNone } from '../src/ui/shell/select-range.ts';
import { demoAix, fakeSite } from './helpers/aidoku-demo-source.ts';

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
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map((k) => k.slice(dir.length + 1)),
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const ch = (key: string, number?: number, title = number !== undefined ? `Chapter ${number}` : key, locked?: boolean): MangaChapter => ({ key, title, ...(number !== undefined ? { number } : {}), ...(locked ? { locked: true } : {}) });
const p = (read: boolean, page = 0, at = 1): MangaProgress['chapters'][string] => ({ read, page, at });

describe('chapter matching (manga/migrate.ts)', () => {
  it('reads numbers and comparable titles from chapter names', () => {
    expect(numberFromTitle('Chapter 12.5')).toBe(12.5);
    expect(numberFromTitle('Vol. 2 Ch. 7: The Gate')).toBe(7);
    expect(numberFromTitle('Episode 3')).toBe(3);
    expect(numberFromTitle('#40')).toBe(40);
    expect(numberFromTitle('Prologue')).toBeUndefined();
    expect(chapterTitleKey('Ch. 7 - The Gate!')).toBe('the gate');
    expect(chapterTitleKey('Chapter 3')).toBe('');
  });

  it('matches by key, then by number (an unlocked duplicate wins), then by title', () => {
    const target = [ch('same', 1), ch('t2-locked', 2, 'Chapter 2', true), ch('t2', 2), ch('t3', undefined, 'Side Story: Beach'), ch('t4', undefined, 'Chapter 4')];
    const map = chapterKeyMap(
      [{ key: 'same', number: 1 }, { key: 'o2', number: 2 }, { key: 'o3', title: 'Side story - beach' }, { key: 'o4', title: 'Ch. 4' }, { key: 'o9', number: 9 }],
      target,
    );
    expect(Object.fromEntries(map)).toEqual({ same: 'same', o2: 't2', o3: 't3', o4: 't4' });
  });

  it('plans the move: reads unioned, newer page wins, bookmarks and last chapter follow, unmatched dropped, counted', () => {
    const old: MangaProgress = { chapters: { o1: p(true, 0, 5), o2: p(true, 0, 6), o3: p(false, 7, 9), o9: p(true, 0, 3) }, lastChapterKey: 'o3', bookmarks: ['o2', 'o9'] };
    const oldList = [ch('o1', 1), ch('o2', 2), ch('o3', 3), ch('o9', 9)];
    const target = [ch('n3', 3), ch('n2', 2), ch('n1', 1)];
    const current: MangaProgress = { chapters: { n1: p(false, 4, 50), n2: p(false, 2, 1) }, bookmarks: ['n1'] };
    const plan = planMigration(old, oldList, target, current);
    expect(plan).toMatchObject({ read: 3, carried: 2, bookmarks: 2, bookmarksCarried: 1 });
    expect(plan.progress.lastChapterKey).toBe('n3');
    expect(plan.progress.chapters.n1).toMatchObject({ read: true, page: 4, at: 50, number: 1 });
    expect(plan.progress.chapters.n2).toMatchObject({ read: true, page: 0, at: 6 });
    expect(plan.progress.chapters.n3).toMatchObject({ read: false, page: 7 });
    expect(Object.keys(plan.progress.chapters).sort()).toEqual(['n1', 'n2', 'n3']);
    expect([...(plan.progress.bookmarks ?? [])].sort()).toEqual(['n1', 'n2']);
  });

  it('a gone source (no old list): the progress rows’ own numbers and names match', () => {
    const old = { chapters: { 'tm/a': { ...p(true), number: 1 }, 'tm/b': { ...p(true), name: 'Chapter 2' } } } as MangaProgress;
    const plan = planMigration(old, null, [ch('x1', 1), ch('x2', 2)], undefined);
    expect(plan.carried).toBe(2);
    expect(Object.keys(plan.progress.chapters).sort()).toEqual(['x1', 'x2']);
  });

  it('moves history onto the target (one row per series, unmatched dropped)', () => {
    const row = (sourceId: string, key: string, chapterKey: string, at: number): MangaHistoryEntry => ({ sourceId, key, title: key, chapterKey, chapterTitle: chapterKey, page: 1, at });
    const rows = [row('old', 's', 'o2', 10), row('old', 's', 'o9', 5), row('new', 't', 'n1', 7), row('other', 'z', 'q', 1)];
    const out = moveHistory(rows, { sourceId: 'old', key: 's' }, { sourceId: 'new', key: 't', title: 'T' }, new Map([['o2', 'n2']]), [ch('n1', 1), ch('n2', 2)]);
    expect(out.map((h) => `${h.sourceId}:${h.key}:${h.chapterKey}`)).toEqual(['new:t:n2', 'other:z:q']);
    expect(out[0]).toMatchObject({ title: 'T', chapterTitle: 'Chapter 2', chapterNumber: 2 });
  });
});

describe('select-mode helpers', () => {
  it('range, select all / none, invert', () => {
    const order = ['a', 'b', 'c', 'd', 'e'];
    expect(rangeKeys(order, 'd', 'b')).toEqual(['b', 'c', 'd']);
    expect(rangeKeys(order, 'a', 'zz')).toEqual([]);
    expect([...addRange(new Set(['a']), order, 'b', 'd')].sort()).toEqual(['a', 'b', 'c', 'd']);
    // no last pick: the pressed row alone
    expect([...addRange(new Set<string>(), order, null, 'c')]).toEqual(['c']);
    expect(invertKeys(order, new Set(['a', 'c']))).toEqual(['b', 'd', 'e']);
    expect([...selectAllOrNone(order, new Set(['a']))]).toEqual(order);
    expect([...selectAllOrNone(order, new Set(order))]).toEqual([]);
    expect([...invertSelection(order, new Set(['e']))]).toEqual(['a', 'b', 'c', 'd']);
    expect(rangeKeys([3, 2, 1], 1, 3)).toEqual([3, 2, 1]);
  });

  it('preview wording and the Migrate Series groups', () => {
    expect(migrateLines({ chapters: 120, read: 40, carried: 40, bookmarks: 2, bookmarksCarried: 2, resume: { key: 'k', title: 'Chapter 41' } }, 'site 2')).toEqual([
      'All 40 read chapters keep their read marks',
      '2 bookmarks carried over',
      'Reading resumes at Chapter 41',
      '120 chapters on site 2',
      'Categories and history move with it',
    ]);
    expect(migrateLines({ chapters: 5, read: 3, carried: 2, bookmarks: 0, bookmarksCarried: 0 }, 'site 3')[0]).toBe('2 of 3 read chapters keep their read marks (the rest have no matching chapter on site 3)');
    expect(animeMigrateLines({ watched: 4, bookmarks: 1, next: 5 }, 'site 1', 12)).toEqual(['All 4 watched episodes keep their marks', '1 bookmark carried over', 'Watching resumes at Episode 5', '12 episodes on site 1', 'Its list, history and audio/subtitle choices move with it']);
    const groups = migrateGroups([{ sourceId: 'a' }, { sourceId: 'a' }, { sourceId: 'tm-9' }, { sourceId: 'b' }], new Map([['a', 'site A'], ['b', 'site B']]));
    expect(groups.map((g) => [g.name, g.count, g.gone])).toEqual([
      ['Tachimanga source (9)', 1, true],
      ['site A', 2, false],
      ['site B', 1, false],
    ]);
  });
});

const JS_SOURCE = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'test.js', name: 'JS Demo', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
  async popular() { return { items: [], hasNext: false }; },
  async latest() { return { items: [], hasNext: false }; },
  async search(q) { return { items: [{ key: 'moon', title: q }], hasNext: false }; },
  async details(key) { return { key, title: 'Moon Tower', genres: [], status: 'ongoing' }; },
  async chapters() { return [{ key: 'j3', name: 'Chapter 3', number: 3 }, { key: 'j2', name: 'Chapter 2', number: 2 }, { key: 'j1', name: 'Chapter 1', number: 1 }]; },
  async pages() { return []; },
}; } };`;

function mangaSetup() {
  const site = fakeSite();
  const synced = store();
  const local = store();
  const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
  const deps: MangaServiceDeps = {
    local,
    synced,
    loadLib: () => Promise.resolve(lib),
    get: (url) => {
      const r = site.get(url);
      return Promise.resolve({ status: r.status, url, text: r.body, headers: {} });
    },
    getBytes: (req) => {
      const r = site.get(req.url);
      return Promise.resolve({ status: r.status, url: req.url, headers: { 'content-type': 'text/html' }, base64: b64(r.body) });
    },
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.UTC(2026, 11, 10, 12),
    cookie: () => '',
    warmBrowser: () => Promise.resolve(),
    solveChallenge: () => Promise.resolve(true),
  };
  return { svc: new MangaService(deps), synced, local };
}

describe('MangaService: bookmarks and migrate', () => {
  it('bookmarks a chapter (flag on the list, kept with progress), migrates a library series to another source', async () => {
    const { svc, synced } = mangaSetup();
    await svc.add({ aixBase64: Buffer.from(demoAix()).toString('base64') });
    await svc.add({ code: JS_SOURCE });
    const tower = { key: 'moon-tower', title: 'Moon Tower' };
    await svc.libraryAdd('test.demo', tower, ['Reading']);
    const list = await svc.chapters('test.demo', tower);
    expect(list.length).toBeGreaterThan(1);
    const [first, second] = [list[list.length - 1]!, list[list.length - 2]!];
    expect(await svc.bookmarksSet('test.demo', 'moon-tower', [second.key, second.key], true)).toEqual({ changed: 1 });
    expect((await svc.chapters('test.demo', tower)).find((c) => c.key === second.key)?.bookmarked).toBe(true);
    await svc.progressMark('test.demo', 'moon-tower', [first], true);
    await svc.progressSet({ sourceId: 'test.demo', key: 'moon-tower', chapter: second, page: 2, pages: 10 });

    const target = { key: 'moon', title: 'Moon Tower' };
    const dry = await svc.migrate({ from: { sourceId: 'test.demo', key: 'moon-tower', title: 'Moon Tower' }, to: { sourceId: 'test.js', manga: target }, dryRun: true });
    expect(dry).toMatchObject({ chapters: 3, read: 1, carried: 1, bookmarks: 1, bookmarksCarried: 1 });
    expect((await svc.libraryGet()).entries.map((e) => e.sourceId)).toEqual(['test.demo']);

    const r = await svc.migrate({ from: { sourceId: 'test.demo', key: 'moon-tower', title: 'Moon Tower' }, to: { sourceId: 'test.js', manga: target } });
    expect(r.entry).toMatchObject({ sourceId: 'test.js', key: 'moon', categories: ['Reading'] });
    const libNow = await svc.libraryGet();
    expect(libNow.entries.map((e) => `${e.sourceId}:${e.key}`)).toEqual(['test.js:moon']);
    const moved = await svc.chapters('test.js', target);
    expect(moved.filter((c) => c.read).map((c) => c.number)).toEqual([first.number ?? 1]);
    expect(moved.filter((c) => c.bookmarked).map((c) => c.number)).toEqual([second.number ?? 2]);
    expect((await svc.historyList())[0]).toMatchObject({ sourceId: 'test.js', key: 'moon' });
    expect(await svc.progressGet('test.demo', 'moon-tower')).toEqual({ chapters: {} });
    await expect(svc.migrate({ from: { sourceId: 'test.js', key: 'moon' }, to: { sourceId: 'test.js', manga: target } })).rejects.toThrow(/same series/);
    // Bookmarks travel in the synced progress file, so backups carry them.
    await new Promise((res) => setTimeout(res, 0));
    expect(synced.files.get('manga/progress.json')).toContain('"bookmarks"');
  });
});

describe('Anime: bookmarks and migrate', () => {
  const site = (url: string): { status: number; text: string } => {
    const u = new URL(url);
    const m = /^\/show\/([^/]+)(\/episodes)?$/.exec(u.pathname);
    if (u.host !== 'anime.test' || !m) return { status: 404, text: '' };
    if (!m[2]) return { status: 200, text: JSON.stringify({ key: m[1], title: { english: `Show ${m[1]}` }, ids: {}, episodes: 3, status: 'FINISHED' }) };
    return { status: 200, text: JSON.stringify({ items: [1, 2, 3].map((n) => ({ number: n, title: `Ep ${n}`, duration: 1440 })) }) };
  };
  const ADAPTER = readFileSync(path.join(import.meta.dirname, 'fixtures', 'anime-demo', 'demo-site.js'), 'utf8');

  it('bookmarks episodes and moves a show (watched marks, bookmarks, list, history) to another show', async () => {
    let now = Date.UTC(2026, 11, 10, 12);
    const svc = createAnimeService({
      local: store(),
      synced: store(),
      get: (url) => Promise.resolve({ ...site(url), url, headers: {} }),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => now,
      sha256Hex: (t) => String(t.length),
      cookie: () => '',
      warmBrowser: () => Promise.resolve(),
      sleep: () => Promise.resolve(),
      timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
    });
    await svc.add({ code: ADAPTER });
    const entry = { key: 'a', title: { english: 'Show a' }, ids: { mal: 5 }, status: 'FINISHED' as const, episodes: 3 };
    await svc.libraryAdd('demo-site', entry, 'paused');
    expect(await svc.bookmarksSet('demo-site', 'a', [2, 2, 3], true)).toEqual({ changed: 2 });
    expect((await svc.episodes('demo-site', 'a')).filter((e) => e.bookmarked).map((e) => e.number)).toEqual([2, 3]);
    await svc.bookmarksSet('demo-site', 'a', [3], false);
    await svc.progressMark('demo-site', 'a', [1], true);
    now += 1000;
    await svc.progressSet({ sourceId: 'demo-site', key: 'a', episode: 2, position: 300, duration: 1440 });

    const listBefore = (await svc.libraryGet()).entries[0]?.list;
    const to = { key: 'b', title: { english: 'Show b' }, ids: {}, episodes: 3 };
    const dry = await svc.migrate({ from: { sourceId: 'demo-site', key: 'a' }, to: { sourceId: 'demo-site', entry: to }, dryRun: true });
    expect(dry).toMatchObject({ watched: 1, bookmarks: 1, next: 2 });
    const r = await svc.migrate({ from: { sourceId: 'demo-site', key: 'a' }, to: { sourceId: 'demo-site', entry: to } });
    expect(r.entry).toMatchObject({ key: 'b', list: listBefore, watched: 1, name: 'Show b' });
    const lib2 = (await svc.libraryGet()).entries;
    expect(lib2.map((e) => e.key)).toEqual(['b']);
    const eps = await svc.episodes('demo-site', 'b');
    expect(eps.find((e) => e.number === 1)?.watched).toBe(true);
    expect(eps.find((e) => e.number === 2)).toMatchObject({ bookmarked: true, position: 300 });
    expect((await svc.historyList()).every((h) => h.key === 'b')).toBe(true);
    await expect(svc.migrate({ from: { sourceId: 'demo-site', key: 'b' }, to: { sourceId: 'demo-site', entry: to } })).rejects.toThrow(/same show/);
  });
});

describe('bookmarks in backups', () => {
  it('travel with the progress files and are unioned on merge (manga chapter keys, anime episode numbers)', async () => {
    const put = (s: ReturnType<typeof store>, f: string, v: unknown): void => void s.files.set(f, JSON.stringify(v));
    const phone = { synced: store(), local: store() };
    put(phone.synced, 'manga/progress.json', { schemaVersion: 1, series: { 's\u0001k': { chapters: { c1: p(true) }, bookmarks: ['c1', 'c2'] } } });
    put(phone.synced, 'anime/progress.json', { schemaVersion: 1, series: { 'a\u0001k': { episodes: {}, bookmarks: [1, 4] } } });
    const data = await collectBackup(phone, { ero: false });
    expect(JSON.stringify(data)).toContain('"bookmarks":["c1","c2"]');

    const other = { synced: store(), local: store() };
    put(other.synced, 'manga/progress.json', { schemaVersion: 1, series: { 's\u0001k': { chapters: {}, bookmarks: ['c3', 'c1'] } } });
    put(other.synced, 'anime/progress.json', { schemaVersion: 1, series: { 'a\u0001k': { episodes: {}, bookmarks: [2] } } });
    await restoreBackup(other, data, 'merge');
    const m = JSON.parse(other.synced.files.get('manga/progress.json') ?? '{}') as { series: Record<string, { bookmarks?: string[] }> };
    expect([...(m.series['s\u0001k']?.bookmarks ?? [])].sort()).toEqual(['c1', 'c2', 'c3']);
    const a = JSON.parse(other.synced.files.get('anime/progress.json') ?? '{}') as { series: Record<string, { bookmarks?: number[] }> };
    expect([...(a.series['a\u0001k']?.bookmarks ?? [])].sort()).toEqual([1, 2, 4]);

    const fresh = { synced: store(), local: store() };
    await restoreBackup(fresh, data, 'replace');
    expect(fresh.synced.files.get('anime/progress.json')).toContain('"bookmarks":[1,4]');
  });
});
