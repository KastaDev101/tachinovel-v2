/**
 * The app side of the home server ("vault", CONTRACT.md in tachinovel-private/homeserver): personal flavor only, in its
 * own lazy bundle (www/core/lib/vault-host.js) so core.js doesn't grow; core.ts loads it only once this iPhone is paired
 * (a small local file says so) or Settings › Home Server opens.
 *
 *   sync      on launch, 5 s after a library or progress change, every 15 min while the app is on screen:
 *             health → library (manga + web novels; ERO saved list only with 18+, the owner's switch and the `ero` grant)
 *             → progress both ways (newest updatedAt wins) → inventory (what is on this phone) → uploads → the phone's
 *             pull queue → "keep next N" for favorites
 *   read      a manga chapter / novel chapter the server has opens from the server first (2.5 s, then the site); a
 *             page image that fails on the server comes from the site (same page index); never blocks the UI
 *   upload    chapters downloaded on this phone the server lacks (POST /v1/have), Wi-Fi only unless "on cellular",
 *             never in Low Power / Low Data Mode (charging isn't readable by the core yet)
 *   pull      the server's queue for this phone (sent from the PC): one pack per chapter, stored into the normal manga /
 *             novel downloads (badges, offline reading, Storage and backups see them like any download), then acked
 */
import { type VaultClientDeps, VaultClient, VaultError, vaultErrorText } from './client.ts';
import { cleanVaultSettings, DEFAULT_VAULT_SETTINGS, eroAllowed, type NetState, SETTINGS_FILE, transferAllowed, type VaultSettings } from './settings.ts';
import { fetchPack, uploadItem, type UploadFile, type VaultKind, type VaultScope } from './transfer.ts';
import { base64Encode, utf8Decode, utf8Encode } from './bytes.ts';
import { seg } from './url.ts';

export const SYNC_FILE = 'vault/sync.json';
export const SYNC_EVERY_MS = 15 * 60_000;
export const CHANGE_DEBOUNCE_MS = 5_000;
export const LAUNCH_DELAY_MS = 3_000;
export const SERIES_TTL_MS = 60_000;
export const SERIES_MISSING_TTL_MS = 5 * 60_000;
const BATCH = 500;
/** A time (ms) as the server stores it: ISO-8601 UTC text. */
export function isoTime(ms: number): string {
  return new Date(Math.max(0, Math.floor(ms))).toISOString();
}

/** A server updatedAt back to ms: ISO text (what every client sends), or ms as a number / digits (older rows). */
export function timeOf(v: unknown): number {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return NaN;
  if (/^\d{1,16}$/.test(v)) return Number(v);
  return /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN;
}

/** A chapter asked for (POST /v1/want) isn't asked again sooner than this. */
export const WANT_AGAIN_MS = 6 * 60 * 60_000;

// ---- what the app gives the vault (core.ts wires these to the manga service, v1's novel services, galleries) ----

export interface VaultMangaEntry {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  categories: string[];
  addedAt: number;
}

export interface VaultChapterProgress {
  page: number;
  pages?: number;
  read: boolean;
  at: number;
}

export interface VaultMangaDownload {
  sourceId: string;
  key: string;
  chapterKey: string;
  /** The chapter's folder (GalleryDownloads/mg-…) and its page file names in reading order. */
  id: string;
  names: string[];
  bytes: number;
}

export interface VaultMangaDeps {
  library(): Promise<{ entries: VaultMangaEntry[]; categories: string[] }>;
  /** The source is 18+ (contentRating adult): its series are scope `ero`. */
  adult(sourceId: string): Promise<boolean>;
  /** Every series' chapter progress (chapter key → progress). */
  progress(): Promise<{ sourceId: string; key: string; chapters: Record<string, VaultChapterProgress> }[]>;
  /** Apply a newer remote position; false when the phone's is as new or newer. */
  applyProgress(sourceId: string, key: string, chapterKey: string, p: VaultChapterProgress): Promise<boolean>;
  downloads(): Promise<VaultMangaDownload[]>;
  /** A saved page's bytes (base64), or null when gone. */
  readFile(id: string, name: string): string | null;
  /** Store a whole chapter as a finished download (files in reading order). */
  adopt(a: { sourceId: string; manga: { key: string; title: string; cover?: string }; chapter: { key: string; title?: string; number?: number }; files: { name: string; base64: string }[] }): Promise<boolean>;
  /** Queue chapters into the normal (site) downloads. */
  queueSite(sourceId: string, manga: { key: string; title: string; cover?: string }, chapters: { key: string; title?: string; number?: number }[]): Promise<number>;
  /** The site's chapter list with read marks (newest first), for series the server doesn't have. */
  chapters(sourceId: string, manga: { key: string; title: string }): Promise<{ key: string; title?: string; number?: number; read: boolean; locked?: boolean; downloaded?: boolean }[]>;
}

export interface VaultNovelEntry {
  key: string;
  name: string;
  cover?: string;
  categoryIds: string[];
  addedAt: number;
}

export interface VaultNovelDeps {
  library(): Promise<VaultNovelEntry[]>;
  progress(key: string): Promise<{ chapterPath: string; chapterName?: string; position: { percent: number; paragraph: number; offset?: number }; read: boolean; at: number } | null>;
  applyProgress(key: string, p: { chapterPath: string; position: { percent: number; paragraph: number; offset?: number }; read: boolean; at: number }): Promise<boolean>;
  /** Downloaded chapter paths of a library novel. */
  downloaded(key: string): Promise<string[]>;
  read(key: string, chapterPath: string): Promise<string | null>;
  /** Hand pulled HTML to the normal novel download queue; resolves once stored (true) or not (false). */
  store(key: string, items: { chapterPath: string; html: string }[]): Promise<string[]>;
  /** False while the library runs on empty defaults (its iCloud file couldn't be read yet): the library is not pushed then. */
  ready?(): boolean;
  /** Category id → name, so a novel in the favorites category counts as a favorite. */
  categoryNames?(): Record<string, string>;
}

