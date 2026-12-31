/**
 * The Manhwa section's core service (personal flavor): installed sources of every kind, browse/series/chapter/page
 * calls through the engine (lazy bundle lib/manga-host.js), and the library, reading progress, history and updates.
 *
 * Files:
 *   local  manga/sources/index.json + <id>.js | <id>.aix   installed sources (device-only, like gallery sources)
 *   local  manga/settings/<id>.json                         an Aidoku source's own settings (defaults)
 *   local  manga/known.json, manga/updates.json             chapter keys seen per library series; found updates
 *   synced manga/library.json, progress.json, history.json  what follows Kasta between devices
 * Sources packed into the personal app file (public/manga-sources/index.json listing *.js and *.aix.b64 files, by
 * Kasta's PC packer, never in this repo) install themselves once per app file, like the gallery sources.
 */
import type { FileStore, LogLevel } from '@v1/shared/contracts/platform.ts';
import type { MangaHostLib } from '../lazy/manga-host.ts';
import { base64ToBytes, utf8Decode, type MediaHostDeps, type RenderOptions } from '../media/host.ts';
import { bytesToBase64 } from './aidoku/package.ts';
import { isMangaSourceError } from './js/host.ts';
import { type ChallengeGate, RATE_DEFAULTS, RateGroup, type RateMemory, type RateTimer } from '../media/rate.ts';
import { siteBudget } from '../download-plan.ts';
import type { HttpCache } from '../net/http-cache.ts';
import { ResultCache, type ResultOpts } from '../net/result-cache.ts';
import type { Prefetcher } from '../net/prefetch.ts';
import { bundledIdMatches, installBundled, readRetired } from '../bundled-install.ts';
import { iconsReply, markBundledIcon, readBundledIcons, type BundledIconMap } from '../bundled-icons.ts';
import type {
  MangaChapter,
  MangaChapterProgress,
  MangaChapterWithState,
  MangaEntry,
  MangaFilter,
  MangaFilterValue,
  MangaHistoryEntry,
  MangaLibrary,
  MangaLibraryEntry,
  MangaMigrateResult,
  MangaMigrateUndo,
  MangaPage,
  MangaPageResult,
  MangaProgress,
  MangaRef,
  MangaSource,
  MangaSourceInfo,
  MangaUpdateEntry,
  TachimangaSummary,
} from './contract.ts';
import { MAX_MANGA_CATEGORIES } from './contract.ts';
import type { DefaultEntry } from './aidoku/runner.ts';
import type { MangaDownloadHooks } from './downloads.ts';
import { runRoundRobin, type RoundRobinResult, type UnitFindings, type UpdateUnit } from '../updates/round-robin.ts';
import { skipForUpdate, type UpdateSkipRules } from '../updates/skip.ts';

/**
 * Parsed-result windows per call: a listing or a chapter list is fresh for 2 minutes and may be shown up to a day old
 * while the new one loads (the screen redraws if it changed: net.refreshed); details 10 minutes / a week; a chapter's
 * page list 10 minutes and never shown stale (image addresses can carry expiring tokens).
 */
export const MANGA_CACHE: Record<'list' | 'details' | 'chapters' | 'pages', ResultOpts> = {
  list: { freshMs: 120_000, staleMs: 24 * 3600_000 },
  details: { freshMs: 600_000, staleMs: 7 * 24 * 3600_000 },
  chapters: { freshMs: 120_000, staleMs: 24 * 3600_000 },
  pages: { freshMs: 600_000, staleMs: 0 },
};

export interface MangaServiceDeps {
  /** The shared response cache and the per-host learned pacing (net/): every adapter GET goes through them. */
  net?: { cache?: HttpCache; memory?: RateMemory; gate?: ChallengeGate; results?: ResultCache; prefetch?: Prefetcher; level?: () => 'none' | 'light' | 'full' };
  local: FileStore;
  synced: FileStore;
  loadLib(): Promise<MangaHostLib>;
  /** Text HTTP for JS adapters (the core's, with its bot-check handling). */
  get: MediaHostDeps['get'];
  /** Byte HTTP for Aidoku sources and images. */
  getBytes(req: { url: string; method?: string; headers: Record<string, string>; body?: string; timeoutMs?: number }): Promise<{ status: number; url: string; headers: Record<string, string>; base64: string }>;
  pickFile(types: string[]): Promise<string | null>;
  readAbsolute(abs: string): string | null;
  readAbsoluteBase64(abs: string): string | null;
  confirm(title: string, message: string, action: string): Promise<boolean>;
  log(level: LogLevel, message: string): void;
  now(): number;
  sha256Hex?(text: string): string;
  cookie?(url: string, name: string): string;
  readBundled?(rel: string): string | null;
  /**
   * Load a page in the hidden web view so the site's own script sets its session (cookies shared with HTTP). `cookie`:
   * the session cookie to wait for before the cookies are copied (the script may set it a moment after load).
   */
  warmBrowser?(url: string, opts?: { cookie?: string }): Promise<void>;
  /** The visible check screen (a person passes the bot check); true when it passed. */
  solveChallenge?(url: string): Promise<boolean>;
  /** JS adapters' ctx.browser.render (the hidden web view builds the page). Missing in app builds up to 415. */
  render?: MediaHostDeps['render'];
  sleep?(ms: number): Promise<void>;
  timer?: RateTimer;
  /** A state file couldn't be saved (a full iPhone): core.ts tells the owner once (v1's storage alarm). */
  writeFailed?(err: unknown): void;
  /** The home server (src/core/vault, personal flavor, paired only): chapters it holds open from it first. */
  vault?: MangaVaultHooks;
}

/** What the manga service asks of the home server (core.ts wires them to the lazy vault bundle). Never throws. */
export interface MangaVaultHooks {
  /** The chapter's pages from the server (its own file URLs, with its auth header), or null: the site then. */
  pages(sourceId: string, key: string, chapterKey: string): Promise<MangaPage[] | null>;
  /** The URL is one of the server's files. */
  owns(url: string): boolean;
  image(url: string): Promise<{ base64: string; type: string }>;
  /** Where a server page came from: its site page at the same index is the fallback. */
  pageSource(url: string): { sourceId: string; key: string; chapterKey: string; index: number } | null;
  /** Chapter keys the server holds ("On server" marks); null when unknown. */
  onServer(sourceId: string, key: string): Promise<Set<string> | null>;
  /** The server's chapter list when the site can't list (offline, site down); null when it has none. */
  chapterList(sourceId: string, key: string): Promise<MangaChapter[] | null>;
}

interface SourceRow extends MangaSourceInfo {
  file: string;
}

interface LibraryFile {
  schemaVersion: 1;
  categories: string[];
  entries: Record<MangaRef, MangaLibraryEntry>;
}

interface ProgressFile {
  schemaVersion: 1;
  series: Record<MangaRef, MangaProgress>;
}

interface ListFile<T> {
  schemaVersion: 1;
  entries: T[];
}

const INDEX = 'manga/sources/index.json';
const BUNDLED = 'manga/bundled.json';
const KNOWN = 'manga/known.json';
const UPDATES = 'manga/updates.json';
const LIBRARY = 'manga/library.json';
const PROGRESS = 'manga/progress.json';
const HISTORY = 'manga/history.json';
const MAX_HISTORY = 300;
const MAX_UPDATES = 500;
/**
 * The screens read a chapter list newest first (Start / Resume, Mark Previous as Read, the Newest First order). A
 * source that lists oldest first (its numbers clearly climb from the first row to the last) is turned around.
 */
export function newestFirst<T extends { number?: number }>(list: T[]): T[] {
  const nums = list.map((c) => c.number).filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
  if (list.length < 2 || nums.length < list.length * 0.8) return list;
  // Step by step, so a notice or special out of place (a "0" on top) can't flip a list that is newest first.
  let up = 0;
  let down = 0;
  for (let i = 1; i < nums.length; i++) {
    const a = nums[i - 1] ?? 0;
    const b = nums[i] ?? 0;
    if (b > a) up++;
    else if (b < a) down++;
  }
  return up > down * 2 ? [...list].reverse() : list;
}

/** The update check reads a library series' details (status) when they are older than this. */
const DETAILS_EVERY_MS = 7 * 86_400_000;
/** How long a removed library series can come back as it was (the Library's Undo). */
const UNDO_WINDOW_MS = 5 * 60_000;
const MAX_SOURCE_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 30_000;
const UPDATE_CONCURRENCY = 3;
/** The reader's progress saves are written at most this often (MangaService.progressSet; flushed on background). */
export const PROGRESS_WRITE_MS = 2000;

export const mangaRef = (sourceId: string, key: string): MangaRef => `${sourceId}\u0001${key}`;

/** Two key lists equal, in order (undefined = never listed). */
function sameKeys(a: readonly string[] | undefined, b: readonly string[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class MangaError extends Error {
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
class JsonFile<T> {
  private value: T | null = null;
  private loading: Promise<T> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private readonly store: FileStore;
  private readonly path: string;
  private readonly empty: () => T;
  private readonly onFail: ((err: unknown) => void) | undefined;

  constructor(store: FileStore, path: string, empty: () => T, onFail?: (err: unknown) => void) {
    this.store = store;
    this.path = path;
    this.empty = empty;
    this.onFail = onFail;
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
        throw Object.assign(new MangaError(`Couldn't read ${this.path} right now (${err instanceof Error ? err.message : String(err)}). Try again.`, 'STORAGE'), { retryable: true });
      }
      if (text) {
        try {
          const parsed = JSON.parse(text) as T & { schemaVersion?: number };
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.schemaVersion === 1) v = healShape(parsed, this.empty());
          // Another schema (a newer build's file, then an older build installed): kept aside before it is replaced.
          else await this.store.writeText(`${this.path}.damaged`, text).catch(() => undefined);
        } catch {
          // A damaged file starts empty (the old one is kept aside).
          await this.store.writeText(`${this.path}.damaged`, text).catch(() => undefined);
        }
      }
      this.value = v;
      return v;
    })();
    return this.loading;
  }

  /** Forget the copy in memory (the file changed underneath, e.g. a backup restore): the next get() reads it again. */
  async reset(): Promise<void> {
    this.cancelLater();
    await this.writing?.catch(() => undefined);
    this.value = null;
    this.loading = null;
  }

  private later: { timer: RateTimer; id: number } | null = null;

  private cancelLater(): void {
    if (!this.later) return;
    this.later.timer.clear(this.later.id);
    this.later = null;
  }

  /**
   * Saved `ms` from now: one write for a burst of changes (the reader saving its place, ~3.5 MB of progress.json on a
   * big library, used to be written on every pause). flush() and save() write it at once. No timer: saved now.
   */
  saveLater(timer: RateTimer | undefined, ms: number): void {
    if (!timer) return void this.save();
    if (this.later) return;
    const id = timer.set(ms, () => {
      this.later = null;
      void this.save();
    });
    this.later = { timer, id };
  }

  /** A waiting saveLater() written now (the app going to the background, a backup); then any write in progress. */
  async flush(): Promise<void> {
    if (this.later) {
      this.cancelLater();
      await this.save();
    }
    await this.writing?.catch(() => undefined);
  }

  /** Not `async`: the caller gets this.writing itself (marked handled below), so `void save()` can't leave an unhandled rejection. */
  save(): Promise<void> {
    this.cancelLater();
    if (this.value === null) return this.writing ?? Promise.resolve();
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
        // A full iPhone, a write error: the owner is told once (core.ts → the storage alarm); the state stays in memory
        // and the next save writes it all again.
        this.onFail?.(err);
        throw Object.assign(new MangaError(`Couldn't save ${this.path} on this iPhone: ${err instanceof Error ? err.message : String(err)}`, 'STORAGE'), { retryable: true });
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
  if (typeof v !== 'string' || !v) throw new MangaError(`${name} is required`);
  return v;
}

