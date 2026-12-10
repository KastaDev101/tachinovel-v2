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
  icon?: string;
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
  addedAt: number;
}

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
}

// ---------------------------------------------------------------------------------------------------------------
// JS adapters: `tachinovel-manga/1` (private files in tachinovel-private/manga/, packed into the personal app file
// under public/manga-sources/ with an index.json, or added from Files). The module runs in the gallery adapters'
// sandbox and gets the same context (src/core/media/contract.ts MediaContext: http, html (cheerio), crypto, cookie,
// log, storage, sleep); every request is paced per host by the app.
// ---------------------------------------------------------------------------------------------------------------

export const MANGA_JS_FORMAT = 'tachinovel-manga/1';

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
}

/** Filter values by id: multi = ids; tri = {include, exclude}; sort = an option id, `${id}:asc` for ascending. */
export type MangaJsFilters = Record<string, string | string[] | { include: string[]; exclude: string[] }>;

export interface MangaJsEntry {
  key: string;
  title: string;
  cover?: string;
  status?: MangaStatus;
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
  /** Newest chapter's upload date. */
  latestChapterAt?: number;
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
}

export interface MangaProgress {
  chapters: Record<string, MangaChapterProgress>;
  lastChapterKey?: string;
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
  at: number;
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
}

/** A chapter list as manga.chapters returns it: the source's list plus this device's read state. */
export interface MangaChapterWithState extends MangaChapter {
  read: boolean;
  /** Page last shown (only when started and not read). */
  page?: number;
}

/** The core's manga.* methods (core.ts V2Methods extends this). All are personal-flavor only. */
export interface MangaMethods {
  /** Installed sources (installs the ones packed into the app file first). */
  'manga.sources': { args: void; result: MangaSourceInfo[] };
  /** Add a source: `code` (JS adapter text), `aixBase64` (an Aidoku package), `url` (an .aix to download), or nothing = Files. */
  'manga.add': { args: { code?: string; aixBase64?: string; url?: string } | undefined; result: MangaSourceInfo | null };
  'manga.remove': { args: { sourceId: string }; result: { removed: boolean } };
  'manga.filters': { args: { sourceId: string }; result: MangaFilter[] };
  /** Browse: a listing (`listing` = its id), or a search (`query`, may be '' with filters). */
  'manga.list': {
    args: { sourceId: string; listing?: string; query?: string; page?: number; filters?: MangaFilterValue[] };
    result: MangaPageResult;
  };
  /** Series page. `manga` carries what the list knew (key + title at least); the result is the full details. */
  'manga.details': { args: { sourceId: string; manga: MangaEntry }; result: MangaDetails & { inLibrary: boolean } };
  'manga.chapters': { args: { sourceId: string; manga: MangaEntry }; result: MangaChapterWithState[] };
  'manga.pages': { args: { sourceId: string; manga: MangaEntry; chapter: MangaChapter }; result: MangaPage[] };
  /** An image through the core (headers the site wants), as a data: URL. For covers/pages the UI can't load itself. */
  'manga.image': { args: { sourceId: string; url: string; headers?: Record<string, string>; fallback?: string }; result: { dataUrl: string } };
  /**
   * A source answered with a bot check (error code CLOUDFLARE, reason bot-check): show the site in the visible check
   * screen (the one the galleries use), keep the session it sets, then retry the call. `url` defaults to the page that
   * asked for it, else the source's site.
   */
  'manga.verify': { args: { sourceId: string; url?: string }; result: { passed: boolean } };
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
  'manga.history.list': { args: { limit?: number } | undefined; result: MangaHistoryEntry[] };
  'manga.history.remove': { args: { sourceId: string; key: string } | { all: true }; result: { removed: number } };
  'manga.updates.list': { args: { limit?: number } | undefined; result: MangaUpdateEntry[] };
  /** Check every library series for new chapters (concurrency-limited); new ones go into the updates list. */
  'manga.updates.check': { args: void; result: { checked: number; newChapters: number; failed: number } };
  /** Is JavaScriptCore's WebAssembly usable here? Runs the probe in the core context and in a fresh JSContext. */
  'diagnostics.wasmProbe': { args: void; result: WasmProbeReport };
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
