/**
 * Anime section (personal flavor): THE shared contract between the engine (src/core/anime/**, run in the lazy
 * anime-host bundle), the core's `anime.*` handlers (core.ts) and the UI (src/ui/anime/**). Types only, no runtime
 * code, so the UI may import it.
 *
 * Source kinds front one contract (AnimeSource), like manga/contract.ts:
 *   - 'js': our private adapters, format `tachinovel-anime/1` (the shape is tachinovel-private/anime/contract.d.ts,
 *     copied below as AnimeJsAdapter); same sandbox and request pacing as the gallery and manga adapters;
 *   - 'local': downloaded episodes (later); 'pc': the companion (later).
 *
 * Keys: a series is `{sourceId, key}`; the library, progress and prefs use `animeRef(sourceId, key)`. Episodes are
 * their numbers. Times are seconds (playback) or epoch ms (library, history). Nothing here works around a takedown,
 * login, bot check or DRM: a removed title is shown as removed, a protected stream is never played.
 */

/** AniList's enums, the common vocabulary (discovery keys on AniList ids and these values). */
export type AnimeFormat = 'TV' | 'TV_SHORT' | 'MOVIE' | 'OVA' | 'ONA' | 'SPECIAL' | 'MUSIC';
export type AnimeStatus = 'RELEASING' | 'FINISHED' | 'NOT_YET_RELEASED' | 'HIATUS' | 'CANCELLED';
export type AnimeSeason = 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL';

export const ANIME_FORMATS: readonly AnimeFormat[] = ['TV', 'TV_SHORT', 'MOVIE', 'OVA', 'ONA', 'SPECIAL', 'MUSIC'];
export const ANIME_STATUSES: readonly AnimeStatus[] = ['RELEASING', 'FINISHED', 'NOT_YET_RELEASED', 'HIATUS', 'CANCELLED'];
export const ANIME_SEASONS: readonly AnimeSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

/** Ids on other databases; anilist/mal are the ones the app uses, the rest are kept for matching. */
export interface AnimeIds {
  anilist?: number;
  mal?: number;
  kitsu?: number;
  anidb?: number;
  tvdb?: number;
  tmdb?: number;
  imdb?: string;
}

export interface AnimeTitle {
  romaji?: string;
  english?: string;
  native?: string;
}

/** Episode counts per audio, when the site says (raw = original audio without subtitles). */
export interface AnimeEpisodeCounts {
  raw?: number;
  sub?: number;
  dub?: number;
}

export interface AnimeEntry {
  /** Opaque, stable across launches. */
  key: string;
  title: AnimeTitle;
  cover?: string;
  /** Average colour of the cover (placeholder tint), "#rrggbb". */
  color?: string;
  banner?: string;
  format?: AnimeFormat;
  status?: AnimeStatus;
  season?: AnimeSeason;
  year?: number;
  /** 0-100. */
  score?: number;
  popularity?: number;
  episodes?: number;
  counts?: AnimeEpisodeCounts;
  /** Minutes per episode. */
  duration?: number;
  adult?: boolean;
  ids: AnimeIds;
  /** Next episode to air (unix seconds). */
  nextAiring?: { episode: number; at: number };
  /** Its genres when the list gives them (genre grids keep an entry only if they name the genre). */
  genres?: string[];
  /** The site's own grouping of a show's seasons (anime site 1: show_cluster_id/position), when its list says. */
  cluster?: { id: string; position?: number };
  /** In a related list: how it relates (AniList's words: SEQUEL, PREQUEL, PARENT, SIDE_STORY, ...). */
  relation?: string;
  /** Added by the engine: the show this title is one season/movie of, when it is one of several (franchise.ts). */
  group?: AnimeGroupTag;
}

/**
 * How seasons were put together into one show (anime/franchise.ts; strongest first): the site's own grouping, its
 * season list, the library's earlier merge, a shared TVDB / TMDB id, a sequel/prequel movie or OVA, or (fallback)
 * the same title once season words are stripped.
 */
export type AnimeGroupBasis = 'site' | 'seasons' | 'library' | 'tvdb' | 'tmdb' | 'relation' | 'title';

