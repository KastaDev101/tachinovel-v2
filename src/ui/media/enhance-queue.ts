/**
 * ERO › Downloads › Enhance: the queue of downloaded videos waiting to be made sharper, bigger and smoother on the
 * phone (TachiNative.enhanceVideo, GalleryEnhance.swift). One video at a time; the queue is kept by the core
 * (media.enhanceQueue) so it survives a relaunch. A download measures its videos (videoInfo) and queues the ones
 * below the Enhance To size or the Smoothness frame rate; Download All waits for each post's videos before the next.
 *
 * It pauses on its own (and tries again later) when the phone is hot, in Low Power Mode or the app is in the
 * background, and stops quietly where the native side has no enhancer (the PC, older builds): no errors, no retries.
 */
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';

export type EnhanceTargetPref = '4k' | '1440p' | 'off';
export interface EnhanceJob {
  id: string;
  name: string;
  target: '4k' | '1440p';
}
/** The fields of a downloaded file the queue reads. */
export interface EnhanceFileInfo {
  name: string;
  kind: 'photo' | 'video';
  bytes: number;
  width?: number;
  height?: number;
  fps?: number;
  enhanced?: '4k' | '1440p';
  fpsKept?: boolean;
}
export type EnhancePause = 'user' | 'hot' | 'low-power' | 'background' | null;

/** Short side and longest long side of each target (as GalleryEnhanceScalers.swift's EnhanceTarget). */
const SIDES = { '4k': [2160, 3840], '1440p': [1440, 2560] } as const;
/** A hot phone or Low Power Mode: try again this much later. */
const RETRY_MS = 90_000;
const FAILED_KEY = 'tachinovel.v2.enhanceFailed';

let queue: EnhanceJob[] = [];
let loaded: Promise<void> | null = null;
let running: EnhanceJob | null = null;
let fraction = 0;
let paused: EnhancePause = null;
/** No enhancer on this side (PC, an older app build): the queue is kept but never run. */
let unavailable = false;
/** Videos finished in the current run (for "Enhancing N of M"; back to 0 once the queue is empty). */
let doneInRun = 0;
let retryTimer = 0;
/** Why the current job was cancelled by the page (so its CANCELLED answer is not a failure). */
let cancelReason: EnhancePause | 'removed' = null;
const failed = new Set<string>(readFailed());
export const enhanceWatchers = new Set<() => void>();

export const keyOf = (id: string, name: string): string => `${id}/${name}`;

function readFailed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(FAILED_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}

function saveFailed(): void {
  try {
    localStorage.setItem(FAILED_KEY, JSON.stringify([...failed].slice(-200)));
  } catch {
    // storage unavailable: failures are remembered until the app closes
  }
}

function changed(): void {
  for (const w of enhanceWatchers) w();
}

/** What the Downloads screen shows. */
export function enhanceState(): {
  running: EnhanceJob | null;
  fraction: number;
  paused: EnhancePause;
  unavailable: boolean;
  queued: readonly EnhanceJob[];
  done: number;
  total: number;
} {
  return { running, fraction, paused, unavailable, queued: queue, done: doneInRun, total: doneInRun + queue.length };
}

export function enhanceFailed(id: string, name: string): boolean {
  return failed.has(keyOf(id, name));
}

/** What the phone can do (videoCaps), asked once: an AI enhancer, and the screen's top refresh rate. */
let capsAsk: Promise<{ enhance: boolean; maxFps: number }> | null = null;
export function enhanceCaps(): Promise<{ enhance: boolean; maxFps: number }> {
  capsAsk ??= TachiNative.videoCaps()
    .then((c) => ({ enhance: c.enhance === true, maxFps: typeof c.maxFps === 'number' && c.maxFps > 0 ? c.maxFps : 60 }))
    .catch(() => ({ enhance: false, maxFps: 60 }));
  return capsAsk;
}

/** Enhance To and Smoothness (120 only where the screen shows 120). */
export async function enhancePrefs(): Promise<{ target: EnhanceTargetPref; fps: 60 | 120 }> {
  const [p, caps] = await Promise.all([
    callCore<{ enhanceTarget?: EnhanceTargetPref; enhanceFps?: 60 | 120 }>('media.prefs').catch((): { enhanceTarget?: EnhanceTargetPref; enhanceFps?: 60 | 120 } => ({})),
    enhanceCaps(),
  ]);
  return { target: p.enhanceTarget ?? '4k', fps: p.enhanceFps === 120 && caps.maxFps >= 120 ? 120 : 60 };
}

