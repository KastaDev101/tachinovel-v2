/**
 * Manhwa › Downloads, the page side. The queue lives in the core (src/core/manga/downloads.ts) and so does its runner
 * (src/core/manga/runner.ts: next chapter, native pages, fill, finish) when the app lets the core drive the native
 * downloader (`downloads.runner` says manga: true, src/core/downloads/core-runners.ts): chapters keep coming with the
 * screen off. This page then only shows the queue (event `manga.dl`) and sends actions; the core moves the queue after
 * each one.
 *
 * Older app builds (and Demo Sources, whose queue lives in this page) run the same runner here: on the phone through
 * the TachiNative plugin's downloader (downloadFiles / cancelDownload / activeDownloads, events
 * galleryDownloadProgress and galleryPowerState), elsewhere every page through fill.
 */
import { effect, signal } from '@preact/signals';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import type { MangaDownloadSettings, MangaDownloadsState, MangaLocalChapter } from '../../core/manga/contract.ts';
import { createMangaRunner, type MangaRunner } from '../../core/manga/runner.ts';
import type { GalleryTransfers, NativeFilesRequest, NativeFilesResult } from '../../core/media/download-runner.ts';
import { callCore } from '../capacitor-client.ts';
import { onCoreEvent } from '../core-events.ts';
import { TachiNative } from '../native/prelude.ts';
import { loadMangaLibrary, mangaCall, mangaDemo, mangaVersion } from './data.ts';
import type { MangaPageImage } from './types.ts';

interface NativeDl {
  downloadFiles(opts: NativeFilesRequest): Promise<NativeFilesResult>;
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

/** Downloads go through the phone's own downloader (not Demo Sources, not the PC shell). */
const useNative = (): boolean => Capacitor.isNativePlatform() && !mangaDemo.peek() && typeof nx.downloadFiles === 'function';

let cellularOnly = false;
let started = false;
/** The core runs the real queue (null: not known yet). */
let coreRuns: boolean | null = null;
/** The page runner: older app builds, and Demo Sources at any time. */
let pageRunner: MangaRunner | null = null;
/** The page runs this queue now (Demo Sources' queue always lives here). */
const pageRuns = (): boolean => mangaDemo.peek() || coreRuns === false;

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

/** The page's native side for the runner (the TachiNative plugin). */
const pageTransfers: Pick<GalleryTransfers, 'files' | 'cancel' | 'active'> = {
  async files(req, onProgress) {
    const sub = nx
      .addListener('galleryDownloadProgress', (e) => {
        if (e.id === req.id && typeof e.fraction === 'number') onProgress(e.fraction, typeof e.bytes === 'number' ? e.bytes : undefined, typeof e.done === 'number' ? e.done : undefined);
      })
      .catch(() => null);
    try {
      return await nx.downloadFiles(req);
    } finally {
      void sub.then((h) => h?.remove());
    }
  },
  cancel: async (id, keep) => {
    await nx.cancelDownload({ id, keep });
    return !keep;
  },
  active: async () => (await nx.activeDownloads()).ids ?? [],
};

function runner(): MangaRunner {
  pageRunner ??= createMangaRunner({
    call: (m, a) => mangaCall(m, a),
    // Read per use: Demo Sources (or the PC shell) have no native side.
    get transfers() {
      return useNative() ? pageTransfers : null;
    },
    cellular: () => cellularOnly && useNative(),
    timers: { set: (ms, fn) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id as number) },
    changed: (saved, state) => {
      if (state) mangaDownloads.value = state;
      if (saved) void loadMangaLibrary().catch(() => undefined);
    },
    progress: setProgress,
    blocked: (why) => {
      mangaDlBlocked.value = why;
    },
  });
  return pageRunner;
}

/** Starts chapters while there is room (the page runner; the core's runner moves after every action by itself). */
export function pump(): void {
  if (pageRuns()) runner().pump();
}

/** Once, when the Manhwa section first opens: who runs the queue, then the page runner or the core's events. */
export function startMangaDownloads(): void {
  if (started) return;
  started = true;
  if (Capacitor.isNativePlatform() && typeof nx.downloadFiles === 'function') {
    // Makes sure the folder exists with its "not in iCloud backups" mark (GalleryDownloadStore.root sets it), even
    // when the core wrote the first page into it.
    void downloadsDir().catch(() => undefined);
  }
  void (async () => {
    const r = await callCore<{ manga?: boolean; manhwa?: { progress?: Record<string, number>; blocked?: string | null } } | null>('downloads.runner').catch(() => null);
    coreRuns = r?.manga === true;
    if (coreRuns) {
      // The core's runner: its progress and holds arrive as events (only while the app is on screen; one catch-up
      // when it comes back).
      mangaDlProgress.value = new Map(Object.entries(r?.manhwa?.progress ?? {}));
      mangaDlBlocked.value = r?.manhwa?.blocked ?? null;
      onCoreEvent('manga.dl', (e) => {
        if (mangaDemo.peek()) return;
        if (e.progress && typeof e.progress === 'object') mangaDlProgress.value = new Map(Object.entries(e.progress as Record<string, number>).filter(([, v]) => typeof v === 'number'));
        mangaDlBlocked.value = typeof e.blocked === 'string' ? e.blocked : null;
        if (e.changed === true) void refreshDownloads(e.saved === true);
      });
    } else if (useNative()) {
      void Promise.resolve(nx.powerState?.())
        .then((p) => takePower(p ?? {}))
        .catch(() => undefined);
      void nx.addListener('galleryPowerState', takePower).catch(() => undefined);
    }
    // A chapter the home server sent to this phone (Settings › Home Server) is a finished download: lists and badges.
    onCoreEvent('vault.pulled', () => {
      if (!mangaDemo.peek()) void refreshDownloads(true);
    });
    // The page runner looks again after the manhwa data changed (an update check may have queued new chapters, delete
    // after reading may have removed some) and when the app comes back to the front. Debounced: the reader saves
    // progress every few seconds.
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
    if (pageRuns()) await runner().start();
    else await refreshDownloads();
  })();
}

function takePower(p: Record<string, unknown>): void {
  const was = cellularOnly;
  cellularOnly = p.cellular === true;
  if (was && !cellularOnly) pump();
}

// ---- actions (screens) ----

/** Queues chapters of a series (by key; locked ones are refused by the core). */
export async function queueChapters(series: { sourceId: string; key: string; title?: string; cover?: string }, chapterKeys: string[]): Promise<{ added: number; locked: number; already: number }> {
  const r = await mangaCall<{ added: number; locked: number; already: number }>('manga.downloads.add', { ...series, chapterKeys });
  await refreshDownloads();
  pump();
  return r;
}

/** The page runner stops these natively (the core's runner does it itself, inside the action). */
async function stopNative(ids: string[], keep: boolean): Promise<void> {
  if (!pageRuns() || !useNative()) return;
  await runner().stop(ids, keep);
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
