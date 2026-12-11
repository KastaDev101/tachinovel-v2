/**
 * The page side of the native anime player (src/ui/anime/player.ts) with fake plugins and a fake core: Previous
 * saves the real position (only Next / auto-next mark the episode watched), and the quality cap follows the network
 * the app reports (Settings › Anime › On Wi-Fi / On Cellular; the lower cap while it isn't known).
 */
// player.ts reaches screens that import CSS; the UI context declares those modules, the Node one does not.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an ambient-only .d.ts (no exports to import)
/// <reference path="../vendor/v1/src/ui/env.d.ts" />
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as CapacitorCore from '@capacitor/core';
import type { EpisodeState } from '../src/ui/anime/player.ts';
import { qualityCapFor } from '../src/core/anime/playback.ts';

type Listener = (e: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();
let power: Record<string, unknown> | null = null;
const native = {
  powerState: vi.fn(() => (power ? Promise.resolve(power) : Promise.reject(new Error('not implemented')))),
  addListener: vi.fn((event: string, fn: Listener) => {
    const set = listeners.get(event) ?? new Set<Listener>();
    set.add(fn);
    listeners.set(event, set);
    return Promise.resolve({ remove: () => Promise.resolve(set.delete(fn)).then(() => undefined) });
  }),
};
const calls: { method: string; args: Record<string, unknown> | undefined }[] = [];

vi.mock('@capacitor/core', async (importOriginal) => {
  const real = await importOriginal<typeof CapacitorCore>();
  return { ...real, Capacitor: { ...real.Capacitor, isNativePlatform: () => true, isPluginAvailable: () => true } };
});
vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: native }));
vi.mock('../src/ui/shell/routes.tsx', () => ({ pushV2: () => undefined }));
vi.mock('../src/ui/anime/common.tsx', () => ({ animeUiError: (e: unknown) => ({ message: String(e) }) }));
vi.mock('../src/ui/native/video-fit.ts', () => ({ adoptNativeFit: () => undefined, videoFit: () => 'fit' }));
vi.mock('@v1/ui/state/toast.ts', () => ({ errorToast: () => undefined, showToast: () => undefined }));
vi.mock('../src/ui/anime/data.ts', () => ({
  animeChanged: () => undefined,
  animeDemo: { peek: () => false },
  animeCall: (method: string, args?: Record<string, unknown>) => {
    calls.push({ method, args });
    // The episode load after the save is not what these tests look at: it stops there.
    return method === 'anime.progress.set' ? Promise.resolve({}) : Promise.reject(Object.assign(new Error('stop'), { code: 'CANCELLED' }));
  },
}));

const { PlayerSession, nativeGo, readNetwork } = await import('../src/ui/anime/player.ts');

function session(): InstanceType<typeof PlayerSession> {
  const s = new PlayerSession({ sourceId: 'demo', key: 'show', episode: 2, name: 'Show' });
  s.state = { episode: 2, title: 'Two', duration: 1400, skips: [], next: { episode: 3, title: 'Three' }, prev: { episode: 1, title: 'One' } } as unknown as EpisodeState;
  return s;
}
const saved = (): unknown[] => calls.filter((c) => c.method === 'anime.progress.set').map((c) => c.args?.position);

beforeEach(() => {
  calls.length = 0;
});

describe('native player: moving between episodes', () => {
  it('Previous saves where it was, not "watched"', async () => {
    await nativeGo(session(), 1, 'back', { position: 312, duration: 1400 });
    expect(saved()).toEqual([312]);
  });

  it('Previous from an older app (no position sent) uses the last progress report', async () => {
    const s = session();
    await s.progress(95, 1400); // the first report saves; later ones are throttled but still remembered
    await s.progress(480, 1400);
    calls.length = 0;
    await nativeGo(s, 1, 'back', {});
    expect(saved()).toEqual([480]);
  });

  it('Previous with nothing known saves nothing', async () => {
    await nativeGo(session(), 1, 'back');
    expect(saved()).toEqual([]);
  });

  it('Next and auto-next mark the episode watched', async () => {
    await nativeGo(session(), 3, 'forward');
    expect(saved()).toEqual([1400]);
  });
});

describe('native player: quality cap by network', () => {
  const st = { qualityWifi: 'auto', qualityCellular: '720' } as const;

  it('picks the Wi-Fi or Cellular cap; the lower one while unknown', () => {
    expect(qualityCapFor(st, false)).toBeNull();
    expect(qualityCapFor(st, true)).toBe(720);
    expect(qualityCapFor(st, null)).toBe(720);
    expect(qualityCapFor({ qualityWifi: '480', qualityCellular: '1080' }, null)).toBe(480);
    expect(qualityCapFor({ qualityWifi: 'auto', qualityCellular: 'auto' }, null)).toBeNull();
  });

  it('reads the network from the app and follows its pushes; unknown stays unknown', async () => {
    power = null; // an app without powerState
    expect(await readNetwork(20)).toBeNull();
    power = { charging: false, thermal: 'nominal', lowPower: false, cellular: false, networkKnown: false };
    const pending = readNetwork(500);
    await new Promise((r) => setTimeout(r, 10));
    for (const fn of listeners.get('galleryPowerState') ?? []) fn({ ...power, cellular: true, networkKnown: true });
    expect(await pending).toBe(true);
    power = { charging: false, thermal: 'nominal', lowPower: false, cellular: false, networkKnown: true };
    expect(await readNetwork(20)).toBe(false);
  });
});
