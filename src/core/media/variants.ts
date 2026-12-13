/**
 * The versions ("rungs") of an HLS stream and the honesty check on a video's resolution (owner 2026-12-12: "sometimes
 * this 1440p doesn't actually feel like 1440p").
 *
 * - parseMultivariant: every #EXT-X-STREAM-INF of a multivariant playlist, with its size, bitrate, frame rate, codecs
 *   and whether its sound is a separate rendition (then the rung's own playlist has no sound and can't be played
 *   alone).
 * - topRung: the highest-quality rung the phone can play: the most pixels, then the highest frame rate, then the highest
 *   peak BANDWIDTH, then AVERAGE-BANDWIDTH (GalleryHLSPlaylist.swift's HLSVariant.best picks the same way for saves).
 *   VP8/VP9 never play in iOS HLS; AV1 only where the caller's canPlay says so.
 * - detailCheck: bits per pixel per frame against a full-detail floor per codec. A file whose bitrate can't fill its
 *   pixels carries the detail of a smaller picture: "1440p in name only". See DETAIL_FLOOR for the numbers.
 * Pure functions, used by the core (media.video, media.measured) and the page (which rung to play).
 */

export interface HlsRung {
  /** The rung's own media playlist (absolute). */
  url: string;
  width?: number;
  height?: number;
  /** Peak bits per second (BANDWIDTH; 0 when absent). */
  bandwidth: number;
  /** AVERAGE-BANDWIDTH, when stated. */
  avgBandwidth?: number;
  /** FRAME-RATE, when stated. */
  fps?: number;
  /** CODECS, lowercased, when stated. */
  codecs?: string;
  /** Its sound is a separate rendition (EXT-X-MEDIA TYPE=AUDIO with a URI): the rung alone plays silent. */
  separateAudio?: boolean;
}

/** At most this many rungs are kept (a real ladder has 3-8). */
const MAX_RUNGS = 16;

/** KEY=VALUE pairs of a tag's attribute list; quoted values keep their commas. */
export function attributes(list: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of list.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    const v = m[2] ?? '';
    out[m[1] as string] = v.startsWith('"') ? v.slice(1, -1) : v;
  }
  return out;
}

/** A URL constructor (the core's JavaScriptCore has none of its own: it passes the plug-in host's polyfill). */
type UrlCtor = new (url: string, base?: string) => { toString(): string };

/**
 * The rungs of a multivariant playlist (http(s) addresses, made absolute against `base`), or null when `text` is not
 * one.
 */
export function parseMultivariant(text: string, base: string, Url: UrlCtor): HlsRung[] | null {
  const absolute = (raw: string): string | null => {
    try {
      return new Url(raw.trim(), base).toString();
    } catch {
      return null;
    }
  };
  if (!/#EXT-X-STREAM-INF/.test(text)) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  // Audio groups that have a rendition with its own URI (sound streamed apart from the picture).
  const separate = new Set<string>();
  for (const l of lines) {
    if (!l.startsWith('#EXT-X-MEDIA:')) continue;
    const a = attributes(l.slice(13));
    if (a.TYPE === 'AUDIO' && a['GROUP-ID'] && a.URI) separate.add(a['GROUP-ID']);
  }
  const out: HlsRung[] = [];
  for (let i = 0; i < lines.length && out.length < MAX_RUNGS; i++) {
    const l = lines[i] as string;
    if (!l.startsWith('#EXT-X-STREAM-INF:')) continue;
    const next = lines.slice(i + 1).find((x) => x.length > 0);
    if (!next || next.startsWith('#')) continue;
    const url = absolute(next);
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const a = attributes(l.slice(18));
    const res = /^(\d+)x(\d+)$/i.exec(a.RESOLUTION ?? '');
    const w = res ? Number(res[1]) : 0;
    const h = res ? Number(res[2]) : 0;
    const fps = Number(a['FRAME-RATE']);
    const avg = Number(a['AVERAGE-BANDWIDTH']);
    out.push({
      url,
      ...(w >= 16 && h >= 16 && w <= 16384 && h <= 16384 ? { width: w, height: h } : {}),
      bandwidth: Number(a.BANDWIDTH) > 0 ? Number(a.BANDWIDTH) : 0,
      ...(avg > 0 ? { avgBandwidth: avg } : {}),
      ...(fps > 0 && fps <= 1000 ? { fps } : {}),
      ...(a.CODECS ? { codecs: a.CODECS.toLowerCase() } : {}),
      ...(a.AUDIO && separate.has(a.AUDIO) ? { separateAudio: true } : {}),
    });
  }
  return out;
}

/** Whether iOS HLS can play these codecs: never VP8/VP9; AV1 only when `canPlay` says so (A17 Pro and newer). */
export function playableCodecs(codecs: string | undefined, canPlay?: (codec: string) => boolean): boolean {
  if (!codecs) return true;
  for (const raw of codecs.split(',')) {
    const c = raw.trim();
    if (c.startsWith('vp09') || c.startsWith('vp9') || c.startsWith('vp08') || c.startsWith('vp8')) return false;
    if (c.startsWith('av01') && !(canPlay?.(c) ?? false)) return false;
  }
  return true;
}

export function pixelsOf(r: Pick<HlsRung, 'width' | 'height'>): number {
  return (r.width ?? 0) * (r.height ?? 0);
}

/** The highest-quality rung the phone can play (see the file comment), or undefined. */
export function topRung(rungs: readonly HlsRung[], canPlay?: (codec: string) => boolean): HlsRung | undefined {
  let best: HlsRung | undefined;
  const key = (r: HlsRung): number[] => [pixelsOf(r), r.fps ?? 0, r.bandwidth, r.avgBandwidth ?? 0];
  for (const r of rungs) {
    if (!playableCodecs(r.codecs, canPlay)) continue;
    if (!best) {
      best = r;
      continue;
    }
    const a = key(r);
    const b = key(best);
    for (let k = 0; k < a.length; k++) {
      if ((a[k] as number) === (b[k] as number)) continue;
      if ((a[k] as number) > (b[k] as number)) best = r;
      break;
    }
  }
  return best;
}

/** A rung's shorter side (1440 for 2560x1440 and 1440x2560), or undefined without RESOLUTION. */
export function rungSide(r: Pick<HlsRung, 'width' | 'height'> | undefined): number | undefined {
  return r?.width && r.height ? Math.min(r.width, r.height) : undefined;
}
