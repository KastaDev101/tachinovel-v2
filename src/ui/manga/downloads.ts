/**
 * Manhwa › Downloads, the page side: runs the queue the core keeps (src/core/manga/downloads.ts).
 *
 *   start   asks the core for the next chapter (the core applies each source's own cap; here at most MAX_AT_ONCE)
 *   native  its https pages through the gallery downloader (GalleryDownloader.swift: background URLSession, whole
 *           files moved into place, resume skips saved files; Wi-Fi only = requests never use cellular), several
 *           pages at once within its source's connections and pace, shared natively by the source's chapters
 *   fill    whatever is still missing, fetched by the core (non-https pages, sites that want more headers than the
 *           native side sends, fallback copies)
 *   finish  the core marks it saved only when every page file is on disk
 *
 * Pause / cancel stop a running chapter natively (its files kept for pause). The queue lives in the core, so it
 * carries on after the page or the app restarts (a chapter still running natively is adopted). Demo Sources and the
 * PC shell have no native side: every page goes through fill.
 */
import { effect, signal } from '@preact/signals';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { MangaDownload, MangaDownloadFile, MangaDownloadPlan, MangaDownloadSettings, MangaDownloadsState, MangaLocalChapter } from '../../core/manga/contract.ts';
import { TachiNative } from '../native/prelude.ts';
import { loadMangaLibrary, mangaCall, mangaDemo, mangaVersion } from './data.ts';
import type { MangaPageImage } from './types.ts';

/** Chapters downloading at once in all (each source also has its own cap, in the core). */
const MAX_AT_ONCE = 3;

interface NativeDl {
  downloadFiles(opts: {
    id: string;
    files: { url: string; headers: Record<string, string>; name: string }[];
    cellular?: boolean;
    site?: string;
    connections?: number;
    gapMs?: number;
  }): Promise<{ files: { name: string; bytes: number }[] }>;
  cancelDownload(opts: { id: string; keep?: boolean }): Promise<void>;
  activeDownloads(): Promise<{ ids: string[] }>;
  downloadsDir(): Promise<{ dir: string }>;
  powerState?(): Promise<Record<string, unknown>>;
  addListener(event: string, fn: (e: Record<string, unknown>) => void): Promise<PluginListenerHandle>;
}
const nx = TachiNative as unknown as NativeDl;

/** The core's view (queue, saved series, settings), refreshed after every change. */
export const mangaDownloads = signal<MangaDownloadsState | null>(null);
/** Running chapters' progress, 0-1 (by download id). */
export const mangaDlProgress = signal<ReadonlyMap<string, number>>(new Map());
/** Why nothing new starts (e.g. "Waiting for Wi-Fi"), or null. */
export const mangaDlBlocked = signal<string | null>(null);

const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err));

/** Downloads go through the phone's own downloader (not Demo Sources, not the PC shell). */
const useNative = (): boolean => Capacitor.isNativePlatform() && !mangaDemo.peek() && typeof nx.downloadFiles === 'function';

const running = new Map<string, Promise<void>>();
let cellularOnly = false;
let started = false;
let pumping = false;
let again = false;

function setProgress(id: string, f: number | null): void {
  const next = new Map(mangaDlProgress.peek());
  if (f === null) next.delete(id);
  else next.set(id, Math.max(0, Math.min(1, f)));
  mangaDlProgress.value = next;
}

/**
 * The core's state again (screens re-render; series pages read their chapters' marks from it, useSeriesDownloads);
 * `changed`: saved chapters changed, so the library's counts reload too (no chapter list is fetched again).
 */
export async function refreshDownloads(changed = false): Promise<MangaDownloadsState | null> {
  try {
    const s = await mangaCall<MangaDownloadsState>('manga.downloads.list');
    mangaDownloads.value = s;
    if (changed) void loadMangaLibrary().catch(() => undefined);
    return s;
  } catch {
    return null;
  }
}

