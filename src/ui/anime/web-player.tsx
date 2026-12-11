/**
 * The page's own player, used where the native one isn't there (an older app, the PC test shell, the demo): the same
 * "mini Crunchyroll" controls as the native player. Skip Intro / Credits (auto-skip optional), the next-episode card
 * with a countdown, Sub / Dub, subtitles (track, off, size), quality, speed, back / forward buttons and double-tap
 * (the Settings › Anime step), a scrubber with seek previews from the site's sprite, resume, and progress saved as it
 * plays. Gestures: swipe up / down on the left half for brightness (the page dims the picture: it can't set the
 * screen's), on the right half for volume where the page can set it (iOS keeps a page's volume at the hardware
 * buttons, so there the whole width is brightness); drag sideways to seek with a time preview; the lock button stops every
 * touch until a press and hold. The picture fills the
 * screen by default (app-wide Fill / Fit, native/video-fit.ts): pinch in for Fit, out for Fill, or Playback › Picture.
 * Demo streams (demo.invalid) play on a clock with generated frames; a real stream plays in a <video> when it needs
 * no request headers (otherwise only the native player can send them, and the screen says so).
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { CheckRow, Section, Segmented } from '@v1/ui/components/controls.tsx';
import { ErrorState, SkeletonLine } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { pop } from '@v1/ui/state/nav.ts';
import type { AnimeSubSize } from '../../core/anime/contract.ts';
import { activeSkip, clock, nextCardAt, skipLabel, variantLabel } from '../../core/anime/playback.ts';
import { cuesAt, cueSpans, thumbAt } from '../../core/anime/subtitles.ts';
import { animeUiError } from './common.tsx';
import { animeCall, animeDemoScript } from './data.ts';
import { setAnimePlaying, sweepWatchedDownloads } from './downloads.ts';
import { sessionFor, type EpisodeState, type PlayerSession } from './player.ts';
import { fitFromPinch, setVideoFit, VIDEO_FIT_CHANGED, type VideoFit, videoFit } from '../native/video-fit.ts';
import { useImmersive } from '../native/use-immersive.ts';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
const SIZE_PX: Record<AnimeSubSize, number> = { small: 15, medium: 19, large: 24, xlarge: 30 };
const HIDE_AFTER_MS = 3500;
/** Darkest the brightness swipe dims the picture. */
const MAX_DIM = 0.75;
/** Press and hold this long on the locked screen to unlock. */
const UNLOCK_MS = 800;

/** What the controls drive: a <video>, or the demo's clock. */
interface Clock {
  time: number;
  duration: number;
  paused: boolean;
  rate: number;
}

const isDemoStream = (url: string): boolean => /^https:\/\/demo\.invalid\//.test(url);

/** The player's own glyphs (drawn here: the app's symbol set has no "10 s", captions or speaker symbols). */
function Glyph(props: { name: 'back10' | 'fwd10' | 'captions' | 'speaker'; size: number; step?: number }): VNode {
  const back = props.name === 'back10';
  return (
    <svg width={props.size} height={props.size} viewBox="0 0 24 24" aria-hidden="true" class="an-glyph">
      {props.name === 'speaker' ? (
        <>
          <path d="M3.5 9.2h3.6L12 5v14l-4.9-4.2H3.5z" fill="currentColor" />
          <path d="M15.2 8.6a5 5 0 0 1 0 6.8M17.8 6.2a8.4 8.4 0 0 1 0 11.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
        </>
      ) : props.name === 'captions' ? (
        <>
          <rect x="2.5" y="5" width="19" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="1.9" />
          <path d="M10.5 10.2a2.4 2.4 0 1 0 0 3.6M17 10.2a2.4 2.4 0 1 0 0 3.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
        </>
      ) : (
        <>
          <path d={back ? 'M11 4.5A8 8 0 1 1 4.6 9.2' : 'M13 4.5a8 8 0 1 0 6.4 4.7'} fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
          <path d={back ? 'M11 1.6v5.8L7.2 4.5z' : 'M13 1.6v5.8l3.8-2.9z'} fill="currentColor" />
          <text x="12" y="16.3" text-anchor="middle" font-size="7.4" font-weight="700" fill="currentColor">
            {props.step ?? 10}
          </text>
        </>
      )}
    </svg>
  );
}


