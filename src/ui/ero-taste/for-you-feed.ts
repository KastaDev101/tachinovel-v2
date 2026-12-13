/**
 * The ERO bar's Watch tab = my For You feed (owner, 2026-12-12: the tab was a second copy of the Watch buttons). One
 * swipe feed over every source: first the best matches for my likes among everything the app listed lately (core
 * media.forYou: liked and opened posts, the hide rules, AI-made and excluded genres already left out), then every
 * source's newest videos leaned to my taste (~75 % best matches, ~25 % exploration, media.tasteLean), endless as the
 * sources page on. Videos already watched are left out. Hearts, Save, resume and skips work as in every feed (openFeed);
 * a quick skip counts against the video's features. Fewer than 3 likes: the newest videos, and a hint once.
 */
import { callCore } from '../capacitor-client.ts';
import { toast } from '../native/panel.ts';
import type { MediaPost } from '../../core/media/contract.ts';
import type { HistoryEntry } from '../../core/media/service.ts';
import { type FeedPost, type MediaSourceInfo, openWatchAll } from '../media/media-ui.ts';
import { READY_LIKES } from '../media/likes.ts';

const key = (sourceId: string, id: string): string => `${sourceId}|${id}`;

export function openForYouFeed(sources: readonly MediaSourceInfo[]): void {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const watched = new Set<string>();
  const history = callCore<HistoryEntry[]>('media.history')
    .then((h) => {
      for (const e of h) watched.add(key(e.sourceId, e.post.id));
    })
    .catch(() => undefined);
  const head = history.then(async (): Promise<FeedPost[]> => {
    const r = await callCore<{ ready: boolean; likes: number; items: (MediaPost & { sourceId: string })[] }>('media.forYou', { type: 'video', limit: 100 });
    if (!r.ready) {
      const left = Math.max(1, READY_LIKES - r.likes);
      toast(`Newest videos for now. Like ${left === 1 ? '1 more video' : `${left} more videos`} and this feed learns your taste.`);
      return [];
    }
    return r.items.filter((x) => x.hasVideo && byId.has(x.sourceId)).map(({ sourceId, ...p }) => ({ ...p, src: byId.get(sourceId) as MediaSourceInfo }));
  });
  openWatchAll(sources, 'For You', { head, skip: (x) => !!x.src && watched.has(key(x.src.id, x.id)) });
}
