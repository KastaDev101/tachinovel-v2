/**
 * ERO › Downloads queue (src/ui/media/download-queue.ts): several posts at once (per-source caps taken in turn, a
 * throughput controller, 429 back-off), tap order within a source, no duplicates, kept across a reload (adopt),
 * retries with a watchdog, skip after 3 tries, stop; a simulated 300-post batch against one at a time; Download All
 * records and measures every post and re-encodes nothing (the offline Enhance feature was removed).
 * The native bridge (TachiNative) and the core (callCore) are fakes; no site is ever contacted.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (e: Record<string, unknown>) => void;
const listeners = new Map<string, Set<Listener>>();
const native = {
  downloadFiles: vi.fn(),
  cancelDownload: vi.fn(() => Promise.resolve(undefined)),
  deleteDownload: vi.fn(() => Promise.resolve(undefined)),
  downloadStatus: vi.fn(() => Promise.resolve(({ active: false, done: 0, total: 0, fraction: 0, files: [] }))),
  activeDownloads: vi.fn(() => Promise.resolve(({ ids: [] as string[] }))),
  videoInfo: vi.fn(() => Promise.resolve(({ width: 640, height: 360, duration: 10, fps: 30 }))),
  videoCaps: vi.fn(() => Promise.resolve(({ upscale: true, smooth: true, smoothOn: true, maxFps: 120 }))),
  addListener: vi.fn((event: string, fn: Listener) => {
    const set = listeners.get(event) ?? new Set<Listener>();
    set.add(fn);
    listeners.set(event, set);
    return Promise.resolve({
      remove: () => {
        set.delete(fn);
        return Promise.resolve();
      },
    });
  }),
};
function coreAnswer(method: string, args?: Record<string, unknown>): unknown {
  if (method === 'media.sources') return [{ id: 's1' }, { id: 's2' }];
  if (method === 'media.post') return { id: args?.postId, title: 'T', hasVideo: true, photos: [], videos: [{ ref: 'r1' }], groups: [] };
  if (method === 'media.video') return { url: 'https://cdn.example.test/v.mp4', type: 'mp4' };
  if (method === 'media.downloads') return [];
  if (method === 'media.prefs') return { hideAi: true, upscale: true };
  if (method === 'media.downloadPace') return args?.sourceId === 's2' ? { connections: 2, gapMs: 500 } : { connections: 6, gapMs: 100 };
  return undefined;
}
const core = vi.fn((method: string, args?: Record<string, unknown>): Promise<unknown> => Promise.resolve(coreAnswer(method, args)));

vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: native }));
vi.mock('../src/ui/capacitor-client.ts', () => ({ callCore: (m: string, a?: Record<string, unknown>) => core(m, a) }));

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

const { createDownloadQueue, DlError, LaneController, nativeMoving, FINISHING_MAX_MS } = await import('../src/ui/media/download-queue.ts');
type Deps = Parameters<typeof createDownloadQueue>[0];
type Item = Parameters<Deps['run']>[0];
type Ctl = Parameters<Deps['run']>[1];

const post = (id: string) => ({ id, title: `Post ${id}`, hasVideo: true });
const item = (id: string, sourceId = 's1', size?: number) => ({ id, sourceId, post: post(id), ...(size ? { size } : {}) });
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

interface Harness {
  q: ReturnType<typeof createDownloadQueue>;
  store: { v: { items: Item[]; paused: boolean } | null };
  log: string[];
  aborts: string[];
  discards: string[];
}

function harness(run: Deps['run'], extra: Partial<Deps> = {}, store: Harness['store'] = { v: null }): Harness {
  const log: string[] = [];
  const aborts: string[] = [];
  const discards: string[] = [];
  const q = createDownloadQueue({
    run,
    abort: (it, why) => {
      aborts.push(`${it.id}:${why}`);
      return Promise.resolve();
    },
    discard: (it) => {
      discards.push(it.id);
      return Promise.resolve();
    },
    load: () => store.v,
    save: (p) => {
      store.v = JSON.parse(JSON.stringify(p)) as Harness['store']['v'];
    },
    log: (kind, id, why) => void log.push(`${kind} ${id} ${why}`),
    backoffMs: [10, 10, 10],
    watchdogMs: 200,
    ...extra,
  });
  return { q, store, log, aborts, discards };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('download queue engine', () => {
  it('a source that takes one at a time downloads one post at a time, in tap order', async () => {
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    const h = harness(async (it) => {
      active++;
      peak = Math.max(peak, active);
      order.push(it.id);
      await new Promise((r) => setTimeout(r, 15));
      active--;
      return { skipped: 0 };
    }, { hostCap: () => 1 });
    h.q.start();
    for (const id of ['a', 'b', 'c', 'd']) h.q.add(item(id));
    await h.q.idle();
    expect(peak).toBe(1);
    expect(order).toEqual(['a', 'b', 'c', 'd']);
    expect(h.q.state().total).toBe(0);
  });

  it('never adds the same post twice', async () => {
    let calls = 0;
    const h = harness(async () => {
      calls++;
      await new Promise((r) => setTimeout(r, 10));
      return { skipped: 0 };
    });
    h.q.start();
    const first = h.q.add(item('a'));
    const again = h.q.add(item('a'));
    expect(first.status).toBe('added');
    expect(again.status).toBe('queued');
    await Promise.all([first.done, again.done]);
    expect(calls).toBe(1);
  });

  it('keeps the line across a reload and resumes it by itself', async () => {
    const store: Harness['store'] = { v: null };
    const gate = new Promise<void>(() => undefined); // the first page "dies" mid-download
    const first = harness(async () => {
      await gate;
      return { skipped: 0 };
    }, {}, store);
    first.q.start();
    first.q.add(item('a'));
    first.q.add(item('b'));
    await new Promise((r) => setTimeout(r, 5));
    expect(store.v?.items.map((x) => x.id)).toEqual(['a', 'b']);
    // A new page: the same saved line, a runner that works.
    const seen: string[] = [];
    const second = harness(async (it) => {
      await Promise.resolve();
      seen.push(it.id);
      return { skipped: 0 };
    }, {}, store);
    second.q.start();
    await second.q.idle();
    expect(seen).toEqual(['a', 'b']);
    expect(store.v?.items).toEqual([]);
    expect(second.log.some((l) => l.startsWith('adopt'))).toBe(true);
  });

  it('retries a failing post up to 3 times, then skips it with its reason and goes on', async () => {
    const tries: Record<string, number> = {};
    const h = harness(async (it) => {
      await Promise.resolve();
      tries[it.id] = (tries[it.id] ?? 0) + 1;
      if (it.id === 'bad') throw new DlError('the server answered HTTP 500', 'HTTP_500');
      return { skipped: 0 };
    });
    h.q.start();
    const bad = h.q.add(item('bad'));
    const good = h.q.add(item('good'));
    await expect(bad.done).rejects.toThrow('HTTP 500');
    await expect(good.done).resolves.toEqual({ skipped: 0 });
    expect(tries).toEqual({ bad: 3, good: 1 });
    expect(h.q.state().lastSkip?.reason).toContain('500');
    expect(h.discards).toEqual(['bad']);
    expect(h.log.filter((l) => l.startsWith('retry'))).toHaveLength(2);
    expect(h.log.some((l) => l.startsWith('skip bad'))).toBe(true);
  });

  it('a full iPhone (NO_SPACE) waits for free space without using up a try, never skipped (QA track 4)', async () => {
    let n = 0;
    const t = 1_000_000;
    const h = harness(
      async () => {
        await Promise.resolve();
        n++;
        throw new DlError('Waiting for free space on the iPhone', 'NO_SPACE');
      },
      { now: () => t },
    );
    h.q.start();
    h.q.add(item('x')).done.catch(() => undefined);
    await tick(60);
    expect(n).toBe(1);
    expect(h.discards).toEqual([]);
    expect(h.q.state().lastSkip ?? null).toBeNull();
    expect(h.log).toContain('pause x Waiting for free space on the iPhone');
    expect(h.store.v?.items.find((x) => x.id === 'x')?.tries).toBe(0);
    expect(h.q.state().waiting.find((x) => x.id === 'x')?.waitUntil).toBe(t + 10 * 60_000);
  });

  it('a fatal failure is skipped at once (no retries)', async () => {
    let n = 0;
    const h = harness(async () => {
      await Promise.resolve();
      n++;
      throw new DlError('Nothing to download in this post.', 'EMPTY', true);
    });
    h.q.start();
    await expect(h.q.add(item('x')).done).rejects.toThrow('Nothing');
    expect(n).toBe(1);
  });

  it('the watchdog stops a try with no progress and the retry goes on', async () => {
    let n = 0;
    const h = harness(async (_it, ctl: Ctl) => {
      n++;
      if (n === 1) return new Promise(() => undefined); // stuck forever, no progress
      ctl.progress(1);
      return { skipped: 0 };
    });
    h.q.start();
    await expect(h.q.add(item('a')).done).resolves.toEqual({ skipped: 0 });
    expect(n).toBe(2);
    expect(h.aborts).toEqual(['a:watchdog']);
    expect(h.log.some((l) => l.startsWith('watchdog a'))).toBe(true);
  });

  it('progress keeps the watchdog quiet', async () => {
    const h = harness(async (_it, ctl: Ctl) => {
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 60));
        ctl.progress(i / 8);
      }
      return { skipped: 0 };
    });
    h.q.start();
    await h.q.add(item('slow')).done;
    expect(h.aborts).toEqual([]);
  });

  it('stop all empties the line and stops every running post', async () => {
    const h = harness(() => new Promise(() => undefined));
    h.q.start();
    const runs = ['a', 'b', 'c', 'd', 'e'].map((id) => h.q.add(item(id)).done);
    await tick();
    expect(h.q.state().running.map((r) => r.item.id)).toEqual(['a', 'b', 'c']);
    h.q.stopAll();
    for (const r of runs) await expect(r).rejects.toThrow(/stopped|cancel/i);
    expect(h.aborts).toEqual(['a:stop', 'b:stop', 'c:stop']);
    await h.q.idle();
    expect(h.q.state().total).toBe(0);
  });

  it('remove, move to front, pause and resume', async () => {
    const order: string[] = [];
    let release: () => void = () => undefined;
    const h = harness(async (it) => {
      order.push(it.id);
      if (it.id === 'a' && order.length === 1) await new Promise<void>((r) => (release = r));
      return { skipped: 0 };
    }, { hostCap: () => 1 });
    h.q.start();
    for (const id of ['a', 'b', 'c', 'd']) h.q.add(item(id)).done.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 5));
    h.q.toFront('d'); // next after the running one
    h.q.remove('b');
    expect(h.q.state().waiting.map((x) => x.id)).toEqual(['d', 'c']);
    h.q.pause(); // stops the current try; it stays first
    expect(h.aborts).toEqual(['a:pause']);
    release();
    await h.q.idle();
    expect(h.q.state().waiting.map((x) => x.id)).toEqual(['a', 'd', 'c']);
    h.q.resume();
    await h.q.idle();
    expect(order).toEqual(['a', 'd', 'a', 'c']); // the moved post goes in the next free lane
  });

  it('a native cancel (a tile tapped stop) takes a waiting post out of the line', async () => {
    const h = harness(() => new Promise(() => undefined), { hostCap: () => 1 });
    h.q.start();
    h.q.add(item('a'));
    const b = h.q.add(item('b'));
    h.q.cancelledNatively('b');
    await expect(b.done).rejects.toThrow(/cancel/i);
    expect(h.q.has('b')).toBe(false);
    expect(h.q.has('a')).toBe(true);
  });

  it('reports busy while downloading', async () => {
    const busy: boolean[] = [];
    const h = harness(() => Promise.resolve({ skipped: 0 }), { busy: (on) => void busy.push(on) });
    h.q.start();
    await h.q.add(item('a')).done;
    await h.q.idle();
    expect(busy[0]).toBe(true);
    expect(busy.at(-1)).toBe(false);
  });
});

describe('parallel downloads', () => {
  it('takes sources in turn, so a long line from one site never holds up another', async () => {
    const started: string[] = [];
    const h = harness(async (it) => {
      started.push(it.id);
      await tick(20);
      return { skipped: 0 };
    }, { hostCap: () => 2, startLanes: 2, laneCap: () => 2 });
    for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']) h.q.add(item(id, 's1'));
    for (const id of ['b1', 'b2']) h.q.add(item(id, 's2'));
    h.q.start();
    await h.q.idle();
    // Two lanes: one post from each site first, not the first two taps of s1.
    expect(started.slice(0, 2).sort()).toEqual(['a1', 'b1']);
    expect(started.indexOf('b2')).toBeLessThan(started.indexOf('a4'));
    // Tap order within each site.
    expect(started.filter((x) => x.startsWith('a'))).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6']);
  });

  it("keeps each source within its own limit (its adapter's rate hint, read once)", async () => {
    const active: Record<string, number> = {};
    const peak: Record<string, number> = {};
    const asked: string[] = [];
    const h = harness(async (it) => {
      active[it.sourceId] = (active[it.sourceId] ?? 0) + 1;
      peak[it.sourceId] = Math.max(peak[it.sourceId] ?? 0, active[it.sourceId] ?? 0);
      await tick(15);
      active[it.sourceId] = (active[it.sourceId] ?? 1) - 1;
      return { skipped: 0 };
    }, {
      startLanes: 8,
      hostCap: (sourceId) => {
        asked.push(sourceId);
        return Promise.resolve(sourceId === 'slow' ? 1 : 3);
      },
    });
    h.q.start();
    for (let i = 0; i < 6; i++) h.q.add(item(`s${i}`, 'slow'));
    for (let i = 0; i < 9; i++) h.q.add(item(`f${i}`, 'fast'));
    await h.q.idle();
    expect(peak.slow).toBe(1);
    expect(peak.fast).toBe(3);
    expect(asked.sort()).toEqual(['fast', 'slow']);
  });

  it('a 429 halves that source and waits out Retry-After, while other sources go on', async () => {
    let throttledAt = 0;
    const starts: { id: string; at: number; active: number }[] = [];
    let s1Active = 0;
    const h = harness(async (it) => {
      if (it.id === 'a1' && !throttledAt) {
        await tick(2);
        throttledAt = Date.now();
        throw new DlError('v01.mp4: the server answered HTTP 429 (retry after 0.1 s)', 'HTTP_429');
      }
      if (it.sourceId === 's1') s1Active++;
      starts.push({ id: it.id, at: Date.now(), active: s1Active });
      await tick(30);
      if (it.sourceId === 's1') s1Active--;
      return { skipped: 0 };
    }, { hostCap: () => 4, startLanes: 8 });
    h.q.start();
    const all = [...['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'].map((id) => h.q.add(item(id, 's1')).done), ...['b1', 'b2', 'b3'].map((id) => h.q.add(item(id, 's2')).done)];
    await Promise.all(all);
    expect(h.log.some((l) => l.startsWith('pause a1') && /HTTP 429/.test(l))).toBe(true);
    const later = starts.filter((x) => x.id.startsWith('a') && x.at > throttledAt);
    expect(later.length).toBeGreaterThan(0);
    // Nothing new from s1 before Retry-After ran out, and then at most half the lanes (4 -> 2).
    expect(Math.min(...later.map((x) => x.at)) - throttledAt).toBeGreaterThanOrEqual(90);
    expect(Math.max(...later.map((x) => x.active))).toBeLessThanOrEqual(2);
    // The other site was never held up.
    expect(starts.filter((x) => x.id.startsWith('b'))).toHaveLength(3);
  });

  it('the throughput controller adds lanes while each one helps, stops at the plateau, and backs off', () => {
    // Throughput levels off at 5 lanes (each lane 2 MB/s, the pipe 10 MB/s).
    const rateAt = (n: number) => Math.min(n, 5) * 2e6;
    const c = new LaneController(3);
    const seen: number[] = [];
    for (let w = 0; w < 10; w++) seen.push(c.observe({ rate: rateAt(c.target), saturated: true, errors: 0, cap: 8 }));
    expect(seen.slice(0, 3)).toEqual([4, 5, 6]);
    expect(c.target).toBe(5); // 6 didn't help: back to 5 and stays
    expect(seen.slice(4)).toEqual([5, 5, 5, 5, 5, 5]);
    // Errors (a site throttling, failures) drop a lane.
    expect(c.observe({ rate: rateAt(5), saturated: true, errors: 2, cap: 8 })).toBe(4);
    // Throughput falling hard drops a lane too.
    const d = new LaneController(5);
    for (let w = 0; w < 3; w++) d.observe({ rate: rateAt(d.target), saturated: true, errors: 0, cap: 8 });
    const before = d.target;
    expect(d.observe({ rate: rateAt(before) * 0.5, saturated: true, errors: 0, cap: 8 })).toBe(before - 1);
    // The caps win: cellular 3, a hot phone 2.
    expect(new LaneController(3).observe({ rate: 1e6, saturated: true, errors: 0, cap: 2 })).toBe(2);
    // A line running dry says nothing about more lanes.
    expect(new LaneController(3).observe({ rate: 1e6, saturated: false, errors: 0, cap: 8 })).toBe(3);
  });

  it('keeps the line across a reload with several posts in flight, and resumes them all', async () => {
    const store: Harness['store'] = { v: null };
    const first = harness(() => new Promise(() => undefined), {}, store);
    first.q.start();
    for (const id of ['a', 'b', 'c', 'd', 'e']) first.q.add(item(id, 's1', 9e6));
    await tick();
    expect(first.q.state().running).toHaveLength(3);
    expect(store.v?.items.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(store.v?.items[0]).not.toHaveProperty('front');
    expect(store.v?.items[0]?.size).toBe(9e6);
    // The page reloads: a new queue from the same storage runs the same three again (the app adopts each).
    const runs: string[] = [];
    const second = harness(async (it) => {
      runs.push(it.id);
      await tick(5);
      return { skipped: 0 };
    }, {}, store);
    second.q.start();
    expect(second.log[0]).toMatch(/^adopt a resumed 5 queued/);
    expect(second.q.state().running.map((r) => r.item.id)).toEqual(['a', 'b', 'c']);
    await second.q.idle();
    expect(runs.slice(0, 3)).toEqual(['a', 'b', 'c']);
    expect(runs.sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(store.v?.items).toEqual([]);
  });

  it('a simulated 300-post batch finishes far sooner than one at a time', async () => {
    const result = await simulateBatch(8);
    const fixed3 = await simulateBatch(3);
    console.info(
      `[download sim] 300 posts, ${(result.bytes / 1e6).toFixed(0)} MB: one at a time ${result.sequential.toFixed(0)} s, ` +
        `fixed 3 at once ${fixed3.seconds.toFixed(0)} s, adaptive ${result.seconds.toFixed(0)} s (lanes up to ${result.lanes}, ` +
        `the ideal at the 12 MB/s pipe ${result.ideal.toFixed(0)} s)`,
    );
    expect(result.seconds).toBeLessThan(result.sequential / 3);
    expect(result.seconds).toBeLessThan(fixed3.seconds);
    expect(result.seconds).toBeLessThan(result.ideal * 1.35);
    expect(result.lanes).toBeGreaterThanOrEqual(5);
  }, 60_000);
});

/**
 * A 300-post batch in simulated time: three sites (two take 4 at once at 2.5 MB/s per download, one takes 1 at
 * 1 MB/s), a 12 MB/s line shared fairly, 0.5 s of setup per post (details, first byte), 30 large videos (150 MB)
 * among 270 small posts (8 MB). `cap` = the hard lane cap (8 = the adaptive controller, 3 = a fixed 3 at once).
 */
