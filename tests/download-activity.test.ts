/**
 * Screen-off downloads (src/core/download-activity.ts): the reports native gets from each queue (changes only, old app
 * builds without the member), Web Novels' worker watch on a fake of v1's DownloadService, and the native side read from
 * the Swift sources (Swift only compiles on CI): silent mixable audio, nothing on the lock screen, never deactivating
 * the session, the background audio mode, and `__native.downloads` wired into the host object.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDownloadActivity, type NovelDownloadQueue, watchNovelDownloads } from '../src/core/download-activity.ts';
import type { NativeDownloadKind } from '../src/core/native-api.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('download activity: reports to native', () => {
  it('sends changes only, per kind', () => {
    const sent: [NativeDownloadKind, boolean][] = [];
    const a = createDownloadActivity({ downloads: { setActive: (k, on) => void sent.push([k, on]) } });
    a.set('manga', false); // already idle: nothing to say
    a.set('manga', true);
    a.set('manga', true);
    a.set('gallery', true);
    a.set('manga', false);
    expect(sent).toEqual([
      ['manga', true],
      ['gallery', true],
      ['manga', false],
    ]);
    expect(a.state()).toEqual({ gallery: true, manga: false, anime: false, novels: false });
  });

  it('ignores unknown kinds, works on builds without the member and logs a failing one', () => {
    const old = createDownloadActivity({});
    expect(() => old.set('anime', true)).not.toThrow();
    expect(old.state().anime).toBe(true);
    const sent: string[] = [];
    const a = createDownloadActivity({ downloads: { setActive: (k) => void sent.push(k) } });
    a.set('videos' as NativeDownloadKind, true);
    expect(sent).toEqual([]);
    const lines: string[] = [];
    const broken = createDownloadActivity(
      {
        downloads: {
          setActive: () => {
            throw new Error('boom');
          },
        },
      },
      (l) => void lines.push(l),
    );
    broken.set('novels', true);
    expect(lines).toEqual(['downloads.setActive(novels) failed: boom']);
  });
});

/** v1's DownloadService worker shape: one worker promise while chapters are left, cleared before it settles. */
function fakeNovelQueue() {
  let worker: Promise<void> | null = null;
  const left: string[] = [];
  const gates: (() => void)[] = [];
  const q = {
    left,
    paused: false,
    /** Lets the worker finish the next chapter. */
    step: async () => {
      gates.shift()?.();
      await tick();
      await tick();
    },
    enqueue(_novel: { pluginId: string; path: string }, paths: readonly string[]) {
      left.push(...paths);
      kick();
    },
    idle: () => worker ?? Promise.resolve(),
  } satisfies NovelDownloadQueue & Record<string, unknown>;
  const work = async (): Promise<void> => {
    while (left.length && !q.paused) {
      await new Promise<void>((r) => gates.push(r));
      left.shift();
    }
  };
  function kick(): void {
    if (worker || !left.length || q.paused) return;
    worker = work().finally(() => {
      worker = null;
      kick();
    });
  }
  return q;
}

describe('download activity: Web Novels worker', () => {
  it('active from the first enqueue until the worker ends, again on the next enqueue', async () => {
    const q = fakeNovelQueue();
    const seen: boolean[] = [];
    watchNovelDownloads(q, (on) => void seen.push(on));
    expect(seen).toEqual([false]); // launch: nothing running
    q.enqueue({ pluginId: 'p', path: 'n' }, ['c1', 'c2']);
    q.enqueue({ pluginId: 'p', path: 'n' }, ['c3']); // joins the running worker
    expect(seen.at(-1)).toBe(true);
    await q.step();
    await q.step();
    expect(seen.at(-1)).toBe(true); // c3 still left
    await q.step();
    await tick();
    expect(seen.at(-1)).toBe(false);
    q.enqueue({ pluginId: 'p', path: 'n' }, ['c4']);
    expect(seen.at(-1)).toBe(true);
    await q.step();
    await tick();
    expect(seen.at(-1)).toBe(false);
  });

  it('a paused queue (network down, full iPhone) reports idle once its worker stops', async () => {
    const q = fakeNovelQueue();
    const seen: boolean[] = [];
    watchNovelDownloads(q, (on) => void seen.push(on));
    q.enqueue({ pluginId: 'p', path: 'n' }, ['c1', 'c2']);
    q.paused = true;
    await q.step();
    await tick();
    expect(seen.at(-1)).toBe(false);
    expect(q.left).toEqual(['c2']);
  });
});

