/**
 * Full-screen video picture: Fill (the whole screen, edges cropped, like Netflix / Crunchyroll; the default) or Fit
 * (the whole frame, with bars). One app-wide choice shared by every player: the gallery reels and full-screen player
 * (media-ui.ts), the page's anime player (anime/web-player.tsx) and the native players, which get it when they open
 * and hand back a pinch's change (GalleryVideo.swift, AnimePlayerViewController.swift; UserDefaults there).
 * A pinch out picks Fill, a pinch in Fit; it is remembered on this phone.
 */
export type VideoFit = 'fill' | 'fit';

export const VIDEO_FIT_KEY = 'tachinovel.v2.videoFit';
/** Window event after the choice changed (any player, or the ERO setting). */
export const VIDEO_FIT_CHANGED = 'tn-video-fit';

/** In Fill, a video is cropped at most this share of either side; past it (a wide video on an upright screen, or
 * the other way round) the whole frame shows unless a second pinch out asks for it. */
export const FILL_MAX_CROP = 0.5;
/** In Fit, a video still fills when that crops this share or less (almost the screen's shape anyway). */
export const FIT_MAX_CROP = 0.08;

export function videoFit(): VideoFit {
  try {
    return localStorage.getItem(VIDEO_FIT_KEY) === 'fit' ? 'fit' : 'fill';
  } catch {
    return 'fill';
  }
}

/** Remembers `v` (app-wide) and tells the open players. */
export function setVideoFit(v: VideoFit): void {
  const was = videoFit();
  try {
    localStorage.setItem(VIDEO_FIT_KEY, v);
  } catch {
    // storage blocked: the players still follow the event for this session
  }
  if (was !== v && typeof window !== 'undefined') window.dispatchEvent(new Event(VIDEO_FIT_CHANGED));
}

/** A native player's answer ({ fill } on close, or its pinch event): adopted when it is a real boolean. */
export function adoptNativeFit(fill: unknown): void {
  if (typeof fill === 'boolean') setVideoFit(fill ? 'fill' : 'fit');
}

/** What a pinch with this final scale asks for (out = Fill, in = Fit), or null for a small one. */
export function fitFromPinch(scale: number): VideoFit | null {
  if (!Number.isFinite(scale)) return null;
  return scale > 1.15 ? 'fill' : scale < 0.87 ? 'fit' : null;
}

/** Share of a w x h video that filling a sw x sh screen cuts off (0 = same shape as the screen). */
export function coverCrop(w: number, h: number, sw: number, sh: number): number {
  if (!(w > 0 && h > 0 && sw > 0 && sh > 0)) return 0;
  const a = w / h;
  const b = sw / sh;
  return 1 - Math.min(a, b) / Math.max(a, b);
}

/** Whether a w x h video fills a sw x sh screen under `fit` (`forced`: a second pinch out, fill whatever it crops). */
export function shouldFill(fit: VideoFit, w: number, h: number, sw: number, sh: number, forced = false): boolean {
  const crop = coverCrop(w, h, sw, sh);
  if (fit === 'fit') return crop <= FIT_MAX_CROP;
  return forced || crop <= FILL_MAX_CROP;
}
