/** Manhwa › Browse header decisions (src/ui/manga/browse-header.ts): search fold, grid context, hide/show, pill swipe. */
import { describe, expect, it } from 'vitest';
import { gridRowHeight, headerStep, HIDE_AFTER, HIDE_TRAVEL, type HeaderMemo, pillSwipe } from '../src/ui/manga/browse-header.ts';

const start: HeaderMemo = { folded: false, grid: false, hidden: false, last: 0, travel: 0, fold: -1 };
const input = (top: number, extra: Partial<Parameters<typeof headerStep>[1]> = {}) => ({ top, searchH: 44, line: 180, anchorTop: 2000 - top, hold: false, ...extra });

function run(tops: number[], s = start, extra: Partial<Parameters<typeof headerStep>[1]> = {}): HeaderMemo {
  for (const t of tops) s = headerStep(s, input(t, extra));
  return s;
}

describe('Browse header', () => {
  it('folds the search with the scroll, not past its height', () => {
    expect(run([0]).fold).toBe(0);
    expect(run([20]).fold).toBe(20);
    expect(run([20]).folded).toBe(false);
    expect(run([300]).fold).toBe(44);
    expect(run([300]).folded).toBe(true);
    expect(run([-30]).fold).toBe(0); // pull to refresh
  });

  it('is in the grid once the Everything heading passes under the pills', () => {
    expect(run([1000]).grid).toBe(false);
    expect(run([1821]).grid).toBe(true);
  });

  it('hides going down past the top area and shows again going up', () => {
    const far = 44 + HIDE_AFTER + 200;
    let s = run([far + 10], { ...start, last: far });
    expect(s.hidden).toBe(false); // under the travel
    s = run([far + 10 + HIDE_TRAVEL + 1], s);
    expect(s.hidden).toBe(true);
    s = run([far + 30, far + 20], s);
    expect(s.hidden).toBe(true); // up, but under the travel back
    s = run([far + 20 - HIDE_TRAVEL], s);
    expect(s.hidden).toBe(false);
  });

  it('never hides near the top or while a jump is held', () => {
    expect(run([10, 60, 120, 44 + HIDE_AFTER]).hidden).toBe(false);
    expect(run([1000, 1100, 1200], start, { hold: true }).hidden).toBe(false);
  });

  it('a swipe on the pill bar picks the neighbour, only when the bar fits', () => {
    const g = ['general', 'romance', 'manga', 'ero'] as const;
    expect(pillSwipe(g, 'general', -80, 5, false)).toBe('romance');
    expect(pillSwipe(g, 'romance', 80, 5, false)).toBe('general');
    expect(pillSwipe(g, 'general', 80, 5, false)).toBeNull();
    expect(pillSwipe(g, 'ero', -80, 5, false)).toBeNull();
    expect(pillSwipe(g, 'general', -20, 0, false)).toBeNull();
    expect(pillSwipe(g, 'general', -80, 70, false)).toBeNull();
    expect(pillSwipe(g, 'general', -80, 0, true)).toBeNull();
  });

  it('grid rows are three 2:3 covers plus the text box and the row gap', () => {
    // 440 pt wide, design A margins: (440 - 40 - 24) / 3 = 125.33 → cover 188 + 60 + 22.
    expect(gridRowHeight(440)).toBeCloseTo(270, 1);
  });
});
