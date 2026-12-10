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
import { base64ToBytes, utf8Decode, type MediaHostDeps } from '../media/host.ts';
import { bytesToBase64 } from './aidoku/package.ts';
import { isMangaSourceError } from './js/host.ts';
import { RateGroup, type RateTimer } from '../media/rate.ts';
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
  MangaPage,
  MangaPageResult,
  MangaProgress,
  MangaRef,
  MangaSource,
  MangaSourceInfo,
  MangaUpdateEntry,
} from './contract.ts';
import type { DefaultEntry } from './aidoku/runner.ts';

export interface MangaServiceDeps {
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
  /** Load a page in the hidden web view so the site's own script sets its session (cookies shared with HTTP). */
  warmBrowser?(url: string): Promise<void>;
  /** The visible check screen (a person passes the bot check); true when it passed. */
  solveChallenge?(url: string): Promise<boolean>;
  sleep?(ms: number): Promise<void>;
  timer?: RateTimer;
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
const MAX_SOURCE_BYTES = 24 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const UPDATE_CONCURRENCY = 3;

export const mangaRef = (sourceId: string, key: string): MangaRef => `${sourceId}\u0001${key}`;

export class MangaError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_ARGS') {
    super(message);
    this.code = code;
  }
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

  constructor(store: FileStore, path: string, empty: () => T) {
    this.store = store;
    this.path = path;
    this.empty = empty;
  }

  get(): Promise<T> {
    if (this.value) return Promise.resolve(this.value);
    this.loading ??= (async () => {
      let v: T = this.empty();
      const text = await this.store.readText(this.path).catch(() => null);
      if (text) {
        try {
          const parsed = JSON.parse(text) as T & { schemaVersion?: number };
          if (parsed && typeof parsed === 'object' && parsed.schemaVersion === 1) v = parsed;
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

  async save(): Promise<void> {
    this.dirty = true;
    if (this.writing) return this.writing;
    this.writing = (async () => {
      while (this.dirty) {
        this.dirty = false;
        const dir = this.path.slice(0, this.path.lastIndexOf('/'));
        if (dir) this.store.mkdirp(dir);
        await this.store.writeText(this.path, JSON.stringify(this.value));
      }
    })().finally(() => {
      this.writing = null;
    });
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

export class MangaService {
  private readonly d: MangaServiceDeps;
  private lib: Promise<MangaHostLib> | null = null;
  private readonly sourcesById = new Map<string, Promise<MangaSource>>();
  private readonly rates = new Map<string, RateGroup>();
  /** The page a source last needed a browser for (manga.verify opens it). */
  private readonly browserUrl = new Map<string, { url: string; at: number }>();
  private bundledSync: Promise<number> | null = null;
  private readonly library: JsonFile<LibraryFile>;
  private readonly progress: JsonFile<ProgressFile>;
  private readonly history: JsonFile<ListFile<MangaHistoryEntry>>;
  private readonly updates: JsonFile<ListFile<MangaUpdateEntry>>;
  private readonly known: JsonFile<{ schemaVersion: 1; series: Record<MangaRef, string[]> }>;

  constructor(d: MangaServiceDeps) {
    this.d = d;
    this.library = new JsonFile(d.synced, LIBRARY, () => ({ schemaVersion: 1, categories: [], entries: {} }));
    this.progress = new JsonFile(d.synced, PROGRESS, () => ({ schemaVersion: 1, series: {} }));
    this.history = new JsonFile(d.synced, HISTORY, () => ({ schemaVersion: 1, entries: [] }));
    this.updates = new JsonFile(d.local, UPDATES, () => ({ schemaVersion: 1, entries: [] }));
    this.known = new JsonFile(d.local, KNOWN, () => ({ schemaVersion: 1, series: {} }));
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
      g = new RateGroup(() => this.d.now(), this.d.timer);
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
    return (await this.index()).map(({ file: _file, ...info }) => info);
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
          get: (url, headers, body) => (group ? group.fetch(url, () => this.d.get(url, headers, body)) : this.d.get(url, headers, body)),
          log: (level, message) => this.d.log(level, message),
          ...(this.d.sha256Hex ? { sha256Hex: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
          ...(this.d.cookie ? { cookie: (u: string, n: string) => this.d.cookie?.(u, n) ?? '' } : {}),
          ...(this.d.sleep ? { sleep: (ms: number) => this.d.sleep?.(ms) ?? Promise.resolve() } : {}),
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
      const fingerprint = this.d.sha256Hex ? this.d.sha256Hex(items.map(([f, c]) => `${f}\n${c}`).join('\n\u0000')) : `${items.length}:${items.reduce((n, [, c]) => n + c.length, 0)}`;
      const stored = await this.d.local.readText(BUNDLED).catch(() => null);
      if (stored && (JSON.parse(stored) as { fingerprint?: string }).fingerprint === fingerprint) return 0;
      let installed = 0;
      for (const [f, content] of items) {
        try {
          const ok = f.endsWith('.js') ? await this.add({ code: content }, { silent: true }) : await this.add({ aixBase64: content.trim() }, { silent: true });
          if (ok) installed++;
        } catch (err) {
          this.d.log('warn', `manga: bundled source ${f} not installed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      this.d.local.mkdirp('manga');
      await this.d.local.writeText(BUNDLED, JSON.stringify({ fingerprint, at: this.d.now(), files }));
      this.d.log('info', `manga: ${installed} bundled source(s) installed or updated`);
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
      if (!isMangaSourceError(err) || err.kind !== 'NEEDS_BROWSER') throw err;
      const url = err.url ?? (await this.siteOf(sourceId));
      if (url) this.browserUrl.set(sourceId, { url, at: this.d.now() });
      if (url && this.d.warmBrowser) {
        try {
          await this.d.warmBrowser(url);
          return await call();
        } catch (again) {
          if (!isMangaSourceError(again) || again.kind !== 'NEEDS_BROWSER') throw again;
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

  async list(args: { sourceId: string; listing?: string; query?: string; page?: number; filters?: MangaFilterValue[] }): Promise<MangaPageResult> {
    const sourceId = needString(args?.sourceId, 'sourceId');
    const src = await this.source(sourceId);
    const page = typeof args.page === 'number' && args.page >= 1 ? Math.floor(args.page) : 1;
    const filters = Array.isArray(args.filters) ? args.filters : [];
    return this.browse(sourceId, async () => {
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
    });
  }

  async details(sourceId: string, manga: unknown): Promise<MangaEntry & { inLibrary: boolean }> {
    const m = needEntry(manga);
    const src = await this.source(needString(sourceId, 'sourceId'));
    const d = await this.browse(sourceId, () => src.getMangaDetails(m));
    const lib = await this.library.get();
    const ref = mangaRef(sourceId, m.key);
    const entry = lib.entries[ref];
    if (entry) {
      // Keep the library's copy fresh (title/cover change on the site).
      Object.assign(entry, { title: d.title || entry.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.status ? { status: d.status } : {}), ...(d.viewer ? { viewer: d.viewer } : {}) });
      void this.library.save();
    }
    return { ...d, inLibrary: !!entry };
  }

  async chapters(sourceId: string, manga: unknown): Promise<MangaChapterWithState[]> {
    const m = needEntry(manga);
    const src = await this.source(needString(sourceId, 'sourceId'));
    const list = await this.browse(sourceId, () => src.getChapterList(m));
    const ref = mangaRef(sourceId, m.key);
    const prog = (await this.progress.get()).series[ref];
    await this.noteChapters(ref, list, false);
    return list.map((c) => {
      const p = prog?.chapters[c.key];
      return { ...c, read: p?.read === true, ...(p && !p.read && p.page > 0 ? { page: p.page } : {}) };
    });
  }

  async pages(sourceId: string, manga: unknown, chapter: unknown): Promise<MangaPage[]> {
    const c = needChapter(chapter);
    if (c.locked) throw new MangaError('This chapter is locked on the site', 'LOCKED');
    const src = await this.source(needString(sourceId, 'sourceId'));
    let pages: MangaPage[];
    let retried = false;
    try {
      pages = await src.getPageList(needEntry(manga), c);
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
        return src.getPageList(needEntry(manga), c);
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
    const u = needString(url, 'url');
    if (!/^https?:\/\//i.test(u)) throw new MangaError('Only http(s) images can be loaded');
    const src = await this.source(needString(sourceId, 'sourceId'));
    const box: { got: { base64: string; headers: Record<string, string> } | null } = { got: null };
    const r = await this.rate(sourceId).fetch(u, async () => {
      const res = await this.d.getBytes({ url: u, headers: { ...(src.info.imageHeaders ?? {}), ...(isObj(headers) ? headers : {}) } });
      box.got = res;
      return { status: res.status, url: res.url, headers: res.headers, text: '' };
    });
    const got = box.got;
    if (!got || r.status < 200 || r.status >= 300) throw new MangaError(`The image answered ${r.status}`, 'NETWORK');
    if (got.base64.length * 0.75 > MAX_IMAGE_BYTES) throw new MangaError('The image is too big', 'NETWORK');
    const type = (got.headers['content-type'] ?? 'image/jpeg').split(';')[0]!.trim();
    if (!/^image\//.test(type) && got.base64.length < 2000) throw new MangaError('The site sent a page instead of the image', 'NETWORK');
    return { dataUrl: `data:${/^image\//.test(type) ? type : 'image/jpeg'};base64,${got.base64}` };
  }

  // ---- library ----

  async libraryGet(): Promise<MangaLibrary> {
    const lib = await this.library.get();
    return { categories: [...lib.categories], entries: Object.values(lib.entries).sort((a, b) => (b.lastReadAt ?? b.addedAt) - (a.lastReadAt ?? a.addedAt)) };
  }

  async libraryAdd(sourceId: string, manga: unknown, categories?: string[]): Promise<MangaLibraryEntry> {
    const m = needEntry(manga);
    const sid = needString(sourceId, 'sourceId');
    const lib = await this.library.get();
    const ref = mangaRef(sid, m.key);
    const cats = this.cleanCategories(categories ?? lib.entries[ref]?.categories ?? []);
    this.addCategories(lib, cats);
    const entry: MangaLibraryEntry = {
      ...(lib.entries[ref] ?? { addedAt: this.d.now() }),
      sourceId: sid,
      key: m.key,
      title: m.title || lib.entries[ref]?.title || m.key,
      ...(m.cover ? { cover: m.cover } : {}),
      ...(m.url ? { url: m.url } : {}),
      ...(m.authors ? { authors: m.authors } : {}),
      ...(m.status ? { status: m.status } : {}),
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
    if (!lib.entries[ref]) return { removed: false };
    delete lib.entries[ref];
    await this.library.save();
    const known = await this.known.get();
    delete known.series[ref];
    void this.known.save();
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
    return out.slice(0, 50);
  }

  private addCategories(lib: LibraryFile, cats: string[]): void {
    for (const c of cats) if (!lib.categories.includes(c)) lib.categories.push(c);
  }

  // ---- progress / history ----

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
    void this.progress.save();
    const lib = await this.library.get();
    const entry = lib.entries[ref];
    if (entry) {
      entry.lastReadAt = now;
      await this.recount(ref, entry);
      void this.library.save();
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
      at: now,
    };
    hist.entries = [row, ...hist.entries.filter((h) => mangaRef(h.sourceId, h.key) !== ref)].slice(0, MAX_HISTORY);
    void this.history.save();
    return p;
  }

  async progressMark(sourceId: string, key: string, chapters: unknown, read: boolean): Promise<{ changed: number }> {
    const ref = mangaRef(needString(sourceId, 'sourceId'), needString(key, 'key'));
    const store = await this.progress.get();
    const series = (store.series[ref] ??= { chapters: {} });
    let changed = 0;
    for (const raw of Array.isArray(chapters) ? chapters : []) {
      const c = needChapter(raw);
      const p = series.chapters[c.key];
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
    }
    return { changed };
  }

  private async recount(ref: MangaRef, entry: MangaLibraryEntry): Promise<void> {
    const keys = (await this.known.get()).series[ref];
    if (!keys) return;
    const prog = (await this.progress.get()).series[ref];
    entry.chapterCount = keys.length;
    entry.unread = keys.filter((k) => prog?.chapters[k]?.read !== true).length;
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
    return (await this.updates.get()).entries.slice(0, n);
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
    known.series[ref] = list.map((c) => c.key);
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
        void this.updates.save();
        found = fresh.length;
      }
    }
    const dates = list.map((c) => c.date).filter((x): x is number => typeof x === 'number');
    if (dates.length) entry.latestChapterAt = Math.max(...dates);
    await this.recount(ref, entry);
    void this.known.save();
    void this.library.save();
    return found;
  }

  async checkUpdates(): Promise<{ checked: number; newChapters: number; failed: number }> {
    const lib = await this.library.get();
    const queue = Object.values(lib.entries);
    let checked = 0;
    let newChapters = 0;
    let failed = 0;
    const worker = async (): Promise<void> => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        try {
          const src = await this.source(e.sourceId);
          const list = await this.browse(e.sourceId, () => src.getChapterList({ key: e.key, title: e.title }));
          newChapters += await this.noteChapters(mangaRef(e.sourceId, e.key), list, true);
          checked++;
        } catch (err) {
          failed++;
          this.d.log('warn', `manga: update check failed for ${e.title}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: UPDATE_CONCURRENCY }, worker));
    return { checked, newChapters, failed };
  }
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
