/**
 * Web Novels › Browse home data (browse.tsx): Popular and Latest rows merged from your sources (each source's first
 * page, round-robin, one tile per novel, at most 20), then a Popular in <genre> row for each of the 3 genres you read
 * most (each source's own filter for that genre), the genres those sources can search, and Read Now for a featured
 * novel. Everything comes from the sources' own lists through the core (browse.list, sources.filters, novel.get),
 * never a guess: a source that fails is recorded in v1's source health (its card then says "Couldn't load") and simply
 * adds nothing. The caller passes the discovery sources (discovery.ts: machine-translation ones left out when hidden).
 */
import type { LibraryEntry, SourceInfo } from '@v1/shared/contracts/domain.ts';
import type { BrowseItem } from '@v1/shared/contracts/protocol.ts';
import type { Filters } from '@v1/shared/lnreader/filters.ts';
import { bridge, toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { nextToRead } from '@v1/ui/lib/chapters.ts';
import type { FilterValues } from '@v1/ui/lib/filters.ts';
import { canonicalGenre, findGenreOption, genreCandidates, matchGenres } from '@v1/ui/lib/genre-match.ts';
import { readRecentGenres } from '@v1/ui/lib/genre-recent.ts';
import { createFiltersCache, createLimiter, type Limiter } from '@v1/ui/lib/genre-search.ts';
import { recordSourceHealth } from '@v1/ui/screens/browse.tsx';
import { openNovel, openReader } from '@v1/ui/state/nav.ts';
import { library } from '@v1/ui/state/store.ts';
import { interleaveNovels, topGenres } from './discovery.ts';

/** How many sources fill the rows (pinned and recently used first). */
export const HOME_SOURCES = 8;
/** Items per row. */
export const ROW_MAX = 20;
/** Genre chips on the home (the rest are one tap away in the Genres sheet). */
export const GENRE_CHIPS = 16;

/** A Popular in <genre> row: the genre as your sources spell it; `items` null while it loads. */
export interface GenreRow {
  genre: string;
  items: BrowseItem[] | null;
}

export interface NovelHome {
  popular: BrowseItem[] | null;
  latest: BrowseItem[] | null;
  /** Popular in <genre> rows (the genres you read most); null until known, [] with nothing read. */
  genreRows: GenreRow[] | null;
  /** Genre names, the most widely searchable first. */
  genres: string[] | null;
  /** Every source failed because the phone is offline. */
  offline: boolean;
}

export const LOADING: NovelHome = { popular: null, latest: null, genreRows: null, genres: null, offline: false };

/** How many recent reads shape the genres you read most (For You's taste window). */
export const TASTE_READS = 8;

export const itemKey = (it: { pluginId: string; path: string }): string => `${it.pluginId}:${it.path}`;

/** Filter definitions per source and version, for the whole session (shared by every home load). */
const filtersCache = createFiltersCache(async (id) => bridge().call('sources.filters', { id }, { timeoutMs: 45_000 }));

interface ListArgs {
  pluginId: string;
  page: number;
  mode: 'popular' | 'latest';
  /** Not "using" the source (tools/v1-novel-browse.ts core patch). */
  quiet: boolean;
  filters?: FilterValues;
}

async function firstPage(s: SourceInfo, mode: 'popular' | 'latest', limiter: Limiter, alive: () => boolean, errors: UiError[], filters?: FilterValues): Promise<BrowseItem[] | null> {
  try {
    const args: ListArgs = { pluginId: s.id, page: 1, mode, quiet: true, ...(filters ? { filters } : {}) };
    const page = await limiter.run(() => (alive() ? bridge().call('browse.list', args, { timeoutMs: 45_000 }) : Promise.resolve(null)));
    if (!page) return null;
    recordSourceHealth(s.id);
    return page.items;
  } catch (err) {
    const e = toUiError(err);
    errors.push(e);
    recordSourceHealth(s.id, e);
    return null;
  }
}

/** Genre names the sources can search, ordered by how many sources have each (then A–Z). */
export function genreNames(defs: readonly (Filters | null | undefined)[]): string[] {
  return genreCandidates(defs, [])
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .map((c) => c.label);
}

/** The library novels you read, most recent first (For You's seeds and taste: their genres are stored on the phone). */
export function recentReads(entries: readonly LibraryEntry[], max = TASTE_READS): LibraryEntry[] {
  return entries
    .filter((e) => e.lastReadAt !== undefined)
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0))
    .slice(0, max);
}

/** Genres of a library novel (its stored details: no site request), once per session. */
const genresOf = new Map<string, Promise<string[]>>();

function novelGenres(e: LibraryEntry, limiter: Limiter): Promise<string[]> {
  let p = genresOf.get(e.key);
  if (!p) {
    p = limiter
      .run(() => bridge().call('novel.get', { pluginId: e.pluginId, path: e.path }, { timeoutMs: 45_000 }))
      .then(
        (page) => page.details.genres,
        () => {
          genresOf.delete(e.key);
          return [];
        },
      );
    genresOf.set(e.key, p);
  }
  return p;
}

