/**
 * Automatic recovery for a video that won't start (owner: "every video must load"). On an error, or no first frame
 * in time, the next way to play it is tried silently, the poster and a small spinner staying up throughout:
 *   reload the same address → a fresh address from the core (signed links expire: reels are resolved ahead) →
 *   the same address through the app's relay → the relay with the HEVC re-tag → the native player (no tap).
 * Only when every route failed does the caller show its error, with a one-line reason. Each failure, and the route
 * that finally played, goes into a small ring kept on the phone (no network, no share UI) for Diagnostics.
 */
import { Capacitor } from '@capacitor/core';
import type { MediaStream } from '../../core/media/contract.ts';

/** auto: from the top version's own playlist to the player's own pick (play-quality.ts). */
export type VideoRoute = 'direct' | 'auto' | 'reload' | 'fresh' | 'relay' | 'retag' | 'native';
const ALL_ROUTES: VideoRoute[] = ['reload', 'fresh', 'relay', 'retag', 'native'];

export interface VideoDiag {
  at: number;
  /** The gallery source's id (a "site N" key, never a name). */
  source: string;
  post: string;
  /** mp4 / hls, plus "hev1" for a stream that needs the re-tag. */
  container: string;
  tried: { route: VideoRoute; reason: string }[];
  /** The route that played it, or null when all of them failed. */
  won: VideoRoute | null;
}

const DIAG_KEY = 'tachinovel.v2.videoDiag';
const DIAG_MAX = 60;

export function videoDiagnostics(): VideoDiag[] {
  try {
    const a: unknown = JSON.parse(localStorage.getItem(DIAG_KEY) ?? '[]');
    return Array.isArray(a) ? (a as VideoDiag[]) : [];
  } catch {
    return [];
  }
}
export function clearVideoDiagnostics(): void {
  try {
    localStorage.removeItem(DIAG_KEY);
  } catch {
    // storage blocked: nothing kept anyway
  }
}
/** Notes a playback event in the Video Problems ring (also play-quality.ts's fallbacks). */
export function noteVideoDiag(d: VideoDiag): void {
  note(d);
}
function note(d: VideoDiag): void {
  try {
    localStorage.setItem(DIAG_KEY, JSON.stringify([d, ...videoDiagnostics()].slice(0, DIAG_MAX)));
  } catch {
    // storage full or blocked: diagnostics are best effort
  }
}

/**
 * The stream through the app's relay (tnvid://, GalleryVideoProxy.swift: sends the adapter's headers, re-tags HEVC
 * with r=1). MP4 only. A test build may stand in a relay of its own (window.__tnVideoRelay: the PC sweep does).
 */
export function relayVideoUrl(s: MediaStream, retag: boolean): string | null {
  if (s.type !== 'mp4' || !/^https?:/i.test(s.url)) return null;
  const stand = (globalThis as { __tnVideoRelay?: (url: string, retag: boolean) => string }).__tnVideoRelay;
  if (stand) return stand(s.url, retag);
  if (Capacitor.isNativePlatform()) {
    if (!/^https:/i.test(s.url)) return null;
    return `tnvid://v?u=${encodeURIComponent(s.url)}&h=${encodeURIComponent(btoa(JSON.stringify(s.headers ?? {})))}${retag ? '&r=1' : ''}`;
  }
  return null;
}

/** A short reason from the element's error (WebKit says no more than this; a 403 shows as "blocked"). */
function reasonOf(v: HTMLVideoElement): string {
  const e = v.error;
  const base = !e ? 'no first frame' : e.code === 1 ? 'aborted' : e.code === 2 ? 'network error' : e.code === 3 ? 'decode error' : 'unsupported format or blocked';
  const msg = e?.message?.trim();
  return msg ? `${base} (${msg.slice(0, 60)})` : base;
}

export interface Rescue {
  /** Starts the no-first-frame watch (on screen now). */
  arm: (ms?: number) => void;
  /** Try Again: the chain from the start, on the same stream. */
  restart: () => void;
  /** The element is going away: no more retries. */
  stop: () => void;
}