/** The show a title belongs to: one tile in Browse, search, genres, recommendations and the library. */
export interface AnimeGroupTag {
  /** Stable while the same seasons are in it; the screens de-duplicate on `keys` (works across pages too). */
  id: string;
  /** The show's name (its first season's title without season words). */
  name: string;
  /** The weakest evidence the grouping needed (see AnimeGroupBasis). */
  by: AnimeGroupBasis;
  /** Seasons, movies and specials known so far. */
  count: number;
  /** Of those, TV seasons (the rest are movies, OVAs and specials): the tile line says "3 Seasons · Movie". */
  seasons: number;
  /** Movies, OVAs and specials. */
  extras: number;
  /** Their keys (same source; at most 60). */
  keys: string[];
}

export type AnimeSeasonKind = 'season' | 'movie' | 'ova' | 'special';

/** One item of a series page's season picker. */
export interface AnimeFranchiseItem {
  key: string;
  title: AnimeTitle;
  cover?: string;
  year?: number;
  format?: AnimeFormat;
  kind: AnimeSeasonKind;
  /** "Season 2", "Movie", "OVA", "Special". */
  label: string;
  /** What sets it apart from the show's name ("The Final Season Part 2", "Mugen Train"); may be empty. */
  detail: string;
  episodes?: number;
  /** How it was tied to the show. */
  by: AnimeGroupBasis;
  /** Episodes watched in it (this phone's progress). */
  watched: number;
  /** Last watched (epoch ms). */
  lastAt?: number;
}

/** anime.franchise: a show's seasons, movies and specials, in picker order, and the one being watched. */
export interface AnimeFranchise {
  id: string;
  name: string;
  by: AnimeGroupBasis;
  /** The season to open on: the one watched last, else the library's, else the one asked for. */
  current: string;
  items: AnimeFranchiseItem[];
}

export interface AnimeSeasonLink {
  key: string;
  title: AnimeTitle;
  cover?: string;
  year?: number;
  number?: number;
}

export interface AnimeDetails extends AnimeEntry {
  description?: string;
  genres: string[];
  studios?: string[];
  /** Wide key art (16:9), clear logo, trailer. */
  backdrop?: string;
  logo?: string;
  trailer?: { site: string; id: string };
  startDate?: string;
  endDate?: string;
  /** The seasons of the same show, in order (this entry included). */
  seasons?: AnimeSeasonLink[];
  related?: AnimeEntry[];
  recommendations?: AnimeEntry[];
  url?: string;
}

export interface AnimeEpisode {
  number: number;
  title?: string;
  /** Still image (16:9). */
  image?: string;
  /** ISO date. */
  airDate?: string;
  /** Seconds. */
  duration?: number;
  description?: string;
  filler?: boolean;
}

/** Audio: original (sub) or English dub. subs: soft = separate subtitle files, hard = burned into the picture. */
export type AnimeAudio = 'sub' | 'dub';
export type AnimeSubKind = 'soft' | 'hard' | 'none';

export interface AnimeStream {
  url: string;
  type: 'hls' | 'mp4';
  /** Height in pixels when the site says (HLS masters list their own variants). */
  height?: number;
  /** Referer / Origin / User-Agent only. */
  headers?: Record<string, string>;
}

export interface AnimeSubtitle {
  url: string;
  /** Language code as the site gives it (en, eng, ...). */
  lang?: string;
  label: string;
  /** What the site calls it; the app sniffs the bytes anyway (files named .vtt are often SRT). */
  format: 'vtt' | 'srt' | 'ass';
  forced?: boolean;
  default?: boolean;
  headers?: Record<string, string>;
}

export interface AnimeSkip {
  kind: 'intro' | 'outro' | 'recap';
  /** Seconds. */
  start: number;
  end: number;
}

/** Playlist rewriting a stream needs before AVPlayer can use it (segment host swap, playlist query). */
export interface AnimeHlsRewrite {
  segmentOrigin?: string;
  playlistQuery?: Record<string, string>;
  dropQuery?: string[];
}

/** One playable choice: a provider for one audio/sub combination, with its mirrors (servers). */
export interface AnimeVariant {
  audio: AnimeAudio;
  subs: AnimeSubKind;
  provider: string;
  servers: { name: string; streams: AnimeStream[] }[];
  subtitles: AnimeSubtitle[];
  /** WebVTT mapping time ranges to preview images (seek thumbnails). */
  thumbnailsVtt?: string;
  rewrite?: AnimeHlsRewrite;
}

export interface AnimeSources {
  number: number;
  /** Best first (the site's own order, rewrite-free providers ahead). */
  variants: AnimeVariant[];
  skips: AnimeSkip[];
  /** Where the skip times came from (the site, or AniSkip by MAL id when the site had none). */
  skipsFrom?: 'site' | 'aniskip';
}

