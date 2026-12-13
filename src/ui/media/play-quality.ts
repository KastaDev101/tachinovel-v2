/**
 * Highest quality for streamed videos, and the truth about what plays (owner 2026-12-12: "sometimes this 1440p doesn't
 * actually feel like 1440p ... make sure we're getting the absolute highest quality possible").
 *
 * Why: the page's <video> plays an HLS stream through WebKit's own player, which picks the version itself: it starts
 * on a low one and climbs, and it sizes the picture to the box on screen (a 1440p reel in a 393-pt-wide box is given a
 * smaller version). The core now reads the stream's versions (media.video → stream.variants, core/media/variants.ts);
 * the main players (Watch feed, post page, the native full screen) start straight on the top version's own playlist,
 * so there is nothing lower to fall to. Settings › ERO › Video Quality decides when ('wifi' default: on Wi-Fi; 'always';
 * 'auto' = the player's own pick). A top version that won't start or keeps stalling falls back to the player's own pick
 * by itself (watchQuality), noted in Video Problems as route "auto".
 *
 * Truth: once a picture is decoded, its real size goes to the core (media.measured, core/media/truth.ts), which then
 * shows it on every tile instead of the site's claim, and flags a bitrate too low for its size ("~720p"). A long press
 * on a player shows the facts: "Playing 2560×1440 · top of 4 · 8.4 Mb/s · HEVC" (no share button).
 */
import type { MediaStream } from '../../core/media/contract.ts';
import { type HlsRung, pixelsOf, topRung } from '../../core/media/variants.ts';
import { callCore } from '../capacitor-client.ts';
import { eroPlayerScript } from '../ero-player/lazy.ts';
import { expensiveNetwork } from '../net-policy.ts';
import type { QualityState } from './quality-info.ts';
import { noteVideoDiag } from './video-rescue.ts';

export type VideoQuality = 'wifi' | 'always' | 'auto';
export const VIDEO_QUALITY_LABELS: Record<VideoQuality, string> = { wifi: 'Highest on Wi-Fi', always: 'Always Highest', auto: 'Automatic' };

let mode: VideoQuality = 'wifi';
let asked = false;

/** The setting (cached; read from the core once). */
export function videoQualityMode(): VideoQuality {
  if (!asked) {
    asked = true;
    void callCore<{ videoQuality?: VideoQuality }>('media.prefs')
      .then((p) => {
        if (p.videoQuality === 'always' || p.videoQuality === 'auto' || p.videoQuality === 'wifi') mode = p.videoQuality;
      })
      .catch(() => undefined);
  }
  return mode;
}

/** Settings › ERO › Video Quality changed (it also saves it in the core). */
export function setVideoQualityMode(m: VideoQuality): void {
  asked = true;
  mode = m;
}
// Settings › ERO › Video Quality (ero-section.ts) tells the players without loading this code.
if (typeof window !== 'undefined') {
  window.addEventListener('tn-video-quality', (e) => {
    const m = (e as CustomEvent<unknown>).detail;
    if (m === 'wifi' || m === 'always' || m === 'auto') setVideoQualityMode(m);
  });
}

/** Whether the main players start on the top version now. */
export function topAllowed(): boolean {
  const m = videoQualityMode();
  return m === 'always' || (m === 'wifi' && !expensiveNetwork());
}

const canPlayMemo = new Map<string, boolean>();
/** Whether this WebKit can decode a codec (asked once each; only AV1 depends on the phone). */
function canPlay(codec: string): boolean {
  let ok = canPlayMemo.get(codec);
  if (ok === undefined) {
    ok = typeof document !== 'undefined' && document.createElement('video').canPlayType(`video/mp4; codecs="${codec}"`) !== '';
    canPlayMemo.set(codec, ok);
  }
  return ok;
}

/**
 * The version to start on, or undefined when the stream gives no choice (an MP4, a single version, versions the core
 * couldn't read) or its top one can't be played alone (its sound is a separate rendition: the player's own pick then).
 */
export function topOf(s: MediaStream): HlsRung | undefined {
  if (s.type !== 'hls' || !s.variants || s.variants.length < 2) return undefined;
  const top = topRung(s.variants, canPlay);
  return top && !top.separateAudio ? top : undefined;
}

/** Where the page's main player loads `s` from: the top version when allowed, else `base` (the page's own address). */
export function playSrc(s: MediaStream, base: (s: MediaStream) => string | null): string | null {
  const url = base(s);
  if (url === null || url !== s.url) return url; // relayed / headers: a single file, nothing to pick
  const top = topAllowed() ? topOf(s) : undefined;
  return top ? top.url : url;
}

