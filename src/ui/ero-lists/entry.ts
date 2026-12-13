/**
 * ERO › Home's See All lists (Following, Sources) and Settings › ERO › Home Feed as their own script
 * (www/ui-ero-lists.js, built by tools/ui-chunk.ts, personal flavor) so ui-ero-home.js keeps its budget (2026-12-12).
 * lazy.ts loads it on the first tap; what it imports from the main bundle comes through shared-registry.ts.
 */
import { openFollowingList, openSourcesList } from './see-all.ts';
import { openHomeFeed } from './home-feed.ts';

export const eroListsUi = { openFollowingList, openSourcesList, openHomeFeed };
export type EroListsUi = typeof eroListsUi;

(globalThis as { __tnEroListsUi?: EroListsUi }).__tnEroListsUi = eroListsUi;
