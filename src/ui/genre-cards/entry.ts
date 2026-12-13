/**
 * Genre picture cards as their own script (www/ui-genre-cards.js, tools/ui-chunk.ts; 2026-12-12) so index.html keeps
 * its budget: Web Novels' Browse row, novel page and Genres sheet, the series pages' card rows (Web Novels, Manhwa,
 * Anime) and the ERO cards' colours and pictures. lazy.tsx (main bundle) loads it and draws placeholders of the same
 * size until it has run.
 */
import './genre-cards.css';
import { watchGenreArt } from './ero-art.ts';
import { NovelAll, NovelBrowseRow, NovelRecent, NovelSeries } from './novels.tsx';
import { SeriesGenres } from './series.tsx';

export const genreCardsUi = { views: { NovelAll, NovelBrowseRow, NovelRecent, NovelSeries, SeriesGenres }, watchGenreArt };
export type GenreCardsUi = typeof genreCardsUi;

(globalThis as { __tnGenreCardsUi?: GenreCardsUi }).__tnGenreCardsUi = genreCardsUi;