async function simulateBatch(cap: number): Promise<{ seconds: number; sequential: number; ideal: number; bytes: number; lanes: number }> {
  vi.useFakeTimers();
  const pipe = 12e6;
  const site = (i: number) => (i < 20 ? 'slow' : i % 2 ? 'a' : 'b');
  const perConn = (s: string) => (s === 'slow' ? 1e6 : 2.5e6);
  const sizeAt = (i: number) => (i % 10 === 5 ? 150e6 : 8e6);
  let t = 0;
  const active = new Map<string, { got: number; size: number; conn: number; from: number; ctl: Ctl; resolve: (r: { skipped: number }) => void }>();
  const sizes = new Map<string, number>();
  const h = harness(
    (it, ctl) =>
      new Promise((resolve) => {
        active.set(it.id, { got: 0, size: sizes.get(it.id) ?? 1, conn: perConn(it.sourceId), from: t + 0.5, ctl, resolve });
      }),
    { hostCap: (s) => (s === 'slow' ? 1 : 4), laneCap: () => cap, startLanes: 3, watchdogMs: 3_600_000 },
  );
  let bytes = 0;
  let sequential = 0;
  for (let i = 0; i < 300; i++) {
    const size = sizeAt(i);
    sizes.set(`p${i}`, size);
    bytes += size;
    sequential += 0.5 + size / perConn(site(i));
    h.q.add(item(`p${i}`, site(i), size)).done.catch(() => undefined);
  }
  h.q.start();
  const step = 0.25;
  let lanes = 0;
  while (h.q.state().total > 0 && t < 20_000) {
    // Fair share of the line, each download at most its own speed (water filling).
    const flowing = [...active.entries()].filter(([, a]) => t >= a.from).sort((x, y) => x[1].conn - y[1].conn);
    let left = pipe;
    flowing.forEach(([id, a], k) => {
      const r = Math.min(a.conn, left / (flowing.length - k));
      left -= r;
      a.got += r * step;
      a.ctl.progress(Math.min(1, a.got / a.size), a.got);
      if (a.got >= a.size) {
        active.delete(id);
        a.resolve({ skipped: 0 });
      }
    });
    await vi.advanceTimersByTimeAsync(step * 1000);
    t += step;
    lanes = Math.max(lanes, h.q.state().running.length);
  }
  vi.useRealTimers();
  return { seconds: t, sequential, ideal: bytes / pipe, bytes, lanes };
}

