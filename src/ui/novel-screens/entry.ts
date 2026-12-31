/**
 * Web Novels › Global Search and a source's own page (v1's screens, with its filter sheet) as their own script
 * (www/ui-novel-screens.js, built by tools/ui-chunk.ts for both flavors) so index.html keeps its budget (2026-12-31,
 * −~15 KB there). lazy.tsx loads it when one opens; what it imports from the main bundle comes through
 * shared-registry.ts.
 */
import { GlobalSearchScreen } from '@v1/ui/screens/global-search.tsx';
import { SourceScreen } from '@v1/ui/screens/source.tsx';

export const novelScreensUi = { GlobalSearchScreen, SourceScreen };
export type NovelScreensUi = typeof novelScreensUi;

(globalThis as { __tnNovelScreensUi?: NovelScreensUi }).__tnNovelScreensUi = novelScreensUi;
