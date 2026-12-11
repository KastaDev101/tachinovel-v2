/**
 * Smooth Motion (60 fps): live frame smoothing in the native players (SuperRes.swift; iOS 26 VideoToolbox low-latency
 * frame interpolation). 30 fps-and-below videos play at 60 while it is on; nothing is re-encoded or saved. The setting
 * lives natively (UserDefaults), so Settings › ERO and the anime player's Picture menu share it; default on.
 * The page keeps a copy (SMOOTH_MOTION_KEY) for backups (core/backup/ui-keys.ts `app`); a restore hands it back.
 */
import { TachiNative } from './prelude.ts';

/** The page's copy of the native setting, '1' / '0' (only for backups: the native value is the one that counts). */
export const SMOOTH_MOTION_KEY = 'tachinovel.v2.smoothMotion';

function remember(on: boolean): void {
  try {
    localStorage.setItem(SMOOTH_MOTION_KEY, on ? '1' : '0');
  } catch {
    // storage blocked: only backups miss it
  }
}

export interface SmoothMotionState {
  /** This phone can smooth live (iOS 26+, the interpolator is supported). */
  supported: boolean;
  /** The setting (default on; also on where it can't run, so it starts working after an update). */
  on: boolean;
}

/** What videoCaps answers, read for Smooth Motion (older builds leave both out: not supported, on). */
export function readSmoothCaps(caps: { upscale?: unknown; smooth?: unknown; smoothOn?: unknown } | null | undefined): SmoothMotionState {
  return { supported: caps?.smooth === true, on: caps?.smoothOn !== false };
}

let ask: Promise<SmoothMotionState> | null = null;
let last: SmoothMotionState | null = null;

/**
 * The phone's answer, asked once (setSmoothMotion keeps it current). `fresh`: ask again (Settings opening: the anime
 * player's Picture menu may have changed it since).
 */
export function smoothMotion(fresh = false): Promise<SmoothMotionState> {
  if (fresh) {
    ask = null;
    last = null;
  }
  ask ??= TachiNative.videoCaps()
    .then((c) => {
      const s = readSmoothCaps(c);
      remember(s.on);
      return s;
    })
    .catch(() => ({ supported: false, on: true }))
    .then((s) => (last = last ?? s));
  return ask;
}

/** True when the native player would smooth here (supported and on). */
export async function smoothMotionOn(): Promise<boolean> {
  const s = await smoothMotion();
  return s.supported && s.on;
}

/** Turns Smooth Motion on or off (stored natively); answers the state after it. */
export async function setSmoothMotion(on: boolean): Promise<SmoothMotionState> {
  const before = await smoothMotion();
  const r = await TachiNative.setSmoothMotion({ on });
  last = { supported: before.supported, on: r.on !== false && on };
  ask = Promise.resolve(last);
  remember(last.on);
  return last;
}

/** After a restore wrote the backup's copy back: the native setting follows it (when the backup had one). */
export async function applyRestoredSmoothMotion(): Promise<void> {
  let saved: string | null;
  try {
    saved = localStorage.getItem(SMOOTH_MOTION_KEY);
  } catch {
    return;
  }
  if (saved !== '1' && saved !== '0') return;
  const want = saved === '1';
  if ((await smoothMotion(true)).on !== want) await setSmoothMotion(want).catch(() => undefined);
}

/** Tests only: forget the cached answer. */
export function resetSmoothMotionForTests(): void {
  ask = null;
  last = null;
}
