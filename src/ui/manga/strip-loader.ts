/**
 * Webtoon page loading in reading order (docs/perf/2026-12-31/loading.md). One loader per strip (scroller); every
 * page image of the strip joins it (page-img.tsx) and the loader decides which pages ask for their picture:
 *   - every page on screen, then the pages ahead of the reading direction nearest first, then up to a screen behind;
 *   - how far ahead follows the scroll speed on Wi-Fi: 4 screens when reading, up to 8 while flinging (about 1.5 s of
 *     travel at the last fling's speed, which halves every 2 s; aheadScreens). On cellular and in Low Data / Low
 *     Power Mode it stays at 3 screens, as before;
 *   - at most MAX_LOADING pictures asked for at once (the phone's image relay fetches 3 per host, first come first
 *     served: a fling no longer queues ten pages in front of the one about to come on screen);
 *   - a page scrolled past (more than PASSED screens behind) whose picture hasn't arrived gives its request up, so the
 *     relay's queue serves the pages ahead; it asks again if it comes back;
 *   - pictures that arrived are decoded ahead (img.decode()), nearest first, MAX_DECODING at once, only within
 *     DECODE_AHEAD screens (decoded bitmaps cost memory; far pages still give theirs up, page-img.tsx).
 * Nothing here changes a page's size or the scroll position: a page asking or not asking keeps its box.
 */
import { prefetchLevel } from '../net-policy.ts';

export interface StripPage {
  /** The page's box in the strip (its <img>, or the empty box standing in for it). */
  el(): HTMLElement | null;
  /** Ask for the picture (true), or stop asking (false: a page whose picture hasn't arrived gives its request up). */
  want(on: boolean): void;
  /** Its picture has arrived (once loaded, a page standing in as an empty box far away still counts). */
  done(): boolean;
  /** Decodes its picture ahead (only when loaded); undefined when there is nothing to decode. */
  decode(): Promise<unknown> | undefined;
}

/** Pictures asked for at once (not yet arrived). The relay runs 3 per host; 2 more wait there, ready to go. */
export const MAX_LOADING = 5;
export const MAX_DECODING = 2;
/** Screens ahead that are decoded. */
export const DECODE_AHEAD = 2;
/** Screens behind a page may be before it gives an unanswered request up. */
export const PASSED = 1.5;
/** How long a fling's travel is covered ahead (s). */
const LEAD_S = 1.5;

/** Screens ahead asked for: Wi-Fi reads a little deeper and much deeper while flinging; cellular and saving modes 3. */
export function aheadScreens(speedPtPerS: number, viewport: number, level = prefetchLevel()): number {
  if (level !== 'full') return 3;
  const want = (Math.abs(speedPtPerS) * LEAD_S) / Math.max(1, viewport);
  return Math.min(8, Math.max(4, want));
}

interface Strip {
  sc: HTMLElement;
  pages: Set<StripPage>;
  wanted: WeakSet<StripPage>;
  /** Picture elements decoded ahead (a page back from far away is a new element: decoded again). */
  decoded: WeakSet<Element>;
  decoding: number;
  /** Scroll speed (pt/s, + = down the strip), the reading direction and since when, the last sample. */
  v: number;
  /** The fastest speed lately and when (skimming: the window stays deep for the next fling; halves every 2 s). */
  peak: number;
  peakAt: number;
  dir: 1 | -1;
  dirAt: number;
  top: number;
  t: number;
  raf: number;
  /** Pages ahead that must ask besides the screens (the Preload setting). */
  minPages: number;
}
const strips = new WeakMap<HTMLElement, Strip>();

function stripOf(sc: HTMLElement): Strip {
  const had = strips.get(sc);
  if (had) return had;
  const now = performance.now();
  const st: Strip = { sc, pages: new Set(), wanted: new WeakSet(), decoded: new WeakSet(), decoding: 0, v: 0, peak: 0, peakAt: now, dir: 1, dirAt: now, top: sc.scrollTop, t: now, raf: 0, minPages: 0 };
  sc.addEventListener('scroll', () => moved(st), { passive: true });
  strips.set(sc, st);
  return st;
}

