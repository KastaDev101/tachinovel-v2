/**
 * Library gaps (2026-12-11, USER_TESTS.md #2, #5, #7, #14, #15, #21 and the update-check skip settings): the pure
 * parts and the core paths they act through.
 *   - Resume on the Manhwa series page = the Library's Continue (last-opened chapter); Mark as Unread still starts over.
 *   - The update check's skip rules (settings cleaned, the rule, and MangaService.updateUnits honouring them).
 *   - Library Sort & Filter: Source Missing, New Since Last Check, ascending / descending, display and columns.
 *   - Anime: what a pull found (toast text), the download size before queueing.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';
import { cleanUpdateSettings, DEFAULT_UPDATE_SETTINGS, skipForUpdate } from '../src/core/updates/section-updates.ts';
import type { AnimeDownload, AnimeLibraryEntry } from '../src/core/anime/contract.ts';
import { resumeChapter } from '../src/ui/manga/reader-logic.ts';
import { cleanView, goneEntries, passesFilters, pickSort, sortArrow, sortEntries } from '../src/ui/manga/library-view.ts';
import type { MangaChapter, MangaLibraryEntry } from '../src/ui/manga/types.ts';
import { cleanAnimeView, pickAnimeSort, showMatches, showPasses, sortShows } from '../src/ui/anime/library-view.ts';
import { estimateDownloadBytes } from '../src/ui/anime/download-size.ts';
import { updateCheckText } from '../src/ui/shell/update-result.ts';

function store(): FileStore {
  const files = new Map<string, string>();
  return {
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
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** A MangaService with memory stores and no sources (progress, library and updateUnits need none); `installed`: what sources() answers. */
function service(installed: string[] = []): MangaService {
  let now = Date.UTC(2026, 11, 11, 3);
  const deps = { local: store(), synced: store(), log: () => undefined, now: () => (now += 1000) } as unknown as MangaServiceDeps;
  const svc = new MangaService(deps);
  // Stand-in for the installed-sources index (no engine in this test).
  (svc as unknown as { sources: () => Promise<{ id: string }[]> }).sources = () => Promise.resolve(installed.map((id) => ({ id })));
  return svc;
}

/** Newest first, like manga.chapters. */
const chapters = (n: number, marks: Record<number, Partial<MangaChapter>> = {}): MangaChapter[] =>
  Array.from({ length: n }, (_, i) => n - i).map((k) => ({ key: `c${k}`, title: `Chapter ${k}`, number: k, ...marks[k] }));

describe('Manhwa series page: Resume = the Library’s Continue', () => {
  it('the bug: ch 1 opened, Next, ch 2 left on its first page → Resume Chapter 2 (was Start Reading Chapter 1)', () => {
    const list = chapters(5);
    expect(resumeChapter(list).chapter?.key).toBe('c1');
    expect(resumeChapter(list, 'c2')).toEqual({ chapter: list.find((c) => c.key === 'c2'), started: true });
  });
  it('the last-opened chapter read → the first unread one after it; locked ones skipped', () => {
    const list = chapters(5, { 1: { read: true }, 2: { read: true }, 3: { locked: true } });
    expect(resumeChapter(list, 'c2').chapter?.key).toBe('c4');
  });
  it('a last key no longer in the list falls back to the old rules', () => {
    const list = chapters(3, { 1: { read: true } });
    expect(resumeChapter(list, 'gone').chapter?.key).toBe('c2');
  });
  it('core: Mark as Unread on the last-opened chapter forgets it, so Resume / Continue start over', async () => {
    const svc = service();
    await svc.libraryAdd('src', { key: 'm', title: 'M' });
    await svc.progressSet({ sourceId: 'src', key: 'm', chapter: { key: 'c2', number: 2 }, page: 0, pages: 10 });
    expect((await svc.progressGet('src', 'm')).lastChapterKey).toBe('c2');
    // Marking another chapter keeps it.
    await svc.progressMark('src', 'm', [{ key: 'c1', number: 1 }], false);
    expect((await svc.progressGet('src', 'm')).lastChapterKey).toBe('c2');
    // Selecting all → Mark as Unread (c2 already unread: still forgotten).
    await svc.progressMark('src', 'm', [{ key: 'c1', number: 1 }, { key: 'c2', number: 2 }], false);
    expect((await svc.progressGet('src', 'm')).lastChapterKey).toBeUndefined();
    const list = chapters(3);
    expect(resumeChapter(list, (await svc.progressGet('src', 'm')).lastChapterKey)).toEqual({ chapter: list[2], started: false });
  });
});

