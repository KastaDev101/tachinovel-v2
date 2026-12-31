/**
 * The Manhwa screens as their own script (www/ui-manga.js, built by tools/ui-chunk.ts): the main UI loads it the
 * first time Manhwa is needed (lazy.tsx), so the main page stays inside its size budget and starts as fast as before.
 * Everything it imports from outside src/ui/manga (preact, signals, v1 components, the shell) is the main bundle's
 * own copy, handed over through shared-registry.ts. Its rarely used screens, the reader and Demo Sources are scripts of
 * their own below it (more-entry.ts, reader-entry.ts, demo-entry.ts), which take this script's modules through chunk-registry.ts.
 */
import './chunk-registry.ts';
import { MangaBrowseTabScreen, MangaCategoriesScreen, MangaDownloadsScreen, MangaForYouScreen, MangaGenreScreen, MangaGlobalSearchScreen, MangaMigrateAllScreen, MangaMigrateScreen, MangaNewChaptersScreen, MangaSettingsScreen, MangaSourcesScreen } from './more.tsx';
import { MangaReaderScreen, mangaReaderScript } from './reader-lazy.tsx';
import { MangaSection } from './section.tsx';
import { MangaSeriesScreen } from './series.tsx';
import { MangaTopRatedScreen } from './recs-provider.tsx';
import { MangaSourceScreen } from './source.tsx';
import { startMangaDownloads } from './downloads.ts';

export const mangaUi = {
  MangaSection,
  MangaSourceScreen,
  MangaSeriesScreen,
  MangaReaderScreen,
  MangaGlobalSearchScreen,
  MangaGenreScreen,
  MangaDownloadsScreen,
  MangaForYouScreen,
  MangaSettingsScreen,
  MangaCategoriesScreen,
  MangaNewChaptersScreen,
  MangaMigrateScreen,
  MangaMigrateAllScreen,
  MangaBrowseTabScreen,
  MangaSourcesScreen,
  MangaTopRatedScreen,
};
export type MangaUi = typeof mangaUi;

(globalThis as { __tnMangaUi?: MangaUi }).__tnMangaUi = mangaUi;

// Manhwa › Downloads: the queue carries on (or resumes after a restart) once the Manhwa screens are loaded.
startMangaDownloads();

// The reader (ui-manga-reader.js) when the page is idle, so the first chapter opens without a spinner.
mangaReaderScript.prefetch(500);