export interface AnimeAiring {
  key: string;
  title: AnimeTitle;
  cover?: string;
  episode: number;
  /** Unix seconds. */
  at: number;
  audio?: AnimeAudio | 'raw';
  ids: AnimeIds;
}

export interface AnimeShelf {
  id: string;
  name: string;
  items: AnimeEntry[];
}

/** A filter control (the manga adapters' kinds plus a numeric range). */
export interface AnimeFilterDef {
  id: string;
  name: string;
  kind: 'sort' | 'select' | 'multi' | 'tri' | 'text' | 'range';
  options?: { id: string; name: string }[];
  default?: string;
  min?: number;
  max?: number;
  /** multi/tri genre filter whose options passed the live genre audit (genre grids trust its lists). */
  verified?: boolean;
}

/** Values by filter id: multi = ids; tri = {include, exclude}; range = [from, to]; sort/select/text = a string. */
export type AnimeFilters = Record<string, string | string[] | { include: string[]; exclude: string[] } | [number, number]>;

/** Cursor paging: pass `next` back for the following page ('' = first page). */
export interface AnimePage<T> {
  items: T[];
  hasNext: boolean;
  next?: string;
}

// ---------------------------------------------------------------------------------------------------------------
// JS adapters: `tachinovel-anime/1` (tachinovel-private/anime/contract.d.ts is the source of truth). They run in the
// gallery adapters' sandbox with the same MediaContext; error prefixes: NEEDS_BROWSER: <url> | LOGIN: | NOT_FOUND: |
// REMOVED: <reason> (takedown).
// ---------------------------------------------------------------------------------------------------------------

export const ANIME_JS_FORMAT = 'tachinovel-anime/1';

export interface AnimeJsAdapter {
  id: string;
  name: string;
  site: string;
  version: string;
  lang: string;
  adult: boolean;
  icon?: string;
  imageHeaders?: Record<string, string>;
  rate?: { maxConcurrent?: number; minGapMs?: number };
  browser?: 'api' | 'all';
  filters: AnimeFilterDef[];
  home?(): Promise<AnimeShelf[]>;
  catalogue(next: string, filters?: AnimeFilters): Promise<AnimePage<AnimeEntry>>;
  search(query: string, next: string, filters?: AnimeFilters): Promise<AnimePage<AnimeEntry>>;
  schedule?(weekOffset: number): Promise<AnimeAiring[]>;
  recent?(): Promise<AnimeAiring[]>;
  details(key: string): Promise<AnimeDetails>;
  episodes(key: string): Promise<AnimeEpisode[]>;
  sources(key: string, episode: number): Promise<AnimeSources>;
  findByIds?(ids: AnimeIds, title: string): Promise<string | null>;
}

export interface AnimeJsModule {
  format: string;
  /** `ctx` is the gallery adapters' MediaContext. */
  create(ctx: unknown): AnimeJsAdapter;
}

// ---------------------------------------------------------------------------------------------------------------
// Installed sources and the engine contract.
// ---------------------------------------------------------------------------------------------------------------

export type AnimeSourceKind = 'js' | 'local' | 'pc';

export interface AnimeSourceInfo {
  id: string;
  name: string;
  kind: AnimeSourceKind;
  version: string;
  lang: string;
  site: string;
  /** The source's own https icon URL (a packed picture comes once from anime.icons, see bundledIcon). */
  icon?: string;
  /** A picture is packed into the app file: the page gets it once from anime.icons (bundled-icons.ts). */
  bundledIcon?: true;
  /** The site lists adult titles (shown only with the adult setting on). */
  adult: boolean;
  filters: AnimeFilterDef[];
  imageHeaders?: Record<string, string>;
  /** What the source can do beyond browse/series/episodes/sources. */
  can: { home: boolean; schedule: boolean; recent: boolean; findByIds: boolean };
  addedAt: number;
}

