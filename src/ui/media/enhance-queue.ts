/**
 * ERO › Downloads › Enhance: the queue of downloaded videos waiting to be made sharper, bigger and smoother on the
 * phone (TachiNative.enhanceVideo, GalleryEnhance.swift), and of videos that must be converted to a format the
 * iPhone plays well (convert jobs, same native call). One video at a time; the queue is kept by the core
 * (media.enhanceQueue) so it survives a relaunch, and every saved job is checked again at start (file still there,
 * still below the target), so a job left by a crash never blocks the queue.
 *
 * It is polite (enhanceGate): it never runs while a download runs (download-queue.ts) or a video plays, and by default
 * only while the phone charges and is cool ("Enhance downloads": When charging / Always / Off = manual only). A hot
 * phone pauses it and it carries on by itself once the phone is back to fair (the native side also slows down at fair,
 * GalleryEnhanceRun.swift). A job that fails twice is skipped with its reason; a minute without progress stops it.
 * Where the native side has no enhancer (the PC, older builds) it stays quiet: no errors, no retries.
 */
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { logQueue } from './queue-log.ts';

export type EnhanceTargetPref = '4k' | '1440p' | 'off';
export type EnhanceWhen = 'charging' | 'always' | 'off';
export type Thermal = 'nominal' | 'fair' | 'serious' | 'critical';
export interface EnhanceJob {
  id: string;
  name: string;
  target: '4k' | '1440p';
  /** Re-encode to HEVC at the same size (a format the phone plays badly), even when nothing needs enhancing. */
  convert?: boolean;
  /** Queued by a tap on this file (it may run again even though the enhancer already finished it once). */
  tapped?: boolean;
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
/** Why the queue isn't running right now (null: it is, or nothing waits). */
export type EnhancePause = 'user' | 'hot' | 'low-power' | 'background' | 'charging' | 'download' | 'playing' | null;

/** Short side and longest long side of each target (as GalleryEnhanceScalers.swift's EnhanceTarget). */
const SIDES = { '4k': [2160, 3840], '1440p': [1440, 2560] } as const;
/** Upscaled only below this short side: 1080p and up already look sharp on a phone (EnhancePlan.upscaleBelow). */
export const UPSCALE_BELOW = 1000;
/** The 4x AI pass only from this scale up; below it 2x AI + Lanczos (EnhancePlan.fourXFrom). */
export const FOUR_X_FROM = 3.5;
/** Files the enhancer finished (or converted): never queued again unless the file itself is tapped. */
const MARKS_KEY = 'tachinovel.v2.enhanceMarks';
/** Set once the enhance defaults moved to 1440p / 60 fps (a one-time move off the old 4K / 120 defaults). */
const DEFAULTS_KEY = 'tachinovel.v2.enhanceDefaults2';
/** Without power events from the native side, a hot pause is tried again this much later. */
const RETRY_MS = 90_000;
const FAILED_KEY = 'tachinovel.v2.enhanceFailed';
const REASONS_KEY = 'tachinovel.v2.enhanceFailedWhy';
const WHEN_KEY = 'tachinovel.v2.enhanceWhen';
/** No progress for this long once frames flow: the job is stopped and counts as a failure. */
const STALL_MS = 60_000;
/** Before the first frame (the system may fetch the AI model once, up to 10 minutes). */
const FIRST_FRAME_MS = 12 * 60_000;
/** Failures before a job is skipped. */
const MAX_FAILS = 2;

let queue: EnhanceJob[] = [];
let loaded: Promise<void> | null = null;
let running: EnhanceJob | null = null;
let fraction = 0;
let userPaused = false;
/** The native side said HOT: wait for a cooler thermal state (or RETRY_MS without power events). */
let hotWait = false;
/** No enhancer on this side (PC, an older app build): the queue is kept but never run. */
let unavailable = false;
/** Videos finished in the current run (for "Enhancing N of M"; back to 0 once the queue is empty). */
let doneInRun = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
/** Why the current job was cancelled by the page (so its CANCELLED answer is not a failure). */
let cancelReason: Exclude<EnhancePause, null> | 'removed' | 'watchdog' | null = null;
let downloading = false;
let power: { charging: boolean | null; thermal: Thermal | null; lowPower: boolean } = { charging: null, thermal: null, lowPower: false };
let powerEvents = false;
const failed = new Set<string>(readList(FAILED_KEY));
const failReasons = new Map<string, string>(readPairs());
const failCounts = new Map<string, number>();
/** What the enhancer did to a finished file. */
export interface EnhanceMark {
  target: '4k' | '1440p';
  fps: 60 | 120;
  method: string;
}
const marks = new Map<string, EnhanceMark>(readMarks());
export const enhanceWatchers = new Set<() => void>();

export const keyOf = (id: string, name: string): string => `${id}/${name}`;

function readList(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}

function readPairs(): [string, string][] {
  try {
    const v = JSON.parse(localStorage.getItem(REASONS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is [string, string] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'string').slice(-200) : [];
  } catch {
    return [];
  }
}

function readMarks(): [string, EnhanceMark][] {
  try {
    const v = JSON.parse(localStorage.getItem(MARKS_KEY) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v
      .filter((x): x is [string, EnhanceMark] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'object' && x[1] !== null)
      .slice(-2000);
  } catch {
    return [];
  }
}

function saveMarks(): void {
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify([...marks].slice(-2000)));
  } catch {
    // storage unavailable: the core's `enhanced` field still guards enhanced files
  }
}

/** Remembers that the enhancer finished this file (its settings changing later never queues it again). */
export function markProcessed(id: string, name: string, mark: EnhanceMark): void {
  marks.delete(keyOf(id, name));
  marks.set(keyOf(id, name), mark);
  saveMarks();
}

/** The enhancer already finished this file (enhanced, or converted): automatic runs leave it alone. */
export function processed(id: string, f: Pick<EnhanceFileInfo, 'name' | 'enhanced'>): boolean {
  return f.enhanced !== undefined || marks.has(keyOf(id, f.name));
}

export function processedMark(id: string, name: string): EnhanceMark | undefined {
  return marks.get(keyOf(id, name));
}

function saveFailed(): void {
  try {
    localStorage.setItem(FAILED_KEY, JSON.stringify([...failed].slice(-200)));
    localStorage.setItem(REASONS_KEY, JSON.stringify([...failReasons].filter(([k]) => failed.has(k)).slice(-200)));
  } catch {
    // storage unavailable: failures are remembered until the app closes
  }
}

function changed(): void {
  for (const w of enhanceWatchers) w();
}

// ---------------------------------------------------------------------------------------------------------------
// When it may run

/** Everything the gate looks at. */
export interface GateInput {
  when: EnhanceWhen;
  charging: boolean | null;
  thermal: Thermal | null;
  lowPower: boolean;
  downloading: boolean;
  playing: boolean;
  hidden: boolean;
  user: boolean;
  hot: boolean;
}

/** Why the queue must wait now, or null when it may run. Charging only matters in "When charging". */
export function enhanceGate(g: GateInput): EnhancePause {
  if (g.user) return 'user';
  if (g.hidden) return 'background';
  if (g.downloading) return 'download';
  if (g.playing) return 'playing';
  if (g.thermal === 'serious' || g.thermal === 'critical') return 'hot';
  if (g.hot && g.thermal !== 'nominal' && g.thermal !== 'fair') return 'hot';
  if (g.lowPower) return 'low-power';
  if (g.when === 'charging' && g.charging !== true) return 'charging';
  return null;
}

/** "Enhance downloads": When charging (default), Always, Off (manual only). */
export function enhanceWhen(): EnhanceWhen {
  try {
    const v = localStorage.getItem(WHEN_KEY);
    return v === 'always' || v === 'off' ? v : 'charging';
  } catch {
    return 'charging';
  }
}

export function setEnhanceWhen(v: EnhanceWhen): void {
  try {
    localStorage.setItem(WHEN_KEY, v);
  } catch {
    // storage unavailable: the default stays
  }
  kick();
}

// Videos playing on the page (feed, post page, previews) and in the native full-screen player.
const playingEls = new Set<HTMLMediaElement>();
let nativePlayingUntil = 0;
let playingTimer: ReturnType<typeof setTimeout> | undefined;

function videoPlaying(): boolean {
  for (const el of [...playingEls]) if (el.paused || el.ended || !el.isConnected) playingEls.delete(el);
  return playingEls.size > 0 || Date.now() < nativePlayingUntil;
}

function gateNow(): EnhancePause {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  return enhanceGate({ when: enhanceWhen(), ...power, downloading, playing: videoPlaying(), hidden, user: userPaused, hot: hotWait });
}

/** A download started or the download queue emptied (download-queue.ts): enhance never runs alongside one. */
export function setDownloadActive(on: boolean): void {
  if (downloading === on) return;
  downloading = on;
  kick();
}

/** True while a job of download `id` waits or runs (its folder must stay as it is). */
export function enhanceBusyFor(id: string): boolean {
  return running?.id === id || queue.some((j) => j.id === id);
}

/** Re-checks the gate: stops a running job that must wait, or starts the next one that may run. */
function kick(): void {
  const why = gateNow();
  if (running && why && !cancelReason) {
    cancelReason = why;
    void TachiNative.cancelEnhance({ id: running.id }).catch(() => undefined);
  }
  changed();
  if (!why) void pump();
}

/** What the Downloads screen shows. `paused`: why it waits (only meaningful while something is queued). */
export function enhanceState(): {
  running: EnhanceJob | null;
  fraction: number;
  paused: EnhancePause;
  unavailable: boolean;
  queued: readonly EnhanceJob[];
  done: number;
  total: number;
  when: EnhanceWhen;
} {
  const why = running && !cancelReason ? null : gateNow();
  return { running, fraction, paused: why, unavailable, queued: queue, done: doneInRun, total: doneInRun + queue.length, when: enhanceWhen() };
}

export function enhanceFailed(id: string, name: string): boolean {
  return failed.has(keyOf(id, name));
}

/** Why a video couldn't be enhanced (the last failure's message), if it couldn't. */
export function enhanceFailReason(id: string, name: string): string | undefined {
  return failReasons.get(keyOf(id, name));
}

/** What the phone can do (videoCaps), asked once: an AI enhancer, and the screen's top refresh rate. */
let capsAsk: Promise<{ enhance: boolean; maxFps: number }> | null = null;
export function enhanceCaps(): Promise<{ enhance: boolean; maxFps: number }> {
  capsAsk ??= TachiNative.videoCaps()
    .then((c) => ({ enhance: c.enhance === true, maxFps: typeof c.maxFps === 'number' && c.maxFps > 0 ? c.maxFps : 60 }))
    .catch(() => ({ enhance: false, maxFps: 60 }));
  return capsAsk;
}

/** The last Enhance To / Smoothness read (for drawing tiles without waiting); 1440p / 60 until the first read. */
let lastPrefs: { target: EnhanceTargetPref; fps: 60 | 120 } = { target: '1440p', fps: 60 };
export function cachedPrefs(): { target: EnhanceTargetPref; fps: 60 | 120 } {
  return lastPrefs;
}

/** Enhance To and Smoothness (120 only where the screen shows 120). */
export async function enhancePrefs(): Promise<{ target: EnhanceTargetPref; fps: 60 | 120 }> {
  const [p, caps] = await Promise.all([
    callCore<{ enhanceTarget?: EnhanceTargetPref; enhanceFps?: 60 | 120 }>('media.prefs').catch((): { enhanceTarget?: EnhanceTargetPref; enhanceFps?: 60 | 120 } => ({})),
    enhanceCaps(),
  ]);
  const out = { target: p.enhanceTarget ?? '1440p', fps: p.enhanceFps === 120 && caps.maxFps >= 120 ? 120 : 60 } as const;
  lastPrefs = out;
  return out;
}

/**
 * One time: the old defaults (4K at 120 fps, the main cause of a hot phone) become 1440p at 60 fps. A setting
 * picked after this build is never touched again.
 */
async function moveDefaults(): Promise<void> {
  try {
    if (localStorage.getItem(DEFAULTS_KEY)) return;
    localStorage.setItem(DEFAULTS_KEY, '1');
  } catch {
    return;
  }
  const p = await callCore<{ enhanceTarget?: EnhanceTargetPref; enhanceFps?: 60 | 120 }>('media.prefs').catch(() => null);
  if (!p) return;
  const patch: Record<string, unknown> = {};
  if (p.enhanceTarget === undefined || p.enhanceTarget === '4k') patch.enhanceTarget = '1440p';
  if (p.enhanceFps === undefined || p.enhanceFps === 120) patch.enhanceFps = 60;
  if (Object.keys(patch).length) {
    await callCore('media.setPrefs', patch).catch(() => undefined);
    logQueue('enh', 'clean', '', 'enhance defaults set to 1440p at 60 fps (lighter on heat and battery)');
  }
}

/** What the enhancer would do to a video (null: nothing). Same rules as EnhancePlan in GalleryEnhanceScalers.swift. */
export interface EnhancePlanTs {
  /** 0: no upscale; 2 or 4: the AI pass. */
  factor: 0 | 2 | 4;
  /** Lanczos finishes the size after the AI pass (or does it alone where no AI scaler runs). */
  lanczos: boolean;
  /** In-between frames up to the Smoothness rate. */
  smooth: boolean;
  outShort: number;
}

export function enhancePlan(f: EnhanceFileInfo, target: '4k' | '1440p', fps: 60 | 120): EnhancePlanTs | null {
  if (f.kind !== 'video' || !f.width || !f.height) return null;
  const shortIn = Math.min(f.width, f.height);
  const [short, long] = SIDES[target];
  const scale = Math.min(short / shortIn, long / Math.max(f.width, f.height));
  const upscale = shortIn < UPSCALE_BELOW && scale > 1.01;
  // 24/25/30 → 60 at the 60 setting (50-60 stay as they are); with 120 picked, anything below about 110 → 120.
  const smooth = f.fps !== undefined && f.fps > 1 && f.fpsKept !== true && (fps >= 120 ? f.fps < 110 : f.fps <= 31);
  if (!upscale && !smooth) return null;
  const factor = upscale ? (scale >= FOUR_X_FROM ? 4 : 2) : 0;
  const outShort = upscale ? Math.round(shortIn * scale) : shortIn;
  return { factor, lanczos: upscale && Math.abs(shortIn * factor - outShort) > 2, smooth, outShort };
}

/** A video the settings ask to enhance (bigger, or smoother). Never one the enhancer already finished, unless `tapped`. */
export function needsEnhance(f: EnhanceFileInfo, target: '4k' | '1440p', fps: 60 | 120, id?: string, tapped = false): boolean {
  if (!tapped && (f.enhanced !== undefined || (id !== undefined && marks.has(keyOf(id, f.name))))) return false;
  return enhancePlan(f, target, fps) !== null;
}

/** "1080p", "720p", "480p" for a video size. */
export function shortLabel(width: number, height: number): string {
  const s = Math.min(width, height);
  const l = Math.max(width, height);
  if (s >= 2000 || l >= 3800) return '4K';
  if (s >= 1400 || l >= 2500) return '1440p';
  if (s >= 1000 || l >= 1900) return '1080p';
  if (s >= 700 || l >= 1260) return '720p';
  return `${s}p`;
}

/** Why a downloaded video isn't (or won't be) enhanced, for the Downloads list; null when it would be. */
export function skipReason(f: EnhanceFileInfo, target: '4k' | '1440p', fps: 60 | 120, id?: string): string | null {
  if (f.kind !== 'video' || !f.width || !f.height) return null;
  const mark = id !== undefined ? marks.get(keyOf(id, f.name)) : undefined;
  if (f.enhanced !== undefined || mark) {
    if (mark && mark.method === 'reencode') return 'Converted for this iPhone';
    return `Enhanced: ${shortLabel(f.width, f.height)}${f.fps ? ` · ${Math.round(f.fps)} fps` : ''}`;
  }
  if (enhancePlan(f, target, fps)) return null;
  const shortIn = Math.min(f.width, f.height);
  const [short] = SIDES[target];
  const sharp = shortIn >= UPSCALE_BELOW || shortIn * 1.01 >= short;
  const parts: string[] = [];
  if (sharp) parts.push(`Already sharp: ${shortLabel(f.width, f.height)}`);
  if (f.fpsKept) parts.push('smoothness not available on this phone');
  else if (f.fps && f.fps > 1) parts.push(`${sharp ? 'smooth' : 'Already smooth'}: ${Math.round(f.fps)} fps`);
  return parts.length ? parts.join(' · ') : null;
}

async function load(): Promise<void> {
  loaded ??= (async () => {
    const saved = await callCore<EnhanceJob[]>('media.enhanceQueue').catch((): EnhanceJob[] => []);
    const have = new Set(queue.map((j) => keyOf(j.id, j.name)));
    const flags = readFlags();
    const back = (Array.isArray(saved) ? saved : [])
      .filter((j) => j && typeof j.id === 'string' && !have.has(keyOf(j.id, j.name)))
      .map((j) => ({ ...j, ...flags.get(keyOf(j.id, j.name)) }));
    queue = [...queue, ...back];
  })();
  return loaded;
}

/** The core keeps id/name/target only: convert and tapped are kept here, by job. */
const FLAGS_KEY = 'tachinovel.v2.enhanceJobFlags';
type JobFlags = Pick<EnhanceJob, 'convert' | 'tapped'>;

function readFlags(): Map<string, JobFlags> {
  try {
    const v = JSON.parse(localStorage.getItem(FLAGS_KEY) ?? '[]') as unknown;
    if (!Array.isArray(v)) return new Map();
    return new Map(v.filter((x): x is [string, JobFlags] => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'object' && x[1] !== null));
  } catch {
    return new Map();
  }
}

async function persist(): Promise<void> {
  try {
    const flags = queue.filter((j) => j.convert || j.tapped).map((j): [string, JobFlags] => [keyOf(j.id, j.name), { ...(j.convert ? { convert: true } : {}), ...(j.tapped ? { tapped: true } : {}) }]);
    localStorage.setItem(FLAGS_KEY, JSON.stringify(flags));
  } catch {
    // storage unavailable: the flags last until the app closes
  }
  await callCore('media.setEnhanceQueue', { jobs: queue }).catch(() => undefined);
}

function codeOf(err: unknown): string {
  const e = err as { code?: unknown; message?: unknown } | null;
  return typeof e?.code === 'string' ? e.code : '';
}

function messageOf(err: unknown): string {
  return String((err as { message?: unknown } | null)?.message ?? err);
}

function isUnimplemented(err: unknown): boolean {
  return codeOf(err) === 'UNIMPLEMENTED' || /not implemented|unimplemented/i.test(messageOf(err));
}

/**
 * Checks every saved job (a crash may have left jobs for deleted, re-downloaded or already enhanced files): a job
 * whose file is gone or already at its target leaves the queue. Leftover half-written files of an enhance that was
 * cut off are deleted natively.
 */
export async function validateQueue(): Promise<void> {
  await load();
  const native = TachiNative as unknown as { enhanceCleanup?: () => Promise<{ removed: number }> };
  await Promise.resolve(native.enhanceCleanup?.())
    .then((r) => {
      if (r && r.removed > 0) logQueue('enh', 'clean', '', `deleted ${r.removed} leftover file${r.removed === 1 ? '' : 's'} from an interrupted enhance`);
    })
    .catch(() => undefined);
  const { fps } = await enhancePrefs();
  const keep: EnhanceJob[] = [];
  for (const job of queue) {
    if (job === running) {
      keep.push(job);
      continue;
    }
    const info = await Promise.race([
      TachiNative.videoInfo({ id: job.id, name: job.name }).then(
        (v) => ({ ok: true as const, v }),
        (err: unknown) => ({ ok: false as const, err }),
      ),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
    ]);
    if (!info) {
      keep.push(job); // no answer: keep it, the run itself has a watchdog
      continue;
    }
    if (!info.ok) {
      if (isUnimplemented(info.err)) {
        keep.push(job);
        continue;
      }
      logQueue('enh', 'drop', keyOf(job.id, job.name), `its file can't be read (${messageOf(info.err)})`);
      continue;
    }
    const f: EnhanceFileInfo = { name: job.name, kind: 'video', bytes: 0, width: info.v.width, height: info.v.height, ...(info.v.fps > 0 ? { fps: info.v.fps } : {}) };
    if (!job.convert && !enhancePlan(f, job.target, fps)) {
      logQueue('enh', 'drop', keyOf(job.id, job.name), skipReason(f, job.target, fps) ?? 'already at its target');
      continue;
    }
    if (!job.tapped && marks.has(keyOf(job.id, job.name))) {
      logQueue('enh', 'drop', keyOf(job.id, job.name), 'the enhancer already finished it');
      continue;
    }
    keep.push(job);
  }
  if (keep.length !== queue.length) {
    queue = keep;
    await persist();
    changed();
  }
}

/** Phone power and heat (powerState + "galleryPowerState"), so the gate can react without polling. */
function watchPower(): void {
  const native = TachiNative as unknown as {
    powerState?: () => Promise<{ charging: boolean; thermal: Thermal; lowPower: boolean }>;
    addListener: (event: string, fn: (e: Record<string, unknown>) => void) => Promise<unknown>;
  };
  const take = (e: Record<string, unknown>): void => {
    const thermal = e.thermal === 'nominal' || e.thermal === 'fair' || e.thermal === 'serious' || e.thermal === 'critical' ? e.thermal : power.thermal;
    power = { charging: typeof e.charging === 'boolean' ? e.charging : power.charging, thermal, lowPower: e.lowPower === true };
    if (hotWait && (thermal === 'nominal' || thermal === 'fair')) hotWait = false;
    kick();
  };
  void native.addListener('galleryPowerState', (e) => {
    powerEvents = true;
    take(e);
  }).catch(() => undefined);
  void Promise.resolve(native.powerState?.())
    .then((p) => {
      if (p) take({ ...p });
    })
    .catch(() => undefined);
  // The native full-screen player is playing while its progress events arrive.
  void native.addListener('galleryVideoProgress', () => {
    nativePlayingUntil = Date.now() + 5000;
    if (running && !cancelReason) kick();
    clearTimeout(playingTimer);
    playingTimer = setTimeout(kick, 5500);
  }).catch(() => undefined);
}

let startedOnce = false;
/** Starts the saved queue (on the phone, once the enhancer is known to exist). */
export function startEnhanceQueue(): void {
  if (startedOnce) return;
  startedOnce = true;
  void (async () => {
    await load();
    await moveDefaults().catch(() => undefined);
    watchPower();
    if (!(await enhanceCaps()).enhance) {
      unavailable = true;
      changed();
      return;
    }
    await validateQueue().catch(() => undefined);
    kick();
  })();
}

/** Adds jobs at the end (or the front); a file already waiting keeps its place. Returns how many were added. */
export async function queueEnhance(jobs: EnhanceJob[], front = false): Promise<number> {
  await load();
  const have = new Set(queue.map((j) => keyOf(j.id, j.name)));
  if (running) have.add(keyOf(running.id, running.name));
  const add = jobs.filter((j) => !have.has(keyOf(j.id, j.name)));
  if (!add.length) return 0;
  for (const j of add) {
    failed.delete(keyOf(j.id, j.name));
    failCounts.delete(keyOf(j.id, j.name));
  }
  saveFailed();
  if (!queue.length && !running) doneInRun = 0;
  queue = front ? [...add, ...queue] : [...queue, ...add];
  await persist();
  kick();
  return add.length;
}

/** A download was removed: its jobs leave the queue and a running one stops. */
export async function dropEnhance(id: string): Promise<void> {
  await load();
  queue = queue.filter((j) => j.id !== id);
  for (const k of [...failed]) if (k.startsWith(`${id}/`)) failed.delete(k);
  saveFailed();
  let unmarked = false;
  for (const k of [...marks.keys()]) {
    if (k.startsWith(`${id}/`)) {
      marks.delete(k);
      unmarked = true;
    }
  }
  if (unmarked) saveMarks();
  if (running?.id === id) {
    cancelReason = 'removed';
    await TachiNative.cancelEnhance({ id }).catch(() => undefined);
  }
  await persist();
  changed();
}

export function pauseEnhance(): void {
  userPaused = true;
  kick();
}

export function resumeEnhance(): void {
  userPaused = false;
  hotWait = false;
  clearTimeout(retryTimer);
  kick();
}

/**
 * After a download: reads each video's real size and frame rate (kept on the download), and queues the ones the
 * Enhance To / Smoothness settings ask for (unless "Enhance downloads" is Off), and every one the native side said
 * must be converted. Quiet where the phone has no enhancer.
 */
export async function afterDownload(id: string, files: { name: string; kind: 'photo' | 'video'; convert?: boolean }[]): Promise<void> {
  const videos = files.filter((f) => f.kind === 'video');
  if (!videos.length) return;
  const [prefs, caps] = await Promise.all([enhancePrefs(), enhanceCaps()]);
  const auto = enhanceWhen() !== 'off' && prefs.target !== 'off' && caps.enhance;
  const target = prefs.target === 'off' ? '4k' : prefs.target;
  const jobs: EnhanceJob[] = [];
  for (const v of videos) {
    const info = await measure(id, v.name);
    if (!info) continue;
    await callCore('media.downloadUpdate', { id, name: v.name, ...info }).catch(() => undefined);
    if (processed(id, { name: v.name })) continue; // the enhancer already finished it: never again on its own
    const f: EnhanceFileInfo = { ...v, bytes: 0, ...info };
    const wants = auto && needsEnhance(f, target, prefs.fps, id);
    if (v.convert && caps.enhance) jobs.push({ id, name: v.name, target: wants ? target : sizeTarget(info), convert: true });
    else if (wants) jobs.push({ id, name: v.name, target });
    else if (auto) logQueue('enh', 'skip', keyOf(id, v.name), skipReason(f, target, prefs.fps, id) ?? 'nothing to enhance');
  }
  if (jobs.length) await queueEnhance(jobs);
}

/** A convert-only job keeps the size: the target its own size already meets (nothing to upscale). */
function sizeTarget(info: { width: number; height: number }): '4k' | '1440p' {
  return Math.min(info.width, info.height) > 1440 ? '4k' : '1440p';
}

/** A saved video's size and frame rate, or null where it can't be read (or there is no native side). */
export async function measure(id: string, name: string): Promise<{ width: number; height: number; fps?: number } | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 10_000);
  });
  const info = await Promise.race([TachiNative.videoInfo({ id, name }).catch(() => null), timeout]).finally(() => clearTimeout(timer));
  if (!info || !(info.width > 0) || !(info.height > 0)) return null;
  return { width: info.width, height: info.height, ...(info.fps > 0 ? { fps: info.fps } : {}) };
}

