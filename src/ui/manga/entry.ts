/**
 * The Manhwa screens as their own script (www/ui-manga.js, built by tools/ui-chunk.ts): the main UI loads it the
 * first time Manhwa is needed (lazy.tsx), so the main page stays inside its size budget and starts as fast as before.
 * Everything it imports from outside src/ui/manga (preact, signals, v1 components, the shell) is the main bundle's
 * own copy, handed over through shared-registry.ts.
 */
import { MangaCategoriesScreen } from './categories.tsx';
import { MangaDownloadsScreen, MangaForYouScreen, MangaSettingsScreen } from './more.tsx';
import { MangaReaderScreen } from './reader.tsx';
import { MangaGlobalSearchScreen } from './search.tsx';
import { MangaSection } from './section.tsx';
import { MangaSeriesScreen } from './series.tsx';
import { MangaSourceScreen } from './source.tsx';

export const mangaUi = {
  MangaSection,
  MangaSourceScreen,
  MangaSeriesScreen,
  MangaReaderScreen,
  MangaGlobalSearchScreen,
  MangaDownloadsScreen,
  MangaForYouScreen,
  MangaSettingsScreen,
  MangaCategoriesScreen,
};
export type MangaUi = typeof mangaUi;

(globalThis as { __tnMangaUi?: MangaUi }).__tnMangaUi = mangaUi;
