/**
 * The Anime demo as its own script (www/ui-anime-demo.js, a sub-chunk of ui-anime.js built by tools/ui-chunk.ts):
 * the real engine on a browser store and the made-up site. data.ts loads it on the first call the demo answers (Demo
 * Sources on: tests and sweeps; or a core with no anime engine), so the real app never runs it.
 */
import { demoAsset, demoCall, resetDemo, stillArt } from './demo.ts';

export const animeDemoApi = { demoCall, resetDemo, demoAsset, stillArt };
export type AnimeDemoApi = typeof animeDemoApi;

(globalThis as { __tnAnimeDemo?: AnimeDemoApi }).__tnAnimeDemo = animeDemoApi;