describe('the app queue (native bridge faked)', () => {
  it('Download All records and measures every post, and re-encodes nothing afterwards', async () => {
    const { downloadQueue, enqueueDownload } = await import('../src/ui/media/download-queue.ts');
    native.downloadFiles.mockImplementation((o: { id: string }) => Promise.resolve({ dir: `/d/${o.id}`, files: [{ name: 'v01.mp4', path: `/d/${o.id}/v01.mp4`, bytes: 100 }] }));
    downloadQueue.start();
    const runs = ['p1', 'p2', 'p3'].map((id) => enqueueDownload({ source: { id: 's1' }, post: post(id), id: `s1_${id}` }).done);
    await expect(Promise.all(runs)).resolves.toHaveLength(3);
    expect(native.downloadFiles).toHaveBeenCalledTimes(3);
    // Each post was recorded and its video measured (videoInfo -> media.downloadUpdate); nothing else runs on it.
    expect(core.mock.calls.filter(([m]) => m === 'media.downloadAdd')).toHaveLength(3);
    // Measuring runs beside the queue now (the lane is free at once): it still happens, a moment later.
    await vi.waitFor(() => expect(core.mock.calls.filter(([m]) => m === 'media.downloadUpdate')).toHaveLength(3));
    expect(native.videoInfo).toHaveBeenCalledTimes(3);
    expect(Object.keys(native)).not.toContain('enhanceVideo');
    expect(core.mock.calls.some(([m]) => /enhance/i.test(m))).toBe(false);
  });

  it('every post names its site with the site’s allowance (the native side shares it between the site’s posts)', async () => {
    const { downloadQueue, enqueueDownload } = await import('../src/ui/media/download-queue.ts');
    const sent: Record<string, unknown>[] = [];
    native.downloadFiles.mockImplementation((o: Record<string, unknown>) => {
      sent.push(o);
      return Promise.resolve({ dir: `/d/${String(o.id)}`, files: [{ name: 'v01.mp4', path: '/x', bytes: 1 }] });
    });
    downloadQueue.start();
    await Promise.all([enqueueDownload({ source: { id: 's1' }, post: post('a'), id: 's1_a' }).done, enqueueDownload({ source: { id: 's2' }, post: post('c'), id: 's2_c' }).done]);
    expect(sent.find((o) => o.id === 's1_a')).toMatchObject({ site: 'media:s1', connections: 6, gapMs: 100, parallel: 4 });
    expect(sent.find((o) => o.id === 's2_c')).toMatchObject({ site: 'media:s2', connections: 2, gapMs: 500, parallel: 2 });
    // Swift: the site's downloads together stay under its budget, counted request by request.
    const swift = readFileSync(path.join(process.cwd(), 'ios/App/App/Native/Shell/GalleryDownloader.swift'), 'utf8');
    expect(swift).toContain('while members.reduce(0, { $0 + $1.used }) < site.budget {');
    expect(swift).toContain('.min(by: { ($0.used, $0.order) < ($1.used, $1.order) })');
    expect(readFileSync(path.join(process.cwd(), 'ios/App/App/Native/Shell/CorePlugin.swift'), 'utf8')).toContain('call.getString("site")');
  });

  it('Retry All puts every left-out post back in line once (duplicates and posts already in line skipped), logged', async () => {
    const { downloadQueue, retryAllFailed } = await import('../src/ui/media/download-queue.ts');
    const { queueLog } = await import('../src/ui/media/queue-log.ts');
    const sent: string[] = [];
    native.downloadFiles.mockImplementation((o: Record<string, unknown>) => {
      sent.push(String(o.id));
      return Promise.resolve({ dir: `/d/${String(o.id)}`, files: [{ name: 'v01.mp4', path: '/x', bytes: 1 }] });
    });
    downloadQueue.start();
    const list = [item('s1_ra'), item('s1_rb'), item('s1_ra')].map((x) => ({ id: x.id, sourceId: x.sourceId, post: x.post }));
    const first = retryAllFailed(list);
    expect(first.added).toBe(2);
    // Tapped again while they are in line: nothing is added twice.
    const again = retryAllFailed(list);
    expect(again.added).toBe(0);
    expect(again.queued).toBe(2);
    await Promise.all(first.done);
    expect(sent.filter((id) => id === 's1_ra')).toHaveLength(1);
    expect(sent.filter((id) => id === 's1_rb')).toHaveLength(1);
    expect(queueLog().filter((l) => /Retry All/.test(l.why)).map((l) => l.id).sort()).toEqual(['s1_ra', 's1_rb']);
  });

  it('a download still running natively after a reload is adopted, not failed', async () => {
    const { downloadQueue, enqueueDownload } = await import('../src/ui/media/download-queue.ts');
    let call = 0;
    native.downloadFiles.mockImplementation(async (o: { id: string }) => {
      await Promise.resolve();
      call++;
      if (call === 1) throw Object.assign(new Error('BUSY'), { code: 'BUSY' });
      return { dir: `/d/${o.id}`, files: [{ name: 'v01.mp4', path: '/x', bytes: 1 }] };
    });
    let polls = 0;
    native.downloadStatus.mockImplementation(async () => {
      await Promise.resolve();
      polls++;
      return { active: polls < 2, done: 0, total: 1, fraction: 0.5, files: [] };
    });
    downloadQueue.start();
    await expect(enqueueDownload({ source: { id: 's1' }, post: post('busy'), id: 's1_busy' }).done).resolves.toEqual({ skipped: 0 });
    expect(call).toBe(2);
    expect(polls).toBeGreaterThanOrEqual(2);
  }, 15_000);
});

