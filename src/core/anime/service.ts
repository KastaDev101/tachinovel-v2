/**
 * The Anime section's engine (personal flavor; runs inside the lazy anime-host bundle, src/core/lazy/anime-host.ts):
 * installed sources, browse/series/episode/stream calls paced per host, subtitles and seek thumbnails converted for
 * the player, AniSkip as the backup for skip times, and the library, watch progress, history, per-series prefs and
 * settings.
 *
 * Files:
 *   local  anime/sources/index.json + <id>.js   installed sources (device only, like gallery and manga sources)
 *   local  anime/storage/<id>/<key>              an adapter's own small values (ctx.storage)
 *   synced anime/library.json, progress.json, history.json, prefs.json, settings.json
 * Sources packed into the personal app file (public/anime-sources/index.json listing *.js files, by Kasta's PC packer,
 * never in this repo) install themselves once per app file, like the gallery and manga sources.
 */
import type { FileStore, LogLevel } from '@v1/shared/contracts/platform.ts';
import type { MediaHostDeps } from '../media/host.ts';
import { type ChallengeGate, RateGroup, type RateMemory, type RateTimer } from '../media/rate.ts';
import type { HttpCache } from '../net/http-cache.ts';
import { memoize, unmemo, type Memoized, type MemoNet, type MemoSpec } from '../net/memo.ts';
import { bundledIdMatches, installBundled, readRetired } from '../bundled-install.ts';
import { iconsReply, markBundledIcon, readBundledIcons, type BundledIconMap } from '../bundled-icons.ts';
import { AnimeDownloads } from './downloads.ts';
import { isAnimeSourceError } from './errors.ts';
import { cleanSkips, displayTitle, isWatched } from './playback.ts';
import { AnimeListError, applyListEdits, defaultListId, hasList, listFlag, starterLists, upgradeAnimeLibrary, ANIME_LISTS_VERSION, type AnimeLibraryFile } from './lists.ts';
import { parseSubtitle, parseThumbnails, toWebVtt, type SubtitleFormat } from './subtitles.ts';
import { runRoundRobin, type RoundRobinResult, type UnitFindings, type UpdateUnit } from '../updates/round-robin.ts';
import { skipForUpdate, type UpdateSkipRules } from '../updates/skip.ts';
import {
  type AnimeAiring,
  type AnimeAutoDownloadResult,
  type AnimeCue,
  type AnimeDetailsResult,
  type AnimeEntry,
  type AnimeEpisodeProgress,
  type AnimeEpisodeWithState,
  type AnimeFilters,
  type AnimeHistoryEntry,
  type AnimeLibrary,
  type AnimeLibraryEntry,
  type AnimeListInfo,
  type AnimeMigrateResult,
  type AnimeNewEpisode,
  type AnimePage,
  type AnimeRef,
  type AnimeSeriesPrefs,
  type AnimeSeriesProgress,
  type AnimeSettings,
  type AnimeShelf,
  type AnimeSkip,
  type AnimeSource,
  type AnimeSourceInfo,
  type AnimeSources,
  type AnimeThumb,
  type AnimeUpdateEntry,
} from './contract.ts';

export interface AnimeServiceDeps {
  /** The shared response cache and the per-host learned pacing (net/): every adapter GET goes through them. */
  net?: { cache?: HttpCache; memory?: RateMemory; gate?: ChallengeGate } & MemoNet;
  local: FileStore;
  synced: FileStore;
  /** Evaluates an adapter file into a source (js/host.ts createJsAnimeSource with the bundle's HTML parser). */
  build(code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label: string): AnimeSource;
  /** Text HTTP (the core's, with its bot-check handling). */
  get: MediaHostDeps['get'];
  pickFile(types: string[]): Promise<string | null>;
  readAbsolute(abs: string): string | null;
  confirm(title: string, message: string, action: string): Promise<boolean>;
  log(level: LogLevel, message: string): void;
  now(): number;
  sha256Hex?(text: string): string;
  cookie?(url: string, name: string): string;
  readBundled?(rel: string): string | null;
  /** Load a page in the hidden web view so the site's own script sets its session (no challenge solving). */
  warmBrowser?(url: string): Promise<void>;
  sleep?(ms: number): Promise<void>;
  timer?: RateTimer;
  /** A state file couldn't be saved (a full iPhone): core.ts tells the owner once (v1's storage alarm). */
  writeFailed?(err: unknown): void;
}

interface SourceRow extends AnimeSourceInfo {
  file: string;
}

/**
 * Anime site calls kept parsed (net/memo.ts): catalogue/search pages and home shelves fresh 2 min, shown up to a day
 * old while the fresh one loads (next page read ahead on Wi-Fi, by its cursor); details and episode lists fresh
 * 10 min / 2 min, shown up to a week / a day old. Streams are never kept (expiring addresses).
 */
const nextCursor = (i: number) => (args: unknown[], r: unknown): unknown[] | null => {
  const p = r as { hasNext?: boolean; next?: unknown } | null;
  return p?.hasNext === true && typeof p.next === 'string' && p.next ? args.map((x, j) => (j === i ? p.next : x)) : null;
};
const DAY = 24 * 3600_000;
/** Other source calls counted as the owner's (they jump the host's queue). */
const ANIME_OWNER_CALLS = ['sources', 'schedule', 'recent'] as const;

export const ANIME_MEMO: Record<string, MemoSpec> = {
  home: { opts: { freshMs: 120_000, staleMs: DAY } },
  catalogue: { opts: { freshMs: 120_000, staleMs: DAY }, next: nextCursor(0) },
  search: { opts: { freshMs: 120_000, staleMs: DAY }, next: nextCursor(1) },
  details: { opts: { freshMs: 600_000, staleMs: 7 * DAY } },
  episodes: { opts: { freshMs: 120_000, staleMs: DAY } },
};

const INDEX = 'anime/sources/index.json';
const BUNDLED = 'anime/bundled.json';
const LIBRARY = 'anime/library.json';
const PROGRESS = 'anime/progress.json';
const HISTORY = 'anime/history.json';
const PREFS = 'anime/prefs.json';
const SETTINGS = 'anime/settings.json';
const MAX_HISTORY = 300;
const MAX_SOURCE_CHARS = 4 * 1024 * 1024;
const UPDATES_TTL = 10 * 60_000;
/** Episodes seen per library show (+ when each source's feed was first read); found new episodes. Device only. */
const KNOWN = 'anime/known.json';
const FOUND = 'anime/updates.json';
const MAX_FOUND = 500;
const MAX_KNOWN_PER_SHOW = 2000;
const UPDATE_CONCURRENCY = 2;
const ANISKIP = 'https://api.aniskip.com/v2/skip-times';

export const animeRef = (sourceId: string, key: string): AnimeRef => `${sourceId}\u0001${key}`;

export const DEFAULT_SETTINGS: AnimeSettings = {
  schemaVersion: 1,
  audio: 'sub',
  subtitles: true,
  subLang: 'en',
  style: { size: 'medium', color: '#ffffff', background: 'shadow', outline: true, font: 'system' },
  autoSkipIntro: false,
  autoSkipOutro: false,
  autoNext: true,
  countdown: 5,
  qualityWifi: 'auto',
  qualityCellular: '720',
  adult: true,
  downloadQuality: '1080',
  downloadWifiOnly: true,
  seekStep: 10,
  autoPip: true,
  autoDownload: false,
  autoDownloadKeep: 0,
  deleteAfterWatched: false,
  deleteDelayHours: 0,
};

/** Seconds a double-tap can jump (the player's back / forward symbols exist for these). */
export const ANIME_SEEK_STEPS = [5, 10, 15, 30] as const;
/** Hours a watched download may wait before it is deleted. */
export const ANIME_DELETE_DELAYS = [0, 1, 6, 24, 72, 168] as const;

export class AnimeError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_ARGS') {
    super(message);
    this.code = code;
  }
}

/**
 * A file with the right schema but a list or record field missing or of the wrong kind (an older build, a backup edited
 * by hand, a merge of mismatched files) gets that field from the empty state, so no screen meets `null` or a string
 * where a list belongs. Fields that are numbers, strings or flags are left to the code that reads them.
 */
function healShape<T>(parsed: T, template: T): T {
  const kind = (x: unknown): string => (Array.isArray(x) ? 'array' : x === null ? 'null' : typeof x);
  const p = parsed as Record<string, unknown>;
  for (const [k, v] of Object.entries(template as Record<string, unknown>)) {
    if (v && typeof v === 'object' && kind(p[k]) !== kind(v)) p[k] = v;
    else if (Array.isArray(p[k]) && (p[k] as unknown[]).some((x) => x === null || x === undefined)) p[k] = (p[k] as unknown[]).filter((x) => x !== null && x !== undefined);
  }
  return parsed;
}

