/**
 * Anime downloads on the page: the queue the core keeps (src/core/anime/downloads.ts) and the actions the screens use
 * (download, pause, resume, delete). The runner that feeds the native downloader one episode at a time
 * (src/core/anime/runner.ts) runs in the core when the app lets it drive the downloader there (`downloads.runner`
 * says anime: true; src/core/downloads/core-runners.ts), so the next episode starts with the screen off; this page
 * then shows its events (`anime.dl`). Older app builds (the AnimeDownloads plugin, AnimeAssetDownloads.swift) and
 * demo mode (a made-up transfer) run the same runner here.
 *
 * Auto-download and delete after watched are the core's rules (anime.downloads.autoNew / sweep); this side deletes
 * the files of what the core dropped (sweepWatchedDownloads: at start, when the player closes, after an update check)
 * and starts the queue the update check filled.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { computed, signal } from '@preact/signals';
import { showToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';
import { onCoreEvent } from '../core-events.ts';
import type { AnimeCue, AnimeDownload, AnimeDownloadsState, AnimeQuality, AnimeSources } from '../../core/anime/contract.ts';
import { createAnimeRunner, type AnimeNotice, type AnimeRunner } from '../../core/anime/runner.ts';
import type { CoreAnimeTransfers } from '../../core/downloads/transfers.ts';
import { firstStream, qualityCap } from '../../core/anime/playback.ts';
import { animeCall, animeDemo } from './data.ts';

export interface NativeDownloadState {
  id: string;
  status: 'running' | 'paused' | 'done' | 'failed' | 'missing';
  fraction?: number;
  path?: string;
  bytes?: number;
  error?: string;
  code?: string;
}

interface AnimeDownloadsPlugin {
  /** Starts saving one episode (resolves once the transfer is under way). */
  start(opts: { id: string; url: string; headers: Record<string, string>; audio: 'sub' | 'dub'; maxHeight?: number; cellular: boolean; title: string }): Promise<{ started: boolean }>;
  pause(opts: { id: string }): Promise<{ paused: boolean }>;
  resume(opts: { id: string }): Promise<{ resumed: boolean }>;
  /** Stops a transfer and deletes what it saved. */
  cancel(opts: { id: string }): Promise<void>;
  /** Deletes saved episodes (and stops their transfers). */
  remove(opts: { ids: string[] }): Promise<{ removed: number }>;
  state(opts: { ids: string[] }): Promise<{ items: NativeDownloadState[] }>;
  usage(): Promise<{ bytes: number }>;
  /** Deletes saved episodes whose id isn't in `keep` (the core's whole list); running transfers are kept. */
  prune(opts: { keep: string[] }): Promise<{ removed: number; bytes: number }>;
  addListener(event: 'progress', cb: (e: { id: string; fraction: number; bytes?: number }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'finished', cb: (e: { id: string; ok: boolean; path?: string; bytes?: number; error?: string; code?: string }) => void): Promise<PluginListenerHandle>;
}

const AnimeDownloadsNative = registerPlugin<AnimeDownloadsPlugin>('AnimeDownloads');

/** The app can save episodes (the plugin is there and the demo isn't on). */
export function nativeDownloadsAvailable(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AnimeDownloads') && !animeDemo.peek();
}

/** The queue and the saved episodes (newest first); null until loaded. */
export const animeDownloads = signal<AnimeDownloadsState | null>(null);
/** Live progress of running downloads (0..1), between the core's saves. */
export const animeDownloadProgress = signal<Readonly<Record<string, number>>>({});

const showKey = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;

/** Per show: episode number → its download. */
export const animeDownloadsByShow = computed(() => {
  const out = new Map<string, Map<number, AnimeDownload>>();
  for (const d of animeDownloads.value?.items ?? []) {
    const k = showKey(d.sourceId, d.key);
    let m = out.get(k);
    if (!m) out.set(k, (m = new Map<number, AnimeDownload>()));
    m.set(d.episode, d);
  }
  return out;
});

export function downloadsOf(sourceId: string, key: string): ReadonlyMap<number, AnimeDownload> {
  return animeDownloadsByShow.value.get(showKey(sourceId, key)) ?? new Map<number, AnimeDownload>();
}

