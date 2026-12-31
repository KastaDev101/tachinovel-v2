/**
 * Manhwa / manga section (personal flavor): THE shared contract between the engine (src/core/manga/**), the core's
 * `manga.*` handlers (core.ts) and the UI (src/ui/manga/**). Types only, no runtime code, so the UI may import it.
 *
 * Three source kinds front one contract (MangaSource):
 *   - 'aidoku': an Aidoku source package (.aix = zip of Payload/main.wasm + source.json [+ filters.json, settings.json,
 *     icon.png]), run by our own host (aidoku/runner.ts; written from the MIT aidoku-rs ABI, see THIRD_PARTY_NOTICES.md);
 *   - 'js': our private JS adapters, format `tachinovel-manga/1` (MangaJsModule below; js/host.ts), same sandbox and
 *     request pacing as the gallery adapters;
 *   - 'pc': a Suwayomi server on Kasta's PC (later; pc/host.ts says so when asked).
 *
 * Keys: a series is `{sourceId, key}`; the library and progress use `mangaRef(sourceId, key)`.
 * Dates are epoch milliseconds. Nothing here ever unlocks paid or locked chapters: `locked` is shown, never bypassed.
 */

export type MangaSourceKind = 'aidoku' | 'js' | 'pc';
export const MANGA_SOURCE_KINDS: readonly MangaSourceKind[] = ['aidoku', 'js', 'pc'];

export type MangaStatus = 'unknown' | 'ongoing' | 'completed' | 'cancelled' | 'hiatus';
export type MangaContentRating = 'unknown' | 'safe' | 'suggestive' | 'nsfw';
/** The reader the source suggests: rtl = manga, ltr = western comics, webtoon = manhwa/manhua strips. */
export type MangaViewer = 'unknown' | 'ltr' | 'rtl' | 'vertical' | 'webtoon';

/** A series in a list (browse, search, library). Details fill in the optional fields. */
export interface MangaEntry {
  key: string;
  title: string;
  cover?: string;
  /** The series page on the site. */
  url?: string;
  authors?: string[];
  artists?: string[];
  description?: string;
  tags?: string[];
  status?: MangaStatus;
  contentRating?: MangaContentRating;
  viewer?: MangaViewer;
  /** Other titles the series goes by (JS adapters). */
  altTitles?: string[];
  /** What kind of work it is (JS adapters): manhwa/manhua read as webtoon strips. */
  format?: MangaFormat;
  /** Chapters the series has, when the site's list says (JS adapters): the count filter uses it without asking again. */
  chapterCount?: number;
}

export type MangaFormat = 'manga' | 'manhwa' | 'manhua' | 'doujinshi' | 'gallery' | 'posts';

export type MangaDetails = MangaEntry;

export interface MangaChapter {
  key: string;
  /** Title without the volume/chapter number. */
  title?: string;
  number?: number;
  volume?: number;
  /** Upload date, epoch ms. */
  date?: number;
  scanlators?: string[];
  url?: string;
  language?: string;
  thumbnail?: string;
  /** Paid/coin/login-only chapter: shown with a lock, never opened. */
  locked?: boolean;
}

/** One page of a chapter: an image URL (with the headers its host wants), or a text page. */
export interface MangaPage {
  index: number;
  url?: string;
  /** Headers the image request needs (Referer, Cookie-free). */
  headers?: Record<string, string>;
  /** Markdown text page (author notes); no image. */
  text?: string;
  /** The image's size when known ahead (the home server's pages): the reader sizes the page before it loads. */
  width?: number;
  height?: number;
  /** Opaque per-page context for the source (Aidoku PageContext). */
  context?: Record<string, string>;
  /** A second (usually smaller) copy to load when `url` fails; manga.image tries it by itself. */
  fallback?: string;
  /**
   * The chapter reads only inside the site's own reader (its images exist only after the site's page script runs):
   * open this URL in the in-app browser. A chapter answered this way has exactly one page, carrying only `web`.
   */
  web?: string;
}

export interface MangaListing {
  id: string;
  name: string;
  kind?: 'grid' | 'list';
}

