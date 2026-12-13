/**
 * Measurements for the ERO players in the PC shell (tests/shell/reels.shell.ts, tools/bench-reels.ts), on the stand-in
 * decoder (video-sim.ts):
 *   - a per-frame layout trace (requestAnimationFrame) of the post page's player box, the content under it, and the
 *     picture actually visible in the box (the poster or the video, with object-fit applied): "shift" = how far any of
 *     them moved or resized after the screen first showed it (CLS-style, in px);
 *   - the same for the Watch feed's slide on screen (its picture, never its neighbours);
 *   - frame gaps and long frames while the feed is swiped, and the time from a swipe's end to the next reel playing.
 */
import type { Page } from 'playwright-core';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Frame {
  t: number;
  /** The tracked boxes (null = not on screen yet). */
  boxes: Record<string, Box | null>;
  /** Which picture shows in the player: 'img' (poster), 'video' (a frame), '' (none). */
  showing: string;
  playing: boolean;
}

/** Starts the trace: `sel` = name → CSS selector of a box (the last match on the top screen). `media` = the player box whose picture is measured. */
export async function startTrace(page: Page, sel: Record<string, string>, media: string, rel = false): Promise<void> {
  await page.evaluate(
    ({ sel, media, rel }) => {
      const w = window as unknown as { __trace?: { frames: unknown[]; stop: boolean }; __traceStop?: () => void };
      w.__traceStop?.();
      const tr = { frames: [] as unknown[], stop: false };
      w.__trace = tr;
      const last = (q: string): Element | null => [...document.querySelectorAll(q)].at(-1) ?? null;
      const r = (e: Element | null): { x: number; y: number; w: number; h: number } | null => {
        if (!e) return null;
        const b = e.getBoundingClientRect();
        return b.width > 0 && b.height > 0 ? { x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10, w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 } : null;
      };
      const shown = (e: HTMLElement): boolean => {
        const cs = getComputedStyle(e);
        return cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.5 && !e.classList.contains('is-hidden');
      };
      /** The visible picture of an <img>/<video> (object-fit contain → its content box; cover → the element, clipped to the box). */
      const pic = (e: HTMLImageElement | HTMLVideoElement, box: Element): { x: number; y: number; w: number; h: number } | null => {
        const nw = e instanceof HTMLVideoElement ? e.videoWidth : e.naturalWidth;
        const nh = e instanceof HTMLVideoElement ? e.videoHeight : e.naturalHeight;
        const b = e.getBoundingClientRect();
        if (!nw || !nh || !b.width || !b.height) return null;
        const fit = getComputedStyle(e).objectFit;
        let x = b.x;
        let y = b.y;
        let pw = b.width;
        let ph = b.height;
        if (fit === 'contain') {
          const s = Math.min(b.width / nw, b.height / nh);
          pw = nw * s;
          ph = nh * s;
          x = b.x + (b.width - pw) / 2;
          y = b.y + (b.height - ph) / 2;
        }
        const c = box.getBoundingClientRect();
        const x0 = Math.max(x, c.x);
        const y0 = Math.max(y, c.y);
        const x1 = Math.min(x + pw, c.x + c.width);
        const y1 = Math.min(y + ph, c.y + c.height);
        const k = (n: number): number => Math.round(n * 10) / 10;
        return { x: k(x0), y: k(y0), w: k(x1 - x0), h: k(y1 - y0) };
      };
      const tick = (): void => {
        if (tr.stop) return;
        const boxes: Record<string, unknown> = {};
        for (const [k, q] of Object.entries(sel)) boxes[k] = r(last(q));
        const box = last(media);
        let showing = '';
        let playing = false;
        if (box) {
          const v = box.querySelector<HTMLVideoElement>(':scope > video');
          const im = box.querySelector<HTMLImageElement>(':scope > img');
          playing = !!v && !v.paused && v.readyState >= 2;
          // The poster lies over the video until the first frame (then fades out); a video without a poster shows its frame.
          if (im && shown(im) && im.complete && im.naturalWidth) {
            showing = 'img';
            boxes.picture = pic(im, box);
          } else if (v && v.readyState >= 2) {
            showing = 'video';
            boxes.picture = pic(v, box);
          } else boxes.picture = null;
          // Inside a feed slide: the picture relative to its slide (the slide itself scrolls).
          const p = boxes.picture as { x: number; y: number } | null;
          // A feed slide counts only while it is on screen (it may change freely before it shows).
          const sr = box.getBoundingClientRect();
          if (rel && (sr.bottom <= 0 || sr.top >= innerHeight)) boxes.picture = null;
          else if (rel && p) {
            const c = box.getBoundingClientRect();
            boxes.picture = { ...p, x: Math.round((p.x - c.x) * 10) / 10, y: Math.round((p.y - c.y) * 10) / 10 };
          }
        }
        tr.frames.push({ t: performance.now(), boxes, showing, playing });
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      w.__traceStop = () => {
        tr.stop = true;
      };
    },
    { sel, media, rel },
  );
}

export async function stopTrace(page: Page): Promise<Frame[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __trace?: { frames: unknown[] }; __traceStop?: () => void };
    w.__traceStop?.();
    return (w.__trace?.frames ?? []) as Frame[];
  });
}