/** Serialized, coalesced JSON writes: the newest state wins, never two writes of one file at once. */
class JsonFile<T extends { schemaVersion: 1 }> {
  private value: T | null = null;
  private loading: Promise<T> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private readonly store: FileStore;
  private readonly path: string;
  private readonly empty: () => T;
  /** Brings a loaded (or new) value up to date in place (anime/lists.ts for the library); saved with the next change. */
  private readonly hooks: { upgrade?(v: T): unknown };
  /** A save failed (a full iPhone): core.ts tells the owner once (v1's storage alarm). */
  onFail: ((err: unknown) => void) | undefined;

  constructor(store: FileStore, path: string, empty: () => T, upgrade?: (v: T) => unknown) {
    this.store = store;
    this.path = path;
    this.empty = empty;
    this.hooks = upgrade ? { upgrade } : {};
  }

  get(): Promise<T> {
    if (this.value) return Promise.resolve(this.value);
    this.loading ??= (async () => {
      let v: T = this.empty();
      let text: string | null;
      try {
        text = await this.store.readText(this.path);
      } catch (err) {
        // Can't be read right now (iCloud offline, a locked file): this call fails and the next one tries again. Never
        // an empty state, which the next save would write over the real file.
        this.loading = null;
        throw Object.assign(new AnimeError(`Couldn't read ${this.path} right now (${err instanceof Error ? err.message : String(err)}). Try again.`, 'STORAGE'), { retryable: true });
      }
      if (text) {
        try {
          const parsed = JSON.parse(text) as T;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.schemaVersion === 1) v = healShape(parsed, this.empty());
          // Another schema (a newer build's file, then an older build installed): kept aside before it is replaced.
          else await this.store.writeText(`${this.path}.damaged`, text).catch(() => undefined);
        } catch {
          await this.store.writeText(`${this.path}.damaged`, text).catch(() => undefined);
        }
      }
      this.hooks.upgrade?.(v);
      this.value = v;
      return v;
    })();
    return this.loading;
  }

  /** Forget the copy in memory (a backup restore rewrote the file). */
  async reset(): Promise<void> {
    await this.writing?.catch(() => undefined);
    this.value = null;
    this.loading = null;
  }

  /** Not `async`: the caller gets this.writing itself (marked handled below), so `void save()` can't leave an unhandled rejection. */
  save(): Promise<void> {
    this.dirty = true;
    if (this.writing) return this.writing;
    this.writing = (async () => {
      while (this.dirty) {
        this.dirty = false;
        const dir = this.path.slice(0, this.path.lastIndexOf('/'));
        if (dir) this.store.mkdirp(dir);
        await this.store.writeText(this.path, JSON.stringify(this.value));
      }
    })()
      .catch((err: unknown) => {
        // The state stays in memory and the next save writes it all again.
        this.onFail?.(err);
        throw Object.assign(new AnimeError(`Couldn't save ${this.path} on this iPhone: ${err instanceof Error ? err.message : String(err)}`, 'STORAGE'), { retryable: true });
      })
      .finally(() => {
        this.writing = null;
      });
    // Fire-and-forget callers (`void save()`) never leave an unhandled rejection; awaiting callers still get the error.
    this.writing.catch(() => undefined);
    return this.writing;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function needString(v: unknown, name: string): string {
  if (typeof v !== 'string' || !v) throw new AnimeError(`${name} is required`);
  return v;
}

function needEpisode(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new AnimeError('episode is required');
  return v;
}

const finite = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);

/** Small in-memory LRU (subtitles, thumbnails, AniSkip answers). */
class Lru<V> {
  private readonly map = new Map<string, V>();
  private readonly max: number;
  constructor(max: number) {
    this.max = max;
  }
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V): void {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  delete(k: string): void {
    this.map.delete(k);
  }
}

export class AnimeService {
  private readonly d: AnimeServiceDeps;
  private readonly sourcesById = new Map<string, Promise<AnimeSource>>();
  private readonly rates = new Map<string, RateGroup>();
  private bundledSync: Promise<number> | null = null;
  /** Packed source icons (public/anime-sources/icons.json), read once. */
  private bundledIcons: BundledIconMap | null = null;
  private readonly library: JsonFile<AnimeLibraryFile>;
  /** Shows removed from the library in the last few minutes (in memory): the Library's Undo puts one back as it was. */
  private readonly removedShows = new Map<AnimeRef, { at: number; entry: AnimeLibraryEntry }>();
  private readonly progress: JsonFile<{ schemaVersion: 1; series: Record<AnimeRef, AnimeSeriesProgress> }>;
  private readonly history: JsonFile<{ schemaVersion: 1; entries: AnimeHistoryEntry[] }>;
  private readonly prefs: JsonFile<{ schemaVersion: 1; series: Record<AnimeRef, AnimeSeriesPrefs> }>;
  private readonly settingsFile: JsonFile<AnimeSettings>;
  private readonly subtitles = new Lru<Promise<{ cues: AnimeCue[]; vtt: string; from: SubtitleFormat }>>(24);
  private readonly thumbs = new Lru<Promise<AnimeThumb[]>>(12);
  private readonly aniskip = new Lru<Promise<AnimeSkip[]>>(60);
  private readonly recentCache = new Map<string, { at: number; list: Promise<AnimeAiring[]> }>();
  private readonly known: JsonFile<{ schemaVersion: 1; series: Record<AnimeRef, string[]>; sources: Record<string, number> }>;
  private readonly found: JsonFile<{ schemaVersion: 1; entries: StoredAnimeUpdate[] }>;
  /** When the feeds were last read for the New Episodes list (a pull-to-refresh or the background run counts too). */
  private feedsCheckedAt = 0;
  /** Saved episodes and the download queue (downloads.ts). */
  readonly downloads: AnimeDownloads;

  /** A backup restore rewrote the files: read them again. */
  async reloadState(): Promise<void> {
    for (const f of [this.library, this.progress, this.history, this.prefs, this.settingsFile, this.known, this.found]) await f.reset();
  }

  constructor(d: AnimeServiceDeps) {
    this.d = d;
    this.downloads = new AnimeDownloads({
      local: d.local,
      now: () => d.now(),
      log: (level, message) => d.log(level, message),
      settings: () => this.settings(),
      prefsGet: (sourceId, key) => this.prefsGet(sourceId, key),
      streams: (args) => this.streams(args),
      subtitle: (sourceId, url, headers) => this.subtitle(sourceId, url, headers),
      progressGet: (sourceId, key) => this.progressGet(sourceId, key),
      libraryEntry: async (sourceId, key) => {
        const lib = await this.library.get();
        const e = lib.entries[animeRef(sourceId, key)];
        return e ? { ...e, listAutoDownload: listFlag(lib.lists, e.list, 'autoDownload') } : null;
      },
    });
    this.library = new JsonFile<AnimeLibraryFile>(d.synced, LIBRARY, () => ({ schemaVersion: 1, listsVersion: ANIME_LISTS_VERSION, lists: starterLists(), entries: {} }), upgradeAnimeLibrary);
    this.progress = new JsonFile(d.synced, PROGRESS, () => ({ schemaVersion: 1, series: {} }));
    this.history = new JsonFile(d.synced, HISTORY, () => ({ schemaVersion: 1, entries: [] }));
    this.prefs = new JsonFile(d.synced, PREFS, () => ({ schemaVersion: 1, series: {} }));
    this.settingsFile = new JsonFile(d.synced, SETTINGS, () => ({ ...DEFAULT_SETTINGS, style: { ...DEFAULT_SETTINGS.style } }));
    this.known = new JsonFile(d.local, KNOWN, () => ({ schemaVersion: 1, series: {}, sources: {} }));
    this.found = new JsonFile(d.local, FOUND, () => ({ schemaVersion: 1, entries: [] }));
    for (const f of [this.library, this.progress, this.history, this.prefs, this.settingsFile, this.known, this.found]) f.onFail = (err) => d.writeFailed?.(err);
  }

  private rate(id: string): RateGroup {
    let g = this.rates.get(id);
    if (!g) {
      g = new RateGroup(() => this.d.now(), this.d.timer, this.d.net);
      this.rates.set(id, g);
    }
    return g;
  }

  // ---- sources ----

  private async index(): Promise<SourceRow[]> {
    const text = await this.d.local.readText(INDEX).catch(() => null);
    if (!text) return [];
    try {
      const list = JSON.parse(text) as unknown;
      return Array.isArray(list) ? (list.filter((r) => isObj(r) && typeof r.id === 'string' && typeof r.file === 'string') as SourceRow[]) : [];
    } catch {
      return [];
    }
  }