function needEntry(v: unknown): MangaEntry {
  if (!isObj(v) || typeof v.key !== 'string' || !v.key) throw new MangaError('manga.key is required');
  return { ...(v as unknown as MangaEntry), title: typeof v.title === 'string' ? v.title : '' };
}

function needChapter(v: unknown): MangaChapter {
  if (!isObj(v) || typeof v.key !== 'string' || !v.key) throw new MangaError('chapter.key is required');
  return v as unknown as MangaChapter;
}

/** Update check: library/known/updates files are written once per this many series checked (and at the end). */
const UPDATE_FLUSH_EVERY = 20;

export class MangaService {
  private readonly d: MangaServiceDeps;
  private lib: Promise<MangaHostLib> | null = null;
  private readonly sourcesById = new Map<string, Promise<MangaSource>>();
  private readonly rates = new Map<string, RateGroup>();
  /** The page a source last needed a browser for (manga.verify opens it). */
  private readonly browserUrl = new Map<string, { url: string; at: number }>();
  /** Calls in flight per source: 'user' (a screen the owner opened) and 'background' (Browse's merged home). */
  private readonly inFlight = new Map<string, { user: number; background: number }>();
  /** The chapter lists loaded in the last few minutes (downloads check a chapter's lock against them). */
  private readonly chapterLists = new Map<MangaRef, { at: number; list: MangaChapter[] }>();
  private bundledSync: Promise<number> | null = null;
  /** Packed source icons (public/manga-sources/icons.json), read once. */
  private bundledIcons: BundledIconMap | null = null;
  private readonly library: JsonFile<LibraryFile>;
  private readonly progress: JsonFile<ProgressFile>;
  private readonly history: JsonFile<ListFile<MangaHistoryEntry>>;
  private readonly updates: JsonFile<ListFile<MangaUpdateEntry>>;
  /** Chapter keys per library series; `locked`: the ones the source shows locked (never counted as unread). */
  private readonly known: JsonFile<{ schemaVersion: 1; series: Record<MangaRef, string[]>; locked?: Record<MangaRef, string[]> }>;
  /**
   * Series removed from the library in the last few minutes (in memory): the Library's Undo re-adds one as it was
   * (date added, last read, counts, known chapters), not as a new entry.
   */
  private readonly removed = new Map<MangaRef, { at: number; entry: MangaLibraryEntry; known?: string[]; locked?: string[] }>();
  /**
   * While an update check runs: files whose save waits for the check's next flush (every UPDATE_FLUSH_EVERY series and
   * at its end). Before, every series checked rewrote the whole synced library.json and known.json (2 writes each: 110
   * library.json uploads to iCloud for 56 series, QA track 4).
   */
  private batched: Set<JsonFile<unknown>> | null = null;
  /** Manhwa › Downloads (downloads.ts), attached by core.ts: chapter flags, library counts, offline lists, read/update hooks. */
  private dl: MangaDownloadHooks | null = null;

  attachDownloads(hooks: MangaDownloadHooks): void {
    this.dl = hooks;
  }

  constructor(d: MangaServiceDeps) {
    this.d = d;
    const fail = (err: unknown): void => d.writeFailed?.(err);
    this.library = new JsonFile(d.synced, LIBRARY, () => ({ schemaVersion: 1, categories: [], entries: {} }), fail);
    this.progress = new JsonFile(d.synced, PROGRESS, () => ({ schemaVersion: 1, series: {} }), fail);
    this.history = new JsonFile(d.synced, HISTORY, () => ({ schemaVersion: 1, entries: [] }), fail);
    this.updates = new JsonFile(d.local, UPDATES, () => ({ schemaVersion: 1, entries: [] }), fail);
    this.known = new JsonFile(d.local, KNOWN, () => ({ schemaVersion: 1, series: {} }), fail);
  }

  private loadLib(): Promise<MangaHostLib> {
    this.lib ??= this.d.loadLib().catch((err: unknown) => {
      this.lib = null;
      throw err;
    });
    return this.lib;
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

  async sources(): Promise<MangaSourceInfo[]> {
    await this.syncBundled();
    return (await this.index()).map(({ file: _file, ...info }) => markBundledIcon(info, this.packedIcons()));
  }
  private packedIcons(): BundledIconMap {
    return (this.bundledIcons ??= readBundledIcons(this.d.readBundled?.bind(this.d)));
  }

  /** The packed source pictures (manga.icons): asked once per page load; the source list only marks who has one. */
  icons(): { icons: Record<string, string> } {
    return iconsReply(this.packedIcons());
  }


  /** Build a live source from stored code/package. */
  private async build(kind: 'js' | 'aidoku', payload: string | Uint8Array, label: string): Promise<MangaSource> {
    const lib = await this.loadLib();
    if (kind === 'js') {
      let group: RateGroup | null = null;
      let ns = '_new';
      const src = lib.createJsMangaSource(
        payload as string,
        {
          get: (url, headers, body) =>
            group ? group.fetch(url, (x) => this.d.get(url, x ? { ...headers, ...x } : headers, body), { headers, ...(body !== undefined ? { body } : {}) }) : this.d.get(url, headers, body),
          log: (level, message) => this.d.log(level, message),
          ...(this.d.sha256Hex ? { sha256Hex: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
          ...(this.d.cookie ? { cookie: (u: string, n: string) => this.d.cookie?.(u, n) ?? '' } : {}),
          ...(this.d.sleep ? { sleep: (ms: number) => this.d.sleep?.(ms) ?? Promise.resolve() } : {}),
          // A source busy only with Browse's merged home renders in the background lane (src/core/render-queue.ts).
          ...(this.d.render ? { render: (url: string, opts: RenderOptions) => this.d.render?.(url, { ...opts, priority: this.renderPriority(ns) }) ?? Promise.reject(new Error('no render')) } : {}),
          // Per source (manga/storage/<id>/<key>); the id is known once create() returned, before any call.
          storage: {
            get: (k) => this.d.local.readText(`manga/storage/${ns}/${k}`).catch(() => null),
            set: async (k, v) => {
              const path = `manga/storage/${ns}/${k}`;
              if (v === null) {
                if (this.d.local.exists(path)) this.d.local.remove(path);
              } else {
                this.d.local.mkdirp(`manga/storage/${ns}`);
                await this.d.local.writeText(path, v);
              }
            },
          },
        },
        label,
      );
      ns = src.info.id;
      group = this.rate(src.info.id);
      group.setHint(src.rate);
      return src;
    }
    const pkg = lib.readAidokuPackage(payload as Uint8Array);
    const id = pkg.info.id;
    const settingsPath = `manga/settings/${id}.json`;
    const savedText = await this.d.local.readText(settingsPath).catch(() => null);
    let saved: Record<string, DefaultEntry> = {};
    try {
      saved = savedText ? (JSON.parse(savedText) as Record<string, DefaultEntry>) : {};
    } catch {
      saved = {};
    }
    const group = this.rate(id);
    return lib.createAidokuSource(pkg, {
      http: async (q) => {
        const body = q.body ? utf8Decode(q.body) : undefined;
        let bytes = '';
        const r = await group.fetch(q.url, async () => {
          const got = await this.d.getBytes({ url: q.url, method: q.method, headers: q.headers, ...(body !== undefined ? { body } : {}), ...(q.timeoutMs ? { timeoutMs: q.timeoutMs } : {}) });
          bytes = got.base64;
          return { status: got.status, url: got.url, headers: got.headers, text: '' };
        });
        return { status: r.status, url: r.url, headers: r.headers, body: base64ToBytes(bytes) };
      },
      now: () => this.d.now(),
      log: (level, message) => this.d.log(level, message),
      settings: {
        load: () => saved,
        save: (all) => {
          this.d.local.mkdirp('manga/settings');
          void this.d.local.writeText(settingsPath, JSON.stringify(all)).catch(() => undefined);
        },
      },
      setRateLimit: (permits, periodMs) => group.setHint({ maxConcurrent: Math.min(permits, 6), minGapMs: Math.ceil(periodMs / permits) }),
    });
  }

  async source(id: string): Promise<MangaSource> {
    let p = this.sourcesById.get(id);
    if (!p) {
      p = (async () => {
        await this.syncBundled();
        const row = (await this.index()).find((r) => r.id === id);
        if (!row) throw new MangaError('This manga source is not installed', 'NOT_FOUND');
        if (row.kind === 'js') {
          const code = await this.d.local.readText(row.file);
          if (code === null) throw new MangaError(`${row.name}: its file is missing, add it again`, 'NOT_FOUND');
          return this.build('js', code, row.name);
        }
        if (row.kind === 'aidoku') {
          const b64 = await this.d.local.readBase64(row.file);
          if (b64 === null) throw new MangaError(`${row.name}: its package is missing, add it again`, 'NOT_FOUND');
          return this.build('aidoku', base64ToBytes(b64), row.name);
        }
        throw new MangaError('PC sources are not built yet', 'NOT_IMPLEMENTED');
      })();
      p.catch(() => this.sourcesById.delete(id));
      this.sourcesById.set(id, p);
    }
    return p;
  }

  /** manga.add: JS adapter code, an Aidoku package (base64), an https URL to either, or Files. */
  async add(args: { code?: string; aixBase64?: string; url?: string } | undefined, opts?: { silent?: boolean }): Promise<MangaSourceInfo | null> {
    let kind: 'js' | 'aidoku';
    let payload: string | Uint8Array;
    if (typeof args?.code === 'string') [kind, payload] = ['js', args.code];
    else if (typeof args?.aixBase64 === 'string') [kind, payload] = ['aidoku', base64ToBytes(args.aixBase64)];
    else if (typeof args?.url === 'string') {
      if (!/^https:\/\//i.test(args.url)) throw new MangaError('Only https links can be added');
      const r = await this.d.getBytes({ url: args.url, headers: {} });
      if (r.status < 200 || r.status >= 300) throw new MangaError(`The link answered ${r.status}`, 'NETWORK');
      const bytes = base64ToBytes(r.base64);
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) [kind, payload] = ['aidoku', bytes];
      else [kind, payload] = ['js', utf8Decode(bytes)];
    } else {
      const abs = await this.d.pickFile(['public.javascript', 'public.zip-archive', 'public.data', 'public.plain-text']);
      if (!abs) return null;
      const b64 = this.d.readAbsoluteBase64(abs);
      if (b64 === null) throw new MangaError('That file could not be read');
      const bytes = base64ToBytes(b64);
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) [kind, payload] = ['aidoku', bytes];
      else [kind, payload] = ['js', utf8Decode(bytes)];
    }
    if ((typeof payload === 'string' ? payload.length : payload.length) > MAX_SOURCE_BYTES) throw new MangaError('That file is too big to be a manga source');
    const src = await this.build(kind, payload, 'new manga source');
    const list = await this.index();
    const existing = list.find((e) => e.id === src.info.id);
    if (existing && !opts?.silent && !(await this.d.confirm(`Replace ${existing.name}?`, `Version ${existing.version} is installed. The new one is version ${src.info.version}.`, 'Replace'))) {
      return null;
    }
    const file = `manga/sources/${src.info.id}.${kind === 'js' ? 'js' : 'aix'}`;
    this.d.local.mkdirp('manga/sources');
    if (typeof payload === 'string') await this.d.local.writeText(file, payload);
    else await this.d.local.writeBase64(file, bytesToBase64(payload));
    const info: MangaSourceInfo = { ...src.info, addedAt: existing?.addedAt ?? this.d.now() };
    await this.d.local.writeText(INDEX, JSON.stringify([...list.filter((e) => e.id !== info.id), { ...info, file }], null, 1));
    this.sourcesById.set(info.id, Promise.resolve(src));
    this.d.log('info', `Manga source added: ${info.id} ${info.version} (${info.kind})`);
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

  /** Sources in the app file (public/manga-sources/), installed once per app file. */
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
      const files = (Array.isArray(names) ? names : []).filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9._-]{1,80}\.(js|aix\.b64)$/.test(n)).slice(0, 200);
      const items = files.map((f) => [f, read(f)] as const).filter((x): x is readonly [string, string] => typeof x[1] === 'string');
      const stored = await this.d.local.readText(BUNDLED).catch(() => null);
      const { installed, failed, removed, marker } = await installBundled({
        items,
        listed: files,
        retired: readRetired(read),
        stored,
        ...(this.d.sha256Hex ? { hash: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        install: async (f, content) => (f.endsWith('.js') ? await this.add({ code: content }, { silent: true }) : await this.add({ aixBase64: content.trim() }, { silent: true }))?.id ?? false,
        // A source parked out of the app file is uninstalled; its library series, progress and history stay (the
        // library shows them as "Source removed").
        uninstall: async (f, info) => {
          const rows = (await this.index()).filter((r) => (info.sourceId ? r.id === info.sourceId : info.legacy && bundledIdMatches(f, r.id)));
          for (const row of rows) {
            // JS: its code; Aidoku: its package bytes as base64 (a row the user replaced by hand is kept either way).
            const read = row.kind === 'js' ? this.d.local.readText(row.file) : row.kind === 'aidoku' ? this.d.local.readBase64(row.file) : Promise.resolve(null);
            const stored = await read.catch(() => null);
            if (stored !== null && info.matches(stored) === false) {
              this.d.log('info', `manga: ${row.id} left the app file but was replaced by hand: kept`);
              continue;
            }
            await this.remove(row.id);
            this.d.log('info', `manga: ${row.id} left the app file: uninstalled`);
          }
          return true;
        },
        onError: (f, err) => this.d.log('warn', `manga: bundled source ${f} not installed: ${err instanceof Error ? err.message : String(err)}`),
        now: this.d.now(),
      });
      if (!marker) return 0;
      this.d.local.mkdirp('manga');
      await this.d.local.writeText(BUNDLED, JSON.stringify(marker));
      this.d.log('info', `manga: ${installed} bundled source(s) installed or updated${removed ? `, ${removed} removed` : ''}${failed ? `, ${failed} failed (tried again next launch)` : ''}`);
      return installed;
    })().catch((err: unknown) => {
      this.d.log('warn', `manga: bundled sources failed: ${String(err)}`);
      return 0;
    });
    return this.bundledSync;
  }

