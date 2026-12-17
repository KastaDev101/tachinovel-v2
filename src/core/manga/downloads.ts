/**
 * Manhwa › Downloads: the chapter queue and the chapters saved on the phone (personal flavor). The core keeps the
 * state; the page runs the transfers (src/ui/manga/downloads.ts) through the gallery downloader
 * (GalleryDownloader.swift: background URLSession, whole files moved into place, resume skips saved files), into
 * Library/Application Support/GalleryDownloads/mg-<hash>/ (excluded from backup, never Photos or Files). Pages the
 * native side can't fetch (not https, or a site that wants more than Referer/Origin/User-Agent) are fetched here,
 * through the source's own pacing, and written as a temp file renamed into place.
 *
 *   add      chapters of a series (locked ones are refused, never unlocked)
 *   start    the next queued chapter while this source has a free slot (its rate hint) and the page has one
 *   fill     every page still missing, fetched here (the original bytes, no re-encode)
 *   finish   done ONLY when every page file is on disk; else failed (network-type failures retry, at most 3 times)
 *   pause / resume / retry / cancel / reorder / delete, delete-after-read rules, auto-download of new chapters
 *
 * Files: local manga/downloads.json (device only, never in backups; rebuilt from the folders' .chapter.json when
 * lost), synced manga/download-settings.json (follows iCloud and backups). Lives in the lazy manga-host bundle
 * (core.ts loads it once there are downloads); the Manhwa UI script runs this same engine on browser storage for Demo
 * Sources (src/ui/manga/demo-downloads.ts).
 */
import type {
  MangaChapter,
  MangaChapterProgress,
  MangaDownload,
  MangaDownloadFile,
  MangaDownloadPlan,
  MangaDownloadSeries,
  MangaDownloadSettings,
  MangaDownloadsState,
  MangaEntry,
  MangaLocalChapter,
  MangaPage,
} from './contract.ts';
import { cleanSettings } from './download-settings.ts';
import { FOREGROUND_ONLY, FOREGROUND_ONLY_MESSAGE, FOREGROUND_WAIT_MS, NO_SPACE, NO_SPACE_MESSAGE, NO_SPACE_WAIT_MS } from '../download-codes.ts';

export { cleanSettings, DEFAULT_DOWNLOAD_SETTINGS } from './download-settings.ts';

/** Folder ids of manga chapters inside GalleryDownloads (GalleryDownloads.swift usage() leaves them out of ERO's total). */
export const MANGA_DL_PREFIX = 'mg-';
export const MAX_TRIES = 3;
/** The reader's own limit for one image (manga.image): bigger pages are refused the same way, never re-encoded. */
export const MAX_PAGE_BYTES = 15 * 1024 * 1024;
const MAX_ITEMS = 20_000;
const CHAPTER_FILE = '.chapter.json';
const RETRYABLE = new Set(['NETWORK', 'TIMEOUT', 'CLOUDFLARE', 'INTERRUPTED', 'TOO_MANY_REQUESTS', 'INCOMPLETE', 'BUSY', 'UNAVAILABLE']);
const EXT: Record<string, string> = { j: 'jpg', p: 'png', w: 'webp', g: 'gif', a: 'avif', s: 'svg', h: 'heic', b: 'bmp' };
const CODE: Record<string, string> = { jpg: 'j', jpeg: 'j', png: 'p', webp: 'w', gif: 'g', avif: 'a', svg: 's', heic: 'h', bmp: 'b' };
const MIME: Record<string, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif', svg: 'image/svg+xml', heic: 'image/heic', bmp: 'image/bmp' };

