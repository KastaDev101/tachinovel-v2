/**
 * ERO › Downloads: after a post is saved, each video's real size and frame rate are read from the file
 * (TachiNative.videoInfo) and kept on the download (media.downloadUpdate) for the tile's quality pill ("1080p · 30").
 * Never waits on anything else: no re-encoding happens on the phone (the offline Enhance feature was removed, owner
 * decision 2026-12-10; videos are kept as the site serves them, in its highest-quality version).
 *
 * Also the start-up clean-up (cleanupAtStart): every launch, hidden half-written files a cut-off run left in the
 * download folders are deleted natively (downloadsCleanup; saved files are never touched), and once, what the removed
 * Enhance feature left behind is cleared: its queue, the "enhanced" marks on files, its settings and the page's own
 * Enhance keys. The downloads themselves stay. Both log what they freed.
 */
import { callCore } from '../capacitor-client.ts';
import { TachiNative } from '../native/prelude.ts';
import { logQueue } from './queue-log.ts';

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

/** After a download: measures each video and keeps what it reads on the download. */
export async function afterDownload(id: string, files: { name: string; kind: 'photo' | 'video' }[]): Promise<void> {
  for (const v of files) {
    if (v.kind !== 'video') continue;
    const info = await measure(id, v.name);
    if (info) await callCore('media.downloadUpdate', { id, name: v.name, ...info }).catch(() => undefined);
  }
}

/** "1080p", "720p", "480p" (or 4K / 1440p) for a video size: by its short side, or its long side for very wide ones. */
export function shortLabel(width: number, height: number): string {
  const s = Math.min(width, height);
  const l = Math.max(width, height);
  if (s >= 2000 || l >= 3800) return '4K';
  if (s >= 1400 || l >= 2500) return '1440p';
  if (s >= 1000 || l >= 1900) return '1080p';
  if (s >= 700 || l >= 1260) return '720p';
  return `${s}p`;
}

/**
 * Set once the removed Enhance feature's state was cleared.
 * REMOVE AFTER 2027-03-01 (added 2026-12-10): this key, OLD_ENHANCE_KEYS and the one-time clean-up call go with MediaService.clearEnhanceState.
 */
export const ENHANCE_GONE_KEY = 'tachinovel.v2.enhanceRemoved';
/** The page's own keys of the removed Enhance feature (its old queue module kept them). */
export const OLD_ENHANCE_KEYS = [
  'tachinovel.v2.enhanceMarks',
  'tachinovel.v2.enhanceDefaults2',
  'tachinovel.v2.enhanceDefaults3',
  'tachinovel.v2.enhanceFailed',
  'tachinovel.v2.enhanceFailedWhy',
  'tachinovel.v2.enhanceWhen',
  'tachinovel.v2.enhanceJobFlags',
] as const;

/** What the start-up clean-up needs (the app's own by default; tests pass fakes). */
export interface CleanupDeps {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  /** Deletes hidden half-written files in the download folders (never a saved file). */
  sweep: () => Promise<{ removed: number; bytes: number } | null | undefined>;
  core: <T>(method: string, args?: unknown) => Promise<T>;
  log: (message: string) => void;
}

/** "12 MB", "1.4 GB", "640 KB". */
export function bytesText(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

/**
 * Every launch: the leftover sweep (logged when it freed anything). Once: the removed Enhance feature's state.
 * Returns what it did (for tests and the log); never throws.
 */
export async function cleanupAtStart(deps: CleanupDeps): Promise<{ removed: number; bytes: number; cleared: boolean }> {
  const swept = await deps.sweep().catch(() => null);
  const removed = swept && swept.removed > 0 ? swept.removed : 0;
  const bytes = swept && swept.bytes > 0 ? swept.bytes : 0;
  if (removed) deps.log(`deleted ${removed} half-written file${removed === 1 ? '' : 's'} (${bytesText(bytes)} freed); downloads kept`);
  let done: boolean;
  try {
    done = deps.storage.getItem(ENHANCE_GONE_KEY) === '1';
  } catch {
    done = false;
  }
  if (done) return { removed, bytes, cleared: false };
  const r = await deps.core<{ jobs: number; marks: number; prefs: boolean }>('media.clearEnhanceState').catch(() => null);
  if (!r) return { removed, bytes, cleared: false }; // the core couldn't answer: try again next launch
  let keys = 0;
  for (const k of OLD_ENHANCE_KEYS) {
    try {
      if (deps.storage.getItem(k) !== null) keys++;
      deps.storage.removeItem(k);
    } catch {
      // storage unavailable: nothing to clear
    }
  }
  try {
    deps.storage.setItem(ENHANCE_GONE_KEY, '1');
  } catch {
    // storage unavailable: it runs again next launch (harmless: nothing left to clear)
  }
  if (r.jobs || r.marks || r.prefs || keys) {
    const bits = [r.jobs && `${r.jobs} waiting job${r.jobs === 1 ? '' : 's'}`, r.marks && `${r.marks} file mark${r.marks === 1 ? '' : 's'}`, (r.prefs || keys) && 'its settings'].filter(Boolean);
    deps.log(`Enhance was removed: cleared ${bits.join(', ')}; ${removed ? `${bytesText(bytes)} of half-written files freed` : 'no enhanced copies were left to delete'}; downloads kept`);
  }
  return { removed, bytes, cleared: true };
}

let started = false;
/** The app's start-up clean-up (on the phone, once per page load). */
export function startDownloadsCleanup(): void {
  if (started) return;
  started = true;
  void cleanupAtStart({
    storage: localStorage,
    sweep: () => TachiNative.downloadsCleanup(),
    core: (method, args) => callCore(method, args),
    log: (message) => logQueue('dl', 'clean', '', message),
  });
}