/** A source's filter controls (Aidoku filters.json / get_filters, or a JS adapter's `filters`). */
export type MangaFilter =
  | { type: 'text'; id: string; title?: string; placeholder?: string }
  | { type: 'sort'; id: string; title?: string; options: string[]; ids?: string[]; canAscend: boolean; default?: { index: number; ascending: boolean } }
  | { type: 'check'; id: string; title?: string; name?: string; canExclude: boolean; default?: boolean }
  | { type: 'select'; id: string; title?: string; options: string[]; ids?: string[]; isGenre: boolean; default?: string }
  | {
      type: 'multi-select';
      id: string;
      title?: string;
      options: string[];
      ids?: string[];
      isGenre: boolean;
      canExclude: boolean;
      /**
       * Every option was checked live against the series' own tags (tachinovel-private genre audit): a list filtered by
       * one of them holds only series with that genre, so genre rows trust it without opening each series.
       */
      verified?: boolean;
      defaultIncluded?: string[];
      defaultExcluded?: string[];
    }
  | { type: 'note'; id: string; text: string }
  | { type: 'range'; id: string; title?: string; min?: number; max?: number; decimal: boolean };

/** What the user picked in a filter (sent back to the source). `check`: 1 = include, -1 = exclude (0 = off). */
export type MangaFilterValue =
  | { type: 'text'; id: string; value: string }
  | { type: 'sort'; id: string; index: number; ascending: boolean }
  | { type: 'check'; id: string; value: number }
  | { type: 'select'; id: string; value: string }
  | { type: 'multi-select'; id: string; included: string[]; excluded: string[] }
  | { type: 'range'; id: string; from?: number; to?: number };

export interface MangaPageResult {
  entries: MangaEntry[];
  hasNextPage: boolean;
}

/** An installed source, as manga.sources lists it. */
export interface MangaSourceInfo {
  id: string;
  name: string;
  kind: MangaSourceKind;
  version: string;
  /** ISO 639-1 codes (or 'multi'). */
  languages: string[];
  site?: string;
  /** The source's own https icon URL (a packed picture comes once from manga.icons, see bundledIcon). */
  icon?: string;
  /** A picture is packed into the app file: the page gets it once from manga.icons (bundled-icons.ts). */
  bundledIcon?: true;
  /** 0 safe, 1 some mature content, 2 adult (Aidoku's scale). */
  contentRating: 0 | 1 | 2;
  listings: MangaListing[];
  /** Headers cover/page images from this source need (Referer etc.). */
  imageHeaders?: Record<string, string>;
  /**
   * JS adapters whose site needs a real browser: 'all' = every call needs the site's own session (the app warms it in
   * a hidden web view, then manga.verify shows the check if a person must pass it); 'pages' = chapters open in the
   * site's own reader (MangaPage.web).
   */
  browser?: 'pages' | 'all';
  /** The cookie the site's page script sets for its session: the hidden web view waits for it before copying cookies. */
  sessionCookie?: string;
  /** A candidate source the owner is reviewing (Settings › Manhwa › Candidates: Keep or Drop), in this order. */
  trial?: boolean;
  trialRank?: number;
  /** Source groups besides General (Browse chips, Settings › Manhwa › Sources); none = General. */
  groups?: MangaSourceTag[];
  addedAt: number;
}

/**
 * The source groups an adapter can name (`groups`), besides General (no groups) and ERO (`adult`). 'mixed' = general and
 * romance together: left out of General discovery rows and recommendations, still searched in General.
 */
export type MangaSourceTag = 'romance' | 'manga' | 'mixed';
export const MANGA_SOURCE_TAGS: readonly MangaSourceTag[] = ['romance', 'manga', 'mixed'];