  // ---- browse ----

  /**
   * Run a source call; when the site wants its own page first (NEEDS_BROWSER), load that page in the hidden web view
   * once (its script sets the session; cookies are shared with HTTP) and retry. Still blocked: a CLOUDFLARE error
   * (reason bot-check) and manga.verify shows the visible check screen.
   */
  private async browse<T>(sourceId: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      // A render that hit a check a person has to pass (ctx.browser.render): verify opens that page.
      const checked = (err as { code?: unknown; url?: unknown } | null) ?? {};
      if (checked.code === 'CLOUDFLARE' && typeof checked.url === 'string' && /^https:\/\//i.test(checked.url)) {
        this.browserUrl.set(sourceId, { url: checked.url, at: this.d.now() });
      }
      if (!isMangaSourceError(err) || err.kind !== 'NEEDS_BROWSER') throw err;
      const url = err.url ?? (await this.siteOf(sourceId));
      if (url) this.browserUrl.set(sourceId, { url, at: this.d.now() });
      if (url && this.d.warmBrowser) {
        // A warm-up that fails (timed out on a check only a person can pass) ends in the verify error below too, so
        // every screen can offer the check sheet instead of a plain failure.
        const cookie = (await this.source(sourceId).catch(() => null))?.info.sessionCookie;
        const warmed = await this.d.warmBrowser(url, cookie ? { cookie } : undefined).then(
          () => true,
          (warmErr: unknown) => {
            this.d.log('warn', `manga: hidden browser for ${sourceId} failed: ${warmErr instanceof Error ? warmErr.message : String(warmErr)}`);
            return false;
          },
        );
        if (warmed) {
          try {
            return await call();
          } catch (again) {
            if (!isMangaSourceError(again) || again.kind !== 'NEEDS_BROWSER') throw again;
          }
        }
      }
      throw Object.assign(new Error('The site shows a check a person has to pass: open it once, then try again'), { code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
    }
  }

  private async siteOf(sourceId: string): Promise<string | undefined> {
    return (await this.index()).find((r) => r.id === sourceId)?.site;
  }

  /** manga.verify: the visible check screen for the page that asked for it (else the source's site). */
  async verify(sourceId: string, url?: unknown): Promise<{ passed: boolean }> {
    const recent = this.browserUrl.get(sourceId);
    const target = (typeof url === 'string' && /^https:\/\//i.test(url) ? url : undefined) ?? (recent && this.d.now() - recent.at < 10 * 60_000 ? recent.url : undefined) ?? (await this.siteOf(sourceId));
    if (!target) throw new MangaError('This manga source is not installed', 'NOT_FOUND');
    if (!this.d.solveChallenge) throw new MangaError('This app build cannot show the check screen', 'NOT_FOUND');
    const passed = await this.d.solveChallenge(target);
    if (passed) this.browserUrl.delete(sourceId);
    return { passed };
  }

  async filters(sourceId: string): Promise<MangaFilter[]> {
    const src = await this.source(sourceId);
    return this.browse(sourceId, () => src.filters());
  }

  /**
   * A source call through the parsed-result cache (net/result-cache.ts; keyed by source, adapter version, call and
   * arguments): fresh = no site, no parsing; stale (where allowed) = shown at once and read again behind it.
   */
  private memo<T>(src: MangaSource, call: string, args: unknown, opts: ResultOpts, fn: () => Promise<T>, byOwner = true): Promise<T> {
    const r = this.d.net?.results;
    // The owner's calls jump each host's queue; read-ahead waits while one runs (media/rate.ts).
    const g = this.rate(src.info.id);
    const run = (): Promise<T> => (byOwner ? g.owner(fn) : g.background(fn));
    if (!r) return run();
    const key = ResultCache.key(`manga:${src.info.id}`, src.info.version, call, args);
    const p = r.get(key, opts, run);
    // The owner asked himself: a read-ahead job still waiting for this is answered by his call (never runs twice).
    if (byOwner) this.d.net?.prefetch?.claim(key, p);
    return p;
  }

  /**
   * A listing or search page. Answered for the owner on Wi-Fi (net.policy 'full'), the next page is read ahead at the
   * listing's first idle moment (net/prefetch.ts), so scrolling on finds it in hand.
   */
  async list(args: { sourceId: string; listing?: string; query?: string; page?: number; filters?: MangaFilterValue[] }, byOwner = true): Promise<MangaPageResult> {
    const sourceId = needString(args?.sourceId, 'sourceId');
    const src = await this.source(sourceId);
    const page = typeof args.page === 'number' && args.page >= 1 ? Math.floor(args.page) : 1;
    const filters = Array.isArray(args.filters) ? args.filters : [];
    const q = typeof args.query === 'string' ? args.query.trim() : null;
    const res = await this.browse(sourceId, () => this.memo(src, 'list', { l: args.listing ?? null, q, page, filters }, MANGA_CACHE.list, async () => {
      if (typeof args.query === 'string' || filters.length > 0 || !args.listing) {
        if (typeof args.query !== 'string' && filters.length === 0) {
          const first = (await src.listings())[0];
          if (first) return src.getMangaList(first, page);
        }
        return src.search(args.query?.trim() || null, page, filters);
      }
      const id = args.listing;
      const listing = (await src.listings()).find((l) => l.id === id) ?? { id, name: id };
      return src.getMangaList(listing, page);
    }, byOwner));
    if (byOwner && res.hasNextPage && this.d.net?.level?.() === 'full') void this.prefetch({ ...args, sourceId, page: page + 1, kind: 'list', scope: null }).catch(() => undefined);
    return res;
  }

  /**
   * Idle prefetch (net/prefetch.ts), asked by the screens so the next one opens at once: 'list' = the next page of a
   * listing/search; 'series' = details + chapter list of the tiles on screen (at most 6); 'chapter' = a chapter's page
   * list (answered: the reader warms its first images). Lowest priority: one job at a time, only while this source is
   * idle, dropped when the owner moves to another screen (`scope`). Nothing is fetched that is already kept fresh.
   */
  async prefetch(args: {
    sourceId: string;
    scope?: string | null;
    kind: 'list' | 'series' | 'chapter';
    listing?: string;
    query?: string;
    page?: number;
    filters?: MangaFilterValue[];
    items?: unknown[];
    manga?: unknown;
    chapter?: unknown;
  }): Promise<{ queued: number; pages?: MangaPage[] | null }> {
    const pf = this.d.net?.prefetch;
    const results = this.d.net?.results;
    const sourceId = needString(args?.sourceId, 'sourceId');
    if (!pf || !results) return { queued: 0 };
    const src = await this.source(sourceId);
    // null = the screen already on (the core's own read-ahead of the next page).
    const scope = typeof args.scope === 'string' ? args.scope : args.scope === null ? null : sourceId;
    const idle = (): boolean => this.rates.get(sourceId)?.calm() ?? true;
    const k = (call: string, a: unknown): string => ResultCache.key(`manga:${src.info.id}`, src.info.version, call, a);
    if (args.kind === 'list') {
      const page = typeof args.page === 'number' && args.page >= 1 ? Math.floor(args.page) : 2;
      const filters = Array.isArray(args.filters) ? args.filters : [];
      const q = typeof args.query === 'string' ? args.query.trim() : null;
      if (results.hasFresh(k('list', { l: args.listing ?? null, q, page, filters }), MANGA_CACHE.list.freshMs)) return { queued: 0 };
      void pf.add(scope, k('list', { l: args.listing ?? null, q, page, filters }), idle, () =>
        this.list({ sourceId, page, filters, ...(args.listing ? { listing: args.listing } : {}), ...(typeof args.query === 'string' ? { query: args.query } : {}) }, false),
      );
      return { queued: 1 };
    }
    if (args.kind === 'series') {
      let queued = 0;
      for (const raw of (Array.isArray(args.items) ? args.items : []).slice(0, 6)) {
        let m: MangaEntry;
        try {
          m = needEntry(raw);
        } catch {
          continue;
        }
        // One job per series (details + chapter list together): one prefetch slot each, so the next page still fits.
        const needDetails = !results.hasFresh(k('details', m.key), MANGA_CACHE.details.freshMs);
        const needChapters = !results.hasFresh(k('chapters', m.key), MANGA_CACHE.chapters.freshMs);
        if (!needDetails && !needChapters) continue;
        queued++;
        const entry = m;
        void pf.add(
          scope,
          [...(needDetails ? [k('details', m.key)] : []), ...(needChapters ? [k('chapters', m.key)] : [])],
          idle,
          () =>
            Promise.all([
              needDetails ? this.memo(src, 'details', entry.key, MANGA_CACHE.details, () => src.getMangaDetails(entry), false) : null,
              needChapters ? this.memo(src, 'chapters', entry.key, MANGA_CACHE.chapters, () => src.getChapterList(entry), false) : null,
            ]),
        );
      }
      return { queued };
    }
    const c = needChapter(args.chapter);
    if (c.locked) return { queued: 0, pages: null };
    const m = needEntry(args.manga);
    const pages = (await pf.add(scope, k('pages', { s: m.key, c: c.key }), idle, () => this.pages(sourceId, m, c))) as MangaPage[] | undefined;
    return { queued: 1, pages: pages ?? null };
  }

  async details(sourceId: string, manga: unknown): Promise<MangaEntry & { inLibrary: boolean }> {
    const m = needEntry(manga);
    const src = await this.source(needString(sourceId, 'sourceId'));
    const d = await this.browse(sourceId, () => this.memo(src, 'details', m.key, MANGA_CACHE.details, () => src.getMangaDetails(m)));
    const lib = await this.library.get();
    const ref = mangaRef(sourceId, m.key);
    const entry = lib.entries[ref];
    if (entry) {
      // Keep the library's copy fresh (title/cover change on the site).
      this.freshen(entry, d);
      void this.library.save();
    }
    return { ...d, inLibrary: !!entry };
  }

  /** The library's copy of what the site says now (title/cover change; ongoing → completed for Only Ongoing Series). */
  private freshen(entry: MangaLibraryEntry, d: MangaEntry): void {
    Object.assign(entry, { title: d.title || entry.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.status ? { status: d.status } : {}), ...(d.viewer ? { viewer: d.viewer } : {}), detailsAt: this.d.now() });
  }

  async chapters(sourceId: string, manga: unknown): Promise<MangaChapterWithState[]> {
    const m = needEntry(manga);
    const src = await this.source(needString(sourceId, 'sourceId'));
    let list: MangaChapter[];
    let offline = false;
    try {
      list = newestFirst(await this.browse(sourceId, () => this.memo(src, 'chapters', m.key, MANGA_CACHE.chapters, () => src.getChapterList(m))));
    } catch (err) {
      // Offline (or the site unreachable): the chapters saved on this phone still open, and those on the home server.
      const saved = transportError(err) ? await this.dl?.offlineChapters(sourceId, m.key) : undefined;
      const server = transportError(err) ? await this.d.vault?.chapterList(sourceId, m.key).catch(() => null) : null;
      if (!saved?.length && !server?.length) throw err;
      const keys = new Set((saved ?? []).map((c) => c.key));
      [list, offline] = [newestFirst([...(saved ?? []), ...(server ?? []).filter((c) => !keys.has(c.key))]), true];
    }
    const ref = mangaRef(sourceId, m.key);
    const prog = (await this.progress.get()).series[ref];
    // reads brought in from Tachimanga under its chapter URLs move onto this list's keys (the code is in the lazy bundle)
    if (!offline && prog && Object.values(prog.chapters).some((p) => p.tm) && (await this.loadLib()).adoptImported(prog, list)) void this.progress.save();
    if (!offline) {
      this.rememberChapters(ref, list);
      await this.noteChapters(ref, list, false);
    }
    const [saved, server] = await Promise.all([this.dl?.savedKeys(sourceId, m.key).catch(() => null) ?? null, this.d.vault?.onServer(sourceId, m.key).catch(() => null) ?? null]);
    const marks = prog?.bookmarks?.length ? new Set(prog.bookmarks) : null;
    return list.map((c) => {
      const p = prog?.chapters[c.key];
      return { ...c, read: p?.read === true, ...(p && !p.read && p.page > 0 ? { page: p.page, ...(p.pages ? { pages: p.pages } : {}) } : {}), ...(saved?.has(c.key) ? { downloaded: true } : {}), ...(server?.has(c.key) ? { onServer: true } : {}), ...(marks?.has(c.key) ? { bookmarked: true } : {}) };
    });
  }

  /**
   * Runs one call of a source as 'user' (a screen the owner opened: a series page, chapters, the reader, verify, a
   * source's own list) or 'background' (Browse's merged home). core.ts wraps the manga.* handlers with it.
   */
  async tracked<T>(sourceId: string, kind: 'user' | 'background', fn: () => Promise<T>): Promise<T> {
    const n = this.inFlight.get(sourceId) ?? { user: 0, background: 0 };
    n[kind]++;
    this.inFlight.set(sourceId, n);
    try {
      return await fn();
    } finally {
      n[kind]--;
      if (n.user <= 0 && n.background <= 0) this.inFlight.delete(sourceId);
    }
  }

  /** 'background' only while the source runs nothing but Browse's merged home; anything else renders first. */
  renderPriority(sourceId: string): 'user' | 'background' {
    const n = this.inFlight.get(sourceId);
    return n && n.background > 0 && n.user <= 0 ? 'background' : 'user';
  }

  private rememberChapters(ref: MangaRef, list: MangaChapter[]): void {
    this.chapterLists.delete(ref);
    this.chapterLists.set(ref, { at: this.d.now(), list });
    while (this.chapterLists.size > 40) this.chapterLists.delete(this.chapterLists.keys().next().value as MangaRef);
  }

  /**
   * The chapter as the site lists it right now; null when the site no longer lists it. Downloads ask right before a
   * chapter's pages are fetched, so a chapter that went back behind a lock (a "free for now" window that ended) or a
   * chapter queued by key alone is never fetched. A list loaded in the last 5 minutes counts; else it is fetched.
   */
  async currentChapter(sourceId: string, manga: unknown, chapterKey: string): Promise<MangaChapter | null> {
    const m = needEntry(manga);
    const ref = mangaRef(sourceId, m.key);
    const cached = this.chapterLists.get(ref);
    let list = cached && this.d.now() - cached.at < 5 * 60_000 ? cached.list : null;
    if (!list) {
      const src = await this.source(needString(sourceId, 'sourceId'));
      list = await this.browse(sourceId, () => this.rate(sourceId).owner(() => src.getChapterList(m)));
      this.rememberChapters(ref, list);
    }
    return list.find((c) => c.key === chapterKey) ?? null;
  }

  /** Chapters of this source downloading at once (Manhwa › Downloads): its own requests-at-once hint, 1-4. */
  async downloadCap(sourceId: string): Promise<number> {
    await this.source(sourceId).catch(() => null);
    const g = this.rates.get(sourceId);
    // A source that asks for a gap of half a second or more between requests: one chapter at a time (the native
    // downloader fetches a chapter's pages one after another; a 429 hands the rest to the core's paced fetch).
    if (g && g.minGapMs >= 500) return 1;
    return Math.min(4, Math.max(1, g?.max ?? 2));
  }

  /**
   * The allowance a source's chapter downloads share (src/core/download-plan.ts): its requests-at-once hint, at most 6,
   * lowered to what the site taught this run when it pushed back; `gapMs` its own gap between requests.
   */
  async downloadPace(sourceId: string): Promise<{ connections: number; gapMs: number }> {
    await this.source(sourceId).catch(() => null);
    const g = this.rates.get(sourceId);
    if (!g) return { connections: 2, gapMs: 0 };
    let connections = siteBudget(g.max);
    const w = g.window();
    if (w < Math.min(RATE_DEFAULTS.start, g.max)) connections = Math.min(connections, Math.max(1, w));
    return { connections, gapMs: Math.max(0, g.minGapMs) };
  }

  /**
   * One page image for a chapter download: like imageBytes, but as background work (rate.ts): it waits while one of
   * the owner's own calls (a screen he opened) runs, so downloads never slow what he is looking at.
   */
  async downloadImage(sourceId: string, url: unknown, headers?: Record<string, string>): Promise<{ base64: string; type: string }> {
    const u = needString(url, 'url');
    const v = await this.vaultImage(u, false);
    if (v) return v;
    if (!/^https?:\/\//i.test(u)) throw new MangaError('Only http(s) images can be loaded');
    const src = await this.source(needString(sourceId, 'sourceId'));
    const box: { got: { base64: string; headers: Record<string, string> } | null } = { got: null };
    const g = this.rate(sourceId);
    const r = await g.background(() =>
      g.fetch(u, async () => {
        const res = await this.d.getBytes({ url: u, headers: { ...(src.info.imageHeaders ?? {}), ...(isObj(headers) ? headers : {}) }, timeoutMs: IMAGE_TIMEOUT_MS });
        box.got = res;
        return { status: res.status, url: res.url, headers: res.headers, text: '' };
      }),
    );
    const got = box.got;
    if (!got || r.status < 200 || r.status >= 300) throw new MangaError(`The image answered ${r.status}`, 'NETWORK');
    if (got.base64.length * 0.75 > MAX_IMAGE_BYTES) throw new MangaError('The image is too big', 'NETWORK');
    const type = (got.headers['content-type'] ?? 'image/jpeg').split(';')[0]!.trim();
    if (!/^image\//.test(type) && got.base64.length < 2000) throw new MangaError('The site sent a page instead of the image', 'NETWORK');
    return { base64: got.base64, type };
  }

  /** A chapter's pages: from the home server when it holds the chapter (2.5 s at most), else from the site. */
  async pages(sourceId: string, manga: unknown, chapter: unknown): Promise<MangaPage[]> {
    const c = needChapter(chapter);
    if (c.locked) throw new MangaError('This chapter is locked on the site', 'LOCKED');
    const fromServer = this.d.vault ? await this.d.vault.pages(needString(sourceId, 'sourceId'), needEntry(manga).key, c.key).catch(() => null) : null;
    if (fromServer?.length) return fromServer;
    return this.sitePages(sourceId, manga, c);
  }

  /**
   * A home server page image (bytes); when the server can't give it, the site's page at the same index (its own
   * headers: the server's token never goes to a site). Null for any other URL.
   */
  private async vaultImage(u: string, owner: boolean): Promise<{ base64: string; type: string } | null> {
    const v = this.d.vault;
    if (!v?.owns(u)) return null;
    try {
      return await v.image(u);
    } catch (err) {
      const at = v.pageSource(u);
      if (!at) throw err instanceof Error ? err : new MangaError('The home server didn’t send the page', 'NETWORK');
      const site = await this.sitePages(at.sourceId, { key: at.key, title: at.key }, { key: at.chapterKey });
      const p = site.find((x) => x.index === at.index) ?? site[at.index];
      if (!p?.url) throw new MangaError('The home server didn’t send the page', 'NETWORK');
      return owner ? this.imageBytes(at.sourceId, p.url, p.headers) : this.downloadImage(at.sourceId, p.url, p.headers);
    }
  }

  /** A chapter's pages from the site (the reader's fallback when the server can't serve it). */
  async sitePages(sourceId: string, manga: unknown, chapter: unknown): Promise<MangaPage[]> {
    const c = needChapter(chapter);
    if (c.locked) throw new MangaError('This chapter is locked on the site', 'LOCKED');
    const src = await this.source(needString(sourceId, 'sourceId'));
    let pages: MangaPage[];
    let retried = false;
    const pageKey = { s: needEntry(manga).key, c: c.key };
    try {
      pages = await this.memo(src, 'pages', pageKey, MANGA_CACHE.pages, () => src.getPageList(needEntry(manga), c));
    } catch (err) {
      // Sources whose images exist only in the site's own reader: the chapter opens there (in-app browser).
      if (isMangaSourceError(err) && err.kind === 'NEEDS_BROWSER' && src.info.browser === 'pages') {
        const web = err.url ?? c.url;
        if (web) return [{ index: 0, web }];
      }
      // Anything else (incl. a session-gated NEEDS_BROWSER): the warm-up + retry route.
      pages = await this.browse(sourceId, async () => {
        if (!retried) {
          retried = true;
          throw err;
        }
        return this.memo(src, 'pages', pageKey, MANGA_CACHE.pages, () => src.getPageList(needEntry(manga), c));
      });
    }
    const h = src.info.imageHeaders;
    return h ? pages.map((p) => (p.url ? { ...p, headers: { ...h, ...(p.headers ?? {}) } } : p)) : pages;
  }

  /** An image as a data: URL; when it fails and the page offered a `fallback` copy, that one. */
  async image(sourceId: string, url: unknown, headers?: Record<string, string>, fallback?: unknown): Promise<{ dataUrl: string }> {
    try {
      return await this.imageOnce(sourceId, url, headers);
    } catch (err) {
      if (typeof fallback !== 'string' || fallback === url || !/^https?:\/\//i.test(fallback)) throw err;
      return this.imageOnce(sourceId, fallback, headers);
    }
  }

  private async imageOnce(sourceId: string, url: unknown, headers?: Record<string, string>): Promise<{ dataUrl: string }> {
    const r = await this.imageBytes(sourceId, url, headers);
    return { dataUrl: `data:${/^image\//.test(r.type) ? r.type : 'image/jpeg'};base64,${r.base64}` };
  }

  /** An image's original bytes through the source's pacing and headers (the reader's manga.image, downloads' fill). */
  async imageBytes(sourceId: string, url: unknown, headers?: Record<string, string>): Promise<{ base64: string; type: string }> {
    const u = needString(url, 'url');
    const v = await this.vaultImage(u, true);
    if (v) return v;
    if (!/^https?:\/\//i.test(u)) throw new MangaError('Only http(s) images can be loaded');
    const src = await this.source(needString(sourceId, 'sourceId'));
    const box: { got: { base64: string; headers: Record<string, string> } | null } = { got: null };
    const g = this.rate(sourceId);
    const r = await g.owner(() => g.fetch(u, async () => {
      // 30 s, not the 15 s default: a webtoon page can be several MB on a slow connection.
      const res = await this.d.getBytes({ url: u, headers: { ...(src.info.imageHeaders ?? {}), ...(isObj(headers) ? headers : {}) }, timeoutMs: IMAGE_TIMEOUT_MS });
      box.got = res;
      return { status: res.status, url: res.url, headers: res.headers, text: '' };
    }));
    const got = box.got;
    if (!got || r.status < 200 || r.status >= 300) throw new MangaError(`The image answered ${r.status}`, 'NETWORK');
    if (got.base64.length * 0.75 > MAX_IMAGE_BYTES) throw new MangaError('The image is too big', 'NETWORK');
    const type = (got.headers['content-type'] ?? 'image/jpeg').split(';')[0]!.trim();
    if (!/^image\//.test(type) && got.base64.length < 2000) throw new MangaError('The site sent a page instead of the image', 'NETWORK');
    return { base64: got.base64, type };
  }

  // ---- library ----

  async libraryGet(): Promise<MangaLibrary> {
    const lib = await this.library.get();
    const saved = (await this.dl?.counts().catch(() => null)) ?? null;
    const entries = Object.values(lib.entries).map((e) => {
      const n = saved?.get(mangaRef(e.sourceId, e.key));
      return n ? { ...e, downloaded: n } : e;
    });
    return { categories: [...lib.categories], entries: entries.sort((a, b) => (b.lastReadAt ?? b.addedAt) - (a.lastReadAt ?? a.addedAt)) };
  }

  async libraryAdd(sourceId: string, manga: unknown, categories?: string[]): Promise<MangaLibraryEntry> {
    const m = needEntry(manga);
    const sid = needString(sourceId, 'sourceId');
    const lib = await this.library.get();
    const ref = mangaRef(sid, m.key);
    const cats = this.cleanCategories(categories ?? lib.entries[ref]?.categories ?? []);
    this.addCategories(lib, cats);
    const gone = this.removed.get(ref);
    const undo = !lib.entries[ref] && gone && this.d.now() - gone.at < UNDO_WINDOW_MS ? gone : undefined;
    this.removed.delete(ref);
    if (undo?.known) {
      const known = await this.known.get();
      known.series[ref] = undo.known;
      if (undo.locked?.length) (known.locked ??= {})[ref] = undo.locked;
      void this.known.save();
    }
    const entry: MangaLibraryEntry = {
      ...(lib.entries[ref] ?? undo?.entry ?? { addedAt: this.d.now() }),
      sourceId: sid,
      key: m.key,
      title: m.title || lib.entries[ref]?.title || m.key,
      ...(m.cover ? { cover: m.cover } : {}),
      ...(m.url ? { url: m.url } : {}),
      ...(m.authors ? { authors: m.authors } : {}),
      // Added from its series page (details just read): the update check needn't read them again for a week.
      ...(m.status ? { status: m.status, detailsAt: this.d.now() } : {}),
      ...(m.viewer ? { viewer: m.viewer } : {}),
      categories: cats,
    };
    lib.entries[ref] = entry;
    await this.library.save();
    return entry;
  }

  async libraryRemove(sourceId: string, key: string): Promise<{ removed: boolean }> {
    const lib = await this.library.get();
    const ref = mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const old = lib.entries[ref];
    if (!old) return { removed: false };
    delete lib.entries[ref];
    await this.library.save();
    const known = await this.known.get();
    this.removed.set(ref, { at: this.d.now(), entry: old, ...(known.series[ref] ? { known: known.series[ref] } : {}), ...(known.locked?.[ref] ? { locked: known.locked[ref] } : {}) });
    delete known.series[ref];
    if (known.locked) delete known.locked[ref];
    void this.known.save();
    // Its found chapters go too: the Library's dot and New Chapters filter are for library series only.
    const ups = await this.updates.get();
    const before = ups.entries.length;
    ups.entries = ups.entries.filter((u) => mangaRef(u.sourceId, u.key) !== ref);
    if (ups.entries.length !== before) void this.updates.save();
    return { removed: true };
  }

  async setCategory(sourceId: string, key: string, categories: unknown): Promise<MangaLibraryEntry> {
    const lib = await this.library.get();
    const entry = lib.entries[mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'))];
    if (!entry) throw new MangaError('That series is not in the library', 'NOT_FOUND');
    entry.categories = this.cleanCategories(Array.isArray(categories) ? categories : []);
    this.addCategories(lib, entry.categories);
    await this.library.save();
    return entry;
  }

  async setCategories(categories: unknown): Promise<MangaLibrary> {
    const lib = await this.library.get();
    lib.categories = this.cleanCategories(Array.isArray(categories) ? categories : []);
    const keep = new Set(lib.categories);
    for (const e of Object.values(lib.entries)) e.categories = e.categories.filter((c) => keep.has(c));
    await this.library.save();
    return this.libraryGet();
  }

  private cleanCategories(list: unknown[]): string[] {
    const out: string[] = [];
    for (const c of list) {
      const s = typeof c === 'string' ? c.trim().slice(0, 40) : '';
      if (s && s.toLowerCase() !== 'default' && !out.includes(s)) out.push(s);
    }
    return out.slice(0, MAX_MANGA_CATEGORIES);
  }

  private addCategories(lib: LibraryFile, cats: string[]): void {
    for (const c of cats) if (!lib.categories.includes(c)) lib.categories.push(c);
  }

  /** A backup restore rewrote the files: read them again. */
  async reloadState(): Promise<void> {
    for (const f of [this.library, this.progress, this.history, this.updates, this.known]) await f.reset();
  }

  /** Every waiting write now (media.flush's manga twin: app to the background, before a backup is made or restored). */
  async flush(): Promise<void> {
    for (const f of [this.library, this.progress, this.history, this.updates, this.known]) await f.flush();
  }

  /**
   * Manhwa › More › Import from Tachimanga: pick its backup, read it (lazy bundle, offline), link each series to an
   * installed source (the packed tachimanga-map.json: their source id → ours, then the adapter's fromTachimanga, else
   * their URL as the key), and fold it into the library, progress and history. Titles never go to the log.
   */
  async importTachimanga(): Promise<TachimangaSummary> {
    const abs = await this.d.pickFile(['public.data', 'public.zip-archive', 'public.database']);
    if (!abs) throw new MangaError('No file picked', 'NOT_FOUND');
    const b64 = this.d.readAbsoluteBase64(abs);
    if (!b64) throw new MangaError('That file could not be read', 'NOT_FOUND');
    const lib = await this.loadLib();
    await this.syncBundled().catch(() => 0);
    const installed = new Set((await this.index()).map((r) => r.id));
    const state = { library: await this.library.get(), progress: await this.progress.get(), history: await this.history.get() };
    const sum = await lib.importTachimanga(base64ToBytes(b64), this.d.readBundled?.('tachimanga-map.json') ?? null, state, this.d.now(), async (sid, ref) => {
      if (!installed.has(sid)) return null;
      const src = await this.source(sid);
      if (!src.fromTachimanga) return undefined;
      return Promise.race([src.fromTachimanga(ref), (this.d.sleep?.(8000) ?? new Promise<never>(() => undefined)).then(() => null)]);
    });
    await Promise.all([this.library.save(), this.progress.save(), this.history.save()]);
    this.d.log('info', `manga: Tachimanga import: ${sum.imported} series, ${sum.matched} linked, ${sum.unmatched} source missing, ${sum.chaptersRead} reads, ${sum.history} history`);
    return sum;
  }

  // ---- progress / history ----

  /** Every series' progress (the home server's sync, src/core/vault). */
  async progressAll(): Promise<{ sourceId: string; key: string; chapters: Record<string, MangaChapterProgress> }[]> {
    const lib = await this.library.get();
    const out: { sourceId: string; key: string; chapters: Record<string, MangaChapterProgress> }[] = [];
    for (const [ref, p] of Object.entries((await this.progress.get()).series)) {
      const e = lib.entries[ref];
      const i = ref.indexOf('\u0001');
      if (i <= 0) continue;
      out.push({ sourceId: e?.sourceId ?? ref.slice(0, i), key: e?.key ?? ref.slice(i + 1), chapters: p.chapters });
    }
    return out;
  }

  /**
   * A position read elsewhere (the home server: the PC reader, another device), kept only when newer than this phone's
   * (newest `at` wins). Updates the series' last chapter, its library entry's last read and unread count.
   */
  async progressMerge(sourceId: string, key: string, chapterKey: string, p: { page: number; pages?: number; read: boolean; at: number }): Promise<boolean> {
    const ref = mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const store = await this.progress.get();
    const series = (store.series[ref] ??= { chapters: {} });
    const before = series.chapters[chapterKey];
    if (before && before.at >= p.at) return false;
    series.chapters[chapterKey] = { ...(before ?? {}), read: p.read || before?.read === true, page: Math.max(0, Math.floor(p.page)), at: p.at, ...(p.pages ? { pages: Math.floor(p.pages) } : {}) };
    const newest = Object.entries(series.chapters).reduce((a, b) => (b[1].at > a[1].at ? b : a));
    series.lastChapterKey = newest[0];
    void this.progress.save();
    const lib = await this.library.get();
    const entry = lib.entries[ref];
    if (entry) {
      entry.lastReadAt = Math.max(entry.lastReadAt ?? 0, p.at);
      await this.recount(ref, entry);
      void this.library.save();
    }
    return true;
  }

  async progressGet(sourceId: string, key: string): Promise<MangaProgress> {
    return (await this.progress.get()).series[mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'))] ?? { chapters: {} };
  }

  async progressSet(args: { sourceId: string; key: string; chapter: MangaChapter; page: number; pages?: number; read?: boolean; title?: string; cover?: string }): Promise<MangaChapterProgress> {
    const sid = needString(args?.sourceId, 'sourceId');
    const key = needString(args.key, 'key');
    const ch = needChapter(args.chapter);
    const now = this.d.now();
    const page = typeof args.page === 'number' && args.page >= 0 ? Math.floor(args.page) : 0;
    const pages = typeof args.pages === 'number' && args.pages > 0 ? Math.floor(args.pages) : undefined;
    const ref = mangaRef(sid, key);
    const store = await this.progress.get();
    const series = (store.series[ref] ??= { chapters: {} });
    const before = series.chapters[ch.key];
    const read = args.read === true || before?.read === true || (pages !== undefined && page >= pages - 1);
    const p: MangaChapterProgress = { read, page, at: now, ...(pages !== undefined ? { pages } : {}), ...(ch.number !== undefined ? { number: ch.number } : {}) };
    series.chapters[ch.key] = p;
    series.lastChapterKey = ch.key;
    // The reader saves its place on every pause: these three files are written once per PROGRESS_WRITE_MS (and at
    // once when the app goes to the background, before a backup, or when a chapter turns read).
    const soon = (f: JsonFile<unknown>): void => (read ? void f.save() : f.saveLater(this.d.timer, PROGRESS_WRITE_MS));
    soon(this.progress);
    const lib = await this.library.get();
    const entry = lib.entries[ref];
    if (entry) {
      entry.lastReadAt = now;
      await this.recount(ref, entry);
      soon(this.library);
    }
    const hist = await this.history.get();
    const row: MangaHistoryEntry = {
      sourceId: sid,
      key,
      title: entry?.title ?? args.title ?? key,
      ...((entry?.cover ?? args.cover) ? { cover: entry?.cover ?? args.cover } : {}),
      chapterKey: ch.key,
      ...(ch.title ? { chapterTitle: ch.title } : {}),
      ...(ch.number !== undefined ? { chapterNumber: ch.number } : {}),
      page,
      ...(pages !== undefined ? { pages } : {}),
      at: now,
    };
    hist.entries = [row, ...hist.entries.filter((h) => mangaRef(h.sourceId, h.key) !== ref)].slice(0, MAX_HISTORY);
    soon(this.history);
    // Delete after reading (Settings › Manhwa › Downloads), once the chapter turns read.
    if (read) void this.dl?.chaptersRead(sid, key, series.chapters, ch.key).catch(() => undefined);
    return p;
  }

  async progressMark(sourceId: string, key: string, chapters: unknown, read: boolean): Promise<{ changed: number }> {
    const ref = mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const store = await this.progress.get();
    const series = (store.series[ref] ??= { chapters: {} });
    let changed = 0;
    let forgot = false;
    for (const raw of Array.isArray(chapters) ? chapters : []) {
      const c = needChapter(raw);
      const p = series.chapters[c.key];
      // Marked unread: the last-opened chapter is forgotten, so Resume / Continue start over instead of going back to it.
      if (!read && series.lastChapterKey === c.key) {
        delete series.lastChapterKey;
        forgot = true;
      }
      if ((p?.read === true) === read) continue;
      series.chapters[c.key] = { read, page: 0, at: this.d.now(), ...(c.number !== undefined ? { number: c.number } : {}) };
      changed++;
    }
    if (changed) {
      void this.progress.save();
      const lib = await this.library.get();
      const entry = lib.entries[ref];
      if (entry) {
        await this.recount(ref, entry);
        void this.library.save();
      }
      if (read) void this.dl?.chaptersRead(sourceId, key, series.chapters).catch(() => undefined);
    } else if (forgot) void this.progress.save();
    return { changed };
  }

  /** manga.bookmarks.set: bookmark or un-bookmark chapters of a series (kept with its progress). */
  async bookmarksSet(sourceId: string, key: string, chapterKeys: unknown, on: boolean): Promise<{ changed: number }> {
    const ref = mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const store = await this.progress.get();
    const series = (store.series[ref] ??= { chapters: {} });
    const marks = new Set(series.bookmarks ?? []);
    let changed = 0;
    for (const k of Array.isArray(chapterKeys) ? chapterKeys.slice(0, 20_000) : []) {
      if (typeof k !== 'string' || !k || marks.has(k) === on) continue;
      if (on) marks.add(k);
      else marks.delete(k);
      changed++;
    }
    if (changed) {
      if (marks.size) series.bookmarks = [...marks];
      else delete series.bookmarks;
      await this.progress.save();
    }
    return { changed };
  }

  /**
   * manga.migrate: move a series (installed, removed or Tachimanga "Source missing") to a series on another source.
   * Reads, position and bookmarks follow by chapter (manga/migrate.ts, lazy bundle); the library entry keeps its
   * categories and dates; history moves. `dryRun` only counts. `undoable`: the result carries what migrateUndo needs.
   */
  async migrate(args: { from?: { sourceId?: unknown; key?: unknown; title?: unknown }; to?: { sourceId?: unknown; manga?: unknown }; dryRun?: boolean; undoable?: boolean }): Promise<MangaMigrateResult> {
    const fromSid = needString(args?.from?.sourceId, 'from.sourceId');
    const fromKey = needString(args.from?.key, 'from.key');
    const toSid = needString(args.to?.sourceId, 'to.sourceId');
    const target = needEntry(args.to?.manga);
    const fromRef = mangaRef(fromSid, fromKey);
    const toRef = mangaRef(toSid, target.key);
    if (fromRef === toRef) throw new MangaError('That is the same series');
    const src = await this.source(toSid);
    const newList = await this.browse(toSid, () => src.getChapterList(target));
    // The old source's list when it still loads (its titles help the match); else the progress rows' numbers and names.
    const installed = (await this.index()).some((r) => r.id === fromSid);
    const oldList = installed
      ? await this.source(fromSid)
          .then((s) => s.getChapterList({ key: fromKey, title: typeof args.from?.title === 'string' ? args.from.title : '' }))
          .catch(() => null)
      : null;
    const lib = await this.loadLib();
    const store = await this.progress.get();
    const plan = lib.planMigration(store.series[fromRef], oldList, newList, store.series[toRef]);
    const resumeKey = plan.progress.lastChapterKey;
    const r = resumeKey !== undefined ? newList.find((c) => c.key === resumeKey) : undefined;
    const result: MangaMigrateResult = {
      chapters: newList.length,
      read: plan.read,
      carried: plan.carried,
      bookmarks: plan.bookmarks,
      bookmarksCarried: plan.bookmarksCarried,
      ...(r ? { resume: { key: r.key, ...(r.title ? { title: r.title } : {}), ...(r.number !== undefined ? { number: r.number } : {}) } } : {}),
    };
    if (args.dryRun === true) return result;

    // The target's page for a full library card (best effort: the search result's fields stand in).
    const details = await src.getMangaDetails(target).catch(() => target);
    const m: MangaEntry = { ...target, ...details, key: target.key, title: details.title || target.title };
    const undo = args.undoable === true ? await this.undoSnapshot({ sourceId: fromSid, key: fromKey }, { sourceId: toSid, key: target.key }) : undefined;
    store.series[toRef] = plan.progress;
    delete store.series[fromRef];
    await this.progress.save();
    const library = await this.library.get();
    const old = library.entries[fromRef];
    if (old) {
      const had = library.entries[toRef];
      const cats = this.cleanCategories([...(had?.categories ?? []), ...old.categories]);
      this.addCategories(library, cats);
      const lastReadAt = Math.max(old.lastReadAt ?? 0, had?.lastReadAt ?? 0);
      library.entries[toRef] = {
        sourceId: toSid,
        key: m.key,
        title: m.title || had?.title || old.title,
        ...((m.cover ?? had?.cover ?? old.cover) ? { cover: m.cover ?? had?.cover ?? old.cover } : {}),
        ...(m.url ? { url: m.url } : {}),
        ...(m.authors?.length ? { authors: m.authors } : old.authors ? { authors: old.authors } : {}),
        ...(m.status ? { status: m.status } : {}),
        ...(m.viewer ? { viewer: m.viewer } : {}),
        categories: cats,
        addedAt: Math.min(old.addedAt, had?.addedAt ?? old.addedAt),
        ...(lastReadAt ? { lastReadAt } : {}),
      };
      delete library.entries[fromRef];
      await this.library.save();
      const known = await this.known.get();
      delete known.series[fromRef];
      if (known.locked) delete known.locked[fromRef];
      this.rememberChapters(toRef, newList);
      await this.noteChapters(toRef, newList, false);
    }
    const hist = await this.history.get();
    hist.entries = lib.moveHistory(hist.entries, { sourceId: fromSid, key: fromKey }, { sourceId: toSid, key: m.key, title: m.title, ...(m.cover ? { cover: m.cover } : {}) }, plan.map, newList);
    await this.history.save();
    const ups = await this.updates.get();
    const before = ups.entries.length;
    ups.entries = ups.entries.filter((u) => mangaRef(u.sourceId, u.key) !== fromRef);
    if (ups.entries.length !== before) void this.updates.save();
    this.d.log('info', `manga: migrated a series ${fromSid} -> ${toSid}: ${plan.carried}/${plan.read} reads, ${plan.bookmarksCarried}/${plan.bookmarks} bookmarks`);
    const entry = library.entries[toRef];
    return { ...result, ...(entry ? { entry } : {}), ...(undo ? { undo } : {}) };
  }

  /** Both series as they are now (copies), for manga.migrateUndo. */
  private async undoSnapshot(from: { sourceId: string; key: string }, to: { sourceId: string; key: string }): Promise<MangaMigrateUndo> {
    const fromRef = mangaRef(from.sourceId, from.key);
    const toRef = mangaRef(to.sourceId, to.key);
    const copy = <T>(v: T | undefined): T | undefined => (v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as T));
    const store = await this.progress.get();
    const library = await this.library.get();
    const known = await this.known.get();
    const both = (x: { sourceId: string; key: string }): boolean => {
      const r = mangaRef(x.sourceId, x.key);
      return r === fromRef || r === toRef;
    };
    const parts: Omit<MangaMigrateUndo, 'v' | 'from' | 'to' | 'history' | 'updates'> = {};
    const put = <K extends keyof typeof parts>(k: K, v: (typeof parts)[K] | undefined): void => {
      if (v !== undefined) parts[k] = v;
    };
    put('movedAt', this.d.now());
    put('fromProgress', copy(store.series[fromRef]));
    put('toProgress', copy(store.series[toRef]));
    put('fromEntry', copy(library.entries[fromRef]));
    put('toEntry', copy(library.entries[toRef]));
    put('fromKnown', copy(known.series[fromRef]));
    put('fromLocked', copy(known.locked?.[fromRef]));
    put('toKnown', copy(known.series[toRef]));
    put('toLocked', copy(known.locked?.[toRef]));
    return {
      v: 1,
      from,
      to,
      ...parts,
      history: copy((await this.history.get()).entries.filter(both)) ?? [],
      updates: copy((await this.updates.get()).entries.filter((u) => mangaRef(u.sourceId, u.key) === fromRef)) ?? [],
    };
  }

  /**
   * manga.migrateUndo: a move put back from its snapshot (migrate with `undoable`). The old series gets its progress,
   * library entry, known chapters, history and update rows back; the target goes back to how it was (out of the
   * library when it wasn't in it). Reading done on the target since the move is not carried back.
   */
  async migrateUndo(args: { undo?: unknown }): Promise<{ restored: true }> {
    const u = args?.undo as Partial<MangaMigrateUndo> | undefined;
    if (!u || u.v !== 1 || !u.from || !u.to) throw new MangaError('Nothing to undo', 'INVALID_ARGS');
    const fromRef = mangaRef(needString(u.from.sourceId, 'from.sourceId'), needString(u.from.key, 'from.key'));
    const toRef = mangaRef(needString(u.to.sourceId, 'to.sourceId'), needString(u.to.key, 'to.key'));
    const set = <T>(rec: Record<string, T>, k: string, v: T | undefined): void => {
      if (v === undefined) delete rec[k];
      else rec[k] = v;
    };
    const store = await this.progress.get();
    // What was read on the target since the move goes back too, matched by chapter number like the move forward (the
    // original source's list when it still loads, else the snapshot's own rows stand in for it).
    const since = store.series[toRef];
    const back = since ? await this.chaptersBack(u.from.sourceId, u.from.key, u.fromProgress) : [];
    const targetList = since ? await this.source(u.to.sourceId).then((src) => src.getChapterList({ key: u.to!.key, title: '' })).catch(() => null) : null;
    let restored = u.fromProgress;
    if (since) {
      const plan = (await this.loadLib()).planMigration(since, targetList, back, u.fromProgress);
      restored = plan.progress;
      // A chapter the original list doesn't show (yet: its source is down) waits under its number, like a Tachimanga
      // import: the first list that has that number takes it over (adoptImported).
      const numberOf = new Map((targetList ?? []).map((c) => [c.key, c] as const));
      for (const [k, p] of Object.entries(since.chapters)) {
        if (plan.map.has(k) || p.at <= (u.movedAt ?? Infinity)) continue;
        const c = numberOf.get(k);
        const number = c?.number ?? p.number;
        if (number === undefined) continue;
        restored.chapters[`tn-undo:${number}`] = { ...p, number, ...(c?.title ? { name: c.title } : {}), tm: true };
      }
    }
    set(store.series, fromRef, restored);
    set(store.series, toRef, u.toProgress);
    await this.progress.save();
    const library = await this.library.get();
    if (u.fromEntry) this.addCategories(library, this.cleanCategories(u.fromEntry.categories));
    set(library.entries, fromRef, u.fromEntry);
    set(library.entries, toRef, u.toEntry);
    await this.library.save();
    const known = await this.known.get();
    set(known.series, fromRef, u.fromKnown);
    set(known.series, toRef, u.toKnown);
    if (u.fromLocked || u.toLocked || known.locked) {
      const locked = (known.locked ??= {});
      set(locked, fromRef, u.fromLocked);
      set(locked, toRef, u.toLocked);
    }
    await this.known.save();
    const hist = await this.history.get();
    const other = hist.entries.filter((h) => {
      const r = mangaRef(h.sourceId, h.key);
      return r !== fromRef && r !== toRef;
    });
    hist.entries = [...(u.history ?? []), ...other].sort((a, b) => b.at - a.at);
    await this.history.save();
    if (u.updates?.length) {
      const ups = await this.updates.get();
      ups.entries = [...u.updates, ...ups.entries.filter((x) => mangaRef(x.sourceId, x.key) !== fromRef)].slice(0, MAX_UPDATES);
      await this.updates.save();
    }
    this.d.log('info', `manga: moved a series back ${u.to.sourceId} -> ${u.from.sourceId}`);
    return { restored: true };
  }

  /** The original series' chapters for an Undo: its source's list when it loads, else its saved progress rows. */
  private async chaptersBack(sourceId: string, key: string, saved: MangaProgress | undefined): Promise<MangaChapter[]> {
    const list = await this.source(sourceId)
      .then((src) => src.getChapterList({ key, title: '' }))
      .catch(() => null);
    if (list?.length) return list;
    const seen = this.chapterLists.get(mangaRef(sourceId, key))?.list;
    if (seen?.length) return seen;
    return Object.entries(saved?.chapters ?? {}).map(([k, p]) => ({ key: k, ...(p.number !== undefined ? { number: p.number } : {}), ...(p.name ? { title: p.name } : {}) }));
  }

  /**
   * manga.probe: self-healing's quiet re-test (src/ui/heal): the source's first list page as the site has it now (never
   * a cached answer, so a source that is down can't look fine), behind the owner's own calls.
   */
  async probe(sourceId: string): Promise<{ ok: true }> {
    const src = await this.source(sourceId);
    await this.browse(sourceId, () =>
      this.rate(sourceId).background(async () => {
        const first = (await src.listings())[0];
        return first ? src.getMangaList(first, 1) : src.search(null, 1, []);
      }),
    );
    return { ok: true };
  }

  /**
   * manga.clearCheck: a source that met a site check gets its page loaded in the hidden web view (cookies kept for its
   * calls), as browse() does on its own for sources that say so. `ran` is false when there is nothing to load.
   */
  async clearCheck(sourceId: string): Promise<{ ran: boolean }> {
    const recent = this.browserUrl.get(sourceId);
    const url = (recent && this.d.now() - recent.at < 60 * 60_000 ? recent.url : undefined) ?? (await this.siteOf(sourceId));
    if (!url || !/^https:\/\//i.test(url) || !this.d.warmBrowser) return { ran: false };
    const cookie = (await this.source(sourceId).catch(() => null))?.info.sessionCookie;
    const ok = await this.d.warmBrowser(url, cookie ? { cookie } : undefined).then(
      () => true,
      () => false,
    );
    this.d.log('info', `manga: hidden check for ${sourceId} ${ok ? 'loaded' : 'failed'}`);
    return { ran: ok };
  }

  private async recount(ref: MangaRef, entry: MangaLibraryEntry): Promise<void> {
    const keys = (await this.known.get()).series[ref];
    if (!keys) return;
    const prog = (await this.progress.get()).series[ref];
    entry.chapterCount = keys.length;
    // Locked (paid) chapters can't be read here: they never count as unread (badge, Unread filter and sort, bulk Read).
    const locked = new Set((await this.known.get()).locked?.[ref] ?? []);
    entry.unread = keys.filter((k) => prog?.chapters[k]?.read !== true && !locked.has(k)).length;
  }

  async historyList(limit?: number): Promise<MangaHistoryEntry[]> {
    const n = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 100;
    return (await this.history.get()).entries.slice(0, n);
  }

  async historyRemove(args: { sourceId?: string; key?: string; all?: boolean }): Promise<{ removed: number }> {
    const hist = await this.history.get();
    const before = hist.entries.length;
    if (args?.all === true) hist.entries = [];
    else {
      const ref = mangaRef(needString(args?.sourceId, 'sourceId'), needString(args?.key, 'key'));
      hist.entries = hist.entries.filter((h) => mangaRef(h.sourceId, h.key) !== ref);
    }
    await this.history.save();
    return { removed: before - hist.entries.length };
  }

  // ---- updates ----

  async updatesList(limit?: number): Promise<MangaUpdateEntry[]> {
    const n = typeof limit === 'number' && limit > 0 ? Math.floor(limit) : 200;
    const rows = (await this.updates.get()).entries.slice(0, n);
    // Each found chapter's read state from progress: the Library's dot and New Chapters filter skip what was read.
    const series = (await this.progress.get()).series;
    return rows.map((u) => (series[mangaRef(u.sourceId, u.key)]?.chapters[u.chapterKey]?.read === true ? { ...u, read: true } : u));
  }

  /**
   * Remember a library series' chapter keys; with `record`, chapters not seen before become update rows (never on
   * the first look at a series, so adding one doesn't flood Updates).
   */
  private async noteChapters(ref: MangaRef, list: MangaChapter[], record: boolean): Promise<number> {
    const lib = await this.library.get();
    const entry = lib.entries[ref];
    if (!entry) return 0;
    const known = await this.known.get();
    const before = known.series[ref];
    const keys = list.map((c) => c.key);
    const lockedKeys = list.filter((c) => c.locked === true).map((c) => c.key);
    // Reopening a series whose list did not change writes nothing (known.json holds every library series' chapter
    // keys and library.json every entry: megabytes on a big library, rewritten on every series page open before).
    const knownSame = sameKeys(before, keys) && sameKeys(known.locked?.[ref] ?? [], lockedKeys);
    const entryBefore = `${entry.chapterCount}|${entry.unread}|${entry.latestChapterAt}`;
    known.series[ref] = keys;
    if (lockedKeys.length) (known.locked ??= {})[ref] = lockedKeys;
    else if (known.locked) delete known.locked[ref];
    let found = 0;
    if (record && before) {
      const seen = new Set(before);
      const fresh = list.filter((c) => !seen.has(c.key));
      if (fresh.length) {
        const ups = await this.updates.get();
        const now = this.d.now();
        const rows: MangaUpdateEntry[] = fresh.map((c) => ({
          sourceId: entry.sourceId,
          key: entry.key,
          title: entry.title,
          ...(entry.cover ? { cover: entry.cover } : {}),
          chapterKey: c.key,
          ...(c.title ? { chapterTitle: c.title } : {}),
          ...(c.number !== undefined ? { chapterNumber: c.number } : {}),
          ...(c.date !== undefined ? { date: c.date } : {}),
          foundAt: now,
        }));
        ups.entries = [...rows, ...ups.entries].slice(0, MAX_UPDATES);
        this.saveSoon(this.updates);
        found = fresh.length;
        // Settings › Manhwa › Downloads › Download New Chapters (off by default): queued here (before the check
        // answers, so the page's queue starts them right after it), run by the page.
        await this.dl?.newChapters(entry, fresh).catch(() => undefined);
      }
    }
    const dates = list.map((c) => c.date).filter((x): x is number => typeof x === 'number');
    if (dates.length) entry.latestChapterAt = dates.reduce((a, b) => (b > a ? b : a), dates[0] ?? 0);
    // A source without chapter dates: Last Updated sorts by when a check found the newest chapter.
    else if (found > 0) entry.latestChapterAt = this.d.now();
    await this.recount(ref, entry);
    if (!knownSame) this.saveSoon(this.known);
    if (`${entry.chapterCount}|${entry.unread}|${entry.latestChapterAt}` !== entryBefore) this.saveSoon(this.library);
    return found;
  }

  /** Save now, or at the running update check's next flush. */
  private saveSoon(f: JsonFile<unknown>): void {
    if (this.batched) this.batched.add(f);
    else void f.save();
  }

  private async flushBatched(): Promise<void> {
    const files = this.batched ? [...this.batched] : [];
    this.batched?.clear();
    await Promise.all(files.map((f) => f.save().catch(() => undefined)));
  }

  async checkUpdates(opts: MangaUpdateRunOptions = {}): Promise<{ checked: number; newChapters: number; failed: number }> {
    const r = await this.runUpdateCheck(opts);
    return { checked: r.checked, newChapters: r.newItems, failed: r.failed };
  }

  /**
   * What the update check covers: library series on installed sources that are turned on (a parked, retired or removed
   * source is not installed); with `ongoingOnly`, series the source marks completed or cancelled are skipped.
   */
  async updateUnits(opts: Pick<MangaUpdateRunOptions, 'disabled' | 'ongoingOnly' | 'skip'> = {}): Promise<(UpdateUnit & { entry: MangaLibraryEntry })[]> {
    const installed = new Set((await this.sources()).map((s) => s.id));
    const lib = await this.library.get();
    const skip = opts.skip ?? {};
    const progress = skip.skipUnstarted ? (await this.progress.get()).series : {};
    // Started: a chapter read (or marked read), or one opened (lastChapterKey / lastReadAt).
    const started = (e: MangaLibraryEntry): boolean => {
      const p = progress[mangaRef(e.sourceId, e.key)];
      return e.lastReadAt !== undefined || p?.lastChapterKey !== undefined || Object.values(p?.chapters ?? {}).some((c) => c.read || c.page > 0);
    };
    return Object.values(lib.entries)
      .filter((e) => installed.has(e.sourceId) && !opts.disabled?.has(e.sourceId) && !(opts.ongoingOnly === true && (e.status === 'completed' || e.status === 'cancelled')))
      .filter((e) => !skipForUpdate({ started: !skip.skipUnstarted || started(e), unread: e.unread ?? 0, categories: e.categories }, skip))
      .map((entry) => ({ id: mangaRef(entry.sourceId, entry.key), entry }));
  }

  /** One series: its chapter list from the source; chapters not seen before become update rows. */
  async checkSeries(e: MangaLibraryEntry): Promise<UnitFindings> {
    const src = await this.source(e.sourceId);
    // About once a week the series' details too: a series that finished is then skipped by Only Ongoing Series and
    // listed under the Library's Completed filter. A failure here never fails the check.
    if (this.d.now() - (e.detailsAt ?? 0) > DETAILS_EVERY_MS) {
      try {
        const d = await this.browse(e.sourceId, () => this.rate(e.sourceId).background(() => src.getMangaDetails({ key: e.key, title: e.title })));
        const lib = await this.library.get();
        const entry = lib.entries[mangaRef(e.sourceId, e.key)];
        if (entry) {
          this.freshen(entry, d);
          this.saveSoon(this.library);
        }
      } catch (err) {
        this.d.log('info', `manga: details not refreshed in the update check: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // Background work (the update check): waits while one of the owner's calls to this source runs.
    const list = await this.browse(e.sourceId, () => this.rate(e.sourceId).background(() => src.getChapterList({ key: e.key, title: e.title })));
    const ref = mangaRef(e.sourceId, e.key);
    const items = await this.noteChapters(ref, list, true);
    return items > 0 ? { items, series: [ref], names: { [ref]: e.title } } : { items: 0, series: [] };
  }

  /**
   * The update check (pull-to-refresh and the background run, src/core/updates/section-updates.ts): a few series at a
   * time, round robin from `cursor`, no new series after `deadline`.
   */
  async runUpdateCheck(opts: MangaUpdateRunOptions = {}): Promise<RoundRobinResult> {
    const units = await this.updateUnits(opts);
    const sleep = this.d.sleep?.bind(this.d);
    // A second check while one runs (pull-to-refresh during the background run) shares the batch; the first flushes it.
    const owner = this.batched === null;
    if (owner) this.batched = new Set();
    let done = 0;
    try {
      return await runRoundRobin({
        units,
        cursor: opts.cursor,
        concurrency: opts.concurrency ?? UPDATE_CONCURRENCY,
        deadline: opts.deadline,
        now: () => this.d.now(),
        ...(sleep ? { sleep } : {}),
        check: async (u) => {
          const r = await this.checkSeries(u.entry);
          if (++done % UPDATE_FLUSH_EVERY === 0) await this.flushBatched();
          return r;
        },
        onError: (u, err) => {
          this.d.log('warn', `manga: update check failed for ${u.entry.title}: ${err instanceof Error ? err.message : String(err)}`);
          opts.onUnitError?.(u.entry.sourceId, u.entry.key, mangaWireError(err));
        },
      });
    } finally {
      if (owner) {
        await this.flushBatched();
        this.batched = null;
      }
    }
  }
}

/** The update check's options (pull-to-refresh: the switches and the ongoing filter; background: all of them). */
export interface MangaUpdateRunOptions {
  /** Sources turned off (Settings › Manhwa): never checked. */
  disabled?: ReadonlySet<string>;
  ongoingOnly?: boolean;
  /** Settings › Manhwa › Update Checks: skip unstarted / unread series and chosen categories (section-updates.ts). */
  skip?: UpdateSkipRules;
  cursor?: string;
  deadline?: number;
  concurrency?: number;
  /** A series' check failed (in the bridge's error vocabulary): self-healing notes a series its source no longer has. */
  onUnitError?(sourceId: string, key: string, err: unknown): void;
}

/** A failure of the connection itself (offline, timed out, host unreachable), not an answer from the site. */
export function transportError(err: unknown): boolean {
  if (isMangaSourceError(err)) return false;
  const code = (err as { code?: unknown } | null)?.code;
  if (code === 'NETWORK' || code === 'TIMEOUT') return true;
  if (typeof code === 'string' && code) return false;
  return /offline|internet|network|timed? ?out|could not connect|connection|hostname/i.test(err instanceof Error ? err.message : String(err));
}

const WIRE_CODES = new Set(['NETWORK', 'TIMEOUT', 'CLOUDFLARE', 'NOT_FOUND', 'LOCKED', 'PLUGIN', 'STORAGE', 'INVALID_ARGS', 'UNKNOWN_METHOD']);

/**
 * Engine errors in the bridge's error vocabulary (v1 BridgeError codes + reasons), so the UI gets a plain message and
 * the right action: adapter prefixes (LOCKED, LOGIN, NOT_FOUND, NEEDS_BROWSER), Aidoku host codes, package problems.
 */
export function mangaWireError(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  if (isMangaSourceError(err)) {
    if (err.kind === 'LOCKED') return Object.assign(err, { code: 'LOCKED', retryable: false });
    if (err.kind === 'LOGIN') return Object.assign(err, { code: 'LOCKED', reason: 'needs-account', retryable: false });
    if (err.kind === 'NOT_FOUND') return Object.assign(err, { code: 'NOT_FOUND', reason: 'not-found', retryable: false });
    return Object.assign(err, { code: 'CLOUDFLARE', reason: 'bot-check', retryable: true });
  }
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string' && WIRE_CODES.has(code)) return err;
  const reason =
    code === 'TOO_MANY_REQUESTS' ? 'rate-limited' : code === 'UNSUPPORTED' || code === 'NOT_IMPLEMENTED' ? 'unsupported' : code === 'SOURCE_ERROR' ? 'layout-changed' : undefined;
  return Object.assign(err, { code: 'PLUGIN', retryable: code === 'TOO_MANY_REQUESTS', ...(reason ? { reason } : {}) });
}
