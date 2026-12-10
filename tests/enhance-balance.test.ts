/**
 * ERO › Downloads › Enhance balance (src/ui/media/enhance-queue.ts): 1440p / 60 fps by default, upscale only below a
 * 1000 px short side, the 4x AI pass only from a 3.5x scale, in-between frames at the 60 setting only for sources of
 * 31 fps or less, a file the enhancer finished never queued again on its own, and the "why not" line per file. The
 * same rules are in EnhancePlan (GalleryEnhanceScalers.swift). The native bridge and the core are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (e: Record<string, unknown>) => void;
let prefs: Record<string, unknown> = {};
let saved: { id: string; name: string; target: string }[] = [];
let info = { width: 1920, height: 1080, duration: 10, fps: 30 };
const native = {
  videoInfo: vi.fn(() => Promise.resolve(info)),
  videoCaps: vi.fn(() => Promise.resolve(({ upscale: true, enhance: true, maxFps: 120 }))),
  enhanceVideo: vi.fn(() => Promise.resolve(({ bytes: 1, width: 2560, height: 1440, fps: 60, method: 'ai2x+lanczos+60fps' }))),
  cancelEnhance: vi.fn(() => Promise.resolve(undefined)),
  powerState: vi.fn(() => Promise.resolve(({ charging: true, thermal: 'nominal', lowPower: false }))),
  addListener: vi.fn((_event: string, _fn: Listener) => Promise.resolve({ remove: () => Promise.resolve() })),
};
function coreAnswer(method: string, args?: Record<string, unknown>): unknown {
  if (method === 'media.prefs') return prefs;
  if (method === 'media.setPrefs') {
    prefs = { ...prefs, ...args };
    return prefs;
  }
  if (method === 'media.enhanceQueue') return saved;
  if (method === 'media.setEnhanceQueue') {
    saved = (args?.jobs as typeof saved).map(({ id, name, target }) => ({ id, name, target }));
    return saved;
  }
  return undefined;
}
const core = vi.fn((method: string, args?: Record<string, unknown>): Promise<unknown> => Promise.resolve(coreAnswer(method, args)));

vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: native }));
vi.mock('../src/ui/capacitor-client.ts', () => ({ callCore: (m: string, a?: Record<string, unknown>) => core(m, a) }));

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
});

const eq = await import('../src/ui/media/enhance-queue.ts');
const video = (width: number, height: number, fps: number) => ({ name: 'v.mp4', kind: 'video' as const, bytes: 1, width, height, fps });

describe('what the enhancer does to a video (1440p, 60 fps)', () => {
  it('1080p at 30 fps: frame rate only, no upscale', () => {
    expect(eq.enhancePlan(video(1920, 1080, 30), '1440p', 60)).toEqual({ factor: 0, lanczos: false, smooth: true, outShort: 1080 });
  });

  it('1440p at 60 fps: skipped, with the reason', () => {
    expect(eq.enhancePlan(video(2560, 1440, 60), '1440p', 60)).toBeNull();
    expect(eq.needsEnhance(video(2560, 1440, 60), '1440p', 60)).toBe(false);
    expect(eq.skipReason(video(2560, 1440, 60), '1440p', 60)).toBe('Already sharp: 1440p · smooth: 60 fps');
  });

  it('480p at 30 fps: 2x AI, then Lanczos, plus 60 fps', () => {
    expect(eq.enhancePlan(video(852, 480, 30), '1440p', 60)).toEqual({ factor: 2, lanczos: true, smooth: true, outShort: 1440 });
  });

  it('360p: the 4x AI pass (scale 4)', () => {
    const plan = eq.enhancePlan(video(640, 360, 60), '1440p', 60);
    expect(plan?.factor).toBe(4);
    expect(plan?.smooth).toBe(false);
  });

  it('1080p is never upscaled, even to 4K', () => {
    expect(eq.enhancePlan(video(1920, 1080, 60), '4k', 60)).toBeNull();
    expect(eq.skipReason(video(1920, 1080, 60), '4k', 60)).toBe('Already sharp: 1080p · smooth: 60 fps');
  });

  it('50-60 fps stays as it is at 60; the 120 setting lifts anything below about 110', () => {
    expect(eq.enhancePlan(video(1920, 1080, 50), '1440p', 60)).toBeNull();
    expect(eq.enhancePlan(video(1920, 1080, 32), '1440p', 60)).toBeNull();
    expect(eq.enhancePlan(video(1920, 1080, 60), '1440p', 120)?.smooth).toBe(true);
  });

  it('720p at 60: already smooth, still upscaled 2x', () => {
    expect(eq.enhancePlan(video(1280, 720, 60), '1440p', 60)).toEqual({ factor: 2, lanczos: false, smooth: false, outShort: 1440 });
  });
});

describe('defaults and the never-twice rule', () => {
  beforeEach(() => {
    store.clear();
    saved = [];
    native.enhanceVideo.mockClear();
  });

  it('defaults to 1440p at 60 fps when nothing was picked', async () => {
    prefs = {};
    expect(await eq.enhancePrefs()).toEqual({ target: '1440p', fps: 60 });
  });

  it('a file the enhancer finished is not queued again after the settings change', async () => {
    prefs = { enhanceTarget: '1440p', enhanceFps: 60 };
    info = { width: 1920, height: 1080, duration: 10, fps: 30 };
    eq.markProcessed('p1', 'v.mp4', { target: '1440p', fps: 60, method: '60fps' });
    prefs = { enhanceTarget: '4k', enhanceFps: 120 };
    await eq.afterDownload('p1', [{ name: 'v.mp4', kind: 'video' }]);
    expect(eq.enhanceState().queued.some((j) => j.id === 'p1')).toBe(false);
    expect(eq.processed('p1', { name: 'v.mp4' })).toBe(true);
    expect(eq.needsEnhance(video(1920, 1080, 30), '4k', 120, 'p1')).toBe(false);
    // A tap on that file may still run it.
    expect(eq.needsEnhance(video(1920, 1080, 30), '4k', 120, 'p1', true)).toBe(true);
    expect(eq.skipReason(video(1920, 1080, 30), '4k', 120, 'p1')).toBe('Enhanced: 1080p · 30 fps');
  });

  it('a new 1080p30 download gets a frame-rate-only job; a removed download forgets its marks', async () => {
    prefs = { enhanceTarget: '1440p', enhanceFps: 60 };
    info = { width: 1920, height: 1080, duration: 10, fps: 30 };
    await eq.afterDownload('p2', [{ name: 'v.mp4', kind: 'video' }]);
    expect(eq.enhanceState().queued.some((j) => j.id === 'p2' && j.target === '1440p')).toBe(true);
    eq.markProcessed('p2', 'v.mp4', { target: '1440p', fps: 60, method: '60fps' });
    await eq.dropEnhance('p2');
    expect(eq.processed('p2', { name: 'v.mp4' })).toBe(false);
  });
});