describe('download activity: native side (Swift sources)', () => {
  const keep = read('ios/App/App/Native/Shell/DownloadKeepAlive.swift');
  const code = keep
    .split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('///'))
    .join('\n');

  it('plays silence in a mixable session and shows nothing anywhere', () => {
    expect(code).toContain('setCategory(.playback, mode: .default, options: [.mixWithOthers])');
    expect(code).toMatch(/scheduleBuffer\(buffer, at: nil, options: \.loops/);
    expect(code).toMatch(/update\(repeating: 0/); // zeros: silence
    for (const banned of ['MPNowPlayingInfoCenter', 'MPRemoteCommandCenter', 'MediaPlayer', 'ActivityKit', 'UNUserNotificationCenter', 'BGContinuedProcessingTask']) {
      expect(code, banned).not.toContain(banned);
    }
    expect(code).not.toMatch(/setActive\(false/); // never cuts another player
  });

  it('starts in the background only, stops in the foreground, after a grace and on a stall, steps aside for narration', () => {
    expect(code).toContain('UIApplication.didEnterBackgroundNotification');
    expect(code).toContain('UIApplication.willEnterForegroundNotification');
    expect(code).toContain('AVAudioSession.interruptionNotification');
    expect(code).toContain('AVAudioSession.mediaServicesWereResetNotification');
    expect(code).toMatch(/static let idleGrace: TimeInterval = 20\b/);
    expect(code).toMatch(/background && \(!kinds\.isEmpty \|\| graceRunning\) && !stalled && !interrupted && narration != \.playing/);
    expect(read('ios/App/App/Native/Narration/NarrationController.swift')).toContain('DownloadKeepAlive.narrationChanged(');
  });

  it('is wired: background audio mode, `__native.downloads`, the gallery downloader and progress pulses', () => {
    expect(read('ios/App/App/Info.plist')).toMatch(/<key>UIBackgroundModes<\/key>\s*<array>[\s\S]*?<string>audio<\/string>[\s\S]*?<\/array>/);
    expect(read('ios/App/App/Native/Core/NativeHostAPI.swift')).toContain('set(obj, "downloads", downloads(in: ctx))');
    const bundle = read('ios/App/App/Native/Core/NativeHostAPI+Bundle.swift');
    expect(bundle).toContain('set(o, "setActive", fn(setActive))');
    expect(code).toContain('nonisolated static let coreKinds: Set<String> = ["gallery", "manga", "anime", "novels"]');
    expect(read('ios/App/App/Native/Shell/GalleryDownloadJob.swift')).toContain('DownloadKeepAlive.setActive(DownloadKeepAlive.transfers, on)');
    expect(read('ios/App/App/Native/Shell/GalleryDownloader.swift')).toContain('DownloadPulse.beat()');
    expect(read('ios/App/App/Native/Anime/AnimeAssetDownloads.swift')).toContain('DownloadPulse.beat()');
    expect(read('ios/App/App.xcodeproj/project.pbxproj')).toContain('DownloadKeepAlive.swift');
  });

  it('every queue reports (core runners, the page runner of older builds, core.ts), and items that move feed the stall check', () => {
    expect(read('src/ui/media/download-queue.ts')).toMatch(/callCore\('downloads\.active', \{ kind: 'gallery', active: on \}\)/);
    // ERO: its download line OR a 60 fps job (media/fps60.ts) keeps the one 'gallery' flag on.
    const runners = read('src/core/downloads/core-runners.ts');
    expect(runners).toContain("busy: (on) => galleryBusy('downloads', on)");
    expect(runners).toContain("busy: (on) => galleryBusy('fps60', on)");
    expect(runners).toMatch(/d\.activity\.set\('gallery', galleryWork\.downloads \|\| galleryWork\.fps60\)/);
    const core = read('src/core/core.ts');
    expect(core).toMatch(/busy: \(on\) => \{\s*downloadActivity\.set\('manga', on\);/);
    expect(core).toMatch(/downloadsBusy: \(on\) => \{\s*downloadActivity\.set\('anime', on\);/);
    expect(core).toContain("watchNovelDownloads(app.services.downloads, (on) => downloadActivity.set('novels', on))");
    expect(core).toContain("if (event === 'downloads.progress') downloadActivity.moved();");
    expect(read('ios/App/App/Native/Core/NativeHostAPI+Bundle.swift')).toContain('DownloadPulse.beat()');
    // A plain HTTP answer is no longer a sign of life (a stuck queue polling a site would keep the app up forever).
    expect(read('ios/App/App/Native/Core/NativeHostAPI.swift')).not.toContain('DownloadPulse.beat()');
  });

  it('moved() reaches native at most once every 5 s; any() is true while some queue has work', () => {
    let t = 0;
    let pulses = 0;
    const a = createDownloadActivity({ downloads: { setActive: () => undefined, progress: () => void pulses++ } }, undefined, () => t);
    a.moved();
    a.moved();
    t = 4999;
    a.moved();
    t = 5000;
    a.moved();
    expect(pulses).toBe(2);
    expect(a.any()).toBe(false);
    a.set('manga', true);
    expect(a.any()).toBe(true);
    // An older build without progress(): nothing breaks.
    expect(() => createDownloadActivity({ downloads: { setActive: () => undefined } }).moved()).not.toThrow();
  });
});
