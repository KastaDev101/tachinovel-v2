/**
 * One show, not seven (owner, 2026-12-12): seasons, split cours, "Final Season Part N", movies and specials of one show
 * fold into one (src/core/anime/franchise.ts), everywhere the engine hands out titles, and the library, progress,
 * history and a restored backup keep working. Fixture: tests/fixtures/anime-franchise (list items, season lists and
 * related lists shaped like anime site 1's adapter output; a fake site answers them from memory, never a real one).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeEntry, AnimeLibraryEntry } from '../src/core/anime/contract.ts';
import { FranchiseIndex, orderSeasons, seasonNumberOf, stripSeason } from '../src/core/anime/franchise.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';

const dir = path.join(import.meta.dirname, 'fixtures', 'anime-franchise');
const ADAPTER = readFileSync(path.join(dir, 'franchise-site.js'), 'utf8');
const FIX = JSON.parse(readFileSync(path.join(dir, 'catalogue.json'), 'utf8')) as {
  items: (AnimeEntry & { cluster?: { id: string; position?: number } })[];
  details: Record<string, { seasons?: unknown[]; related?: (AnimeEntry & { relation: string })[] }>;
};
const PAGE = 6;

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

function site(url: string): { status: number; text: string } {
  const u = new URL(url);
  const json = (v: unknown): { status: number; text: string } => ({ status: 200, text: JSON.stringify(v) });
  if (u.host !== 'franchise.test') return { status: 404, text: '' };
  if (u.pathname === '/list') {
    const q = (u.searchParams.get('q') ?? '').toLowerCase();
    const list = FIX.items.filter((e) => !q || (e.title.english ?? '').toLowerCase().includes(q));
    const start = Number(u.searchParams.get('cursor')) || 0;
    return json({ items: list.slice(start, start + PAGE), hasNext: start + PAGE < list.length, next: String(start + PAGE) });
  }
  const m = /^\/show\/([^/]+)(\/episodes)?$/.exec(u.pathname);
  if (m) {
    const key = decodeURIComponent(m[1] as string);
    const item = FIX.items.find((e) => e.key === key) ?? FIX.details['k-aot-s1']?.related?.find((r) => r.key === key);
    if (!item) return { status: 404, text: '' };
    if (m[2]) return json({ items: Array.from({ length: Math.min(item.episodes ?? 12, 30) }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}`, duration: 1440 })) });
    // Like anime site 1's watch pages: every season of a show carries the show's season list and related list.
    const extra = FIX.details[key] ?? (item.ids?.tvdb === 267440 ? FIX.details['k-aot-s1'] : undefined) ?? {};
    return json({ ...item, genres: item.genres ?? [], ...extra });
  }
  return { status: 404, text: '' };
}

function setup(opts: { synced?: ReturnType<typeof store>; local?: ReturnType<typeof store> } = {}) {
  let now = Date.UTC(2026, 11, 12, 12);
  const synced = opts.synced ?? store();
  const local = opts.local ?? store();
  const svc = createAnimeService({
    local,
    synced,
    get: (url) => Promise.resolve({ ...site(url), url, headers: {} }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
  });
  return { svc, synced, local, tick: (ms: number) => (now += ms) };
}

async function installed(opts: Parameters<typeof setup>[0] = {}) {
  const t = setup(opts);
  await t.svc.add({ code: ADAPTER });
  return t;
}

/** Every catalogue page, the way an endless Browse grid reads them. */
async function allPages(svc: ReturnType<typeof setup>['svc']): Promise<AnimeEntry[][]> {
  const pages: AnimeEntry[][] = [];
  let next = '';
  for (;;) {
    const p = await svc.list({ sourceId: 'fr-site', next });
    pages.push(p.items);
    if (!p.hasNext || !p.next) break;
    next = p.next;
  }
  return pages;
}

/** What a screen shows: one tile per show (the screens' de-duplication on the group's keys, discover.tsx). */
function oneTilePerShow(items: readonly AnimeEntry[]): AnimeEntry[] {
  const covered = new Set<string>();
  const out: AnimeEntry[] = [];
  for (const e of items) {
    const keys = [e.key, ...(e.group?.keys ?? [])];
    if (keys.some((k) => covered.has(k))) continue;
    for (const k of keys) covered.add(k);
    out.push(e);
  }
  return out;
}

