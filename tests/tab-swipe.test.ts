/**
 * Swipe between a section's tabs (src/ui/shell/tab-swipe.ts): the direction lock, commit/spring-back and rubber band
 * decisions (tab-swipe-model.ts), and the Settings › General row patch matching v1 exactly once (tools/v1-shell.ts).
 * The gesture itself runs in tests/shell/tab-swipe.shell.ts.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMIT_FRACTION, EDGE_MARGIN, lockDirection, rubberBand, shouldCommit } from '../src/ui/shell/tab-swipe-model.ts';
import { shellPatches } from '../tools/v1-shell.ts';

const W = 393;

describe('tab swipe decisions', () => {
  it('locks the direction after 10 pt; horizontal only when |dx| > 1.5·|dy|', () => {
    expect(lockDirection(6, 2)).toBeNull();
    expect(lockDirection(12, 4)).toBe('h');
    expect(lockDirection(-12, 4)).toBe('h');
    expect(lockDirection(12, 8)).toBe('v');
    expect(lockDirection(3, 14)).toBe('v');
    expect(lockDirection(15, 10)).toBe('v'); // exactly 1.5: not horizontal
  });

  it('commits past 35 % of the width or on a flick toward the neighbour, else springs back', () => {
    expect(shouldCommit(-(W * COMMIT_FRACTION + 5), 0, W)).toBe(true);
    expect(shouldCommit(-(W * COMMIT_FRACTION - 5), 0, W)).toBe(false);
    expect(shouldCommit(-40, -0.8, W)).toBe(true); // flick left
    expect(shouldCommit(40, 0.8, W)).toBe(true); // flick right
    expect(shouldCommit(-200, 0.8, W)).toBe(false); // far, but flung back
    expect(shouldCommit(-200, 0.3, W)).toBe(false); // drifting back
    expect(shouldCommit(0, -2, W)).toBe(false);
  });

  it('rubber-bands at the ends: follows less and less, never past half the width', () => {
    const a = rubberBand(50, W);
    const b = rubberBand(200, W);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(50);
    expect(b - a).toBeLessThan(150 / 2);
    expect(rubberBand(10_000, W)).toBeLessThan(W / 2);
    expect(rubberBand(-50, W)).toBeCloseTo(-a);
  });

  it('keeps the edge-swipe strip free', () => {
    expect(EDGE_MARGIN).toBe(24);
  });
});

describe('Swipe Between Tabs row patch', () => {
  it('matches v1 exactly once', () => {
    const src = path.resolve(import.meta.dirname, '..', 'vendor', 'v1', 'src');
    for (const p of shellPatches()) {
      const text = readFileSync(path.join(src, p.file), 'utf8').replace(/\r\n/g, '\n');
      expect(text.match(new RegExp(p.find.source, 'g')) ?? []).toHaveLength(1);
    }
  });
});