/**
 * Loads the home for `list` (already ordered), reporting each part as it lands. Popular first, then Latest, then the
 * genres (filters are cached per source version), then the Popular in <genre> rows; three requests at a time, all
 * through one limiter, so the genre rows never slow the first rows down.
 */
export async function loadNovelHome(list: readonly SourceInfo[], set: (patch: Partial<NovelHome>) => void, alive: () => boolean, reads: readonly LibraryEntry[] = []): Promise<void> {
  const picks = list.slice(0, HOME_SOURCES);
  const limiter = createLimiter(3);
  const errors: UiError[] = [];
  const merge = (lists: (BrowseItem[] | null)[]): BrowseItem[] => interleaveNovels(lists.filter((l): l is BrowseItem[] => l !== null), ROW_MAX);
  const popular = Promise.all(picks.map((s) => firstPage(s, 'popular', limiter, alive, errors)));
  const latest = Promise.all(picks.map((s) => firstPage(s, 'latest', limiter, alive, errors)));
  const searchable = list.filter((s) => s.hasFilters);
  const genres = Promise.all(
    searchable.map(async (s) => {
      try {
        return filtersCache.has(s.id, s.version) ? await filtersCache.get(s.id, s.version) : await limiter.run(() => filtersCache.get(s.id, s.version));
      } catch (err) {
        recordSourceHealth(s.id, toUiError(err));
        return null;
      }
    }),
  );
  // Queued behind Popular, Latest and the filters (the limiter is first come, first served).
  const readGenres = Promise.all(reads.map((e) => novelGenres(e, limiter)));
  const p = await popular;
  if (!alive()) return;
  set({ popular: merge(p) });
  const l = await latest;
  if (!alive()) return;
  // Offline everywhere: one quiet state instead of empty rows (errors from the two lists, every source failed).
  const offline = picks.length > 0 && [...p, ...l].every((x) => x === null) && errors.some((e) => e.offline);
  set({ latest: merge(l), offline });
  const g = await genres;
  if (!alive()) return;
  set({ genres: genreNames(g) });
  if (reads.length === 0 || offline) {
    set({ genreRows: [] });
    return;
  }
  // The genres you read most that a source here can search, spelled the way the first such source does.
  const top = topGenres(await readGenres, {
    key: canonicalGenre,
    searches: readRecentGenres(),
    supported: (genre) => {
      for (const f of g) {
        const m = findGenreOption(f, genre);
        if (m) return m.option.label;
      }
      return null;
    },
  });
  if (!alive()) return;
  const rows: GenreRow[] = top.map((genre) => ({ genre, items: null }));
  set({ genreRows: [...rows] });
  await Promise.all(
    rows.map(async (row, i) => {
      // The sources that can filter by it (genre search's matcher), in Sources order, as many as feed Popular.
      const able = searchable
        .map((s, j) => ({ s, found: matchGenres(g[j], [row.genre]) }))
        .filter((x): x is { s: SourceInfo; found: NonNullable<ReturnType<typeof matchGenres>> } => x.found !== null)
        .slice(0, HOME_SOURCES);
      const lists = await Promise.all(able.map(({ s, found }) => firstPage(s, 'popular', limiter, alive, [], found.values)));
      if (!alive()) return;
      rows[i] = { genre: row.genre, items: merge(lists) };
      set({ genreRows: [...rows] });
    }),
  );
}

/**
 * Read Now on a featured novel: where you stopped (library), else the novel's own resume point, else its first unread,
 * unlocked chapter. If the chapter list can't be read, the novel page opens instead (it shows the error and a Retry).
 */
export async function readNow(it: BrowseItem): Promise<void> {
  const entry = library.peek().find((e) => e.key === itemKey(it));
  if (entry?.lastChapterPath) {
    openReader(it.pluginId, it.path, entry.lastChapterPath, it.name);
    return;
  }
  try {
    const page = await bridge().call('novel.get', { pluginId: it.pluginId, path: it.path }, { timeoutMs: 45_000 });
    const i = page.lastRead ? page.chapters.findIndex((c) => c.path === page.lastRead?.chapterPath) : -1;
    const target = page.chapters[i >= 0 ? i : nextToRead(page.chapters)];
    if (target && !target.locked) openReader(it.pluginId, it.path, target.path, it.name);
    else openNovel(it);
  } catch {
    openNovel(it);
  }
}

/** A cover that may not load directly (the site forbids other pages using it): fetched by the core instead. */
export async function heroArt(pluginId: string, url: string): Promise<string | undefined> {
  const direct = await new Promise<boolean>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth > 0);
    img.onerror = () => resolve(false);
    img.src = url;
  });
  if (direct) return url;
  try {
    return (await bridge().call('covers.fetch', { pluginId, url }, { timeoutMs: 30_000 })).src;
  } catch {
    return undefined;
  }
}
