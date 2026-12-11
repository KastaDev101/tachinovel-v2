/**
 * The Manhwa reader as its own script (www/ui-manga-reader.js, a sub-chunk of ui-manga.js built by tools/ui-chunk.ts,
 * 2026-12-11): the reader screen, its page images, crop scan, auto-scroll and the image relay address, so ui-manga.js
 * keeps its budget. ui-manga.js fetches it when the page is idle as soon as it runs (entry.ts, reader-lazy.tsx), so a
 * chapter opens at once. What it imports from ui-manga.js (data, prefs, reader prefs, the downloads queue) is that
 * script's own copy, handed over through chunk-registry.ts; the main bundle's through shared-registry.ts.
 */
import { MangaReaderScreen } from './reader.tsx';

export const mangaReaderUi = { MangaReaderScreen };
export type MangaReaderUi = typeof mangaReaderUi;

(globalThis as { __tnMangaReaderUi?: MangaReaderUi }).__tnMangaReaderUi = mangaReaderUi;
