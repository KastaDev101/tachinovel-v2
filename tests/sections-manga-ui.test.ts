/**
 * The main sections and the Manhwa screens' pure parts: saved section state, reader prefs, page spreads and tap
 * zones, Resume, the core adapter (screen calls → the core's manga.* shapes and back), the demo provider, and the
 * lazy script's split (tools/ui-chunk.ts).
 */
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { ANIME_CHUNK, ANIME_DEMO_CHUNK, ANIME_DEMO_ENGINE_CHUNK, ANIME_MIGRATE_CHUNK, ANIME_MORE_CHUNK, ANIME_PLAYER_CHUNK, inChunk, MANGA_BROWSE_CHUNK, MANGA_DEMO_CHUNK, MANGA_MIGRATE_CHUNK, MANGA_MORE_CHUNK, MANGA_READER_CHUNK, SUB_CHUNKS, UI_CHUNKS } from '../tools/ui-chunk.ts';
import type { MangaFilter as CoreFilter } from '../src/core/manga/contract.ts';
import { chapterTitle, coreAnswer, filters, filterValues, viewerOf } from '../src/ui/manga/core-adapter.ts';
import { cycleTri, EXCLUDED, triState, withPick } from '../src/ui/manga/filter-values.ts';
import { demoCall, resetDemo } from '../src/ui/manga/demo.ts';
import { parsePrefs } from '../src/ui/manga/prefs.ts';
import { makeSpreads, resumeChapter, tapZone } from '../src/ui/manga/reader-logic.ts';
import { parseSaved, sectionsFor } from '../src/ui/shell/sections-model.ts';
import type { MangaChapter, MangaLibrary, MangaPageImage, MangaSource, MangaUpdate } from '../src/ui/manga/types.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('sections', () => {
  it('personal has five sections in order; store has Web Novels and Settings', () => {
    expect(sectionsFor('personal').map((s) => s.id)).toEqual(['novels', 'manhwa', 'anime', 'ero', 'settings']);
    expect(sectionsFor('store').map((s) => s.id)).toEqual(['novels', 'settings']);
  });

  it('parseSaved keeps known values and falls back on the rest', () => {
    const have = sectionsFor('personal');
    expect(parseSaved(JSON.stringify({ section: 'anime', novel: 'history', manga: 'browse', anime: 'more', ero: 'watch' }), have)).toEqual({ section: 'anime', novel: 'history', manga: 'browse', anime: 'more', ero: 'watch' });
    expect(parseSaved(JSON.stringify({ section: 'nope', novel: 'x', manga: 1, anime: 'y', ero: null }), have)).toEqual({ section: 'novels', novel: 'library', manga: 'library', anime: 'library', ero: 'home' });
    expect(parseSaved('{broken', have).section).toBe('novels');
    // A section this build lacks (a store build reading a personal build's state) → Web Novels.
    expect(parseSaved(JSON.stringify({ section: 'ero' }), sectionsFor('store')).section).toBe('novels');
    // ERO used to be a tab: a phone that had it on opens in ERO once.
    expect(parseSaved(null, have, true).section).toBe('ero');
  });
});