describe('update checks: skip categories, unstarted and unread series', () => {
  it('settings: defaults off, cleaned, and kept by a partial patch', () => {
    expect(DEFAULT_UPDATE_SETTINGS).toMatchObject({ skipUnstarted: false, skipUnread: false, skipCategories: [] });
    const s = cleanUpdateSettings({ skipUnstarted: true, skipCategories: ['Done', 'Done', 3, ''] });
    expect(s).toMatchObject({ skipUnstarted: true, skipUnread: false, skipCategories: ['Done', ''] });
    expect(cleanUpdateSettings({ skipUnread: true }, s)).toMatchObject({ skipUnstarted: true, skipUnread: true, skipCategories: ['Done', ''] });
  });
  it('the rule: a series in several categories is skipped only when all are skipped; [] = Default', () => {
    expect(skipForUpdate({ started: false, unread: 0 }, { skipUnstarted: true })).toBe(true);
    expect(skipForUpdate({ started: true, unread: 3 }, { skipUnread: true })).toBe(true);
    expect(skipForUpdate({ started: true, unread: 0, categories: [] }, { skipCategories: [''] })).toBe(true);
    expect(skipForUpdate({ started: true, unread: 0, categories: ['Done', 'Reading'] }, { skipCategories: ['Done'] })).toBe(false);
    expect(skipForUpdate({ started: true, unread: 0, categories: ['Done'] }, { skipCategories: ['Done'] })).toBe(true);
    expect(skipForUpdate({ started: false, unread: 9, categories: ['Done'] }, {})).toBe(false);
  });
  it('MangaService.updateUnits (pull to refresh and the background run) leaves out what the settings skip', async () => {
    const svc = service(['src']);
    await svc.libraryAdd('src', { key: 'fresh', title: 'Never opened' }, []);
    await svc.libraryAdd('src', { key: 'reading', title: 'Reading' }, ['Reading']);
    await svc.libraryAdd('src', { key: 'done', title: 'Done' }, ['Done']);
    await svc.progressSet({ sourceId: 'src', key: 'reading', chapter: { key: 'r1', number: 1 }, page: 2, pages: 5 });
    await svc.progressSet({ sourceId: 'src', key: 'done', chapter: { key: 'd1', number: 1 }, page: 4, pages: 5 });
    const ids = async (skip: Parameters<typeof skipForUpdate>[1]): Promise<string[]> => (await svc.updateUnits({ skip })).map((u) => u.entry.key).sort();
    expect(await ids({})).toEqual(['done', 'fresh', 'reading']);
    expect(await ids({ skipUnstarted: true })).toEqual(['done', 'reading']);
    expect(await ids({ skipCategories: ['Done'] })).toEqual(['fresh', 'reading']);
    expect(await ids({ skipCategories: [''] })).toEqual(['done', 'reading']);
  });
});

const entry = (key: string, o: Partial<MangaLibraryEntry> = {}): MangaLibraryEntry => ({ sourceId: 'src', key, title: key, addedAt: 0, categoryIds: [], unread: 0, ...o });

