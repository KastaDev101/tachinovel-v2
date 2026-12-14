/**
 * Anime downloads, the runner: feeds the native downloader (AnimeAssetDownloads.swift) one episode at a time from the
 * engine's queue (downloads.ts). It runs in the core (core.ts: `__native.animeTransfers`, native timers), so the next
 * episode starts with the screen off and the page frozen. Demo mode runs it in the page with a made-up transfer
 * (src/ui/anime/downloads.ts), and so do app builds whose core can't drive the native downloader.
 *
 *   anime.downloads.start  → the episode's stream, audio and quality (subtitle + skip times saved)
 *   native start           → saves it in app storage (excluded from backup); "progress" / "finished" events
 *   anime.downloads.finish → saved, or failed (connection troubles are tried again, at most 3 times)
 *
 * After a relaunch the native side is asked what became of the downloads the engine thinks are running (a background
 * transfer may have finished, or carried on, while the app was closed).
 */
import type { AnimeDownload, AnimeDownloadPlan, AnimeDownloadsState } from './contract.ts';
import type { AnimeNativeState, CoreAnimeTransfers } from '../downloads/transfers.ts';
import { NO_SPACE } from '../download-codes.ts';
import { every, type Timers } from '../downloads/timers.ts';

export interface AnimeFinished {
  id: string;
  ok: boolean;
  path?: string;
  bytes?: number;
  error?: string;
  code?: string;
}
export type AnimeNotice = { kind: 'no-space' } | { kind: 'failed'; episode: number; name: string };

export interface AnimeRunnerDeps {
  /** The engine's calls (anime.downloads.list / start / progress / finish / sweep). */
  call<T>(method: string, args?: unknown): Promise<T>;
  /** The native downloader; null = a made-up transfer (demo mode). */
  native: (CoreAnimeTransfers & { prune?(keep: string[]): Promise<{ removed: number; bytes: number }> }) | null;
  timers: Timers;
  now(): number;
  /** The queue changed. */
  changed(): void;
  progress(id: string, fraction: number | null): void;
  /** Something worth a toast (a full iPhone, an episode that couldn't be saved). */
  notice(n: AnimeNotice): void;
  /** Bytes arrived or an episode finished: the screen-off keep-alive's sign of life. */
  moved?(): void;
  log?(level: 'info' | 'warn', message: string): void;
  /** false: nothing can save files here (a browser, an older app without the native downloader): no start. */
  canRun?(): boolean;
}

const formatBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