describe('season words come off a title (franchise.ts stripSeason)', () => {
  it.each([
    ['Attack on Titan Season 2', 'Attack on Titan'],
    ['Attack on Titan Season 3 Part 2', 'Attack on Titan'],
    ['Attack on Titan: The Final Season', 'Attack on Titan'],
    ['Attack on Titan: The Final Season Part 2', 'Attack on Titan'],
    ['Shingeki no Kyojin: The Final Season - Kanketsu-hen', 'Shingeki no Kyojin'],
    ['Fruits Basket 2nd Season', 'Fruits Basket'],
    ['Re:ZERO -Starting Life in Another World- Season 2 Part 2', 'Re:ZERO -Starting Life in Another World-'],
    ['Overlord IV', 'Overlord'],
    ['Mob Psycho 100 II', 'Mob Psycho 100'],
    ['Kaguya-sama: Love is War (Season 2)', 'Kaguya-sama: Love is War'],
    ['Spy x Family Cour 2', 'Spy x Family'],
    ['Demon Slayer: Kimetsu no Yaiba the Movie: Mugen Train', 'Demon Slayer: Kimetsu no Yaiba'],
    ['Demon Slayer: Kimetsu no Yaiba - Entertainment District Arc', 'Demon Slayer: Kimetsu no Yaiba'],
    ['Laid-Back Camp 2', 'Laid-Back Camp'],
  ])('%s → %s', (title, base) => {
    expect(stripSeason(title).base).toBe(base);
    expect(stripSeason(title).marked).toBe(true);
  });

  it.each(['Attack on Titan', 'Attack on Titan: Junior High', 'Mob Psycho 100', '86', 'Steins;Gate 0', 'Fruits Basket (2019)', 'Naruto Shippuden', 'Hunter x Hunter (2011)', 'Movie'])('%s stays whole', (title) => {
    expect(stripSeason(title)).toMatchObject({ base: title, marked: false });
  });
});

describe('season numbers a title says (franchise.ts seasonNumberOf)', () => {
  it.each([
    ['Attack on Titan Season 3 Part 2', 3],
    ['Fruits Basket 2nd Season', 2],
    ['Overlord IV', 4],
    ['Mob Psycho 100 II', 2],
    ['Laid-Back Camp 2', 2],
    ['Kaguya-sama: Love is War (Season 2)', 2],
    ['Spy x Family Part 2', undefined],
    ['Vinland Saga Part II', undefined],
    ['Mob Psycho 100', undefined],
    ['Attack on Titan: The Final Season', undefined],
  ])('%s → %s', (title, n) => expect(seasonNumberOf(title)).toBe(n));

  it('a list without season numbers still labels parts of one season alike', () => {
    const idx = new FranchiseIndex();
    for (const e of FIX.items) idx.observe('s', e, 1);
    const order = orderSeasons(idx.group('s', 'k-aot-s1')?.members ?? []).filter((m) => m.kind === 'season');
    expect(order.map((m) => m.label)).toEqual(['Season 1', 'Season 2', 'Season 3', 'Season 3', 'Season 4', 'Season 4']);
    expect(idx.tag('s', 'k-aot-s1')).toMatchObject({ seasons: 4, extras: 1 });
  });
});