/** One JSON file (read whole, written whole). */
export interface JsonSlot {
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

/** The downloads folder (GalleryDownloads): one sub-folder per chapter. Paths are plain names only. */
export interface MangaDownloadFolder {
  /** Sub-folder names ([] when the folder is missing). */
  ids(): string[];
  /** Bytes of a saved file; 0 when missing. */
  size(id: string, name: string): number;
  read(id: string, name: string): string | null;
  readBase64(id: string, name: string): string | null;
  /** A whole file: written under a temp name, then renamed (never a half file under its own name). */
  write(id: string, name: string, data: string, base64: boolean): void;
  remove(id: string): void;
}

export interface MangaDownloadsDeps {
  state: JsonSlot;
  settings: JsonSlot;
  folder: MangaDownloadFolder;
  now(): number;
  log(level: 'info' | 'warn' | 'error' | 'debug', message: string): void;
  /**
   * The chapter as the site lists it right now (null: no longer listed). Asked right before its pages are fetched:
   * a chapter that is locked now is never fetched, whatever it was when it was queued.
   */
  chapter(sourceId: string, manga: MangaEntry, chapterKey: string): Promise<MangaChapter | null>;
  /** The chapter's pages (manga.pages: locked refused, the source's image headers added). */
  pages(sourceId: string, manga: MangaEntry, chapter: MangaChapter): Promise<MangaPage[]>;
  /** One image through the source's pacing, with the headers it wants. */
  image(sourceId: string, url: string, headers: Record<string, string> | undefined): Promise<{ base64: string; type: string }>;
  /** Chapters of this source downloading at once (its rate hint, 1-4). */
  cap(sourceId: string): Promise<number>;
  /** The connections this source's chapter downloads share and its gap between requests (default 2 and none). */
  pace?(sourceId: string): Promise<{ connections: number; gapMs: number }>;
  /**
   * Chapters wait or download (true) or none do (false, also while Pause All is on); changes only. The app keeps
   * running with the screen off while true (src/core/download-activity.ts, DownloadKeepAlive.swift).
   */
  busy?(active: boolean): void;
  /** Steps that need the app on screen were refused since `mark` (src/core/downloads/foreground.ts). */
  foreground?: { mark(): number; refusedSince(mark: number): boolean };
}

/** What the manga service asks of the downloads (chapter flags, library counts, offline lists, read/update hooks). */
export interface MangaDownloadHooks {
  savedKeys(sourceId: string, key: string): Promise<Set<string>>;
  counts(): Promise<Map<string, number>>;
  offlineChapters(sourceId: string, key: string): Promise<MangaChapter[]>;
  /** `reading`: the chapter open in the reader (kept until another one is read, so its pages never vanish mid-read). */
  chaptersRead(sourceId: string, key: string, progress: Record<string, MangaChapterProgress>, reading?: string): Promise<void>;
  newChapters(entry: { sourceId: string; key: string; title: string; cover?: string }, chapters: MangaChapter[]): Promise<void>;
}

interface StateFile {
  schemaVersion: 1;
  paused: boolean;
  items: MangaDownload[];
}

class DlError extends Error {
  readonly code: string;
  constructor(message: string, code = 'INVALID_ARGS') {
    super(message);
    this.code = code;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const ref = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;

function hash(s: string, seed: number, mul: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), mul) >>> 0;
  return h >>> 0;
}

/** The chapter's folder name: the same chapter always gets the same folder (a retry or re-add resumes in it). */
export function downloadId(sourceId: string, key: string, chapterKey: string): string {
  const s = `${sourceId}\u0001${key}\u0001${chapterKey}`;
  return `${MANGA_DL_PREFIX}${hash(s, 2166136261, 16777619).toString(36)}${hash(s, 5381, 33).toString(36)}`;
}

/** "0001.jpg": page files sort in reading order. */
export function pageName(index: number, ext: string): string {
  return `${String(index + 1).padStart(4, '0')}.${ext}`;
}

/** The image type from the address (a data: URL's type, else the path's extension); jpg when unknown. */
export function extOf(url: string): string {
  const data = /^data:image\/([a-z0-9.+-]+)[;,]/i.exec(url)?.[1]?.toLowerCase();
  if (data) return EXT[CODE[data === 'svg+xml' ? 'svg' : data] ?? 'j'] ?? 'jpg';
  const path = url.split(/[?#]/)[0] ?? '';
  const e = /\.([a-z0-9]{2,5})$/i.exec(path)?.[1]?.toLowerCase() ?? '';
  return EXT[CODE[e] ?? 'j'] ?? 'jpg';
}

export function mimeOf(name: string): string {
  return MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'image/jpeg';
}

/** A failure the native downloader had that the core's own fetch may still get past (wider headers, fallback copy). */
export function fillable(code: string): boolean {
  return /^HTTP_\d+$/.test(code) || code === 'HTML' || code === 'EMPTY' || code === 'INSECURE' || code === 'INVALID_ARGS';
}

const looksHtml = (b64: string): boolean => /^(?:PCFE|PCFk|PGh0|PEhU|PGhl|PGJv|77u\/PC)/.test(b64);

/**
 * The only request headers the native downloader sends (GalleryVideo.safeHeaders: these exact names, values up to
 * 512 characters, no line breaks); a page wanting anything else goes through the core, which sends all of them.
 */
const NATIVE_HEADERS = new Set(['Referer', 'Origin', 'User-Agent']);
const nativeHeadersOk = (h: Record<string, string> | undefined): boolean =>
  !h || Object.entries(h).every(([k, v]) => NATIVE_HEADERS.has(k) && v.length <= 512 && !/[\r\n]/.test(v));

/** A data: URL page (some adapters hand out inline images): its bytes, no request. */
export function dataUrlBytes(url: string): { base64: string; type: string } | null {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(url);
  if (!m) return null;
  const type = m[1] || 'text/plain';
  const body = m[4] ?? '';
  if (m[3]) return { type, base64: body.replace(/\s+/g, '') };
  return { type, base64: toBase64(percentBytes(body)) };
}

/** A percent-encoded body as bytes (UTF-8 for plain characters). No TextEncoder: the core's JSContext has none. */
function percentBytes(s: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const hex = s.slice(i + 1, i + 3);
    if (c === 37 && /^[0-9a-f]{2}$/i.test(hex)) {
      out.push(parseInt(hex, 16));
      i += 2;
    } else if (c < 0x80) out.push(c);
    else {
      const ch = String.fromCodePoint(s.codePointAt(i) ?? c);
      for (const p of encodeURIComponent(ch).split('%').slice(1)) out.push(parseInt(p, 16));
      i += ch.length - 1;
    }
  }
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function toBase64(bytes: readonly number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + (b === undefined ? '=' : B64[(n >> 6) & 63]!) + (c === undefined ? '=' : B64[n & 63]!);
  }
  return out;
}

export class MangaDownloads {
  private readonly d: MangaDownloadsDeps;
  private data: StateFile | null = null;
  private loading: Promise<StateFile> | null = null;
  private writing: Promise<void> | null = null;
  private dirty = false;
  private settingsValue: MangaDownloadSettings | null = null;
  private readonly plans = new Map<string, MangaDownloadPlan>();
  private lastProgressSave = 0;
  private busyNow = false;

  constructor(d: MangaDownloadsDeps) {
    this.d = d;
  }

  // ---- state ----

  private load(): Promise<StateFile> {
    if (this.data) return Promise.resolve(this.data);
    this.loading ??= (async () => {
      let v: StateFile = { schemaVersion: 1, paused: false, items: [] };
      const text = await this.d.state.read().catch(() => null);
      if (text) {
        try {
          const p = JSON.parse(text) as Partial<StateFile>;
          if (p && p.schemaVersion === 1 && Array.isArray(p.items)) v = { schemaVersion: 1, paused: p.paused === true, items: p.items.filter((x) => isObj(x) && typeof x.id === 'string' && x.id.startsWith(MANGA_DL_PREFIX)) };
        } catch {
          // damaged: rebuilt from the folders below
        }
      }
      const changed = this.rebuild(v);
      this.data = v;
      if (changed) void this.save();
      else this.reportBusy();
      return v;
    })();
    return this.loading;
  }

  /** The folders are the truth for saved chapters: a record without its folder goes; a folder without one comes back. */
  private rebuild(v: StateFile): boolean {
    let folders: Set<string>;
    try {
      folders = new Set(this.d.folder.ids().filter((n) => n.startsWith(MANGA_DL_PREFIX)));
    } catch {
      return false;
    }
    const known = new Set(v.items.map((x) => x.id));
    const before = v.items.length;
    v.items = v.items.filter((x) => x.status !== 'done' || folders.has(x.id));
    let changed = v.items.length !== before;
    for (const id of folders) {
      if (known.has(id)) continue;
      const item = this.readChapterFile(id);
      if (item) {
        v.items.push(item);
        changed = true;
      } else this.removeFolder(id); // a partial chapter nothing waits for any more (no record, never finished)
    }
    return changed;
  }

  private readChapterFile(id: string): MangaDownload | null {
    try {
      const text = this.d.folder.read(id, CHAPTER_FILE);
      const o = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      if (!o || o.schemaVersion !== 1 || typeof o.sourceId !== 'string' || typeof o.key !== 'string' || !isObj(o.chapter) || typeof o.chapter.key !== 'string' || typeof o.exts !== 'string') return null;
      return {
        id,
        sourceId: o.sourceId,
        key: o.key,
        title: typeof o.title === 'string' ? o.title : o.key,
        ...(typeof o.cover === 'string' ? { cover: o.cover } : {}),
        chapter: o.chapter as MangaDownload['chapter'],
        status: 'done',
        order: 0,
        addedAt: num(o.doneAt) ?? this.d.now(),
        doneAt: num(o.doneAt) ?? this.d.now(),
        pages: o.exts.length,
        saved: o.exts.length,
        bytes: num(o.bytes) ?? 0,
        tries: 0,
        exts: o.exts,
        ...(isObj(o.texts) ? { texts: o.texts as Record<string, string> } : {}),
      };
    } catch {
      return null;
    }
  }

  /** Tells the app whether chapters wait or download (deps.busy), on changes only. */
  private reportBusy(): void {
    const f = this.data;
    if (!f || !this.d.busy) return;
    const on = !f.paused && f.items.some((x) => x.status === 'queued' || x.status === 'running');
    if (on === this.busyNow) return;
    this.busyNow = on;
    this.d.busy(on);
  }

  /** Coalesced: the newest state wins, one write at a time. Every change of the queue comes through here. */
  private save(): Promise<void> {
    this.reportBusy();
    this.dirty = true;
    if (this.writing) return this.writing;
    this.writing = (async () => {
      while (this.dirty) {
        this.dirty = false;
        await this.d.state.write(JSON.stringify(this.data));
      }
    })().finally(() => {
      this.writing = null;
    });
    return this.writing;
  }

  async settings(patch?: unknown): Promise<MangaDownloadSettings> {
    if (!this.settingsValue) {
      const text = await this.d.settings.read().catch(() => null);
      let raw: unknown;
      try {
        raw = text ? JSON.parse(text) : null;
      } catch {
        raw = null;
      }
      this.settingsValue = cleanSettings(raw);
    }
    if (isObj(patch) && Object.keys(patch).length) {
      this.settingsValue = cleanSettings(patch, this.settingsValue);
      await this.d.settings.write(JSON.stringify({ schemaVersion: 1, ...this.settingsValue }));
    }
    return { ...this.settingsValue };
  }

  // ---- lists ----

  async list(): Promise<MangaDownloadsState> {
    const f = await this.load();
    const queue = f.items.filter((x) => x.status !== 'done').sort((a, b) => a.order - b.order);
    const series = new Map<string, MangaDownloadSeries>();
    let bytes = 0;
    for (const x of f.items) {
      if (x.status !== 'done') continue;
      bytes += x.bytes;
      const r = ref(x.sourceId, x.key);
      const s = series.get(r) ?? { sourceId: x.sourceId, key: x.key, title: x.title, ...(x.cover ? { cover: x.cover } : {}), chapters: 0, bytes: 0, lastAt: 0 };
      s.chapters++;
      s.bytes += x.bytes;
      s.lastAt = Math.max(s.lastAt, x.doneAt ?? 0);
      series.set(r, s);
    }
    return { queue, series: [...series.values()].sort((a, b) => b.lastAt - a.lastAt), bytes, paused: f.paused, settings: await this.settings() };
  }

  /** One series: its saved chapters (chapter key → bytes) and its queued ones (chapter key → item). */
  async series(sourceId: unknown, key: unknown): Promise<{ saved: Record<string, number>; queue: MangaDownload[] }> {
    const f = await this.load();
    const saved: Record<string, number> = {};
    const queue: MangaDownload[] = [];
    for (const x of f.items) {
      if (x.sourceId !== sourceId || x.key !== key) continue;
      if (x.status === 'done') saved[x.chapter.key] = x.bytes;
      else queue.push(x);
    }
    return { saved, queue };
  }

  // ---- queue ----

  async add(args: unknown): Promise<{ added: number; locked: number; already: number }> {
    const a = isObj(args) ? args : {};
    const sourceId = typeof a.sourceId === 'string' && a.sourceId ? a.sourceId : null;
    const m = isObj(a.manga) && typeof a.manga.key === 'string' && a.manga.key ? (a.manga as unknown as MangaEntry) : null;
    if (!sourceId || !m) throw new DlError('sourceId and manga are required');
    const list = Array.isArray(a.chapters) ? a.chapters.filter((c): c is MangaChapter => isObj(c) && typeof c.key === 'string' && !!c.key) : [];
    const f = await this.load();
    let order = f.items.reduce((n, x) => Math.max(n, x.order), 0);
    const now = this.d.now();
    let added = 0;
    let locked = 0;
    let already = 0;
    for (const c of list.slice(0, 5000)) {
      if (c.locked) {
        locked++;
        continue;
      }
      const id = downloadId(sourceId, m.key, c.key);
      const old = f.items.find((x) => x.id === id);
      if (old) {
        if (old.status === 'failed') {
          Object.assign(old, { status: 'queued', tries: 0, order: ++order });
          delete old.error;
          delete old.code;
          delete old.retryAt;
          added++;
        } else already++;
        continue;
      }
      if (f.items.length >= MAX_ITEMS) throw new DlError('Too many downloads: delete some first', 'STORAGE');
      f.items.push({
        id,
        sourceId,
        key: m.key,
        title: (m.title || m.key).slice(0, 300),
        ...(typeof m.cover === 'string' && m.cover.length < 4096 && !m.cover.startsWith('data:') ? { cover: m.cover } : {}),
        chapter: {
          key: c.key,
          ...(c.title ? { title: c.title.slice(0, 300) } : {}),
          ...(c.number !== undefined ? { number: c.number } : {}),
          ...(c.volume !== undefined ? { volume: c.volume } : {}),
          ...(c.url ? { url: c.url } : {}),
        },
        status: 'queued',
        order: ++order,
        addedAt: now + added,
        bytes: 0,
        tries: 0,
        ...(a.auto === true ? { auto: true } : {}),
      });
      added++;
    }
    if (added) await this.save();
    return { added, locked, already };
  }

  /**
   * The next chapter to download, marked running, with its plan: the oldest in queue order whose source has a free
   * slot (its own cap) while fewer than `max` run in all; `id` = that one (adopting a run the page lost track of).
   * A chapter whose page list fails is marked failed and the next one is tried.
   */
  async start(args?: unknown): Promise<{ item: MangaDownload; plan: MangaDownloadPlan } | null> {
    const a = isObj(args) ? args : {};
    const f = await this.load();
    const max = Math.min(8, Math.max(1, Math.floor(num(a.max) ?? 3)));
    const now = this.d.now();
    if (typeof a.id === 'string') {
      const item = f.items.find((x) => x.id === a.id && x.status !== 'done');
      return item ? this.begin(item) : null;
    }
    if (f.paused) return null;
    const caps = new Map<string, number>();
    for (;;) {
      const running = f.items.filter((x) => x.status === 'running');
      if (running.length >= max) return null;
      let pick: MangaDownload | undefined;
      for (const x of f.items.filter((y) => y.status === 'queued' && (y.retryAt ?? 0) <= now).sort((p, q) => p.order - q.order)) {
        let cap = caps.get(x.sourceId);
        if (cap === undefined) {
          cap = Math.min(4, Math.max(1, Math.floor(await this.d.cap(x.sourceId).catch(() => 2))));
          caps.set(x.sourceId, cap);
        }
        if (running.filter((r) => r.sourceId === x.sourceId).length < cap) {
          pick = x;
          break;
        }
      }
      if (!pick) return null;
      const r = await this.begin(pick);
      if (r) return r;
    }
  }

  private async begin(item: MangaDownload): Promise<{ item: MangaDownload; plan: MangaDownloadPlan } | null> {
    const f = await this.load();
    item.status = 'running';
    delete item.error;
    delete item.code;
    await this.save();
    const mark = this.d.foreground?.mark() ?? 0;
    try {
      const plan = await this.prepare(item);
      if (!f.items.includes(item) || item.status !== 'running') return null;
      await this.save();
      // The source's allowance now: the native downloader shares it between this source's running chapters.
      return { item, plan: { ...plan, ...(await this.pace(item.sourceId)) } };
    } catch (err) {
      if (f.items.includes(item) && item.status === 'running') {
        // A page only the app on screen can load (a rendered or checked page while in the background): it waits.
        const code = this.d.foreground?.refusedSince(mark) ? FOREGROUND_ONLY : (err as { code?: unknown }).code;
        this.failed(item, code === FOREGROUND_ONLY ? FOREGROUND_ONLY_MESSAGE : err instanceof Error ? err.message : String(err), typeof code === 'string' ? code : 'PLUGIN');
        await this.save();
      }
      return null;
    }
  }

  private async prepare(item: MangaDownload): Promise<MangaDownloadPlan> {
    const entry = { key: item.key, title: item.title };
    // Locked now? Asked of the site's current list right before any page is fetched (never trusts the queue's copy).
    const now = await this.d.chapter(item.sourceId, entry, item.chapter.key);
    if (!now) throw new DlError('This chapter is no longer on the site', 'NOT_FOUND');
    if (now.locked || item.chapter.locked) {
      item.chapter.locked = true;
      throw new DlError('This chapter is locked on the site', 'LOCKED');
    }
    const pages = await this.d.pages(item.sourceId, entry, { ...item.chapter, ...(now.url ? { url: now.url } : {}), locked: false });
    if (pages.some((p) => p.web)) throw new DlError('This chapter reads only on the site, so it can’t be saved', 'WEB_ONLY');
    const files: MangaDownloadFile[] = [];
    const texts: Record<string, string> = {};
    let exts = '';
    pages.forEach((p, i) => {
      if (p.text !== undefined && !p.url) {
        texts[String(i)] = p.text.slice(0, 20_000);
        exts += 't';
        return;
      }
      if (!p.url) return;
      const ext = extOf(p.url);
      exts += CODE[ext] ?? 'j';
      files.push({
        index: i,
        name: pageName(i, ext),
        url: p.url,
        ...(p.headers && Object.keys(p.headers).length ? { headers: p.headers } : {}),
        ...(p.fallback ? { fallback: p.fallback } : {}),
        // The native side fetches only https with Referer/Origin/User-Agent; anything else keeps every header here.
        ...(/^https:\/\//i.test(p.url) && nativeHeadersOk(p.headers) ? {} : { core: true }),
      });
    });
    if (!exts.length) throw new DlError('This chapter has no pages', 'NOT_FOUND');
    item.pages = exts.length;
    item.saved = 0;
    item.exts = exts;
    if (Object.keys(texts).length) item.texts = texts;
    else delete item.texts;
    const plan = { id: item.id, files };
    this.plans.set(item.id, plan);
    return plan;
  }

  private failed(item: MangaDownload, message: string, code: string): void {
    if (code === NO_SPACE) {
      // A full iPhone (GalleryDownloader.swift): wait for space and try again later, without using up a try (like
      // Anime's downloads); before, the chapter failed after three quick tries.
      item.status = 'queued';
      item.error = NO_SPACE_MESSAGE;
      item.code = code;
      item.retryAt = this.d.now() + NO_SPACE_WAIT_MS;
      return;
    }
    if (code === FOREGROUND_ONLY) {
      // A step only the app on screen can do: it waits for the app (wake), without using up a try.
      item.status = 'queued';
      item.error = FOREGROUND_ONLY_MESSAGE;
      item.code = code;
      item.retryAt = this.d.now() + FOREGROUND_WAIT_MS;
      return;
    }
    item.tries = (item.tries ?? 0) + 1;
    item.error = message.slice(0, 300);
    item.code = code;
    if (RETRYABLE.has(code) && item.tries < MAX_TRIES) {
      item.status = 'queued';
      item.retryAt = this.d.now() + 30_000 * item.tries;
    } else {
      item.status = 'failed';
      delete item.retryAt;
    }
  }

  /** After the page (re)started: chapters marked running that the native side no longer runs go back in line. */
  async recover(active: unknown): Promise<{ requeued: number; running: string[] }> {
    const f = await this.load();
    const live = new Set(ids(active));
    let requeued = 0;
    const running: string[] = [];
    for (const x of f.items) {
      if (x.status !== 'running') continue;
      if (live.has(x.id)) running.push(x.id);
      else {
        x.status = 'queued';
        requeued++;
      }
    }
    if (requeued) await this.save();
    return { requeued, running };
  }

  async progress(id: unknown, saved: unknown, bytes?: unknown): Promise<{ quiet: true }> {
    const f = await this.load();
    const item = f.items.find((x) => x.id === id);
    const s = num(saved);
    if (item && item.status === 'running' && s !== undefined) {
      item.saved = Math.min(item.pages ?? s, Math.max(0, Math.floor(s)));
      const b = num(bytes);
      if (b !== undefined) item.bytes = b;
      if (this.d.now() - this.lastProgressSave >= 5000) {
        this.lastProgressSave = this.d.now();
        await this.save();
      }
    }
    return { quiet: true };
  }

  /** Fetches every page of a running chapter that isn't on disk yet (url, then its fallback copy). */
  /** The source's download allowance (connections shared by its chapters, gap between requests); 1 without a pace. */
  private async pace(sourceId: string): Promise<{ connections: number; gapMs: number }> {
    if (!this.d.pace) return { connections: 1, gapMs: 0 };
    const p = await this.d.pace(sourceId).catch(() => ({ connections: 2, gapMs: 0 }));
    return { connections: Math.min(6, Math.max(1, Math.floor(p.connections) || 1)), gapMs: Math.min(60_000, Math.max(0, p.gapMs || 0)) };
  }

  /**
   * The pages the native side couldn't save, fetched here through the source's pacing (as background work: the
   * owner's own calls go first). Several at once, within the source's allowance (pace); the first failure stops the
   * rest (pages already saved stay for the next try).
   */
  async fill(id: unknown): Promise<{ saved: number; missing: number }> {
    const f = await this.load();
    const item = f.items.find((x) => x.id === id && x.status !== 'done');
    if (!item) throw new DlError('That download is not in the queue', 'NOT_FOUND');
    const plan = this.plans.get(item.id) ?? (await this.prepare(item));
    const todo = plan.files.filter((file) => this.d.folder.size(item.id, file.name) <= 0);
    const { connections } = await this.pace(item.sourceId);
    let saved = 0;
    let next = 0;
    let stop: unknown = null;
    const worker = async (): Promise<void> => {
      while (stop === null && next < todo.length) {
        const file = todo[next++]!;
        try {
          if (await this.fillOne(f, item, file)) saved++;
        } catch (err) {
          stop ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(connections, todo.length) }, worker));
    if (stop !== null) throw stop instanceof Error ? stop : new DlError('A page didn’t download', 'NETWORK');
    return { saved, missing: plan.files.filter((x) => this.d.folder.size(item.id, x.name) <= 0).length };
  }

  private async fillOne(f: StateFile, item: MangaDownload, file: MangaDownloadFile): Promise<boolean> {
    if (this.d.folder.size(item.id, file.name) > 0) return false;
    if (!f.items.includes(item) || (item.status !== 'running' && item.status !== 'queued')) throw new DlError('Download stopped', 'CANCELLED');
    let got: { base64: string; type: string } | null = null;
    let lastErr: unknown = null;
    for (const url of [file.url, ...(file.fallback && file.fallback !== file.url ? [file.fallback] : [])]) {
      try {
        const r = (/^data:/i.test(url) ? dataUrlBytes(url) : null) ?? (await this.d.image(item.sourceId, url, file.headers));
        if (r.base64.length * 0.75 > MAX_PAGE_BYTES) throw new DlError(`Page ${file.index + 1} is too big to keep`, 'TOO_LARGE');
        if (/^text\/html/i.test(r.type) || looksHtml(r.base64) || !r.base64) throw new DlError(`Page ${file.index + 1}: the site sent a web page instead of the image`, 'HTML');
        got = r;
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!got) throw lastErr instanceof Error ? lastErr : new DlError(`Page ${file.index + 1} didn’t download`, 'NETWORK');
    // Cancelled while that page was on its way: its folder is gone, and stays gone.
    if (!f.items.includes(item)) throw new DlError('Download stopped', 'CANCELLED');
    this.d.folder.write(item.id, file.name, got.base64, true);
    return true;
  }

  /** The page's run ended. `ok`: done only when every page file is on disk; anything else is a failure. */
  async finish(args: unknown): Promise<MangaDownload | null> {
    const a = isObj(args) ? args : {};
    const f = await this.load();
    const item = f.items.find((x) => x.id === a.id && x.status !== 'done');
    if (!item) return null;
    if (a.ok === true && item.exts) {
      let bytes = 0;
      let missing = 0;
      for (let i = 0; i < item.exts.length; i++) {
        const c = item.exts[i] as string;
        if (c === 't') continue;
        const size = this.d.folder.size(item.id, pageName(i, EXT[c] ?? 'jpg'));
        if (size > 0) bytes += size;
        else missing++;
      }
      if (missing === 0) {
        item.status = 'done';
        item.saved = item.pages ?? item.exts.length;
        item.bytes = bytes;
        item.doneAt = this.d.now();
        item.tries = 0;
        delete item.error;
        delete item.code;
        delete item.retryAt;
        delete item.auto;
        this.plans.delete(item.id);
        const { status: _s, order: _o, tries: _t, saved: _v, pages: _p, addedAt: _a, ...keep } = item;
        try {
          this.d.folder.write(item.id, CHAPTER_FILE, JSON.stringify({ schemaVersion: 1, ...keep }), false);
        } catch (err) {
          this.d.log('warn', `manga download ${item.id}: chapter note not written (${err instanceof Error ? err.message : String(err)})`);
        }
      } else this.failed(item, `${missing} page${missing === 1 ? '' : 's'} didn’t download`, 'INCOMPLETE');
    } else if (item.status === 'running') {
      this.failed(item, typeof a.error === 'string' && a.error ? a.error : 'The download stopped', typeof a.code === 'string' && a.code ? a.code : 'NETWORK');
    }
    await this.save();
    return item;
  }

  /** The app is on screen again: chapters waiting for it go now. Returns how many. */
  async wake(): Promise<number> {
    const f = await this.load();
    let n = 0;
    for (const x of f.items) {
      if (x.status !== 'queued' || x.code !== FOREGROUND_ONLY || !x.retryAt) continue;
      delete x.retryAt;
      n++;
    }
    if (n) await this.save();
    return n;
  }

  /** `ids` omitted: pause everything (nothing new starts; running ones go back in line). Returns the ones that ran. */
  async pause(list?: unknown): Promise<{ changed: number; running: string[] }> {
    const f = await this.load();
    const all = list === undefined || list === null;
    const pick = new Set(ids(list));
    const running: string[] = [];
    let changed = 0;
    if (all && !f.paused) {
      f.paused = true;
      changed++;
    }
    for (const x of f.items) {
      if (x.status === 'running' && (all || pick.has(x.id))) running.push(x.id);
      if (all) {
        if (x.status === 'running') x.status = 'queued';
      } else if (pick.has(x.id) && (x.status === 'queued' || x.status === 'running')) {
        x.status = 'paused';
        changed++;
      }
    }
    if (changed || running.length) await this.save();
    return { changed, running };
  }

  /** `ids` omitted: resume everything (paused ones too). Failed ones asked for by id start over. */
  async resume(list?: unknown): Promise<{ changed: number }> {
    const f = await this.load();
    const all = list === undefined || list === null;
    const pick = new Set(ids(list));
    let changed = 0;
    if (all && f.paused) {
      f.paused = false;
      changed++;
    }
    for (const x of f.items) {
      if (all ? x.status !== 'paused' : !pick.has(x.id) || (x.status !== 'paused' && x.status !== 'failed')) continue;
      if (x.status === 'failed') x.tries = 0;
      x.status = 'queued';
      delete x.retryAt;
      changed++;
    }
    if (changed) await this.save();
    return { changed };
  }

  /** Failed chapters (all of them when `ids` is omitted) back in line, tries reset. */
  async retry(list?: unknown): Promise<{ changed: number }> {
    const f = await this.load();
    const all = list === undefined || list === null;
    const pick = new Set(ids(list));
    let changed = 0;
    for (const x of f.items) {
      if (x.status !== 'failed' || (!all && !pick.has(x.id))) continue;
      Object.assign(x, { status: 'queued', tries: 0 });
      delete x.error;
      delete x.code;
      delete x.retryAt;
      changed++;
    }
    if (changed) await this.save();
    return { changed };
  }

  /** Takes chapters out of the queue; their partial folders go (a running one's folder: the page cancels it natively). */
  async cancel(list: unknown): Promise<{ removed: string[]; running: string[] }> {
    const f = await this.load();
    const pick = new Set(ids(list));
    const gone = f.items.filter((x) => pick.has(x.id) && x.status !== 'done');
    if (!gone.length) return { removed: [], running: [] };
    f.items = f.items.filter((x) => !gone.includes(x));
    const running: string[] = [];
    for (const x of gone) {
      this.plans.delete(x.id);
      if (x.status === 'running') running.push(x.id);
      // A running one's folder too: pages the core fetched have no native download to delete them (the native
      // cancel deletes it again, harmlessly).
      this.removeFolder(x.id);
    }
    await this.save();
    return { removed: gone.map((x) => x.id), running };
  }

  /** The queue in this order (ids not listed keep their place after the listed ones). */
  async reorder(list: unknown): Promise<{ changed: number }> {
    const f = await this.load();
    const want = ids(list);
    const queue = f.items.filter((x) => x.status !== 'done').sort((a, b) => a.order - b.order);
    const listed = want.map((id) => queue.find((x) => x.id === id)).filter((x): x is MangaDownload => !!x);
    const rest = queue.filter((x) => !listed.includes(x));
    let changed = 0;
    [...listed, ...rest].forEach((x, i) => {
      if (x.order !== i + 1) changed++;
      x.order = i + 1;
    });
    if (changed) await this.save();
    return { changed };
  }

  /** Deletes saved chapters: of a series (all, or `chapterKeys`), or everything (`all`). */
  async remove(args: unknown): Promise<{ removed: number }> {
    const a = isObj(args) ? args : {};
    const f = await this.load();
    const keys = Array.isArray(a.chapterKeys) ? new Set(ids(a.chapterKeys)) : null;
    if (a.all !== true && (typeof a.sourceId !== 'string' || typeof a.key !== 'string')) throw new DlError('sourceId and key (or all) are required');
    const gone = f.items.filter((x) => x.status === 'done' && (a.all === true || (x.sourceId === a.sourceId && x.key === a.key && (!keys || keys.has(x.chapter.key)))));
    return { removed: await this.drop(gone) };
  }

  private async drop(gone: MangaDownload[]): Promise<number> {
    if (!gone.length) return 0;
    const f = await this.load();
    f.items = f.items.filter((x) => !gone.includes(x));
    for (const x of gone) this.removeFolder(x.id);
    await this.save();
    return gone.length;
  }

  private removeFolder(id: string): void {
    try {
      this.d.folder.remove(id);
    } catch {
      // already gone
    }
  }

  // ---- reading ----

  /** A saved chapter to read offline (page files and text pages), or null (not saved, or files went missing). */
  async local(sourceId: unknown, key: unknown, chapterKey: unknown): Promise<MangaLocalChapter | null> {
    const f = await this.load();
    const item = f.items.find((x) => x.status === 'done' && x.sourceId === sourceId && x.key === key && x.chapter.key === chapterKey);
    if (!item?.exts) return null;
    const pages: MangaLocalChapter['pages'] = [];
    for (let i = 0; i < item.exts.length; i++) {
      const c = item.exts[i] as string;
      if (c === 't') {
        pages.push({ index: i, text: item.texts?.[String(i)] ?? '' });
        continue;
      }
      const name = pageName(i, EXT[c] ?? 'jpg');
      const bytes = this.d.folder.size(item.id, name);
      if (bytes <= 0) {
        // Pages deleted behind the app's back: read online, and it can be downloaded again.
        this.failed(item, 'Some pages of this download are missing', 'MISSING');
        await this.save();
        return null;
      }
      pages.push({ index: i, name, bytes });
    }
    return { id: item.id, pages };
  }

  /**
   * The chapters saved on this phone with their page file names (the home server's inventory and uploads,
   * src/core/vault). Text pages have no file and are left out.
   */
  async doneChapters(): Promise<{ sourceId: string; key: string; chapterKey: string; id: string; names: string[]; bytes: number }[]> {
    const f = await this.load();
    return f.items
      .filter((x) => x.status === 'done' && typeof x.exts === 'string')
      .map((x) => ({
        sourceId: x.sourceId,
        key: x.key,
        chapterKey: x.chapter.key,
        id: x.id,
        names: [...(x.exts as string)].flatMap((c, i) => (c === 't' ? [] : [pageName(i, EXT[c] ?? 'jpg')])),
        bytes: x.bytes,
      }));
  }

  /**
   * A whole chapter that arrived in one piece (a home server pack, src/core/vault): its image files, in reading order,
   * written into the chapter's folder exactly as a finished download (same folder id, page names, .chapter.json), so
   * badges, offline reading, Storage and the delete rules treat it like any download. False when it was already saved
   * or a file isn't an image.
   */
  async adopt(args: { sourceId: string; manga: { key: string; title: string; cover?: string }; chapter: { key: string; title?: string; number?: number }; files: { name: string; base64: string }[] }): Promise<boolean> {
    const f = await this.load();
    const { sourceId, manga, chapter, files } = args;
    if (!sourceId || !manga?.key || !chapter?.key || !files.length) throw new DlError('A chapter with files is required');
    const id = downloadId(sourceId, manga.key, chapter.key);
    const old = f.items.find((x) => x.id === id);
    if (old?.status === 'done') return false;
    if (old?.status === 'running') return false; // the site download is on it; it finishes on its own
    let exts = '';
    let bytes = 0;
    for (const [i, file] of files.entries()) {
      const ext = extOf(file.name);
      if (!/\.(jpe?g|png|webp|gif|avif|heic|bmp)$/i.test(file.name) || looksHtml(file.base64) || file.base64.length * 0.75 > MAX_PAGE_BYTES) {
        this.removeFolder(id);
        throw new DlError(`Page ${i + 1} isn’t an image`, 'HTML');
      }
      this.d.folder.write(id, pageName(i, ext), file.base64, true);
      exts += CODE[ext] ?? 'j';
      bytes += this.d.folder.size(id, pageName(i, ext));
    }
    if (old) f.items.splice(f.items.indexOf(old), 1);
    const now = this.d.now();
    const item: MangaDownload = {
      id,
      sourceId,
      key: manga.key,
      title: (manga.title || manga.key).slice(0, 300),
      ...(manga.cover && manga.cover.length < 4096 && !manga.cover.startsWith('data:') ? { cover: manga.cover } : {}),
      chapter: { key: chapter.key, ...(chapter.title ? { title: chapter.title.slice(0, 300) } : {}), ...(chapter.number !== undefined ? { number: chapter.number } : {}) },
      status: 'done',
      order: 0,
      addedAt: now,
      doneAt: now,
      pages: exts.length,
      saved: exts.length,
      bytes,
      tries: 0,
      exts,
    };
    const { status: _s, order: _o, tries: _t, saved: _v, pages: _p, addedAt: _a, ...keep } = item;
    this.d.folder.write(id, CHAPTER_FILE, JSON.stringify({ schemaVersion: 1, ...keep }), false);
    f.items.push(item);
    await this.save();
    return true;
  }

  /** A saved page as a data: URL (when the page can't load the file itself). */
  image(id: unknown, name: unknown): Promise<{ dataUrl: string }> {
    if (typeof id !== 'string' || !id.startsWith(MANGA_DL_PREFIX) || typeof name !== 'string' || !/^\d{4}\.[a-z0-9]{2,5}$/.test(name)) return Promise.reject(new DlError('A saved page is required'));
    const b64 = this.d.folder.readBase64(id, name);
    if (!b64) return Promise.reject(new DlError('That page is not on this phone', 'NOT_FOUND'));
    return Promise.resolve({ dataUrl: `data:${mimeOf(name)};base64,${b64}` });
  }

  // ---- hooks for the manga service ----

  hooks(): MangaDownloadHooks {
    return {
      savedKeys: async (sourceId, key) => new Set(Object.keys((await this.series(sourceId, key)).saved)),
      counts: async () => {
        const m = new Map<string, number>();
        for (const x of (await this.load()).items) if (x.status === 'done') m.set(ref(x.sourceId, x.key), (m.get(ref(x.sourceId, x.key)) ?? 0) + 1);
        return m;
      },
      offlineChapters: async (sourceId, key) =>
        (await this.load()).items
          .filter((x) => x.status === 'done' && x.sourceId === sourceId && x.key === key)
          .map((x): MangaChapter => ({ ...x.chapter }))
          .sort((a, b) => (b.number ?? 0) - (a.number ?? 0)),
      chaptersRead: (sourceId, key, progress, reading) => this.afterRead(sourceId, key, progress, reading),
      newChapters: async (entry, chapters) => {
        if (!(await this.settings()).autoNew || !chapters.length) return;
        const r = await this.add({ sourceId: entry.sourceId, manga: { key: entry.key, title: entry.title, ...(entry.cover ? { cover: entry.cover } : {}) }, chapters, auto: true });
        if (r.added) this.d.log('info', `manga: ${r.added} new chapter(s) of ${entry.title} queued for download`);
      },
    };
  }

  /**
   * Delete after reading: 'read' deletes a saved chapter once it is read; 'keep' keeps the `keepLast` most recently
   * read saved chapters of the series and deletes older read ones. Unread saved chapters are never touched, nor the
   * chapter open in the reader (`reading`: it goes once the next one is read, like Mihon).
   */
  async afterRead(sourceId: string, key: string, progress: Record<string, MangaChapterProgress>, reading?: string): Promise<void> {
    const s = await this.settings();
    if (s.deleteAfterRead === 'off') return;
    const keep = s.deleteAfterRead === 'keep' ? s.keepLast : 0;
    const read = (await this.load()).items
      .filter((x) => x.status === 'done' && x.sourceId === sourceId && x.key === key && progress[x.chapter.key]?.read === true)
      .sort((a, b) => (progress[b.chapter.key]?.at ?? 0) - (progress[a.chapter.key]?.at ?? 0) || (b.chapter.number ?? 0) - (a.chapter.number ?? 0));
    const n = await this.drop(read.slice(keep).filter((x) => x.chapter.key !== reading));
    if (n) this.d.log('info', `manga: deleted ${n} read chapter download(s)`);
  }
}