/** Once, when the Manhwa section first opens: adopt what runs natively, then start the queue. */
export function startMangaDownloads(): void {
  if (started) return;
  started = true;
  if (useNative()) {
    // Makes sure the folder exists with its "not in iCloud backups" mark (GalleryDownloadStore.root sets it), even
    // when the core wrote the first page into it.
    void downloadsDir().catch(() => undefined);
    void Promise.resolve(nx.powerState?.())
      .then((p) => takePower(p ?? {}))
      .catch(() => undefined);
    void nx.addListener('galleryPowerState', takePower).catch(() => undefined);
    void nx
      .addListener('galleryDownloadProgress', (e) => {
        const id = typeof e.id === 'string' ? e.id : '';
        if (!running.has(id) || typeof e.fraction !== 'number') return;
        setProgress(id, e.fraction * (nativeShare.get(id) ?? 1));
        // The core keeps pages-saved so the queue screen shows it after a restart (it writes at most every 5 s).
        if (typeof e.done === 'number') void mangaCall('manga.downloads.progress', { id, saved: e.done, ...(typeof e.bytes === 'number' ? { bytes: e.bytes } : {}) }).catch(() => undefined);
      })
      .catch(() => undefined);
  }
  // The queue looks again after the manhwa data changed (an update check may have queued new chapters, delete after
  // reading may have removed some) and when the app comes back to the front. Debounced: the reader saves progress
  // every few seconds.
  let soon = 0;
  const later = (): void => {
    window.clearTimeout(soon);
    soon = window.setTimeout(pump, 1500);
  };
  effect(() => {
    void mangaVersion.value;
    later();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') later();
  });
  void (async () => {
    const active = useNative() ? ((await nx.activeDownloads().catch(() => ({ ids: [] as string[] }))).ids ?? []) : [];
    const r = await mangaCall<{ running: string[] }>('manga.downloads.recover', { active }).catch(() => ({ running: [] as string[] }));
    // Still running natively since before the page restarted: followed to the end.
    for (const id of r.running) adopt(id);
    await refreshDownloads();
    pump();
  })();
}

function takePower(p: Record<string, unknown>): void {
  const was = cellularOnly;
  cellularOnly = p.cellular === true;
  if (was && !cellularOnly) pump();
}

/** Starts chapters while there is room (call after anything that may have freed a slot or queued a chapter). */
export function pump(): void {
  if (pumping) {
    again = true;
    return;
  }
  pumping = true;
  void (async () => {
    try {
      do {
        again = false;
        const s = await refreshDownloads();
        if (!s || s.paused) {
          mangaDlBlocked.value = s?.paused ? 'Paused' : null;
          break;
        }
        if (s.settings.wifiOnly && cellularOnly && useNative()) {
          mangaDlBlocked.value = 'Waiting for Wi-Fi';
          break;
        }
        mangaDlBlocked.value = null;
        while (running.size < MAX_AT_ONCE) {
          const next = await mangaCall<{ item: MangaDownload; plan: MangaDownloadPlan } | null>('manga.downloads.start', { max: MAX_AT_ONCE }).catch(() => null);
          if (!next) break;
          launch(next.item.id, () => run(next.item, next.plan, s.settings));
        }
      } while (again);
    } finally {
      pumping = false;
      await refreshDownloads();
    }
  })();
}

function launch(id: string, work: () => Promise<void>): void {
  if (running.has(id)) return;
  setProgress(id, 0);
  const p = work()
    .catch(() => undefined)
    .finally(() => {
      running.delete(id);
      nativeShare.delete(id);
      setProgress(id, null);
      void refreshDownloads(true).then(() => pump());
    });
  running.set(id, p);
}

/** Share of a chapter's pages the native side downloads (its progress is scaled to it). */
const nativeShare = new Map<string, number>();

async function run(item: MangaDownload, plan: MangaDownloadPlan, settings: MangaDownloadSettings): Promise<void> {
  try {
    const native = useNative() ? plan.files.filter((f) => !f.core) : [];
    if (native.length) {
      nativeShare.set(item.id, native.length / Math.max(1, plan.files.length));
      const site = { site: `manga:${item.sourceId}`, connections: plan.connections ?? 2, gapMs: plan.gapMs ?? 0 };
      await nativeFiles(item.id, native, settings, site);
    }
    // Every page not on disk yet (all of them off the phone; non-https ones and native failures on it). The core's
    // own requests can't be kept off cellular, so with Wi-Fi Only they wait for Wi-Fi.
    if (settings.wifiOnly && cellularOnly && useNative()) throw Object.assign(new Error('Waiting for Wi-Fi'), { code: 'NETWORK' });
    await fill(item.id);
    await mangaCall('manga.downloads.finish', { id: item.id, ok: true });
  } catch (err) {
    const code = codeOf(err);
    // Paused or cancelled: the core already moved it (finish only fails a chapter still marked running).
    await mangaCall('manga.downloads.finish', { id: item.id, ok: false, error: messageOf(err), code: code || 'NETWORK' }).catch(() => undefined);
  }
}

/** The native part; a failure the core's own fetch may still get past falls through to fill. */
async function nativeFiles(id: string, files: MangaDownloadFile[], settings: MangaDownloadSettings, site: { site: string; connections: number; gapMs: number }): Promise<void> {
  const list = files.map((f) => ({ url: f.url, headers: f.headers ?? {}, name: f.name }));
  for (let round = 0; round < 3; round++) {
    try {
      await nx.downloadFiles({ id, files: list, cellular: !settings.wifiOnly, ...site });
      return;
    } catch (err) {
      const code = codeOf(err);
      if (code === 'BUSY') {
        await waitNative(id);
        continue;
      }
      if (code === 'CANCELLED') throw err;
      // HTTP_403 and the like: the core retries those pages with all of the source's headers and its fallback copies.
      if (/^HTTP_\d+$/.test(code) || code === 'HTML' || code === 'EMPTY' || code === 'INSECURE' || code === 'INVALID_ARGS') return;
      throw err;
    }
  }
}