describe('watchdog second opinion while the native side checks the saved file (owner 2026-12-11)', () => {
  it('every file done and still active counts as moving (the rewrite/re-encode sends no progress), up to FINISHING_MAX_MS', () => {
    const st = { active: true, done: 1, total: 1, fraction: 1 };
    const first = nativeMoving(st, undefined, undefined, 0);
    expect(first).toMatchObject({ moving: true, finishing: true });
    // Same numbers a minute later: before this fix that was a stall (cancelled; after 3 tries deleted).
    expect(nativeMoving(st, first.mark, 0, 60_000).moving).toBe(true);
    expect(nativeMoving(st, first.mark, 0, 30 * 60_000).moving).toBe(true);
    expect(nativeMoving(st, first.mark, 0, FINISHING_MAX_MS + 1).moving).toBe(false);
  });

  it('mid-download: moving only when the numbers changed; inactive is never moving', () => {
    const a = nativeMoving({ active: true, done: 0, total: 1, fraction: 0.4 }, undefined, undefined, 0);
    expect(a.moving).toBe(true);
    expect(nativeMoving({ active: true, done: 0, total: 1, fraction: 0.4 }, a.mark, undefined, 1).moving).toBe(false);
    expect(nativeMoving({ active: true, done: 0, total: 1, fraction: 0.41 }, a.mark, undefined, 1).moving).toBe(true);
    expect(nativeMoving({ active: false, done: 1, total: 1, fraction: 1 }, a.mark, undefined, 1).moving).toBe(false);
  });

  it('a long checking phase with the moving second opinion is not cancelled by the watchdog', async () => {
    let checking = true;
    const h = harness(async (_it, ctl: Ctl) => {
      ctl.progress(1); // the last byte arrived
      await new Promise((r) => setTimeout(r, 900)); // then ~4 watchdog periods of silence while the file is checked
      checking = false;
      return { skipped: 0 };
    }, { moving: () => Promise.resolve(checking) });
    h.q.start();
    await expect(h.q.add(item('big')).done).resolves.toEqual({ skipped: 0 });
    expect(h.aborts).toEqual([]);
  });
});
