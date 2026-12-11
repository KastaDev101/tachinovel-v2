/**
 * Manhwa › Browse (layout C) as its own script (www/ui-manga-browse.js, a sub-chunk of ui-manga.js built by
 * tools/ui-chunk.ts): ui-manga.js fetches it as soon as Manhwa opens (section.tsx), so the tab is ready before it's
 * tapped. What it imports from ui-manga.js (discover.tsx's rows and grid, data, prefs) is that script's own copy,
 * handed over through chunk-registry.ts; the main bundle's through shared-registry.ts.
 */
import { MangaBrowseScreen } from './browse.tsx';

export const mangaBrowseUi = { MangaBrowseScreen };
export type MangaBrowseUi = typeof mangaBrowseUi;

(globalThis as { __tnMangaBrowseUi?: MangaBrowseUi }).__tnMangaBrowseUi = mangaBrowseUi;