export async function refreshAnimeDownloads(): Promise<AnimeDownloadsState | null> {
  try {
    const s = await animeCall<AnimeDownloadsState>('anime.downloads.list');
    animeDownloads.value = s;
    return s;
  } catch {
    return animeDownloads.peek();
  }
}

function setProgress(id: string, fraction: number | null): void {
  const next = { ...animeDownloadProgress.peek() };
  if (fraction === null) delete next[id];
  else next[id] = fraction;
  animeDownloadProgress.value = next;
}

// ---- the runner: in the core (screen off too) or, on older app builds and in demo mode, here ----

let started = false;
/** The core runs the real queue (null: not known yet). */
let coreRuns: boolean | null = null;
let decided: Promise<boolean> | null = null;
/** The page runs this queue now (demo mode's queue always lives here). */
const pageRuns = (): boolean => animeDemo.peek() || coreRuns === false;

function notice(n: AnimeNotice): void {
  if (n.kind === 'no-space') showToast('The iPhone is full: downloads wait for free space', { tone: 'error' });
  else showToast(`Couldn’t save E${n.episode} of ${n.name || 'the show'}`, { tone: 'error' });
}

/** The AnimeDownloads plugin as the runner's native side. */
const pluginNative: CoreAnimeTransfers = {
  start: async (r) => (await AnimeDownloadsNative.start(r)).started,
  pause: async (id) => (await AnimeDownloadsNative.pause({ id })).paused,
  resume: async (id) => (await AnimeDownloadsNative.resume({ id })).resumed,
  remove: async (ids) => (await AnimeDownloadsNative.remove({ ids })).removed,
  state: async (ids) => (await AnimeDownloadsNative.state({ ids })).items,
  prune: (keep) => AnimeDownloadsNative.prune({ keep }),
};

let pageRunner: AnimeRunner | null = null;
function runner(): AnimeRunner {
  pageRunner ??= createAnimeRunner({
    call: (m, a) => animeCall(m, a),
    // Read per use: demo mode (or a page without the plugin) makes up the transfer.
    get native() {
      return nativeDownloadsAvailable() ? pluginNative : null;
    },
    timers: { set: (ms, fn) => window.setTimeout(fn, ms), clear: (id) => window.clearTimeout(id as number) },
    now: () => Date.now(),
    changed: () => void refreshAnimeDownloads(),
    progress: setProgress,
    notice,
    log: (level, message) => void callCore('app.log', { level, message }).catch(() => undefined),
    canRun: () => nativeDownloadsAvailable() || animeDemo.peek(),
  });
  return pageRunner;
}

/** Who runs the queue (asked once). */
function decide(): Promise<boolean> {
  decided ??= callCore<{ anime?: boolean; animeProgress?: Record<string, number> } | null>('downloads.runner')
    .catch(() => null)
    .then((r) => {
      coreRuns = r?.anime === true;
      if (coreRuns) {
        animeDownloadProgress.value = { ...(r?.animeProgress ?? {}) };
        // The core's runner: progress, changes and toasts arrive as events (only while the app is on screen).
        onCoreEvent('anime.dl', (e) => {
          if (animeDemo.peek()) return;
          if (e.progress && typeof e.progress === 'object') animeDownloadProgress.value = { ...(e.progress as Record<string, number>) };
          if (Array.isArray(e.notices)) for (const n of e.notices as AnimeNotice[]) notice(n);
          if (e.changed === true) void refreshAnimeDownloads();
        });
      }
      return coreRuns;
    });
  return decided;
}

