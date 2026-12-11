/**
 * Anime › Library select mode's bulk actions (library.tsx): mark whole shows watched / unwatched and download their
 * unwatched episodes. Each show's episode list comes from its source, a few at a time; shows whose source is gone are
 * skipped (and counted).
 */
import type { AnimeEpisodeWithState, AnimeLibraryEntry } from '../../core/anime/contract.ts';
import { animeCall } from './data.ts';
import { downloadEpisodes, sweepWatchedDownloads } from './downloads.ts';

const IN_FLIGHT = 3;

export interface ShowsResult {
  done: number;
  failed: number;
  skipped: number;
  episodes: number;
}

const refOf = (e: Pick<AnimeLibraryEntry, 'sourceId' | 'key'>): string => `${e.sourceId}\u0001${e.key}`;

async function eachShow(entries: readonly AnimeLibraryEntry[], gone: ReadonlySet<string>, fn: (e: AnimeLibraryEntry, eps: AnimeEpisodeWithState[]) => Promise<number>): Promise<ShowsResult> {
  const live = entries.filter((e) => !gone.has(refOf(e)));
  const r: ShowsResult = { done: 0, failed: 0, skipped: entries.length - live.length, episodes: 0 };
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < live.length) {
      const e = live[next++] as AnimeLibraryEntry;
      try {
        r.episodes += await fn(e, await animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: e.sourceId, key: e.key }));
        r.done++;
      } catch {
        r.failed++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, live.length) }, worker));
  return r;
}

/** Mark every episode of each show watched (or unwatched); Delete After Watched then acts at once, as on a show's page. */
export async function markShowsWatched(entries: readonly AnimeLibraryEntry[], gone: ReadonlySet<string>, watched: boolean): Promise<ShowsResult> {
  const r = await eachShow(entries, gone, async (e, eps) => {
    const nums = eps.filter((x) => x.watched !== watched).map((x) => x.number);
    if (nums.length) await animeCall('anime.progress.mark', { sourceId: e.sourceId, key: e.key, episodes: nums, watched });
    return nums.length;
  });
  if (watched && r.episodes > 0) await sweepWatchedDownloads();
  return r;
}

/** Queue each show's unwatched episodes (the downloads engine skips ones already saved or queued). */
export function downloadUnwatched(entries: readonly AnimeLibraryEntry[], gone: ReadonlySet<string>): Promise<ShowsResult> {
  return eachShow(entries, gone, async (e, eps) => {
    const todo = eps.filter((x) => !x.watched);
    if (!todo.length) return 0;
    return downloadEpisodes({ sourceId: e.sourceId, key: e.key, name: e.name, cover: e.cover, mal: e.ids.mal, episodes: todo.map((x) => ({ number: x.number, title: x.title, image: x.image, duration: x.duration })) });
  });
}

export function selectionToast(verb: string, r: ShowsResult): string {
  const parts = [`${verb} ${r.episodes} episode${r.episodes === 1 ? '' : 's'} in ${r.done} show${r.done === 1 ? '' : 's'}`];
  if (r.skipped) parts.push(`${r.skipped} skipped (source removed)`);
  if (r.failed) parts.push(`${r.failed} failed`);
  return parts.join(' · ');
}