describe('manga reader parts', () => {
  const pages = (n: number, wide: number[] = []): MangaPageImage[] => Array.from({ length: n }, (_, i) => ({ index: i, url: `p${i}`, width: wide.includes(i) ? 2000 : 800, height: 1200 }));

  it('makeSpreads: single pages, or the first page alone then pairs, wide pages alone; an end card last', () => {
    expect(makeSpreads(pages(3), false)).toEqual([{ kind: 'pages', pages: [0] }, { kind: 'pages', pages: [1] }, { kind: 'pages', pages: [2] }, { kind: 'end' }]);
    expect(makeSpreads(pages(6, [3]), true)).toEqual([{ kind: 'pages', pages: [0] }, { kind: 'pages', pages: [1, 2] }, { kind: 'pages', pages: [3] }, { kind: 'pages', pages: [4, 5] }, { kind: 'end' }]);
  });

  it('tapZone: edges flip with right to left; off is always the menu', () => {
    expect(tapZone(0.1, 0.5, 'edges', false)).toBe('prev');
    expect(tapZone(0.9, 0.5, 'edges', false)).toBe('next');
    expect(tapZone(0.1, 0.5, 'edges', true)).toBe('next');
    expect(tapZone(0.5, 0.5, 'edges', false)).toBe('menu');
    expect(tapZone(0.1, 0.5, 'off', false)).toBe('menu');
  });

  it('parsePrefs: defaults, ranges and unknown modes dropped', () => {
    // Show 18+ Titles is on by default (Settings › Manhwa › Content), like Anime's.
    expect(parsePrefs(null)).toEqual({ mode: 'auto', gap: false, preload: 3, tapZones: 'edges', keepAwake: true, adult: true, perSeries: {} });
    expect(parsePrefs(JSON.stringify({ mode: 'rtl', gap: true, preload: 40, tapZones: 'lr', keepAwake: false, adult: false, perSeries: { a: 'double', b: 'sideways' } }))).toEqual({ mode: 'rtl', gap: true, preload: 3, tapZones: 'lr', keepAwake: false, adult: true, perSeries: { a: 'double' } }); // Spicy always shows (no switch)
    expect(parsePrefs(JSON.stringify({ adult: 'no' })).adult).toBe(true);
    expect(parsePrefs('nope').mode).toBe('auto');
  });

  it('parsePrefs: the last-used library categories (Add to Library) are kept, junk dropped, absent until used', () => {
    expect(parsePrefs(null).lastCategories).toBeUndefined();
    expect(parsePrefs(JSON.stringify({ lastCategories: ['Reading', '', 7, 'x'.repeat(81), 'Weekly'] })).lastCategories).toEqual(['Reading', 'Weekly']);
    expect(parsePrefs(JSON.stringify({ lastCategories: [] })).lastCategories).toEqual([]);
  });

  it('resumeChapter: in progress, else the next after the newest read, else the first', () => {
    const ch = (n: number, extra: Partial<MangaChapter> = {}): MangaChapter => ({ key: `c${n}`, title: `Chapter ${n}`, number: n, ...extra });
    // Newest first.
    expect(resumeChapter([ch(3), ch(2, { lastPage: 4 }), ch(1, { read: true })]).chapter?.key).toBe('c2');
    expect(resumeChapter([ch(3), ch(2), ch(1, { read: true })])).toEqual({ chapter: ch(2), started: true });
    expect(resumeChapter([ch(3), ch(2), ch(1)])).toEqual({ chapter: ch(1), started: false });
  });
});

