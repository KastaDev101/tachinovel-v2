/**
 * Manhwa › Browse header decisions (browse.tsx), with no DOM so unit tests load them directly:
 * - the search field folds as the page scrolls (tied to the scroll, 0 → its height, like iOS);
 * - "in the grid" once the Everything heading passes under the pills (the context bar shows, back-to-top replaces
 *   the grid button);
 * - pills + context bar hide after HIDE_TRAVEL px of scrolling down and come back after HIDE_TRAVEL px up (Netflix /
 *   YouTube), never near the top or while a programmatic jump is held;
 * - a sideways swipe on the pill bar picks the neighbouring group (only while the bar fits without scrolling);
 * - the virtual grid's row height.
 */
import type { BrowseGroup } from './source-groups.ts';

/** What the bar renders differently (the rest is CSS driven by custom properties). */
export interface HeaderState {
  /** The search field has folded into the bar's search button. */
  folded: boolean;
  /** The Everything grid has reached the pills: context bar and back-to-top. */
  grid: boolean;
}

export interface HeaderMemo extends HeaderState {
  hidden: boolean;
  /** Last scrollTop seen. */
  last: number;
  /** Scroll travel in the current direction (px; down > 0). */
  travel: number;
  /** How far the search field has folded (px). */
  fold: number;
}

export interface HeaderInput {
  top: number;
  /** The search field's height (with its gap): how far it folds. */
  searchH: number;
  /** Viewport y of the pills' bottom edge. */
  line: number;
  /** Viewport y of the Everything heading (Infinity: none). */
  anchorTop: number;
  /** A programmatic jump runs: keep the bar shown. */
  hold: boolean;
}

/** The bar never hides this close to the top (past the folded search). */
export const HIDE_AFTER = 160;
/** Scroll this far in one direction before the bar hides / shows. */
export const HIDE_TRAVEL = 24;

export function headerStep(s: HeaderMemo, i: HeaderInput): HeaderMemo {
  const fold = Math.max(0, Math.min(i.searchH, i.top));
  const dy = i.top - s.last;
  let hidden = s.hidden;
  let travel = s.travel;
  if (i.top <= i.searchH + HIDE_AFTER || i.hold) {
    travel = 0;
    hidden = false;
  } else if (dy > 0) {
    travel = Math.max(0, travel) + dy;
    if (travel > HIDE_TRAVEL) hidden = true;
  } else if (dy < 0) {
    travel = Math.min(0, travel) + dy;
    if (travel < -HIDE_TRAVEL) hidden = false;
  }
  return { fold, folded: i.searchH > 0 && fold >= i.searchH - 1, grid: i.anchorTop < i.line + 1, hidden, travel, last: i.top };
}

/** Grid geometry (browse.css .mg-vrow): side padding, column gap, row gap, the fixed text box under a cover. */
// Design A (DECISION.md §3.1): the grid's edges sit on the 20 pt margin, 12 pt between columns, 22 pt between rows.
const GRID_PAD = 20;
const GRID_GAP = 12;
const ROW_GAP = 22;
const TEXT_H = 60;
export const COLS = 3;

/** Height of one row of the Everything grid (three 2:3 covers) at this scroller width. */
export function gridRowHeight(width: number): number {
  const tile = (width - 2 * GRID_PAD - (COLS - 1) * GRID_GAP) / COLS;
  return Math.max(1, Math.round((tile * 1.5 + TEXT_H + ROW_GAP) * 100) / 100);
}

/** Minimum sideways distance for a swipe on the pill bar. */
export const PILL_SWIPE_MIN = 40;

/**
 * The group a swipe on the pill bar picks: left = the next one, right = the previous one; null when the bar scrolls
 * sideways itself (`overflows`), the move is mostly vertical or too short, or there is no neighbour.
 */
export function pillSwipe(groups: readonly BrowseGroup[], group: BrowseGroup, dx: number, dy: number, overflows: boolean): BrowseGroup | null {
  if (overflows || Math.abs(dx) < PILL_SWIPE_MIN || Math.abs(dx) < 1.5 * Math.abs(dy)) return null;
  const i = groups.indexOf(group);
  if (i < 0) return null;
  return groups[dx < 0 ? i + 1 : i - 1] ?? null;
}

/**
 * The Everything grid's note: how many sources are filling it right now (the distinct sources of the tiles shown, so
 * after the group, the sort's listing and the chapter-count filter; a merged tile counts each source in it), not how
 * many the group has. While nothing has arrived: how many are being asked. Null: nothing to say.
 */
export function everythingNote(tiles: readonly { items: readonly { sourceId: string }[] }[] | null, asked: number, loading: boolean): string | null {
  const filling = new Set<string>();
  for (const t of tiles ?? []) for (const m of t.items) filling.add(m.sourceId);
  const n = filling.size;
  if (n > 0) return `From ${n} source${n === 1 ? '' : 's'} · keeps going as you scroll`;
  return loading && asked > 0 ? `Asking ${asked} source${asked === 1 ? '' : 's'}…` : null;
}
