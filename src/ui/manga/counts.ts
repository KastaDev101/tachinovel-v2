/**
 * Manhwa's chapter counts for the count filter (src/ui/discover/count-filter.ts): what a listing said (sources whose
 * list gives `chapterCount`), what the library knows (its entries carry the count of the last chapter list seen), and
 * what the background counter found (manga.chapterCount: the chapter list in the core's background lane, counted;
 * kept 3 days in tachinovel.v2.manga.counts). A series on several sources (one tile) counts as the most any of them
 * has.
 */
import { createCountStore, type CountJob } from '../discover/count-cache.ts';
import { mangaCall, mangaLibrary } from './data.ts';
import type { MangaLibraryEntry, MangaSummary } from './types.ts';

export const mangaCounts = createCountStore('tachinovel.v2.manga.counts');

const key = (m: Pick<MangaSummary, 'sourceId' | 'key'>): string => `${m.sourceId}:${m.key}`;

let libMap: { entries: readonly MangaLibraryEntry[]; m: Map<string, number> } | null = null;
function libraryCount(id: string): number | undefined {
  const entries = mangaLibrary.value?.entries;
  if (!entries) return undefined;
  if (libMap?.entries !== entries) {
    const m = new Map<string, number>();
    for (const e of entries) if (e.chapterCount !== undefined && e.chapterCount > 0) m.set(key(e), e.chapterCount);
    libMap = { entries, m };
  }
  return libMap.m.get(id);
}

/** One listing's count if known: the list's own, the library's, else a counted one younger than `maxAge`. */
export function mangaCountOf(m: MangaSummary, maxAge?: number): number | undefined {
  if (m.chapterCount !== undefined) return m.chapterCount;
  const id = key(m);
  return libraryCount(id) ?? mangaCounts.get(id, maxAge);
}

/** A series' count from its listings (the most any source has), or undefined while none is known. */
export function seriesCount(items: readonly MangaSummary[], maxAge?: number): number | undefined {
  let best: number | undefined;
  for (const m of items) {
    const n = mangaCountOf(m, maxAge);
    if (n !== undefined && (best === undefined || n > best)) best = n;
  }
  return best;
}

/** Counting one listing in the background (its chapter list, counted by the core adapter / the demo). */
export function countJob(m: MangaSummary): CountJob {
  return {
    id: key(m),
    sourceId: m.sourceId,
    run: () => mangaCall<{ count?: number }>('manga.chapterCount', { sourceId: m.sourceId, key: m.key, title: m.title }).then((r) => (typeof r.count === 'number' ? r.count : null)),
  };
}
