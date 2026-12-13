/**
 * ERO › Likes screens as their own script (www/ui-ero-taste.js, tools/ui-chunk.ts) so index.html and the ERO Home
 * script keep their budgets: ERO Home's For You row, Settings › ERO › Your Taste and the Liked grid. lazy.ts loads it.
 */
import { drawForYou } from './for-you.ts';
import { openForYouFeed } from './for-you-feed.ts';
import { openLiked, openYourTaste } from './your-taste.ts';

// + the ERO bar's Watch tab: my For You feed (2026-12-12).
export const eroTasteUi = { drawForYou, openYourTaste, openLiked, openForYouFeed };
export type EroTasteUi = typeof eroTasteUi;

(globalThis as { __tnEroTasteUi?: EroTasteUi }).__tnEroTasteUi = eroTasteUi;
