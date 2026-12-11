/**
 * The Anime screens as their own script (www/ui-anime.js, built by tools/ui-chunk.ts): the main UI loads it the first
 * time Anime is needed (lazy.tsx), so the main page stays inside its size budget. Everything it imports from outside
 * src/ui/anime and src/core/anime (preact, signals, v1 components, the shell) is the main bundle's own copy, handed
 * over through the shared registry (src/ui/manga/shared-registry.ts serves both lazy scripts). Downloads, Settings ›
 * Anime, the page's own player and the demo are scripts of their own below it (more-entry.ts, player-entry.ts, demo-entry.ts), which take this script's
 * modules through chunk-registry.ts.
 */
import './chunk-registry.ts';
import './anime.css';
import { effect } from '@preact/signals';
import { activeSection } from '../shell/sections.ts';
import { AnimeSourceScreen } from './browse.tsx';
import { AnimeBrowseScreen, AnimeGenreScreen, AnimeSearchScreen } from './discover.tsx';
import { AnimeLibraryScreen } from './library.tsx';
import { AnimeHistoryScreen, AnimeUpdatesScreen } from './lists.tsx';
import { startAnimeDownloads } from './downloads.ts';
import { AnimeDownloadsScreen, AnimeMoreScreen, AnimeSettingsScreen, animeMoreScript } from './more.tsx';
import { AnimeRoute } from './route.tsx';
import { animePlayerScript } from './player-lazy.tsx';
import { nativePlayerAvailable } from './player.ts';

export const animeUi = {
  AnimeLibraryScreen,
  AnimeUpdatesScreen,
  AnimeBrowseScreen,
  AnimeGenreScreen,
  AnimeHistoryScreen,
  AnimeMoreScreen,
  AnimeDownloadsScreen,
  AnimeSettingsScreen,
  AnimeSearchScreen,
  AnimeSourceScreen,
  AnimeRoute,
};
export type AnimeUi = typeof animeUi;

(globalThis as { __tnAnimeUi?: AnimeUi }).__tnAnimeUi = animeUi;
// Downloads carry on (and a finished background transfer is filed) whenever the Anime script is loaded.
startAnimeDownloads();
// Downloads and Settings › Anime (ui-anime-more.js): fetched when the page is idle once Anime is open; the page's own
// player (ui-anime-player.js) too where the native one isn't there (older app, PC test shell, demo).
effect(() => {
  if (activeSection.value !== 'anime') return;
  animeMoreScript.prefetch(1500);
  if (!nativePlayerAvailable()) animePlayerScript.prefetch(2000);
});