describe('the index decides what is one show, and records how', () => {
  const idx = new FranchiseIndex();
  for (const e of FIX.items) idx.observe('s', e, 1);
  const name = (k: string): string | undefined => idx.group('s', k)?.name;
  const same = (a: string, b: string): boolean => idx.group('s', a)?.id === idx.group('s', b)?.id;

  it('folds every Attack on Titan season, cour, final season part and the special into one show', () => {
    const g = idx.group('s', 'k-aot-s1');
    expect(g?.members.map((m) => m.key).sort()).toEqual(['k-aot-chapters', 'k-aot-fs', 'k-aot-fs2', 'k-aot-s1', 'k-aot-s2', 'k-aot-s3', 'k-aot-s3p2']);
    expect(name('k-aot-fs2')).toBe('Attack on Titan');
    // The cluster ties the five that carry it; the TVDB id ties the two whose list item had no cluster.
    expect(g?.members.find((m) => m.key === 'k-aot-s2')?.by).toBe('site');
    expect(g?.members.find((m) => m.key === 'k-aot-s3p2')?.by).toBe('tvdb');
    expect(g?.by).toBe('tvdb');
  });

  it('never merges different shows that share words or titles', () => {
    expect(same('k-aot-s1', 'k-aot-jh')).toBe(false); // a spin-off with its own TVDB id
    expect(same('k-naruto', 'k-shippuden')).toBe(false); // separate TVDB series
    expect(same('k-fb-2001', 'k-fb-2019')).toBe(false); // 2001 and the 2019 remake
    expect(same('k-fb-2001', 'k-fb-s2')).toBe(false); // "2nd Season" strips to "Fruits Basket", but the TVDB ids clash
    expect(same('k-dororo-1969', 'k-dororo-2019')).toBe(false); // identical plain titles never merge by title
    expect(idx.tag('s', 'k-dororo-2019')).toBeUndefined();
  });

  it('ties the 2019 remake to its own second season by TVDB id, and plain-numbered sequels by title as a fallback', () => {
    expect(same('k-fb-2019', 'k-fb-s2')).toBe(true);
    expect(idx.group('s', 'k-fb-s2')?.by).toBe('tvdb');
    const ov = idx.group('s', 'k-overlord');
    expect(ov?.members.map((m) => m.key).sort()).toEqual(['k-overlord', 'k-overlord-2', 'k-overlord-4']);
    expect(ov?.by).toBe('title');
  });

  it('puts a sequel movie in through the related list, never a TV sequel with its own TVDB id', () => {
    const rel = FIX.details['k-aot-s1']?.related ?? [];
    idx.observeRelated('s', 'k-aot-s1', rel, 2);
    expect(same('k-aot-s1', 'k-aot-movie')).toBe(true);
    expect(idx.group('s', 'k-aot-s1')?.members.find((m) => m.key === 'k-aot-movie')?.by).toBe('relation');
    idx.observeRelated('s', 'k-naruto', FIX.details['k-naruto']?.related ?? [], 2);
    expect(same('k-naruto', 'k-shippuden')).toBe(false);
  });

  it('orders the season picker: seasons by number, then movies and specials, with what sets each apart', () => {
    idx.observeSeasons('s', 'k-aot-s1', (FIX.details['k-aot-s1']?.seasons ?? []) as never, 3);
    const order = orderSeasons(idx.group('s', 'k-aot-s1')?.members ?? []);
    expect(order.map((m) => `${m.label} | ${m.detail}`)).toEqual([
      'Season 1 | ',
      'Season 2 | Season 2',
      'Season 3 | Season 3',
      'Season 3 | Season 3 Part 2',
      'Season 4 | The Final Season',
      'Season 4 | The Final Season Part 2',
      'Movie | the Movie: The Last Attack',
      'Special | The Final Season - The Final Chapters',
    ]);
  });

  it('never groups across sources (each source keeps its own show; screens merge sources by title/AniList)', () => {
    const two = new FranchiseIndex();
    for (const e of FIX.items) {
      two.observe('a', e, 1);
      two.observe('b', e, 1);
    }
    expect(two.group('a', 'k-aot-s1')?.members.every((m) => m.sid === 'a')).toBe(true);
    expect(two.tag('b', 'k-aot-s2')?.count).toBe(7);
  });

  it('survives a save and a reload (the members alone rebuild the same groups)', () => {
    const copy = new FranchiseIndex(JSON.parse(JSON.stringify(idx.toJSON())) as ReturnType<FranchiseIndex['toJSON']>);
    expect(copy.group('s', 'k-aot-fs2')?.id).toBe(idx.group('s', 'k-aot-fs2')?.id);
    expect(copy.tag('s', 'k-aot-s3')?.count).toBe(8);
  });
});

