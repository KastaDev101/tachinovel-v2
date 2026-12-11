/**
 * Starvation guard for the page's <video> players (owner bug: "a video keeps playing but looks like a slower frame
 * rate when it loads slowly"). A media element on a starving buffer doesn't always stall cleanly: measured on WebKit
 * (tools/video-starve-bench.ts) its clock crawls at 0.5-0.9x while it still says it is playing, never firing
 * 'waiting', so the picture plays in slow motion. This guard turns that into a clean pause with the caller's spinner:
 *   - it pauses the video itself when less than LOW_AHEAD_S is buffered ahead (and the rest of the video isn't
 *     there), when the clock ran under SLOW_RATIO of real time over the last second, or when the element ran out of
 *     data while still "playing" (no 'waiting' event: a frozen picture with no spinner);
 *   - it plays again once RESUME_AHEAD_S is buffered ahead (or all of the rest), so it doesn't stutter on and off.
 * A pause the user (or the app) makes is never undone by the guard: it only resumes pauses it made itself, and a play
 * the user asks for during a hold ends the hold. While holding, the element carries data-starve-hold (paused-state UI
 * can tell a hold from a real pause).
 */

/**
 * Seconds buffered ahead of a video's position; Infinity when it is buffered to its end; NaN when the player reports no
 * buffered ranges while it has data (some WebKit ports never fill `buffered`: measured on the PC test WebKit).
 */
export function bufferedAhead(v: HTMLVideoElement): number {
  const t = v.currentTime;
  const b = v.buffered;
  if (b.length === 0 && v.readyState >= 2) return Number.NaN;
  for (let k = 0; k < b.length; k++) {
    if (b.start(k) <= t + 0.5 && b.end(k) > t) {
      const end = b.end(k);
      return Number.isFinite(v.duration) && v.duration > 0 && end >= v.duration - 0.25 ? Infinity : end - t;
    }
  }
  return 0;
}

export const STARVE = {
  /** Pause below this many seconds buffered ahead (once playing). */
  LOW_AHEAD_S: 0.5,
  /** Play again at this many seconds buffered ahead (or the rest of the video). */
  RESUME_AHEAD_S: 3,
  /** A clock under this share of real time over the last second = slow motion. */
  SLOW_RATIO: 0.85,
  /** How often the guard looks (ms). */
  EVERY_MS: 250,
  /** A hold ends when nothing more was buffered for this long (ms). */
  NO_GROWTH_MS: 2500,
  /** Without buffer info a hold lasts at least this long (ms; ~3 s of video refills at 1.5x its bitrate) … */
  MIN_HOLD_MS: 2000,
  /** … and at most this long (then the element's own waiting takes over). */
  MAX_HOLD_MS: 8000,
};

export interface StarveGuard {
  /** The guard paused the video and waits for buffer. */
  readonly holding: boolean;
  /** Pauses it made, and seconds spent holding (diagnostics, tests). */
  readonly stats: { holds: number; slowHolds: number; heldMs: number };
  stop(): void;
}