export interface ShiftReport {
  /** Per box: the largest move/resize (px) after it first showed. */
  shift: Record<string, number>;
  /** The largest of them. */
  worst: number;
  /** Frames where something moved: t (ms from start), box, from → to. */
  moves: string[];
  /** ms from the start to the first frame where the video played (-1 = never). */
  firstFrameMs: number;
  frames: number;
  /** What the box showed over time: "0 ms img", "3990 ms video"… */
  phases: string[];
}

/** Shift of each box after it first appeared (sizes and positions; `ignoreBefore` ms skips the opening animation). */
export function shiftOf(frames: Frame[], opts: { from?: number; until?: number } = {}): ShiftReport {
  const t0 = frames[0]?.t ?? 0;
  const first = new Map<string, Box>();
  const prev = new Map<string, Box>();
  const shift: Record<string, number> = {};
  const moves: string[] = [];
  let firstFrameMs = -1;
  const phases: string[] = [];
  let was = '?';
  for (const f of frames) {
    const t = f.t - t0;
    if (f.showing !== was) {
      was = f.showing;
      phases.push(`${Math.round(t)} ms ${f.showing || 'none'}${f.boxes.picture ? ` ${f.boxes.picture.w}×${f.boxes.picture.h}` : ''}`);
    }
    if (f.playing && firstFrameMs < 0) firstFrameMs = Math.round(t);
    if (opts.from !== undefined && t < opts.from) continue;
    if (opts.until !== undefined && t > opts.until) break;
    for (const [k, b] of Object.entries(f.boxes)) {
      if (!b) continue;
      const p = prev.get(k);
      if (!first.has(k)) first.set(k, b);
      if (p) {
        const d = Math.max(Math.abs(b.x - p.x), Math.abs(b.y - p.y), Math.abs(b.w - p.w), Math.abs(b.h - p.h));
        if (d > 0.5) {
          shift[k] = Math.max(shift[k] ?? 0, d);
          if (moves.length < 40) moves.push(`${Math.round(t)} ms ${k} ${p.w}×${p.h}@${p.x},${p.y} → ${b.w}×${b.h}@${b.x},${b.y} (${f.showing})`);
        }
      }
      prev.set(k, b);
    }
  }
  for (const k of first.keys()) shift[k] ??= 0;
  return { shift, worst: Math.max(0, ...Object.values(shift)), moves, firstFrameMs, frames: frames.length, phases };
}

