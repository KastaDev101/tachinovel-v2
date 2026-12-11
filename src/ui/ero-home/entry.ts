/**
 * ERO › Home (Direction A) as its own script (www/ui-ero-home.js, built by tools/ui-chunk.ts) so index.html keeps its
 * budget: lazy.ts loads it when the ERO section first shows its Home (or when the page is idle after ERO opens).
 * What it imports from the main bundle (media-ui, the shell, the native kit) comes through shared-registry.ts.
 */
import { eroHomeShown, mountEroHome } from './ero-home.ts';
import { openHomeFeed } from './home-feed.ts';

export const eroHomeUi = { mountEroHome, eroHomeShown, openHomeFeed };
export type EroHomeUi = typeof eroHomeUi;

(globalThis as { __tnEroHomeUi?: EroHomeUi }).__tnEroHomeUi = eroHomeUi;
