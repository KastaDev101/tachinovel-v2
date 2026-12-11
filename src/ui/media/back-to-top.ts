/**
 * Back-to-top for the gallery screens: a small "arrow.up.circle" button in the top bar that fades in once a list has
 * scrolled about 1.5 screens down and out again near the top, and a tap on the bar's title that does the same (our
 * own scroll containers don't get iOS's status-bar tap). The jump is smooth; from far down (20+ screens) it first
 * jumps close to the top, then glides, then settles at 0 while trimmed rows come back (pager in media-ui.ts).
 */
import { Haptics, ImpactStyle } from '@capacitor/haptics';

/** Shown past this many screens down, hidden again under HIDE_SCREENS (no flicker around one point). */
const SHOW_SCREENS = 1.5;
const HIDE_SCREENS = 0.75;
/** Further down than this many screens: jump most of the way at once. */
const JUMP_SCREENS = 20;

function haptic(): void {
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

/** Scrolls `scroller` to the top: smooth, instant from far down, then held at 0 until the list stops moving. */
export function scrollToTop(scroller: HTMLElement): void {
  const h = Math.max(1, scroller.clientHeight);
  if (scroller.scrollTop <= 0) return;
  if (scroller.scrollTop > JUMP_SCREENS * h) scroller.scrollTop = 2 * h;
  scroller.scrollTo({ top: 0, behavior: 'smooth' });
  // Settle: rows taken out far above come back as the top nears (their spacer keeps the height), and a smooth
  // scroll can stop a few pixels short; hold it at 0 until nothing moves for a few frames.
  const t0 = performance.now();
  let still = 0;
  const tick = (): void => {
    const t = performance.now() - t0;
    if (t > 2500) return;
    if (t > 650) {
      if (scroller.scrollTop !== 0) {
        scroller.scrollTop = 0;
        still = 0;
      } else if (++still >= 6 && !scroller.querySelector('.tn-m-gspace')) return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/** Wires `btn` (shown with .is-on) and an optional title to `scroller`. Returns the unwire function. */
export function wireBackToTop(scroller: HTMLElement, btn: HTMLElement, title?: HTMLElement | null): () => void {
  let on = false;
  let raf = 0;
  const sync = (): void => {
    raf = 0;
    const h = Math.max(1, scroller.clientHeight);
    const top = scroller.scrollTop;
    const want = on ? top > HIDE_SCREENS * h : top > SHOW_SCREENS * h;
    if (want === on) return;
    on = want;
    btn.classList.toggle('is-on', on);
    btn.setAttribute('aria-hidden', String(!on));
    btn.tabIndex = on ? 0 : -1;
  };
  const onScroll = (): void => {
    if (!raf) raf = requestAnimationFrame(sync);
  };
  const go = (ev: Event): void => {
    ev.preventDefault();
    ev.stopPropagation();
    if (scroller.scrollTop <= 0) return;
    haptic();
    scrollToTop(scroller);
  };
  btn.setAttribute('aria-hidden', 'true');
  btn.tabIndex = -1;
  scroller.addEventListener('scroll', onScroll, { passive: true });
  btn.addEventListener('click', go);
  title?.addEventListener('click', go);
  // Marks the title as a scroll-to-top control (the UI crawler counts a tap on it at the top as nothing to do).
  title?.setAttribute('data-back-to-top', '');
  return () => {
    scroller.removeEventListener('scroll', onScroll);
    btn.removeEventListener('click', go);
    title?.removeEventListener('click', go);
    if (raf) cancelAnimationFrame(raf);
  };
}