export interface VaultAnimeEntry {
  sourceId: string;
  key: string;
  /** Every season key the entry stands for (its own key first, then folded seasons); each is its own series on the server. */
  keys?: string[];
  title: string;
  cover?: string;
  /** The series' list (category) name. */
  list?: string;
  addedAt: number;
}

export interface VaultAnimeDeps {
  library(): Promise<VaultAnimeEntry[]>;
  /** One title's adult flag (per season key, never per source); undefined = not known yet (left out of the push). */
  adult(sourceId: string, key: string, lookup: boolean): Promise<boolean | undefined>;
}

export interface VaultEroDeps {
  saved(): Promise<{ sourceId: string; id: string; title?: string; cover?: string; at: number }[]>;
}

export interface VaultServiceDeps extends Omit<VaultClientDeps, 'store'> {
  store: VaultClientDeps['store'];
  timers: { set(ms: number, cb: () => void): number; clear(id: number): void };
  power(): Promise<NetState>;
  inForeground(): boolean;
  manga: VaultMangaDeps | null;
  novels: VaultNovelDeps | null;
  ero: VaultEroDeps | null;
  /** Anime library (pushed so the server keeps saved series too); absent on builds without anime. */
  anime?: VaultAnimeDeps | null;
  /** Status changes for the settings screen ("vault.status"). */
  emit(payload: VaultStatus): void;
  deviceName: string;
  /** Native SHA-256 of base64 bytes (CryptoKit); absent on older app builds (then hashed in JS, much slower). */
  hashBase64?: (base64: string) => string;
}

export interface VaultActivity {
  kind: 'upload' | 'pull';
  done: number;
  total: number;
}

export interface VaultStatus {
  paired: boolean;
  server: string;
  scopes: string[];
  reachable: boolean | null;
  freeBytes?: number;
  capBytes?: number;
  version?: string;
  lastSyncAt?: number;
  lastError: string | null;
  settings: VaultSettings;
  activity: VaultActivity | null;
  /** This app build can upload (native binary bodies); else uploads wait for the next app build. */
  canUpload: boolean;
  eroAllowed: boolean;
  /** Why uploads and pulls wait right now ('' = they may run). */
  transferWait: string;
  counts: { uploaded: number; pulled: number };
}

interface SyncFile {
  version: 1;
  lastSyncAt?: number;
  /** Progress newer than this was not pushed yet (per scope). */
  pushedAt?: Record<string, number>;
  /** The server's clock of the last progress pull (per scope). */
  pulledAt?: Record<string, number>;
  lastError?: string | null;
  uploaded?: number;
  pulled?: number;
  /** Items the server said it has (ref\u0001item): never asked again. */
  have?: string[];
  /** Items asked for with POST /v1/want (ref\u0001item → when): asked again after WANT_AGAIN_MS. */
  wanted?: Record<string, number>;
}

interface SeriesItem {
  item: string;
  name?: string;
  number?: number;
  onServer: boolean;
  locked?: boolean;
  failed?: boolean;
}

interface SeriesInfo {
  at: number;
  missing: boolean;
  title?: string;
  cover?: string;
  items: Map<string, SeriesItem>;
}