/** The engine contract every kind implements (aidoku/runner.ts, js/host.ts, pc/host.ts). */
export interface MangaSource {
  readonly info: Omit<MangaSourceInfo, 'addedAt'>;
  listings(): Promise<MangaListing[]>;
  filters(): Promise<MangaFilter[]>;
  getMangaList(listing: MangaListing, page: number): Promise<MangaPageResult>;
  search(query: string | null, page: number, filters: MangaFilterValue[]): Promise<MangaPageResult>;
  getMangaDetails(manga: MangaEntry): Promise<MangaDetails>;
  getChapterList(manga: MangaEntry): Promise<MangaChapter[]>;
  getPageList(manga: MangaEntry, chapter: MangaChapter): Promise<MangaPage[]>;
  /** A Tachimanga backup row → this source's series key (null = not this source); undefined = the source has no rule. */
  fromTachimanga?(ref: { url: string; memo?: Record<string, unknown>; realUrl?: string }): Promise<string | null | undefined>;
}

// ---------------------------------------------------------------------------------------------------------------
// JS adapters: `tachinovel-manga/1` (private files in tachinovel-private/manga/, packed into the personal app file
// under public/manga-sources/ with an index.json, or added from Files). The module runs in the gallery adapters'
// sandbox and gets the same context (src/core/media/contract.ts MediaContext: http, html (cheerio), crypto, cookie,
// log, storage, sleep); every request is paced per host by the app.
// ---------------------------------------------------------------------------------------------------------------

export const MANGA_JS_FORMAT = 'tachinovel-manga/1';

/** Library categories kept (the core drops the rest; Manhwa › Categories says so before saving). */
export const MAX_MANGA_CATEGORIES = 50;

/**
 * The adapter format, as tachinovel-private/manga/contract.d.ts defines it (that file is the source of truth; this is
 * the engine's copy of its shape). The host maps it onto MangaSource: popular/latest become the two listings, ISO
 * dates become epoch ms, `author`/`artist`/`genres` become lists, error prefixes become app errors:
 *   NEEDS_BROWSER: <url>  bot check / session only the site's page sets / pages only in its own reader
 *   LOCKED: …  paid chapter (never unlocked)   LOGIN: …  the site wants the user's own account   NOT_FOUND: …  gone
 */
export interface MangaJsFilterDef {
  id: string;
  name: string;
  kind: 'sort' | 'select' | 'multi' | 'tri' | 'text';
  options?: { id: string; name: string }[];
  default?: string;
  withQuery?: boolean;
  /** multi/tri genre filter: its options passed the live genre audit (only those ship). */
  verified?: boolean;
}

/** Filter values by id: multi = ids; tri = {include, exclude}; sort = an option id, `${id}:asc` for ascending. */
export type MangaJsFilters = Record<string, string | string[] | { include: string[]; exclude: string[] }>;

export interface MangaJsEntry {
  key: string;
  title: string;
  cover?: string;
  status?: MangaStatus;
  /** Optional on list items too: the merged Browse screens match one series across sources by them. */
  author?: string;
  altTitles?: string[];
  /** The series' genres when the list gives them (genre rows keep a series only if its own genres name the genre). */
  genres?: string[];
}

export interface MangaJsDetails extends MangaJsEntry {
  author?: string;
  artist?: string;
  description?: string;
  genres: string[];
  status: MangaStatus;
  format?: MangaFormat;
  altTitles?: string[];
  url?: string;
}

export interface MangaJsChapter {
  key: string;
  name: string;
  number?: number;
  volume?: number;
  /** ISO date. */
  date?: string;
  scanlator?: string;
  locked?: boolean;
  url?: string;
}

export interface MangaJsPageImage {
  url: string;
  headers?: Record<string, string>;
  fallback?: string;
}

export interface MangaJsList {
  items: MangaJsEntry[];
  hasNext: boolean;
}