  async sources(): Promise<AnimeSourceInfo[]> {
    await this.syncBundled();
    return (await this.index()).map(({ file: _file, ...info }) => markBundledIcon(info, this.packedIcons()));
  }
  private packedIcons(): BundledIconMap {
    return (this.bundledIcons ??= readBundledIcons(this.d.readBundled?.bind(this.d)));
  }

  /** The packed source pictures (anime.icons): asked once per page load; the source list only marks who has one. */
  icons(): { icons: Record<string, string> } {
    return iconsReply(this.packedIcons());
  }


  private build(code: string, label: string): AnimeSource {
    let group: RateGroup | null = null;
    let ns = '_new';
    const src = this.d.build(
      code,
      {
        get: (url, headers, body) =>
          group ? group.fetch(url, (x) => this.d.get(url, x ? { ...headers, ...x } : headers, body), { headers, ...(body !== undefined ? { body } : {}) }) : this.d.get(url, headers, body),
        log: (level, message) => this.d.log(level, message),
        ...(this.d.sha256Hex ? { sha256Hex: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        ...(this.d.cookie ? { cookie: (u: string, n: string) => this.d.cookie?.(u, n) ?? '' } : {}),
        ...(this.d.sleep ? { sleep: (ms: number) => this.d.sleep?.(ms) ?? Promise.resolve() } : {}),
        storage: {
          get: (k) => this.d.local.readText(`anime/storage/${ns}/${k}`).catch(() => null),
          set: async (k, v) => {
            const path = `anime/storage/${ns}/${k}`;
            if (v === null) {
              if (this.d.local.exists(path)) this.d.local.remove(path);
            } else {
              this.d.local.mkdirp(`anime/storage/${ns}`);
              await this.d.local.writeText(path, v);
            }
          },
        },
      },
      label,
    );
    ns = src.info.id;
    const g = (group = this.rate(src.info.id));
    g.setHint(src.rate);
    // Site calls through the parsed-result cache + read-ahead (net/memo.ts); never the streams (expiring addresses).
    // The owner's calls jump each host's queue; read-ahead waits while one runs (media/rate.ts).
    return memoize(src, `anime:${src.info.id}`, String(src.info.version), ANIME_MEMO, this.d.net, () => g.calm(), {
      owner: (f) => g.owner(f),
      background: (f, h) => g.background(f, h),
      wrap: ANIME_OWNER_CALLS,
    });
  }

  /**
   * Idle prefetch asked by the screens (net/prefetch.ts: lowest priority, only while the source is idle, dropped when
   * `scope` changes): 'series' = details + episode list of the tiles on screen (at most 4).
   */
  async prefetch(args: { sourceId: string; scope?: string; kind: 'series'; keys?: unknown[] }): Promise<{ queued: number }> {
    const src = (await this.source(needString(args?.sourceId, 'sourceId'))) as AnimeSource & Partial<Memoized>;
    if (!src.aheadAll || !src.fresh) return { queued: 0 };
    const scope = typeof args.scope === 'string' ? args.scope : `anime:${args.sourceId}`;
    let queued = 0;
    // One job per series (details + episode list together): one prefetch slot each, so the next page still fits.
    for (const key of (Array.isArray(args.keys) ? args.keys : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 400).slice(0, 4))
      if (!src.fresh('details', [key]) || !src.fresh('episodes', [key])) {
        queued++;
        void src.aheadAll(scope, [
          ['details', [key]],
          ['episodes', [key]],
        ]);
      }
    return { queued };
  }

  async source(id: string): Promise<AnimeSource> {
    let p = this.sourcesById.get(id);
    if (!p) {
      p = (async () => {
        await this.syncBundled();
        const row = (await this.index()).find((r) => r.id === id);
        if (!row) throw new AnimeError('This anime source is not installed', 'NOT_FOUND');
        if (row.kind !== 'js') throw new AnimeError('This kind of anime source is not built yet', 'NOT_FOUND');
        const code = await this.d.local.readText(row.file);
        if (code === null) throw new AnimeError(`${row.name}: its file is missing, add it again`, 'NOT_FOUND');
        return this.build(code, row.name);
      })();
      p.catch(() => this.sourcesById.delete(id));
      this.sourcesById.set(id, p);
    }
    return p;
  }

  /** anime.add: adapter code, or a file picked in Files. */
  async add(args: { code?: string } | undefined, opts?: { silent?: boolean }): Promise<AnimeSourceInfo | null> {
    let code: string;
    if (typeof args?.code === 'string') code = args.code;
    else {
      const abs = await this.d.pickFile(['public.javascript', 'public.plain-text', 'public.data']);
      if (!abs) return null;
      const text = this.d.readAbsolute(abs);
      if (text === null) throw new AnimeError('That file could not be read');
      code = text;
    }
    if (code.length > MAX_SOURCE_CHARS) throw new AnimeError('That file is too big to be an anime source');
    const src = this.build(code, 'new anime source');
    const list = await this.index();
    const existing = list.find((e) => e.id === src.info.id);
    if (existing && !opts?.silent && !(await this.d.confirm(`Replace ${existing.name}?`, `Version ${existing.version} is installed. The new one is version ${src.info.version}.`, 'Replace'))) return null;
    const file = `anime/sources/${src.info.id}.js`;
    this.d.local.mkdirp('anime/sources');
    await this.d.local.writeText(file, code);
    const info: AnimeSourceInfo = { ...src.info, addedAt: existing?.addedAt ?? this.d.now() };
    await this.d.local.writeText(INDEX, JSON.stringify([...list.filter((e) => e.id !== info.id), { ...info, file }], null, 1));
    this.sourcesById.set(info.id, Promise.resolve(src));
    this.d.log('info', `Anime source added: ${info.id} ${info.version}`);
    return info;
  }

  async remove(sourceId: string): Promise<{ removed: boolean }> {
    const list = await this.index();
    const row = list.find((r) => r.id === sourceId);
    if (!row) return { removed: false };
    if (this.d.local.exists(row.file)) this.d.local.remove(row.file);
    await this.d.local.writeText(INDEX, JSON.stringify(list.filter((r) => r.id !== sourceId), null, 1));
    this.sourcesById.delete(sourceId);
    return { removed: true };
  }

  /** Sources in the app file (public/anime-sources/), installed once per app file. */
  syncBundled(): Promise<number> {
    this.bundledSync ??= (async () => {
      if (!this.d.readBundled) return 0;
      const read = (rel: string): string | null => this.d.readBundled?.(rel) ?? null;
      const indexText = read('index.json');
      if (!indexText) return 0;
      let names: unknown;
      try {
        names = JSON.parse(indexText);
      } catch {
        return 0;
      }
      const files = (Array.isArray(names) ? names : []).filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9._-]{1,80}\.js$/.test(n)).slice(0, 50);
      const items = files.map((f) => [f, read(f)] as const).filter((x): x is readonly [string, string] => typeof x[1] === 'string');
      const stored = await this.d.local.readText(BUNDLED).catch(() => null);
      const { installed, failed, removed, marker } = await installBundled({
        items,
        listed: files,
        retired: readRetired(read),
        stored,
        ...(this.d.sha256Hex ? { hash: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        install: async (_f, content) => (await this.add({ code: content }, { silent: true }))?.id ?? false,
        // A source parked out of the app file is uninstalled (a copy the user replaced by hand stays); the watch list,
        // progress and history are kept.
        uninstall: async (f, info) => {
          const rows = (await this.index()).filter((r) => (info.sourceId ? r.id === info.sourceId : info.legacy && bundledIdMatches(f, r.id)));
          for (const row of rows) {
            const stored = await this.d.local.readText(row.file).catch(() => null);
            if (stored !== null && info.matches(stored) === false) continue;
            await this.remove(row.id);
            this.d.log('info', `anime: ${row.id} left the app file: uninstalled`);
          }
          return true;
        },
        onError: (f, err) => this.d.log('warn', `anime: bundled source ${f} not installed: ${err instanceof Error ? err.message : String(err)}`),
        now: this.d.now(),
      });
      if (!marker) return 0;
      this.d.local.mkdirp('anime');
      await this.d.local.writeText(BUNDLED, JSON.stringify(marker));
      this.d.log('info', `anime: ${installed} bundled source(s) installed or updated${removed ? `, ${removed} removed` : ''}${failed ? `, ${failed} failed (tried again next launch)` : ''}`);
      return installed;
    })().catch((err: unknown) => {
      this.d.log('warn', `anime: bundled sources failed: ${String(err)}`);
      return 0;
    });
    return this.bundledSync;
  }

  /**
   * Run a source call; when the site wants its own page first (NEEDS_BROWSER), load that page once in the hidden web
   * view (a real browser, no challenge solving) and retry. Still blocked: the error goes to the UI as a bot check.
   */
  private async browse<T>(sourceId: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (!isAnimeSourceError(err) || err.kind !== 'NEEDS_BROWSER') throw err;
      const url = err.url ?? (await this.index()).find((r) => r.id === sourceId)?.site;
      if (url && this.d.warmBrowser) {
        try {
          await this.d.warmBrowser(url);
          return await call();
        } catch (again) {
          if (!isAnimeSourceError(again) || again.kind !== 'NEEDS_BROWSER') throw again;
        }
      }
      throw err;
    }
  }

  // ---- browse ----

  async home(sourceId: string): Promise<AnimeShelf[]> {
    const src = await this.source(sourceId);
    const adult = (await this.settings()).adult;
    const shelves = await this.browse(sourceId, () => src.home());
    return shelves.map((s) => ({ ...s, items: adult ? s.items : s.items.filter((e) => !e.adult) })).filter((s) => s.items.length > 0);
  }

  /** Browse (no query) or search, by cursor. Adult titles only with the adult setting on. */
  async list(args: { sourceId: string; query?: string; next?: string; filters?: AnimeFilters }): Promise<AnimePage<AnimeEntry>> {
    const sourceId = needString(args?.sourceId, 'sourceId');
    const src = await this.source(sourceId);
    const next = typeof args.next === 'string' ? args.next : '';
    const filters: AnimeFilters = isObj(args.filters) ? { ...args.filters } : {};
    const adult = (await this.settings()).adult;
    if (!adult && src.info.filters.some((f) => f.id === 'adult')) filters['adult'] = 'false';
    const q = typeof args.query === 'string' ? args.query.trim() : '';
    const page = await this.browse(sourceId, () => (q ? src.search(q, next, filters) : src.catalogue(next, filters)));
    return adult ? page : { ...page, items: page.items.filter((e) => !e.adult) };
  }

  async schedule(sourceId: string, week = 0): Promise<AnimeAiring[]> {
    const src = await this.source(sourceId);
    const w = typeof week === 'number' && Number.isFinite(week) ? Math.max(-4, Math.min(4, Math.round(week))) : 0;
    return this.browse(sourceId, () => src.schedule(w));
  }

  async details(sourceId: string, key: string): Promise<AnimeDetailsResult> {
    const src = await this.source(sourceId);
    const d = await this.browse(sourceId, () => src.details(needString(key, 'key')));
    const entry = (await this.library.get()).entries[animeRef(sourceId, key)];
    if (entry) {
      // Keep the library card fresh (cover, status, next airing) without a separate refresh.
      Object.assign(entry, { name: displayTitle(d.title) || entry.name, title: d.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.status ? { status: d.status } : {}) });
      if (d.nextAiring) entry.nextAiring = d.nextAiring;
      else delete entry.nextAiring;
      void this.library.save();
    }
    return { ...d, inLibrary: !!entry, ...(entry ? { list: entry.list } : {}) };
  }

