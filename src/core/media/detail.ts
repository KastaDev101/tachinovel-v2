/**
 * Does a video's bitrate carry its resolution? (owner 2026-12-12: "sometimes this 1440p doesn't actually feel like
 * 1440p"). Bits per pixel per frame against a per-codec floor; used by the core's truth (truth.ts: the "~720p" badge)
 * and the players' long-press info line (src/ui/media/quality-info.ts, in the lazy ERO player script). Kept apart from
 * variants.ts so the main UI bundle never carries it.
 */

/** "HEVC" / "H.264" / "AV1" / "VP9" for a CODECS value or a four-character code, else undefined. */
export function codecName(codecs: string | undefined): string | undefined {
  const c = (codecs ?? '').toLowerCase();
  if (/\b(hvc1|hev1|dvh1|dvhe)/.test(c)) return 'HEVC';
  if (/\bav01/.test(c)) return 'AV1';
  if (/\bvp0?9/.test(c)) return 'VP9';
  if (/\b(avc1|avc3)/.test(c)) return 'H.264';
  return undefined;
}

/**
 * Bits per pixel per frame below which an encode can no longer carry its own resolution's detail, per codec. Set at
 * the low end of real streaming ladders so a normal file is never flagged:
 *   - H.264 0.05: Apple's HLS authoring ladder runs 1080p30 at 6-7.8 Mb/s (0.10-0.125), YouTube's 1080p30 H.264 at
 *     ~3-4 Mb/s (0.05-0.064);
 *   - HEVC / AV1 0.03: Apple's HEVC ladder runs 2160p30 at 11.6 Mb/s (0.047) and 1080p30 at 4.5 Mb/s (0.072).
 * Unknown codec: the HEVC floor (the lower one, so fewer flags).
 */
export const DETAIL_FLOOR = { h264: 0.05, efficient: 0.03 } as const;
/** Flag only when the picture's detail is at most this share of its stated side (pixels at most 56 %). */
export const DETAIL_FLAG_RATIO = 0.75;
/** Frame rate assumed when none is known: the lowest common one, which gives the highest (kindest) bits per pixel. */
export const ASSUMED_FPS = 24;

export interface DetailCheck {
  /** Bits per pixel per frame. */
  bpp: number;
  /** The floor it was held against. */
  floor: number;
  /** The shorter side of the picture this bitrate can fill with full detail (never above the stated side). */
  detailSide: number;
  /** Proven low: detailSide <= DETAIL_FLAG_RATIO of the stated side. */
  low: boolean;
}

/**
 * Whether a video's bitrate can carry its resolution. `bitrate` in bits per second (a stream's AVERAGE-BANDWIDTH, else
 * its peak; a file's size * 8 / length): the sound is in it too, so the check errs on the kind side.
 */
export function detailCheck(o: { width: number; height: number; bitrate: number; fps?: number; codecs?: string }): DetailCheck | undefined {
  const { width, height, bitrate } = o;
  if (!(width > 0 && height > 0 && bitrate > 0) || !Number.isFinite(bitrate)) return undefined;
  const fps = o.fps && o.fps > 0 && o.fps <= 240 ? o.fps : ASSUMED_FPS;
  const floor = codecName(o.codecs) === 'H.264' ? DETAIL_FLOOR.h264 : DETAIL_FLOOR.efficient;
  const bpp = bitrate / (width * height * fps);
  const side = Math.min(width, height);
  const detailSide = Math.min(side, Math.round(side * Math.sqrt(bpp / floor)));
  return { bpp, floor, detailSide, low: detailSide <= side * DETAIL_FLAG_RATIO };
}