describe('core adapter', () => {
  it('viewerOf and chapterTitle', () => {
    expect(viewerOf('vertical')).toBe('webtoon');
    expect(viewerOf('unknown', 'manga')).toBe('rtl');
    expect(viewerOf(undefined, 'manhwa')).toBe('webtoon');
    expect(viewerOf(undefined)).toBeUndefined();
    expect(chapterTitle({ number: 12, title: 'The Gate' })).toBe('Chapter 12: The Gate');
    expect(chapterTitle({ number: 12.5, volume: 2 })).toBe('Vol. 2 Chapter 12.5');
    expect(chapterTitle({})).toBe('Chapter');
    // A title that only repeats the number isn't said twice (Downloads queue: "Chapter 83: Chapter 83").
    expect(chapterTitle({ number: 83, title: 'Chapter 83' })).toBe('Chapter 83');
    expect(chapterTitle({ number: 83, title: 'Chapter 83 - The End' })).toBe('Chapter 83 - The End');
    expect(chapterTitle({ number: 8, title: 'Chapter 83' })).toBe('Chapter 8: Chapter 83');
    expect(chapterTitle({ number: 2, volume: 1, title: 'Chapter 2' })).toBe('Vol. 1 Chapter 2');
  });

  it('filterValues turns picks into the core filter values by kind', () => {
    const defs = [
      { type: 'sort', id: 'sort', title: 'Sort', options: ['Popular', 'Latest'], ids: ['pop', 'new'] },
      { type: 'select', id: 'status', options: ['Any', 'Ongoing'] },
      { type: 'multi-select', id: 'genre', options: ['Action', 'Drama'] },
    ] as unknown as CoreFilter[];
    expect(filterValues(defs, { sort: 'new', status: 'Ongoing', genre: ['Drama'] })).toEqual([
      { type: 'sort', id: 'sort', index: 1, ascending: false },
      { type: 'select', id: 'status', value: 'Ongoing' },
      { type: 'multi-select', id: 'genre', included: ['Drama'], excluded: [] },
    ]);
    expect(filterValues(defs, { sort: 'missing', genre: [] })).toEqual([]);
  });

  it('text, include/exclude, check and range filters reach the sheet and come back as core values', () => {
    const defs = [
      { type: 'text', id: 'author', title: 'Author', placeholder: 'Name' },
      { type: 'multi-select', id: 'tags', title: 'Tags', options: ['Action', 'Gore', 'Drama'], ids: ['a', 'g', 'd'], isGenre: true, canExclude: true },
      { type: 'check', id: 'done', title: 'Completed only', canExclude: true },
      { type: 'range', id: 'year', title: 'Year', min: 1990, max: 2026, decimal: false },
      { type: 'note', id: 'n', text: 'Some note' },
    ] as unknown as CoreFilter[];
    const sheet = filters('test-src', defs);
    expect(sheet.map((f) => [f.id, f.type, f.canExclude ?? false])).toEqual([
      ['author', 'text', false],
      ['tags', 'multi', true],
      ['done', 'check', true],
      ['year', 'range', false],
    ]);
    expect(sheet[0]?.placeholder).toBe('Name');
    expect(sheet[3]).toMatchObject({ min: 1990, max: 2026, decimal: false });
    // The sheet's picks: one tap includes Action, two taps exclude Gore.
    let tags = cycleTri([], 'a', true);
    tags = cycleTri(cycleTri(tags, 'g', true), 'g', true);
    expect(triState(tags, 'g')).toBe('exclude');
    expect(cycleTri(tags, 'g', true)).toEqual(['a']); // a third tap clears it
    const picks = withPick(withPick(withPick(withPick({}, 'author', ' Oda '), 'tags', tags), 'done', '-1'), 'year', ['2000', '']);
    expect(withPick(picks, 'author', '')).not.toHaveProperty('author');
    expect(filterValues(defs, picks)).toEqual([
      { type: 'text', id: 'author', value: 'Oda' },
      { type: 'multi-select', id: 'tags', included: ['a'], excluded: ['g'] },
      { type: 'check', id: 'done', value: -1 },
      { type: 'range', id: 'year', from: 2000 },
    ]);
    // Exclusion only where the filter allows it.
    const plain = [{ type: 'multi-select', id: 'tags', options: ['A'], ids: ['a'], isGenre: false, canExclude: false }, { type: 'check', id: 'done', canExclude: false }] as unknown as CoreFilter[];
    expect(filterValues(plain, { tags: ['a', `${EXCLUDED}b`], done: '-1' })).toEqual([{ type: 'multi-select', id: 'tags', included: ['a'], excluded: [] }]);
  });

  it('passes whole series and chapters back to the core, and maps answers to the screens’ shapes', async () => {
    const calls: { method: string; args: unknown }[] = [];
    const answers: Record<string, unknown> = {
      'manga.sources': [{ id: 'src', name: 'Source', kind: 'aidoku', version: '3', languages: ['en'], contentRating: 2, listings: [], addedAt: 1 }],
      'manga.list': { entries: [{ key: 'k1', title: 'One', authors: ['A', 'B'], contentRating: 'nsfw' }], hasNextPage: true },
      'manga.chapters': [{ key: 'ch1', number: 1, title: 'Start', read: true, scanlators: ['G'] }, { key: 'ch2', number: 2, read: false, page: 3 }],
      'manga.pages': [{ index: 0, url: 'https://x/0.jpg', headers: { Referer: 'https://x/' } }, { index: 1, text: 'Notes' }],
      'manga.library.get': { entries: [{ sourceId: 'src', key: 'k1', title: 'One', categories: ['Reading'], addedAt: 5, unread: 2 }], categories: ['Reading'] },
      'manga.progress.get': { chapters: {}, lastChapterKey: 'ch2' },
      'manga.updates.list': [{ sourceId: 'src', key: 'k1', title: 'One', chapterKey: 'ch2', chapterNumber: 2, foundAt: 9 }],
    };
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push({ method, args });
      return Promise.resolve((answers[method] ?? { ok: true }) as T);
    };

    const sources = (await coreAnswer(call, 'manga.sources', undefined)) as MangaSource[];
    expect(sources[0]).toMatchObject({ id: 'src', lang: 'en', nsfw: true, repo: 'Aidoku Sources', listings: [{ id: '', name: 'All' }] });

    const page = (await coreAnswer(call, 'manga.list', { sourceId: 'src', listing: 'popular', page: 2 })) as { items: unknown[]; hasNext: boolean };
    expect(page).toEqual({ items: [{ sourceId: 'src', key: 'k1', title: 'One', author: 'A, B', nsfw: true }], hasNext: true });
    expect(calls.at(-1)).toEqual({ method: 'manga.list', args: { sourceId: 'src', page: 2, listing: 'popular' } });

    const chapters = (await coreAnswer(call, 'manga.chapters', { sourceId: 'src', key: 'k1' })) as MangaChapter[];
    // The series the list returned goes back whole.
    expect(calls.at(-1)?.args).toEqual({ sourceId: 'src', manga: { key: 'k1', title: 'One', authors: ['A', 'B'], contentRating: 'nsfw' } });
    expect(chapters).toEqual([
      { key: 'ch1', title: 'Chapter 1: Start', number: 1, scanlator: 'G', read: true },
      { key: 'ch2', title: 'Chapter 2', number: 2, lastPage: 3 },
    ]);

    const pages = (await coreAnswer(call, 'manga.pages', { sourceId: 'src', key: 'k1', chapterKey: 'ch2' })) as MangaPageImage[];
    expect(calls.at(-1)?.args).toMatchObject({ chapter: { key: 'ch2', number: 2 } });
    expect(pages).toEqual([{ index: 0, url: 'https://x/0.jpg', headers: { Referer: 'https://x/' } }, { index: 1, url: '', text: 'Notes' }]);

    await coreAnswer(call, 'manga.progress.mark', { sourceId: 'src', key: 'k1', chapterKeys: ['ch1', 'ch2'], read: true });
    expect(calls.at(-1)).toMatchObject({ method: 'manga.progress.mark', args: { sourceId: 'src', key: 'k1', read: true, chapters: [{ key: 'ch1' }, { key: 'ch2' }] } });

    const lib = (await coreAnswer(call, 'manga.library.setCategory', { sourceId: 'src', key: 'k1', categoryIds: ['Reading'] })) as MangaLibrary;
    expect(calls.at(-2)).toEqual({ method: 'manga.library.setCategory', args: { sourceId: 'src', key: 'k1', categories: ['Reading'] } });
    expect(lib).toEqual({ entries: [{ sourceId: 'src', key: 'k1', title: 'One', addedAt: 5, categoryIds: ['Reading'], unread: 2 }], categories: [{ id: 'Reading', name: 'Reading' }] });

    expect(await coreAnswer(call, 'manga.progress.last', { sourceId: 'src', key: 'k1' })).toEqual({ chapterKey: 'ch2' });
    const updates = (await coreAnswer(call, 'manga.updates.list', { limit: 5 })) as MangaUpdate[];
    expect(updates).toEqual([{ sourceId: 'src', key: 'k1', title: 'One', chapterKey: 'ch2', chapterTitle: 'Chapter 2', foundAt: 9 }]);
  });
});