function moved(st: Strip): void {
  const now = performance.now();
  const dt = now - st.t;
  if (dt > 0) {
    const v = ((st.sc.scrollTop - st.top) * 1000) / dt;
    // A pause since the last sample: start from this one.
    st.v = dt > 250 ? v : st.v * 0.5 + v * 0.5;
    if (Math.abs(st.v) >= recent(st, now)) {
      st.peak = Math.abs(st.v);
      st.peakAt = now;
    }
    const dir = st.v > 0 ? 1 : -1;
    if (Math.abs(st.v) > 60 && dir !== st.dir) {
      st.dir = dir;
      st.dirAt = now;
    }
  }
  st.top = st.sc.scrollTop;
  st.t = now;
  schedule(st);
}

/** How fast the strip went lately (pt/s): the last fling's speed, halving every 2 s. */
function recent(st: Strip, now: number): number {
  return st.peak * 0.5 ** ((now - st.peakAt) / 2000);
}

/**
 * The reader moved the scroll position itself to keep the place (a page above the line took its height, a chapter
 * dropped out): not the reader's movement, so not counted as speed or direction.
 */
export function stripShifted(sc: HTMLElement, d: number): void {
  const st = strips.get(sc);
  if (st) st.top += d;
}

function schedule(st: Strip): void {
  if (st.raf) return;
  st.raf = requestAnimationFrame(() => {
    st.raf = 0;
    pump(st);
  });
}

/** A page joins its strip's loader (`initial`: it asks from the start, e.g. a chapter's first pages). */
export function joinStrip(sc: HTMLElement, page: StripPage, initial: boolean): () => void {
  const st = stripOf(sc);
  st.pages.add(page);
  if (initial) st.wanted.add(page);
  schedule(st);
  return () => {
    st.pages.delete(page);
    st.wanted.delete(page);
  };
}

/** A page's picture arrived (or failed): its slot is free, and it may decode. */
export function stripLoaded(sc: HTMLElement | null | undefined): void {
  const st = sc ? strips.get(sc) : undefined;
  if (st) schedule(st);
}

/** The Preload setting: at least this many pages past the screen ask, whatever their height. */
export function setStripMinPages(sc: HTMLElement, n: number): void {
  stripOf(sc).minPages = n;
}

/** The loader's reading speed (pt/s, lately): the reader joins the next chapter as far ahead as it loads. */
export function stripSpeed(sc: HTMLElement): number {
  const st = strips.get(sc);
  return st ? recent(st, performance.now()) : 0;
}

interface Placed {
  page: StripPage;
  top: number;
  bottom: number;
}