export interface MangaJsAdapter {
  id: string;
  name: string;
  site: string;
  version: string;
  /** BCP-47 or 'all'. */
  lang: string;
  adult: boolean;
  icon?: string;
  template?: string;
  imageHeaders?: Record<string, string>;
  rate?: { maxConcurrent?: number; minGapMs?: number };
  browser?: 'pages' | 'all';
  /** The session cookie the site's own page sets (the hidden web view waits for it). */
  sessionCookie?: string;
  /** A candidate under review (Settings › Manhwa › Candidates), shown in `trialRank` order. */
  trial?: boolean;
  trialRank?: number;
  /** Source groups besides General: 'romance', 'manga', 'mixed' (unknown names are ignored). */
  groups?: string[];
  filters?: MangaJsFilterDef[];
  filterData?(): Promise<MangaJsFilterDef[]>;
  popular(page: number, filters?: MangaJsFilters): Promise<MangaJsList>;
  latest(page: number, filters?: MangaJsFilters): Promise<MangaJsList>;
  search(query: string, page: number, filters?: MangaJsFilters): Promise<MangaJsList>;
  details(key: string): Promise<MangaJsDetails>;
  /** Newest first. */
  chapters(key: string): Promise<MangaJsChapter[]>;
  pages(chapterKey: string): Promise<MangaJsPageImage[]>;
  /** Tachimanga backup row → this adapter's series key (backup import, P1). */
  fromTachimanga?(ref: { url: string; memo?: Record<string, unknown>; realUrl?: string }): string | null | Promise<string | null>;
}

export interface MangaJsModule {
  format: string;
  /** `ctx` is the gallery adapters' MediaContext. */
  create(ctx: unknown): MangaJsAdapter;
}

// ---------------------------------------------------------------------------------------------------------------
// Library, progress, history, updates (manga/service.ts). The library and progress live in the synced store.
// ---------------------------------------------------------------------------------------------------------------

/** "<sourceId>\u0001<key>": the id of a series across the library, progress and history. */
export type MangaRef = string;

export interface MangaLibraryEntry {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  url?: string;
  authors?: string[];
  status?: MangaStatus;
  viewer?: MangaViewer;
  /** Category names; [] = Default. */
  categories: string[];
  addedAt: number;
  lastReadAt?: number;
  /** Known chapters and unread ones (from the last chapter list the app saw). */
  chapterCount?: number;
  unread?: number;
  /** Newest chapter's upload date (or, for a source without dates, when a check found the newest chapter). */
  latestChapterAt?: number;
  /** When status / title / cover were last read from the site (series page, or the update check about weekly). */
  detailsAt?: number;
  /** Chapters saved on this phone (Manhwa › Downloads; this device only, filled in by manga.library.get). */
  downloaded?: number;
  /** Brought in from another app's backup (manga.import.tachimanga); its source there, for "Source missing" entries. */
  origin?: { app: 'tachimanga'; source: string; url: string };
}

export interface MangaLibrary {
  entries: MangaLibraryEntry[];
  /** Category names in display order (Default is implicit and not listed). */
  categories: string[];
}

export interface MangaChapterProgress {
  read: boolean;
  /** 0-based page last shown. */
  page: number;
  pages?: number;
  at: number;
  number?: number;
  /** Imported from Tachimanga under its chapter URL: the first chapter list with the same number (else name) takes it over. */
  tm?: true;
  name?: string;
}

export interface MangaProgress {
  chapters: Record<string, MangaChapterProgress>;
  lastChapterKey?: string;
  /** Bookmarked chapter keys (the chapter list's Bookmarked filter); synced and in backups (unioned on merge). */
  bookmarks?: string[];
}

/** manga.migrate: what moving a series to another source carries (a dry run counts the same, changing nothing). */
export interface MangaMigrateResult {
  /** Chapters the target source lists. */
  chapters: number;
  /** Read chapters before, and how many of them found their chapter on the target (by number, then title). */
  read: number;
  carried: number;
  bookmarks: number;
  bookmarksCarried: number;
  /** Where reading resumes on the target. */
  resume?: { key: string; title?: string; number?: number };
  /** The library entry on the target (when the series was in the library). */
  entry?: MangaLibraryEntry;
  /** With `undoable`: what manga.migrateUndo needs to put everything back (self-healing moves, Settings › Fixed for You). */
  undo?: MangaMigrateUndo;
}

/**
 * Both series as they were before a move: progress, library entry, known chapter keys, their history rows and the
 * old series' update rows. manga.migrateUndo restores them (and drops the target's entry when it wasn't in the library).
 */
