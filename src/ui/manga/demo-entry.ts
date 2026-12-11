/**
 * Demo Sources as their own script (www/ui-manga-demo.js, a sub-chunk of ui-manga.js built by tools/ui-chunk.ts):
 * the made-up sources, generated pages and the download engine the demo runs. data.ts loads it on the first call the
 * demo answers (Demo Sources on: tests and sweeps; or a core with no manga engine), so the real app never runs it.
 */
import { demoCall } from './demo.ts';

export const mangaDemoApi = { demoCall };
export type MangaDemoApi = typeof mangaDemoApi;

(globalThis as { __tnMangaDemo?: MangaDemoApi }).__tnMangaDemo = mangaDemoApi;
