/** The app-wide full-screen Fill / Fit choice (src/ui/native/video-fit.ts): default, remembered pinch, native sync. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adoptNativeFit, coverCrop, fitFromPinch, setVideoFit, shouldFill, VIDEO_FIT_CHANGED, VIDEO_FIT_KEY, videoFit } from '../src/ui/native/video-fit.ts';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

let events = 0;
beforeEach(() => {
  events = 0;
  vi.stubGlobal('localStorage', memoryStorage());
  const target = new EventTarget();
  target.addEventListener(VIDEO_FIT_CHANGED, () => events++);
  vi.stubGlobal('window', target);
});
afterEach(() => vi.unstubAllGlobals());

// iPhone 16 points: 393 x 852 upright, 852 x 393 on its side (about 19.5:9).
const PORTRAIT = [393, 852] as const;
const LANDSCAPE = [852, 393] as const;

describe('video fit choice', () => {
  it('fills by default (nothing saved yet)', () => {
    expect(videoFit()).toBe('fill');
  });

  it('remembers a pinch app-wide and tells the open players once', () => {
    const v = fitFromPinch(0.6);
    expect(v).toBe('fit');
    setVideoFit(v!);
    expect(localStorage.getItem(VIDEO_FIT_KEY)).toBe('fit');
    expect(videoFit()).toBe('fit');
    expect(events).toBe(1);
    setVideoFit('fit');
    expect(events).toBe(1); // no change, no event
    setVideoFit(fitFromPinch(1.6)!);
    expect(videoFit()).toBe('fill');
    expect(events).toBe(2);
  });

  it('a small pinch changes nothing', () => {
    expect(fitFromPinch(1.05)).toBeNull();
    expect(fitFromPinch(0.95)).toBeNull();
    expect(fitFromPinch(Number.NaN)).toBeNull();
  });

  it("adopts a native player's answer only when it is a boolean (older builds leave it out)", () => {
    adoptNativeFit(false);
    expect(videoFit()).toBe('fit');
    adoptNativeFit(undefined);
    adoptNativeFit('fill');
    expect(videoFit()).toBe('fit');
    adoptNativeFit(true);
    expect(videoFit()).toBe('fill');
  });

  it('falls back to fill when storage is blocked', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    expect(videoFit()).toBe('fill');
    expect(() => setVideoFit('fit')).not.toThrow();
  });
});

describe('when a video fills the screen', () => {
  it('Fill: a 16:9 video in landscape fills (no side bars), and so does an upright video held upright', () => {
    expect(coverCrop(1920, 1080, ...LANDSCAPE)).toBeCloseTo(0.18, 2);
    expect(shouldFill('fill', 1920, 1080, ...LANDSCAPE)).toBe(true);
    expect(shouldFill('fill', 1080, 1920, ...PORTRAIT)).toBe(true);
    expect(shouldFill('fill', 1440, 1080, ...LANDSCAPE)).toBe(true); // 4:3 crops ~38 %: still fills
    expect(shouldFill('fill', 2400, 1000, ...LANDSCAPE)).toBe(true); // 2.4:1 scope
  });

  it('Fill: a frame of the other orientation keeps its bars unless a second pinch out forces it', () => {
    expect(shouldFill('fill', 1920, 1080, ...PORTRAIT)).toBe(false);
    expect(shouldFill('fill', 1080, 1920, ...LANDSCAPE)).toBe(false);
    expect(shouldFill('fill', 1920, 1080, ...PORTRAIT, true)).toBe(true);
  });

  it('Fit: the whole frame, unless filling crops 8 % or less', () => {
    expect(shouldFill('fit', 1920, 1080, ...LANDSCAPE)).toBe(false);
    expect(shouldFill('fit', 2000, 920, ...LANDSCAPE)).toBe(true);
    expect(shouldFill('fit', 1920, 1080, ...LANDSCAPE, true)).toBe(false);
  });

  it('an unknown size never counts as cropped', () => {
    expect(coverCrop(0, 0, ...LANDSCAPE)).toBe(0);
  });
});