export function rescueVideo(o: {
  v: HTMLVideoElement;
  sourceId: string;
  postId: string;
  stream: MediaStream;
  /** Where the page's player plays a stream from (null: only the native player can). */
  pageUrl: (s: MediaStream) => string | null;
  /** A brand-new address (past every cache). */
  fresh: () => Promise<MediaStream>;
  /** On screen / the player still open: retries that play (and the native player) only then. */
  wanted: () => boolean;
  /** Poster and spinner (a retry is under way). */
  spin: () => void;
  /** Every route failed: the error, with this reason. */
  fail: (reason: string) => void;
  /** The last resort: the native player (resolves when it closes). */
  native?: (s: MediaStream) => Promise<void>;
  /** The routes to try (default all). A downloaded file: reload once, then the native player (never the network). */
  routes?: VideoRoute[];
  /**
   * Playing the top version's own playlist (play-quality.ts): the first step of the chain is the player's own pick over
   * the full stream (keeps the position), before any reload.
   */
  quality?: { onTop(): boolean; toAuto(reason: string): boolean };
}): Rescue {
  const { v } = o;
  const ROUTES = o.routes ?? ALL_ROUTES;
  let s = o.stream;
  let step = 0;
  let route: VideoRoute = 'direct';
  let tried: VideoDiag['tried'] = [];
  let timer = 0;
  let busy = false;
  let over = false;
  const disarm = (): void => {
    clearTimeout(timer);
    timer = 0;
  };
  const arm = (ms = 8000): void => {
    disarm();
    if (over) return;
    timer = window.setTimeout(() => {
      timer = 0;
      if (!over && v.readyState < 2 && o.wanted()) void next(`no first frame in ${Math.round(ms / 1000)} s`);
    }, ms);
  };
  const log = (won: VideoRoute | null): void => {
    if (!tried.length) return;
    note({ at: Date.now(), source: o.sourceId, post: o.postId, container: `${s.type}${s.retag ? ' hev1' : ''}`, tried, won });
    tried = [];
  };
  const play = (url: string): void => {
    route = ROUTES[step - 1] as VideoRoute;
    v.src = url;
    if (o.wanted()) void v.play().catch(() => undefined);
    arm(6000);
  };
  const next = async (reason: string): Promise<void> => {
    if (busy || over) return;
    busy = true;
    disarm();
    tried.push({ route, reason });
    o.spin();
    if (o.quality?.onTop() && o.quality.toAuto(reason)) {
      // toAuto noted it in Video Problems itself.
      route = 'auto';
      tried = [];
      busy = false;
      arm(6000);
      return;
    }
    try {
      while (step < ROUTES.length) {
        const r = ROUTES[step] as VideoRoute;
        // The native player opens over everything: only for the video on screen (an off-screen one waits).
        if (r === 'native' && !o.wanted()) return;
        step++;
        if (r === 'reload') {
          if (!v.src) continue;
          const t = v.currentTime;
          route = r;
          if (t > 0) v.addEventListener('loadedmetadata', () => void (v.currentTime = t), { once: true });
          v.load();
          if (o.wanted()) void v.play().catch(() => undefined);
          arm(6000);
          return;
        }
        if (r === 'fresh') {
          try {
            s = await o.fresh();
          } catch (err) {
            tried.push({ route: r, reason: err instanceof Error ? err.message.slice(0, 80) : 'no address' });
            continue;
          }
          if (over || !v.isConnected) return;
          const url = o.pageUrl(s);
          if (url) {
            play(url);
            return;
          }
          continue;
        }
        if (r === 'relay' || r === 'retag') {
          const url = relayVideoUrl(s, r === 'retag');
          if (!url || url === v.src) continue;
          play(url);
          return;
        }
        if (o.native && Capacitor.isNativePlatform()) {
          route = r;
          over = true;
          try {
            await o.native(s);
            log(r);
          } catch (err) {
            tried.push({ route: r, reason: err instanceof Error ? err.message.slice(0, 80) : 'native player failed' });
            log(null);
            o.fail(tried.at(-1)?.reason ?? reason);
          }
          return;
        }
      }
      over = true;
      const last = tried.at(-1)?.reason ?? reason;
      log(null);
      o.fail(last);
    } finally {
      busy = false;
    }
  };
  v.addEventListener('error', () => {
    if (!over && v.src && v.isConnected) void next(reasonOf(v));
  });
  v.addEventListener('playing', () => {
    disarm();
    // Played: the route that worked is noted, and a later failure (a dropped connection) starts the chain afresh.
    if (tried.length) log(route);
    step = 0;
  });
  return {
    arm,
    restart: () => {
      over = false;
      step = 0;
      route = 'direct';
      tried = [];
      const url = o.pageUrl(s);
      if (url) {
        v.src = url;
        if (o.wanted()) void v.play().catch(() => undefined);
      }
      arm(8000);
    },
    stop: () => {
      over = true;
      disarm();
    },
  };
}