describe('Manhwa Library Sort & Filter', () => {
  it('Source Missing keeps only series whose source is gone (then Select All → Migrate)', () => {
    const list = [entry('a'), entry('b', { sourceId: 'tm-old' })];
    const gone = goneEntries(list, new Set(['src']));
    expect(list.filter((e) => passesFilters(e, ['gone'], { fresh: new Set(), gone })).map((e) => e.key)).toEqual(['b']);
  });
  it('Unread ≠ New Since Last Check: new needs unread chapters an update check found', () => {
    const fresh = new Set(['src:b']);
    const list = [entry('a', { unread: 4 }), entry('b', { unread: 1 }), entry('c', { unread: 0 })];
    const keep = (f: 'unread' | 'new'): string[] => list.filter((e) => passesFilters(e, [f], { fresh, gone: new Set() })).map((e) => e.key);
    expect(keep('unread')).toEqual(['a', 'b']);
    expect(keep('new')).toEqual(['b']);
  });
  it('tap the selected sort again to reverse it; unknown chapter counts stay last', () => {
    const list = [entry('Beta', { chapterCount: 5 }), entry('alpha', { chapterCount: 50 }), entry('Gamma')];
    expect(sortEntries(list, 'alpha').map((e) => e.key)).toEqual(['alpha', 'Beta', 'Gamma']);
    expect(sortEntries(list, 'alpha', true).map((e) => e.key)).toEqual(['Gamma', 'Beta', 'alpha']);
    expect(sortEntries(list, 'chapters', true).map((e) => e.key)).toEqual(['Beta', 'alpha', 'Gamma']);
    const v = cleanView({ sort: 'alpha' });
    expect(pickSort(v, 'alpha')).toEqual({ sort: 'alpha', reverse: true });
    expect(pickSort({ ...v, reverse: true }, 'added')).toEqual({ sort: 'added', reverse: false });
    expect(sortArrow(v)).toBe('arrow.up');
  });
  it('display and columns: saved views without them get the defaults; columns clamped 2-5', () => {
    expect(cleanView({ sort: 'unread', filters: ['new', 'x'] })).toEqual({ sort: 'unread', reverse: false, filters: ['new'], category: '', display: 'comfortable', columns: 3 });
    expect(cleanView({ display: 'list', columns: 9 })).toMatchObject({ display: 'list', columns: 5 });
  });
});

const show = (key: string, o: Partial<AnimeLibraryEntry> = {}): AnimeLibraryEntry => ({ sourceId: 'src', key, name: key, title: { english: key }, ids: {}, list: 'watching', addedAt: 0, watched: 0, ...o });

describe('Anime Library Sort & Filter, pull result, download size', () => {
  it('filters and reversible sort', () => {
    const list = [show('B', { episodes: 12, watched: 12 }), show('A', { episodes: 24, watched: 3, nextEpisode: 4 }), show('C')];
    const ctx = (e: AnimeLibraryEntry) => ({ ref: e.key, fresh: new Set(['C']), gone: new Set(['B']) });
    expect(list.filter((e) => showPasses(e, ['unwatched'], ctx(e))).map((e) => e.key)).toEqual(['A']);
    expect(list.filter((e) => showPasses(e, ['new'], ctx(e))).map((e) => e.key)).toEqual(['C']);
    expect(list.filter((e) => showPasses(e, ['gone'], ctx(e))).map((e) => e.key)).toEqual(['B']);
    expect(sortShows(list, 'alpha', true).map((e) => e.key)).toEqual(['C', 'B', 'A']);
    expect(sortShows(list, 'left').map((e) => e.key)).toEqual(['A', 'B', 'C']);
    expect(pickAnimeSort(cleanAnimeView({ sort: 'left' }), 'left')).toEqual({ sort: 'left', reverse: true });
    expect(showMatches(show('x', { name: 'Frieren', title: { romaji: 'Sousou no Frieren' } }), 'sousou')).toBe(true);
  });
  it('the pull says what it found, in shows', () => {
    expect(updateCheckText({ newChapters: 2, failed: 0 }, 'episode', 'show')).toBe('2 new episodes found');
    expect(updateCheckText({ newChapters: 0, failed: 1 }, 'episode', 'show')).toBe('No new episodes · 1 show couldn’t be checked');
    expect(updateCheckText({ newChapters: 0, failed: 0 }, 'episode', 'show')).toBe('Your library is up to date');
  });
  it('download size from episodes saved at that quality (this show first); unknown without any', () => {
    const dl = (o: Partial<AnimeDownload>): AnimeDownload => ({ id: 'x', sourceId: 'src', key: 'k', name: 'K', episode: 1, audio: 'sub', quality: '1080', status: 'done', progress: 1, bytes: 0, addedAt: 0, tries: 0, ...o });
    const saved = [dl({ bytes: 240e6, duration: 1440 }), dl({ key: 'other', bytes: 999e6, duration: 1440 }), dl({ bytes: 50e6, duration: 1440, quality: '480' })];
    const eps = [{ duration: 1440 }, { duration: 720 }, {}];
    // 240 MB per 1440 s at 1080 (this show only): 240 + 120 + 240 (no length: the average saved episode).
    expect(estimateDownloadBytes(eps, saved, { sourceId: 'src', key: 'k' }, '1080')).toBe(600e6);
    expect(estimateDownloadBytes(eps, saved, { sourceId: 'src', key: 'k' }, '720')).toBeNull();
  });
});
