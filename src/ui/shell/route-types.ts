/** The v2 screens' routes (rendered by routes.tsx). Types only: qa-trail.ts and its tests read them without the UI. */
import type { MangaSummary } from '../manga/types.ts';
import type { AnimeEntry } from '../../core/anime/contract.ts';

/** The Anime screens pushed on the stack (one route name; the lazy anime script renders them, src/ui/anime). */
export type AnimeTo =
  | { screen: 'source'; sourceId: string; query?: string }
  | { screen: 'series'; sourceId: string; key: string; preview?: AnimeEntry }
  | { screen: 'search'; query?: string }
  | { screen: 'genre'; genre: string }
  | { screen: 'updates' }
  | { screen: 'migrate'; sourceId: string; key: string; title?: string; keys?: string[] }
  | { screen: 'player'; sourceId: string; key: string; episode: number };

export type V2Route =
  | { name: 'settingsNovels' }
  | { name: 'settingsManga' }
  | { name: 'settingsEro' }
  | { name: 'settingsSync' }
  | { name: 'mangaSource'; sourceId: string; query?: string; listing?: string }
  | { name: 'mangaSeries'; sourceId: string; key: string; preview?: MangaSummary }
  | { name: 'mangaReader'; sourceId: string; key: string; chapterKey: string; title?: string; atEnd?: boolean }
  | { name: 'mangaSearch'; query?: string }
  | { name: 'mangaGenre'; genre: string; adult?: boolean }
  | { name: 'mangaDownloads' }
  | { name: 'mangaForYou' }
  | { name: 'mangaCategories' }
  | { name: 'mangaMigrate'; sourceId: string; key: string; title?: string }
  | { name: 'mangaMigrateAll'; sourceId: string; keys?: string[] }
  | { name: 'settingsAnime' }
  | { name: 'anime'; to: AnimeTo };
