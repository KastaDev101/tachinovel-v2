/**
 * Web Novels › Browse home data (browse.tsx): Popular and Latest rows merged from your sources (each source's first
 * page, round-robin, at most 20), the genres those sources can search, and Read Now for a featured novel. Everything
 * comes from the sources' own lists through the core (browse.list, sources.filters), never a guess: a source that
 * fails is recorded in v1's source health (its card then says "Couldn't load") and simply adds nothing.
 */
import type { SourceInfo } from '@v1/shared/contracts/domain.ts';
import type { BrowseItem } from '@v1/shared/contracts/protocol.ts';
import type { Filters } from '@v1/shared/lnreader/filters.ts';
import { bridge, toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { nextToRead } from '@v1/ui/lib/chapters.ts';
import { interleave } from '@v1/ui/lib/genre-recommend.ts';
import { genreCandidates } from '@v1/ui/lib/genre-match.ts';
import { createFiltersCache, createLimiter, type Limiter } from '@v1/ui/lib/genre-search.ts';
import { recordSourceHealth } from '@v1/ui/screens/browse.tsx';
import { openNovel, openReader } from '@v1/ui/state/nav.ts';
import { library } from '@v1/ui/state/store.ts';

/** How many sources fill the rows (pinned and recently used first). */
export const HOME_SOURCES = 8;
/** Items per row. */
export const ROW_MAX = 20;
/** Genre chips on the home (the rest are one tap away in the Genres sheet). */
export const GENRE_CHIPS = 16;

export interface NovelHome {
  popular: BrowseItem[] | null;
  latest: BrowseItem[] | null;
  /** Genre names, the most widely searchable first. */
  genres: string[] | null;
  /** Every source failed because the phone is offline. */
  offline: boolean;
}

export const LOADING: NovelHome = { popular: null, latest: null, genres: null, offline: false };

export const itemKey = (it: { pluginId: string; path: string }): string => `${it.pluginId}:${it.path}`;

/** Filter definitions per source and version, for the whole session (shared by every home load). */
const filtersCache = createFiltersCache(async (id) => bridge().call('sources.filters', { id }, { timeoutMs: 45_000 }));

interface ListArgs {
  pluginId: string;
  page: number;
  mode: 'popular' | 'latest';
  /** Not "using" the source (tools/v1-novel-browse.ts core patch). */
  quiet: boolean;
}

async function firstPage(s: SourceInfo, mode: 'popular' | 'latest', limiter: Limiter, alive: () => boolean, errors: UiError[]): Promise<BrowseItem[] | null> {
  try {
    const args: ListArgs = { pluginId: s.id, page: 1, mode, quiet: true };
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

/**
 * Loads the home for `list` (already ordered), reporting each part as it lands. Popular first, then Latest, then the
 * genres (filters are cached per source version), three requests at a time.
 */
export async function loadNovelHome(list: readonly SourceInfo[], set: (patch: Partial<NovelHome>) => void, alive: () => boolean): Promise<void> {
  const picks = list.slice(0, HOME_SOURCES);
  const limiter = createLimiter(3);
  const errors: UiError[] = [];
  const merge = (lists: (BrowseItem[] | null)[]): BrowseItem[] => interleave(lists.filter((l): l is BrowseItem[] => l !== null), itemKey, new Set(), ROW_MAX);
  const popular = Promise.all(picks.map((s) => firstPage(s, 'popular', limiter, alive, errors)));
  const latest = Promise.all(picks.map((s) => firstPage(s, 'latest', limiter, alive, errors)));
  const genres = Promise.all(
    list
      .filter((s) => s.hasFilters)
      .map(async (s) => {
        try {
          return filtersCache.has(s.id, s.version) ? await filtersCache.get(s.id, s.version) : await limiter.run(() => filtersCache.get(s.id, s.version));
        } catch (err) {
          recordSourceHealth(s.id, toUiError(err));
          return null;
        }
      }),
  );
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
