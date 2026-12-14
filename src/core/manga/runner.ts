/**
 * Manhwa › Downloads, the runner: moves the queue the engine keeps (downloads.ts) chapter by chapter. It runs in the
 * core (core.ts, `__native.transfers` + native timers), so chapters keep coming with the screen off and the page
 * frozen. Demo Sources and app builds whose core can't drive the native downloader run the same code in the page
 * (src/ui/manga/downloads.ts).
 *
 *   start   the next chapter (the engine applies each source's own cap; here at most MAX_AT_ONCE)
 *   native  its https pages through the gallery downloader (GalleryDownloader.swift: background URLSession, whole
 *           files moved into place, resume skips saved files; Wi-Fi only = requests never use cellular), several
 *           pages at once within its source's connections and pace, shared natively by the source's chapters
 *   fill    whatever is still missing, fetched by the core (non-https pages, sites that want more headers than the
 *           native side sends, fallback copies)
 *   finish  the engine marks it saved only when every page file is on disk
 */
import type { MangaDownload, MangaDownloadFile, MangaDownloadPlan, MangaDownloadSettings, MangaDownloadsState } from './contract.ts';
import type { GalleryTransfers } from '../media/download-runner.ts';
import { FOREGROUND_ONLY, FOREGROUND_ONLY_MESSAGE } from '../download-codes.ts';
import { sleep, type Timers } from '../downloads/timers.ts';

/** Chapters downloading at once in all (each source also has its own cap, in the engine). */
export const MAX_AT_ONCE = 3;

export interface MangaRunnerDeps {
  /** The engine's calls (manga.downloads.list / start / recover / progress / fill / finish / settings). */
  call<T>(method: string, args?: unknown): Promise<T>;
  /** null: every page through fill (Demo Sources, the PC shell). */
  transfers: Pick<GalleryTransfers, 'files' | 'cancel' | 'active'> | null;
  /** Online through cellular only (GalleryPower.swift). */
  cellular(): boolean;
  timers: Timers;
  /** The queue as just read (`saved`: saved chapters changed too, so the library's counts follow). */
  changed(saved: boolean, state: MangaDownloadsState | null): void;
  /** A running chapter's progress 0-1, or null when it stopped. */
  progress(id: string, fraction: number | null): void;
  /** Why nothing new starts ("Paused", "Waiting for Wi-Fi"), or null. */
  blocked(why: string | null): void;
  /** A page arrived or a chapter finished: the screen-off keep-alive's sign of life. */
  moved?(): void;
  /** Steps that need the app on screen were refused since `mark` (src/core/downloads/foreground.ts). */
  foreground?: { mark(): number; refusedSince(mark: number): boolean };
}

const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err));

