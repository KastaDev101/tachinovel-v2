/**
 * The Manhwa reader's loader (in ui-manga.js): the reader itself is ui-manga-reader.js (reader-entry.ts,
 * tools/ui-chunk.ts). entry.ts prefetches it when the page is idle as soon as the Manhwa screens load, so a chapter
 * renders at once; before it has run, the reader route shows the same spinner (and Retry) as the other lazy screens.
 */
import type { VNode } from 'preact';
import { lazyScreens, lazyScript } from '../shell/lazy-script.tsx';
import type { MangaReaderUi } from './reader-entry.ts';

/** ui-manga-reader.js: the reader (reader-entry.ts). */
export const mangaReaderScript = lazyScript<MangaReaderUi>('ui-manga-reader.js', '__tnMangaReaderUi', 'The reader didn’t load');
const ReaderLazy = lazyScreens(mangaReaderScript, { testId: 'manga-loading', message: 'The reader didn’t load.' });

/** The reader route (reader.tsx). */
export const MangaReaderScreen = (props: Parameters<MangaReaderUi['MangaReaderScreen']>[0]): VNode => <ReaderLazy name="MangaReaderScreen" props={props} />;