function pump(st: Strip): void {
  const { sc } = st;
  if (!sc.isConnected) return;
  const vh = sc.clientHeight;
  if (!vh) return;
  const now = performance.now();
  // Still for a while: the speed is gone (the window goes back to its reading size).
  if (now - st.t > 250) st.v = 0;
  const top = sc.scrollTop;
  const bottom = top + vh;
  const fwd = st.dir > 0;
  const ahead = aheadScreens(Math.max(Math.abs(st.v), recent(st, now)), vh) * vh;
  const placed: Placed[] = [];
  for (const page of st.pages) {
    const el = page.el();
    if (!el || !el.isConnected) continue;
    placed.push({ page, top: el.offsetTop, bottom: el.offsetTop + el.offsetHeight });
  }
  placed.sort((a, b) => a.top - b.top);
  // The Preload setting: the window reaches at least `minPages` pages past the screen's edge.
  let reach = fwd ? bottom + ahead : top - ahead;
  if (st.minPages > 0) {
    if (fwd) {
      const i = placed.findIndex((p) => p.top >= bottom);
      const p = i >= 0 ? placed[Math.min(placed.length - 1, i + st.minPages - 1)] : undefined;
      if (p) reach = Math.max(reach, p.bottom);
    } else {
      let i = placed.length - 1;
      while (i >= 0 && (placed[i] as Placed).bottom > top) i--;
      const p = i >= 0 ? placed[Math.max(0, i - st.minPages + 1)] : undefined;
      if (p) reach = Math.min(reach, p.top);
    }
  }
  const behindEdge = fwd ? top - vh : bottom + vh;
  // Only once the direction held a moment (a short wobble back never drops the pages ahead).
  const passedEdge = now - st.dirAt < 300 ? null : fwd ? top - PASSED * vh : bottom + PASSED * vh;
  /** Distance in reading order: on screen first, then ahead by their gap, then behind (after every page ahead). */
  const rank: { page: StripPage; d: number }[] = [];
  let loading = 0;
  for (const p of placed) {
    if (p.page.done()) continue;
    const wanted = st.wanted.has(p.page);
    const passed = passedEdge !== null && (fwd ? p.bottom < passedEdge : p.top > passedEdge);
    if (wanted && passed) {
      // Scrolled past before it arrived: the relay's queue goes to the pages ahead.
      st.wanted.delete(p.page);
      p.page.want(false);
      continue;
    }
    if (wanted) {
      loading++;
      continue;
    }
    const gapAhead = fwd ? p.top - bottom : top - p.bottom;
    const gapBehind = fwd ? top - p.bottom : p.top - bottom;
    if (p.bottom > top && p.top < bottom) rank.push({ page: p.page, d: -1 });
    else if (gapAhead >= 0 && (fwd ? p.top < reach : p.bottom > reach)) rank.push({ page: p.page, d: gapAhead });
    else if (gapBehind >= 0 && (fwd ? p.bottom > behindEdge : p.top < behindEdge)) rank.push({ page: p.page, d: ahead + gapBehind });
  }
  rank.sort((a, b) => a.d - b.d);
  for (const r of rank) {
    // On screen: always (it is needed now). The rest: while fewer than MAX_LOADING are on their way.
    if (r.d >= 0 && loading >= MAX_LOADING) break;
    st.wanted.add(r.page);
    r.page.want(true);
    loading++;
  }
  const d = DECODE_AHEAD * vh;
  decodeAhead(st, placed, fwd ? top : top - d, fwd ? bottom + d : bottom, fwd ? top : bottom);
}

/**
 * Decodes arrived pictures before they are painted, nearest first. WebKit on iOS decodes big images on its decoder
 * threads; an engine that decodes on the main thread instead (WebKit on Windows does: 200 ms for an 800×20000 strip)
 * would stall scrolling, so two decodes in a row that held the main thread over 48 ms switch decoding ahead off.
 */
let decodeOn = true;
let slowDecodes = 0;
function decodeAhead(st: Strip, placed: Placed[], lo: number, hi: number, line: number): void {
  if (!decodeOn || st.decoding >= MAX_DECODING) return;
  const near: { page: StripPage; el: HTMLElement; d: number }[] = [];
  for (const p of placed) {
    if (p.bottom <= lo || p.top >= hi || !p.page.done()) continue;
    const el = p.page.el();
    if (el && !st.decoded.has(el)) near.push({ page: p.page, el, d: p.bottom > line && p.top < line ? 0 : Math.min(Math.abs(p.top - line), Math.abs(p.bottom - line)) });
  }
  near.sort((a, b) => a.d - b.d);
  for (const n of near) {
    if (st.decoding >= MAX_DECODING || !decodeOn) return;
    const t = performance.now();
    const job = n.page.decode();
    if (!job) continue;
    st.decoded.add(n.el);
    st.decoding++;
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      if (performance.now() - t <= 48) slowDecodes = 0;
      else if (++slowDecodes >= 2) decodeOn = false;
    };
    ch.port2.postMessage(0);
    void job
      .catch(() => undefined)
      .then(() => {
        st.decoding--;
        schedule(st);
      });
  }
}
