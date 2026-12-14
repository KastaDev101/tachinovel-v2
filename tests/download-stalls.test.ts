/**
 * Why X (sitex-media) downloads ended "left out · try 3 · WATCHDOG · No progress for a minute" (owner 2026-12-14:
 * about 100 posts on home Wi-Fi at ~2 MB/s, build 441), each cause reproduced in a made-up world: a virtual clock,
 * a fake native downloader with a shared line speed and a fake rate-limited site shaped like the X adapter's pacing
 * (tests/helpers/dl-sim.ts). Every scenario drives the real ERO download runner + queue
 * (src/core/media/download-runner.ts, download-queue.ts) as the core runs them. No site is contacted.
 *
 * Measured on the previous commit (c22dc3a) with the same scenarios (the report has the table): the slow-address
 * post, the 100-post batch and the screen-off batch were all left out; this tree saves them.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGalleryRunner, nativeMoving } from '../src/core/media/download-runner.ts';
import { HIDDEN_WATCHDOG_MS, phaseLine, isPassing, DlError, retryAfterOf, isThrottle } from '../src/core/media/download-queue.ts';
import { asThrottle } from '../src/core/media/download-runner.ts';
import { fakeNative, fakeSite, vclock, type NativeOpts, type SiteOpts } from './helpers/dl-sim.ts';

const MB = 1e6;
const SITE: SiteOpts = { limit: 150, windowMs: 15 * 60_000, reserve: 10, callMs: 500 };

interface Problem {
  id: string;
  code: string;
  outcome: string;
  message: string;
  detail: Record<string, string>;
  tries: number;
}

function world(o: { native: Partial<NativeOpts>; site?: Partial<SiteOpts>; hidden?: boolean; store?: { v: unknown } }) {
  const clock = vclock();
  let hidden = o.hidden ?? false;
  const native = fakeNative(clock, { rateBps: 2 * MB, size: () => 20 * MB, ranged: true, ...o.native }, () => hidden);
  const site = fakeSite(clock, { ...SITE, ...o.site });
  const problems: Problem[] = [];
  const log: string[] = [];
  const store = o.store ?? { v: null as unknown };
  const results = new Map<string, 'saved' | 'left out'>();
  const make = () =>
    createGalleryRunner({
      call: site.call,
      transfers: native.transfers,
      store: { load: () => store.v as never, save: (p) => (store.v = JSON.parse(JSON.stringify(p)) as unknown) },
      wifiOnly: () => true,
      timers: clock.timers,
      now: () => clock.now(),
      log: (k, id, why) => void log.push(`${k} ${id} ${why}`),
      problem: (p) => void problems.push(p),
      hidden: () => hidden,
      timersRunHidden: true,
    });
  const runner = make();
  runner.start();
  const add = (n: number, from = 0) => {
    for (let i = from; i < from + n; i++) {
      const id = `sitex-media_${i}`;
      runner.add({ sourceId: 'sitex-media', id, post: { id: String(i), title: `Post ${i}`, hasVideo: true } }).done.then(
        () => results.set(id, 'saved'),
        () => results.set(id, 'left out'),
      );
    }
  };
  const count = (r: 'saved' | 'left out') => [...results.values()].filter((x) => x === r).length;
  return {
    clock, native, site, problems, log, store, runner, add, count, make,
    setHidden: (h: boolean) => void (hidden = h),
    failedTries: () => problems.filter((p) => p.outcome !== 'partial').length,
  };
}

describe('causes of "No progress for a minute" and their fixes', () => {
  it('a post whose video addresses take 18 s each (4 videos) is not killed while it asks: the wait is its own phase', async () => {
    // HEAD: every try of each post ended WATCHDOG (resolving counted as "no progress"): 3 posts, 9 failed tries, 3 left out.
    const w = world({ native: {}, site: { addressMs: 17_500, videos: 4 } });
    w.add(3);
    let sawAddress = false;
    await w.clock.until(() => {
      if (w.runner.queue.state().running.some((r) => r.phase === 'address')) sawAddress = true;
      return w.count('saved') + w.count('left out') >= 3;
    }, 3 * 3.6e6);
    expect(w.count('saved')).toBe(3);
    expect(w.problems).toEqual([]);
    expect(sawAddress).toBe(true);
  }, 60_000);

  it('100 X posts against a 30-per-15-min post-page budget: every post saved, no try spent waiting for the site', async () => {
    // HEAD: the adapter's "busy (rate limit)" error (code PLUGIN) used a try each: 27 saved, 73 left out, 219 failed tries.
    const w = world({ native: {}, site: { limit: 30, windowMs: 15 * 60_000, reserve: 3 } });
    w.add(100);
    await w.clock.until(() => w.count('saved') + w.count('left out') >= 100, 24 * 3.6e6, 5000);
    expect(w.count('saved')).toBe(100);
    expect(w.failedTries()).toBe(0);
    expect(w.site.stats.busy).toBeGreaterThan(0); // the site really did push back
    // The whole source waits for the window's end (logged with what the try was doing), no try used.
    expect(w.log.some((l) => /^pause .*busy \(rate limit\).*that site waits \d+ min.*\(getting the post page\)$/.test(l))).toBe(true);
  }, 120_000);

  it('a window that ends within 90 s is waited out in place (phase "site-wait"), not as a failure', async () => {
    const w = world({ native: {}, site: { limit: 4, windowMs: 60_000, reserve: 1 } });
    w.add(6);
    let sawWait = false;
    await w.clock.until(() => {
      if (w.runner.queue.state().running.some((r) => r.phase === 'site-wait')) sawWait = true;
      return w.count('saved') >= 6;
    }, 3.6e6, 1000);
    expect(w.count('saved')).toBe(6);
    expect(w.problems).toEqual([]);
    expect(sawWait).toBe(true);
  }, 60_000);

  it('an address that expires mid-download (HTTP 403) is asked for again in the same try', async () => {
    // HEAD: the 403 used a try (retrying:HTTP_403). Now: one log line, no failed try.
    const w = world({ native: { size: () => 2000 * MB, urlLifeMs: 10 * 60_000 } });
    w.add(1);
    await w.clock.until(() => w.count('saved') >= 1, 3 * 3.6e6, 5000);
    expect(w.count('saved')).toBe(1);
    expect(w.native.stats.expired).toBeGreaterThan(0);
    expect(w.problems).toEqual([]);
    expect(w.log.some((l) => /refused \(HTTP 403\)/.test(l))).toBe(true);
  }, 120_000);

  it('a slow but moving multi-GB transfer (100 KB/s, progress events 70 s apart) never trips the watchdog', async () => {
    const w = world({ native: { rateBps: 0.1 * MB, size: () => 300 * MB, eventEveryMs: 70_000 } });
    w.add(1);
    await w.clock.until(() => w.count('saved') >= 1, 2 * 3.6e6, 5000);
    expect(w.count('saved')).toBe(1);
    expect(w.problems).toEqual([]);
  }, 120_000);

  it('12 minutes of finishing (format check) after the last byte is the "finishing" phase, not a stall', async () => {
    const w = world({ native: { size: () => 200 * MB, finishingMs: 12 * 60_000 } });
    w.add(1);
    let sawFinishing = false;
    await w.clock.until(() => {
      if (w.runner.queue.state().running.some((r) => r.phase === 'finishing')) sawFinishing = true;
      return w.count('saved') >= 1;
    }, 3.6e6, 5000);
    expect(w.count('saved')).toBe(1);
    expect(w.problems).toEqual([]);
    expect(sawFinishing).toBe(true);
  }, 60_000);

  it('a Wi-Fi drop mid-file is retried from the last saved chunk, not from zero', async () => {
    // HEAD fetched X (1 connection) as one whole file: the drop's WATCHDOG retry restarted 1198 MB; chunks lose < 34 MB.
    const t0 = vclock().now();
    const w = world({ native: { size: () => 2000 * MB, outages: [[t0 + 10 * 60_000, t0 + 12.5 * 60_000]] } });
    w.add(1);
    await w.clock.until(() => w.count('saved') >= 1, 3 * 3.6e6, 5000);
    expect(w.count('saved')).toBe(1);
    expect(w.native.stats.restartedBytes).toBeLessThan(34 * MB);
    const wd = w.problems.find((p) => p.code === 'WATCHDOG');
    expect(wd?.outcome).toBe('retrying');
    // The problem says what the try was doing and how far it got.
    expect(wd?.detail.phase).toMatch(/^downloading [\d.]+ GB of ~[\d.]+ GB/);
    expect(wd?.detail['try.bytes']).toBeDefined();
  }, 120_000);
});

describe('screen off (the 441 change: the core starts posts while the app is in the background)', () => {
  it('a native start iOS holds back is given 5 min, then retried in rounds minutes apart: never left out at once', async () => {
    // HEAD: 3 tries of ~2 min each, then "left out" (20 posts: 60 failed tries, 20 left out in 1.4 h).
    const w = world({ hidden: true, native: { ranged: false, backgroundHoldMs: 10 * 3.6e6 } });
    w.add(1);
    await w.clock.until(() => w.problems.length >= 3, 3.6e6, 5000);
    const first = w.problems[0];
    expect(first?.code).toBe('WATCHDOG');
    expect(first?.message).toMatch(/app in the background/);
    expect(first?.detail['app.background']).toBe('yes');
    expect(first?.outcome).toBe('retrying');
    // The third try ends in a round wait ("waiting to retry"), not a give-up.
    expect(w.problems[2]?.outcome).toBe('retrying');
    expect(w.count('left out')).toBe(0);
    const saved = (w.store.v as { items: { id: string; retryAt?: number; rounds?: number }[] }).items[0];
    expect(saved?.rounds).toBe(1);
    expect(saved?.retryAt).toBeGreaterThan(w.clock.now());
    expect(w.log.some((l) => /waiting 5 min to retry \(round 2 of 5\)/.test(l))).toBe(true);
    expect(HIDDEN_WATCHDOG_MS).toBe(5 * 60_000);
  }, 60_000);

  it('with requests started in the background going through the in-app session, 20 posts are saved with the screen off', async () => {
    const w = world({ hidden: true, native: { size: () => 300 * MB, backgroundHoldMs: 0 } });
    w.add(20);
    await w.clock.until(() => w.count('saved') + w.count('left out') >= 20, 6 * 3.6e6, 5000);
    expect(w.count('saved')).toBe(20);
    expect(w.problems).toEqual([]);
  }, 120_000);

  it('a post waiting to retry keeps its round and its time across an app restart, then completes', async () => {
    const store = { v: null as unknown };
    const w = world({ hidden: true, store, native: { ranged: false, backgroundHoldMs: 10 * 3.6e6 } });
    w.add(1);
    await w.clock.until(() => w.problems.length >= 3, 3.6e6, 5000);
    const at = (store.v as { items: { retryAt?: number }[] }).items[0]?.retryAt ?? 0;
    expect(at).toBeGreaterThan(w.clock.now());
    // The app restarts (on screen, the native start no longer held): a new runner over the saved line.
    const w2 = world({ store: { v: JSON.parse(JSON.stringify(store.v)) as unknown }, native: { ranged: true } });
    await w2.clock.until(() => w2.native.stats.requests > 0, 2 * 3.6e6, 1000);
    expect(w2.clock.now()).toBeGreaterThanOrEqual(at); // not one request before its time
    await w2.clock.until(() => w2.native.stats.completed >= 1, 3.6e6, 5000);
    expect(w2.native.stats.completed).toBe(1);
    expect(w2.problems).toEqual([]);
  }, 120_000);
});

describe('pieces', () => {
  it('the stall check compares bytes, which move on a multi-GB file when the fraction barely does', () => {
    const a = nativeMoving({ active: true, done: 0, total: 1, fraction: 0.123456, bytes: 500_000_000 }, undefined, undefined, 0);
    const b = nativeMoving({ active: true, done: 0, total: 1, fraction: 0.123456, bytes: 500_100_000 }, a.mark, undefined, 1);
    expect(b.moving).toBe(true);
    const c = nativeMoving({ active: true, done: 0, total: 1, fraction: 0.123456, bytes: 500_100_000 }, b.mark, undefined, 2);
    expect(c.moving).toBe(false);
    // Without bytes (an older native side), the fraction is compared to 6 places, not 4.
    const d = nativeMoving({ active: true, done: 0, total: 1, fraction: 0.1234561 }, undefined, undefined, 0);
    expect(nativeMoving({ active: true, done: 0, total: 1, fraction: 0.1234571 }, d.mark, undefined, 1).moving).toBe(true);
  });

  it('the adapter\'s rate-limit error becomes a throttle with the site\'s own wait', () => {
    const busy = Object.assign(new Error('X is busy (rate limit): try again in 12 min'), { code: 'PLUGIN', reason: 'rate-limited', retryable: true, retryAfterMs: 700_000 });
    const t = asThrottle(busy);
    expect(t?.code).toBe('THROTTLED');
    expect(isThrottle(t)).toBe(true);
    expect(retryAfterOf(t)).toBe(700_000);
    expect(asThrottle(new Error('other'))).toBeNull();
  });

  it('passing failures (stall, rate limit, expired address, network) are retried in rounds; real refusals are not', () => {
    for (const code of ['WATCHDOG', 'THROTTLED', 'HTTP_403', 'HTTP_410', 'NETWORK', 'TIMEOUT']) expect(isPassing(new DlError('x', code))).toBe(true);
    for (const code of ['HTTP_404', 'HTTP_500', 'UNSUPPORTED', 'TOO_LARGE', 'HTML']) expect(isPassing(new DlError('x', code))).toBe(false);
  });

  it('the phase line says what a try is doing', () => {
    const t = 1_000_000;
    expect(phaseLine({ phase: 'download', bytes: 812.4e6, fraction: 0.2, samples: [[t - 10_000, 793.4e6], [t, 812.4e6]] } as never, t)).toMatch(/^downloading 812\.4 MB of ~4\.06 GB at 1\.9 MB\/s/);
    expect(phaseLine({ phase: 'download', bytes: 0, fraction: 0, samples: [] } as never, t)).toBe('downloading · no data yet');
    expect(phaseLine({ phase: 'site-wait', phaseUntil: t + 4 * 60_000, bytes: 0, fraction: 0, samples: [] } as never, t)).toMatch(/waiting for the site/);
  });

  it('the core runs gallery downloads with the app state and timers that run in the background', () => {
    const src = readFileSync(path.join(process.cwd(), 'src/core/downloads/core-runners.ts'), 'utf8');
    expect(src).toMatch(/hidden: \(\) => !t\.inForeground\(\),\s+timersRunHidden: true/);
  });

  it('native: requests started in the background use the in-app session; X-like 1-connection sites get chunks; status has bytes', () => {
    const shell = path.join(process.cwd(), 'ios/App/App/Native/Shell');
    const dl = readFileSync(path.join(shell, 'GalleryDownloader.swift'), 'utf8');
    const tasks = readFileSync(path.join(shell, 'GalleryDownloaderTasks.swift'), 'utf8');
    expect(dl).toContain('startOne(job, session: CoreTransferEvents.shared.inForeground ? session : (liveSession ?? session))');
    expect(dl).toContain("session === liveSession ? -1 - task.taskIdentifier : task.taskIdentifier");
    expect(dl).toContain('if GalleryDownloadFolder.isAVVideo(spec.name) {');
    expect(dl).not.toContain('budget >= 2');
    expect(dl).toContain('st.bytes = job.doneBytes + job.activeBytes');
    expect(tasks.match(/taskIdentifier/g)).toHaveLength(1); // only collectOrphans (background session); the rest use slot()
    expect(tasks).toContain('needed: reply.total + GalleryDownloadPlan.maxChunkBytes');
    const ranged = readFileSync(path.join(shell, 'GalleryRangedFile.swift'), 'utf8');
    expect(ranged).toContain('try? fm.removeItem(at: chunk)');
    for (const f of ['Core/NativeHostAPI+Transfers.swift', 'Shell/CorePluginGallery.swift']) {
      expect(readFileSync(path.join(process.cwd(), 'ios/App/App/Native', f), 'utf8')).toContain('"bytes": Double(st.bytes)');
    }
  });
});