/** Starts the runner (once; the Anime script calls it when it loads). */
export function startAnimeDownloads(): void {
  if (started) return;
  started = true;
  void (async () => {
    const core = await decide();
    if (!core && Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AnimeDownloads')) {
      const r = runner();
      await AnimeDownloadsNative.addListener('progress', (e) => {
        if (pageRuns()) r.onProgress(e);
      }).catch(() => undefined);
      await AnimeDownloadsNative.addListener('finished', (e) => {
        if (pageRuns()) void r.finished(e);
      }).catch(() => undefined);
    }
    await sweepWatchedDownloads();
    if (pageRuns()) await runner().start();
    else await refreshAnimeDownloads();
    // Delete After Watched's wait (Settings › Anime: right away, 1, 6 or 24 hours) also ends while the app stays open:
    // checked every few minutes and whenever the app comes back.
    setInterval(() => void sweepWatchedDownloads(), SWEEP_EVERY_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void sweepWatchedDownloads();
    });
  })();
}

/** Starts the next download when none is running (the page runner; the core's moves after every action itself). */
export function kick(): void {
  if (pageRuns()) runner().kick();
}

/** How often Delete After Watched looks again while the app is open. */
const SWEEP_EVERY_MS = 10 * 60_000;

// ---- delete after watched, auto-download ----

/** Who is playing an episode right now (the native player, the page's player). */
const playing = new Set<'native' | 'web'>();

/** The players say when they open and close: delete after watched leaves a just-played episode alone meanwhile. */
export function setAnimePlaying(who: 'native' | 'web', on: boolean): void {
  if (on) playing.add(who);
  else playing.delete(who);
}

let sweeping: Promise<number> | null = null;

/**
 * Delete after watched: the core drops saved episodes watched long enough (and hands over the ones auto-download
 * trimmed); their files are deleted by whichever side runs the queue. Says how many went.
 */
export function sweepWatchedDownloads(): Promise<number> {
  sweeping ??= (async () => {
    try {
      await decide();
      const settled = playing.size === 0;
      let removed: string[];
      if (pageRuns()) removed = await runner().sweep(settled);
      else removed = (await animeCall<{ removed: string[] }>('anime.downloads.sweep', { settled })).removed;
      if (!removed.length) return 0;
      for (const id of removed) setProgress(id, null);
      await refreshAnimeDownloads();
      return removed.length;
    } catch {
      return 0;
    } finally {
      sweeping = null;
    }
  })();
  return sweeping;
}

/** After an update check (it may have queued new episodes and trimmed old ones): files deleted, the queue started. */
export async function afterAnimeUpdateCheck(): Promise<void> {
  await sweepWatchedDownloads();
  await refreshAnimeDownloads();
  kick();
}

// ---- actions ----

/** The qualities (Settings › Anime, the Download Episodes sheet, a saved episode's label). */
export const ANIME_QUALITIES: { value: AnimeQuality; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: '1080', label: '1080p' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
];
export const qualityLabel = (q: AnimeQuality): string => ANIME_QUALITIES.find((x) => x.value === q)?.label ?? q;

export interface DownloadRequest {
  sourceId: string;
  key: string;
  name: string;
  cover?: string | undefined;
  mal?: number | undefined;
  audio?: 'sub' | 'dub' | undefined;
  /** Picked in the Download Episodes sheet; the core uses Settings › Anime › Downloads › Quality without it. */
  quality?: AnimeQuality | undefined;
  episodes: { number: number; title?: string | undefined; image?: string | undefined; duration?: number | undefined }[];
}

/** Queues episodes; says how many were added. */
export async function downloadEpisodes(r: DownloadRequest): Promise<number> {
  const episodes = r.episodes.map((e) => ({
    number: e.number,
    ...(e.title ? { title: e.title } : {}),
    ...(e.image && !e.image.startsWith('data:') ? { image: e.image } : {}),
    ...(e.duration ? { duration: e.duration } : {}),
  }));
  const res = await animeCall<{ added: number }>('anime.downloads.add', {
    sourceId: r.sourceId,
    key: r.key,
    name: r.name,
    episodes,
    ...(r.cover ? { cover: r.cover } : {}),
    ...(r.mal ? { mal: r.mal } : {}),
    ...(r.audio ? { audio: r.audio } : {}),
    ...(r.quality ? { quality: r.quality } : {}),
  });
  await refreshAnimeDownloads();
  kick();
  return res.added;
}

export async function pauseDownload(d: AnimeDownload): Promise<void> {
  // The core's runner pauses the transfer itself, inside the action.
  if (d.status === 'running' && pageRuns()) await runner().pauseNative(d.id);
  await animeCall('anime.downloads.pause', { ids: [d.id] });
  await refreshAnimeDownloads();
  kick();
}