  async episodes(sourceId: string, key: string): Promise<AnimeEpisodeWithState[]> {
    const src = await this.source(sourceId);
    const list = await this.browse(sourceId, () => src.episodes(needString(key, 'key')));
    const ref = animeRef(sourceId, key);
    const prog = (await this.progress.get()).series[ref];
    const marks = prog?.bookmarks?.length ? new Set(prog.bookmarks) : null;
    const out = list.map((e): AnimeEpisodeWithState => {
      const p = prog?.episodes[String(e.number)];
      const b = marks?.has(e.number) ? { bookmarked: true } : {};
      if (!p) return { ...e, watched: false, ...b };
      if (p.watched) return { ...e, watched: true, progress: 1, ...b };
      return { ...e, watched: false, position: p.position, ...(p.duration > 0 ? { progress: Math.min(1, p.position / p.duration) } : {}), ...b };
    });
    const libFile = await this.library.get();
    const entry = libFile.entries[ref];
    if (entry) {
      this.recount(entry, out, prog, this.listsOf(libFile));
      void this.library.save();
    }
    return out;
  }

  /** An episode's streams; skip times from AniSkip (by MAL id) when the site gives none. */
  async streams(args: { sourceId: string; key: string; episode: number; mal?: number; length?: number }): Promise<AnimeSources> {
    const sourceId = needString(args?.sourceId, 'sourceId');
    const key = needString(args.key, 'key');
    const ep = needEpisode(args.episode);
    const src = await this.source(sourceId);
    const s = await this.browse(sourceId, () => src.sources(key, ep));
    if (!s.variants.length) throw new AnimeError('No playable stream for this episode on the site', 'NOT_FOUND');
    const skips = cleanSkips(s.skips);
    if (skips.length) return { ...s, skips, skipsFrom: 'site' };
    if (typeof args.mal === 'number' && args.mal > 0) {
      const found = await this.aniSkip(args.mal, ep, finite(args.length)).catch(() => []);
      if (found.length) return { ...s, skips: found, skipsFrom: 'aniskip' };
    }
    return { ...s, skips: [] };
  }

  /** AniSkip (public API, no key; credited in About): intro/outro/recap by MAL id + episode (+ length). */
  aniSkip(mal: number, episode: number, length: number): Promise<AnimeSkip[]> {
    const url = `${ANISKIP}/${Math.round(mal)}/${episode}?types%5B%5D=op&types%5B%5D=ed&types%5B%5D=recap&types%5B%5D=mixed-op&types%5B%5D=mixed-ed&episodeLength=${Math.round(length)}`;
    return this.cached(this.aniskip, url, async () => {
      const r = await this.rate('aniskip').fetch(url, () => this.d.get(url, { Accept: 'application/json' }));
      if (r.status === 404) return [];
      if (r.status < 200 || r.status >= 300) throw new AnimeError(`AniSkip answered ${r.status}`, 'NETWORK');
      const data = JSON.parse(r.text) as { found?: boolean; results?: { skipType?: string; interval?: { startTime?: number; endTime?: number } }[] };
      if (!data.found || !Array.isArray(data.results)) return [];
      const out: AnimeSkip[] = [];
      for (const x of data.results) {
        const start = x.interval?.startTime;
        const end = x.interval?.endTime;
        if (typeof start !== 'number' || typeof end !== 'number') continue;
        const kind = x.skipType === 'op' || x.skipType === 'mixed-op' ? 'intro' : x.skipType === 'ed' || x.skipType === 'mixed-ed' ? 'outro' : x.skipType === 'recap' ? 'recap' : null;
        if (kind) out.push({ kind, start, end });
      }
      return cleanSkips(out);
    });
  }

