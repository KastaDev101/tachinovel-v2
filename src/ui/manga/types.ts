/**
 * The Manhwa screens' view of their data. The core's `manga.*` methods (src/core/manga/contract.ts, the engine:
 * Aidoku sources, private JS adapters) answer in their own shapes; core-adapter.ts turns them into these. The demo
 * provider (demo.ts: fake sources and generated pages, never a real site) answers in these shapes directly, for dev,
 * tests and sweeps (data.ts decides which one answers).
 *
 * The screens call (data.ts mangaCall):
 *   manga.sources → MangaSource[]                     manga.filters {sourceId} → MangaFilter[]
 *   manga.list {sourceId, listing|query, page, filters} → MangaListPage
 *   manga.details {sourceId, key, title?} → MangaDetails
 *   manga.chapters {sourceId, key, title?} → MangaChapter[] (newest first, read state merged in)
 *   manga.chapterCount {sourceId, key, title?} → {count} (the count filter's background counting)
 *   manga.pages {sourceId, key, chapterKey} → MangaPageImage[]
 *   manga.image {sourceId, url, headers?, fallback?} → {dataUrl}   (pages whose host wants headers)
 *   manga.library.get | add {sourceId, key, title, cover?, author?, categoryIds?} | remove {sourceId, key}
 *     | setCategory {sourceId, key, categoryIds} → MangaLibrary
 *   manga.progress.set {sourceId, key, chapterKey, page, pageCount, read?, title?, cover?}
 *   manga.progress.mark {sourceId, key, chapterKeys, read}       manga.progress.last {sourceId, key} → {chapterKey?}
 *   manga.history.list {limit} → MangaHistoryEntry[]             manga.updates.list {limit} → MangaUpdate[]
 *   manga.updates.check → {newChapters}                          manga.add {url?} / manga.remove {sourceId}
 *   manga.verify {sourceId} → {passed}
 *   manga.bookmarks.set {sourceId, key, chapterKeys, bookmarked} → {changed}
 *   manga.migrate {from, to, dryRun?} → MangaMigrateSummary
 */

export interface MangaListing {
  id: string;
  name: string;
}

export interface MangaFilterOption {
  value: string;
  label: string;
}

export interface MangaFilter {
  id: string;
  name: string;
  /**
   * select: one value; multi: several (genres; canExclude: a second tap excludes); sort: one value, the list's order;
   * text: typed words; check: one on/off switch (canExclude: on, excluded, off); range: a from-to number pair.
   * The sheet's picks per type: filter-values.ts.
   */
  type: 'select' | 'multi' | 'sort' | 'text' | 'check' | 'range';
  options: MangaFilterOption[];
  canExclude?: boolean;
  /**
   * multi genre filter whose every option passed the live genre audit: a list filtered by one holds only series with
   * that genre, so genre rows trust it (others: each series' own genres are checked first, genre-grid.ts).
   */
  verified?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  decimal?: boolean;
}

export interface MangaSource {
  id: string;
  name: string;
  lang: string;
  icon?: string;
  /** Adult content (shown with an 18+ mark). */
  nsfw?: boolean;
  pinned?: boolean;
  /** Popular / Latest (the first one opens). */
  listings: MangaListing[];
  filters?: MangaFilter[];
  version?: string;
  /** Where it came from (a repository URL, or "Demo"). */
  repo?: string;
  /** How it pages by default: webtoon (vertical strip), rtl (manga), ltr. */
  viewer?: MangaViewer;
  /** Engine: aidoku, js (private adapter), pc, demo. */
  kind?: string;
  /** A candidate the owner is reviewing (Settings › Manhwa › Candidates: Keep / Drop), in `trialRank` order. */
  trial?: boolean;
  trialRank?: number;
  /** Source groups besides General (Browse chips, Settings › Manhwa › Sources); none = General. */
  groups?: MangaSourceTag[];
}

