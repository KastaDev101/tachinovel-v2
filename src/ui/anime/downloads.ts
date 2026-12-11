/**
 * Anime downloads on the page: the runner that feeds the native downloader (AnimeDownloads plugin,
 * ios/App/App/Native/Anime/AnimeAssetDownloads.swift) one episode at a time from the core's queue
 * (src/core/anime/downloads.ts), and the actions the screens use (download, pause, resume, delete).
 *
 *   core anime.downloads.start  → the episode's stream, audio and quality (subtitle + skip times saved)
 *   native start                → saves it in app storage (excluded from backup); "progress" / "finished" events
 *   core anime.downloads.finish → saved, or failed (connection troubles are tried again, at most 3 times)
 *
 * After a relaunch the native side is asked what became of the downloads the core thinks are running (a background
 * transfer may have finished, or carried on, while the app was closed). Demo mode simulates the transfer.
 *
 * Auto-download and delete after watched are the core's rules (anime.downloads.autoNew / sweep); this side deletes
 * the files of what the core dropped (sweepWatchedDownloads: at start, when the player closes, after an update check)
 * and starts the queue the update check filled.
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { computed, signal } from '@preact/signals';
import { showToast } from '@v1/ui/state/toast.ts';
import { callCore } from '../capacitor-client.ts';
import { NO_SPACE } from '../../core/download-codes.ts';
import type { AnimeCue, AnimeDownload, AnimeDownloadPlan, AnimeDownloadsState, AnimeQuality, AnimeSources } from '../../core/anime/contract.ts';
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

// ---- the runner ----

let started = false;
let pumping: Promise<void> | null = null;
let again = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
const demoTimers = new Map<string, ReturnType<typeof setInterval>>();

/** Starts the runner (once; the Anime script calls it when it loads). */
export function startAnimeDownloads(): void {
  if (started) return;
  started = true;
  void (async () => {
    if (Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('AnimeDownloads')) {
      await AnimeDownloadsNative.addListener('progress', (e) => {
        setProgress(e.id, e.fraction);
        void animeCall('anime.downloads.progress', { id: e.id, progress: e.fraction, ...(typeof e.bytes === 'number' ? { bytes: e.bytes } : {}) }).catch(() => undefined);
      }).catch(() => undefined);
      await AnimeDownloadsNative.addListener('finished', (e) => void finished(e)).catch(() => undefined);
      if (nativeDownloadsAvailable()) {
        await reconcile();
        await pruneOrphans();
      }
    }
    await sweepWatchedDownloads();
    kick();
    // Delete After Watched's wait (Settings › Anime: right away, 1, 6 or 24 hours) also ends while the app stays open:
    // checked every few minutes and whenever the app comes back.
    setInterval(() => void sweepWatchedDownloads(), SWEEP_EVERY_MS);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void sweepWatchedDownloads();
    });
  })();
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
 * trimmed); their files are deleted here. Says how many went.
 */
