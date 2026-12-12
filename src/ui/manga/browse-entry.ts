/**
 * Manhwa › Browse (layout C) as its own script (www/ui-manga-browse.js, a sub-chunk of ui-manga.js built by
 * tools/ui-chunk.ts): ui-manga.js fetches it as soon as Manhwa opens (section.tsx), so the tab is ready before it's
 * tapped. What it imports from ui-manga.js (discover.tsx's rows and grid, data, prefs) is that script's own copy,
 * handed over through chunk-registry.ts; the main bundle's through shared-registry.ts.
 * Also here (2026-12-11): search and a genre's grid (search.tsx), and the chapter-count bar and sheet the Library
 * shows (Browse's own grid uses them too).
 */
import { MangaBrowseScreen } from './browse.tsx';
import { MangaGenreScreen, MangaGlobalSearchScreen } from './search.tsx';
import { MangaSourcesScreen } from './sources-list.tsx';
import { CountBar } from '../discover/count-bar.tsx';
import { CountFilterSheet } from '../discover/count-sheet.tsx';

export const mangaBrowseUi = { MangaBrowseScreen, MangaGlobalSearchScreen, MangaGenreScreen, MangaSourcesScreen, CountBar, CountFilterSheet };
export type MangaBrowseUi = typeof mangaBrowseUi;

(globalThis as { __tnMangaBrowseUi?: MangaBrowseUi }).__tnMangaBrowseUi = mangaBrowseUi;
