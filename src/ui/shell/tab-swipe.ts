/**
 * Swipe between the tabs of a section (owner, 2026-12-10): a horizontal swipe on a section's tab root moves to the
 * tab beside it in the bar (Library ↔ Browse ↔ Downloads ↔ History ↔ More, whatever tabs the section has). It never
 * moves between sections and never runs on pushed screens (they live above the sections in v1's Navigator).
 *
 * One listener set on the sections root (app.tsx SectionsRoot), driven by the bar's own tab list, so every section
 * gets it and a tab added or removed from a bar needs nothing here:
 *   - a touch starting within 24 pt of the left edge, on the tab bar, on anything that scrolls sideways (carousels,
 *     chip rows), a `[data-noswipe]` element, a slider, a segmented control, a field or a video never starts it;
 *   - direction lock after 10 pt: horizontal only when |dx| > 1.5·|dy|, else the screen scrolls as usual;
 *   - the tab tracks the finger (transform only) with its neighbour beside it; the neighbour is mounted when the
 *     swipe starts (`swipePeek`, sections.ts) if it never showed yet, so nothing heavy mounts up front;
 *   - commits past 35 % of the width or on a flick, otherwise springs back; rubber-bands at the first/last tab;
 *   - the bar's selected pill follows the finger and slides to the new tab (section-bar.tsx `.sb-pill`);
 *   - each tab keeps its own scroll (panes stay mounted; only their transform changes);
 *   - Reduce Motion: nothing tracks, a committed swipe switches at once.
 * VoiceOver users are unaffected (VoiceOver's own gestures send no single-finger touches; the bar still works).
 * Settings › General › Swipe Between Tabs turns it off (v1's General page, patched in tools/v1-shell.ts).
 */
import { signal, type Signal } from '@preact/signals';
import { VelocityTracker } from '@v1/ui/lib/gestures.ts';
import { stack } from '@v1/ui/state/nav.ts';
import { tabBarHidden } from '@v1/ui/state/ui.ts';
import { onBackupRestored } from './backup-restored.ts';
import type { BarTab } from './section-bar.tsx';
import { switcherOpen, swipePeek } from './sections.ts';
import { EDGE_MARGIN, lockDirection, rubberBand, shouldCommit, TAB_SWIPE_KEY } from './tab-swipe-model.ts';

export { TAB_SWIPE_KEY } from './tab-swipe-model.ts';

const EASE_SETTLE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const MAX_DURATION = 350;

/**
 * What claims a horizontal gesture for itself even when it does not overflow right now: marked elements, fields,
 * sliders, players, segmented controls, sideways rows (.hscroll) and chip rows, the bar.
 */
const CLAIMS = '[data-noswipe], input, textarea, select, [contenteditable="true"], video, audio, [role="slider"], .segmented, .hscroll, .chip, [class*="chips"], .tabbar, .sb-scrim';

function readOn(): boolean {
  try {
    return window.localStorage.getItem(TAB_SWIPE_KEY) !== '0';
  } catch {
    return true;
  }
}

export const tabSwipeOn: Signal<boolean> = signal(readOn());
// A restore wrote the backup's choice back (core/backup/ui-keys.ts `app`).
onBackupRestored(() => (tabSwipeOn.value = readOn()));

export function setTabSwipe(on: boolean): void {
  tabSwipeOn.value = on;
  try {
    window.localStorage.setItem(TAB_SWIPE_KEY, on ? '1' : '0');
  } catch {
    // read-only storage: on for this run only
  }
}

declare global {
  /** Read by the patched General page (tools/v1-shell.ts). */
  var __TN_TAB_SWIPE__: { on: Signal<boolean>; set: (on: boolean) => void } | undefined;
}
globalThis.__TN_TAB_SWIPE__ = { on: tabSwipeOn, set: setTabSwipe };

function reducedMotion(): boolean {
  return window.__TACHI_DEV__?.noAnimations === true || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Something under the finger that handles sideways motion itself (a scroller, a slider, a field, a player…). */
export function claimsHorizontal(target: Element | null, stop: Element): boolean {
  if (!target) return true;
  if (target.closest(CLAIMS)) return true;
  for (let el: Element | null = target; el && el !== stop; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') return true;
    }
  }
  return false;
}

interface TouchLike {
  identifier?: number;
  clientX: number;
  clientY: number;
}

function touchList(e: TouchEvent, key: 'touches' | 'changedTouches'): TouchLike[] {
  const l = (e as unknown as Record<string, ArrayLike<TouchLike> | undefined>)[key];
  return l ? Array.from(l) : [];
}

