/**
 * Live video help after the offline Enhance feature was removed (owner decision 2026-12-10):
 * - Smooth Motion (60 fps): the page side (src/ui/native/smooth-motion.ts), the setting's row in Settings › ERO, the
 *   native contract (videoCaps / setSmoothMotion) and the native players that use it (static reads of the Swift: no
 *   Mac here, CI compiles it);
 * - the one-time clean-up (src/ui/media/download-measure.ts cleanupAtStart): deletes only half-written leftovers and
 *   the old Enhance state, keeps the downloads, logs what it freed;
 * - best variant: HLS downloads take the top version, the native players aren't capped on Wi-Fi;
 * - nothing of Enhance is left in the UI, the core contract, the Swift or the Xcode project.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = {
  videoCaps: vi.fn((): Promise<Record<string, unknown>> => Promise.resolve({ upscale: true, smooth: true, smoothOn: true, maxFps: 120 })),
  setSmoothMotion: vi.fn((o: { on: boolean }) => Promise.resolve({ on: o.on })),
  downloadsCleanup: vi.fn(() => Promise.resolve({ removed: 0, bytes: 0 })),
  videoInfo: vi.fn(() => Promise.resolve({ width: 1280, height: 720, duration: 10, fps: 30 })),
};
vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: native }));
vi.mock('../src/ui/capacitor-client.ts', () => ({ callCore: () => Promise.resolve(undefined) }));

const { readSmoothCaps, resetSmoothMotionForTests, setSmoothMotion, smoothMotion, smoothMotionOn } = await import('../src/ui/native/smooth-motion.ts');
const { cleanupAtStart, ENHANCE_GONE_KEY, OLD_ENHANCE_KEYS } = await import('../src/ui/media/download-measure.ts');
const { qualityCapFor } = await import('../src/core/anime/playback.ts');

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const walk = (dir: string, out: string[] = []): string[] => {
  for (const n of readdirSync(dir)) {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|swift|css)$/.test(n)) out.push(p);
  }
  return out;
};
const SHELL = 'ios/App/App/Native/Shell';

describe('Smooth Motion (60 fps): the page side', () => {
  beforeEach(() => {
    resetSmoothMotionForTests();
    native.videoCaps.mockClear();
    native.setSmoothMotion.mockClear();
  });

  it('reads the phone answer: older builds = not supported but on; the setting off stays off', () => {
    expect(readSmoothCaps({ upscale: true })).toEqual({ supported: false, on: true });
    expect(readSmoothCaps(null)).toEqual({ supported: false, on: true });
    expect(readSmoothCaps({ smooth: true, smoothOn: true })).toEqual({ supported: true, on: true });
    expect(readSmoothCaps({ smooth: true, smoothOn: false })).toEqual({ supported: true, on: false });
    expect(readSmoothCaps({ smooth: 'yes' })).toEqual({ supported: false, on: true });
  });

  it('asks the phone once, again only when asked fresh (Settings opening)', async () => {
    expect(await smoothMotion()).toEqual({ supported: true, on: true });
    await smoothMotion();
    expect(native.videoCaps).toHaveBeenCalledTimes(1);
    native.videoCaps.mockResolvedValueOnce({ upscale: true, smooth: true, smoothOn: false });
    expect(await smoothMotion(true)).toEqual({ supported: true, on: false });
    expect(native.videoCaps).toHaveBeenCalledTimes(2);
  });

  it('turning it off is stored natively and the players stop asking for it', async () => {
    expect(await smoothMotionOn()).toBe(true);
    expect(await setSmoothMotion(false)).toEqual({ supported: true, on: false });
    expect(native.setSmoothMotion).toHaveBeenCalledWith({ on: false });
    expect(await smoothMotionOn()).toBe(false);
    expect(await setSmoothMotion(true)).toEqual({ supported: true, on: true });
    expect(await smoothMotionOn()).toBe(true);
  });

  it('no native side (the PC, the browser): not supported, the default stays on', async () => {
    native.videoCaps.mockRejectedValueOnce(new Error('not implemented'));
    expect(await smoothMotion()).toEqual({ supported: false, on: true });
    expect(await smoothMotionOn()).toBe(false);
  });

  it('Settings › ERO has the Smooth Motion switch (shown only where the phone can smooth) and no Enhance section', () => {
    const ero = read('src/ui/media/ero-section.ts');
    expect(ero).toContain('Smooth Motion (60 fps)');
    expect(ero).toMatch(/data-smooth-row hidden/);
    expect(ero).toMatch(/data-smooth-motion/);
    expect(ero).toMatch(/row\.hidden = !s\.supported/);
    expect(ero).toContain('Sharpen Low-Res Videos'); // the live sharpener stays
    expect(ero).not.toMatch(/Enhance|data-enhance|data-enh-/);
  });
});

describe('Smooth Motion: the native contract and players', () => {
  const plugin = read(`${SHELL}/CorePlugin.swift`);
  const prelude = read('src/ui/native/prelude.ts');
  const superRes = read(`${SHELL}/SuperRes.swift`);
  const overlay = read(`${SHELL}/VideoOverlay.swift`);
  const smoother = read(`${SHELL}/FrameSmoother.swift`);

  it('videoCaps sends exactly the keys the page reads, and setSmoothMotion exists on both sides', () => {
    const at = plugin.indexOf('@objc func videoCaps(');
    const resolve = /call\.resolve\(\[([^\]]*)\]\)/.exec(plugin.slice(at))?.[1] ?? '';
    const swiftKeys = [...resolve.matchAll(/"(\w+)":/g)].map((m) => m[1]).sort();
    const tsType = /videoCaps\(\): Promise<\{([^}]*)\}>/.exec(prelude)?.[1] ?? '';
    const tsKeys = [...tsType.matchAll(/(\w+)\??:/g)].map((m) => m[1]).sort();
    expect(swiftKeys).toEqual(['maxFps', 'smooth', 'smoothOn', 'upscale']);
    expect(swiftKeys).toEqual(tsKeys);
    expect(plugin).toMatch(/CAPPluginMethod\(name: "setSmoothMotion"/);
    expect(plugin).toMatch(/VideoSmooth\.isOn = call\.getBool\("on", true\)/);
    expect(prelude).toMatch(/setSmoothMotion\(opts: \{ on: boolean \}\): Promise<\{ on: boolean \}>/);
  });

  it('the setting is stored natively, on by default, and gated on the iOS 26 interpolator', () => {
    expect(superRes).toMatch(/UserDefaults\.standard\.object\(forKey: key\) as\? Bool \?\? true/);
    expect(superRes).toMatch(/VTLowLatencyFrameInterpolationConfiguration\.isSupported/);
    expect(superRes).toMatch(/static let maxSourceFps = 31\.0/);
  });

  it('the gallery player, the swipe feed (its full screen) and the anime player all attach it', () => {
    expect(read(`${SHELL}/GalleryVideo.swift`)).toMatch(/SuperRes\.attach\(to: controller, player: player, sharpen: upscale, smooth: VideoSmooth\.isOn\)/);
    const feed = read('src/ui/media/media-ui.ts');
    expect(feed).toMatch(/Promise\.all\(\[upscaleOn\(\), smoothMotionOn\(\)\]\)/);
    const menus = read('ios/App/App/Native/Anime/AnimePlayerViewController+Menus.swift');
    expect(menus).toContain('"Smooth Motion (60 fps)"');
    expect(menus).toMatch(/SuperRes\.attach\(to: self, player: player, sharpen: false, smooth: VideoSmooth\.isOn\)/);
    const anime = read('ios/App/App/Native/Anime/AnimePlayerViewController.swift');
    expect(anime).toMatch(/player\.replaceCurrentItem\(with: item\)\s+attachSmoothing\(\)/);
    expect(anime).toMatch(/smoother\?\.stop\(\)/);
    expect(anime).toMatch(/extension AnimePlayerViewController: VideoOverlayHost/);
  });

  it('runs after the sharpener, falls back on its own, stays off in Low Power Mode and serious heat, logs per video', () => {
    // Sharpen first, then the in-between frame from the ring of (sharpened) frames.
    const step = smoother.slice(smoother.indexOf('private func step('));
    expect(step.indexOf('sharpened(frame')).toBeLessThan(step.indexOf('interpolator.between('));
    expect(smoother).toMatch(/VTLowLatencyFrameInterpolationParameters\(/);
    expect(smoother).toMatch(/numberOfInterpolatedFrames: 1/);
    expect(overlay).toMatch(/isLowPowerModeEnabled/);
    expect(overlay).toMatch(/thermalState == \.serious \|\| info\.thermalState == \.critical/);
    // Watchdogs: slow in-between frames, dropped ticks, repeated failures.
    expect(overlay).toMatch(/average > 12/);
    expect(overlay).toMatch(/frames were dropped/);
    expect(overlay).toMatch(/the interpolator kept failing/);
    // One line per video: on, or why not.
    expect(overlay).toMatch(/tell\("smoothing on:/);
    expect(overlay).toMatch(/tell\("smoothing skipped: \\\(why\)"\)/);
    expect(superRes).toMatch(/smoothing skipped: Smooth Motion is off/);
  });

  it('every Swift file of the overlay is in the Xcode project', () => {
    const pbx = read('ios/App/App.xcodeproj/project.pbxproj');
    for (const f of ['SuperRes.swift', 'FrameSmoother.swift', 'VideoOverlay.swift']) expect(pbx, f).toContain(`path = "Shell/${f}"`);
  });
});

describe('one-time clean-up of the removed Enhance feature', () => {
  function storage(seed: Record<string, string>): Storage & { map: Map<string, string> } {
    const map = new Map(Object.entries(seed));
    return {
      map,
      get length() {
        return map.size;
      },
      clear: () => map.clear(),
      getItem: (k) => map.get(k) ?? null,
      key: (i) => [...map.keys()][i] ?? null,
      removeItem: (k) => void map.delete(k),
      setItem: (k, v) => void map.set(k, String(v)),
    };
  }

  it('deletes the leftovers and the old state once, keeps everything else, and logs the space freed', async () => {
    const store = storage({ 'tachinovel.v2.enhanceMarks': '{}', 'tachinovel.v2.enhanceWhen': 'charging', 'tachinovel.v2.dlQueue': '[1]' });
    const logs: string[] = [];
    const asked: string[] = [];
    const core = <T>(method: string): Promise<T> => {
      asked.push(method);
      return Promise.resolve((method === 'media.clearEnhanceState' ? { jobs: 2, marks: 3, prefs: true } : undefined) as T);
    };
    const sweep = vi.fn(() => Promise.resolve({ removed: 2, bytes: 340_000_000 }));
    const r = await cleanupAtStart({ storage: store, sweep, core, log: (m) => logs.push(m) });
    expect(r).toEqual({ removed: 2, bytes: 340_000_000, cleared: true });
    expect(asked).toEqual(['media.clearEnhanceState']);
    for (const k of OLD_ENHANCE_KEYS) expect(store.map.has(k), k).toBe(false);
    expect(store.map.get('tachinovel.v2.dlQueue')).toBe('[1]'); // the download queue is not Enhance's
    expect(store.map.get(ENHANCE_GONE_KEY)).toBe('1');
    expect(logs.join('\n')).toMatch(/deleted 2 half-written files \(340 MB freed\); downloads kept/);
    expect(logs.join('\n')).toMatch(/Enhance was removed: cleared 2 waiting jobs, 3 file marks, its settings; 340 MB of half-written files freed; downloads kept/);

    // Next launch: only the leftover sweep runs (nothing logged when it frees nothing).
    asked.length = 0;
    logs.length = 0;
    sweep.mockResolvedValueOnce({ removed: 0, bytes: 0 });
    expect(await cleanupAtStart({ storage: store, sweep, core, log: (m) => logs.push(m) })).toEqual({ removed: 0, bytes: 0, cleared: false });
    expect(asked).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('when the core cannot answer, nothing is marked done (it runs again next launch); a failed sweep never throws', async () => {
    const store = storage({});
    const r = await cleanupAtStart({ storage: store, sweep: () => Promise.reject(new Error('no native')), core: () => Promise.reject(new Error('down')), log: () => undefined });
    expect(r).toEqual({ removed: 0, bytes: 0, cleared: false });
    expect(store.map.has(ENHANCE_GONE_KEY)).toBe(false);
  });

  it('natively only hidden half-written files go (never a saved download), and never in a folder downloading now', () => {
    const manifest = read(`${SHELL}/GalleryDownloadManifest.swift`);
    const fn = /static func isHalfWritten\(_ name: String\) -> Bool \{\s*([^\n]+)/.exec(manifest)?.[1] ?? '';
    expect(fn).toMatch(/^name\.hasPrefix\("\."\) && \(/);
    expect(fn).toContain('name.contains(".enhancing.")');
    expect(manifest).toMatch(/where !skip\.contains\(folder\)/);
    expect(manifest).toMatch(/where isHalfWritten\(name\)/);
    // The running downloads are skipped (GalleryDownloader passes its job ids).
    expect(read(`${SHELL}/GalleryDownloader.swift`)).toMatch(/sweepHalfWritten\(skip: Set\(jobs\.keys\)\)/);
  });
});

describe('best variant', () => {
  it('HLS downloads take the version with the most pixels, then the highest frame rate, then peak and average bandwidth', () => {
    const hls = read(`${SHELL}/GalleryHLS.swift`) + read(`${SHELL}/GalleryHLSPlaylist.swift`);
    // Order checked on real playlists by tests/swift/hls-crypto (ci/hls-crypto-check.sh): 1080p60 beats 1080p30.
    expect(hls).toMatch(/if a\.pixels != b\.pixels \{ return a\.pixels < b\.pixels \}\s+if a\.frameRate != b\.frameRate \{ return a\.frameRate < b\.frameRate \}\s+return \(a\.bandwidth, a\.averageBandwidth\) < \(b\.bandwidth, b\.averageBandwidth\)/);
    expect(hls).toMatch(/variant\.frameRate = rate/);
    // The best version the iPhone can save (VP9/VP8, and AV1 without a decoder, are passed over: tests/gallery-hls-save.test.ts).
    expect(hls).toMatch(/guard let top = HLSVariant\.best\(playlist\.variants\)/);
    expect(hls).toMatch(/guard let pick = HLSVariant\.best\(usable\)/);
    expect(hls).toMatch(/variant\.pixels = HLSVariant\.pixels\(a\["RESOLUTION"\]\)/);
    // AVFoundation's fallback downloader is asked for more than any stream has: it takes the highest one.
    expect(read(`${SHELL}/GalleryHLSFallback.swift`)).toMatch(/options: Self\.topQuality/);
  });

  it('the gallery player has no resolution or bitrate cap', () => {
    const video = read(`${SHELL}/GalleryVideo.swift`);
    expect(video).toMatch(/item\.preferredPeakBitRate = 0/);
    expect(video).toMatch(/item\.preferredMaximumResolution = \.zero/);
  });

  it('the anime player is not capped on Wi-Fi by default, and keeps the cellular setting', () => {
    expect(qualityCapFor({ qualityWifi: 'auto', qualityCellular: '720' }, false)).toBeNull();
    expect(qualityCapFor({ qualityWifi: 'auto', qualityCellular: '720' }, true)).toBe(720);
    expect(qualityCapFor({ qualityWifi: 'auto', qualityCellular: '480' }, null)).toBe(480);
  });
});

describe('nothing of the offline Enhance feature is left', () => {
  it('no UI, core or Swift code calls it, and the Xcode project lists none of its files', () => {
    const files = [...walk(path.join(root, 'src')), ...walk(path.join(root, 'ios/App/App/Native'))];
    const gone = /enhanceVideo|cancelEnhance|enhanceCleanup|galleryEnhanceProgress|enhanceQueue\(|setEnhanceQueue|enhance-queue|enhance-ui|GalleryEnhancer|EnhanceScalers|data-enh-|data-enhance/;
    const hits = files.filter((f) => gone.test(readFileSync(f, 'utf8'))).map((f) => path.relative(root, f));
    expect(hits).toEqual([]);
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).not.toMatch(/GalleryEnhance/);
    const prelude = read('src/ui/native/prelude.ts');
    expect(prelude).not.toMatch(/enhance\??:/);
  });

  it('the 60 fps copy maker (Save Videos at 60 fps) is allowed: named Fps60, never Enhance, and it never upscales', () => {
    // GalleryFps60*.swift + NativeHostAPI+Fps60.swift (frame-rate conversion only), core media/fps60.ts, page fps60-ui.ts.
    const fps60 = [
      ...readdirSync(path.join(root, SHELL)).filter((n) => /^GalleryFps60\w*\.swift$/.test(n)).map((n) => `${SHELL}/${n}`),
      'ios/App/App/Native/Core/NativeHostAPI+Fps60.swift',
      'src/core/media/fps60.ts',
      'src/ui/media/fps60-ui.ts',
    ].filter((rel) => {
      try {
        return statSync(path.join(root, rel)).isFile();
      } catch {
        return false; // the Swift side not written yet: the page and core still must pass
      }
    });
    expect(fps60).toContain('src/core/media/fps60.ts');
    for (const rel of fps60) {
      const text = read(rel);
      expect(text, rel).not.toMatch(/[Ee]nhance/);
      expect(text, rel).not.toMatch(/SuperResolution|superRes|[Uu]pscal/);
    }
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).not.toMatch(/Enhance/);
    // The setting row says 60 fps, and its markup carries no old Enhance hooks.
    const ero = read('src/ui/media/ero-section.ts');
    expect(ero).toContain('Save Videos at 60 fps');
    expect(ero).not.toMatch(/Enhance|data-enhance|data-enh-/);
  });

  it('the core keeps only the one-time clean-up handler', () => {
    const core = read('src/core/core.ts');
    const handlers = [...core.matchAll(/^\s+'(media\.[\w]*[Ee]nhance[\w]*)':/gm)].map((m) => m[1]);
    expect([...new Set(handlers)]).toEqual(['media.clearEnhanceState']);
  });
});