async function waitNative(id: string): Promise<void> {
  for (let i = 0; i < 1800; i++) {
    const ids = (await nx.activeDownloads().catch(() => ({ ids: [] as string[] }))).ids ?? [];
    if (!ids.includes(id)) return;
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function fill(id: string): Promise<void> {
  const r = await mangaCall<{ saved: number; missing: number }>('manga.downloads.fill', { id });
  if (r.missing > 0) throw Object.assign(new Error(`${r.missing} pages didn’t download`), { code: 'INCOMPLETE' });
}

/** A chapter the native side was still downloading when the page restarted: followed, then finished. */
function adopt(id: string): void {
  launch(id, async () => {
    const next = await mangaCall<{ item: MangaDownload; plan: MangaDownloadPlan } | null>('manga.downloads.start', { id });
    if (!next) return;
    const s = mangaDownloads.peek()?.settings ?? (await mangaCall<MangaDownloadSettings>('manga.downloads.settings'));
    await run(next.item, next.plan, s);
  });
}

// ---- actions (screens) ----

/** Queues chapters of a series (by key; locked ones are refused by the core). */
export async function queueChapters(series: { sourceId: string; key: string; title?: string; cover?: string }, chapterKeys: string[]): Promise<{ added: number; locked: number; already: number }> {
  const r = await mangaCall<{ added: number; locked: number; already: number }>('manga.downloads.add', { ...series, chapterKeys });
  await refreshDownloads();
  pump();
  return r;
}

async function stopNative(ids: string[], keep: boolean): Promise<void> {
  if (!useNative()) return;
  await Promise.all(ids.map((id) => nx.cancelDownload({ id, keep }).catch(() => undefined)));
}

export async function pauseDownloads(ids?: string[]): Promise<void> {
  const r = await mangaCall<{ running: string[] }>('manga.downloads.pause', ids ? { ids } : undefined);
  await stopNative(r.running, true);
  await refreshDownloads();
  pump();
}

export async function resumeDownloads(ids?: string[]): Promise<void> {
  await mangaCall('manga.downloads.resume', ids ? { ids } : undefined);
  await refreshDownloads();
  pump();
}

export async function retryDownloads(ids?: string[]): Promise<void> {
  await mangaCall('manga.downloads.retry', ids ? { ids } : undefined);
  await refreshDownloads();
  pump();
}

export async function cancelDownloads(ids: string[]): Promise<void> {
  const r = await mangaCall<{ running: string[] }>('manga.downloads.cancel', { ids });
  await stopNative(r.running, false);
  await refreshDownloads();
  pump();
}

export async function reorderDownloads(ids: string[]): Promise<void> {
  await mangaCall('manga.downloads.reorder', { ids });
  await refreshDownloads();
}

export async function deleteDownloads(args: { sourceId: string; key: string; chapterKeys?: string[] } | { all: true }): Promise<number> {
  const r = await mangaCall<{ removed: number }>('manga.downloads.delete', args);
  await refreshDownloads(true);
  return r.removed;
}

export async function setDownloadSettings(patch: Partial<MangaDownloadSettings>): Promise<void> {
  await mangaCall('manga.downloads.settings', patch);
  await refreshDownloads(true);
  pump();
}

// ---- reading ----

let dirP: Promise<string> | null = null;
function downloadsDir(): Promise<string> {
  dirP ??= nx
    .downloadsDir()
    .then((r) => r.dir.replace(/\/+$/, ''))
    .catch((err: unknown) => {
      dirP = null;
      throw err;
    });
  return dirP;
}

/**
 * A saved chapter's pages, or null when it isn't saved (then it streams as usual). On the phone each page is its
 * file through Capacitor's file URL (whole images, like gallery photos); elsewhere its bytes from the core.
 */
export async function savedChapterPages(sourceId: string, key: string, chapterKey: string): Promise<MangaPageImage[] | null> {
  const local = await mangaCall<MangaLocalChapter | null>('manga.downloads.local', { sourceId, key, chapterKey }).catch(() => null);
  if (!local?.pages.length) return null;
  const dir = useNative() ? await downloadsDir().catch(() => null) : null;
  const out: MangaPageImage[] = [];
  for (const p of local.pages) {
    if (p.text !== undefined || !p.name) {
      out.push({ index: p.index, url: '', text: p.text ?? '' });
      continue;
    }
    const ref = { id: local.id, name: p.name };
    const url = dir ? Capacitor.convertFileSrc(`file://${dir}/${local.id}/${p.name}`) : (await mangaCall<{ dataUrl: string }>('manga.downloads.image', ref).catch(() => null))?.dataUrl;
    if (!url) return null;
    out.push({ index: p.index, url, local: ref });
  }
  return out;
}

// ---- labels ----

export function bytesLabel(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} KB`;
  return `${n} B`;
}
