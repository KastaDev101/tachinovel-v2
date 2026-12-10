/**
 * ERO › Downloads queue (src/ui/media/download-queue.ts) and the enhance gate (src/ui/media/enhance-queue.ts):
 * strictly one download at a time, first in first out, no duplicates, kept across a reload (adopt), retries with a
 * watchdog, skip after 3 tries, stop; Download All never waits on Enhance; enhance only when charging and cool.
 * The native bridge (TachiNative) and the core (callCore) are fakes; no site is ever contacted.
 */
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
  videoCaps: vi.fn(() => Promise.resolve(({ upscale: true, enhance: true, maxFps: 120 }))),
  enhanceVideo: vi.fn(() => new Promise(() => undefined)), // never finishes: Download All must not care
  cancelEnhance: vi.fn(() => Promise.resolve(undefined)),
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
  if (method === 'media.sources') return [{ id: 's1' }];
  if (method === 'media.post') return { id: args?.postId, title: 'T', hasVideo: true, photos: [], videos: [{ ref: 'r1' }], groups: [] };
  if (method === 'media.video') return { url: 'https://cdn.example.test/v.mp4', type: 'mp4' };
  if (method === 'media.downloads') return [];
  if (method === 'media.prefs') return { enhanceTarget: '4k', enhanceFps: 60 };
  if (method === 'media.enhanceQueue') return [];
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

const { createDownloadQueue, DlError } = await import('../src/ui/media/download-queue.ts');
const { enhanceGate } = await import('../src/ui/media/enhance-queue.ts');
type Deps = Parameters<typeof createDownloadQueue>[0];
type Item = Parameters<Deps['run']>[0];
type Ctl = Parameters<Deps['run']>[1];

const post = (id: string) => ({ id, title: `Post ${id}`, hasVideo: true });
const item = (id: string) => ({ id, sourceId: 's1', post: post(id) });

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
  it('runs strictly one post at a time, first in first out', async () => {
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
    });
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
      if (it.id === 'bad') throw new DlError('the server answered HTTP 503', 'HTTP_503');
      return { skipped: 0 };
    });
    h.q.start();
    const bad = h.q.add(item('bad'));
    const good = h.q.add(item('good'));
    await expect(bad.done).rejects.toThrow('HTTP 503');
    await expect(good.done).resolves.toEqual({ skipped: 0 });
    expect(tries).toEqual({ bad: 3, good: 1 });
    expect(h.q.state().lastSkip?.reason).toContain('503');
    expect(h.discards).toEqual(['bad']);
    expect(h.log.filter((l) => l.startsWith('retry'))).toHaveLength(2);
    expect(h.log.some((l) => l.startsWith('skip bad'))).toBe(true);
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

  it('stop all empties the line and stops the current post', async () => {
    const h = harness(() => new Promise(() => undefined));
    h.q.start();
    const a = h.q.add(item('a'));
    const b = h.q.add(item('b'));
    await new Promise((r) => setTimeout(r, 5));
    h.q.stopAll();
    await expect(a.done).rejects.toThrow(/stopped|cancel/i);
    await expect(b.done).rejects.toThrow(/cancel/i);
    expect(h.aborts).toEqual(['a:stop']);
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
    });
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
    expect(order).toEqual(['a', 'a', 'd', 'c']);
  });

  it('a native cancel (a tile tapped stop) takes a waiting post out of the line', async () => {
    const h = harness(() => new Promise(() => undefined));
    h.q.start();
    h.q.add(item('a'));
    const b = h.q.add(item('b'));
    h.q.cancelledNatively('b');
    await expect(b.done).rejects.toThrow(/cancel/i);
    expect(h.q.has('b')).toBe(false);
    expect(h.q.has('a')).toBe(true);
  });

  it('reports busy while downloading, so enhance waits', async () => {
    const busy: boolean[] = [];
    const h = harness(() => Promise.resolve({ skipped: 0 }), { busy: (on) => void busy.push(on) });
    h.q.start();
    await h.q.add(item('a')).done;
    await h.q.idle();
    expect(busy[0]).toBe(true);
    expect(busy.at(-1)).toBe(false);
  });
});

describe('the app queue (native bridge faked)', () => {
  it('Download All never waits on Enhance: every post downloads while enhancing never finishes', async () => {
    const { downloadQueue, enqueueDownload } = await import('../src/ui/media/download-queue.ts');
    native.downloadFiles.mockImplementation((o: { id: string }) => Promise.resolve({ dir: `/d/${o.id}`, files: [{ name: 'v01.mp4', path: `/d/${o.id}/v01.mp4`, bytes: 100 }] }));
    downloadQueue.start();
    const runs = ['p1', 'p2', 'p3'].map((id) => enqueueDownload({ source: { id: 's1' }, post: post(id), id: `s1_${id}` }).done);
    await expect(Promise.all(runs)).resolves.toHaveLength(3);
    expect(native.downloadFiles).toHaveBeenCalledTimes(3);
    // Each post was recorded and handed to enhance (queued), but no download waited for enhanceVideo to finish.
    expect(core.mock.calls.filter(([m]) => m === 'media.downloadAdd')).toHaveLength(3);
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

describe('enhance gate', () => {
  const base = { when: 'charging' as const, charging: true, thermal: 'nominal' as const, lowPower: false, downloading: false, playing: false, hidden: false, user: false, hot: false };
  it('runs only while charging and cool by default', () => {
    expect(enhanceGate(base)).toBeNull();
    expect(enhanceGate({ ...base, charging: false })).toBe('charging');
    expect(enhanceGate({ ...base, charging: null })).toBe('charging');
    expect(enhanceGate({ ...base, thermal: 'fair' })).toBeNull(); // fair: runs, the native side slows down
    expect(enhanceGate({ ...base, thermal: 'serious' })).toBe('hot');
  });
  it('Always ignores the charger but not the heat', () => {
    expect(enhanceGate({ ...base, when: 'always', charging: false })).toBeNull();
    expect(enhanceGate({ ...base, when: 'always', charging: false, thermal: 'critical' })).toBe('hot');
  });
  it('a HOT answer waits until the phone is back to fair or better', () => {
    expect(enhanceGate({ ...base, hot: true, thermal: null })).toBe('hot');
    expect(enhanceGate({ ...base, hot: true, thermal: 'fair' })).toBeNull();
  });
  it('never alongside a download, a playing video or in the background', () => {
    expect(enhanceGate({ ...base, downloading: true })).toBe('download');
    expect(enhanceGate({ ...base, playing: true })).toBe('playing');
    expect(enhanceGate({ ...base, hidden: true })).toBe('background');
    expect(enhanceGate({ ...base, user: true })).toBe('user');
  });
});
