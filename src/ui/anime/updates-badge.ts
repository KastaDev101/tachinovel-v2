/** The Anime New Episodes badge's rule (pure, unit-tested; data.ts keeps the seen time). Same rule as Manhwa's (src/ui/manga/updates-badge.ts). */
import type { AnimeUpdateEntry } from '../../core/anime/contract.ts';

/**
 * New episodes for the badge: found since New Episodes was last opened (`seenAt`) and not watched. Rows from a core
 * without `foundAt` count by their air time. Opening New Episodes clears it for good (the seen time is kept).
 */
export function countNewEpisodes(list: readonly Pick<AnimeUpdateEntry, 'foundAt' | 'at' | 'watched'>[], seenAt: number): number {
  return list.filter((u) => !u.watched && (u.foundAt ?? u.at * 1000) > seenAt).length;
}