export const mangaVaultRef = (sourceId: string, key: string): string => `${sourceId}:${key}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The page variant the server sends back: absolute URLs on its own origin only. */
export interface VaultPage {
  index: number;
  url: string;
  headers: Record<string, string>;
  width?: number;
  height?: number;
}

export class VaultService {
  readonly client: VaultClient;
  private readonly d: VaultServiceDeps;
  private settingsValue: VaultSettings | null = null;
  private sync: SyncFile | null = null;
  private readonly series = new Map<string, SeriesInfo>();
  private readonly seriesLoading = new Map<string, Promise<SeriesInfo | null>>();
  /** Vault page URL → where it came from (a failed image falls back to the site's page at the same index). */
  private readonly pageOrigin = new Map<string, { sourceId: string; key: string; chapterKey: string; index: number }>();
  /** Novel chapters fetched from a pack, waiting for the novel download queue to take them (ref\u0001path → html). */
  private readonly novelPrefill = new Map<string, string>();
  private running: Promise<void> | null = null;
  private rerun = false;
  private timer: number | null = null;
  private changeTimer: number | null = null;
  private changeDue = 0;
  private health: { reachable: boolean | null; freeBytes?: number; capBytes?: number; version?: string } = { reachable: null };
  private activity: VaultActivity | null = null;
  private transferWait = '';

  constructor(d: VaultServiceDeps) {
    this.d = d;
    this.client = new VaultClient(d);
  }

  // ---- settings and state ----

  async settings(patch?: unknown): Promise<VaultSettings> {
    if (!this.settingsValue) {
      const t = await this.d.store.read(SETTINGS_FILE).catch(() => null);
      let v: unknown;
      try {
        v = t ? JSON.parse(t) : null;
      } catch {
        v = null;
      }
      this.settingsValue = cleanVaultSettings(v, DEFAULT_VAULT_SETTINGS);
    }
    if (patch !== undefined && isObj(patch)) {
      const before = this.settingsValue;
      this.settingsValue = cleanVaultSettings(patch, before);
      await this.d.store.write(SETTINGS_FILE, JSON.stringify(this.settingsValue));
      // A switch that lets more through (uploads on, cellular on, more kept, ERO on): act on it now.
      const s = this.settingsValue;
      if ((s.upload && !before.upload) || (s.cellular && !before.cellular) || s.keepNext > before.keepNext || s.favorites !== before.favorites || (s.ero && !before.ero) || (s.adult && !before.adult)) this.changed(0);
      else this.publish();
    }
    return this.settingsValue;
  }

  private async syncState(): Promise<SyncFile> {
    if (this.sync) return this.sync;
    const t = await this.d.store.read(SYNC_FILE).catch(() => null);
    let v: SyncFile = { version: 1 };
    try {
      const o = t ? (JSON.parse(t) as SyncFile) : null;
      if (o && o.version === 1) v = o;
    } catch {
      v = { version: 1 };
    }
    this.sync = v;
    return v;
  }

  private async saveSync(): Promise<void> {
    if (this.sync) await this.d.store.write(SYNC_FILE, JSON.stringify(this.sync)).catch(() => undefined);
  }

  async status(): Promise<VaultStatus> {
    await this.client.load();
    const s = await this.settings();
    const f = await this.syncState();
    return {
      paired: this.client.paired,
      server: this.client.label,
      scopes: this.client.paired ? (['main', 'ero'] as const).filter((x) => this.client.hasScope(x)) : [],
      reachable: this.client.paired ? this.health.reachable : null,
      ...(this.health.freeBytes !== undefined ? { freeBytes: this.health.freeBytes } : {}),
      ...(this.health.capBytes !== undefined ? { capBytes: this.health.capBytes } : {}),
      ...(this.health.version ? { version: this.health.version } : {}),
      ...(f.lastSyncAt ? { lastSyncAt: f.lastSyncAt } : {}),
      lastError: f.lastError ?? null,
      settings: s,
      activity: this.activity,
      canUpload: this.client.binaryBodies,
      eroAllowed: eroAllowed(s, this.client.hasScope('ero')),
      transferWait: this.transferWait || (s.upload && !this.client.binaryBodies ? 'uploads need the next app build' : ''),
      counts: { uploaded: f.uploaded ?? 0, pulled: f.pulled ?? 0 },
    };
  }

  private publish(): void {
    void this.status()
      .then((st) => this.d.emit(st))
      .catch(() => undefined);
  }

  // ---- pairing ----

  async pair(url: string, code: string): Promise<VaultStatus> {
    await this.client.pair(url, code, this.d.deviceName);
    this.sync = { version: 1 };
    await this.saveSync();
    this.series.clear();
    this.changed(0);
    return this.status();
  }

  async unpair(): Promise<VaultStatus> {
    this.client.unpair();
    this.stop();
    this.sync = { version: 1 };
    this.d.store.remove(SYNC_FILE);
    this.series.clear();
    this.pageOrigin.clear();
    this.health = { reachable: null };
    const st = await this.status();
    this.d.emit(st);
    return st;
  }

  // ---- scheduling ----

  /** At launch: the first sync soon, then every 15 min while on screen. */
  start(): void {
    this.schedule(LAUNCH_DELAY_MS);
  }

  /** The app came back on screen. */
  foreground(): void {
    this.schedule(0);
  }

  stop(): void {
    if (this.timer !== null) this.d.timers.clear(this.timer);
    if (this.changeTimer !== null) this.d.timers.clear(this.changeTimer);
    this.timer = null;
    this.changeTimer = null;
  }

  /**
   * The library or progress changed: a sync within `ms` (a call never pushes an earlier pending sync later, so steady
   * reading still syncs every `ms`).
   */
  changed(ms = CHANGE_DEBOUNCE_MS): void {
    if (!this.client.paired) return;
    const due = this.d.now() + ms;
    if (this.changeTimer !== null) {
      if (this.changeDue <= due) return;
      this.d.timers.clear(this.changeTimer);
    }
    this.changeDue = due;
    this.changeTimer = this.d.timers.set(ms, () => {
      this.changeTimer = null;
      void this.syncNow();
    });
  }

  private schedule(ms: number): void {
    if (this.timer !== null) this.d.timers.clear(this.timer);
    this.timer = this.d.timers.set(ms, () => {
      this.timer = null;
      void this.syncNow().finally(() => {
        if (this.client.paired && this.d.inForeground()) this.schedule(SYNC_EVERY_MS);
      });
    });
  }

  /** One full sync round (single flight; a request during a round runs one more round after it). */
  syncNow(): Promise<void> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.rerun = false;
        await this.round();
      } while (this.rerun);
    })().finally(() => {
      this.running = null;
      this.publish();
    });
    return this.running;
  }

  private async round(): Promise<void> {
    await this.client.load();
    if (!this.client.paired) return;
    const f = await this.syncState();
    const steps: [string, () => Promise<void>][] = [
      ['health', () => this.checkHealth()],
      ['library', () => this.pushLibrary()],
      ['progress', () => this.syncProgress()],
      ['inventory', () => this.pushInventory()],
      ['upload', () => this.uploads()],
      ['pull', () => this.pullQueue()],
      ['keep', () => this.keepNext()],
    ];
    let error: string | null = null;
    for (const [name, step] of steps) {
      try {
        await step();
      } catch (err) {
        error ??= vaultErrorText(err);
        this.d.log('warn', `vault: ${name} failed: ${vaultErrorText(err)}`);
        // Not reachable or not allowed: the rest would fail the same way.
        if (err instanceof VaultError && (err.code === 'UNREACHABLE' || err.code === 'TIMEOUT' || err.code === 'UNAUTHORIZED' || err.code === 'NOT_PAIRED')) break;
      }
    }
    f.lastSyncAt = this.d.now();
    f.lastError = error;
    await this.saveSync();
  }

  private async checkHealth(): Promise<void> {
    try {
      const h = await this.client.call<{ ok?: unknown; version?: unknown; freeBytes?: unknown; capBytes?: unknown; scopes?: unknown }>('GET', '/v1/health');
      this.health = {
        reachable: true,
        ...(typeof h?.freeBytes === 'number' ? { freeBytes: h.freeBytes } : {}),
        ...(typeof h?.capBytes === 'number' ? { capBytes: h.capBytes } : {}),
        ...(typeof h?.version === 'string' ? { version: h.version } : {}),
      };
      if (Array.isArray(h?.scopes)) this.client.setScopes(h.scopes.filter((s): s is string => typeof s === 'string'));
      else await this.probeEro();
    } catch (err) {
      this.health = { reachable: false };
      throw err;
    }
  }

  /**
   * The server grants `ero` on its dashboard and doesn't say so in /v1/health: while the owner wants ERO backed up,
   * ask with the cheapest ERO call (progress newer than any time: an empty list, or 403 FORBIDDEN_SCOPE).
   */
  private async probeEro(): Promise<void> {
    const s = await this.settings();
    if (!s.adult || !s.ero) return;
    const has = this.client.hasScope('ero');
    const scopes = (on: boolean): string[] => ['main', ...(on ? ['ero'] : [])];
    try {
      await this.client.call('GET', '/v1/progress', { query: { scope: 'ero', since: '9999999999999' } });
      if (!has) this.client.setScopes(scopes(true));
    } catch (err) {
      if (err instanceof VaultError && err.code === 'FORBIDDEN_SCOPE') {
        if (has) this.client.setScopes(scopes(false));
        return;
      }
      throw err;
    }
  }

  /** Scopes this round may touch. */
  private async scopes(): Promise<VaultScope[]> {
    return eroAllowed(await this.settings(), this.client.hasScope('ero')) ? ['main', 'ero'] : ['main'];
  }

  private async mangaScope(sourceId: string, cache: Map<string, VaultScope>): Promise<VaultScope> {
    let s = cache.get(sourceId);
    if (!s) {
      s = (await this.d.manga?.adult(sourceId).catch(() => false)) ? 'ero' : 'main';
      cache.set(sourceId, s);
    }
    return s;
  }

  // ---- library ----

  private async pushLibrary(): Promise<void> {
    let scopes = await this.scopes();
    // Each PUT replaces the whole scope: a missing or still-loading store would send a short list and the server would
    // drop those series' downloads. `main` goes only when every store it holds has really loaded.
    if (scopes.includes('main') && (!this.d.manga || !this.d.novels || this.d.novels.ready?.() === false)) {
      this.d.log('info', 'vault: library push skipped (a library is not loaded yet)');
      scopes = scopes.filter((x) => x !== 'main');
    }
    if (scopes.includes('ero') && !this.d.ero) scopes = scopes.filter((x) => x !== 'ero');
    if (!scopes.length) return;
    const fav = (await this.settings()).favorites;
    const isFav = (name: string | undefined): boolean => !!fav && !!name && name.trim().toLowerCase() === fav.trim().toLowerCase();
    const out: Record<VaultScope, unknown[]> = { main: [], ero: [] };
    const sc = new Map<string, VaultScope>();
    if (this.d.manga) {
      for (const e of (await this.d.manga.library()).entries) {
        out[await this.mangaScope(e.sourceId, sc)].push({ ref: mangaVaultRef(e.sourceId, e.key), kind: 'manga', title: e.title, ...(e.cover && !e.cover.startsWith('data:') ? { cover: e.cover } : {}), favorite: !!fav && e.categories.includes(fav), categories: e.categories, addedAt: e.addedAt });
      }
    }
    if (this.d.novels) {
      const names = this.d.novels.categoryNames?.() ?? {};
      for (const n of await this.d.novels.library()) {
        out.main.push({ ref: n.key, kind: 'novel', title: n.name, ...(n.cover && /^https?:/.test(n.cover) ? { cover: n.cover } : {}), favorite: n.categoryIds.some((id) => isFav(names[id])), categories: n.categoryIds, addedAt: n.addedAt });
      }
    }
    if (this.d.anime) {
      // Scope per title: a season whose adult flag isn't known yet is left out (never guessed into `main`) and asked
      // again next push, as the server keeps a series in the scope of its first push. Lookups are capped per push.
      let lookups = 0;
      let unknown = 0;
      for (const a of await this.d.anime.library()) {
        for (const key of [...new Set(a.keys?.length ? a.keys : [a.key])]) {
          let adult = await this.d.anime.adult(a.sourceId, key, false).catch(() => undefined);
          if (adult === undefined && lookups < 12) {
            lookups++;
            adult = await this.d.anime.adult(a.sourceId, key, true).catch(() => undefined);
          }
          if (adult === undefined) {
            unknown++;
            continue;
          }
          out[adult ? 'ero' : 'main'].push({ ref: mangaVaultRef(a.sourceId, key), kind: 'anime', title: a.title, ...(a.cover && /^https?:/.test(a.cover) ? { cover: a.cover } : {}), favorite: isFav(a.list), categories: a.list ? [a.list] : [], addedAt: a.addedAt });
        }
      }
      if (unknown) this.d.log('info', `vault: ${unknown} anime season(s) left out of the push until their adult flag is known`);
    }
    if (this.d.ero && scopes.includes('ero')) {
      for (const p of await this.d.ero.saved()) out.ero.push({ ref: `${p.sourceId}:post:${p.id}`, kind: 'gallery', title: p.title ?? '', ...(p.cover && /^https?:/.test(p.cover) ? { cover: p.cover } : {}), favorite: false, categories: [], addedAt: p.at });
    }
    for (const scope of scopes) await this.client.call('PUT', '/v1/library', { json: { scope, series: out[scope] } });
  }

  // ---- progress ----

  private async syncProgress(): Promise<void> {
    const f = await this.syncState();
    const scopes = await this.scopes();
    const pushed = (f.pushedAt ??= {});
    const pulled = (f.pulledAt ??= {});
    const sc = new Map<string, VaultScope>();
    // updatedAt goes out as ISO-8601 UTC: the server keeps it as text and compares text (CONTRACT.md "Changes").
    const items: Record<VaultScope, { ref: string; item: string; kind: VaultKind; position: unknown; updatedAt: string }[]> = { main: [], ero: [] };
    const newest: Record<VaultScope, number> = { main: pushed.main ?? 0, ero: pushed.ero ?? 0 };
    if (this.d.manga) {
      for (const s of await this.d.manga.progress()) {
        const scope = await this.mangaScope(s.sourceId, sc);
        if (!scopes.includes(scope)) continue;
        for (const [chapterKey, p] of Object.entries(s.chapters)) {
          if (p.at <= (pushed[scope] ?? 0)) continue;
          items[scope].push({ ref: mangaVaultRef(s.sourceId, s.key), item: chapterKey, kind: 'manga', position: { page: p.page, ...(p.pages ? { pages: p.pages, ratio: p.pages > 1 ? Math.min(1, p.page / (p.pages - 1)) : 1 } : {}), read: p.read, done: p.read }, updatedAt: isoTime(p.at) });
          newest[scope] = Math.max(newest[scope], p.at);
        }
      }
    }
    if (this.d.novels) {
      for (const n of await this.d.novels.library()) {
        const p = await this.d.novels.progress(n.key).catch(() => null);
        if (!p || p.at <= (pushed.main ?? 0)) continue;
        items.main.push({ ref: n.key, item: p.chapterPath, kind: 'novel', position: { ...p.position, ratio: Math.min(1, Math.max(0, p.position.percent)), read: p.read, done: p.read }, updatedAt: isoTime(p.at) });
        newest.main = Math.max(newest.main, p.at);
      }
    }
    for (const scope of scopes) {
      const list = items[scope];
      for (let i = 0; i < list.length; i += BATCH) await this.client.call('PUT', '/v1/progress', { json: { scope, items: list.slice(i, i + BATCH) } });
      pushed[scope] = newest[scope];
      // Pull what changed elsewhere (the PC reader, another device).
      // The server compares `since` with the updatedAt texts as text: ISO-8601 UTC on both sides.
      const r = await this.client.call<unknown>('GET', '/v1/progress', { query: { scope, ...(pulled[scope] ? { since: isoTime(pulled[scope]) } : {}) } });
      const rows = Array.isArray(r) ? r : isObj(r) && Array.isArray(r.items) ? r.items : [];
      let max = pulled[scope] ?? 0;
      for (const x of rows) {
        if (!isObj(x) || typeof x.ref !== 'string' || (typeof x.item !== 'string' && typeof x.item !== 'number') || !isObj(x.position)) continue;
        const at = timeOf(x.updatedAt);
        if (!Number.isFinite(at) || at <= 0) continue;
        max = Math.max(max, at);
        await this.applyRemote(x.ref, String(x.item), x.kind, x.position, at).catch((err: unknown) => this.d.log('warn', `vault: progress not applied: ${vaultErrorText(err)}`));
      }
      pulled[scope] = max;
    }
    await this.saveSync();
  }

  private async applyRemote(ref: string, item: string, kind: unknown, pos: Record<string, unknown>, at: number): Promise<void> {
    const i = ref.indexOf(':');
    if (i <= 0) return;
    const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
    // The PC reader writes {ratio, done, by:"pc"} (contract Changes 2026-12-17); the phone writes page/percent and ratio.
    const ratio = typeof pos.ratio === 'number' && Number.isFinite(pos.ratio) ? Math.min(1, Math.max(0, pos.ratio)) : null;
    const read = pos.read === true || pos.done === true;
    const sourceId = ref.slice(0, i);
    const key = ref.slice(i + 1);
    // GET /v1/progress carries no kind (server api.mjs getProgress), and the PC writes no page: a ref the phone knows
    // as a manga series (library or progress) is manga, anything else a novel.
    const knownManga = async (): Promise<boolean> => {
      if (!this.d.manga) return false;
      const lib = await this.d.manga.library();
      if (lib.entries.some((e) => e.sourceId === sourceId && e.key === key)) return true;
      return (await this.d.manga.progress()).some((s) => s.sourceId === sourceId && s.key === key);
    };
    const isManga = kind === 'manga' || (kind === undefined && (typeof pos.page === 'number' || (await knownManga())));
    if (isManga && this.d.manga) {
      let pages = Math.floor(num(pos.pages));
      let page = Math.floor(num(pos.page));
      if (typeof pos.page !== 'number' && ratio !== null) {
        if (!pages) pages = (await this.d.manga.progress()).find((s) => s.sourceId === sourceId && s.key === key)?.chapters[item]?.pages ?? 0;
        page = pages > 1 ? Math.round(ratio * (pages - 1)) : 0;
      }
      await this.d.manga.applyProgress(sourceId, key, item, { page, ...(pages ? { pages } : {}), read, at });
    } else if ((kind === 'novel' || kind === undefined) && this.d.novels) {
      const percent = typeof pos.percent === 'number' ? Math.min(1, num(pos.percent)) : (ratio ?? 0);
      await this.d.novels.applyProgress(ref, { chapterPath: item, position: { percent, paragraph: Math.floor(num(pos.paragraph)), ...(typeof pos.offset === 'number' ? { offset: pos.offset } : {}) }, read, at });
    }
  }

  // ---- inventory ----

  private async pushInventory(): Promise<void> {
    const scopes = await this.scopes();
    const items: Record<VaultScope, { ref: string; item: string; bytes: number }[]> = { main: [], ero: [] };
    const sc = new Map<string, VaultScope>();
    if (this.d.manga) for (const x of await this.d.manga.downloads()) items[await this.mangaScope(x.sourceId, sc)].push({ ref: mangaVaultRef(x.sourceId, x.key), item: x.chapterKey, bytes: x.bytes });
    if (this.d.novels) for (const n of await this.d.novels.library()) for (const p of await this.d.novels.downloaded(n.key)) items.main.push({ ref: n.key, item: p, bytes: 0 });
    for (const scope of scopes) await this.client.call('PUT', '/v1/inventory', { json: { scope, items: items[scope] } });
  }

  // ---- uploads ----

  private async allowed(): Promise<boolean> {
    const s = await this.settings();
    const net: NetState = await this.d.power().catch(() => ({}));
    const ok = transferAllowed(s, net);
    this.transferWait = ok.ok ? '' : (ok.why ?? '');
    return ok.ok;
  }

  private async uploads(): Promise<void> {
    if (!(await this.settings()).upload) return;
    if (!this.client.binaryBodies) return; // status() says why
    if (!(await this.allowed())) return;
    const f = await this.syncState();
    const have = new Set(f.have ?? []);
    const scopes = await this.scopes();
    type Job = { scope: VaultScope; kind: VaultKind; ref: string; item: string; files: () => Promise<UploadFile[]> };
    const jobs: Job[] = [];
    const sc = new Map<string, VaultScope>();
    if (this.d.manga) {
      const m = this.d.manga;
      for (const x of await m.downloads()) {
        const scope = await this.mangaScope(x.sourceId, sc);
        const ref = mangaVaultRef(x.sourceId, x.key);
        if (!scopes.includes(scope) || have.has(`${ref}\u0001${x.chapterKey}`)) continue;
        jobs.push({ scope, kind: 'manga', ref, item: x.chapterKey, files: () => Promise.resolve(x.names.map((name) => ({ name, readBase64: () => m.readFile(x.id, name) }))) });
      }
    }
    if (this.d.novels && scopes.includes('main')) {
      const nv = this.d.novels;
      for (const n of await nv.library()) {
        for (const path of await nv.downloaded(n.key)) {
          if (have.has(`${n.key}\u0001${path}`)) continue;
          jobs.push({ scope: 'main', kind: 'novel', ref: n.key, item: path, files: async () => { const html = await nv.read(n.key, path); return [{ name: 'chapter.html', readBase64: () => (html === null ? null : base64Encode(utf8Encode(html))) }]; } });
        }
      }
    }
    if (!jobs.length) return;
    // Which of them the server lacks (it answers {missing:[{ref,item}]}).
    const lacking = new Set<string>();
    for (const scope of scopes) {
      const mine = jobs.filter((j) => j.scope === scope);
      for (let i = 0; i < mine.length; i += BATCH) {
        const r = await this.client.call<unknown>('POST', '/v1/have', { json: { scope, items: mine.slice(i, i + BATCH).map((j) => ({ ref: j.ref, item: j.item })) } });
        const missing = isObj(r) && Array.isArray(r.missing) ? r.missing : Array.isArray(r) ? r : [];
        for (const x of missing) if (isObj(x) && typeof x.ref === 'string' && typeof x.item === 'string') lacking.add(`${x.ref}\u0001${x.item}`);
      }
    }
    for (const j of jobs) if (!lacking.has(`${j.ref}\u0001${j.item}`)) have.add(`${j.ref}\u0001${j.item}`);
    const todo = jobs.filter((j) => lacking.has(`${j.ref}\u0001${j.item}`));
    this.activity = { kind: 'upload', done: 0, total: todo.length };
    this.publish();
    try {
      for (const j of todo) {
        if (!(await this.allowed())) break;
        const r = await uploadItem(this.client, j.scope, j.kind, j.ref, j.item, await j.files(), () => false, this.d.hashBase64);
        if (r.files > 0 && !r.incomplete) {
          have.add(`${j.ref}\u0001${j.item}`);
          f.uploaded = (f.uploaded ?? 0) + 1;
        }
        this.activity.done++;
        this.publish();
      }
    } finally {
      this.activity = null;
      f.have = [...have].slice(-50_000);
      await this.saveSync();
    }
  }

  // ---- the phone's pull queue ----

  private async pullQueue(): Promise<void> {
    if (!(await this.allowed())) return;
    const f = await this.syncState();
    for (const scope of await this.scopes()) {
      const r = await this.client.call<unknown>('GET', '/v1/phone/queue', { query: { scope } });
      // [{id, ref, kind, items:[item], bytes}]: one row per item, ids are numbers on the server.
      const rows = (Array.isArray(r) ? r : isObj(r) && Array.isArray(r.queue) ? r.queue : []).filter(
        (x): x is { id: string | number; ref: string; kind: string; items: unknown[] } => isObj(x) && (typeof x.id === 'string' || typeof x.id === 'number') && typeof x.ref === 'string' && typeof x.kind === 'string' && Array.isArray(x.items),
      );
      if (!rows.length) continue;
      const total = rows.reduce((n, x) => n + x.items.length, 0);
      this.activity = { kind: 'pull', done: 0, total };
      this.publish();
      const acked: (string | number)[] = [];
      try {
        for (const row of rows) {
          if (!(await this.allowed())) break;
          const items = row.items.map((x) => (typeof x === 'number' ? String(x) : x)).filter((x): x is string => typeof x === 'string' && x.length > 0);
          const stored = row.kind === 'manga' ? await this.pullManga(scope, row.ref, items) : row.kind === 'novel' ? await this.pullNovel(scope, row.ref, items) : 0;
          this.activity.done += items.length;
          f.pulled = (f.pulled ?? 0) + stored;
          this.publish();
          if (stored === items.length) acked.push(row.id);
        }
      } finally {
        this.activity = null;
        if (acked.length) await this.client.call('POST', '/v1/phone/queue/ack', { json: { ids: acked } }).catch((err: unknown) => this.d.log('warn', `vault: ack failed: ${vaultErrorText(err)}`));
        await this.saveSync();
      }
    }
  }

  /** Whole chapters from packs into Manhwa › Downloads. Returns how many are on the phone now. */
  private async pullManga(scope: VaultScope, ref: string, items: string[]): Promise<number> {
    const m = this.d.manga;
    const i = ref.indexOf(':');
    if (!m || i <= 0) return 0;
    const sourceId = ref.slice(0, i);
    const key = ref.slice(i + 1);
    const info = await this.seriesInfo(ref, false);
    const lib = (await m.library()).entries.find((e) => e.sourceId === sourceId && e.key === key);
    const manga = { key, title: lib?.title ?? info?.title ?? key, ...((lib?.cover ?? info?.cover) ? { cover: (lib?.cover ?? info?.cover) as string } : {}) };
    const onPhone = new Set((await m.downloads()).filter((x) => x.sourceId === sourceId && x.key === key).map((x) => x.chapterKey));
    let n = 0;
    for (const item of items) {
      if (onPhone.has(item)) {
        n++;
        continue;
      }
      try {
        const pack = await fetchPack(this.client, scope, 'manga', ref, [item], () => this.d.now(), () => false, this.d.hashBase64);
        const files = pack.files.filter((x) => x.item === item).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        if (!files.length) continue;
        const meta = info?.items.get(item);
        const ok = await m.adopt({ sourceId, manga, chapter: { key: item, ...(meta?.name ? { title: meta.name } : {}), ...(meta?.number !== undefined ? { number: meta.number } : {}) }, files: files.map((x) => ({ name: x.name, base64: x.base64 })) });
        if (ok) n++;
        this.d.log('info', `vault: pulled a chapter (${files.length} files, ${Math.round(pack.bytes / 1024)} KB, parse ${pack.parseMs} ms)`);
      } catch (err) {
        this.d.log('warn', `vault: pull failed: ${vaultErrorText(err)}`);
      }
    }
    return n;
  }

  private async pullNovel(scope: VaultScope, ref: string, items: string[]): Promise<number> {
    const nv = this.d.novels;
    if (!nv) return 0;
    const onPhone = new Set(await nv.downloaded(ref).catch(() => [] as string[]));
    const got: { chapterPath: string; html: string }[] = [];
    let n = 0;
    for (const item of items) {
      if (onPhone.has(item)) {
        n++;
        continue;
      }
      try {
        const pack = await fetchPack(this.client, scope, 'novel', ref, [item], () => this.d.now(), () => false, this.d.hashBase64);
        const file = pack.files.find((x) => x.item === item && /\.html?$/i.test(x.name));
        if (file) got.push({ chapterPath: item, html: utf8Decode(file.data) });
      } catch (err) {
        this.d.log('warn', `vault: pull failed: ${vaultErrorText(err)}`);
      }
    }
    if (got.length) {
      for (const g of got) this.novelPrefill.set(`${ref}\u0001${g.chapterPath}`, g.html);
      try {
        n += (await nv.store(ref, got)).length;
      } finally {
        for (const g of got) this.novelPrefill.delete(`${ref}\u0001${g.chapterPath}`);
      }
    }
    return n;
  }

  // ---- keep next N on the phone for favorites ----

  private async keepNext(): Promise<void> {
    const s = await this.settings();
    const m = this.d.manga;
    if (!m || s.keepNext <= 0 || !s.favorites) return;
    const scopes = await this.scopes();
    const sc = new Map<string, VaultScope>();
    const lib = (await m.library()).entries.filter((e) => e.categories.includes(s.favorites));
    if (!lib.length) return;
    const progress = new Map((await m.progress()).map((p) => [mangaVaultRef(p.sourceId, p.key), p.chapters]));
    const saved = await m.downloads();
    const canPull = await this.allowed();
    for (const e of lib) {
      const scope = await this.mangaScope(e.sourceId, sc);
      if (!scopes.includes(scope)) continue;
      const ref = mangaVaultRef(e.sourceId, e.key);
      const read = progress.get(ref) ?? {};
      const onPhone = new Set(saved.filter((x) => x.sourceId === e.sourceId && x.key === e.key).map((x) => x.chapterKey));
      const info = await this.seriesInfo(ref, false).catch(() => null);
      const manga = { key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}) };
      if (info && !info.missing && info.items.size) {
        // The server's list: oldest first by number, the next unread unlocked ones.
        const list = [...info.items.values()].filter((x) => !x.locked).sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
        const next = list.filter((x) => read[x.item]?.read !== true).slice(0, s.keepNext).filter((x) => !onPhone.has(x.item));
        const ready = next.filter((x) => x.onServer);
        const waiting = next.filter((x) => !x.onServer && !x.failed);
        const broken = next.filter((x) => !x.onServer && x.failed);
        if (ready.length && canPull) await this.pullManga(scope, ref, ready.map((x) => x.item));
        const f = await this.syncState();
        const wanted = (f.wanted ??= {});
        const ask = waiting.filter((x) => this.d.now() - (wanted[`${ref}\u0001${x.item}`] ?? 0) > WANT_AGAIN_MS);
        if (ask.length) {
          await this.client.call('POST', '/v1/want', { json: { ref, items: ask.map((x) => x.item) } });
          for (const x of ask) wanted[`${ref}\u0001${x.item}`] = this.d.now();
          const keys = Object.keys(wanted);
          for (const k of keys.slice(0, Math.max(0, keys.length - 5000))) delete wanted[k];
          await this.saveSync();
        }
        // The server couldn't get these: the phone's own downloads try the site.
        if (broken.length) await m.queueSite(e.sourceId, manga, broken.map((x) => ({ key: x.item, ...(x.name ? { title: x.name } : {}), ...(x.number !== undefined ? { number: x.number } : {}) })));
      } else {
        // Not on the server (or no chapters there yet): the site, like a normal download.
        const list = await m.chapters(e.sourceId, manga).catch(() => null);
        if (!list) continue;
        const next = [...list].reverse().filter((c) => !c.read && !c.locked).slice(0, s.keepNext).filter((c) => !c.downloaded && !onPhone.has(c.key));
        if (next.length) await m.queueSite(e.sourceId, manga, next.map((c) => ({ key: c.key, ...(c.title ? { title: c.title } : {}), ...(c.number !== undefined ? { number: c.number } : {}) })));
      }
    }
  }

  // ---- reading from the server ----

  /** GET /v1/series/{ref}, cached briefly. `fast`: reader calls (2.5 s, skipped while the server is down). */
  async seriesInfo(ref: string, fast = true): Promise<SeriesInfo | null> {
    await this.client.load();
    if (!this.client.paired) return null;
    const hit = this.series.get(ref);
    if (hit && this.d.now() - hit.at < (hit.missing ? SERIES_MISSING_TTL_MS : SERIES_TTL_MS)) return hit;
    let p = this.seriesLoading.get(ref);
    if (!p) {
      p = (async (): Promise<SeriesInfo | null> => {
        try {
          const r = await this.client.call<unknown>('GET', `/v1/series/${seg(ref)}`, { fast });
          const items = new Map<string, SeriesItem>();
          const rows = isObj(r) && Array.isArray(r.items) ? r.items : [];
          for (const x of rows) {
            if (!isObj(x) || typeof x.item !== 'string') continue;
            items.set(x.item, { item: x.item, ...(typeof x.name === 'string' ? { name: x.name } : {}), ...(typeof x.number === 'number' ? { number: x.number } : {}), onServer: x.onServer === true, ...(x.locked === true ? { locked: true } : {}), ...(x.failed ? { failed: true } : {}) });
          }
          const details = isObj(r) && isObj(r.details) ? r.details : {};
          const info: SeriesInfo = { at: this.d.now(), missing: false, items, ...(typeof details.title === 'string' ? { title: details.title } : {}), ...(typeof details.cover === 'string' ? { cover: details.cover } : {}) };
          this.series.set(ref, info);
          return info;
        } catch (err) {
          if (err instanceof VaultError && (err.code === 'NOT_FOUND' || err.code === 'FORBIDDEN_SCOPE')) {
            const info: SeriesInfo = { at: this.d.now(), missing: true, items: new Map() };
            this.series.set(ref, info);
            return info;
          }
          return hit ?? null;
        } finally {
          this.seriesLoading.delete(ref);
        }
      })();
      this.seriesLoading.set(ref, p);
    }
    return p;
  }

  /** Chapter keys of a series the server holds (the "On server" marks); null when unknown or unreachable. */
  async onServer(ref: string): Promise<Set<string> | null> {
    const info = await this.seriesInfo(ref).catch(() => null);
    if (!info || info.missing) return null;
    return new Set([...info.items.values()].filter((x) => x.onServer).map((x) => x.item));
  }

  /** The server's chapter list (newest first) for a series the site can't list right now. */
  async chapterList(ref: string): Promise<{ key: string; title?: string; number?: number; locked?: boolean }[] | null> {
    const info = await this.seriesInfo(ref).catch(() => null);
    if (!info || info.missing || !info.items.size) return null;
    return [...info.items.values()]
      .filter((x) => x.onServer)
      .sort((a, b) => (b.number ?? 0) - (a.number ?? 0))
      .map((x) => ({ key: x.item, ...(x.name ? { title: x.name } : {}), ...(x.number !== undefined ? { number: x.number } : {}) }));
  }

  /** A manga chapter's pages from the server, or null (not there, not reachable, anything wrong: the site then). */
  async pages(sourceId: string, key: string, chapterKey: string): Promise<VaultPage[] | null> {
    const ref = mangaVaultRef(sourceId, key);
    const scope = await this.mangaScope(sourceId, new Map());
    if (scope === 'ero' && !eroAllowed(await this.settings(), this.client.hasScope('ero'))) return null;
    const on = await this.onServer(ref);
    if (!on?.has(chapterKey)) return null;
    try {
      const r = await this.client.call<unknown>('GET', `/v1/pages/${seg(ref)}/${seg(chapterKey)}`, { fast: true });
      const rows = Array.isArray(r) ? r : isObj(r) && Array.isArray(r.pages) ? r.pages : [];
      const auth = this.client.authHeader();
      const out: VaultPage[] = [];
      for (const [index, x] of rows.entries()) {
        if (!isObj(x) || typeof x.url !== 'string') return null;
        const url = this.absolute(x.url);
        // Only the server's own files carry the token (it never goes to another host).
        if (!url || !this.client.owns(url)) return null;
        out.push({ index, url, headers: auth, ...(typeof x.w === 'number' ? { width: x.w } : {}), ...(typeof x.h === 'number' ? { height: x.h } : {}) });
        this.pageOrigin.set(url, { sourceId, key, chapterKey, index });
      }
      if (this.pageOrigin.size > 5000) for (const k of [...this.pageOrigin.keys()].slice(0, 2500)) this.pageOrigin.delete(k);
      return out.length ? out : null;
    } catch {
      return null;
    }
  }

  private absolute(u: string): string | null {
    if (/^https?:\/\//i.test(u)) return u;
    const base = this.client.base;
    if (!base || !u.startsWith('/')) return null;
    // A path from the server is under its origin (scheme://host:port).
    return `${/^https?:\/\/[^/]+/i.exec(base)?.[0] ?? base}${u}`;
  }

  /** True for URLs of the server's own files. */
  owns(url: string): boolean {
    return this.client.owns(url);
  }

  /** Where a server page came from (its site fallback). */
  pageSource(url: string): { sourceId: string; key: string; chapterKey: string; index: number } | null {
    return this.pageOrigin.get(url) ?? null;
  }

  /** A server page image (bytes, base64). */
  async image(url: string): Promise<{ base64: string; type: string }> {
    if (!this.client.owns(url)) throw new VaultError('BAD_REQUEST', 'Not a home server file');
    const path = url.slice((this.client.base ?? '').length);
    const r = await this.client.request('GET', path, { responseType: 'base64', timeoutMs: 30_000, fast: true });
    const type = (r.headers['content-type'] ?? 'image/jpeg').split(';')[0]!.trim();
    if (!r.base64) throw new VaultError('SERVER', 'Empty image');
    return { base64: r.base64, type };
  }

  /** A novel chapter's HTML from the server (or from a pack being stored), else null. */
  async novelChapter(ref: string, chapterPath: string, lane: 'interactive' | 'background'): Promise<string | null> {
    const pre = this.novelPrefill.get(`${ref}\u0001${chapterPath}`);
    if (pre !== undefined) return pre;
    const on = await this.onServer(ref);
    if (!on?.has(chapterPath)) return null;
    try {
      const r = await this.client.call<unknown>('GET', `/v1/novel/${seg(ref)}/${seg(chapterPath)}`, { fast: lane === 'interactive' });
      return isObj(r) && typeof r.html === 'string' && r.html ? r.html : null;
    } catch {
      return null;
    }
  }
}

export function createVaultService(d: VaultServiceDeps): VaultService {
  return new VaultService(d);
}