/** Escapes a value for an attribute selector. */
function attr(v: string): string {
  return v.replace(/["\\]/g, '\\$&');
}

/**
 * Wires the swipe on the sections root. `tabs()` is the bar's current tab list (its active tab marked); a commit calls
 * the tab's `select` (or its onClick: exactly a tap on it). Returns the remover.
 */
export function installTabSwipe(root: HTMLElement, tabs: () => BarTab[]): () => void {
  type Phase = 'idle' | 'pending' | 'drag' | 'ignore' | 'settle';
  let phase: Phase = 'idle';
  let id: number | undefined;
  let x0 = 0;
  let y0 = 0;
  let dx = 0;
  let width = 0;
  let from = -1;
  let list: BarTab[] = [];
  let current: HTMLElement | null = null;
  const peeked = new Set<HTMLElement>();
  const vt = new VelocityTracker();
  let still = false;

  const sectionPane = (): HTMLElement | null => root.querySelector<HTMLElement>(':scope > .section-pane.is-active');
  const paneFor = (tabId: string): HTMLElement | null => {
    const sec = sectionPane();
    if (!sec) return null;
    const v = attr(tabId);
    return sec.querySelector<HTMLElement>(`:scope > .tab-pane[data-tab="${v}"], :scope > .tab-pane[data-tab$="-${v}"]`);
  };
  const pill = (): HTMLElement | null => root.querySelector<HTMLElement>('.sb-tabs .sb-pill');
  const barButtons = (): HTMLElement[] => Array.from(root.querySelectorAll<HTMLElement>('.sb-tabs > .tabbar-item:not(.sb-switch)'));

  function movePill(to: number, p: number): void {
    const el = pill();
    const btns = barButtons();
    const a = btns[from];
    const b = btns[to];
    if (!el || !a) return;
    const x = a.offsetLeft + (b ? (b.offsetLeft - a.offsetLeft) * p : 0);
    el.style.transition = 'none';
    el.style.transform = `translate3d(${x}px,0,0)`;
  }

  /** Lets the pill slide (its CSS transition) to the tab at `at`: the new tab on a commit, back on a spring-back. */
  function releasePill(at: number): void {
    const el = pill();
    if (!el) return;
    el.style.transition = '';
    const b = barButtons()[at];
    if (b) el.style.transform = `translate3d(${b.offsetLeft}px,0,0)`;
  }

  function clearPeeks(keep?: HTMLElement | null): void {
    for (const p of peeked) {
      if (p === keep) continue;
      p.removeAttribute('data-swipe-peek');
      p.style.transform = '';
    }
    peeked.clear();
    if (keep) peeked.add(keep);
  }

  function reset(): void {
    clearPeeks();
    if (current) current.style.transform = '';
    current = null;
    root.classList.remove('is-tab-swiping');
    swipePeek.value = [];
    phase = 'idle';
    id = undefined;
  }

  function neighbourIndex(): number {
    return dx < 0 ? from + 1 : from - 1;
  }

  /** Lays out the drag at `dx`: the tab follows, its neighbour beside it, or a rubber band at the ends. */
  function apply(): void {
    if (still) return;
    const to = neighbourIndex();
    const target = list[to];
    if (target && !swipePeek.peek().includes(target.id)) swipePeek.value = [...swipePeek.peek(), target.id];
    const off = target ? dx : rubberBand(dx, width);
    if (current) current.style.transform = `translate3d(${off}px,0,0)`;
    const next = target ? paneFor(target.id) : null;
    clearPeeks(next);
    if (next) {
      next.setAttribute('data-swipe-peek', '');
      next.style.transform = `translate3d(${off + (dx < 0 ? width : -width)}px,0,0)`;
    }
    movePill(to, target ? Math.min(1, Math.abs(dx) / width) : 0);
  }

  function animate(el: HTMLElement, a: string, b: string, duration: number): Animation | null {
    el.style.transform = b;
    if (typeof el.animate !== 'function') return null;
    return el.animate([{ transform: a }, { transform: b }], { duration, easing: EASE_SETTLE });
  }

  function finish(cancelled: boolean): void {
    vt.add(dx);
    const v = vt.velocity();
    const to = neighbourIndex();
    const target = list[to];
    const commit = !cancelled && !!target && shouldCommit(dx, v, width);
    if (still) {
      if (commit) (target.select ?? target.onClick)();
      reset();
      return;
    }
    releasePill(commit ? to : from);
    phase = 'settle';
    const sign = dx < 0 ? -1 : 1;
    const next = target ? paneFor(target.id) : null;
    // A neighbour that mounted after the last move: put it beside the tab before it slides.
    if (next && !next.hasAttribute('data-swipe-peek')) {
      next.setAttribute('data-swipe-peek', '');
      next.style.transform = `translate3d(${dx - sign * width}px,0,0)`;
      peeked.add(next);
    }
    const curFrom = current?.style.transform ?? '';
    const nextFrom = next?.style.transform ?? '';
    const p = width > 0 ? Math.min(1, Math.abs(dx) / width) : 1;
    const duration = Math.max(160, Math.min(MAX_DURATION, (commit ? 1 - p : p) * 520));
    const anims: (Animation | null)[] = [];
    if (commit) {
      if (current) anims.push(animate(current, curFrom, `translate3d(${sign * width}px,0,0)`, duration));
      if (next) anims.push(animate(next, nextFrom, 'translate3d(0px,0,0)', duration));
    } else {
      if (current) anims.push(animate(current, curFrom, 'translate3d(0px,0,0)', duration));
      if (next) anims.push(animate(next, nextFrom, `translate3d(${-sign * width}px,0,0)`, duration));
    }
    const done = (): void => {
      if (commit) (target.select ?? target.onClick)();
      // After the switch renders (Preact renders in a microtask), before the next paint: drop the drag styles.
      requestAnimationFrame(() => reset());
    };
    const running = anims.filter((a): a is Animation => a !== null);
    if (running.length === 0) done();
    else void Promise.all(running.map((a) => a.finished.catch(() => undefined))).then(done);
  }

  function canStart(e: TouchEvent): boolean {
    if (!tabSwipeOn.peek() || phase !== 'idle') return false;
    if (touchList(e, 'touches').length !== 1) return false;
    if (stack.peek().length !== 1 || switcherOpen.peek() || tabBarHidden.peek()) return false;
    if (document.querySelector('.sheet-wrap, .mock-native')) return false;
    const t = touchList(e, 'touches')[0];
    if (!t) return false;
    const left = root.getBoundingClientRect().left;
    if (t.clientX - left < EDGE_MARGIN) return false;
    list = tabs();
    from = list.findIndex((b) => b.active);
    if (from < 0 || list.length < 2) return false;
    current = sectionPane()?.querySelector<HTMLElement>(':scope > .tab-pane.is-active') ?? null;
    const target = e.target instanceof Element ? e.target : null;
    if (!current || !target || !current.contains(target)) return false;
    return !claimsHorizontal(target, current);
  }

  const onStart = (e: TouchEvent): void => {
    if (phase === 'pending' || phase === 'ignore') phase = 'idle';
    if (!canStart(e)) {
      if (phase === 'idle') current = null;
      return;
    }
    const t = touchList(e, 'touches')[0] as TouchLike;
    id = t.identifier;
    x0 = t.clientX;
    y0 = t.clientY;
    dx = 0;
    width = root.clientWidth || window.innerWidth;
    still = reducedMotion();
    vt.reset();
    phase = 'pending';
  };

  const find = (e: TouchEvent): TouchLike | undefined => {
    const all = [...touchList(e, 'touches'), ...touchList(e, 'changedTouches')];
    return all.find((t) => t.identifier === id) ?? all[0];
  };

  const onMove = (e: TouchEvent): void => {
    if (phase !== 'pending' && phase !== 'drag') return;
    if (touchList(e, 'touches').length > 1) {
      if (phase === 'drag') finish(true);
      else phase = 'ignore';
      return;
    }
    const t = find(e);
    if (!t) return;
    const mx = t.clientX - x0;
    const my = t.clientY - y0;
    if (phase === 'pending') {
      const lock = lockDirection(mx, my);
      if (!lock) {
        // A clearly sideways start: keep WebKit from starting a vertical scroll before the lock (it decides on the
        // first moves it may scroll with). A start that is not clearly sideways scrolls as usual.
        if (e.cancelable && !e.defaultPrevented && Math.abs(mx) >= 4 && Math.abs(mx) > 2 * Math.abs(my)) e.preventDefault();
        return;
      }
      if (e.defaultPrevented || lock === 'v') {
        phase = 'ignore';
        return;
      }
      phase = 'drag';
      root.classList.add('is-tab-swiping');
      vt.add(0);
    }
    if (e.cancelable) e.preventDefault();
    dx = mx;
    vt.add(dx);
    apply();
  };

  const onEnd = (e: TouchEvent): void => {
    if (phase === 'drag') {
      const rest = touchList(e, 'touches');
      if (e.type === 'touchend' && rest.some((t) => t.identifier === id && id !== undefined)) return;
      finish(e.type === 'touchcancel');
      return;
    }
    if (phase === 'pending' || phase === 'ignore') {
      phase = 'idle';
      current = null;
    }
  };

  root.addEventListener('touchstart', onStart, { passive: true });
  root.addEventListener('touchmove', onMove, { passive: false });
  root.addEventListener('touchend', onEnd, { passive: true });
  root.addEventListener('touchcancel', onEnd, { passive: true });
  return () => {
    root.removeEventListener('touchstart', onStart);
    root.removeEventListener('touchmove', onMove);
    root.removeEventListener('touchend', onEnd);
    root.removeEventListener('touchcancel', onEnd);
    if (phase !== 'settle') reset();
  };
}
