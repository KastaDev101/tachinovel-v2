/**
 * The page's own anime player as its own script (www/ui-anime-player.js, a sub-chunk of ui-anime.js built by
 * tools/ui-chunk.ts, 2026-12-11): web-player.tsx, used where the native player isn't there (an older app, the PC test
 * shell, the demo), so ui-anime.js keeps headroom. ui-anime.js fetches it when the page is idle once Anime is open
 * where the native player isn't there (entry.ts); the player route reaches it through player-lazy.tsx. What it imports
 * from ui-anime.js (data, the downloads queue, the player session) is that script's own copy, handed over through
 * chunk-registry.ts; the main bundle's through shared-registry.ts.
 */
import { AnimePlayerScreen } from './web-player.tsx';

export const animePlayerUi = { AnimePlayerScreen };
export type AnimePlayerUi = typeof animePlayerUi;

(globalThis as { __tnAnimePlayerUi?: AnimePlayerUi }).__tnAnimePlayerUi = animePlayerUi;
