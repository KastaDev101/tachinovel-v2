/**
 * The Anime screens as their own script (www/ui-anime.js, built by tools/ui-chunk.ts): the main UI loads it the first
 * time Anime is needed (lazy.tsx), so the main page stays inside its size budget. Everything it imports from outside
 * src/ui/anime and src/core/anime (preact, signals, v1 components, the shell) is the main bundle's own copy, handed
 * over through the shared registry (src/ui/manga/shared-registry.ts serves both lazy scripts).
 */
import './anime.css';
import { AnimeBrowseScreen, AnimeSearchScreen, AnimeSourceScreen } from './browse.tsx';
import { AnimeLibraryScreen } from './library.tsx';
import { AnimeHistoryScreen, AnimeUpdatesScreen } from './lists.tsx';
import { AnimeDownloadsScreen, AnimeForYouScreen, AnimeMoreScreen, AnimeSettingsScreen } from './more.tsx';
import { AnimeRoute } from './route.tsx';

export const animeUi = {
  AnimeLibraryScreen,
  AnimeUpdatesScreen,
  AnimeBrowseScreen,
  AnimeHistoryScreen,
  AnimeMoreScreen,
  AnimeForYouScreen,
  AnimeDownloadsScreen,
  AnimeSettingsScreen,
  AnimeSearchScreen,
  AnimeSourceScreen,
  AnimeRoute,
};
export type AnimeUi = typeof animeUi;

(globalThis as { __tnAnimeUi?: AnimeUi }).__tnAnimeUi = animeUi;