async function pump(): Promise<void> {
  if (running || unavailable || gateNow()) return;
  const job = queue[0];
  if (!job) return;
  running = job;
  fraction = 0;
  cancelReason = null;
  changed();
  const { fps } = await enhancePrefs();
  let sawFrame = false;
  let last = Date.now();
  const sub = TachiNative.addListener('galleryEnhanceProgress', (e) => {
    if (running && e.id === running.id && e.name === running.name) {
      fraction = e.fraction;
      sawFrame = true;
      last = Date.now();
      changed();
    }
  }).catch(() => null);
  const watchdog = setInterval(() => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') last = Date.now();
    if (cancelReason || Date.now() - last < (sawFrame ? STALL_MS : FIRST_FRAME_MS)) return;
    cancelReason = 'watchdog';
    logQueue('enh', 'watchdog', keyOf(job.id, job.name), sawFrame ? 'no progress for a minute' : 'never started');
    void TachiNative.cancelEnhance({ id: job.id }).catch(() => undefined);
  }, 5000);
  let next = true;
  try {
    const opts = { id: job.id, name: job.name, target: job.target, fps, ...(job.convert ? { convert: true } : {}) };
    const r = await TachiNative.enhanceVideo(opts);
    // An answer without a size: there is no enhancer behind this call (a stub off the phone). Stop quietly.
    if (!r || !(r.width > 0)) {
      unavailable = true;
      next = false;
      return;
    }
    const kept = r.method.includes('fps-kept');
    markProcessed(job.id, job.name, { target: job.target, fps, method: job.convert && r.method === 'reencode' ? 'reencode' : r.method });
    await callCore('media.downloadUpdate', {
      id: job.id,
      name: job.name,
      bytes: r.bytes,
      width: r.width,
      height: r.height,
      fps: r.fps,
      ...(r.method === 'none' || job.convert ? {} : { enhanced: job.target }),
      ...(kept ? { fpsKept: true } : {}),
    }).catch(() => undefined);
    finishJob(job);
  } catch (err) {
    next = handleFailure(job, err);
  } finally {
    clearInterval(watchdog);
    void sub.then((h) => h?.remove());
    running = null;
    fraction = 0;
    cancelReason = null;
    changed();
    if (next) void pump();
  }
}

