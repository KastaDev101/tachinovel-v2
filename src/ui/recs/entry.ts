/**
 * Top Rated and More Like This as their own script (www/ui-recs.js, tools/ui-chunk.ts RECS_CHUNK; personal flavor) so
 * index.html keeps its budget. lazy.tsx (main bundle) loads it when a row first draws. Web Novels' views come with
 * their provider (novel-views.tsx, novel-provider.ts); Manhwa passes its own (src/ui/manga/recs-provider.tsx).
 */
import { NovelMoreLikeThis, NovelTopRatedScreen, NovelTopRow } from './novel-views.tsx';
import { MoreLikeThis, TopRatedScreen, TopRow } from './recs.tsx';

export const recsUi = { TopRow, TopRatedScreen, MoreLikeThis, NovelTopRow, NovelTopRatedScreen, NovelMoreLikeThis };
export type RecsUi = typeof recsUi;

(globalThis as { __tnRecsUi?: RecsUi }).__tnRecsUi = recsUi;