describe('core adapter: chapters it doesn’t know yet (audit M3)', () => {
  it('pages and downloads look the chapter up in the series list first, so its lock comes from the core', async () => {
    const calls: { method: string; args: unknown }[] = [];
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push({ method, args });
      if (method === 'manga.chapters') return Promise.resolve([{ key: 'x1', number: 1 }, { key: 'x2', number: 2, locked: true }] as T);
      return Promise.resolve([] as T);
    };
    // A deep link: the screen never loaded the chapter list of this series.
    await coreAnswer(call, 'manga.downloads.add', { sourceId: 'deep', key: 'series-x', chapterKeys: ['x1', 'x2'] });
    expect(calls.map((c) => c.method)).toEqual(['manga.chapters', 'manga.downloads.add']);
    expect((calls[1]?.args as { chapters: unknown[] }).chapters).toEqual([{ key: 'x1', number: 1 }, { key: 'x2', number: 2, locked: true }]);
    // Known now: no second list call; the locked chapter goes to manga.pages with its lock (the core refuses it).
    calls.length = 0;
    await coreAnswer(call, 'manga.pages', { sourceId: 'deep', key: 'series-x', chapterKey: 'x2' });
    expect(calls).toEqual([{ method: 'manga.pages', args: { sourceId: 'deep', manga: { key: 'series-x', title: '' }, chapter: { key: 'x2', number: 2, locked: true } } }]);
  });
});

