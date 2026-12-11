/** Tab swipe's numbers and decisions (tab-swipe.ts), with no UI imports so unit tests load them directly. */

export const TAB_SWIPE_KEY = 'tachinovel.v2.tabSwipe';

/** Distance from the left edge where a touch never starts a tab swipe (the edge-swipe back's strip). */
export const EDGE_MARGIN = 24;
/** Movement before the direction is decided. */
export const LOCK_DISTANCE = 10;
/** Horizontal only when |dx| > LOCK_RATIO·|dy|. */
export const LOCK_RATIO = 1.5;
/** A slow drag commits past this share of the width. */
export const COMMIT_FRACTION = 0.35;
/** px/ms (≈ 450 pt/s) toward the neighbour: a flick. */
export const FLICK_VELOCITY = 0.45;

/** iOS-like rubber band at the first/last tab: resistance grows with the distance, never past half the width. */
export function rubberBand(dx: number, width: number): number {
  const c = 0.55;
  const x = Math.abs(dx);
  return Math.sign(dx) * (1 - 1 / ((x * c) / width + 1)) * width * 0.5;
}

/** True when a released drag of `dx` px at `velocity` px/ms goes to the neighbour; else it springs back. */
export function shouldCommit(dx: number, velocity: number, width: number): boolean {
  if (dx === 0 || width <= 0) return false;
  const toward = Math.sign(velocity) === Math.sign(dx);
  if (Math.abs(velocity) > FLICK_VELOCITY) return toward;
  return Math.abs(dx) > width * COMMIT_FRACTION && (toward || Math.abs(velocity) < 0.2);
}

/** The direction lock after LOCK_DISTANCE: 'h' (a tab swipe), 'v' (the screen scrolls) or null (not yet). */
export function lockDirection(dx: number, dy: number): 'h' | 'v' | null {
  if (Math.hypot(dx, dy) < LOCK_DISTANCE) return null;
  return Math.abs(dx) > LOCK_RATIO * Math.abs(dy) ? 'h' : 'v';
}