describe('the engine hands out one show everywhere', () => {
  it('tags list pages so an endless grid shows one tile per show, across pages', async () => {
    const { svc } = await installed();
    const pages = await allPages(svc);
    const all = pages.flat();
    const tiles = oneTilePerShow(all);
    // 18 catalogue titles → 9 shows (AoT ×6 listed seasons + special, Overlord ×3, Fruits Basket 2019 ×2 stay one each).
    expect(all).toHaveLength(18);
    expect(tiles.map((e) => e.group?.name ?? e.title.english)).toEqual([
      'Attack on Titan',
      'Naruto',
      'Fruits Basket (2019)',
      'Overlord',
      'Naruto Shippuden',
      'Attack on Titan: Junior High',
      'Fruits Basket',
      'Dororo',
      'Dororo',
    ]);
    // A page-3 season names the page-1 title it belongs with.
    const fs2 = all.find((e) => e.key === 'k-aot-fs2');
    expect(fs2?.group?.keys).toContain('k-aot-fs');
    expect(fs2?.group?.name).toBe('Attack on Titan');
  });

  it('gives the series page its season picker and recommendations tagged; it opens on the season watched last', async () => {
    const { svc, tick } = await installed();
    await allPages(svc);
    const f = await svc.franchise('fr-site', 'k-aot-fs2');
    expect(f.name).toBe('Attack on Titan');
    expect(f.items.map((i) => i.key)).toEqual(['k-aot-s1', 'k-aot-s2', 'k-aot-s3', 'k-aot-s3p2', 'k-aot-fs', 'k-aot-fs2', 'k-aot-movie', 'k-aot-chapters']);
    expect(f.items.find((i) => i.key === 'k-aot-movie')).toMatchObject({ kind: 'movie', label: 'Movie', by: 'relation' });
    // Nothing watched, not in the library: the show opens on its first season (a movie tile opens on the movie).
    expect(f.current).toBe('k-aot-s1');
    expect((await svc.franchise('fr-site', 'k-aot-movie')).current).toBe('k-aot-movie');
    await svc.progressSet({ sourceId: 'fr-site', key: 'k-aot-s3', episode: 4, position: 300, duration: 1440 });
    tick(1000);
    const again = await svc.franchise('fr-site', 'k-aot-s1');
    expect(again.current).toBe('k-aot-s3');
    expect(again.items.find((i) => i.key === 'k-aot-s3')?.lastAt).toBeGreaterThan(0);
  });

  it('counts a show as in the library from any season, and Change List / Remove reach its entry', async () => {
    const { svc } = await installed();
    await allPages(svc);
    const s1 = FIX.items.find((e) => e.key === 'k-aot-s1') as AnimeEntry;
    await svc.libraryAdd('fr-site', s1, 'watching');
    const d = await svc.details('fr-site', 'k-aot-fs2');
    expect(d).toMatchObject({ inLibrary: true, list: 'watching', libraryKey: 'k-aot-s1' });
    // Adding another season joins the same entry (one show, one entry).
    const fs = FIX.items.find((e) => e.key === 'k-aot-fs') as AnimeEntry;
    const joined = await svc.libraryAdd('fr-site', fs, 'planning');
    expect(joined.key).toBe('k-aot-s1');
    expect(joined.members).toContain('k-aot-fs');
    expect((await svc.libraryGet()).entries).toHaveLength(1);
    await svc.setList('fr-site', 'k-aot-s3p2', 'paused');
    expect((await svc.libraryGet()).entries[0]?.list).toBe('paused');
    expect(await svc.libraryRemove('fr-site', 'k-aot-fs2')).toEqual({ removed: true });
    expect((await svc.libraryGet()).entries).toHaveLength(0);
  });

  it('moves the library entry on to the season being watched, keeping every season’s progress', async () => {
    const { svc, tick } = await installed();
    await allPages(svc);
    await svc.libraryAdd('fr-site', FIX.items.find((e) => e.key === 'k-aot-s1')!, 'watching');
    await svc.progressMark('fr-site', 'k-aot-s1', Array.from({ length: 25 }, (_, i) => i + 1), true);
    tick(1000);
    await svc.progressSet({ sourceId: 'fr-site', key: 'k-aot-s2', episode: 3, position: 600, duration: 1440, name: 'Attack on Titan Season 2' });
    const lib = await svc.libraryGet();
    expect(lib.entries).toHaveLength(1);
    expect(lib.entries[0]).toMatchObject({ key: 'k-aot-s2', name: 'Attack on Titan Season 2', nextEpisode: 3, members: ['k-aot-s1'] });
    expect(lib.entries[0]?.group?.name).toBe('Attack on Titan');
    expect(Object.values((await svc.progressGet('fr-site', 'k-aot-s1')).episodes).filter((p) => p.watched)).toHaveLength(25);
    const hist = await svc.historyList(10);
    expect(hist[0]).toMatchObject({ key: 'k-aot-s2', part: 'Season 2', group: { name: 'Attack on Titan' } });
  });
});