export interface MangaMigrateUndo {
  v: 1;
  from: { sourceId: string; key: string };
  to: { sourceId: string; key: string };
  /** When the move happened: reads on the target after it go back with an Undo. */
  movedAt?: number;
  fromProgress?: MangaProgress;
  toProgress?: MangaProgress;
  fromEntry?: MangaLibraryEntry;
  toEntry?: MangaLibraryEntry;
  fromKnown?: string[];
  fromLocked?: string[];
  toKnown?: string[];
  toLocked?: string[];
  history: MangaHistoryEntry[];
  updates: MangaUpdateEntry[];
}

export interface MangaHistoryEntry {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  chapterKey: string;
  chapterTitle?: string;
  chapterNumber?: number;
  page: number;
  /** The chapter's page count when the reader knew it (History's "Page N of M" and Finished). */
  pages?: number;
  at: number;
}

/** What a Tachimanga import brought in. `unmatchedTitles` is for the phone screen only (never logged). */
export interface TachimangaSummary {
  /** Series it knew (library, read chapters or history). */
  imported: number;
  /** Linked to an installed source here. */
  matched: number;
  /** Kept as "Source missing" entries (title, progress and history stay). */
  unmatched: number;
  unmatchedTitles: string[];
  library: number;
  chaptersRead: number;
  history: number;
  categories: number;
}

export interface MangaUpdateEntry {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  chapterKey: string;
  chapterTitle?: string;
  chapterNumber?: number;
  /** Upload date when the source gives one. */
  date?: number;
  foundAt: number;
  /** manga.updates.list only: the chapter is read (from progress, at the time of the call). */
  read?: boolean;
}

