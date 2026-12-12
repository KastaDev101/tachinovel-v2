/**
 * Anime › Library's Sort & Filter (the same header set as Web Novels' and Manhwa's): which shows pass the filters and
 * their order (tap the selected sort again to reverse it). Kept in localStorage `tachinovel.v2.anime.libraryView` (in
 * backups: core/backup/ui-keys.ts). Pure (no UI imports): unit-tested in Node.
 */
import type { AnimeLibraryEntry } from '../../core/anime/contract.ts';

export type AnimeSort = 'lastWatched' | 'alpha' | 'added' | 'left' | 'episodes';
/**
 * unwatched: an episode left to watch. new: an episode an update check found this week, not watched yet. gone: the
 * show's source isn't installed ("Source removed"), so Select All → Migrate moves them all.
 */
export type AnimeFilter = 'unwatched' | 'new' | 'gone';

export const ANIME_SORT_LABEL: Record<AnimeSort, string> = { lastWatched: 'Last Watched', alpha: 'Alphabetical', added: 'Date Added', left: 'Episodes Left', episodes: 'Episode Count' };
export const ANIME_FILTER_LABEL: Record<AnimeFilter, string> = { unwatched: 'Unwatched', new: 'New Since Last Check', gone: 'Source Missing' };
export const ANIME_FILTERS: readonly AnimeFilter[] = ['unwatched', 'new', 'gone'];
export const ANIME_VIEW_KEY = 'tachinovel.v2.anime.libraryView';

export interface AnimeView {
  sort: AnimeSort;
  reverse: boolean;
  filters: AnimeFilter[];
}

export const DEFAULT_ANIME_VIEW: AnimeView = { sort: 'lastWatched', reverse: false, filters: [] };

export function cleanAnimeView(raw: unknown): AnimeView {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof AnimeView, unknown>>;
  return {
    sort: typeof v.sort === 'string' && v.sort in ANIME_SORT_LABEL ? (v.sort as AnimeSort) : 'lastWatched',
    reverse: v.reverse === true,
    filters: Array.isArray(v.filters) ? ANIME_FILTERS.filter((f) => (v.filters as unknown[]).includes(f)) : [],
  };
}

export function readAnimeView(): AnimeView {
  try {
    return cleanAnimeView(JSON.parse(localStorage.getItem(ANIME_VIEW_KEY) ?? '{}'));
  } catch {
    return { ...DEFAULT_ANIME_VIEW };
  }
}

export function saveAnimeView(v: AnimeView): void {
  try {
    localStorage.setItem(ANIME_VIEW_KEY, JSON.stringify(v));
  } catch {
    // kept for this run
  }
}

/** Episodes left to watch, when the episode count is known. */
const left = (e: AnimeLibraryEntry): number | undefined => (e.episodes !== undefined ? Math.max(0, e.episodes - e.watched) : undefined);

/** Sorted copy; `reverse` flips it. A show whose count isn't known stays last in the count sorts either way. */
export function sortShows(list: readonly AnimeLibraryEntry[], sort: AnimeSort, reverse = false): AnimeLibraryEntry[] {
  const num = (e: AnimeLibraryEntry): number | undefined => (sort === 'left' ? left(e) : sort === 'episodes' ? e.episodes : 0);
  const by: Record<AnimeSort, (a: AnimeLibraryEntry, b: AnimeLibraryEntry) => number> = {
    lastWatched: (a, b) => (b.lastWatchedAt ?? b.addedAt) - (a.lastWatchedAt ?? a.addedAt),
    alpha: (a, b) => (a.group?.name || a.name).localeCompare(b.group?.name || b.name),
    added: (a, b) => b.addedAt - a.addedAt,
    left: (a, b) => (num(b) ?? 0) - (num(a) ?? 0),
    episodes: (a, b) => (num(b) ?? 0) - (num(a) ?? 0),
  };
  const sign = reverse ? -1 : 1;
  return [...list].sort((a, b) => {
    if ((sort === 'left' || sort === 'episodes') && (num(a) === undefined) !== (num(b) === undefined)) return num(a) === undefined ? 1 : -1;
    return sign * by[sort](a, b);
  });
}

export function pickAnimeSort(view: AnimeView, sort: AnimeSort): Pick<AnimeView, 'sort' | 'reverse'> {
  return view.sort === sort ? { sort, reverse: !view.reverse } : { sort, reverse: false };
}

/** The selected sort's arrow: A→Z is "up", the others start "down" (newest / most first). */
export function animeSortArrow(view: AnimeView): 'arrow.up' | 'arrow.down' {
  return (view.sort === 'alpha') !== view.reverse ? 'arrow.up' : 'arrow.down';
}

/** Whether a show passes every checked filter. `fresh`: refs of shows with a new unwatched episode this week. */
export function showPasses(e: AnimeLibraryEntry, filters: readonly AnimeFilter[], ctx: { ref: string; fresh: ReadonlySet<string>; gone: ReadonlySet<string> }): boolean {
  for (const f of filters) {
    if (f === 'unwatched' && !(e.nextEpisode !== undefined || (left(e) ?? 0) > 0)) return false;
    if (f === 'new' && !ctx.fresh.has(ctx.ref)) return false;
    if (f === 'gone' && !ctx.gone.has(ctx.ref)) return false;
  }
  return true;
}

/** Search the library by any of a show's names. */
export function showMatches(e: AnimeLibraryEntry, q: string): boolean {
  if (!q) return true;
  return [e.name, e.group?.name, e.title.english, e.title.romaji, e.title.native].some((t) => typeof t === 'string' && t.toLowerCase().includes(q));
}