describe('separate seasons already in a library are folded in without loss', () => {
  const OLD: Record<string, AnimeLibraryEntry> = {};
  const add = (key: string, list: string, addedAt: number, lastWatchedAt?: number): void => {
    const e = FIX.items.find((x) => x.key === key) as AnimeEntry;
    OLD[`fr-site\u0001${key}`] = { sourceId: 'fr-site', key, name: e.title.english as string, title: e.title, ids: e.ids, list, addedAt, watched: 0, ...(lastWatchedAt ? { lastWatchedAt } : {}), ...(e.year ? { year: e.year } : {}), ...(e.format ? { format: e.format } : {}) };
  };
  add('k-aot-s1', 'completed', 1000, 5000);
  add('k-aot-s2', 'watching', 2000, 9000);
  add('k-aot-fs', 'planning', 3000);
  add('k-naruto', 'watching', 4000, 100);
  const OLD_PROGRESS = {
    schemaVersion: 1,
    series: {
      'fr-site\u0001k-aot-s1': { episodes: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [String(i + 1), { position: 1440, duration: 1440, watched: true, at: 5000 }])), last: 25 },
      'fr-site\u0001k-aot-s2': { episodes: { '1': { position: 1440, duration: 1440, watched: true, at: 8000 }, '2': { position: 700, duration: 1440, watched: false, at: 9000 } }, last: 2, bookmarks: [1] },
    },
  };
  const seed = (): ReturnType<typeof store> => {
    const synced = store();
    synced.files.set('anime/library.json', JSON.stringify({ schemaVersion: 1, entries: OLD }));
    synced.files.set('anime/progress.json', JSON.stringify(OLD_PROGRESS));
    return synced;
  };

  it('a library from an older version (a fresh phone: no index yet) folds by the entries’ own ids', async () => {
    const synced = seed();
    const { svc } = await installed({ synced });
    const lib = await svc.libraryGet();
    expect(lib.entries.map((e) => e.key).sort()).toEqual(['k-aot-s2', 'k-naruto']);
    const aot = lib.entries.find((e) => e.key === 'k-aot-s2');
    // The season watched last stays the entry; the earliest date added is kept; how it was decided is recorded.
    expect(aot).toMatchObject({ list: 'watching', addedAt: 1000, lastWatchedAt: 9000, mergedBy: 'tvdb' });
    expect(aot?.members?.sort()).toEqual(['k-aot-fs', 'k-aot-s1']);
    // Nothing lost: each season's progress and bookmarks stay under its own key.
    expect(Object.keys((await svc.progressGet('fr-site', 'k-aot-s1')).episodes)).toHaveLength(25);
    expect(await svc.progressGet('fr-site', 'k-aot-s2')).toMatchObject({ last: 2, bookmarks: [1] });
    // Saved folded (synced: the next phone reads it the same way).
    const saved = JSON.parse(synced.files.get('anime/library.json') as string) as { entries: Record<string, AnimeLibraryEntry> };
    expect(Object.keys(saved.entries).sort()).toEqual(['fr-site\u0001k-aot-s2', 'fr-site\u0001k-naruto']);
    expect(saved.entries['fr-site\u0001k-aot-s2']?.group).toBeUndefined();
  });

  it('a restored backup with the seasons apart folds again into the same entry', async () => {
    const synced = seed();
    const { svc } = await installed({ synced });
    await svc.libraryGet();
    // Restore: the backup's separate entries are unioned in (backup/sections.ts keeps this phone's copy per key).
    const cur = JSON.parse(synced.files.get('anime/library.json') as string) as { entries: Record<string, AnimeLibraryEntry> };
    synced.files.set('anime/library.json', JSON.stringify({ ...cur, entries: { ...OLD, ...cur.entries } }));
    await svc.reloadState();
    const lib = await svc.libraryGet();
    expect(lib.entries).toHaveLength(2);
    expect(lib.entries.find((e) => e.key === 'k-aot-s2')?.members?.sort()).toEqual(['k-aot-fs', 'k-aot-s1']);
    expect(Object.keys((await svc.progressGet('fr-site', 'k-aot-s1')).episodes)).toHaveLength(25);
  });
});