/** A source group an adapter can name, besides General (no groups) and ERO (18+); 'mixed' = General search only. */
export type MangaSourceTag = 'romance' | 'manga' | 'mixed';

export type MangaViewer = 'webtoon' | 'rtl' | 'ltr';

export interface MangaSummary {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  author?: string;
  nsfw?: boolean;
  /** Other titles it goes by (adapters that give them): the merged screens match series across sources by them too. */
  altTitles?: string[];
  /** Chapters it has, when the source's list says (the count filter uses it; else it's counted in the background). */
  chapterCount?: number;
  /** Its genres, when the source's list gives them (genre rows keep it only if they name the genre, genre-grid.ts). */
  tags?: string[];
}

export interface MangaListPage {
  items: MangaSummary[];
  hasNext: boolean;
}

export type MangaStatus = 'ongoing' | 'completed' | 'hiatus' | 'cancelled' | 'unknown';

export interface MangaDetails extends MangaSummary {
  artist?: string;
  description?: string;
  genres?: string[];
  status?: MangaStatus;
  url?: string;
  viewer?: MangaViewer;
}

export interface MangaChapter {
  key: string;
  title: string;
  number?: number;
  volume?: number;
  /** Epoch ms. */
  date?: number;
  scanlator?: string;
  locked?: boolean;
  read?: boolean;
  /** 0-based page last shown (chapter in progress). */
  lastPage?: number;
  pageCount?: number;
  /** Every page is saved on this phone (Manhwa › Downloads). */
  downloaded?: boolean;
  /** The home server holds it (Settings › Home Server): it opens from there first. */
  onServer?: boolean;
  /** Bookmarked (the chapter list's Bookmarked filter). */
  bookmarked?: boolean;
}

/**
 * manga.migrate {from: {sourceId, key, title}, to: {sourceId, key, title, cover?, author?}, dryRun?}: what moving the
 * series carries (a dry run counts it without changing anything). `entry`: the library entry on the target.
 */
export interface MangaMigrateSummary {
  chapters: number;
  read: number;
  carried: number;
  bookmarks: number;
  bookmarksCarried: number;
  resume?: { key: string; title: string };
  entry?: MangaLibraryEntry;
  /** With `undoable: true`: what manga.migrateUndo needs to put the move back (opaque here). */
  undo?: unknown;
}

export interface MangaPageImage {
  index: number;
  /** Image URL ('' for a text or web page). */
  url: string;
  width?: number;
  height?: number;
  /** The image host wants these headers: loaded through the core (manga.image). */
  headers?: Record<string, string>;
  /** A second copy to try when `url` fails. */
  fallback?: string;
  /** A text page (author notes). */
  text?: string;
  /** The chapter reads only in the site's own reader: open this in the browser. */
  web?: string;
  /** A page saved on this phone (Manhwa › Downloads): `url` is its local file; manga.downloads.image reads it otherwise. */
  local?: { id: string; name: string };
}

export interface MangaCategory {
  id: string;
  name: string;
}

export interface MangaLibraryEntry extends MangaSummary {
  addedAt: number;
  categoryIds: string[];
  unread: number;
  chapterCount?: number;
  lastReadAt?: number;
  lastChapterKey?: string;
  lastChapterTitle?: string;
  /** Newest chapter found (epoch ms). */
  updatedAt?: number;
  status?: MangaStatus;
  /** Chapters saved on this phone. */
  downloaded?: number;
}

export interface MangaLibrary {
  entries: MangaLibraryEntry[];
  categories: MangaCategory[];
}

export interface MangaHistoryEntry extends MangaSummary {
  chapterKey: string;
  chapterTitle: string;
  page: number;
  pageCount?: number;
  at: number;
}

export interface MangaUpdate extends MangaSummary {
  chapterKey: string;
  chapterTitle: string;
  foundAt: number;
  /** Known only to some engines; otherwise Updates marks what is new since the tab was last opened. */
  read?: boolean;
}