/** What every source kind implements (js/host.ts; local and pc later). */
export interface AnimeSource {
  readonly info: Omit<AnimeSourceInfo, 'addedAt'>;
  readonly rate?: unknown;
  home(): Promise<AnimeShelf[]>;
  catalogue(next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>>;
  search(query: string, next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>>;
  schedule(weekOffset: number): Promise<AnimeAiring[]>;
  recent(): Promise<AnimeAiring[]>;
  details(key: string): Promise<AnimeDetails>;
  episodes(key: string): Promise<AnimeEpisode[]>;
  sources(key: string, episode: number): Promise<AnimeSources>;
  findByIds(ids: AnimeIds, title: string): Promise<string | null>;
}

// ---------------------------------------------------------------------------------------------------------------
// Player data: subtitle cues, seek thumbnails.
// ---------------------------------------------------------------------------------------------------------------

/**
 * One subtitle cue, already converted (SRT/WebVTT/ASS → this): `text` keeps only <i>, <b>, <u> and line breaks;
 * `line` = where it sits (ASS \an7-9 and WebVTT top lines → 'top'); `align` from \an1/4/7 (left) and \an3/6/9 (right).
 */
export interface AnimeCue {
  start: number;
  end: number;
  text: string;
  line: 'top' | 'bottom';
  align: 'left' | 'center' | 'right';
}

/** A seek-preview image: the time range and the crop of a sprite sheet. */
export interface AnimeThumb {
  start: number;
  end: number;
  url: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Library, progress, history, prefs, settings (anime/service.ts). Library, progress, history, prefs and settings
// live in the synced store; sources and caches on the device.
// ---------------------------------------------------------------------------------------------------------------

/** "<sourceId>\u0001<key>". */
export type AnimeRef = string;

/**
 * A library list's id (the lists are the Library's tabs; the user makes, renames, reorders and deletes them: Anime ›
 * More › Lists). The five starting lists keep the ids older versions saved ('watching' … 'dropped', ANIME_LISTS), so
 * their shows map 1:1; lists the user makes get ids of their own (anime/lists.ts).
 */
export type AnimeList = string;
/** The five starting lists (the fixed lists of older versions). */
export type AnimeStarterList = 'watching' | 'planning' | 'completed' | 'paused' | 'dropped';
export const ANIME_LISTS: readonly AnimeStarterList[] = ['watching', 'planning', 'completed', 'paused', 'dropped'];

/** One library list, in the Library's tab order. */
export interface AnimeListInfo {
  id: AnimeList;
  /** 1-40 characters, unique (case-insensitive). */
  name: string;
  /** Check for new episodes: update checks (pull to refresh, background) and New Episodes cover its shows. Starting lists: on, except Dropped. */
  updates: boolean;
  /** Settings › Anime › Auto-Download New Episodes covers its shows (a show's own choice still wins). Starting lists: Watching only. */
  autoDownload: boolean;
}

/** anime.library.setLists: a list as the Lists screen sends it (no id or an unknown one = a new list; new lists check for updates, no auto-download). */
export interface AnimeListEdit {
  id?: string;
  name: string;
  updates?: boolean;
  autoDownload?: boolean;
}

export interface AnimeLibraryEntry {
  sourceId: string;
  key: string;
  /** Display title (English, else romaji, else native). */
  name: string;
  title: AnimeTitle;
  cover?: string;
  color?: string;
  banner?: string;
  format?: AnimeFormat;
  status?: AnimeStatus;
  year?: number;
  ids: AnimeIds;
  list: AnimeList;
  addedAt: number;
  lastWatchedAt?: number;
  /** Episodes the source lists (from the last episode list the app saw, else the entry's count). */
  episodes?: number;
  /** Watched episodes. */
  watched: number;
  /** The episode to watch next and how far into it (0..1) when started. */
  nextEpisode?: number;
  nextProgress?: number;
  nextAiring?: { episode: number; at: number };
  /** Other seasons of the same show folded into this entry (their progress stays under their own keys). */
  members?: string[];
  /** Each season key's adult flag as its source gave it (this entry's key and its members'), saved once known: the
   *  home-server push files a season under ERO or not by it, per title, never per source. */
  adultKeys?: Record<string, boolean>;
  /** How the folded seasons were tied to it. */
  mergedBy?: AnimeGroupBasis;
  /** The site's own show grouping (kept so a restore on another phone groups the same way). */
  cluster?: { id: string; position?: number };
  /** Added when read (never saved): the show it is part of. */
  group?: AnimeGroupTag;
}

export interface AnimeLibrary {
  entries: AnimeLibraryEntry[];
  /** The lists in tab order (never empty). */
  lists: AnimeListInfo[];
}

export interface AnimeEpisodeProgress {
  /** Seconds. */
  position: number;
  duration: number;
  watched: boolean;
  at: number;
}

export interface AnimeSeriesProgress {
  /** By episode number (as a string key). */
  episodes: Record<string, AnimeEpisodeProgress>;
  last?: number;
  /** Bookmarked episode numbers (the episode list's Bookmarked filter); synced and in backups (unioned on merge). */
  bookmarks?: number[];
}

/** anime.migrate: what moving a show to another source carries (episodes match by number; a dry run only counts). */
export interface AnimeMigrateResult {
  watched: number;
  carried: number;
  bookmarks: number;
  /** The episode to watch next on the target. */
  next?: number;
  entry?: AnimeLibraryEntry;
}

/** Remembered per series: the last audio picked (starts on sub), auto-skip, subtitle language. */
export interface AnimeSeriesPrefs {
  audio?: AnimeAudio;
  /** Skip intros and credits in this show (series ⋯ › Skip Intros & Credits); unset = Settings › Anime › Player. */
  autoSkip?: boolean;
  /** Subtitle language code; '' = off. */
  subLang?: string;
  /** Queue new episodes as they come out (anime/downloads.ts autoNew); unset = Settings › Anime › Downloads. */
  autoDownload?: boolean;
  /** Delete saved episodes once watched (anime/downloads.ts sweep); unset = Settings › Anime › Downloads. */
  deleteAfterWatched?: boolean;
  /** The series page's episode list: newest first (unset = episode 1 first). */
  episodesDesc?: boolean;
  /** The series page's episode list shows bookmarked episodes only. */
  bookmarkedOnly?: boolean;
}

export interface AnimeHistoryEntry {
  sourceId: string;
  key: string;
  name: string;
  cover?: string;
  episode: number;
  episodeTitle?: string;
  image?: string;
  position: number;
  duration: number;
  at: number;
  /** Added when read (never saved): the show it is part of and which part ("Season 2", "Movie"). */
  group?: AnimeGroupTag;
  part?: string;
}

export interface AnimeUpdateEntry extends AnimeAiring {
  sourceId: string;
  name: string;
  /** This episode is already watched. */
  watched: boolean;
  /** When this phone first saw it (ms): the badge counts what was found since New Episodes was last opened. */
  foundAt?: number;
}

export type AnimeQuality = 'auto' | '1080' | '720' | '480';
export type AnimeSubSize = 'small' | 'medium' | 'large' | 'xlarge';
export type AnimeSubBackground = 'none' | 'shadow' | 'box';

export interface AnimeSubtitleStyle {
  size: AnimeSubSize;
  /** CSS-style colour "#rrggbb". */
  color: string;
  background: AnimeSubBackground;
  outline: boolean;
  font: 'system' | 'rounded' | 'serif';
}

export interface AnimeSettings {
  schemaVersion: 1;
  /** Audio for a series with no choice of its own yet. Starts on sub. */
  audio: AnimeAudio;
  subtitles: boolean;
  /** Preferred subtitle language code. */
  subLang: string;
  style: AnimeSubtitleStyle;
  autoSkipIntro: boolean;
  autoSkipOutro: boolean;
  autoNext: boolean;
  /** Seconds the "Next episode" card counts down. */
  countdown: number;
  qualityWifi: AnimeQuality;
  qualityCellular: AnimeQuality;
  /** Adult titles in Browse (sources that list them) and mature genres in the recommendations. On by default. */
  adult: boolean;
  /** Picture height saved episodes are downloaded at ('auto' = the best the stream has). */
  downloadQuality: AnimeQuality;
  /** Downloads wait for Wi-Fi (never use cellular). On by default. */
  downloadWifiOnly: boolean;
  /** Seconds a double-tap (and the player's back / forward buttons) jumps: 5, 10, 15 or 30. */
  seekStep: number;
  /** Picture in Picture starts by itself when the app is left during playback. */
  autoPip: boolean;
  /** Default for every show without its own choice: queue new episodes as they come out, for shows on lists with Auto-Download on (Watching at the start). */
  autoDownload: boolean;
  /** Auto-downloaded episodes kept per show, the newest ones (0 = no limit). Episodes saved by hand never count. */
  autoDownloadKeep: number;
  /** Default for every show without its own choice: delete a saved episode once it is watched (or 90% played). */
  deleteAfterWatched: boolean;
  /** Hours a watched episode stays saved before it is deleted (0 = right after watching). */
  deleteDelayHours: number;
}

// ---------------------------------------------------------------------------------------------------------------
// Downloads (anime/downloads.ts): episodes saved on the phone for offline watching. The queue and its state live in
// the core (device-only store); the native downloader (AnimeDownloads plugin, ios/App/App/Native/Anime) fetches one
// episode at a time into app storage excluded from backup; the subtitle (converted) and skip times are kept with it.
// ---------------------------------------------------------------------------------------------------------------

export type AnimeDownloadStatus = 'queued' | 'running' | 'paused' | 'failed' | 'done';

export interface AnimeDownload {
  /** Folder-safe ([A-Za-z0-9_-], at most 100 characters): the native folder's name. */
  id: string;
  sourceId: string;
  key: string;
  /** Series name and cover, so the Downloads tab works offline. */
  name: string;
  cover?: string;
  episode: number;
  episodeTitle?: string;
  image?: string;
  /** Seconds (the episode list's length when known). */
  duration?: number;
  mal?: number;
  /** The audio and quality it is saved in (the show's sub/dub, the download quality setting). */
  audio: AnimeAudio;
  quality: AnimeQuality;
  status: AnimeDownloadStatus;
  /** 0..1 while it downloads. */
  progress: number;
  bytes: number;
  addedAt: number;
  doneAt?: number;
  /** Failed tries so far (a retryable failure goes back in the queue, at most 3 tries). */
  tries: number;
  /** Not started again before this time (epoch ms; a retry's pause). */
  retryAt?: number;
  error?: string;
  /** Saved: the file to play (a file:// URL from the native downloader). */
  file?: string;
  /** The subtitle saved with it: its label and language; forced = signs only. */
  sub?: { label: string; lang?: string; forced?: boolean };
  /** The stream's burned-in or soft subtitles kind (a hard-sub episode keeps its picture subtitles). */
  subs?: AnimeSubKind;
  skips?: AnimeSkip[];
  skipsFrom?: 'site' | 'aniskip';
  /** Queued by auto-download (new episodes): only these count towards (and are trimmed by) the keep-newest limit. */
  auto?: boolean;
}

/** A new episode offered to auto-download (the update check knows its number, sometimes its title and still). */
export type AnimeNewEpisode = number | { number: number; title?: string; image?: string; duration?: number };

/** What auto-download did with the new episodes of one show. */
export interface AnimeAutoDownloadResult {
  /** Episodes put in the queue. */
  queued: number[];
  /** Older auto-downloaded episodes dropped by the keep-newest limit (their files are deleted by the page). */
  removed: string[];
  /** Why nothing was queued: auto-download is off for the show, or nothing new was left to fetch. */
  reason?: 'off' | 'nothing-new';
}

/** What the native downloader fetches for one episode (anime.downloads.start). */
export interface AnimeDownloadPlan {
  id: string;
  /** The HLS master (the variant's first https stream). */
  url: string;
  /** Referer / Origin / User-Agent only. */
  headers: Record<string, string>;
  audio: AnimeAudio;
  /** Highest picture height wanted; null = the best the stream has. */
  maxHeight: number | null;
  /** Shown by iOS for the transfer. */
  title: string;
}

export interface AnimeDownloadsState {
  items: AnimeDownload[];
  /** Bytes of every saved episode (and the ones downloading). */
  bytes: number;
  wifiOnly: boolean;
}

export interface AnimeEpisodeWithState extends AnimeEpisode {
  watched: boolean;
  /** Seconds watched (only while started and not watched). */
  position?: number;
  /** 0..1 progress for the tile's bar. */
  progress?: number;
  bookmarked?: boolean;
}

export interface AnimeDetailsResult extends AnimeDetails {
  /** This show is in the library (this season, or another season of it the library folded in). */
  inLibrary: boolean;
  list?: AnimeList;
  /** The library entry's key when another season of the show holds it (Change List / Remove use it). */
  libraryKey?: string;
}

/** The core's anime.* methods (core.ts V2Methods extends this). Personal flavor only. */
export interface AnimeMethods {
  /** Installed sources (installs the ones packed into the app file first). */
  'anime.sources': { args: void; result: AnimeSourceInfo[] };
  /** The packed source pictures by source id (data: URLs), asked once per page load (sources carry `bundledIcon`). */
  'anime.icons': { args: void; result: { icons: Record<string, string> } };
  /** Add a source: `code` (adapter text) or nothing = Files. */
  'anime.add': { args: { code?: string } | undefined; result: AnimeSourceInfo | null };
  'anime.remove': { args: { sourceId: string }; result: { removed: boolean } };
  'anime.home': { args: { sourceId: string }; result: AnimeShelf[] };
  /** Browse (no query) or search; cursor paging (`next` from the last page, '' or absent = first). */
  'anime.list': { args: { sourceId: string; query?: string; next?: string; filters?: AnimeFilters }; result: AnimePage<AnimeEntry> };
  'anime.schedule': { args: { sourceId: string; week?: number }; result: AnimeAiring[] };
  'anime.details': { args: { sourceId: string; key: string }; result: AnimeDetailsResult };
  /** The show's seasons, movies and specials (season picker) and the one being watched (franchise.ts). */
  'anime.franchise': { args: { sourceId: string; key: string }; result: AnimeFranchise };
  /** The show each title belongs to ("<sourceId>\u0001<key>" refs; History, Continue Watching, Downloads), with its part. */
  'anime.groupsOf': { args: { refs: string[] }; result: Record<string, { group?: AnimeGroupTag; part?: string }> };
  /** Idle prefetch of details + episode list of the tiles on screen (at most 4; core net/prefetch.ts, lowest priority). */
  'anime.prefetch': { args: { sourceId: string; scope?: string; kind: 'series'; keys: string[] }; result: { queued: number } };
  'anime.episodes': { args: { sourceId: string; key: string }; result: AnimeEpisodeWithState[] };
  /** An episode's streams, subtitles and skip times (AniSkip by MAL id when the site has none). */
  'anime.streams': { args: { sourceId: string; key: string; episode: number; mal?: number; length?: number; kept?: boolean }; result: AnimeSources };
  /** A subtitle file fetched through the core (its headers), sniffed and converted: cues + a WebVTT copy. */
  'anime.subtitle': { args: { sourceId: string; url: string; headers?: Record<string, string> }; result: { cues: AnimeCue[]; vtt: string; from: 'vtt' | 'srt' | 'ass' } };
  /** A seek-preview sprite map (WebVTT), parsed. */
  'anime.thumbnails': { args: { sourceId: string; url: string; headers?: Record<string, string> }; result: AnimeThumb[] };
  'anime.library.get': { args: void; result: AnimeLibrary };
  /** `list`: a list's id (unknown or absent: the show's list, else Plan to Watch, else the first list). */
  'anime.library.add': { args: { sourceId: string; entry: AnimeEntry; list?: AnimeList }; result: AnimeLibraryEntry };
  'anime.library.setList': { args: { sourceId: string; key: string; list: AnimeList }; result: AnimeLibraryEntry };
  /**
   * Make, rename, reorder and delete lists: the full new list in tab order (at least one). Shows on a deleted list
   * move to `moveTo[deletedId]` (else the first list): never out of the library.
   */
  'anime.library.setLists': { args: { lists: AnimeListEdit[]; moveTo?: Record<string, string> }; result: AnimeLibrary };
  'anime.library.remove': { args: { sourceId: string; key: string }; result: { removed: boolean } };
  /**
   * Playback position (every few seconds, on pause and on close). Counts as watched at 90% or at the outro start
   * (`outroStart`), or when `watched` is given. Adds a history row; moves a library entry on to the next episode.
   */
  'anime.progress.set': {
    args: {
      sourceId: string;
      key: string;
      episode: number;
      position: number;
      duration: number;
      outroStart?: number;
      watched?: boolean;
      name?: string;
      cover?: string;
      episodeTitle?: string;
      image?: string;
    };
    result: AnimeEpisodeProgress;
  };
  'anime.progress.get': { args: { sourceId: string; key: string }; result: AnimeSeriesProgress };
  'anime.progress.mark': { args: { sourceId: string; key: string; episodes: number[]; watched: boolean }; result: { changed: number } };
  /** Bookmark / un-bookmark episodes (the episode list's long-press and select mode). */
  'anime.bookmarks.set': { args: { sourceId: string; key: string; episodes: number[]; bookmarked: boolean }; result: { changed: number } };
  /**
   * Move a show to another source (a "Source removed" one too): watched marks, positions and bookmarks by episode
   * number, its list and dates, history rows and the show's own audio/subtitle choices. `dryRun`: count only.
   */
  'anime.migrate': {
    args: { from: { sourceId: string; key: string }; to: { sourceId: string; entry: AnimeEntry }; dryRun?: boolean };
    result: AnimeMigrateResult;
  };
  'anime.history.list': { args: { limit?: number } | undefined; result: AnimeHistoryEntry[] };
  /** `episode`: only that episode's row; without it, every row of the show. */
  'anime.history.remove': { args: { sourceId: string; key: string; episode?: number } | { all: true }; result: { removed: number } };
  /** New episodes for library series (each source's "recent" feed, one request per source, cached 10 min). */
  'anime.updates.list': { args: { refresh?: boolean } | undefined; result: AnimeUpdateEntry[] };
  /** Pull to refresh: every show checked now (like updates.list with refresh), answering what it found. */
  'anime.updates.check': { args: void; result: { checked: number; newChapters: number; failed: number } };
  'anime.prefs.get': { args: { sourceId: string; key: string }; result: AnimeSeriesPrefs };
  'anime.prefs.set': { args: { sourceId: string; key: string; prefs: AnimeSeriesPrefs }; result: AnimeSeriesPrefs };
  'anime.settings.get': { args: void; result: AnimeSettings };
  'anime.settings.set': { args: Partial<AnimeSettings>; result: AnimeSettings };
  /** Sources turned off in Settings › Anime (kept installed; Browse skips them). Synced, and in backups. */
  'anime.sources.disabled': { args: void; result: string[] };
  'anime.sources.setEnabled': { args: { sourceId: string; on: boolean }; result: string[] };
  /** Downloads: the queue and the saved episodes, newest first. */
  'anime.downloads.list': { args: void; result: AnimeDownloadsState };
  /** Queue episodes of one show (already queued or saved ones are skipped); audio = the show's sub/dub. */
  'anime.downloads.add': {
    args: {
      sourceId: string;
      key: string;
      name: string;
      cover?: string;
      mal?: number;
      audio?: AnimeAudio;
      /** Default: the download quality setting. */
      quality?: AnimeQuality;
      episodes: { number: number; title?: string; image?: string; duration?: number }[];
    };
    result: { added: number; items: AnimeDownload[] };
  };
  /**
   * The next episode to fetch (or `id`): marked running, its stream picked (audio, quality), subtitle and skip times
   * saved. null when nothing waits. A failure to find a stream marks it failed (or queued again) and throws.
   */
  'anime.downloads.start': { args: { id?: string } | undefined; result: { item: AnimeDownload; plan: AnimeDownloadPlan } | null };
  /** Progress of the running download (kept in memory, written every few seconds). */
  'anime.downloads.progress': { args: { id: string; progress: number; bytes?: number }; result: { quiet: true } };
  /** The native downloader's answer: saved (file, bytes) or failed (error, code: retryable ones go back in the queue). */
  'anime.downloads.finish': { args: { id: string; ok: boolean; file?: string; bytes?: number; error?: string; code?: string }; result: AnimeDownload | null };
  'anime.downloads.pause': { args: { ids: string[] }; result: { changed: number } };
  /** Back in the queue; `running` = ids whose paused native transfer carried on (they stay running). */
  'anime.downloads.resume': { args: { ids: string[]; running?: string[] }; result: { changed: number } };
  /** Forget downloads (queued, failed or saved) and their subtitles; the UI deletes the native files. */
  'anime.downloads.remove': { args: { ids: string[] }; result: { removed: string[] } };
  /**
   * Auto-download: queue the new episodes of one show (`seriesId` = sourceId + U+0001 + key, or sourceId and key) when
   * auto-download is on for it, in its sub/dub at the download quality, newest first up to the keep limit. Called by
   * the update check (manual refresh and background); each episode number is offered once, so a deleted one stays gone.
   */
  'anime.downloads.autoNew': {
    args: { seriesId?: string; sourceId?: string; key?: string; newEpisodes: AnimeNewEpisode[]; name?: string; cover?: string; mal?: number };
    result: AnimeAutoDownloadResult;
  };
  /**
   * Delete after watched: drops saved episodes that are watched (or 90% played) once the delay has passed, plus
   * anything trimmed earlier while the page was away. Returns every dropped id: the page deletes their files.
   * `settled` = no episode is playing (else episodes played in the last 10 minutes are left alone).
   */
  'anime.downloads.sweep': { args: { settled?: boolean } | undefined; result: { removed: string[] } };
  /** A saved episode to play offline (its file, subtitle cues and skip times), or null. */
  'anime.downloads.local': { args: { sourceId: string; key: string; episode: number }; result: { item: AnimeDownload; cues: AnimeCue[] } | null };
}
