/**
 * The webtoon strip's loader (src/ui/manga/strip-loader.ts), the pure part: how far ahead pages load for a reading
 * speed and a network (docs/perf/2026-12-31/loading.md). The loading itself is measured by tools/perf-loading.ts.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/net-policy.ts', () => ({ prefetchLevel: () => 'full' }));
const { aheadScreens, MAX_DECODING, MAX_LOADING } = await import('../src/ui/manga/strip-loader.ts');

describe('strip loader look-ahead', () => {
  const vh = 800;
  it('reads at least 4 screens ahead on Wi-Fi, even standing still', () => {
    expect(aheadScreens(0, vh, 'full')).toBe(4);
    expect(aheadScreens(400, vh, 'full')).toBe(4);
  });
  it('reaches as far as 1.5 s of travel at the current speed, at most 8 screens', () => {
    expect(aheadScreens(3200, vh, 'full')).toBeCloseTo(6, 5);
    expect(aheadScreens(-3200, vh, 'full')).toBeCloseTo(6, 5); // reading up the strip: the same reach upward
    expect(aheadScreens(20_000, vh, 'full')).toBe(8);
  });
  it('keeps to 3 screens on cellular and when prefetch is off (Low Data, Low Power)', () => {
    expect(aheadScreens(5000, vh, 'light')).toBe(3);
    expect(aheadScreens(5000, vh, 'none')).toBe(3);
  });
  it('uses the default network policy when none is given', () => {
    expect(aheadScreens(3200, vh)).toBeCloseTo(6, 5);
  });
  it('stays inside the relay limits: a few loads and decodes at once', () => {
    expect(MAX_LOADING).toBeGreaterThanOrEqual(3);
    expect(MAX_LOADING).toBeLessThanOrEqual(6);
    expect(MAX_DECODING).toBeLessThanOrEqual(2);
  });
});
