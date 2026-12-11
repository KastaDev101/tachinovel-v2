/**
 * The page's own anime player's loader (in ui-anime.js): the player itself is ui-anime-player.js (player-entry.ts,
 * tools/ui-chunk.ts). entry.ts prefetches it when the page is idle where the native player isn't there; before it has
 * run, the player route shows the same spinner (and Retry) as the other lazy screens.
 */
import type { VNode } from 'preact';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { AnimePlayerUi } from './player-entry.ts';

/** ui-anime-player.js: the page's own player (player-entry.ts). */
export const animePlayerScript = lazyScript<AnimePlayerUi>('ui-anime-player.js', '__tnAnimePlayerUi', 'The player didn’t load');
const PlayerLazy = lazyScreens(animePlayerScript, { testId: 'anime-loading', message: 'The player didn’t load.' });

/** The player route (web-player.tsx). */
export const AnimePlayerScreen = (props: Parameters<AnimePlayerUi['AnimePlayerScreen']>[0]): VNode => <PlayerLazy name="AnimePlayerScreen" props={props} />;
