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
  icon?: string;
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

/** The library's lists (Crunchyroll/AniList style), shown as category tabs. */
export type AnimeList = 'watching' | 'planning' | 'completed' | 'paused' | 'dropped';
export const ANIME_LISTS: readonly AnimeList[] = ['watching', 'planning', 'completed', 'paused', 'dropped'];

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
}

export interface AnimeLibrary {
  entries: AnimeLibraryEntry[];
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
}

/** Remembered per series: the last audio picked (starts on sub), auto-skip, subtitle language. */
export interface AnimeSeriesPrefs {
  audio?: AnimeAudio;
  autoSkip?: boolean;
  /** Subtitle language code; '' = off. */
  subLang?: string;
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
}

export interface AnimeUpdateEntry extends AnimeAiring {
  sourceId: string;
  name: string;
  /** This episode is already watched. */
  watched: boolean;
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
  /** Adult titles in Browse (sources that list them). */
  adult: boolean;
}

export interface AnimeEpisodeWithState extends AnimeEpisode {
  watched: boolean;
  /** Seconds watched (only while started and not watched). */
  position?: number;
  /** 0..1 progress for the tile's bar. */
  progress?: number;
}

export interface AnimeDetailsResult extends AnimeDetails {
  inLibrary: boolean;
  list?: AnimeList;
}

/** The core's anime.* methods (core.ts V2Methods extends this). Personal flavor only. */
export interface AnimeMethods {
  /** Installed sources (installs the ones packed into the app file first). */
  'anime.sources': { args: void; result: AnimeSourceInfo[] };
  /** Add a source: `code` (adapter text) or nothing = Files. */
  'anime.add': { args: { code?: string } | undefined; result: AnimeSourceInfo | null };
  'anime.remove': { args: { sourceId: string }; result: { removed: boolean } };
  'anime.home': { args: { sourceId: string }; result: AnimeShelf[] };
  /** Browse (no query) or search; cursor paging (`next` from the last page, '' or absent = first). */
  'anime.list': { args: { sourceId: string; query?: string; next?: string; filters?: AnimeFilters }; result: AnimePage<AnimeEntry> };
  'anime.schedule': { args: { sourceId: string; week?: number }; result: AnimeAiring[] };
  'anime.details': { args: { sourceId: string; key: string }; result: AnimeDetailsResult };
  'anime.episodes': { args: { sourceId: string; key: string }; result: AnimeEpisodeWithState[] };
  /** An episode's streams, subtitles and skip times (AniSkip by MAL id when the site has none). */
  'anime.streams': { args: { sourceId: string; key: string; episode: number; mal?: number; length?: number }; result: AnimeSources };
  /** A subtitle file fetched through the core (its headers), sniffed and converted: cues + a WebVTT copy. */
  'anime.subtitle': { args: { sourceId: string; url: string; headers?: Record<string, string> }; result: { cues: AnimeCue[]; vtt: string; from: 'vtt' | 'srt' | 'ass' } };
  /** A seek-preview sprite map (WebVTT), parsed. */
  'anime.thumbnails': { args: { sourceId: string; url: string; headers?: Record<string, string> }; result: AnimeThumb[] };
  'anime.library.get': { args: void; result: AnimeLibrary };
  'anime.library.add': { args: { sourceId: string; entry: AnimeEntry; list?: AnimeList }; result: AnimeLibraryEntry };
  'anime.library.setList': { args: { sourceId: string; key: string; list: AnimeList }; result: AnimeLibraryEntry };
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
  'anime.history.list': { args: { limit?: number } | undefined; result: AnimeHistoryEntry[] };
  'anime.history.remove': { args: { sourceId: string; key: string } | { all: true }; result: { removed: number } };
  /** New episodes for library series (each source's "recent" feed, one request per source, cached 10 min). */
  'anime.updates.list': { args: { refresh?: boolean } | undefined; result: AnimeUpdateEntry[] };
  'anime.prefs.get': { args: { sourceId: string; key: string }; result: AnimeSeriesPrefs };
  'anime.prefs.set': { args: { sourceId: string; key: string; prefs: AnimeSeriesPrefs }; result: AnimeSeriesPrefs };
  'anime.settings.get': { args: void; result: AnimeSettings };
  'anime.settings.set': { args: Partial<AnimeSettings>; result: AnimeSettings };
}
