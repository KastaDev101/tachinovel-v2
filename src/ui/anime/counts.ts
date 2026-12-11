/**
 * Anime's episode counts for the count filter (src/ui/discover/count-filter.ts): what a listing said (its sub count,
 * else its episodes), what the library knows (the last episode list seen), and what the background counter found
 * (anime.episodes, counted; kept 3 days in tachinovel.v2.anime.counts).
 */
import { createCountStore, type CountJob } from '../discover/count-cache.ts';
import type { AnimeEntry, AnimeEpisodeWithState, AnimeLibraryEntry } from '../../core/anime/contract.ts';
import { animeCall } from './data.ts';

export const animeCounts = createCountStore('tachinovel.v2.anime.counts');

const id = (sourceId: string, key: string): string => `${sourceId}:${key}`;

/** A listing's episode count if known: its own (sub count, else episodes), else a counted one younger than `maxAge`. */
export function animeCountOf(sourceId: string, e: Pick<AnimeEntry, 'key' | 'episodes' | 'counts'>, maxAge?: number): number | undefined {
  const own = e.counts?.sub ?? e.episodes;
  return own !== undefined && own > 0 ? own : animeCounts.get(id(sourceId, e.key), maxAge);
}

/** A library show's count: the last episode list the app saw, else a counted one. */
export const libraryAnimeCount = (e: AnimeLibraryEntry, maxAge?: number): number | undefined => (e.episodes !== undefined && e.episodes > 0 ? e.episodes : animeCounts.get(id(e.sourceId, e.key), maxAge));

/** Counting one show in the background (its episode list). */
export function animeCountJob(sourceId: string, key: string): CountJob {
  return { id: id(sourceId, key), sourceId, run: () => animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId, key }).then((list) => list.length) };
}