/** The native full-screen player's address and info line for `s` (the top version when allowed). */
export function nativeSrc(s: MediaStream): { url: string; quality?: { rungs: number; top: boolean; width?: number; height?: number; bitrate?: number; codecs?: string } } {
  const top = topOf(s);
  const use = top && topAllowed() ? top : undefined;
  if (!top || !s.variants) return { url: s.url };
  const { fps: _fps, ...info } = rungInfo(top);
  return { url: use ? use.url : s.url, quality: { rungs: s.variants.length, top: !!use, ...info } };
}

/** Drops the unknown (undefined) fields (exactOptionalPropertyTypes). */
function known<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o as T;
}

type RungInfo = { width?: number; height?: number; bitrate?: number; fps?: number; codecs?: string };
/** A rung's size, bitrate (average, else peak), frame rate and codecs, the known ones. */
function rungInfo(r: HlsRung): RungInfo {
  return known<RungInfo>({ width: r.width, height: r.height, bitrate: (r.avgBandwidth ?? r.bandwidth) || undefined, fps: r.fps, codecs: r.codecs });
}

export interface QualityFacts {
  height: number;
  soft?: number;
}

/** Reports a measured picture to the core (truth.ts); resolves with the post's height/soft now, or null. */
export function reportMeasured(args: {
  sourceId: string;
  postId: string;
  how: 'stream' | 'play' | 'file';
  width: number;
  height: number;
  index?: number;
  bitrate?: number;
  fps?: number;
  codecs?: string;
  probe?: { url: string; headers?: Record<string, string> };
  duration?: number;
}): Promise<QualityFacts | null> {
  if (!args.sourceId || !args.postId || !(args.width > 0) || !(args.height > 0)) return Promise.resolve(null);
  return callCore<{ height: number; soft?: number }>('media.measured', args)
    .then((r) => ({ height: r.height, ...(r.soft !== undefined ? { soft: r.soft } : {}) }))
    .catch(() => null);
}

export interface QualityWatch {
  /** Playing the top version's own playlist now. */
  onTop(): boolean;
  /** Falls back to the player's own pick (keeps the position); false when not on the top version. */
  toAuto(reason: string): boolean;
  /** The starvation guard paused the video (starve-guard.ts onHold). */
  noteHold(): void;
  /** Where a retry loads a (fresh) stream from: its top version, unless the top version already failed here. */
  pick(st: MediaStream): string | null;
  /** What the long-press info line says (quality-info.ts builds the words). */
  state(): QualityState;
  stop(): void;
}

/** Holds on the top version within this window before it falls back. */
const HOLDS_TO_FALL = 2;
const HOLD_WINDOW_MS = 30_000;
/** One hold this long on the top version falls back too. */
const LONG_HOLD_MS = 6_000;

/**
 * Watches a main player: reports the decoded size (and what it proves) to the core, and falls back from the top
 * version to the player's own pick when it keeps stalling. `claimed`: the size the list/site said (for the info line).
 */
