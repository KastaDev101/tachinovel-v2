/**
 * Screen-off downloads (owner 2026-12-13: "i just need it to work with the screen off"): each download queue tells the
 * native host when it has work (waiting or running) and when it has none, through `__native.downloads.setActive`
 * (native-api.ts). While any queue has work and the app is in the background, native keeps the app running
 * (DownloadKeepAlive.swift: silent mixable audio, nothing on the lock screen).
 *
 * Calls cross only on changes. App builds without the member are fine (optional chaining; nothing happens).
 *
 *   gallery  ERO › Downloads (media/download-runner.ts `busy`; on app builds whose core can't drive the native
 *            downloader the page runs it and reports through the core method downloads.active)
 *   manga    Manhwa › Downloads (manga/downloads.ts `busy`)
 *   anime    Anime › Downloads (anime/downloads.ts `busy`)
 *   novels   Web Novels downloads (v1's DownloadService in this core: watchNovelDownloads below)
 */
import type { NativeDownloadKind, NativeHost } from './native-api.ts';

export type DownloadKind = NativeDownloadKind;
export const DOWNLOAD_KINDS: readonly DownloadKind[] = ['gallery', 'manga', 'anime', 'novels'];

export const isDownloadKind = (v: unknown): v is DownloadKind => typeof v === 'string' && (DOWNLOAD_KINDS as readonly string[]).includes(v);

export interface DownloadActivity {
  /** Reports a change of `kind` to native (a repeat of the last value is dropped). */
  set(kind: DownloadKind, active: boolean): void;
  /** The last value reported per kind (diagnostics, tests). */
  state(): Record<DownloadKind, boolean>;
  /** Some queue has work. */
  any(): boolean;
  /**
   * A queue item moved (bytes arrived, a page saved, an item finished): the keep-alive's stall check counts only these
   * (at most one call to native every 5 s).
   */
  moved(): void;
}

export function createDownloadActivity(host: Pick<NativeHost, 'downloads'>, log?: (line: string) => void, clock: () => number = () => Date.now()): DownloadActivity {
  const now: Record<DownloadKind, boolean> = { gallery: false, manga: false, anime: false, novels: false };
  let lastMoved = -Infinity;
  return {
    set(kind, active) {
      if (!isDownloadKind(kind) || now[kind] === active) return;
      now[kind] = active;
      try {
        host.downloads?.setActive(kind, active);
      } catch (err) {
        log?.(`downloads.setActive(${kind}) failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    state: () => ({ ...now }),
    any: () => DOWNLOAD_KINDS.some((k) => now[k]),
    moved() {
      const t = clock();
      if (t - lastMoved < 5000) return;
      lastMoved = t;
      try {
        host.downloads?.progress?.();
      } catch {
        // an older build: no stall check to feed
      }
    },
  };
}

/** The parts of v1's DownloadService (vendor/v1/src/script/services/downloads.ts) the watcher uses. */
export interface NovelDownloadQueue {
  enqueue(novel: { pluginId: string; path: string }, chapterPaths: readonly string[]): void;
  /** The running worker's promise, or a fresh resolved one when no worker runs. */
  idle(): Promise<void>;
}

/**
 * Web Novels: active while v1's download worker runs. Every chapter gets in through `enqueue` (taps, smart downloads,
 * the launch resume, retries), which starts the worker at once; the worker ends when the queue is empty or paused
 * (network down, full iPhone). `idle()` hands back the same promise while a worker runs and a new resolved one when
 * none does, which is how "running" is read without touching v1. Returns the check (run it again after anything else
 * that may start the worker).
 */
export function watchNovelDownloads(queue: NovelDownloadQueue, report: (active: boolean) => void): () => void {
  let waiting = false;
  const running = (): boolean => queue.idle() === queue.idle();
  const check = (): void => {
    if (!running()) {
      report(false);
      return;
    }
    report(true);
    if (waiting) return;
    waiting = true;
    const again = (): void => {
      waiting = false;
      check();
    };
    void queue.idle().then(again, again);
  };
  const enqueue = queue.enqueue.bind(queue);
  queue.enqueue = (novel, chapterPaths) => {
    enqueue(novel, chapterPaths);
    check();
  };
  check();
  return check;
}