function finishJob(job: EnhanceJob): void {
  queue = queue.filter((j) => !(j.id === job.id && j.name === job.name));
  failCounts.delete(keyOf(job.id, job.name));
  doneInRun++;
  if (!queue.length) doneInRun = 0;
  void persist();
}

/** Handles a failed job; true = go on with the next one now. */
function handleFailure(job: EnhanceJob, err: unknown): boolean {
  const code = codeOf(err);
  const key = keyOf(job.id, job.name);
  if (isUnimplemented(err)) {
    unavailable = true;
    return false;
  }
  if (code === 'CANCELLED' && cancelReason === 'removed') return true;
  // Waiting (paused by the page, a download, a video playing, the charger): the job stays first and runs later.
  if (code === 'CANCELLED' && cancelReason && cancelReason !== 'watchdog') return false;
  if (code === 'HOT' || code === 'LOW_POWER' || code === 'BACKGROUND') {
    if (code === 'HOT') {
      hotWait = true;
      if (power.thermal === null || power.thermal === 'nominal' || power.thermal === 'fair') power = { ...power, thermal: 'serious' };
      logQueue('enh', 'pause', key, 'the phone got hot: waiting until it cools down');
    }
    if (code === 'LOW_POWER') power = { ...power, lowPower: true };
    if (code !== 'BACKGROUND' && !powerEvents) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        hotWait = false;
        power = { ...power, thermal: null, lowPower: false };
        kick();
      }, RETRY_MS);
    }
    return false;
  }
  if (code === 'BUSY') {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(kick, 3000);
    return false;
  }
  const reason = cancelReason === 'watchdog' ? 'It stopped making progress' : messageOf(err);
  const fails = (failCounts.get(key) ?? 0) + 1;
  failCounts.set(key, fails);
  queue = queue.filter((j) => !(j.id === job.id && j.name === job.name));
  if (fails < MAX_FAILS) {
    queue = [...queue, job]; // once more later, after the others: one bad video never holds up the queue
    logQueue('enh', 'retry', key, `failed once, trying again later: ${reason}`);
  } else {
    failed.add(key);
    failReasons.set(key, reason);
    saveFailed();
    failCounts.delete(key);
    logQueue('enh', 'skip', key, `skipped after ${fails} failures: ${reason}`);
  }
  void persist();
  return true;
}

if (typeof document !== 'undefined') {
  // The app in the background: GPU work is not allowed there, so the run stops and starts again when it is back.
  document.addEventListener('visibilitychange', kick);
  // Any page video starting or stopping (feed, post page, previews): enhance waits while one plays.
  const onPlay = (ev: Event): void => {
    const el = ev.target;
    if (!(el instanceof HTMLMediaElement)) return;
    if (ev.type === 'playing') playingEls.add(el);
    else playingEls.delete(el);
    if (ev.type === 'playing') {
      if (running && !cancelReason) kick();
      return;
    }
    clearTimeout(playingTimer);
    playingTimer = setTimeout(kick, 3000); // a short grace: the next reel usually starts right away
  };
  for (const type of ['playing', 'pause', 'ended', 'emptied', 'abort', 'error']) document.addEventListener(type, onPlay, true);
}
