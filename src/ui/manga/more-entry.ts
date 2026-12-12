/**
 * The screens behind Manhwa › More as their own script (www/ui-manga-more.js, a sub-chunk of ui-manga.js built by
 * tools/ui-chunk.ts): ui-manga.js loads it the first time one of them opens (more.tsx), or when the page is idle after
 * Manhwa opens (and a series page's category picker). What it imports from ui-manga.js (data, downloads queue, prefs) is that script's own copy, handed over
 * through chunk-registry.ts; what it imports from the main bundle comes through shared-registry.ts.
 */
import { MangaAlsoOnList } from './also-on-sheet.tsx';
import { MangaCategoriesScreen, MangaCategoryPick } from './categories.tsx';
import { MangaDownloadsScreen } from './downloads-screen.tsx';
import { MangaNewChaptersScreen } from './new-chapters.tsx';
import { MangaForYouScreen, MangaSettingsScreen } from './settings.tsx';
import { MangaBrowseTabScreen } from './browse-tabs-settings.tsx';

export const mangaMoreUi = { MangaForYouScreen, MangaDownloadsScreen, MangaSettingsScreen, MangaCategoriesScreen, MangaAlsoOnList, MangaCategoryPick, MangaNewChaptersScreen, MangaBrowseTabScreen };
export type MangaMoreUi = typeof mangaMoreUi;

(globalThis as { __tnMangaMoreUi?: MangaMoreUi }).__tnMangaMoreUi = mangaMoreUi;