describe('core adapter: categories and history', () => {
  it('a renamed category keeps its series (moved before the list is saved); history removal passes through', async () => {
    const calls: { method: string; args: unknown }[] = [];
    let lib = { entries: [{ sourceId: 'src', key: 'k1', title: 'One', categories: ['Reading', 'Later'], addedAt: 1 }], categories: ['Reading', 'Later'] };
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push({ method, args });
      if (method === 'manga.library.setCategories') lib = { ...lib, categories: (args as { categories: string[] }).categories };
      // Update Checks › Don't Check These Categories: Later (renamed), Reading (deleted below), Default.
      if (method === 'updates.sections.get') return Promise.resolve({ skipCategories: ['Later', 'Reading', ''] } as T);
      return Promise.resolve((method.startsWith('manga.library') ? lib : { removed: 1 }) as T);
    };
    const out = (await coreAnswer(call, 'manga.library.setCategories', { categories: [{ id: 'Later', name: 'Someday' }, { id: 'new:x', name: 'Done' }] })) as MangaLibrary;
    expect(calls.map((c) => c.method)).toEqual(['manga.library.get', 'manga.library.setCategory', 'updates.sections.get', 'updates.sections.set', 'manga.library.setCategories']);
    expect(calls[1]?.args).toEqual({ sourceId: 'src', key: 'k1', categories: ['Reading', 'Someday'] });
    // The skip list follows the rename and forgets the deleted category.
    expect(calls[3]?.args).toEqual({ section: 'manga', settings: { skipCategories: ['Someday', ''] } });
    expect(calls[4]?.args).toEqual({ categories: ['Someday', 'Done'] });
    expect(out.categories).toEqual([{ id: 'Someday', name: 'Someday' }, { id: 'Done', name: 'Done' }]);
    await coreAnswer(call, 'manga.history.remove', { all: true });
    expect(calls.at(-1)).toEqual({ method: 'manga.history.remove', args: { all: true } });
    await coreAnswer(call, 'manga.history.remove', { sourceId: 'src', key: 'k1' });
    expect(calls.at(-1)).toEqual({ method: 'manga.history.remove', args: { sourceId: 'src', key: 'k1' } });
  });
});

