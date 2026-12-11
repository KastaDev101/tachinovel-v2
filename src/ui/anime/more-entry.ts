/**
 * Anime › Downloads and Settings › Anime as their own script (www/ui-anime-more.js, a sub-chunk of ui-anime.js built
 * by tools/ui-chunk.ts): ui-anime.js loads it the first time one of them opens (more.tsx), when More is tapped, or
 * when the page is idle after Anime opens. What it imports from ui-anime.js (data, the downloads queue, the player)
 * is that script's own copy, handed over through chunk-registry.ts; the main bundle's comes through
 * shared-registry.ts.
 */
import { AnimeDownloadsScreen } from './downloads-screen.tsx';
import { AnimeSettingsScreen } from './settings.tsx';

export const animeMoreUi = { AnimeDownloadsScreen, AnimeSettingsScreen };
export type AnimeMoreUi = typeof animeMoreUi;

(globalThis as { __tnAnimeMoreUi?: AnimeMoreUi }).__tnAnimeMoreUi = animeMoreUi;