export function guardStarvation(
  v: HTMLVideoElement,
  o: {
    onHold?: () => void;
    onResume?: () => void;
    /** Whether the video should play now (off screen: a hold ends without playing). Default: always. */
    wanted?: () => boolean;
    now?: () => number;
  } = {},
): StarveGuard {
  const now = o.now ?? (() => performance.now());
  let holding = false;
  let heldAt = 0;
  let ownPause = false;
  const stats = { holds: 0, slowHolds: 0, heldMs: 0 };
  /** Clock samples of the last second while playing: [wall ms, media s]. */
  let samples: [number, number][] = [];

  const hold = (slow: boolean): void => {
    holding = true;
    heldAt = now();
    stats.holds++;
    bestAhead = bufferedAhead(v);
    grewAt = heldAt;
    if (slow) stats.slowHolds++;
    samples = [];
    ownPause = true;
    v.dataset.starveHold = '1';
    v.pause();
    o.onHold?.();
  };
  let ownPlay = false;
  const resume = (): void => {
    holding = false;
    stats.heldMs += now() - heldAt;
    samples = [];
    delete v.dataset.starveHold;
    if (o.wanted && !o.wanted()) return;
    ownPlay = true;
    void v.play().catch(() => undefined);
    o.onResume?.();
  };
  const onPlay = (): void => {
    if (ownPlay) {
      ownPlay = false;
      return;
    }
    // The user played during a hold: theirs to decide.
    if (holding) {
      holding = false;
      stats.heldMs += now() - heldAt;
      delete v.dataset.starveHold;
    }
  };
  const onPause = (): void => {
    // A pause the guard didn't make (the user, the feed moving on) ends the hold without resuming.
    if (ownPause) {
      ownPause = false;
      return;
    }
    if (holding) {
      holding = false;
      stats.heldMs += now() - heldAt;
      delete v.dataset.starveHold;
    }
    samples = [];
  };
  v.addEventListener('pause', onPause);
  v.addEventListener('play', onPlay);
  v.addEventListener('seeking', () => (samples = []));

  let seen = false;
  let starvedLooks = 0;
  /** The first frame played (before it the element's own start logic waits for data). */
  let started = false;
  v.addEventListener('playing', () => (started = true));
  /** While holding: the most buffered ahead seen and when it last grew (a player that stops loading while paused). */
  let bestAhead = 0;
  let grewAt = 0;
  const look = (): void => {
    if (!v.isConnected) {
      // Taken off the page for good: the guard ends itself (no timer left behind).
      if (seen) stop();
      return;
    }
    seen = true;
    const ahead = bufferedAhead(v);
    if (holding) {
      const t = now();
      if (ahead > bestAhead + 0.05) {
        bestAhead = ahead;
        grewAt = t;
      }
      // Enough buffered (unknown: the player says it can play through, after a short hold), not wanted any more, or
      // nothing more arrives while paused (some players stop loading a paused video): play on and leave it to the
      // element's own waiting.
      // No buffer info: data for the next frames (readyState 3+) after a hold long enough to refill a few seconds.
      const enough = Number.isNaN(ahead) ? v.readyState >= 3 && t - heldAt >= STARVE.MIN_HOLD_MS : ahead >= STARVE.RESUME_AHEAD_S;
      const stuck = Number.isNaN(ahead) ? t - heldAt > STARVE.MAX_HOLD_MS : t - grewAt > STARVE.NO_GROWTH_MS;
      if (enough || stuck || (o.wanted && !o.wanted())) resume();
      return;
    }
    if (!started) return;
    if (o.wanted && !o.wanted()) {
      samples = [];
      return;
    }
    if (v.paused || v.seeking || v.ended || (typeof document !== 'undefined' && document.hidden)) {
      samples = [];
      starvedLooks = 0;
      return;
    }
    // Out of data while "playing" without a 'waiting' event (measured on WebKit: a frozen picture, no spinner):
    // two looks in a row (~0.5 s) make it a clean hold.
    if (started && v.readyState < 3) {
      samples = [];
      if (++starvedLooks >= 2) {
        starvedLooks = 0;
        hold(false);
      }
      return;
    }
    starvedLooks = 0;
    const known = !Number.isNaN(ahead);
    if (known && ahead < STARVE.LOW_AHEAD_S) return hold(false);
    const t = now();
    samples.push([t, v.currentTime]);
    // Keep at least a second of samples: drop the oldest only while the next one is a second old too (timer ticks
    // drift, e.g. ~260 ms on Windows WebKit; trimming to "at most 1 s" left ~0.78 s and the check never ran).
    while (samples.length > 2 && t - (samples[1]?.[0] ?? t) >= 1000) samples.shift();
    const first = samples[0];
    if (!first || t - first[0] < 900) return;
    const rate = (v.currentTime - first[1]) / ((t - first[0]) / 1000) / (v.playbackRate || 1);
    // Slow clock with little buffered (or no buffer info): starving, not a slow phone (that one a pause can't fix).
    if (rate >= 0 && rate < STARVE.SLOW_RATIO && (!known || ahead < STARVE.RESUME_AHEAD_S)) hold(true);
  };
  const timer = setInterval(look, STARVE.EVERY_MS);
  function stop(): void {
    clearInterval(timer);
    v.removeEventListener('pause', onPause);
    v.removeEventListener('play', onPlay);
    delete v.dataset.starveHold;
  }
  return {
    get holding() {
      return holding;
    },
    stats,
    stop,
  };
}