export function sweepWatchedDownloads(): Promise<number> {
  sweeping ??= (async () => {
    try {
      const r = await animeCall<{ removed: string[] }>('anime.downloads.sweep', { settled: playing.size === 0 });
      if (!r.removed.length) return 0;
      for (const id of r.removed) {
        stopDemo(id);
        setProgress(id, null);
      }
      if (nativeDownloadsAvailable()) await AnimeDownloadsNative.remove({ ids: r.removed }).catch(() => undefined);
      await refreshAnimeDownloads();
      return r.removed.length;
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

async function finished(e: { id: string; ok: boolean; path?: string; bytes?: number; error?: string; code?: string }): Promise<void> {
  setProgress(e.id, null);
  try {
    const item = await animeCall<AnimeDownload | null>('anime.downloads.finish', {
      id: e.id,
      ok: e.ok,
      ...(e.path ? { file: e.path } : {}),
      ...(typeof e.bytes === 'number' ? { bytes: e.bytes } : {}),
      ...(e.error ? { error: e.error } : {}),
      ...(e.code ? { code: e.code } : {}),
    });
    if (item?.status === 'queued' && e.code === NO_SPACE) showToast('The iPhone is full: downloads wait for free space', { tone: 'error' });
    else if (item?.status === 'failed') showToast(`Couldn’t save E${item.episode} of ${item.name || 'the show'}`, { tone: 'error' });
  } catch {
    // the next reconcile sees it
  }
  await refreshAnimeDownloads();
  kick();
}

/** The core's "running" downloads against what the app really has (after a relaunch). */
async function reconcile(): Promise<void> {
  const s = await refreshAnimeDownloads();
  const running = (s?.items ?? []).filter((d) => d.status === 'running').map((d) => d.id);
  if (!running.length) return;
  let states: NativeDownloadState[];
  try {
    states = (await AnimeDownloadsNative.state({ ids: running })).items;
  } catch {
    return;
  }
  for (const n of states) {
    if (n.status === 'running' || n.status === 'paused') {
      if (typeof n.fraction === 'number') setProgress(n.id, n.fraction);
      continue;
    }
    const ok = n.status === 'done' && !!n.path;
    await animeCall('anime.downloads.finish', {
      id: n.id,
      ok,
      ...(ok ? { file: n.path, bytes: n.bytes ?? 0 } : { error: n.error ?? 'The app closed during the download', code: n.code ?? 'INTERRUPTED' }),
    }).catch(() => undefined);
  }
  await refreshAnimeDownloads();
}

/**
 * Saved episodes the core's list doesn't know (its file was lost or damaged) are deleted, once per launch, like the
 * manga rebuild. Never against a list that didn't load: then nothing is touched.
 */
async function pruneOrphans(): Promise<void> {
  let s: AnimeDownloadsState;
  try {
    s = await callCore<AnimeDownloadsState>('anime.downloads.list');
  } catch {
    return;
  }
  if (!Array.isArray(s?.items)) return;
  const r = await AnimeDownloadsNative.prune({ keep: s.items.map((d) => d.id) }).catch(() => null);
  if (r && r.removed > 0) {
    const message = `anime downloads: deleted ${r.removed} saved episode${r.removed === 1 ? '' : 's'} not in the list (${formatBytes(r.bytes)})`;
    void callCore('app.log', { level: 'info', message }).catch(() => undefined);
  }
}

/** Starts the next download when none is running (serialized; a call while busy runs once more after). */
export function kick(): void {
  if (pumping) {
    again = true;
    return;
  }
  pumping = pump().finally(() => {
    pumping = null;
    if (again) {
      again = false;
      kick();
    }
  });
}

async function pump(): Promise<void> {
  let s = await refreshAnimeDownloads();
  if (!s) return;
  const native = nativeDownloadsAvailable();
  if (!native && !animeDemo.peek()) return; // the page alone can't save files (a browser, an older app)
  const running = s.items.filter((d) => d.status === 'running');
  if (running.length) {
    if (!native) {
      // Demo: a transfer cut short by a reload starts again.
      for (const d of running) if (!demoTimers.has(d.id)) simulate(d.id);
      return;
    }
    // A transfer that ended while nobody listened (or is gone): settled here, then the queue moves on.
    await reconcile();
    s = animeDownloads.peek() ?? s;
    if (s.items.some((d) => d.status === 'running')) return;
  }
  let next: { item: AnimeDownload; plan: AnimeDownloadPlan } | null;
  try {
    next = await animeCall<{ item: AnimeDownload; plan: AnimeDownloadPlan } | null>('anime.downloads.start');
  } catch {
    // That episode was marked failed (or queued for a later try): the next one, after a breath.
    setTimeout(kick, 1500);
    return;
  }
  if (!next) return scheduleRetry(s);
  await refreshAnimeDownloads();
  const plan = next.plan;
  if (!native) return simulate(plan.id);
  try {
    await AnimeDownloadsNative.start({
      id: plan.id,
      url: plan.url,
      headers: plan.headers,
      audio: plan.audio,
      ...(plan.maxHeight ? { maxHeight: plan.maxHeight } : {}),
      cellular: !s.wifiOnly,
      title: plan.title,
    });
    setProgress(plan.id, 0);
  } catch (err) {
    const e = err as { message?: string; code?: string };
    await finished({ id: plan.id, ok: false, error: e.message ?? 'The download couldn’t start', code: e.code ?? 'UNSUPPORTED' });
  }
}

/** Wakes the runner when the earliest retry pause ends. */
function scheduleRetry(s: AnimeDownloadsState): void {
  const at = Math.min(...s.items.filter((d) => d.status === 'queued' && d.retryAt).map((d) => d.retryAt as number));
  if (!Number.isFinite(at)) return;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    kick();
  }, Math.max(1000, at - Date.now()));
}

/** Demo mode: a made-up transfer of a few seconds. */
function simulate(id: string): void {
  let p = 0;
  setProgress(id, 0);
  const t = setInterval(() => {
    p = Math.min(1, p + 0.25);
    setProgress(id, p);
    if (p < 1) return;
    clearInterval(t);
    demoTimers.delete(id);
    void finished({ id, ok: true, path: `file:///demo/AnimeDownloads/${id}/episode.movpkg`, bytes: 180_000_000 });
  }, 400);
  demoTimers.set(id, t);
}

function stopDemo(id: string): void {
  const t = demoTimers.get(id);
  if (t) clearInterval(t);
  demoTimers.delete(id);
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
  if (d.status === 'running') {
    if (nativeDownloadsAvailable()) await AnimeDownloadsNative.pause({ id: d.id }).catch(() => undefined);
    else stopDemo(d.id);
  }
  await animeCall('anime.downloads.pause', { ids: [d.id] });
  await refreshAnimeDownloads();
  kick();
}

/** Carries on a paused one (where it stopped when the transfer is still there) or tries a failed one again. */
export async function resumeDownload(d: AnimeDownload): Promise<void> {
  let carriedOn = false;
  if (d.status === 'paused' && nativeDownloadsAvailable()) carriedOn = (await AnimeDownloadsNative.resume({ id: d.id }).catch(() => ({ resumed: false }))).resumed;
  await animeCall('anime.downloads.resume', { ids: [d.id], ...(carriedOn ? { running: [d.id] } : {}) });
  await refreshAnimeDownloads();
  kick();
}

/** Deletes downloads (stops a running one; saved files are removed from the phone). */
export async function removeDownloads(list: readonly AnimeDownload[]): Promise<void> {
  if (!list.length) return;
  const ids = list.map((d) => d.id);
  for (const id of ids) {
    stopDemo(id);
    setProgress(id, null);
  }
  if (nativeDownloadsAvailable()) await AnimeDownloadsNative.remove({ ids }).catch(() => undefined);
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
