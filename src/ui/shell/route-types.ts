/** The v2 screens' routes (rendered by routes.tsx). Types only: qa-trail.ts and its tests read them without the UI. */
import type { MangaSummary } from '../manga/types.ts';
import type { BrowseGroup } from '../manga/source-groups.ts';
import type { AnimeEntry } from '../../core/anime/contract.ts';
import type { MetaOrigin } from '../../core/meta/contract.ts';

/** The Anime screens pushed on the stack (one route name; the lazy anime script renders them, src/ui/anime). */
export type AnimeTo =
  | { screen: 'source'; sourceId: string; query?: string }
  | { screen: 'series'; sourceId: string; key: string; preview?: AnimeEntry }
  | { screen: 'search'; query?: string }
  | { screen: 'genre'; genre: string }
  /** Every genre as picture cards (Browse › Genres' See All). */
  | { screen: 'genres' }
  /** A Browse row's See All: the same list, endless (Trending Now, New Episodes, Top Rated). */
  | { screen: 'feed'; kind: 'trending' | 'latest' | 'top'; title: string }
  | { screen: 'updates' }
  | { screen: 'lists' }
  | { screen: 'migrate'; sourceId: string; key: string; title?: string; keys?: string[] }
  | { screen: 'player'; sourceId: string; key: string; episode: number };

export type V2Route =
  | { name: 'settingsNovels' }
  | { name: 'settingsManga' }
  | { name: 'settingsEro' }
  | { name: 'settingsSync' }
  | { name: 'settingsVault' }
  | { name: 'mangaSource'; sourceId: string; query?: string; listing?: string }
  | { name: 'mangaSeries'; sourceId: string; key: string; preview?: MangaSummary }
  | { name: 'mangaReader'; sourceId: string; key: string; chapterKey: string; title?: string; atEnd?: boolean }
  | { name: 'mangaSearch'; query?: string }
  /** `group`: that Browse group's sources (a series page's genre chip: its own source's group); else the Browse mode in effect. */
  | { name: 'mangaGenre'; genre: string; adult?: boolean; group?: BrowseGroup }
  | { name: 'mangaDownloads' }
  | { name: 'mangaForYou' }
  | { name: 'mangaCategories' }
  /** Manhwa › New Chapters by day (More, the Library's ⋯ and its New Since Last Check filter; not a tab). */
  | { name: 'mangaUpdates' }
  | { name: 'mangaMigrate'; sourceId: string; key: string; title?: string }
  | { name: 'mangaMigrateAll'; sourceId: string; keys?: string[] }
  /** Settings › Manhwa › Browse Tabs › one tab: a switch per source = "this source feeds this tab". */
  | { name: 'mangaBrowseTab'; tab: BrowseGroup }
  /** Manhwa › Browse › Sources › See All: every source that's on; tap = that source's own browse (like ERO's Sources). */
  | { name: 'mangaSources' }
  /** Web Novels › Browse › Sources › See All: every source in your languages; tap = that source's own browse. */
  | { name: 'novelSources' }
  /** Web Novels › Browse › Popular › See All: every discovery source's Popular pages, merged and endless (novels/popular.tsx). */
  | { name: 'novelPopular' }
  /** Web Novels / Manhwa › Browse › Top Rated › See All: the ranked grid with filters (src/ui/recs; personal flavor). */
  | { name: 'topRated'; kind: 'novel' | 'manga'; origin?: MetaOrigin; genre?: string }
  /** Settings › Fixed for You: what self-healing did (moves with Undo, hidden sources), src/ui/heal. */
  | { name: 'healNotes' }
  | { name: 'settingsAnime' }
  | { name: 'anime'; to: AnimeTo };