export function watchQuality(
  v: HTMLVideoElement,
  s: MediaStream,
  o: {
    sourceId: string;
    postId: string;
    index: number;
    claimed?: number;
    /** The page's own address for the stream (the fallback). */
    base: (s: MediaStream) => string | null;
    /** The core's answer after a report (badges on screen can follow it). */
    onFacts?: (f: QualityFacts) => void;
    now?: () => number;
  },
): QualityWatch {
  const now = o.now ?? (() => Date.now());
  const top = topOf(s);
  const local = /^(tnfile|file|capacitor):/i.test(s.url);
  let fell = '';
  let reported = '';
  let facts: QualityFacts | null = null;
  let holds: number[] = [];
  let longTimer = 0;
  let stopped = false;
  const onTop = (): boolean => !!top && !fell && v.src === top.url;

  const measure = (): void => {
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (stopped || !(w > 0 && h > 0) || !o.postId) return;
    const key = `${w}x${h}|${onTop()}`;
    if (key === reported) return;
    reported = key;
    const of = { sourceId: o.sourceId, postId: o.postId, index: o.index };
    const d = v.duration > 0 && Number.isFinite(v.duration) ? v.duration : 0;
    // The top version: its decode is the truth. An MP4 / saved file: the decode, plus its size → bitrate. The player's
    // own pick plays some version: only the stream's best declared size is proven.
    const report: Parameters<typeof reportMeasured>[0] | null =
      top && onTop()
        ? { ...of, ...rungInfo(top), how: 'play', width: w, height: h }
        : s.type === 'mp4' || local
          ? { ...of, how: 'play', width: w, height: h, ...(!local && d ? { probe: known({ url: s.url, headers: s.headers }), duration: d } : {}) }
          : top?.width && top.height
            ? { ...of, ...rungInfo(top), how: 'stream', width: top.width, height: top.height }
            : null;
    if (!report) return;
    void reportMeasured(report).then((f) => {
      if (!f || stopped) return;
      facts = f;
      o.onFacts?.(f);
    });
  };
  v.addEventListener('loadedmetadata', measure);
  v.addEventListener('resize', measure);

  const toAuto = (reason: string): boolean => {
    if (!onTop()) return false;
    const base = o.base(s) ?? s.url;
    fell = reason;
    const t = v.currentTime;
    const wanted = !v.paused || !!v.dataset.starveHold;
    if (t > 0) v.addEventListener('loadedmetadata', () => void (v.currentTime = t), { once: true });
    v.src = base;
    if (wanted) void v.play().catch(() => undefined);
    noteVideoDiag({ at: Date.now(), source: o.sourceId, post: o.postId, container: `hls ${top ? `${top.width ?? '?'}x${top.height ?? '?'}` : ''}`.trim(), tried: [{ route: 'direct', reason: `top version: ${reason}` }], won: 'auto' });
    return true;
  };

  const noteHold = (): void => {
    if (!onTop()) return;
    const t = now();
    holds = [...holds.filter((x) => t - x < HOLD_WINDOW_MS), t];
    if (holds.length >= HOLDS_TO_FALL) {
      toAuto(`stalled ${holds.length} times in ${Math.round(HOLD_WINDOW_MS / 1000)} s`);
      return;
    }
    clearTimeout(longTimer);
    longTimer = window.setTimeout(() => {
      if (v.dataset.starveHold && v.isConnected) toAuto(`stalled for ${Math.round(LONG_HOLD_MS / 1000)} s`);
    }, LONG_HOLD_MS);
  };

  const state = (): QualityState => {
    const w = v.videoWidth;
    const h = v.videoHeight;
    const sizes = [...(s.variants ?? [])].sort((a, b) => pixelsOf(b) - pixelsOf(a)).map((r): [number, number] => [r.width ?? 0, r.height ?? 0]);
    const kind: QualityState['kind'] = top ? (onTop() ? 'top' : 'auto') : s.type === 'hls' ? (s.variants?.length === 1 ? 'one' : s.variants?.length ? 'sep' : 'unread') : local ? 'saved' : 'file';
    return known<QualityState>({
      w,
      h,
      kind,
      sizes,
      top: top && rungInfo(top),
      why: kind === 'auto' ? fell || (videoQualityMode() === 'auto' ? 'mode' : expensiveNetwork() ? 'net' : 'own') : undefined,
      claimed: o.claimed,
      soft: facts?.soft,
    });
  };

  return {
    onTop,
    toAuto,
    noteHold,
    pick: (st) => (fell ? o.base(st) : playSrc(st, o.base)),
    state,
    stop: () => {
      stopped = true;
      clearTimeout(longTimer);
      v.removeEventListener('loadedmetadata', measure);
      v.removeEventListener('resize', measure);
    },
  };
}

/**
 * Long press (0.55 s, finger still) anywhere on `box` shows the info line of the player `watch()` gives, for 6 s; the
 * tap that ends the press does nothing else. Returns a stop function.
 */
export function longPressInfo(box: HTMLElement, watch: () => QualityWatch | null): () => void {
  let timer = 0;
  let x0 = 0;
  let y0 = 0;
  let swallowUntil = 0;
  const cancel = (): void => {
    clearTimeout(timer);
    timer = 0;
  };
  // The words and the line itself are in the lazy ERO player script (quality-info.ts).
  const show = (): void => {
    const w = watch();
    if (!w) return;
    swallowUntil = Date.now() + 800;
    void eroPlayerScript.load().then(
      (ui) => {
        if (box.isConnected) ui.showQualityInfo(box, ui.describeQuality(w.state()));
      },
      () => undefined,
    );
  };
  const down = (ev: PointerEvent): void => {
    if ((ev.target as Element | null)?.closest('button, input, [data-pseekw], [data-scrub]')) return;
    x0 = ev.clientX;
    y0 = ev.clientY;
    cancel();
    timer = window.setTimeout(() => {
      timer = 0;
      show();
    }, 550);
  };
  const move = (ev: PointerEvent): void => {
    if (timer && Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10) cancel();
  };
  const click = (ev: Event): void => {
    if (Date.now() < swallowUntil) {
      swallowUntil = 0;
      ev.stopImmediatePropagation();
      ev.preventDefault();
    }
  };
  box.addEventListener('pointerdown', down);
  box.addEventListener('pointermove', move);
  box.addEventListener('pointerup', cancel);
  box.addEventListener('pointercancel', cancel);
  box.addEventListener('click', click, true);
  return () => {
    cancel();
    box.removeEventListener('pointerdown', down);
    box.removeEventListener('pointermove', move);
    box.removeEventListener('pointerup', cancel);
    box.removeEventListener('pointercancel', cancel);
    box.removeEventListener('click', click, true);
  };
}