/** Carries on a paused one (where it stopped when the transfer is still there) or tries a failed one again. */
export async function resumeDownload(d: AnimeDownload): Promise<void> {
  let carriedOn = false;
  if (d.status === 'paused' && pageRuns()) carriedOn = await runner().resumeNative(d.id);
  await animeCall('anime.downloads.resume', { ids: [d.id], ...(carriedOn ? { running: [d.id] } : {}) });
  await refreshAnimeDownloads();
  kick();
}

/** Deletes downloads (stops a running one; saved files are removed from the phone). */
export async function removeDownloads(list: readonly AnimeDownload[]): Promise<void> {
  if (!list.length) return;
  const ids = list.map((d) => d.id);
  for (const id of ids) setProgress(id, null);
  if (pageRuns()) await runner().removeNative(ids);
  await animeCall('anime.downloads.remove', { ids });
  await refreshAnimeDownloads();
  kick();
}

/** Bytes the saved episodes take on the phone (the app's count when it has one). */
export async function downloadsUsage(): Promise<number> {
  if (nativeDownloadsAvailable()) {
    const r = await AnimeDownloadsNative.usage().catch(() => null);
    if (r && typeof r.bytes === 'number') return r.bytes;
  }
  return animeDownloads.peek()?.bytes ?? 0;
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  if (n > 0) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  return '0 MB';
}

// ---- offline playback ----

/** The subtitle address a saved episode's track goes by (its cues are kept here, not fetched). */
const savedSubUrl = (id: string): string => `saved:${id}`;
const savedCues = new Map<string, AnimeCue[]>();

/** The cues of a saved episode's subtitle track (null for any other track). */
export function savedCuesFor(url: string): AnimeCue[] | null {
  return savedCues.get(url) ?? null;
}

/**
 * A saved copy of the episode (played first, offline: the file, its subtitle and skip times), as the player's
 * stream list with the quality it was saved in (the player offers only that one); null when it isn't saved or the
 * page can't play files (a browser). The demo's saved copy plays the demo's made-up stream (no file behind it).
 */
export async function savedEpisode(sourceId: string, key: string, episode: number): Promise<(AnimeSources & { savedQuality: string }) | null> {
  const demo = animeDemo.peek();
  if (!nativeDownloadsAvailable() && !demo) return null;
  const r = await animeCall<{ item: AnimeDownload; cues: AnimeCue[] } | null>('anime.downloads.local', { sourceId, key, episode }).catch(() => null);
  if (!r?.item.file) return null;
  const d = r.item;
  let url = r.item.file;
  if (demo) {
    const live = await animeCall<AnimeSources>('anime.streams', { sourceId, key, episode }).catch(() => null);
    const v = live?.variants.find((x) => x.audio === d.audio) ?? live?.variants[0];
    const f = v && firstStream(v);
    if (!f) return null;
    url = f.url;
  }
  const height = qualityCap(d.quality);
  const sub = d.sub;
  if (sub) {
    savedCues.set(savedSubUrl(d.id), r.cues);
    while (savedCues.size > 8) savedCues.delete(savedCues.keys().next().value as string);
  }
  return {
    number: d.episode,
    variants: [
      {
        audio: d.audio,
        subs: d.subs ?? (sub && !sub.forced ? 'soft' : 'none'),
        provider: 'Downloaded',
        servers: [{ name: 'On this iPhone', streams: [{ url, type: 'hls', headers: {}, ...(height ? { height } : {}) }] }],
        subtitles: sub ? [{ url: savedSubUrl(d.id), label: sub.label, format: 'vtt', ...(sub.lang ? { lang: sub.lang } : {}), ...(sub.forced ? { forced: true } : {}), default: true }] : [],
      },
    ],
    skips: d.skips ?? [],
    ...(d.skipsFrom ? { skipsFrom: d.skipsFrom } : {}),
    savedQuality: `Saved · ${height ? `${height}p` : 'Best Available'}`,
  };
}