  private async fetchText(sourceId: string, url: string, headers: Record<string, string>): Promise<string> {
    if (!/^https:\/\//i.test(url)) throw new AnimeError('Only https files can be loaded');
    const safe: Record<string, string> = {};
    for (const [k, v] of Object.entries(isObj(headers) ? headers : {})) if (/^(referer|origin|user-agent)$/i.test(k) && typeof v === 'string' && !/[\r\n]/.test(v)) safe[k] = v;
    const r = await this.rate(sourceId).fetch(url, () => this.d.get(url, safe));
    if (r.status < 200 || r.status >= 300) throw new AnimeError(`The file answered ${r.status}`, 'NETWORK');
    return r.text;
  }

  /** A subtitle file through the core (with the headers its host wants), sniffed and converted. */
  subtitle(sourceId: string, url: string, headers: Record<string, string> = {}): Promise<{ cues: AnimeCue[]; vtt: string; from: SubtitleFormat }> {
    needString(sourceId, 'sourceId');
    needString(url, 'url');
    return this.cached(this.subtitles, url, () =>
      this.fetchText(sourceId, url, headers).then((text) => {
        const parsed = parseSubtitle(text, /\.ass(\?|$)/i.test(url) ? 'ass' : undefined);
        if (!parsed) throw new AnimeError('The subtitle file is in a format the app can’t read', 'PLUGIN');
        return { cues: parsed.cues, vtt: toWebVtt(parsed.cues), from: parsed.from };
      }),
    );
  }

  thumbnails(sourceId: string, url: string, headers: Record<string, string> = {}): Promise<AnimeThumb[]> {
    needString(sourceId, 'sourceId');
    needString(url, 'url');
    return this.cached(this.thumbs, url, () => this.fetchText(sourceId, url, headers).then((text) => parseThumbnails(text, url)));
  }

  /** One load per key while it is kept; a failed load is forgotten so the next ask tries again. */
  private cached<V>(lru: Lru<Promise<V>>, key: string, load: () => Promise<V>): Promise<V> {
    let p = lru.get(key);
    if (!p) {
      const made = load();
      lru.set(key, made);
      made.catch(() => {
        if (lru.get(key) === made) lru.delete(key);
      });
      p = made;
    }
    return p;
  }

  // ---- library ----

  async libraryGet(): Promise<AnimeLibrary> {
    const lib = await this.library.get();
    return { entries: Object.values(lib.entries).sort((a, b) => (b.lastWatchedAt ?? b.addedAt) - (a.lastWatchedAt ?? a.addedAt)), lists: this.listsOf(lib).map((l) => ({ ...l })) };
  }

  /** The library's lists (upgradeAnimeLibrary made them on load: never empty). */
  private listsOf(lib: AnimeLibraryFile): AnimeListInfo[] {
    if (!lib.lists?.length) upgradeAnimeLibrary(lib);
    return lib.lists as AnimeListInfo[];
  }

  /**
   * anime.library.setLists: make, rename, reorder and delete lists (the whole new list, in tab order). Shows on a
   * deleted list move to `moveTo[id]` or the first list (anime/lists.ts applyListEdits).
   */
  async setLists(lists: unknown, moveTo?: unknown): Promise<AnimeLibrary> {
    const lib = await this.library.get();
    this.listsOf(lib);
    try {
      applyListEdits(lib, lists, moveTo, this.d.now());
    } catch (err) {
      if (err instanceof AnimeListError) throw new AnimeError(err.message);
      throw err;
    }
    await this.library.save();
    return this.libraryGet();
  }

  async libraryAdd(sourceId: string, entry: unknown, list?: unknown): Promise<AnimeLibraryEntry> {
    needString(sourceId, 'sourceId');
    if (!isObj(entry) || typeof entry.key !== 'string' || !entry.key) throw new AnimeError('entry.key is required');
    const e = entry as unknown as AnimeEntry;
    const lib = await this.library.get();
    const lists = this.listsOf(lib);
    const ref = animeRef(sourceId, e.key);
    const gone = this.removedShows.get(ref);
    this.removedShows.delete(ref);
    // Undo of a remove (re-added within a few minutes): date added, watched count and last watched come back.
    const old = lib.entries[ref] ?? (gone && this.d.now() - gone.at < 5 * 60_000 ? gone.entry : undefined);
    const row: AnimeLibraryEntry = {
      sourceId,
      key: e.key,
      name: displayTitle(e.title) || old?.name || e.key,
      title: isObj(e.title) ? e.title : (old?.title ?? {}),
      ids: isObj(e.ids) ? e.ids : (old?.ids ?? {}),
      list: typeof list === 'string' && hasList(lists, list) ? list : old && hasList(lists, old.list) ? old.list : defaultListId(lists),
      addedAt: old?.addedAt ?? this.d.now(),
      watched: old?.watched ?? 0,
      ...(e.cover ? { cover: e.cover } : old?.cover ? { cover: old.cover } : {}),
      ...(e.color ? { color: e.color } : {}),
      ...(e.banner ? { banner: e.banner } : {}),
      ...(e.format ? { format: e.format } : {}),
      ...(e.status ? { status: e.status } : {}),
      ...(e.year ? { year: e.year } : {}),
      ...(e.nextAiring ? { nextAiring: e.nextAiring } : {}),
      ...(e.episodes !== undefined ? { episodes: e.episodes } : old?.episodes !== undefined ? { episodes: old.episodes } : {}),
      ...(old?.lastWatchedAt ? { lastWatchedAt: old.lastWatchedAt } : {}),
    };
    // Something already watched: Watching, not Plan to Watch.
    const prog = (await this.progress.get()).series[ref];
    if (!old && list === undefined && prog && Object.keys(prog.episodes).length && hasList(lists, 'watching')) row.list = 'watching';
    this.recount(row, null, prog, lists);
    lib.entries[ref] = row;
    await this.library.save();
    return row;
  }

  async setList(sourceId: string, key: string, list: unknown): Promise<AnimeLibraryEntry> {
    const lib = await this.library.get();
    if (typeof list !== 'string' || !hasList(this.listsOf(lib), list)) throw new AnimeError('list must be the id of one of the library’s lists');
    const e = lib.entries[animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'))];
    if (!e) throw new AnimeError('That series is not in the library', 'NOT_FOUND');
    e.list = list;
    await this.library.save();
    return e;
  }

  async libraryRemove(sourceId: string, key: string): Promise<{ removed: boolean }> {
    const lib = await this.library.get();
    const ref = animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const old = lib.entries[ref];
    if (!old) return { removed: false };
    this.removedShows.set(ref, { at: this.d.now(), entry: old });
    delete lib.entries[ref];
    await this.library.save();
    return { removed: true };
  }

  /** Watched count, next episode and how far into it, from the progress (and the episode list when known). */
  private recount(entry: AnimeLibraryEntry, episodes: AnimeEpisodeWithState[] | null, prog: AnimeSeriesProgress | undefined, lists: readonly AnimeListInfo[]): void {
    const eps = prog?.episodes ?? {};
    entry.watched = Object.values(eps).filter((p) => p.watched).length;
    if (episodes) entry.episodes = episodes.length;
    const last = prog?.last;
    const lastP = last !== undefined ? eps[String(last)] : undefined;
    let next: number | undefined;
    if (last !== undefined && lastP && !lastP.watched) next = last;
    else if (episodes?.length) next = episodes.find((e) => !eps[String(e.number)]?.watched)?.number;
    else if (last !== undefined && lastP?.watched) {
      // The episode after the last one played, past any marked watched since.
      next = last + 1;
      for (let guard = 0; eps[String(next)]?.watched && guard < 5000; guard++) next++;
    }
    if (next !== undefined && !episodes && entry.episodes && next > entry.episodes) next = undefined;
    if (next === undefined) {
      delete entry.nextEpisode;
      delete entry.nextProgress;
    } else {
      entry.nextEpisode = next;
      const p = eps[String(next)];
      if (p && !p.watched && p.duration > 0) entry.nextProgress = Math.min(1, p.position / p.duration);
      else delete entry.nextProgress;
    }
    // Every episode of a finished show watched: Completed (while both starting lists exist; renamed ones keep their ids).
    if (entry.status === 'FINISHED' && entry.episodes && entry.watched >= entry.episodes && entry.list === 'watching' && hasList(lists, 'completed')) entry.list = 'completed';
  }

  // ---- progress & history ----

  async progressGet(sourceId: string, key: string): Promise<AnimeSeriesProgress> {
    return (await this.progress.get()).series[animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'))] ?? { episodes: {} };
  }

  async progressSet(args: {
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
  }): Promise<AnimeEpisodeProgress> {
    const sourceId = needString(args?.sourceId, 'sourceId');
    const key = needString(args.key, 'key');
    const ep = needEpisode(args.episode);
    const position = finite(args.position);
    const duration = finite(args.duration);
    const ref = animeRef(sourceId, key);
    const all = await this.progress.get();
    const series = (all.series[ref] ??= { episodes: {} });
    const old = series.episodes[String(ep)];
    const watched = args.watched === true || old?.watched === true || isWatched(position, duration, typeof args.outroStart === 'number' ? args.outroStart : undefined);
    const p: AnimeEpisodeProgress = { position, duration: duration || old?.duration || 0, watched, at: this.d.now() };
    series.episodes[String(ep)] = p;
    series.last = ep;
    await this.progress.save();

    const lib = await this.library.get();
    const entry = lib.entries[ref];
    if (entry) {
      entry.lastWatchedAt = p.at;
      if ((entry.list === 'planning' || entry.list === 'paused') && hasList(lib.lists, 'watching')) entry.list = 'watching';
      this.recount(entry, null, series, this.listsOf(lib));
      void this.library.save();
    }
    const h = await this.history.get();
    const name = args.name || entry?.name || h.entries.find((x) => x.sourceId === sourceId && x.key === key)?.name || '';
    const row: AnimeHistoryEntry = {
      sourceId,
      key,
      name,
      episode: ep,
      position,
      duration: p.duration,
      at: p.at,
      ...(args.cover || entry?.cover ? { cover: args.cover || entry?.cover } : {}),
      ...(args.episodeTitle ? { episodeTitle: args.episodeTitle } : {}),
      ...(args.image ? { image: args.image } : {}),
    };
    h.entries = [row, ...h.entries.filter((x) => !(x.sourceId === sourceId && x.key === key && x.episode === ep))].slice(0, MAX_HISTORY);
    await this.history.save();
    return p;
  }

  async progressMark(sourceId: string, key: string, episodes: unknown, watched: boolean): Promise<{ changed: number }> {
    const ref = animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const nums = (Array.isArray(episodes) ? episodes : []).filter((n): n is number => typeof n === 'number' && Number.isFinite(n)).slice(0, 20_000);
    const all = await this.progress.get();
    const series = (all.series[ref] ??= { episodes: {} });
    let changed = 0;
    for (const n of nums) {
      const old = series.episodes[String(n)];
      if (watched) {
        if (old?.watched) continue;
        series.episodes[String(n)] = { position: old?.duration ?? 0, duration: old?.duration ?? 0, watched: true, at: this.d.now() };
      } else {
        if (!old) continue;
        delete series.episodes[String(n)];
      }
      changed++;
    }
    await this.progress.save();
    const libFile = await this.library.get();
    const entry = libFile.entries[ref];
    if (entry && changed) {
      this.recount(entry, null, series, this.listsOf(libFile));
      void this.library.save();
    }
    return { changed };
  }

  /** anime.bookmarks.set: bookmark or un-bookmark episodes of a show (kept with its progress). */
  async bookmarksSet(sourceId: string, key: string, episodes: unknown, on: boolean): Promise<{ changed: number }> {
    const ref = animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const all = await this.progress.get();
    const series = (all.series[ref] ??= { episodes: {} });
    const marks = new Set(series.bookmarks ?? []);
    let changed = 0;
    for (const n of Array.isArray(episodes) ? episodes.slice(0, 20_000) : []) {
      if (typeof n !== 'number' || !Number.isFinite(n) || marks.has(n) === on) continue;
      if (on) marks.add(n);
      else marks.delete(n);
      changed++;
    }
    if (changed) {
      if (marks.size) series.bookmarks = [...marks].sort((a, b) => a - b);
      else delete series.bookmarks;
      await this.progress.save();
    }
    return { changed };
  }

  /**
   * anime.migrate: move a show to a show on another source. Episodes keep their numbers, so watched marks, positions
   * and bookmarks carry as they are (the target's own are kept: watched unioned, the newer position wins); the library
   * entry keeps its list and dates; history rows and the show's audio/subtitle choices move. `dryRun` only counts.
   */
  async migrate(args: { from?: { sourceId?: unknown; key?: unknown }; to?: { sourceId?: unknown; entry?: unknown }; dryRun?: boolean }): Promise<AnimeMigrateResult> {
    const fromSid = needString(args?.from?.sourceId, 'from.sourceId');
    const fromKey = needString(args.from?.key, 'from.key');
    const toSid = needString(args.to?.sourceId, 'to.sourceId');
    const e = args.to?.entry;
    if (!isObj(e) || typeof e.key !== 'string' || !e.key) throw new AnimeError('to.entry.key is required');
    const target = e as unknown as AnimeEntry;
    const fromRef = animeRef(fromSid, fromKey);
    const toRef = animeRef(toSid, target.key);
    if (fromRef === toRef) throw new AnimeError('That is the same show');
    await this.source(toSid);
    const all = await this.progress.get();
    const old = all.series[fromRef];
    const cur = all.series[toRef];
    const episodes: Record<string, AnimeEpisodeProgress> = { ...(cur?.episodes ?? {}) };
    let watched = 0;
    for (const [n, p] of Object.entries(old?.episodes ?? {})) {
      if (p.watched) watched++;
      const had = episodes[n];
      const newer = !had || p.at >= had.at ? p : had;
      episodes[n] = { ...newer, watched: p.watched || had?.watched === true, at: Math.max(p.at, had?.at ?? 0) };
    }
    const marks = [...new Set([...(cur?.bookmarks ?? []), ...(old?.bookmarks ?? [])])].sort((a, b) => a - b);
    const last = old?.last ?? cur?.last;
    const next: AnimeSeriesProgress = { episodes, ...(last !== undefined ? { last } : {}), ...(marks.length ? { bookmarks: marks } : {}) };
    const lib = await this.library.get();
    const oldEntry = lib.entries[fromRef];
    const probe: AnimeLibraryEntry = oldEntry ? { ...oldEntry } : { sourceId: toSid, key: target.key, name: '', title: {}, ids: {}, list: 'watching', addedAt: 0, watched: 0 };
    this.recount(probe, null, next, this.listsOf(lib));
    const result: AnimeMigrateResult = { watched, carried: watched, bookmarks: old?.bookmarks?.length ?? 0, ...(probe.nextEpisode !== undefined ? { next: probe.nextEpisode } : {}) };
    if (args.dryRun === true) return result;

    all.series[toRef] = next;
    delete all.series[fromRef];
    await this.progress.save();
    if (oldEntry) {
      const had = lib.entries[toRef];
      const row: AnimeLibraryEntry = {
        ...oldEntry,
        sourceId: toSid,
        key: target.key,
        name: displayTitle(target.title) || had?.name || oldEntry.name,
        title: isObj(target.title) ? target.title : oldEntry.title,
        ids: { ...oldEntry.ids, ...(isObj(target.ids) ? target.ids : {}) },
        addedAt: Math.min(oldEntry.addedAt, had?.addedAt ?? oldEntry.addedAt),
        ...(target.cover ? { cover: target.cover } : {}),
        ...(target.banner ? { banner: target.banner } : {}),
        ...(target.format ? { format: target.format } : {}),
        ...(target.status ? { status: target.status } : {}),
        ...(target.year ? { year: target.year } : {}),
        ...(target.episodes !== undefined ? { episodes: target.episodes } : {}),
      };
      if (target.nextAiring) row.nextAiring = target.nextAiring;
      else delete row.nextAiring;
      this.recount(row, null, next, this.listsOf(lib));
      lib.entries[toRef] = row;
      delete lib.entries[fromRef];
      await this.library.save();
    }
    const prefs = await this.prefs.get();
    if (prefs.series[fromRef]) {
      prefs.series[toRef] ??= prefs.series[fromRef];
      delete prefs.series[fromRef];
      void this.prefs.save();
    }
    const h = await this.history.get();
    const name = lib.entries[toRef]?.name || displayTitle(target.title);
    const rows = h.entries.map((x) => (x.sourceId === fromSid && x.key === fromKey ? { ...x, sourceId: toSid, key: target.key, ...(name ? { name } : {}), ...(target.cover ? { cover: target.cover } : {}) } : x));
    const seen = new Set<string>();
    h.entries = rows
      .sort((a, b) => b.at - a.at)
      .filter((x) => {
        const k = `${x.sourceId}\u0001${x.key}\u0001${x.episode}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, MAX_HISTORY);
    await this.history.save();
    this.d.log('info', `anime: migrated a show ${fromSid} -> ${toSid}: ${watched} watched, ${result.bookmarks} bookmarks`);
    const entry = lib.entries[toRef];
    return { ...result, ...(entry ? { entry } : {}) };
  }

  async historyList(limit = 100): Promise<AnimeHistoryEntry[]> {
    return (await this.history.get()).entries.slice(0, Math.max(1, Math.min(MAX_HISTORY, Math.floor(finite(limit, 100)))));
  }

  async historyRemove(args: { sourceId?: string; key?: string; episode?: number; all?: boolean }): Promise<{ removed: number }> {
    const h = await this.history.get();
    const before = h.entries.length;
    if (args?.all === true) h.entries = [];
    else {
      const sourceId = needString(args?.sourceId, 'sourceId');
      const key = needString(args.key, 'key');
      // With `episode`: that one row (History's trash button); without: every row of the show.
      const ep = typeof args.episode === 'number' && Number.isFinite(args.episode) ? args.episode : null;
      h.entries = h.entries.filter((x) => !(x.sourceId === sourceId && x.key === key && (ep === null || x.episode === ep)));
    }
    await this.history.save();
    return { removed: before - h.entries.length };
  }

  // ---- updates ----

  /**
   * New episodes of library shows, as found by the update check (runUpdateCheck): rows carry `foundAt`, when this phone
   * first saw them, for the "new since Updates was last opened" badge. Without `refresh` the sources' "recent" feeds are
   * read at most every 10 minutes (one request per source); `refresh` (pull to refresh) checks every show now,
   * including those on sources without a feed (their episode lists).
   */
  /** anime.updates.check (pull to refresh): every show now, and what it found (new episodes, shows that failed). */
  async checkNow(opts: AnimeUpdateRunOptions = {}): Promise<{ checked: number; newChapters: number; failed: number }> {
    this.feedsCheckedAt = this.d.now();
    // A source's feed is one check for all its library shows: "failed" counts shows, not checks.
    let failedShows = 0;
    const r = await this.runUpdateCheck({ ...opts, feedsOnly: false, onUnitFailed: (u) => (failedShows += u.entries.length) });
    return { checked: r.checked, newChapters: r.newItems, failed: failedShows };
  }

  async updates(refresh = false, opts: AnimeUpdateRunOptions = {}): Promise<AnimeUpdateEntry[]> {
    const start = this.d.now();
    // A show just added on a source with a feed: its last week shows at once (not after the 10 minutes).
    if (refresh || this.d.now() - this.feedsCheckedAt > UPDATES_TTL || (await this.feedShowUnseen())) {
      this.feedsCheckedAt = this.d.now();
      await this.runUpdateCheck({ ...opts, feedsOnly: !refresh }).catch((err: unknown) => this.d.log('warn', `anime: update check failed: ${err instanceof Error ? err.message : String(err)}`));
    }
    const libFile = await this.library.get();
    const lib = libFile.entries;
    const lists = this.listsOf(libFile);
    const prog = (await this.progress.get()).series;
    const seen = new Set<string>();
    const list = (await this.found.get()).entries
      .filter((u) => {
        const e = lib[animeRef(u.sourceId, u.key)];
        const k = `${u.sourceId}:${u.key}:${u.episode}:${u.audio ?? ''}`;
        return !!e && listFlag(lists, e.list, 'updates') && !seen.has(k) && !!seen.add(k);
      })
      .map((u): AnimeUpdateEntry => {
        const e = lib[animeRef(u.sourceId, u.key)];
        return { ...u, name: e?.name || u.name, ...(u.cover || e?.cover ? { cover: u.cover || e?.cover } : {}), watched: prog[animeRef(u.sourceId, u.key)]?.episodes[String(u.episode)]?.watched === true };
      })
      // Newest first; episodes found together (same time) highest number first.
      .sort((a, b) => b.at - a.at || b.episode - a.episode)
      .slice(0, 300);
    // The manual refresh (pull to refresh on New Episodes) is an update check: auto-download takes its new episodes.
    if (refresh) await this.autoFromUpdates(list, start);
    return list;
  }

  /**
   * Auto-download for a pull to refresh: each show's unwatched episodes this check found as new (each number offered
   * once). A feed's older rows (shown in New Episodes with their air time) are not new and are never queued, so a show
   * isn't filled with its back catalogue; the check itself (checkUnit) offers the same episodes, this is the safety net.
   */
  private async autoFromUpdates(list: readonly AnimeUpdateEntry[], since: number): Promise<void> {
    const byShow = new Map<AnimeRef, AnimeUpdateEntry[]>();
    for (const u of list) if (!u.watched && (u.foundAt ?? 0) >= since) byShow.set(animeRef(u.sourceId, u.key), [...(byShow.get(animeRef(u.sourceId, u.key)) ?? []), u]);
    for (const [ref, eps] of byShow) {
      try {
        await this.animeAutoDownloadNew(ref, eps.map((u) => u.episode), { name: eps[0]?.name ?? '' });
      } catch (err) {
        this.d.log('warn', `anime auto-download: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /**
   * Auto-download hook for update checks (the manual refresh above, and background checks): queues the new episodes
   * of one show when auto-download is on for it (anime/downloads.ts autoNew). `seriesId` = sourceId + U+0001 + key.
   */
  animeAutoDownloadNew(seriesId: string, newEpisodes: AnimeNewEpisode[], extra: { name?: string; cover?: string; mal?: number } = {}): Promise<AnimeAutoDownloadResult> {
    return this.downloads.autoNew({ seriesId, newEpisodes, ...extra });
  }

  /**
   * The update check (pull to refresh, the feed read of updates(), and the background run in
   * src/core/updates/section-updates.ts): one unit per source with a "recent" feed (one request covers all its shows),
   * one per show elsewhere (its episode list); a few at a time, round robin from `cursor`, none started after `deadline`.
   */
  async runUpdateCheck(opts: AnimeUpdateRunOptions = {}): Promise<RoundRobinResult> {
    const units = await this.updateUnits(opts);
    const sleep = this.d.sleep?.bind(this.d);
    const r = await runRoundRobin({
      units,
      cursor: opts.cursor,
      concurrency: opts.concurrency ?? UPDATE_CONCURRENCY,
      deadline: opts.deadline,
      now: () => this.d.now(),
      ...(sleep ? { sleep } : {}),
      check: (u) => this.checkUnit(u),
      onError: (u, err) => {
        opts.onUnitFailed?.(u);
        this.d.log('warn', `anime: update check failed for ${u.feed ? u.sourceId : (u.entries[0]?.name ?? u.id)}: ${err instanceof Error ? err.message : String(err)}`);
      },
    });
    if (r.complete) this.feedsCheckedAt = this.d.now();
    opts.onRun?.(r);
    return r;
  }

  /** Library shows on installed sources that are on (not dropped; with `ongoingOnly`, not finished or cancelled). */
  async updateUnits(opts: Pick<AnimeUpdateRunOptions, 'disabled' | 'ongoingOnly' | 'feedsOnly' | 'skip'> = {}): Promise<AnimeUpdateUnit[]> {
    await this.syncBundled();
    const installed = new Map((await this.index()).map((r) => [r.id, r]));
    const feeds = new Map<string, AnimeLibraryEntry[]>();
    const units: AnimeUpdateUnit[] = [];
    const lib = await this.library.get();
    const lists = this.listsOf(lib);
    for (const e of Object.values(lib.entries)) {
      const info = installed.get(e.sourceId);
      // Lists with Check for New Episodes off (Dropped at the start) are skipped.
      if (!info || opts.disabled?.has(e.sourceId) || !listFlag(lists, e.list, 'updates')) continue;
      if (opts.ongoingOnly === true && (e.status === 'FINISHED' || e.status === 'CANCELLED')) continue;
      // Settings › Anime › Update Checks: skip shows not started / with episodes left (lists have their own switch).
      const leftToWatch = e.nextEpisode !== undefined || (e.episodes !== undefined && e.episodes > e.watched) ? 1 : 0;
      if (opts.skip && skipForUpdate({ started: e.watched > 0 || e.lastWatchedAt !== undefined, unread: leftToWatch }, opts.skip)) continue;
      if (info.can.recent) feeds.set(e.sourceId, [...(feeds.get(e.sourceId) ?? []), e]);
      else if (opts.feedsOnly !== true) units.push({ id: animeRef(e.sourceId, e.key), sourceId: e.sourceId, feed: false, entries: [e] });
    }
    for (const [sourceId, entries] of feeds) units.push({ id: `src:${sourceId}`, sourceId, feed: true, entries });
    return units;
  }

  /** A library show on a source with a feed that no feed read has covered yet. */
  private async feedShowUnseen(): Promise<boolean> {
    const known = (await this.known.get()).series;
    return (await this.updateUnits({ feedsOnly: true })).some((u) => u.entries.some((e) => known[animeRef(u.sourceId, e.key)] === undefined));
  }

  private recentOf(sourceId: string, src: AnimeSource): Promise<AnimeAiring[]> {
    const hit = { at: this.d.now(), list: this.browse(sourceId, () => src.recent()) };
    hit.list.catch(() => this.recentCache.delete(sourceId));
    this.recentCache.set(sourceId, hit);
    return hit.list;
  }

  private async checkUnit(u: AnimeUpdateUnit): Promise<UnitFindings> {
    const src = await this.source(u.sourceId);
    const now = this.d.now();
    if (u.feed) return this.noteEpisodes(u, await this.recentOf(u.sourceId, src), now);
    const e = u.entries[0] as AnimeLibraryEntry;
    // The site as it is now (never a kept copy): this is the new-episode check.
    // Background work: waits while one of the owner's calls to this source runs.
    const eps = await this.browse(u.sourceId, () => this.rate(u.sourceId).background(() => unmemo(src).episodes(e.key)));
    const items = eps.map((ep): AnimeAiring => {
      const t = ep.airDate ? Date.parse(ep.airDate) : Number.NaN;
      return { key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}), episode: ep.number, at: Math.floor((Number.isFinite(t) ? Math.min(t, now) : now) / 1000), ids: e.ids };
    });
    return this.noteEpisodes(u, items, now);
  }

  /**
   * Remember the episodes a unit saw; ones not seen before are new (rows with foundAt = now, auto-download offered).
   * Never on the first look: a show's first episode list, or a source's first feed. A feed episode that aired before the
   * show was added is not new either. A feed's other episodes are kept as rows (foundAt = their air time), so New
   * Episodes lists the feed as before.
   */
  private async noteEpisodes(u: AnimeUpdateUnit, items: readonly AnimeAiring[], now: number): Promise<UnitFindings> {
    const known = await this.known.get();
    known.sources = isObj(known.sources) ? known.sources : {};
    const firstFeed = u.feed && known.sources[u.sourceId] === undefined;
    const found = await this.found.get();
    const stored = new Set(found.entries.map((f) => `${f.sourceId}:${f.key}:${f.episode}:${f.audio ?? ''}`));
    const shows = new Map(u.entries.map((e) => [e.key, e]));
    const after = new Map<AnimeRef, Set<string>>();
    const fresh = new Map<AnimeRef, { entry: AnimeLibraryEntry; episodes: number[] }>();
    const rows: StoredAnimeUpdate[] = [];
    for (const a of items) {
      const e = shows.get(a.key);
      if (!e) continue;
      const ref = animeRef(u.sourceId, a.key);
      const before = known.series[ref];
      const id = a.audio === 'dub' || a.audio === 'raw' ? `${a.episode}:${a.audio}` : String(a.episode);
      const seen = after.get(ref) ?? new Set<string>();
      after.set(ref, seen.add(id));
      const isNew = u.feed ? !firstFeed && !before?.includes(id) && a.at * 1000 > e.addedAt : !!before && !before.includes(id);
      const rowKey = `${u.sourceId}:${a.key}:${a.episode}:${a.audio ?? ''}`;
      if (stored.has(rowKey) || (!isNew && !u.feed)) continue;
      stored.add(rowKey);
      rows.push({ ...a, sourceId: u.sourceId, name: e.name, foundAt: isNew ? now : Math.min(now, a.at * 1000) });
      if (isNew) {
        const f = fresh.get(ref) ?? { entry: e, episodes: [] };
        f.episodes.push(a.episode);
        fresh.set(ref, f);
      }
    }
    // Every show a unit covers is known from its first read on, even when the feed or list had nothing for it.
    for (const e of u.entries) if (!after.has(animeRef(u.sourceId, e.key))) after.set(animeRef(u.sourceId, e.key), new Set());
    for (const [ref, ids] of after) known.series[ref] = u.feed ? [...new Set([...(known.series[ref] ?? []), ...ids])].slice(-MAX_KNOWN_PER_SHOW) : [...ids].slice(-MAX_KNOWN_PER_SHOW);
    if (u.feed && known.sources[u.sourceId] === undefined) known.sources[u.sourceId] = now;
    void this.known.save();
    if (rows.length) {
      found.entries = [...rows, ...found.entries].sort((x, y) => y.foundAt - x.foundAt).slice(0, MAX_FOUND);
      void this.found.save();
    }
    const out: UnitFindings = { items: 0, series: [], names: {} };
    for (const [ref, f] of fresh) {
      out.items += f.episodes.length;
      out.series.push(ref);
      (out.names as Record<string, string>)[ref] = f.entry.name;
      await this.animeAutoDownloadNew(ref, f.episodes, { name: f.entry.name, ...(f.entry.cover ? { cover: f.entry.cover } : {}), ...(f.entry.ids.mal ? { mal: f.entry.ids.mal } : {}) }).catch((err: unknown) =>
        this.d.log('warn', `anime auto-download: ${err instanceof Error ? err.message : String(err)}`),
      );
    }
    return out;
  }

  // ---- prefs & settings ----

  async prefsGet(sourceId: string, key: string): Promise<AnimeSeriesPrefs> {
    return (await this.prefs.get()).series[animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'))] ?? {};
  }

  async prefsSet(sourceId: string, key: string, prefs: unknown): Promise<AnimeSeriesPrefs> {
    const ref = animeRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const all = await this.prefs.get();
    const p: AnimeSeriesPrefs = { ...(all.series[ref] ?? {}) };
    const v = isObj(prefs) ? prefs : {};
    if (v.audio === 'sub' || v.audio === 'dub') p.audio = v.audio;
    // Auto-skip for this show (series ⋯ › Skip Intros & Credits): true / false, null = back to the settings.
    if (typeof v.autoSkip === 'boolean') p.autoSkip = v.autoSkip;
    else if (v.autoSkip === null) delete p.autoSkip;
    if (typeof v.subLang === 'string' && v.subLang.length <= 20) p.subLang = v.subLang;
    // Download rules: true / false for this show, null = back to the setting.
    for (const k of ['autoDownload', 'deleteAfterWatched'] as const) {
      if (typeof v[k] === 'boolean') p[k] = v[k];
      else if (v[k] === null) delete p[k];
    }
    // The series page's episode list (order, Bookmarked only): kept only when on.
    for (const k of ['episodesDesc', 'bookmarkedOnly'] as const) {
      if (v[k] === true) p[k] = true;
      else if (v[k] === false || v[k] === null) delete p[k];
    }
    all.series[ref] = p;
    await this.prefs.save();
    return p;
  }

  async settings(): Promise<AnimeSettings> {
    const s = await this.settingsFile.get();
    return { ...DEFAULT_SETTINGS, ...s, style: { ...DEFAULT_SETTINGS.style, ...(isObj(s.style) ? s.style : {}) } };
  }

  async setSettings(patch: unknown): Promise<AnimeSettings> {
    const s = await this.settingsFile.get();
    const p = isObj(patch) ? patch : {};
    const q = (v: unknown): v is AnimeSettings['qualityWifi'] => v === 'auto' || v === '1080' || v === '720' || v === '480';
    if (p.audio === 'sub' || p.audio === 'dub') s.audio = p.audio;
    for (const k of ['subtitles', 'autoSkipIntro', 'autoSkipOutro', 'autoNext', 'adult', 'downloadWifiOnly', 'autoPip', 'autoDownload', 'deleteAfterWatched'] as const) if (typeof p[k] === 'boolean') s[k] = p[k];
    if ((ANIME_SEEK_STEPS as readonly unknown[]).includes(p.seekStep)) s.seekStep = p.seekStep as number;
    if (typeof p.autoDownloadKeep === 'number' && Number.isFinite(p.autoDownloadKeep)) s.autoDownloadKeep = Math.max(0, Math.min(50, Math.round(p.autoDownloadKeep)));
    if ((ANIME_DELETE_DELAYS as readonly unknown[]).includes(p.deleteDelayHours)) s.deleteDelayHours = p.deleteDelayHours as number;
    if (typeof p.subLang === 'string' && p.subLang.length <= 20) s.subLang = p.subLang;
    if (typeof p.countdown === 'number' && Number.isFinite(p.countdown)) s.countdown = Math.max(3, Math.min(15, Math.round(p.countdown)));
    if (q(p.qualityWifi)) s.qualityWifi = p.qualityWifi;
    if (q(p.qualityCellular)) s.qualityCellular = p.qualityCellular;
    if (q(p.downloadQuality)) s.downloadQuality = p.downloadQuality;
    if (isObj(p.style)) {
      const st = { ...DEFAULT_SETTINGS.style, ...(isObj(s.style) ? s.style : {}) };
      const v = p.style;
      if (v.size === 'small' || v.size === 'medium' || v.size === 'large' || v.size === 'xlarge') st.size = v.size;
      if (typeof v.color === 'string' && /^#[0-9a-f]{6}$/i.test(v.color)) st.color = v.color;
      if (v.background === 'none' || v.background === 'shadow' || v.background === 'box') st.background = v.background;
      if (typeof v.outline === 'boolean') st.outline = v.outline;
      if (v.font === 'system' || v.font === 'rounded' || v.font === 'serif') st.font = v.font;
      s.style = st;
    }
    await this.settingsFile.save();
    return this.settings();
  }
}

/** A found episode as kept in anime/updates.json (watched state is added when listed). */
export interface StoredAnimeUpdate extends AnimeAiring {
  sourceId: string;
  name: string;
  foundAt: number;
}

/** One unit of the update check: a source's feed (all its library shows) or one show's episode list. */
export interface AnimeUpdateUnit extends UpdateUnit {
  sourceId: string;
  feed: boolean;
  entries: AnimeLibraryEntry[];
}

export interface AnimeUpdateRunOptions {
  /** Sources turned off (Settings › Anime): never checked. */
  disabled?: ReadonlySet<string>;
  ongoingOnly?: boolean;
  /** Settings › Anime › Update Checks: skip unstarted shows and shows with episodes left (section-updates.ts). */
  skip?: UpdateSkipRules;
  /** Only the sources' feeds (the 10-minute read of the New Episodes list). */
  feedsOnly?: boolean;
  cursor?: string;
  deadline?: number;
  concurrency?: number;
  /** Told each finished check (the core keeps its round-robin state). */
  onRun?(r: RoundRobinResult): void;
  /** Told each unit whose check failed (anime.updates.check counts the shows in it). */
  onUnitFailed?(u: AnimeUpdateUnit): void;
}