/** A video below the target size, or slower than the Smoothness rate (when the phone can make in-between frames). */
export function needsEnhance(f: EnhanceFileInfo, target: '4k' | '1440p', fps: 60 | 120): boolean {
  if (f.kind !== 'video' || !f.width || !f.height) return false;
  const [short, long] = SIDES[target];
  const scale = Math.min(short / Math.min(f.width, f.height), long / Math.max(f.width, f.height));
  const smooth = f.fps !== undefined && f.fps > 1 && f.fps < fps - 10 && f.fpsKept !== true;
  return scale > 1.01 || smooth;
}

async function load(): Promise<void> {
  loaded ??= (async () => {
    const saved = await callCore<EnhanceJob[]>('media.enhanceQueue').catch((): EnhanceJob[] => []);
    const have = new Set(queue.map((j) => keyOf(j.id, j.name)));
    queue = [...queue, ...saved.filter((j) => !have.has(keyOf(j.id, j.name)))];
  })();
  return loaded;
}

async function persist(): Promise<void> {
  await callCore('media.setEnhanceQueue', { jobs: queue }).catch(() => undefined);
}

/** Starts the saved queue (on the phone, once the enhancer is known to exist). */
export function startEnhanceQueue(): void {
  void (async () => {
    await load();
    if (!(await enhanceCaps()).enhance) {
      unavailable = true;
      changed();
      return;
    }
    void pump();
  })();
}

/** Adds jobs at the end (or the front); a file already waiting keeps its place. Returns how many were added. */
export async function queueEnhance(jobs: EnhanceJob[], front = false): Promise<number> {
  await load();
  const have = new Set(queue.map((j) => keyOf(j.id, j.name)));
  if (running) have.add(keyOf(running.id, running.name));
  const add = jobs.filter((j) => !have.has(keyOf(j.id, j.name)));
  if (!add.length) return 0;
  for (const j of add) failed.delete(keyOf(j.id, j.name));
  saveFailed();
  if (!queue.length && !running) doneInRun = 0;
  queue = front ? [...add, ...queue] : [...queue, ...add];
  await persist();
  changed();
  void pump();
  return add.length;
}

/** A download was removed: its jobs leave the queue and a running one stops. */
export async function dropEnhance(id: string): Promise<void> {
  await load();
  queue = queue.filter((j) => j.id !== id);
  for (const k of [...failed]) if (k.startsWith(`${id}/`)) failed.delete(k);
  saveFailed();
  if (running?.id === id) {
    cancelReason = 'removed';
    await TachiNative.cancelEnhance({ id }).catch(() => undefined);
  }
  await persist();
  changed();
}

export function pauseEnhance(): void {
  setPause('user');
}

export function resumeEnhance(): void {
  if (!paused) return;
  paused = null;
  clearTimeout(retryTimer);
  changed();
  void pump();
}

function setPause(why: Exclude<EnhancePause, null>): void {
  if (paused === why) return;
  paused = why;
  clearTimeout(retryTimer);
  if (running) {
    cancelReason = why;
    void TachiNative.cancelEnhance({ id: running.id }).catch(() => undefined);
  }
  changed();
}

/**
 * After a download: reads each video's real size and frame rate (kept on the download), and queues the ones the
 * Enhance To / Smoothness settings ask for. Quiet where the phone has no enhancer.
 */
export async function afterDownload(id: string, files: { name: string; kind: 'photo' | 'video' }[]): Promise<void> {
  const videos = files.filter((f) => f.kind === 'video');
  if (!videos.length) return;
  const [prefs, caps] = await Promise.all([enhancePrefs(), enhanceCaps()]);
  const jobs: EnhanceJob[] = [];
  for (const v of videos) {
    const info = await measure(id, v.name);
    if (!info) continue;
    await callCore('media.downloadUpdate', { id, name: v.name, ...info }).catch(() => undefined);
    if (prefs.target !== 'off' && caps.enhance && needsEnhance({ ...v, bytes: 0, ...info }, prefs.target, prefs.fps)) jobs.push({ id, name: v.name, target: prefs.target });
  }
  if (jobs.length) await queueEnhance(jobs);
}

