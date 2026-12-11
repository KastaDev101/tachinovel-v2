/**
 * Manhwa › Library's view (Sort & Filter sheet: Filter · Sort · Display, like Web Novels'): which series pass the
 * filters, their order (tap the selected sort again to reverse it), and the grid's look (comfortable / compact / list,
 * 2-5 columns). Kept in localStorage `tachinovel.v2.manga.libraryView` (in backups: core/backup/ui-keys.ts).
 * Pure (no UI imports): unit-tested in Node.
 */
import type { MangaLibraryEntry } from './types.ts';

export type Sort = 'lastRead' | 'updated' | 'alpha' | 'unread' | 'added' | 'chapters';
/**
 * unread: any chapter not read yet. new: unread chapters an update check found this week (data.ts mangaFreshSeries;
 * a tapped notification sets it). gone: the series' source isn't installed ("Source removed" / "Source missing"), so
 * Select All → Migrate moves them all.
 */
export type Filter = 'unread' | 'completed' | 'downloaded' | 'new' | 'gone';
export type Display = 'comfortable' | 'compact' | 'list';

export const SORT_LABEL: Record<Sort, string> = { lastRead: 'Last Read', updated: 'Last Updated', alpha: 'Alphabetical', unread: 'Unread Count', added: 'Date Added', chapters: 'Chapter Count' };
export const FILTERS: readonly Filter[] = ['unread', 'new', 'completed', 'downloaded', 'gone'];
export const VIEW_KEY = 'tachinovel.v2.manga.libraryView';
export const MIN_COLUMNS = 2;
export const MAX_COLUMNS = 5;

export interface View {
  sort: Sort;
  /** The selected sort tapped again: its order reversed (A→Z becomes Z→A, newest first becomes oldest first). */
  reverse: boolean;
  filters: Filter[];
  category: string;
  display: Display;
  columns: number;
}

export const DEFAULT_VIEW: View = { sort: 'lastRead', reverse: false, filters: [], category: '', display: 'comfortable', columns: 3 };

/** A saved view, checked field by field (older saves lack reverse / display / columns). */
export function cleanView(raw: unknown): View {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof View, unknown>>;
  const cols = typeof v.columns === 'number' ? Math.round(v.columns) : DEFAULT_VIEW.columns;
  return {
    sort: typeof v.sort === 'string' && v.sort in SORT_LABEL ? (v.sort as Sort) : 'lastRead',
    reverse: v.reverse === true,
    filters: Array.isArray(v.filters) ? FILTERS.filter((f) => (v.filters as unknown[]).includes(f)) : [],
    category: typeof v.category === 'string' ? v.category : '',
    display: v.display === 'compact' || v.display === 'list' ? v.display : 'comfortable',
    columns: Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, cols)),
  };
}

export function readView(): View {
  try {
    return cleanView(JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}'));
  } catch {
    return { ...DEFAULT_VIEW };
  }
}

/** Tapping a sort: the selected one again reverses it; another one starts in its natural order. */
export function pickSort(view: View, sort: Sort): Pick<View, 'sort' | 'reverse'> {
  return view.sort === sort ? { sort, reverse: !view.reverse } : { sort, reverse: false };
}

/** Which way the selected sort runs now (the sheet's arrow): A→Z is "up", the others start "down" (newest / most first). */
export function sortArrow(view: View): 'arrow.up' | 'arrow.down' {
  const naturalUp = view.sort === 'alpha';
  return naturalUp !== view.reverse ? 'arrow.up' : 'arrow.down';
}

/** Library series whose source is not installed (`installed` null = the source list has not loaded: none). */
export function goneEntries(list: readonly MangaLibraryEntry[], installed: ReadonlySet<string> | null): Set<string> {
  return new Set(installed ? list.filter((e) => !installed.has(e.sourceId)).map((e) => `${e.sourceId}:${e.key}`) : []);
}

/** Sorted copy. `reverse` flips the order; a series whose chapter count isn't known stays last either way. */
export function sortEntries(list: readonly MangaLibraryEntry[], sort: Sort, reverse = false): MangaLibraryEntry[] {
  const by: Record<Sort, (a: MangaLibraryEntry, b: MangaLibraryEntry) => number> = {
    lastRead: (a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.addedAt - a.addedAt,
    updated: (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    alpha: (a, b) => a.title.localeCompare(b.title),
    unread: (a, b) => b.unread - a.unread,
    added: (a, b) => b.addedAt - a.addedAt,
    chapters: (a, b) => (b.chapterCount ?? 0) - (a.chapterCount ?? 0),
  };
  const cmp = by[sort];
  const sign = reverse ? -1 : 1;
  return [...list].sort((a, b) => {
    if (sort === 'chapters' && (a.chapterCount === undefined) !== (b.chapterCount === undefined)) return a.chapterCount === undefined ? 1 : -1;
    return sign * cmp(a, b);
  });
}

/** Whether a series passes the Filter rows (all of the checked ones). */
export function passesFilters(e: MangaLibraryEntry, filters: readonly Filter[], ctx: { fresh: ReadonlySet<string>; gone: ReadonlySet<string> }): boolean {
  const k = `${e.sourceId}:${e.key}`;
  for (const f of filters) {
    if (f === 'unread' && !(e.unread > 0)) return false;
    if (f === 'completed' && e.status !== 'completed') return false;
    if (f === 'downloaded' && !((e.downloaded ?? 0) > 0)) return false;
    if (f === 'new' && !(e.unread > 0 && ctx.fresh.has(k))) return false;
    if (f === 'gone' && !ctx.gone.has(k)) return false;
  }
  return true;
}