export function createAnimeRunner(d: AnimeRunnerDeps) {
  let pumping: Promise<void> | null = null;
  let again = false;
  let retryTimer: unknown = null;
  const demo = new Map<string, { stop(): void }>();

  const list = (): Promise<AnimeDownloadsState | null> => d.call<AnimeDownloadsState>('anime.downloads.list').catch(() => null);

  const stopDemo = (id: string): void => {
    demo.get(id)?.stop();
    demo.delete(id);
  };

  /** A transfer ended (native "finished", a reconcile, a start that failed, or the made-up one). */
  async function finished(e: AnimeFinished): Promise<void> {
    d.progress(e.id, null);
    d.moved?.();
    try {
      const item = await d.call<AnimeDownload | null>('anime.downloads.finish', {
        id: e.id,
        ok: e.ok,
        ...(e.path ? { file: e.path } : {}),
        ...(typeof e.bytes === 'number' ? { bytes: e.bytes } : {}),
        ...(e.error ? { error: e.error } : {}),
        ...(e.code ? { code: e.code } : {}),
      });
      if (item?.status === 'queued' && e.code === NO_SPACE) d.notice({ kind: 'no-space' });
      else if (item?.status === 'failed') d.notice({ kind: 'failed', episode: item.episode, name: item.name });
    } catch {
      // the next reconcile sees it
    }
    d.changed();
    kick();
  }

  /** The engine's "running" downloads against what the app really has (after a relaunch). */
  const reconcile = async (): Promise<void> => {
    const native = d.native;
    if (!native) return;
    const s = await list();
    const running = (s?.items ?? []).filter((x) => x.status === 'running').map((x) => x.id);
    if (!running.length) return;
    let states: AnimeNativeState[];
    try {
      states = await native.state(running);
    } catch {
      return;
    }
    for (const n of states) {
      if (n.status === 'running' || n.status === 'paused') {
        if (typeof n.fraction === 'number') d.progress(n.id, n.fraction);
        continue;
      }
      const ok = n.status === 'done' && !!n.path;
      await d
        .call('anime.downloads.finish', {
          id: n.id,
          ok,
          ...(ok ? { file: n.path, bytes: n.bytes ?? 0 } : { error: n.error ?? 'The app closed during the download', code: n.code ?? 'INTERRUPTED' }),
        })
        .catch(() => undefined);
    }
    d.changed();
  };

  /** Wakes the runner when the earliest retry pause ends. */
  const scheduleRetry = (s: AnimeDownloadsState): void => {
    const at = Math.min(...s.items.filter((x) => x.status === 'queued' && x.retryAt).map((x) => x.retryAt as number));
    if (!Number.isFinite(at)) return;
    if (retryTimer !== null) d.timers.clear(retryTimer);
    retryTimer = d.timers.set(Math.max(1000, at - d.now()), () => {
      retryTimer = null;
      kick();
    });
  };

  /** Demo mode: a made-up transfer of a few seconds. */
  const simulate = (id: string): void => {
    let p = 0;
    d.progress(id, 0);
    const t = every(d.timers, 400, () => {
      p = Math.min(1, p + 0.25);
      d.progress(id, p);
      if (p < 1) return;
      stopDemo(id);
      void finished({ id, ok: true, path: `file:///demo/AnimeDownloads/${id}/episode.movpkg`, bytes: 180_000_000 });
    });
    demo.set(id, t);
  };

  async function pump(): Promise<void> {
    if (d.canRun && !d.canRun()) return;
    let s = await list();
    if (!s) return;
    const native = d.native;
    const running = s.items.filter((x) => x.status === 'running');
    if (running.length) {
      if (!native) {
        // Demo: a transfer cut short by a reload starts again.
        for (const x of running) if (!demo.has(x.id)) simulate(x.id);
        return;
      }
      // A transfer that ended while nobody listened (or is gone): settled here, then the queue moves on.
      await reconcile();
      s = (await list()) ?? s;
      if (s.items.some((x) => x.status === 'running')) return;
    }
    let next: { item: AnimeDownload; plan: AnimeDownloadPlan } | null;
    try {
      next = await d.call<{ item: AnimeDownload; plan: AnimeDownloadPlan } | null>('anime.downloads.start');
    } catch {
      // That episode was marked failed (or queued for a later try): the next one, after a breath.
      d.changed();
      d.timers.set(1500, kick);
      return;
    }
    if (!next) return scheduleRetry(s);
    d.changed();
    const plan = next.plan;
    if (!native) return simulate(plan.id);
    try {
      await native.start({
        id: plan.id,
        url: plan.url,
        headers: plan.headers,
        audio: plan.audio,
        ...(plan.maxHeight ? { maxHeight: plan.maxHeight } : {}),
        cellular: !s.wifiOnly,
        title: plan.title,
      });
      d.progress(plan.id, 0);
    } catch (err) {
      const e = err as { message?: string; code?: string };
      await finished({ id: plan.id, ok: false, error: e.message ?? 'The download couldn’t start', code: e.code ?? 'UNSUPPORTED' });
    }
  }

  /** Starts the next download when none is running (serialized; a call while busy runs once more after). */
  function kick(): void {
    if (pumping) {
      again = true;
      return;
    }
    pumping = pump()
      .catch(() => undefined)
      .finally(() => {
        pumping = null;
        if (again) {
          again = false;
          kick();
        }
      });
  }

  return {
    /** Reconciles with the native side, deletes saved episodes the engine doesn't know (once), then starts. */
    async start(): Promise<void> {
      const native = d.native;
      if (native) {
        await reconcile();
        // Never against a list that didn't load: then nothing is touched.
        const s = await list();
        if (s && Array.isArray(s.items) && native.prune) {
          const r = await native.prune(s.items.map((x) => x.id)).catch(() => null);
          if (r && r.removed > 0) d.log?.('info', `anime downloads: deleted ${r.removed} saved episode${r.removed === 1 ? '' : 's'} not in the list (${formatBytes(r.bytes)})`);
        }
      }
      kick();
    },
    kick,
    finished,
    /** Native "progress". */
    onProgress(e: { id?: unknown; fraction?: unknown; bytes?: unknown }): void {
      if (typeof e.id !== 'string' || typeof e.fraction !== 'number') return;
      d.progress(e.id, e.fraction);
      d.moved?.();
      void d.call('anime.downloads.progress', { id: e.id, progress: e.fraction, ...(typeof e.bytes === 'number' ? { bytes: e.bytes } : {}) }).catch(() => undefined);
    },
    /** Delete after watched: the engine drops what was watched; their files go here. Returns the ids removed. */
    async sweep(settled: boolean): Promise<string[]> {
      const r = await d.call<{ removed: string[] }>('anime.downloads.sweep', { settled });
      if (!r.removed.length) return r.removed;
      for (const id of r.removed) {
        stopDemo(id);
        d.progress(id, null);
      }
      if (d.native) await d.native.remove(r.removed).catch(() => undefined);
      d.changed();
      return r.removed;
    },
    /** Pauses a running transfer natively (the engine's pause is the caller's). */
    async pauseNative(id: string): Promise<void> {
      if (d.native) await d.native.pause(id).catch(() => undefined);
      else stopDemo(id);
    },
    /** Carries on a paused transfer where it stopped, when it is still there. */
    async resumeNative(id: string): Promise<boolean> {
      return d.native ? await d.native.resume(id).catch(() => false) : false;
    },
    /** Stops transfers and deletes what they saved. */
    async removeNative(ids: string[]): Promise<void> {
      for (const id of ids) {
        stopDemo(id);
        d.progress(id, null);
      }
      if (d.native) await d.native.remove(ids).catch(() => undefined);
    },
  };
}

export type AnimeRunner = ReturnType<typeof createAnimeRunner>;