export function createMangaRunner(d: MangaRunnerDeps) {
  const running = new Map<string, Promise<void>>();
  /** Share of a chapter's pages the native side downloads (its progress is scaled to it). */
  const nativeShare = new Map<string, number>();
  let settings: MangaDownloadSettings | null = null;
  let pumping = false;
  let again = false;

  const refresh = async (saved = false): Promise<MangaDownloadsState | null> => {
    const s = await d.call<MangaDownloadsState>('manga.downloads.list').catch(() => null);
    if (s) settings = s.settings;
    d.changed(saved, s);
    return s;
  };

  const waitNative = async (id: string): Promise<void> => {
    for (let i = 0; i < 1800; i++) {
      const ids = (await d.transfers?.active().catch(() => [] as string[])) ?? [];
      if (!ids.includes(id)) return;
      await sleep(d.timers, 2000);
    }
  };

  /** The native part; a failure the engine's own fetch may still get past falls through to fill. */
  const nativeFiles = async (id: string, files: MangaDownloadFile[], s: MangaDownloadSettings, site: { site: string; connections: number; gapMs: number }): Promise<void> => {
    const t = d.transfers;
    if (!t) return;
    const list = files.map((f) => ({ url: f.url, headers: f.headers ?? {}, name: f.name }));
    for (let round = 0; round < 3; round++) {
      try {
        await t.files({ id, files: list, cellular: !s.wifiOnly, ...site }, (fraction, bytes, done) => {
          d.progress(id, fraction * (nativeShare.get(id) ?? 1));
          d.moved?.();
          // The engine keeps pages-saved so the queue screen shows it after a restart (it writes at most every 5 s).
          if (typeof done === 'number') void d.call('manga.downloads.progress', { id, saved: done, ...(typeof bytes === 'number' ? { bytes } : {}) }).catch(() => undefined);
        });
        return;
      } catch (err) {
        const code = codeOf(err);
        if (code === 'BUSY') {
          await waitNative(id);
          continue;
        }
        if (code === 'CANCELLED') throw err;
        // HTTP_403 and the like: the engine retries those pages with all of the source's headers and its fallback copies.
        if (/^HTTP_\d+$/.test(code) || code === 'HTML' || code === 'EMPTY' || code === 'INSECURE' || code === 'INVALID_ARGS') return;
        throw err;
      }
    }
  };

  const fill = async (id: string): Promise<void> => {
    const r = await d.call<{ saved: number; missing: number }>('manga.downloads.fill', { id });
    if (r.missing > 0) throw Object.assign(new Error(`${r.missing} pages didn’t download`), { code: 'INCOMPLETE' });
  };

  const run = async (item: MangaDownload, plan: MangaDownloadPlan, s: MangaDownloadSettings): Promise<void> => {
    const mark = d.foreground?.mark() ?? 0;
    try {
      const native = d.transfers ? plan.files.filter((f) => !f.core) : [];
      if (native.length) {
        nativeShare.set(item.id, native.length / Math.max(1, plan.files.length));
        const site = { site: `manga:${item.sourceId}`, connections: plan.connections ?? 2, gapMs: plan.gapMs ?? 0 };
        await nativeFiles(item.id, native, s, site);
      }
      // Every page not on disk yet (all of them without a native side; non-https ones and native failures with it).
      // The engine's own requests can't be kept off cellular, so with Wi-Fi Only they wait for Wi-Fi.
      if (s.wifiOnly && d.cellular() && d.transfers) throw Object.assign(new Error('Waiting for Wi-Fi'), { code: 'NETWORK' });
      await fill(item.id);
      await d.call('manga.downloads.finish', { id: item.id, ok: true });
    } catch (err) {
      // A page only the app on screen can load: the chapter waits for the app (no try used).
      const deferred = d.foreground?.refusedSince(mark) === true && codeOf(err) !== 'CANCELLED';
      const code = deferred ? FOREGROUND_ONLY : codeOf(err) || 'NETWORK';
      // Paused or cancelled: the engine already moved it (finish only fails a chapter still marked running).
      await d.call('manga.downloads.finish', { id: item.id, ok: false, error: deferred ? FOREGROUND_ONLY_MESSAGE : messageOf(err), code }).catch(() => undefined);
    }
  };

  const launch = (id: string, work: () => Promise<void>): void => {
    if (running.has(id)) return;
    d.progress(id, 0);
    const p = work()
      .catch(() => undefined)
      .finally(() => {
        running.delete(id);
        nativeShare.delete(id);
        d.progress(id, null);
        d.moved?.();
        void refresh(true).then(() => pump());
      });
    running.set(id, p);
  };

  /** A chapter the native side was still downloading after a restart: followed, then finished. */
  const adopt = (id: string): void => {
    launch(id, async () => {
      const next = await d.call<{ item: MangaDownload; plan: MangaDownloadPlan } | null>('manga.downloads.start', { id });
      if (!next) return;
      const s = settings ?? (await d.call<MangaDownloadSettings>('manga.downloads.settings'));
      await run(next.item, next.plan, s);
    });
  };

  /** Starts chapters while there is room (after anything that may have freed a slot or queued a chapter). */
  function pump(): void {
    if (pumping) {
      again = true;
      return;
    }
    pumping = true;
    void (async () => {
      try {
        do {
          again = false;
          const s = await refresh();
          if (!s || s.paused) {
            d.blocked(s?.paused ? 'Paused' : null);
            break;
          }
          if (s.settings.wifiOnly && d.cellular() && d.transfers) {
            d.blocked('Waiting for Wi-Fi');
            break;
          }
          d.blocked(null);
          while (running.size < MAX_AT_ONCE) {
            const next = await d.call<{ item: MangaDownload; plan: MangaDownloadPlan } | null>('manga.downloads.start', { max: MAX_AT_ONCE }).catch(() => null);
            if (!next) break;
            launch(next.item.id, () => run(next.item, next.plan, s.settings));
          }
        } while (again);
      } finally {
        pumping = false;
        const s = await refresh();
        schedule(s);
      }
    })();
  }

  /** Wakes the runner when the earliest retry pause ends (the engine skips chapters still waiting). */
  let wakeTimer: unknown = null;
  const schedule = (s: MangaDownloadsState | null): void => {
    if (wakeTimer !== null) d.timers.clear(wakeTimer);
    wakeTimer = null;
    if (!s || s.paused) return;
    const at = Math.min(...s.queue.filter((x) => x.status === 'queued' && x.retryAt).map((x) => x.retryAt as number));
    if (!Number.isFinite(at)) return;
    wakeTimer = d.timers.set(Math.max(1000, at - Date.now()), () => {
      wakeTimer = null;
      pump();
    });
  };

  return {
    /** Adopts what still runs natively after a restart, then starts the queue. */
    async start(): Promise<void> {
      const active = d.transfers ? await d.transfers.active().catch(() => [] as string[]) : [];
      const r = await d.call<{ running: string[] }>('manga.downloads.recover', { active }).catch(() => ({ running: [] as string[] }));
      // Still running natively since before the restart: followed to the end.
      for (const id of r.running) adopt(id);
      await refresh();
      pump();
    },
    pump,
    /** Stops these chapters natively (pause keeps their files, cancel deletes them). */
    async stop(ids: string[], keep: boolean): Promise<void> {
      const t = d.transfers;
      if (!t) return;
      await Promise.all(ids.map((id) => t.cancel(id, keep).catch(() => undefined)));
    },
    running: (): string[] => [...running.keys()],
  };
}

export type MangaRunner = ReturnType<typeof createMangaRunner>;
