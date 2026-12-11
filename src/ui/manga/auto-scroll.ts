/**
 * Webtoon auto-scroll: a requestAnimationFrame loop moving the strip at a set speed (points per second, built up in
 * device-pixel steps so slow speeds stay smooth). It flows into the next chapter (the reader appends chapters as the
 * strip nears its end) and stops by itself after sitting at the very end for a few seconds.
 *
 * A finger that goes down only HOLDS it (the loop skips frames while it is down and for a moment after it lifts), so
 * a tap's own touchstart never changes running/paused: only the tap's click does, through toggle(). So the novel
 * reader's old touchscreen bug (a tap's own touchstart paused, its click then resumed, so it could never be stopped)
 * can't happen here. Scrolling yourself STOPS it: a finger that moves more than DRAG_STOP_PT (a drag or a flick), or
 * the mouse wheel, turns it off (the owner's call, 2026-12-11: holding while he scrolls felt like a fight).
 */
import type { RefObject } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export type AutoMode = 'off' | 'running' | 'paused';

const END_GRACE_MS = 4000;
const LIFT_HOLD_MS = 400;
/** A finger that moves farther than this (points) is scrolling, not tapping. */
export const DRAG_STOP_PT = 10;

export interface AutoScroll {
  mode: AutoMode;
  start: () => void;
  stop: () => void;
  /** A tap: running → paused, paused → running. */
  toggle: () => AutoMode;
}

export function useAutoScroll(scroller: RefObject<HTMLElement | null>, speed: () => number, onEnd: () => void): AutoScroll {
  const [mode, setModeState] = useState<AutoMode>('off');
  const modeRef = useRef<AutoMode>('off');
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const endRef = useRef(onEnd);
  endRef.current = onEnd;
  const set = (m: AutoMode): AutoMode => {
    modeRef.current = m;
    setModeState(m);
    return m;
  };

  useEffect(() => {
    const sc = scroller.current;
    if (mode !== 'running' || !sc) return;
    let raf = 0;
    let last = 0;
    let acc = 0;
    let endSince = 0;
    let fingers = 0;
    let heldUntil = 0;
    let expected = -1;
    const dpr = window.devicePixelRatio || 1;
    const frame = (t: number): void => {
      raf = requestAnimationFrame(frame);
      const dt = last ? Math.min(100, t - last) : 0;
      last = t;
      if (fingers > 0 || performance.now() < heldUntil) {
        acc = 0;
        endSince = 0;
        expected = -1;
        return;
      }
      acc += (speedRef.current() * dt) / 1000;
      const step = Math.floor(acc * dpr) / dpr;
      if (step > 0) {
        const before = sc.scrollTop;
        sc.scrollTop = before + step;
        const moved = sc.scrollTop - before;
        // An engine that keeps whole pixels only moves once a whole pixel has built up.
        if (moved > 0) acc -= moved;
        else if (acc >= 2) acc = 0;
        expected = sc.scrollTop;
      }
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 1) {
        if (!endSince) endSince = t;
        else if (t - endSince > END_GRACE_MS) {
          set('off');
          endRef.current();
        }
      } else endSince = 0;
    };
    raf = requestAnimationFrame(frame);
    let x0 = NaN;
    let y0 = NaN;
    const down = (e: TouchEvent): void => {
      fingers = e.touches.length;
      const t = e.touches[0];
      x0 = t?.clientX ?? NaN;
      y0 = t?.clientY ?? NaN;
    };
    // The user scrolls (a drag or a flick past a tap's wobble): auto-scroll ends.
    const move = (e: TouchEvent): void => {
      const t = e.touches[0];
      if (!t || Number.isNaN(x0)) return;
      if (Math.hypot(t.clientX - x0, t.clientY - y0) > DRAG_STOP_PT) set('off');
    };
    const up = (e: TouchEvent): void => {
      fingers = e.touches.length;
      heldUntil = performance.now() + LIFT_HOLD_MS;
    };
    const wheel = (): void => {
      set('off');
    };
    // Scrolling we didn't do (a jump from the page slider, a chapter joining): wait for it to settle.
    const scrolled = (): void => {
      if (expected >= 0 && Math.abs(sc.scrollTop - expected) > 2) heldUntil = Math.max(heldUntil, performance.now() + 200);
    };
    sc.addEventListener('touchstart', down, { passive: true });
    sc.addEventListener('touchmove', move, { passive: true });
    sc.addEventListener('touchend', up, { passive: true });
    sc.addEventListener('touchcancel', up, { passive: true });
    sc.addEventListener('wheel', wheel, { passive: true });
    sc.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      sc.removeEventListener('touchstart', down);
      sc.removeEventListener('touchmove', move);
      sc.removeEventListener('touchend', up);
      sc.removeEventListener('touchcancel', up);
      sc.removeEventListener('wheel', wheel);
      sc.removeEventListener('scroll', scrolled);
    };
  }, [mode]);

  return {
    mode,
    start: () => set('running'),
    stop: () => set('off'),
    toggle: () => (modeRef.current === 'running' ? set('paused') : modeRef.current === 'paused' ? set('running') : 'off'),
  };
}
