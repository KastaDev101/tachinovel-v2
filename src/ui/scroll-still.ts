/**
 * Layout fixes that move the scroll position wait until the scroller is still.
 *
 * WebKit on iOS ends a fling (momentum scroll) the moment scrollTop is written. The manhwa reader and the ERO photo
 * viewer keep the reading place by writing scrollTop when a page or photo above the screen gets its real height, and
 * the reader drops its oldest chapter the same way; mid-fling that stopped the scroll, so getting through a chapter
 * took several flicks while pages were still sizing (Kasta 2026-12-12). Now such a change waits: still = no finger on
 * the scroller and no scroll event for STILL_MS. Anything on or below the screen is applied at once (nothing on
 * screen moves for it, so no scrollTop write is needed).
 */

export const STILL_MS = 160;

interface StillState {
  last: number;
  touching: boolean;
  queue: (() => void)[];
  timer: number;
}

const states = new WeakMap<HTMLElement, StillState>();

function arm(st: StillState): void {
  if (!st.queue.length) return;
  window.clearTimeout(st.timer);
  st.timer = window.setTimeout(() => flush(st), STILL_MS);
}

function flush(st: StillState): void {
  st.timer = 0;
  if (st.touching || performance.now() - st.last < STILL_MS) return arm(st);
  for (const fn of st.queue.splice(0)) fn();
}

/** Starts tracking `sc` (idempotent). Call when the scroller mounts, so a fling already under way is seen. */
export function trackStill(sc: HTMLElement): void {
  if (states.has(sc)) return;
  const st: StillState = { last: 0, touching: false, queue: [], timer: 0 };
  states.set(sc, st);
  const moved = (): void => {
    st.last = performance.now();
    arm(st);
  };
  const up = (): void => {
    st.touching = false;
    moved();
  };
  sc.addEventListener('scroll', moved, { passive: true });
  sc.addEventListener('touchstart', () => (st.touching = true), { passive: true });
  sc.addEventListener('touchend', up, { passive: true });
  sc.addEventListener('touchcancel', up, { passive: true });
}

export function isStill(sc: HTMLElement): boolean {
  trackStill(sc);
  const st = states.get(sc) as StillState;
  return !st.touching && performance.now() - st.last >= STILL_MS;
}

/**
 * Runs `fn` now when `el` reaches onto or below the visible part of `sc`, or when `sc` is still; otherwise once it is
 * still (in the order asked). `el` null: always waits for stillness.
 */
export function whenStill(sc: HTMLElement, el: Element | null, fn: () => void): void {
  const above = !el || el.getBoundingClientRect().bottom <= sc.getBoundingClientRect().top;
  if (!above || isStill(sc)) return fn();
  const st = states.get(sc) as StillState;
  st.queue.push(fn);
  arm(st);
}
