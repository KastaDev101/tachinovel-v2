/**
 * The Anime demo's engine as its own script (www/ui-anime-demo-engine.js, a sub-chunk of ui-anime.js built by
 * tools/ui-chunk.ts, 2026-12-11): the real engine the demo runs on a browser store, split from ui-anime-demo.js so that
 * script keeps its budget. demo-engine-registry.ts registers its modules; data.ts loads this script before
 * ui-anime-demo.js, which takes them from there. The real app never runs it.
 */
import './demo-engine-registry.ts';

export type AnimeDemoEngineReady = true;

(globalThis as { __tnAnimeDemoEngine?: AnimeDemoEngineReady }).__tnAnimeDemoEngine = true;