describe('demo provider', () => {
  beforeEach(() => resetDemo());

  it('Resume follows the last-opened chapter; Mark as Unread on it starts over (same as the core)', async () => {
    const ref = { sourceId: 'demo-webtoon', key: 's0' };
    await demoCall('manga.progress.set', { ...ref, chapterKey: 'c2', page: 0, pageCount: 10 });
    expect(await demoCall('manga.progress.last', ref)).toEqual({ chapterKey: 'c2' });
    await demoCall('manga.progress.mark', { ...ref, chapterKeys: ['c1'], read: false });
    expect(await demoCall('manga.progress.last', ref)).toEqual({ chapterKey: 'c2' });
    await demoCall('manga.progress.mark', { ...ref, chapterKeys: ['c1', 'c2'], read: false });
    expect(await demoCall('manga.progress.last', ref)).toEqual({});
    const lib = await demoCall<MangaLibrary>('manga.library.get');
    expect(lib.entries.find((e) => e.sourceId === 'demo-webtoon' && e.key === 's0')).toBeDefined();
    expect(lib.entries.find((e) => e.sourceId === 'demo-webtoon' && e.key === 's0')?.lastChapterKey).toBeUndefined();
    // Opening a chapter again brings it back.
    await demoCall('manga.progress.set', { ...ref, chapterKey: 'c3', page: 1, pageCount: 10 });
    expect(await demoCall('manga.progress.last', ref)).toEqual({ chapterKey: 'c3' });
  });

  it('has three sources with filters, a seeded library and readable pages; a locked chapter says so', async () => {
    const sources = await demoCall<MangaSource[]>('manga.sources');
    expect(sources.map((s) => s.id)).toEqual(['demo-webtoon', 'demo-manga', 'demo-color']);
    expect((await demoCall<unknown[]>('manga.filters', { sourceId: 'demo-manga' })).length).toBeGreaterThan(0);
    const lib = await demoCall<MangaLibrary>('manga.library.get');
    expect(lib.entries.length).toBe(5);
    const pages = await demoCall<MangaPageImage[]>('manga.pages', { sourceId: 'demo-webtoon', key: 's0', chapterKey: 'c1' });
    expect(pages.length).toBeGreaterThan(3);
    expect(pages[0]?.url).toMatch(/^data:image\/svg\+xml/);
    await expect(demoCall('manga.add', { url: 'https://example.test/x.aix' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('categories: rename keeps series, delete sends them to Default; history can be cleared', async () => {
    const lib = await demoCall<MangaLibrary>('manga.library.get');
    const reading = lib.categories.find((c) => c.name === 'Reading');
    expect(reading).toBeDefined();
    const next = await demoCall<MangaLibrary>('manga.library.setCategories', { categories: [{ id: reading?.id, name: 'Now Reading' }, { id: 'new:1', name: 'Done' }] });
    expect(next.categories.map((c) => c.name)).toEqual(['Now Reading', 'Done']);
    expect(next.entries.filter((e) => e.categoryIds.includes(reading?.id ?? '')).length).toBeGreaterThan(0);
    expect(next.entries.some((e) => e.categoryIds.some((c) => !next.categories.some((x) => x.id === c)))).toBe(false);
    await demoCall('manga.history.remove', { all: true });
    expect(await demoCall<unknown[]>('manga.history.list', { limit: 10 })).toEqual([]);
  });

  it('progress, marks and Continue', async () => {
    await demoCall('manga.progress.set', { sourceId: 'demo-manga', key: 's3', chapterKey: 'c2', page: 4, pageCount: 9 });
    expect(await demoCall('manga.progress.last', { sourceId: 'demo-manga', key: 's3' })).toEqual({ chapterKey: 'c2' });
    await demoCall('manga.progress.mark', { sourceId: 'demo-manga', key: 's3', chapterKeys: ['c1'], read: true });
    const ch = await demoCall<MangaChapter[]>('manga.chapters', { sourceId: 'demo-manga', key: 's3' });
    expect(ch.find((c) => c.key === 'c1')?.read).toBe(true);
    expect(ch.find((c) => c.key === 'c2')?.lastPage).toBe(4);
  });
});

describe('lazy Manhwa script split', () => {
  it('compiles the screens into the script and keeps the loader, shared signals and types in the main bundle', () => {
    const m = (f: string): string => path.join(root, 'src', 'ui', 'manga', f);
    expect(inChunk(m('series.tsx'))).toBe(true);
    expect(inChunk(m('manga.css'))).toBe(true);
    expect(inChunk(m('lazy.tsx'))).toBe(false);
    expect(inChunk(m('state.ts'))).toBe(false);
    expect(inChunk(m('shared-registry.ts'))).toBe(false);
    expect(inChunk(path.join(root, 'src', 'ui', 'shell', 'app.tsx'))).toBe(false);
  });

  it('puts the rarely used screens and the demo in sub-chunks the section scripts load, and nothing in two scripts', () => {
    const m = (f: string): string => path.join(root, 'src', 'ui', 'manga', f);
    const a = (f: string): string => path.join(root, 'src', 'ui', 'anime', f);
    const core = (...p: string[]): string => path.join(root, 'src', 'core', ...p);
    // ui-manga-more.js / ui-manga-demo.js
    for (const f of [m('settings.tsx'), m('downloads-screen.tsx'), m('sources-settings.tsx'), m('categories.tsx')]) {
      expect(inChunk(f, MANGA_MORE_CHUNK)).toBe(true);
      expect(inChunk(f)).toBe(false);
    }
    for (const f of [m('demo.ts'), m('demo-downloads.ts'), core('manga', 'downloads.ts'), core('manga', 'download-settings.ts')]) {
      expect(inChunk(f, MANGA_DEMO_CHUNK)).toBe(true);
      expect(inChunk(f)).toBe(false);
    }
    // More itself, the data and the queue stay in ui-manga.js (the sub-chunks take them from it).
    for (const f of [m('more.tsx'), m('data.ts'), m('downloads.ts')]) {
      expect(inChunk(f)).toBe(true);
      expect(inChunk(f, MANGA_MORE_CHUNK)).toBe(false);
    }
    // ui-anime-more.js / ui-anime-demo.js
    for (const f of [a('settings.tsx'), a('settings.css'), a('downloads-screen.tsx')]) {
      expect(inChunk(f, ANIME_MORE_CHUNK)).toBe(true);
      expect(inChunk(f, ANIME_CHUNK)).toBe(false);
    }
    expect(inChunk(a('demo.ts'), ANIME_DEMO_CHUNK)).toBe(true);
    expect(inChunk(a('demo.ts'), ANIME_CHUNK)).toBe(false);
    // ui-anime-demo-engine.js (2026-12-11): the engine the demo runs, registered for ui-anime-demo.js (`uses`).
    for (const f of [core('anime', 'service.ts'), core('anime', 'downloads.ts'), core('media', 'rate.ts'), core('updates', 'round-robin.ts')]) {
      expect(inChunk(f, ANIME_DEMO_ENGINE_CHUNK)).toBe(true);
      expect(inChunk(f, ANIME_DEMO_CHUNK)).toBe(false);
      expect(inChunk(f, ANIME_CHUNK)).toBe(false);
    }
    expect(ANIME_DEMO_CHUNK.uses).toBe(ANIME_DEMO_ENGINE_CHUNK);
    expect(ANIME_DEMO_ENGINE_CHUNK.provides && inChunk(ANIME_DEMO_ENGINE_CHUNK.provides, ANIME_DEMO_ENGINE_CHUNK)).toBe(true);
    // ui-anime-player.js (2026-12-11): the page's own player (older app, PC test shell, demo).
    expect(inChunk(a('web-player.tsx'), ANIME_PLAYER_CHUNK)).toBe(true);
    expect(inChunk(a('web-player.tsx'), ANIME_CHUNK)).toBe(false);
    for (const f of [a('more.tsx'), a('player.ts'), a('player-lazy.tsx'), a('demo-store.ts'), core('anime', 'playback.ts'), core('anime', 'subtitles.ts')]) expect(inChunk(f, ANIME_CHUNK)).toBe(true);
    // ui-manga-reader.js (2026-12-11): the reader and its page images; its loader and the logic the series page and
    // settings share stay in ui-manga.js.
    for (const f of [m('reader.tsx'), m('page-img.tsx'), m('crop.ts'), m('auto-scroll.ts'), m('page-src.ts')]) {
      expect(inChunk(f, MANGA_READER_CHUNK)).toBe(true);
      expect(inChunk(f)).toBe(false);
    }
    for (const f of [m('reader-lazy.tsx'), m('reader-logic.ts'), m('reader-prefs.ts')]) {
      expect(inChunk(f)).toBe(true);
      expect(inChunk(f, MANGA_READER_CHUNK)).toBe(false);
    }
    // No file is compiled into two sub-chunks of one section (Manhwa and Anime each have their own Migrate copy), and
    // every script name is unique.
    for (const s of SUB_CHUNKS) for (const f of s.files ?? []) expect(SUB_CHUNKS.filter((o) => o.parent === s.parent && inChunk(f, o)).map((o) => o.name)).toEqual([s.name]);
    expect(new Set(UI_CHUNKS.map((c) => c.script)).size).toBe(UI_CHUNKS.length);
    // ui-manga-migrate.js / ui-anime-migrate.js: each section's Migrate screens with their own copy of the shared screen.
    const mig = (f: string): string => path.join(root, 'src', 'ui', 'migrate', f);
    for (const f of [m('migrate.tsx'), mig('migrate-screen.tsx'), mig('lines.ts')]) {
      expect(inChunk(f, MANGA_MIGRATE_CHUNK)).toBe(true);
      expect(inChunk(f)).toBe(false);
      expect(inChunk(f, MANGA_MORE_CHUNK)).toBe(false);
    }
    for (const f of [a('migrate.tsx'), mig('migrate-screen.tsx'), mig('lines.ts')]) {
      expect(inChunk(f, ANIME_MIGRATE_CHUNK)).toBe(true);
      expect(inChunk(f, ANIME_CHUNK)).toBe(false);
    }
    // ui-manga-browse.js: the Browse tab, search and a genre's grid with the merged-grid engine they share
    // (discover.tsx), and the chapter-count bar and sheet (the Library opens them through it); the count store and
    // filter logic stay in ui-manga.js (the Library and the tiles' counts).
    const disc = (f: string): string => path.join(root, 'src', 'ui', 'discover', f);
    for (const f of [m('browse.tsx'), m('browse.css'), m('browse-header.ts'), m('search.tsx'), m('discover.tsx'), m('genre-grid.ts'), m('count-controls.tsx'), disc('home.tsx'), disc('count-sheet.tsx'), disc('count-bar.tsx'), disc('count-range.ts')]) {
      expect(inChunk(f, MANGA_BROWSE_CHUNK)).toBe(true);
      expect(inChunk(f)).toBe(false);
    }
    for (const f of [m('counts.ts'), disc('count-filter.ts'), disc('count-cache.ts'), disc('count-ui.tsx')]) expect(inChunk(f)).toBe(true);
  });
});
