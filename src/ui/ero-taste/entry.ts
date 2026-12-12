/**
 * ERO › Likes screens as their own script (www/ui-ero-taste.js, tools/ui-chunk.ts) so index.html and the ERO Home
 * script keep their budgets: ERO Home's For You row, Settings › ERO › Your Taste and the Liked grid. lazy.ts loads it.
 */
import { drawForYou } from './for-you.ts';
import { openLiked, openYourTaste } from './your-taste.ts';

export const eroTasteUi = { drawForYou, openYourTaste, openLiked };
export type EroTasteUi = typeof eroTasteUi;

(globalThis as { __tnEroTasteUi?: EroTasteUi }).__tnEroTasteUi = eroTasteUi;