/** Frame timing while `act` runs: frame gaps (ms) from requestAnimationFrame, long frames (> 50 ms), worst gap. */
export async function frameTimes(page: Page, act: () => Promise<void>): Promise<{ frames: number; p50: number; p95: number; worst: number; long: number }> {
  await page.evaluate(() => {
    const w = window as unknown as { __ft: { gaps: number[]; last: number; on: boolean } };
    w.__ft = { gaps: [], last: performance.now(), on: true };
    const f = (t: number): void => {
      if (!w.__ft.on) return;
      w.__ft.gaps.push(t - w.__ft.last);
      w.__ft.last = t;
      requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  });
  await act();
  const gaps = await page.evaluate(() => {
    const w = window as unknown as { __ft: { gaps: number[]; on: boolean } };
    w.__ft.on = false;
    return w.__ft.gaps.slice(1);
  });
  const s = [...gaps].sort((a, b) => a - b);
  const q = (p: number): number => Math.round((s[Math.min(s.length - 1, Math.floor(s.length * p))] ?? 0) * 10) / 10;
  return { frames: gaps.length, p50: q(0.5), p95: q(0.95), worst: Math.round((s.at(-1) ?? 0) * 10) / 10, long: gaps.filter((g) => g > 50).length };
}

/** What the open feed holds right now. */
export async function feedCensus(page: Page): Promise<{ slides: number; videos: number; nodes: number; posts: number; active: number }> {
  return page.evaluate(() => {
    const f = [...document.querySelectorAll<HTMLElement>('.tn-m-feedv.is-open [data-feed]')].at(-1);
    const v = [...document.querySelectorAll<HTMLElement>('.tn-m-feedv.is-open')].at(-1);
    return {
      slides: f?.querySelectorAll('[data-slide]').length ?? 0,
      videos: document.querySelectorAll('video').length,
      nodes: v?.querySelectorAll('*').length ?? 0,
      posts: f ? Math.round((f.querySelector<HTMLElement>('.tn-m-fsize')?.offsetHeight ?? 0) / Math.max(1, f.clientHeight)) : 0,
      active: f ? Math.round(f.scrollTop / Math.max(1, f.clientHeight)) : -1,
    };
  });
}

/** One swipe in the open feed to slide `k` (a smooth scroll like a flick): how long the scroll took, and from its end to that reel's first frame (negative = it was playing before the scroll ended). */
export async function swipeTo(page: Page, k: number, timeoutMs = 8000): Promise<{ scrollMs: number; toPlayMs: number; played: boolean; readyAtStart: number }> {
  return page.evaluate(
    ({ k, timeoutMs }) =>
      new Promise<{ scrollMs: number; toPlayMs: number; played: boolean; readyAtStart: number }>((done) => {
        const f = [...document.querySelectorAll<HTMLElement>('.tn-m-feedv.is-open [data-feed]')].at(-1);
        if (!f) return done({ scrollMs: -1, toPlayMs: -1, played: false, readyAtStart: -1 });
        const v0 = f.querySelector<HTMLVideoElement>(`[data-slide="${k}"] > video`);
        const readyAtStart = v0?.readyState ?? -1;
        const evs: string[] = [];
        if (v0) for (const t of ['loadedmetadata', 'loadeddata', 'play', 'playing', 'pause', 'seeking', 'seeked']) v0.addEventListener(t, () => evs.push(`${Math.round(performance.now() - t0)}:${t}`));
        // Times from the events themselves (this PC paints a frame in ~200 ms without a GPU: frame polling would
        // round every time up to a frame).
        let tPlayEv = -1;
        let tEndEv = -1;
        const onPlaying = (e: Event): void => {
          if (tPlayEv < 0 && (e.target as Element).closest?.(`[data-slide="${k}"]`)) tPlayEv = performance.now();
        };
        f.addEventListener('playing', onPlaying, true);
        // A warm-up play (paused on its first frame) doesn't count.
        const onPause = (e: Event): void => {
          if ((e.target as Element).closest?.(`[data-slide="${k}"]`)) tPlayEv = -1;
        };
        f.addEventListener('pause', onPause, true);
        const onScroll = (): void => {
          if (tEndEv < 0 && Math.abs(f.scrollTop - target) < 1) tEndEv = performance.now();
        };
        f.addEventListener('scroll', onScroll, { passive: true });
        (window as unknown as { __swipeEvs: string[] }).__swipeEvs = evs;
        const target = k * f.clientHeight;
        const t0 = performance.now();
        let tEnd = -1;
        let tPlay = -1;
        const playing = (): boolean => {
          const v = f.querySelector<HTMLVideoElement>(`[data-slide="${k}"] > video`);
          return !!v && !v.paused && v.readyState >= 2;
        };
        f.scrollTo({ top: target, behavior: 'smooth' });
        const tick = (): void => {
          const now = performance.now();
          if (tPlay < 0 && playing()) tPlay = tPlayEv >= 0 ? tPlayEv : now;
          if (tEnd < 0 && Math.abs(f.scrollTop - target) < 1) tEnd = tEndEv >= 0 ? tEndEv : now;
          if ((tEnd >= 0 && tPlay >= 0) || now - t0 > timeoutMs) {
            const end = tEnd < 0 ? now : tEnd;
            const v1 = f.querySelector<HTMLVideoElement>(`[data-slide="${k}"] > video`);
            evs.push(`end@${Math.round(end - t0)} same:${v1 === v0} paused:${v1?.paused}`);
            f.removeEventListener('playing', onPlaying, true);
            f.removeEventListener('pause', onPause, true);
            f.removeEventListener('scroll', onScroll);
            return done({ scrollMs: Math.round(end - t0), toPlayMs: tPlay < 0 ? -1 : Math.round(tPlay - end), played: tPlay >= 0, readyAtStart });
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    { k, timeoutMs },
  );
}

/**
 * Times every script callback the page runs from now on (timers, frames, events added from now on): this PC renders
 * without a GPU, so frame gaps measure its software painting, not the app; the app's own main-thread work is this.
 */
export async function startJsProfile(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __prof?: { on: boolean; total: number; calls: number; worst: number; worstFn: string; over16: number }; __profWrapped?: boolean };
    w.__prof = { on: true, total: 0, calls: 0, worst: 0, worstFn: '', over16: 0 };
    if (w.__profWrapped) return;
    w.__profWrapped = true;
    const wrap = <F extends (...a: never[]) => unknown>(kind: string, fn: F): F =>
      function (this: unknown, ...a: never[]) {
        const t = performance.now();
        try {
          return fn.apply(this, a);
        } finally {
          const pr = w.__prof;
          if (pr?.on) {
            const d = performance.now() - t;
            pr.total += d;
            pr.calls++;
            if (d > 16) pr.over16++;
            if (d > pr.worst) {
              pr.worst = d;
              pr.worstFn = `${kind} ${String(fn).slice(0, 100).replace(/\s+/g, ' ')}`;
            }
          }
        }
      } as F;
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf(wrap('frame', cb));
    const st = window.setTimeout.bind(window);
    (window as unknown as { setTimeout: unknown }).setTimeout = (cb: unknown, ms?: number) => st(typeof cb === 'function' ? wrap('timeout', cb as () => void) : (cb as () => void), ms);
    // eslint-disable-next-line @typescript-eslint/unbound-method -- always called with .call(target)
    const add = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (this: EventTarget, type: string, l: EventListenerOrEventListenerObject | null, o?: boolean | AddEventListenerOptions) {
      return add.call(this, type, typeof l === 'function' ? wrap(type, l) : l, o);
    };
  });
}

export async function stopJsProfile(page: Page): Promise<{ totalMs: number; calls: number; worstMs: number; worstFn: string; over16: number }> {
  return page.evaluate(() => {
    const pr = (window as unknown as { __prof: { on: boolean; total: number; calls: number; worst: number; worstFn: string; over16: number } }).__prof;
    pr.on = false;
    return { totalMs: Math.round(pr.total), calls: pr.calls, worstMs: Math.round(pr.worst * 10) / 10, worstFn: pr.worstFn, over16: pr.over16 };
  });
}