/** A chapter list as manga.chapters returns it: the source's list plus this device's read state. */
export interface MangaChapterWithState extends MangaChapter {
  read: boolean;
  /** Page last shown (only when started and not read). */
  page?: number;
  /** Its page count, with `page` (when the reader knew it). */
  pages?: number;
  /** Every page is saved on this phone (Manhwa › Downloads). */
  downloaded?: boolean;
  /** The home server holds the chapter (Settings › Home Server; it opens from there first). */
  onServer?: boolean;
  bookmarked?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Downloads (manga/downloads.ts): chapters saved inside the app (GalleryDownloads/mg-<hash>/, excluded from backup).
// The queue lives in the core (device only); the page runs the transfers natively (src/ui/manga/downloads.ts).
// ---------------------------------------------------------------------------------------------------------------

export type MangaDownloadStatus = 'queued' | 'running' | 'paused' | 'failed' | 'done';

export interface MangaDownload {
  /** The chapter's folder name (downloads.ts downloadId: the same chapter always gets the same folder). */
  id: string;
  sourceId: string;
  key: string;
  /** The series' title and cover. */
  title: string;
  cover?: string;
  /** `locked`: the site showed it locked when the download was about to start (it is never fetched). */
  chapter: { key: string; title?: string; number?: number; volume?: number; url?: string; locked?: boolean };
  status: MangaDownloadStatus;
  /** Queue position (lower first). */
  order: number;
  addedAt: number;
  doneAt?: number;
  /** Pages in the chapter (known once it started), pages saved so far. */
  pages?: number;
  saved?: number;
  bytes: number;
  tries: number;
  error?: string;
  code?: string;
  /** A retry waits until then. */
  retryAt?: number;
  /** One letter per page: its file type (j jpg, p png, w webp, g gif, a avif, s svg, h heic, b bmp) or t (a text page). */
  exts?: string;
  /** Text pages by index. */
  texts?: Record<string, string>;
  /** Queued by "download new chapters" (Settings › Manhwa › Downloads). */
  auto?: boolean;
}

export interface MangaDownloadSettings {
  /** New transfers start only on Wi-Fi (and never use cellular). */
  wifiOnly: boolean;
  /** New chapters of library series found by the update check are queued by themselves. */
  autoNew: boolean;
  /** off; read = delete a saved chapter once read; keep = keep the `keepLast` most recently read ones. */
  deleteAfterRead: 'off' | 'read' | 'keep';
  keepLast: number;
  /** The library covers show how many chapters are saved. */
  badges: boolean;
}

/** One page file of a chapter download. `core`: the native downloader can't fetch it (not https): manga.downloads.fill does. */
export interface MangaDownloadFile {
  index: number;
  name: string;
  url: string;
  headers?: Record<string, string>;
  fallback?: string;
  core?: boolean;
}

export interface MangaDownloadPlan {
  id: string;
  files: MangaDownloadFile[];
  /** The connections this source's chapter downloads share right now, and its gap between requests (absent: 2, 0). */
  connections?: number;
  gapMs?: number;
}

/** Saved chapters of one series (Downloads › On This Phone). */
export interface MangaDownloadSeries {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  chapters: number;
  bytes: number;
  lastAt: number;
}

export interface MangaDownloadsState {
  /** Not yet saved, in queue order. */
  queue: MangaDownload[];
  series: MangaDownloadSeries[];
  /** Bytes of every saved chapter. */
  bytes: number;
  /** Pause All is on. */
  paused: boolean;
  settings: MangaDownloadSettings;
}

/** A saved chapter for the reader: page files (inside the chapter's folder) and text pages. */
export interface MangaLocalChapter {
  id: string;
  pages: { index: number; name?: string; bytes?: number; text?: string }[];
}

/** The core's manga.* methods (core.ts V2Methods extends this). All are personal-flavor only. */
export interface MangaMethods {
  /** Installed sources (installs the ones packed into the app file first). */
  'manga.sources': { args: void; result: MangaSourceInfo[] };
  /** The packed source pictures by source id (data: URLs), asked once per page load (sources carry `bundledIcon`). */
  'manga.icons': { args: void; result: { icons: Record<string, string> } };
  /** Add a source: `code` (JS adapter text), `aixBase64` (an Aidoku package), `url` (an .aix to download), or nothing = Files. */
  'manga.add': { args: { code?: string; aixBase64?: string; url?: string } | undefined; result: MangaSourceInfo | null };
  'manga.remove': { args: { sourceId: string }; result: { removed: boolean } };
  'manga.filters': { args: { sourceId: string }; result: MangaFilter[] };
  /**
   * Browse: a listing (`listing` = its id), or a search (`query`, may be '' with filters). `background`: asked by the
   * merged Browse home (not a screen the owner opened): its page renders wait behind the reader's and verify's.
   */
  'manga.list': {
    args: { sourceId: string; listing?: string; query?: string; page?: number; filters?: MangaFilterValue[]; background?: boolean };
    result: MangaPageResult;
  };
  /** Series page. `manga` carries what the list knew (key + title at least); the result is the full details. */
  'manga.details': { args: { sourceId: string; manga: MangaEntry }; result: MangaDetails & { inLibrary: boolean } };
  /** `background`: counted for Browse's chapter-count filter (renders wait behind the screens the owner opened). */
  'manga.chapters': { args: { sourceId: string; manga: MangaEntry; background?: boolean }; result: MangaChapterWithState[] };
  'manga.pages': { args: { sourceId: string; manga: MangaEntry; chapter: MangaChapter }; result: MangaPage[] };
  /** An image through the core (headers the site wants), as a data: URL. For covers/pages the UI can't load itself. */
  'manga.image': { args: { sourceId: string; url: string; headers?: Record<string, string>; fallback?: string }; result: { dataUrl: string } };
  /**
   * A source answered with a bot check (error code CLOUDFLARE, reason bot-check): show the site in the visible check
   * screen (the one the galleries use), keep the session it sets, then retry the call. `url` defaults to the page that
   * asked for it, else the source's site.
   */
  'manga.verify': { args: { sourceId: string; url?: string }; result: { passed: boolean } };
  /**
   * Idle prefetch so the next screen opens at once (lowest priority, only while the source is idle, dropped when
   * `scope` changes): 'list' = page `page` of a listing/search; 'series' = details + chapter list of `items` (max 6);
   * 'chapter' = the page list of `chapter` (answered, so the reader can warm its first images).
   */
  'manga.prefetch': {
    args: { sourceId: string; scope?: string; kind: 'list' | 'series' | 'chapter'; listing?: string; query?: string; page?: number; filters?: MangaFilterValue[]; items?: MangaEntry[]; manga?: MangaEntry; chapter?: MangaChapter };
    result: { queued: number; pages?: MangaPage[] | null };
  };
  'manga.library.get': { args: void; result: MangaLibrary };
  'manga.library.add': { args: { sourceId: string; manga: MangaEntry; categories?: string[] }; result: MangaLibraryEntry };
  'manga.library.remove': { args: { sourceId: string; key: string }; result: { removed: boolean } };
  /** Put a series in these categories (new names are created at the end of the list). */
  'manga.library.setCategory': { args: { sourceId: string; key: string; categories: string[] }; result: MangaLibraryEntry };
  /** Rename/reorder/delete categories: the full new list (series in a deleted one fall back to Default). */
  'manga.library.setCategories': { args: { categories: string[] }; result: MangaLibrary };
  /**
   * Reading position. `read` marks it read (also when `page` reaches `pages - 1`). Adds a history row and updates the
   * library entry's unread count. `title`/`cover` are for history when the series is not in the library.
   */
  'manga.progress.set': {
    args: {
      sourceId: string;
      key: string;
      chapter: MangaChapter;
      page: number;
      pages?: number;
      read?: boolean;
      title?: string;
      cover?: string;
    };
    result: MangaChapterProgress;
  };
  /** Mark several chapters read/unread at once (chapter list multi-select). */
  'manga.progress.mark': { args: { sourceId: string; key: string; chapters: MangaChapter[]; read: boolean }; result: { changed: number } };
  'manga.progress.get': { args: { sourceId: string; key: string }; result: MangaProgress };
  /** Bookmark / un-bookmark chapters (the chapter list's long-press, swipe and select mode). */
  'manga.bookmarks.set': { args: { sourceId: string; key: string; chapterKeys: string[]; bookmarked: boolean }; result: { changed: number } };
  /**
   * Move a series to another source (a "Source removed" or Tachimanga "Source missing" entry too): read marks, the
   * reading position and bookmarks follow by chapter number, then title; the library entry keeps its categories and
   * dates; history rows move. `dryRun`: count what would carry, change nothing. Downloads stay (the page deletes them
   * when asked).
   */
  'manga.migrate': {
    args: { from: { sourceId: string; key: string; title?: string }; to: { sourceId: string; manga: MangaEntry }; dryRun?: boolean; undoable?: boolean };
    result: MangaMigrateResult;
  };
  /** Put a move back (the `undo` an undoable manga.migrate returned): Settings › Fixed for You › Undo. */
  'manga.migrateUndo': { args: { undo: MangaMigrateUndo }; result: { restored: true } };
  /** Self-healing's quiet re-test: the first list page as the site has it now (no cached answer). */
  'manga.probe': { args: { sourceId: string }; result: { ok: true } };
  /** Self-healing: the source's page (or the page its check came from) in the hidden web view, cookies kept. */
  'manga.clearCheck': { args: { sourceId: string }; result: { ran: boolean } };
  'manga.history.list': { args: { limit?: number } | undefined; result: MangaHistoryEntry[] };
  'manga.history.remove': { args: { sourceId: string; key: string } | { all: true }; result: { removed: number } };
  'manga.updates.list': { args: { limit?: number } | undefined; result: MangaUpdateEntry[] };
  /** Check every library series for new chapters (concurrency-limited); new ones go into the updates list. */
  'manga.updates.check': { args: void; result: { checked: number; newChapters: number; failed: number } };
  /** Manhwa › More › Import from Tachimanga: pick its backup (.tmb), bring in library, categories, reads, history (offline). */
  'manga.import.tachimanga': { args: void; result: TachimangaSummary };
  /** Is JavaScriptCore's WebAssembly usable here? Runs the probe in the core context and in a fresh JSContext. */
  'diagnostics.wasmProbe': { args: void; result: WasmProbeReport };
  /** Manhwa › Downloads: the queue, the saved chapters per series, Pause All, the settings. */
  'manga.downloads.list': { args: void; result: MangaDownloadsState };
  /** One series: saved chapters (chapter key → bytes) and its chapters in the queue. */
  'manga.downloads.series': { args: { sourceId: string; key: string }; result: { saved: Record<string, number>; queue: MangaDownload[] } };
  /** Queue chapters (locked ones are refused; failed ones start over; queued or saved ones stay as they are). */
  'manga.downloads.add': { args: { sourceId: string; manga: MangaEntry; chapters: MangaChapter[] }; result: { added: number; locked: number; already: number } };
  /** The next chapter to run (per-source caps, at most `max` at once), marked running, with its page files; `id`: that one. */
  'manga.downloads.start': { args: { max?: number; id?: string } | undefined; result: { item: MangaDownload; plan: MangaDownloadPlan } | null };
  /** After the page restarted: running chapters the native side no longer runs go back in line. */
  'manga.downloads.recover': { args: { active: string[] }; result: { requeued: number; running: string[] } };
  'manga.downloads.progress': { args: { id: string; saved: number; bytes?: number }; result: { quiet: true } };
  /** Fetch every page of a running chapter that isn't on disk yet, in the core (source pacing, all its headers, fallback copies). */
  'manga.downloads.fill': { args: { id: string }; result: { saved: number; missing: number } };
  /** The run ended: `ok` marks it saved only when every page file is on disk. */
  'manga.downloads.finish': { args: { id: string; ok: boolean; error?: string; code?: string }; result: MangaDownload | null };
  /** No ids: Pause All. Returns the ones that were running (the page stops them natively, keeping their files). */
  'manga.downloads.pause': { args: { ids?: string[] } | undefined; result: { changed: number; running: string[] } };
  'manga.downloads.resume': { args: { ids?: string[] } | undefined; result: { changed: number } };
  'manga.downloads.retry': { args: { ids?: string[] } | undefined; result: { changed: number } };
  /** Out of the queue; returns the running ones (the page cancels them natively, which deletes their folders). */
  'manga.downloads.cancel': { args: { ids: string[] }; result: { removed: string[]; running: string[] } };
  'manga.downloads.reorder': { args: { ids: string[] }; result: { changed: number } };
  /** Delete saved chapters: of a series (all, or `chapterKeys`), or everything. */
  'manga.downloads.delete': { args: { sourceId: string; key: string; chapterKeys?: string[] } | { all: true }; result: { removed: number } };
  /** A saved chapter for offline reading, or null. */
  'manga.downloads.local': { args: { sourceId: string; key: string; chapterKey: string }; result: MangaLocalChapter | null };
  /** A saved page as a data: URL. */
  'manga.downloads.image': { args: { id: string; name: string }; result: { dataUrl: string } };
  /** The download settings; a patch changes them (synced, in backups). */
  'manga.downloads.settings': { args: Partial<MangaDownloadSettings> | undefined; result: MangaDownloadSettings };
}

export interface WasmProbeResult {
  /** 'core' = the core's own JSContext; 'fresh' = a new JSContext made like the core's (native). */
  context: 'core' | 'fresh' | 'node';
  supported: boolean;
  hasGlobal: boolean;
  validate?: boolean;
  compileMs?: number;
  /** Milliseconds per million loop iterations of the probe's spin function (interpreted ~10-100, JIT ~1). */
  msPer1M?: number;
  iterations?: number;
  addOk?: boolean;
  spinOk?: boolean;
  memory?: { startPages: number; endPages: number; touchOk: boolean };
  asyncInstantiate?: 'ok' | 'failed' | 'not-run';
  error?: string;
}

export interface WasmProbeReport {
  at: string;
  core: WasmProbeResult;
  fresh: WasmProbeResult | null;
  /** Why the fresh-context probe didn't run (app build without it, or its error). */
  freshError?: string;
  /** Local store path of the saved report (copied to the Diagnostics Folder with the rest of logs/). */
  file: string;
}
