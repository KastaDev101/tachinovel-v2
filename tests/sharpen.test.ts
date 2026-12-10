import { describe, expect, it } from 'vitest';
import { canvasSize, fitRect } from '../src/ui/media/sharpen.ts';

describe('fitRect', () => {
  it('contain letterboxes a landscape video in a portrait box', () => {
    const r = fitRect(854, 480, 1320, 2868, 'contain');
    expect(r.w).toBeCloseTo(1320);
    expect(r.h).toBeCloseTo((480 * 1320) / 854);
    expect(r.x).toBeCloseTo(0);
    expect(r.y).toBeCloseTo((2868 - r.h) / 2);
  });

  it('cover fills a portrait box and crops the sides', () => {
    const r = fitRect(854, 480, 1320, 2868, 'cover');
    expect(r.h).toBeCloseTo(2868);
    expect(r.w).toBeCloseTo((854 * 2868) / 480);
    expect(r.x).toBeCloseTo((1320 - r.w) / 2);
    expect(r.x).toBeLessThan(0);
    expect(r.y).toBeCloseTo(0);
  });

  it('contain pillarboxes a portrait video in a landscape box', () => {
    const r = fitRect(480, 854, 2000, 1000, 'contain');
    expect(r.h).toBeCloseTo(1000);
    expect(r.w).toBeCloseTo((480 * 1000) / 854);
    expect(r.x).toBeCloseTo((2000 - r.w) / 2);
    expect(r.y).toBeCloseTo(0);
  });

  it('same aspect ratio fills exactly for both fits', () => {
    for (const fit of ['contain', 'cover'] as const) expect(fitRect(640, 360, 1280, 720, fit)).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
  });

  it('degenerate sizes give an empty rect', () => {
    expect(fitRect(0, 480, 100, 100, 'contain')).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(fitRect(854, 480, 0, 100, 'cover')).toEqual({ x: 0, y: 0, w: 0, h: 0 });
    expect(fitRect(Number.NaN, 480, 100, 100, 'cover')).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });
});

describe('canvasSize', () => {
  it('uses device pixels under the cap', () => {
    expect(canvasSize(390, 600, 3)).toEqual({ w: 1170, h: 1800 });
    expect(canvasSize(100, 50, 2)).toEqual({ w: 200, h: 100 });
  });

  it('caps the longest side at 2560 keeping the aspect ratio (iPhone 16 full screen)', () => {
    const s = canvasSize(440, 956, 3);
    expect(s.h).toBe(2560);
    expect(s.w).toBe(Math.round((440 * 2560) / 956));
    expect(Math.abs(s.w / s.h - 440 / 956)).toBeLessThan(0.001);
  });

  it('honours a custom cap, landscape too', () => {
    expect(canvasSize(956, 440, 3, 1920)).toEqual({ w: 1920, h: Math.round((440 * 1920) / 956) });
  });

  it('never exceeds the cap after rounding', () => {
    for (let w = 300; w < 1400; w += 37) {
      const s = canvasSize(w, w * 1.7, 2.75);
      expect(Math.max(s.w, s.h)).toBeLessThanOrEqual(2560);
    }
  });

  it('empty or invalid hosts', () => {
    expect(canvasSize(0, 500, 3)).toEqual({ w: 0, h: 0 });
    expect(canvasSize(100, 100, 0)).toEqual({ w: 100, h: 100 });
    expect(canvasSize(100, 100, Number.NaN)).toEqual({ w: 100, h: 100 });
  });
});
