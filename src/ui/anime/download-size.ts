/**
 * The size a download of some episodes will take, before it is queued (the series page's Download Episodes sheet),
 * measured from episodes already saved on this phone: their bytes per second of video at the same quality (this show's
 * first, else any show's), times the episodes' lengths. Episodes with no length count at the show's average saved
 * episode size. Unknown (null) when nothing comparable was saved yet: the sheet then shows no size rather than a guess.
 * Pure: unit-tested in Node.
 */
import type { AnimeDownload, AnimeQuality } from '../../core/anime/contract.ts';

export function estimateDownloadBytes(episodes: readonly { duration?: number | undefined }[], saved: readonly AnimeDownload[], show: { sourceId: string; key: string }, quality: AnimeQuality): number | null {
  if (!episodes.length) return null;
  const done = saved.filter((d) => d.status === 'done' && d.bytes > 0 && d.quality === quality);
  const mine = done.filter((d) => d.sourceId === show.sourceId && d.key === show.key);
  const pool = mine.length ? mine : done;
  const timed = pool.filter((d) => (d.duration ?? 0) > 0);
  const rate = timed.length ? timed.reduce((n, d) => n + d.bytes, 0) / timed.reduce((n, d) => n + (d.duration ?? 0), 0) : null;
  const perEpisode = pool.length ? pool.reduce((n, d) => n + d.bytes, 0) / pool.length : null;
  let total = 0;
  for (const e of episodes) {
    const secs = e.duration ?? 0;
    if (secs > 0 && rate !== null) total += secs * rate;
    else if (perEpisode !== null) total += perEpisode;
    else return null;
  }
  return Math.round(total);
}