/** A saved video's size and frame rate, or null where it can't be read (or there is no native side). */
export async function measure(id: string, name: string): Promise<{ width: number; height: number; fps?: number } | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000));
  const info = await Promise.race([TachiNative.videoInfo({ id, name }).catch(() => null), timeout]);
  if (!info || !(info.width > 0) || !(info.height > 0)) return null;
  return { width: info.width, height: info.height, ...(info.fps > 0 ? { fps: info.fps } : {}) };
}

/**
 * Resolves once no video of download `id` is waiting or running, or the queue can't move right now (paused, no
 * enhancer) or `stop()` says so. Download All waits on it between posts.
 */
export function waitEnhanced(id: string, stop: () => boolean): Promise<void> {
  const settled = (): boolean => stop() || unavailable || paused !== null || (running?.id !== id && !queue.some((j) => j.id === id));
  if (settled()) return Promise.resolve();
  return new Promise((resolve) => {
    const tick = window.setInterval(() => w(), 1000);
    const w = (): void => {
      if (!settled()) return;
      enhanceWatchers.delete(w);
      clearInterval(tick);
      resolve();
    };
    enhanceWatchers.add(w);
  });
}

function codeOf(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  return typeof e?.code === 'string' ? e.code : '';
}

function isUnimplemented(err: unknown): boolean {
  const msg = String((err as { message?: unknown } | null)?.message ?? err);
  return codeOf(err) === 'UNIMPLEMENTED' || /not implemented|unimplemented/i.test(msg);
}

async function pump(): Promise<void> {
  if (running || paused || unavailable || document.visibilityState === 'hidden') return;
  const job = queue[0];
  if (!job) return;
  running = job;
  fraction = 0;
  cancelReason = null;
  changed();
  const { fps } = await enhancePrefs();
  const sub = TachiNative.addListener('galleryEnhanceProgress', (e) => {
    if (running && e.id === running.id && e.name === running.name) {
      fraction = e.fraction;
      changed();
    }
  }).catch(() => null);
  let next = true;
  try {
    const r = await TachiNative.enhanceVideo({ id: job.id, name: job.name, target: job.target, fps });
    // An answer without a size: there is no enhancer behind this call (a stub off the phone). Stop quietly.
    if (!r || !(r.width > 0)) {
      unavailable = true;
      return;
    }
    const kept = r.method.includes('fps-kept');
    await callCore('media.downloadUpdate', {
      id: job.id,
      name: job.name,
      bytes: r.bytes,
      width: r.width,
      height: r.height,
      fps: r.fps,
      ...(r.method === 'none' ? {} : { enhanced: job.target }),
      ...(kept ? { fpsKept: true } : {}),
    }).catch(() => undefined);
    finishJob(job);
  } catch (err) {
    next = handleFailure(job, err);
  } finally {
    void sub.then((h) => h?.remove());
    running = null;
    fraction = 0;
    changed();
    if (next) void pump();
  }
}

function finishJob(job: EnhanceJob): void {
  queue = queue.filter((j) => !(j.id === job.id && j.name === job.name));
  doneInRun++;
  void persist();
}

/** Handles a failed job; true = go on with the next one now. */
function handleFailure(job: EnhanceJob, err: unknown): boolean {
  const code = codeOf(err);
  if (isUnimplemented(err)) {
    unavailable = true;
    return false;
  }
  if (code === 'CANCELLED' && cancelReason === 'removed') return true;
  // Paused (by the page or the phone): the job stays first and runs again later.
  if (code === 'CANCELLED' && cancelReason) return false;
  if (code === 'HOT' || code === 'LOW_POWER' || code === 'BACKGROUND') {
    paused = code === 'HOT' ? 'hot' : code === 'LOW_POWER' ? 'low-power' : 'background';
    if (paused !== 'background') {
      retryTimer = window.setTimeout(() => {
        if (paused === 'hot' || paused === 'low-power') resumeEnhance();
      }, RETRY_MS);
    }
    return false;
  }
  if (code === 'BUSY') {
    retryTimer = window.setTimeout(() => void pump(), 3000);
    return false;
  }
  failed.add(keyOf(job.id, job.name));
  saveFailed();
  queue = queue.filter((j) => !(j.id === job.id && j.name === job.name));
  void persist();
  return true;
}

// The app in the background: GPU work is not allowed there, so the run stops and starts again when it is back.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    if (running && !paused) setPause('background');
  } else if (paused === 'background') resumeEnhance();
  else void pump();
});