/** Can this page change a video's volume? iOS WebKit ignores it (the hardware buttons own it): the value stays 1. */
let volumeOk: boolean | null = null;
function volumeSettable(v: HTMLVideoElement | null): boolean {
  if (!v) return false;
  if (volumeOk === null) {
    const probe = document.createElement('video');
    probe.volume = 0.5;
    volumeOk = Math.abs(probe.volume - 0.5) < 0.01;
  }
  return volumeOk;
}
export function AnimePlayerScreen(props: { sourceId: string; animeKey: string; episode: number }): VNode {
  const session = useMemo(() => sessionFor({ sourceId: props.sourceId, key: props.animeKey, episode: props.episode, name: '' }), [props.sourceId, props.animeKey]);
  const [, force] = useState(0);
  const [error, setError] = useState<ReturnType<typeof animeUiError> | null>(null);
  const [episode, setEpisode] = useState(props.episode);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  // Playing here: delete after watched leaves this episode alone until the player closes, then may take it.
  useEffect(() => {
    setAnimePlaying('web', true);
    return () => {
      setAnimePlaying('web', false);
      void sweepWatchedDownloads();
    };
  }, []);
  useEffect(() => {
    setError(null);
    session.load(episode).catch((err: unknown) => {
      if ((err as { code?: string }).code !== 'CANCELLED') setError(animeUiError(err));
    });
  }, [session, episode, attempt]);

  const s = session.state && session.state.episode === episode ? session.state : null;
  return (
    <div class="an-player" data-testid="anime-player">
      {s ? (
        <PlayerView key={`${s.episode}`} session={session} state={s} onEpisode={setEpisode} />
      ) : (
        <div class="an-player-wait">
          <button type="button" class="an-pbtn an-close tap tap-dim" onClick={() => pop()} aria-label="Close" data-testid="anime-player-close">
            <Icon name="xmark" size={20} />
          </button>
          {error ? (
            <ErrorState error={error} {...(error.retryable ? { onRetry: () => setAttempt((n) => n + 1) } : {})} />
          ) : (
            <div class="an-player-loading">
              <SkeletonLine width="40%" height={14} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function PlayerView(props: { session: PlayerSession; state: EpisodeState; onEpisode: (n: number) => void }): VNode {
  const { session, state } = props;
  const settings = session.settings;
  const video = useRef<HTMLVideoElement>(null);
  const [quality, setQuality] = useState<string>('auto');
  // The picked height's stream of this variant (Auto: the first, usually the adaptive master playlist).
  const stream = useMemo(() => {
    if (quality === 'auto') return state.stream;
    for (const sv of state.variant.servers) for (const x of sv.streams) if (String(x.height) === quality) return { url: x.url, type: x.type, headers: x.headers ?? {} };
    return state.stream;
  }, [state, quality]);
  const demo = isDemoStream(stream.url);
  const needsNative = !demo && Object.keys(stream.headers).length > 0;
  const [clk, setClk] = useState<Clock>({ time: state.startAt, duration: state.duration, paused: false, rate: 1 });
  const clkRef = useRef(clk);
  clkRef.current = clk;
  const [shown, setShown] = useState(true);
  const [sheet, setSheet] = useState<'subs' | 'quality' | 'speed' | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [nextCancelled, setNextCancelled] = useState(false);
  const [flash, setFlash] = useState<{ side: 'l' | 'r'; n: number } | null>(null);
  const [subSize, setSubSize] = useState<AnimeSubSize>(settings?.style.size ?? 'medium');
  const [fit, setFit] = useState<VideoFit>(videoFit);
  const hideTimer = useRef(0);
  const skipped = useRef(new Set<string>());
  const step = settings?.seekStep || 10;
  const [locked, setLocked] = useState(false);
  const [lockHint, setLockHint] = useState(false);
  // Full screen like the native player: the status bar only while the controls show (src/ui/native/immersive.ts).
  useImmersive(!(shown && !locked) && sheet === null);
  const [dim, setDim] = useState(0);
  /** The swipe's level (brightness / volume, 0..1) or the drag's seek target, shown mid-screen while it moves. */
  const [hud, setHud] = useState<{ kind: 'brightness' | 'volume'; level: number } | { kind: 'seek'; to: number; from: number } | null>(null);
  const hudTimer = useRef(0);

  // ---- the clock (demo) or the <video> ----
  useEffect(() => {
    if (!demo) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      setClk((c) => (c.paused || c.time >= c.duration ? c : { ...c, time: Math.min(c.duration, c.time + dt * c.rate) }));
    }, 200);
    return () => window.clearInterval(id);
  }, [demo]);

  useEffect(() => {
    const v = video.current;
    if (demo || needsNative || !v) return;
    const sync = (): void => setClk({ time: v.currentTime, duration: Number.isFinite(v.duration) ? v.duration : state.duration, paused: v.paused, rate: v.playbackRate });
    for (const ev of ['timeupdate', 'durationchange', 'play', 'pause', 'ratechange', 'seeked']) v.addEventListener(ev, sync);
    v.currentTime = clkRef.current.time || state.startAt;
    void v.play().catch(() => undefined);
    return () => {
      for (const ev of ['timeupdate', 'durationchange', 'play', 'pause', 'ratechange', 'seeked']) v.removeEventListener(ev, sync);
    };
  }, [stream.url]);

  const seek = (t: number): void => {
    const to = Math.max(0, Math.min(clkRef.current.duration || t, t));
    if (video.current && !demo) video.current.currentTime = to;
    setClk((c) => ({ ...c, time: to }));
  };
  const setPaused = (p: boolean): void => {
    if (video.current && !demo) {
      if (p) video.current.pause();
      else void video.current.play().catch(() => undefined);
    }
    setClk((c) => ({ ...c, paused: p }));
    void session.progress(clkRef.current.time, clkRef.current.duration, true);
  };
  const setRate = (r: number): void => {
    if (video.current && !demo) video.current.playbackRate = r;
    setClk((c) => ({ ...c, rate: r }));
  };

  // ---- progress, auto-skip, the end ----
  const t = clk.time;
  const skip = activeSkip(state.skips, t);
  const cardAt = state.next ? nextCardAt(clk.duration, state.skips) : null;
  const countdown = settings?.countdown ?? 5;
  // The countdown runs from when the card first shows (a seek into the credits starts it, not jumps past it).
  const cardFrom = useRef<number | null>(null);
  if (cardAt === null || t < cardAt) cardFrom.current = null;
  else cardFrom.current ??= t;
  const left = cardFrom.current !== null ? Math.max(0, Math.ceil(cardFrom.current + countdown - t)) : null;
  const showCard = state.next !== null && left !== null && !nextCancelled;
  // The card takes the place of Skip Credits (Play Now does that job).
  const pill = skip && !session.autoSkip(skip.kind) && !(showCard && skip.kind === 'outro') ? skip : null;

  useEffect(() => {
    void session.progress(t, clk.duration);
    if (skip && session.autoSkip(skip.kind) && !skipped.current.has(`${skip.kind}${skip.start}`)) {
      skipped.current.add(`${skip.kind}${skip.start}`);
      seek(skip.end);
    }
    if (showCard && settings?.autoNext && left === 0) goNext();
    if (!state.next && clk.duration > 0 && t >= clk.duration && !clk.paused) setPaused(true);
  }, [Math.floor(t)]);

  useEffect(
    () => () => {
      // Leaving the player: where it stopped.
      void session.progress(clkRef.current.time, clkRef.current.duration, true);
    },
    [],
  );

  function goNext(): void {
    const n = state.next;
    if (!n) return;
    void session.progress(clkRef.current.duration, clkRef.current.duration, true).then(() => props.onEpisode(n.episode));
  }

  // ---- controls visibility ----
  const poke = (): void => {
    setShown(true);
    window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => !clkRef.current.paused && setShown(false), HIDE_AFTER_MS);
  };
  useEffect(() => {
    poke();
    return () => window.clearTimeout(hideTimer.current);
  }, []);

  // ---- Fill / Fit (app-wide; another player or the ERO setting may change it) ----
  useEffect(() => {
    const sync = (): void => setFit(videoFit());
    window.addEventListener(VIDEO_FIT_CHANGED, sync);
    return () => window.removeEventListener(VIDEO_FIT_CHANGED, sync);
  }, []);
  const chooseFit = (v: VideoFit): void => {
    setVideoFit(v);
    setFit(v);
  };
  // A pinch on the picture: iOS gesture events carry the scale; elsewhere two-finger touches.
  const pinch0 = useRef(0);
  const pinch1 = useRef(0);
  const touchDist = (t: TouchList): number => Math.hypot((t[0]?.clientX ?? 0) - (t[1]?.clientX ?? 0), (t[0]?.clientY ?? 0) - (t[1]?.clientY ?? 0));
  const pinched = (scale: number): void => {
    const v = fitFromPinch(scale);
    if (v) chooseFit(v);
  };
  const gestureEnd = (e: Event): void => {
    e.preventDefault();
    pinched((e as Event & { scale?: number }).scale ?? 1);
  };
  const surfaceRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const stop = (e: Event): void => e.preventDefault();
    el.addEventListener('gesturestart', stop);
    el.addEventListener('gesturechange', stop);
    el.addEventListener('gestureend', gestureEnd);
    return () => {
      el.removeEventListener('gesturestart', stop);
      el.removeEventListener('gesturechange', stop);
      el.removeEventListener('gestureend', gestureEnd);
    };
  }, []);
  // One finger: a vertical swipe (left half brightness, right half volume) or a sideways drag (seek).
  const pan = useRef<{ x: number; y: number; w: number; h: number; left: boolean; time: number; level: number; axis: 'x' | 'y' | null; to?: number } | null>(null);
  const panned = useRef(false);
  const showHud = (h: NonNullable<typeof hud>): void => {
    window.clearTimeout(hudTimer.current);
    setHud(h);
  };
  const hideHud = (): void => {
    window.clearTimeout(hudTimer.current);
    hudTimer.current = window.setTimeout(() => setHud(null), 600);
  };
  function onTouchStart(e: TouchEvent): void {
    if (e.touches.length === 2) {
      pinch0.current = pinch1.current = touchDist(e.touches);
      pan.current = null;
      return;
    }
    const t = e.touches[0];
    if (e.touches.length !== 1 || !t) return;
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    // Volume only where it can really change (not iOS WebKit, not the demo clock): else the whole width is brightness.
    const left = t.clientX - r.left < r.width / 2 || !volumeSettable(video.current);
    panned.current = false;
    // Near the top or bottom edge the system's own swipes (Control Center, the home bar) win.
    if (t.clientY - r.top < 24 || r.bottom - t.clientY < 24) return;
    pan.current = { x: t.clientX, y: t.clientY, w: r.width, h: r.height, left, time: clkRef.current.time, level: left ? 1 - dim / MAX_DIM : (video.current?.volume ?? 1), axis: null };
  }
  function onTouchMove(e: TouchEvent): void {
    if (e.touches.length === 2 && pinch0.current) {
      pinch1.current = touchDist(e.touches);
      return;
    }
    const p = pan.current;
    const t = e.touches[0];
    if (!p || !t || e.touches.length !== 1) return;
    const dx = t.clientX - p.x;
    const dy = t.clientY - p.y;
    p.axis ??= Math.hypot(dx, dy) < 12 ? null : Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (!p.axis) return;
    e.preventDefault();
    panned.current = true;
    if (p.axis === 'x') {
      const length = clkRef.current.duration;
      // A full sideways swipe covers two minutes (or the whole episode when shorter).
      const to = Math.max(0, Math.min(length || Infinity, p.time + (dx / p.w) * Math.min(120, length || 120)));
      p.to = to;
      showHud({ kind: 'seek', to, from: p.time });
      return;
    }
    const level = Math.max(0, Math.min(1, p.level - dy / (p.h * 0.8)));
    if (p.left) setDim((1 - level) * MAX_DIM);
    else if (video.current) video.current.volume = level;
    showHud({ kind: p.left ? 'brightness' : 'volume', level });
  }
  function onTouchEnd(e: TouchEvent): void {
    const p = pan.current;
    if (p && e.touches.length === 0) {
      pan.current = null;
      if (p.axis === 'x' && p.to !== undefined) seek(p.to);
      if (p.axis) hideHud();
    }
    if (!pinch0.current || e.touches.length > 1) return;
    // iOS also sends gesture events for the same pinch: those decide there.
    if (!('ongesturestart' in window)) pinched(pinch1.current / pinch0.current);
    pinch0.current = pinch1.current = 0;
  }

  // Double-tap the left / right third: ±10 s. A single tap toggles the controls.
  const lastTap = useRef<{ at: number; side: 'l' | 'r' | 'c' }>({ at: 0, side: 'c' });
  const singleTimer = useRef(0);
  function onSurface(e: MouseEvent): void {
    // The end of a swipe or drag isn't a tap.
    if (panned.current) {
      panned.current = false;
      return;
    }
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const side = x < 0.35 ? 'l' : x > 0.65 ? 'r' : 'c';
    const now = Date.now();
    if (side !== 'c' && lastTap.current.side === side && now - lastTap.current.at < 300) {
      window.clearTimeout(singleTimer.current);
      jump(side === 'l' ? -step : step);
      lastTap.current = { at: 0, side: 'c' };
      return;
    }
    lastTap.current = { at: now, side };
    window.clearTimeout(singleTimer.current);
    singleTimer.current = window.setTimeout(() => (shown ? setShown(false) : poke()), side === 'c' ? 0 : 260);
  }
  function jump(d: number): void {
    seek(clkRef.current.time + d);
    setFlash((f) => ({ side: d < 0 ? 'l' : 'r', n: (f?.n ?? 0) + 1 }));
    poke();
  }

  // ---- the lock: every touch stops until a press and hold ----
  const holdTimer = useRef(0);
  const hintTimer = useRef(0);
  const lock = (): void => {
    setLocked(true);
    setShown(false);
    setSheet(null);
    flashHint();
  };
  function flashHint(): void {
    setLockHint(true);
    window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => setLockHint(false), 2200);
  }
  function holdStart(): void {
    flashHint();
    window.clearTimeout(holdTimer.current);
    holdTimer.current = window.setTimeout(() => {
      setLocked(false);
      setLockHint(false);
      poke();
    }, UNLOCK_MS);
  }
  const holdEnd = (): void => window.clearTimeout(holdTimer.current);
  useEffect(
    () => () => {
      window.clearTimeout(holdTimer.current);
      window.clearTimeout(hintTimer.current);
      window.clearTimeout(hudTimer.current);
    },
    [],
  );
  // Picture in Picture when the app is left: the setting acts in the native player (AnimePlayerViewController.swift); here only a
  // browser that knows the attribute follows it (WKWebView doesn't).
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (settings?.autoPip !== false) v.setAttribute('autopictureinpicture', '');
    else v.removeAttribute('autopictureinpicture');
  }, [stream.url, settings?.autoPip]);

  const cues = state.track ? cuesAt(state.cues, t) : [];
  const preview = scrub !== null ? thumbAt(state.thumbnails, scrub) : null;
  const style = settings?.style;
  // Demo streams come only from the demo, so its script (stillArt, demoAsset) has run whenever one plays.
  const art = animeDemoScript.loaded();
  const frame = demo && art ? art.stillArt(session.name || session.key, state.episode, clk.duration ? t / clk.duration : 0) : undefined;

  return (
    <div class={`an-pv${shown && !locked ? ' is-shown' : ''}${fit === 'fill' ? ' is-fill' : ''}${locked ? ' is-locked' : ''}`} data-fit={fit}>
      <div class="an-stage">
        {demo ? <img class="an-frame" src={frame} alt="" data-testid="anime-demo-frame" /> : needsNative ? null : <video ref={video} class="an-video" src={stream.url} playsInline preload="auto" />}
        {needsNative && (
          <div class="an-native-only" data-testid="anime-native-only">
            <Icon name="tv" size={28} />
            <p>This stream plays in the app’s own player. Update TachiNovel to watch it.</p>
          </div>
        )}
        {dim > 0 && <div class="an-dim" style={{ opacity: dim }} aria-hidden="true" data-testid="anime-dim" />}
        <div ref={surfaceRef} class="an-surface" onClick={onSurface} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} data-testid="anime-surface" />
        {flash && (
          <span class={`an-flash is-${flash.side}`} key={flash.n} aria-hidden="true">
            <Glyph name={flash.side === 'l' ? 'back10' : 'fwd10'} size={22} step={step} />
            {step} s
          </span>
        )}
        {hud && (
          <div class="an-hud" data-testid="anime-hud" data-kind={hud.kind}>
            {hud.kind === 'seek' ? (
              <>
                <span class="an-hud-time tabular">
                  {clock(hud.to)} / {clock(clk.duration)}
                </span>
                <span class="an-hud-delta tabular">
                  {hud.to >= hud.from ? '+' : '−'}
                  {clock(Math.abs(hud.to - hud.from))}
                </span>
              </>
            ) : (
              <>
                {hud.kind === 'brightness' ? <Icon name="sun.max" size={20} /> : <Glyph name="speaker" size={20} />}
                <span class="an-hud-bar">
                  <span style={{ width: `${Math.round(hud.level * 100)}%` }} />
                </span>
              </>
            )}
          </div>
        )}
        {cues.length > 0 && (
          <div class={`an-cues${showCard ? ' is-raised-2' : shown || pill ? ' is-raised' : ''} is-${style?.background ?? 'shadow'}${style?.outline ? ' is-outline' : ''} font-${style?.font ?? 'system'}`} style={{ fontSize: `${SIZE_PX[subSize]}px`, color: style?.color ?? '#fff' }} data-testid="anime-cues">
            {cues.map((c, i) => (
              <p key={`${c.start}-${i}`} class={`an-cue is-${c.line} is-${c.align}`} data-testid="anime-cue">
                {cueSpans(c.text).map((line, j) => (
                  <span class="an-cue-line" key={j}>
                    {line.map((sp, k) => (
                      <span key={k} class={`${sp.i ? 'i ' : ''}${sp.b ? 'b ' : ''}${sp.u ? 'u' : ''}`}>
                        {sp.text}
                      </span>
                    ))}
                  </span>
                ))}
              </p>
            ))}
          </div>
        )}
      </div>

      <div class="an-top">
        <button type="button" class="an-pbtn tap tap-dim" onClick={() => pop()} aria-label="Close" data-testid="anime-player-close">
          <Icon name="chevron.down" size={20} />
        </button>
        <div class="an-top-titles">
          <span class="an-top-series ellipsis">{session.name}</span>
          <span class="an-top-ep ellipsis" data-testid="anime-player-title">
            {state.title}
          </span>
        </div>
        <button type="button" class="an-pbtn tap tap-dim" onClick={lock} aria-label="Lock the screen" data-testid="anime-lock">
          <Icon name="lock.fill" size={18} />
        </button>
        <button type="button" class="an-pbtn tap tap-dim" onClick={() => setSheet('subs')} aria-label="Subtitles" data-testid="anime-subs-button">
          <Glyph name="captions" size={22} />
        </button>
        <button type="button" class="an-pbtn tap tap-dim" onClick={() => setSheet('quality')} aria-label="Quality and speed" data-testid="anime-quality-button">
          <Icon name="slider.horizontal.3" size={20} />
        </button>
      </div>

      <div class="an-mid">
        <button type="button" class="an-pbtn is-big tap tap-dim" onClick={() => jump(-step)} aria-label={`Back ${step} seconds`} data-testid="anime-back10">
          <Glyph name="back10" size={32} step={step} />
        </button>
        <button type="button" class="an-pbtn is-huge tap tap-dim" onClick={() => setPaused(!clk.paused)} aria-label={clk.paused ? 'Play' : 'Pause'} data-testid="anime-play-toggle" data-paused={clk.paused ? '1' : '0'}>
          <Icon name={clk.paused ? 'play.fill' : 'pause.fill'} size={38} />
        </button>
        <button type="button" class="an-pbtn is-big tap tap-dim" onClick={() => jump(step)} aria-label={`Forward ${step} seconds`} data-testid="anime-fwd10">
          <Glyph name="fwd10" size={32} step={step} />
        </button>
      </div>

      <div class="an-bottom">
        {state.audios.length > 1 && (
          <div class="an-audio" data-testid="anime-audio">
            <Segmented
              label="Audio"
              options={state.audios.map((v) => ({ value: v.audio, label: v.audio === 'dub' ? 'Dub' : 'Sub' }))}
              value={state.variant.audio}
              onChange={(a) => {
                const v = state.audios.find((x) => x.audio === a);
                if (v) void session.switchVariant(v, clkRef.current.time);
              }}
            />
          </div>
        )}
        <div class="an-scrub">
          {preview && scrub !== null && (
            <span class="an-preview" style={{ left: `${(scrub / (clk.duration || 1)) * 100}%` }} data-testid="anime-seek-preview">
              <span class="an-preview-img" style={{ backgroundImage: `url("${art ? art.demoAsset(preview.url) : preview.url}")`, backgroundPosition: `-${preview.x * (160 / (preview.w || 160))}px -${preview.y * (90 / (preview.h || 90))}px`, backgroundSize: preview.w ? `${(1600 * 160) / preview.w}px auto` : 'cover' }} />
              <span class="an-preview-time tabular">{clock(scrub)}</span>
            </span>
          )}
          <span class="an-time tabular" data-testid="anime-time">
            {clock(scrub ?? t)}
          </span>
          <input
            type="range"
            class="an-range"
            min={0}
            max={Math.max(1, Math.round(clk.duration))}
            step={1}
            value={Math.round(scrub ?? t)}
            style={{ '--pct': `${((scrub ?? t) / (clk.duration || 1)) * 100}%` }}
            aria-label="Seek"
            data-testid="anime-seek"
            onInput={(e) => {
              setScrub(Number(e.currentTarget.value));
              poke();
            }}
            onChange={(e) => {
              seek(Number(e.currentTarget.value));
              setScrub(null);
            }}
          />
          <span class="an-time tabular">-{clock(Math.max(0, clk.duration - (scrub ?? t)))}</span>
        </div>
        <div class="an-row">
          {state.prev && (
            <button type="button" class="an-chip tap tap-dim" onClick={() => props.onEpisode(state.prev!.episode)} data-testid="anime-prev-episode">
              <Icon name="backward.end.fill" size={13} />
              Previous
            </button>
          )}
          <button type="button" class="an-chip tap tap-dim" onClick={() => setSheet('speed')} data-testid="anime-speed">
            {clk.rate === 1 ? 'Speed' : `${clk.rate}×`}
          </button>
          {state.next && (
            <button type="button" class="an-chip tap tap-dim" onClick={goNext} data-testid="anime-next-episode">
              Next Episode
              <Icon name="forward.end.fill" size={13} />
            </button>
          )}
        </div>
      </div>

      {locked && (
        <div class="an-lock-shield" onPointerDown={holdStart} onPointerUp={holdEnd} onPointerCancel={holdEnd} onPointerLeave={holdEnd} onContextMenu={(e) => e.preventDefault()} data-testid="anime-lock-shield">
          <span class={`an-lock-hint${lockHint ? ' is-on' : ''}`}>
            <Icon name="lock.fill" size={15} />
            Screen locked · press and hold to unlock
          </span>
        </div>
      )}

      {pill && (
        <button type="button" class="an-skip tap tap-fill" onClick={() => seek(pill.end)} data-testid="anime-skip" data-kind={pill.kind}>
          {skipLabel(pill.kind)}
          {state.skipsFrom === 'aniskip' && <span class="an-skip-src">AniSkip</span>}
        </button>
      )}

      {showCard && state.next && (
        <div class="an-next" data-testid="anime-next-card">
          <span class="an-next-label">Up Next{settings?.autoNext && left !== null ? ` in ${left}` : ''}</span>
          <span class="an-next-title ellipsis">{state.next.title}</span>
          <div class="an-next-actions">
            <button type="button" class="an-chip tap tap-dim" onClick={() => setNextCancelled(true)} data-testid="anime-next-cancel">
              Cancel
            </button>
            <button type="button" class="an-chip is-primary tap tap-fill" onClick={goNext} data-testid="anime-next-now">
              <Icon name="play.fill" size={12} />
              Play Now
            </button>
          </div>
        </div>
      )}

      <Sheet open={sheet === 'subs'} onClose={() => setSheet(null)} title="Subtitles" detents={['fit']} testId="anime-subs-sheet">
        <Section header={state.variant.subs === 'hard' ? 'Burned into the picture' : 'Track'}>
          <CheckRow title="Off" checked={state.track === null} onClick={() => {
              setSheet(null);
              void session.selectTrack(null);
            }} testId="anime-sub-off" />
          {state.tracks.map((tr) => (
            <CheckRow key={tr.id} title={tr.label} checked={state.track === tr.id} onClick={() => {
                setSheet(null);
                void session.selectTrack(tr.id);
              }} testId={`anime-sub-track-${tr.id}`} />
          ))}
        </Section>
        <Section header="Size">
          <div class="an-sheet-pad">
            <Segmented
              label="Subtitle size"
              options={(['small', 'medium', 'large', 'xlarge'] as AnimeSubSize[]).map((z) => ({ value: z, label: z === 'xlarge' ? 'XL' : z[0]!.toUpperCase() + z.slice(1) }))}
              value={subSize}
              onChange={(z) => {
                setSubSize(z);
                void animeCall('anime.settings.set', { style: { size: z } }).catch(() => undefined);
              }}
            />
          </div>
        </Section>
      </Sheet>

      <Sheet open={sheet === 'quality'} onClose={() => setSheet(null)} title="Playback" detents={['fit']} testId="anime-quality-sheet">
        <Section header="Quality">
          {state.saved ? (
            <CheckRow title={state.saved} checked onClick={() => setSheet(null)} testId="anime-quality-saved" />
          ) : (
            <CheckRow title="Auto" checked={quality === 'auto'} onClick={() => {
              setQuality('auto');
              setSheet(null);
            }} testId="anime-quality-auto" />
          )}
          {!state.saved && [...new Set(state.variant.servers.flatMap((sv) => sv.streams.map((x) => x.height).filter((h): h is number => !!h)))]
            .sort((a, b) => b - a)
            .map((h) => (
              <CheckRow key={h} title={`${h}p`} checked={quality === String(h)} onClick={() => {
                  setQuality(String(h));
                  setSheet(null);
                }} testId={`anime-quality-${h}`} />
            ))}
        </Section>
        <Section header="Picture">
          <CheckRow title="Fill Screen" checked={fit === 'fill'} onClick={() => {
              chooseFit('fill');
              setSheet(null);
            }} testId="anime-fit-fill" />
          <CheckRow title="Fit Whole Picture" checked={fit === 'fit'} onClick={() => {
              chooseFit('fit');
              setSheet(null);
            }} testId="anime-fit-fit" />
        </Section>
        {state.variants.length > 1 && (
          <Section header="Version">
            {state.variants.map((v, i) => (
              <CheckRow key={i} title={`${variantLabel(v)} · ${v.provider}`} checked={v === state.variant} onClick={() => {
                  setSheet(null);
                  void session.switchVariant(v, clkRef.current.time);
                }} testId={`anime-variant-${i}`} />
            ))}
          </Section>
        )}
      </Sheet>

      <Sheet open={sheet === 'speed'} onClose={() => setSheet(null)} title="Speed" detents={['fit']} testId="anime-speed-sheet">
        <Section>
          {SPEEDS.map((r) => (
            <CheckRow
              key={r}
              title={r === 1 ? 'Normal' : `${r}×`}
              checked={clk.rate === r}
              onClick={() => {
                setRate(r);
                setSheet(null);
              }}
              testId={`anime-speed-${String(r).replace('.', '_')}`}
            />
          ))}
        </Section>
      </Sheet>
    </div>
  );
}
