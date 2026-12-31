/**
 * Save Videos at 60 fps (src/core/media/fps60.ts), the core's queue, on synthetic downloads only (no site, no phone):
 * - the line is kept in its file across restarts and runs one job at a time, never while the post is downloading;
 * - RECHECK: a real 50+ fps copy at the same size (an HLS version, or a plain file the native header read says is 60)
 *   is downloaded again beside the old file and swapped in only once it measures right; otherwise the phone makes one;
 * - a re-download that measures worse or fails never replaces the old file;
 * - native refusals: NOT_CHARGING / HOT / PAUSED / BUSY wait and retry, ALREADY is done, UNSUPPORTED stops everything
 *   once, HDR / FAILED end with a Download Problems record;
 * - the setting off queues nothing; app builds without the native members degrade to "needs the next app build".
 */
import { describe, expect, it } from 'vitest';
import type { DownloadEntry } from '../src/core/media/service.ts';
import type { MediaStream } from '../src/core/media/contract.ts';
import type { NativeFilesRequest, NativeFilesResult, ProblemNote } from '../src/core/media/download-runner.ts';
import type { Fps60Made, Fps60Native, VideoFacts } from '../src/core/downloads/transfers.ts';
import { createFps60Native } from '../src/core/downloads/transfers.ts';
import type { NativeTransfers } from '../src/core/native-api.ts';
import {
  createFps60Queue,
  FPS60_FILE,
  fps60Folder,
  isRealUpgrade,
  NEEDS_BUILD,
  pickHlsRung,
  slowVideos,
  tempIdFor,
  UNSUPPORTED_DEFAULT,
  videoIndexOf,
  WAIT_RETRY_MS,
  type Fps60Deps,
} from '../src/core/media/fps60.ts';
import type { HlsRung } from '../src/core/media/variants.ts';

const flush = async (n = 30): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

/** Timers on a clock the test moves. */
function clock() {
  let now = 1_000_000;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    now: () => now,
    timers: {
      set: (ms: number, fn: () => void): unknown => {
        const id = ++seq;
        due.set(id, { at: now + ms, fn });
        return id;
      },
      clear: (id: unknown): void => void due.delete(id as number),
    },
    async advance(ms: number): Promise<void> {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
        await flush(5);
      }
      await flush();
    },
  };
}

type Facts = VideoFacts & { bytes?: number };

interface World {
  downloads: DownloadEntry[];
  /** What the native measure reads per "folder/name". */
  disk: Map<string, Facts>;
  stream: MediaStream;
  remote: VideoFacts | null;
  /** The convert answer (a refusal code throws). */
  convert: (id: string, name: string) => Promise<Fps60Made>;
  converts: string[];
  filesAsked: NativeFilesRequest[];
  /** What a re-download saves (null = it fails). */
  fetched: Facts | null;
  problems: ProblemNote[];
  logs: string[];
  updates: Record<string, unknown>[];
  downloading: Set<string>;
  wifiBlocked: boolean;
  prefsOn: boolean;
  store: Map<string, string>;
  native: Fps60Native | null;
  busy: boolean[];
}

const refusal = (code: string, message = code): Error => Object.assign(new Error(message), { code });

function world(over: Partial<World> = {}): World {
  const w: World = {
    downloads: [
      { sourceId: 's1', post: { id: 'p1', title: 'Post one', hasVideo: true }, at: 1, id: 's1_p1', files: [{ name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, fps: 30 }] },
    ],
    disk: new Map([['s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 30 }]]),
    stream: { url: 'https://cdn.example.test/p1/master.m3u8', type: 'hls', variants: [] },
    remote: null,
    convert: (id, name) => {
      w.disk.set(`${id}/${name}`, { width: 1920, height: 1080, fps: 60 });
      return Promise.resolve({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 222, seconds: 9 });
    },
    converts: [],
    filesAsked: [],
    fetched: { width: 1920, height: 1080, fps: 60, bytes: 333 },
    problems: [],
    logs: [],
    updates: [],
    downloading: new Set(),
    wifiBlocked: false,
    prefsOn: true,
    store: new Map(),
    native: null,
    busy: [],
    ...over,
  };
  return w;
}

function nativeOf(w: World, caps: { supported: boolean; why?: string } = { supported: true }): Fps60Native {
  return {
    caps: () => Promise.resolve(caps),
    convert: (id, name) => {
      w.converts.push(`${id}/${name}`);
      return w.convert(id, name);
    },
    progress: () => Promise.resolve({ id: 's1_p1', name: 'v01.mp4', done: 0.5 }),
    cancel: () => Promise.resolve({ cancelled: true }),
    remoteInfo: (url) => Promise.resolve(url.endsWith('.mp4') ? w.remote : null),
  };
}

function queueFor(w: World, c = clock(), opts: { native?: Fps60Native | null } = {}) {
  const native = opts.native === undefined ? (w.native ?? nativeOf(w)) : opts.native;
  const deps: Fps60Deps = {
    call: async <T>(method: string, args?: Record<string, unknown>): Promise<T> => {
      await Promise.resolve();
      const a = args ?? {};
      if (method === 'media.downloads') return structuredClone(w.downloads) as T;
      if (method === 'media.prefs') return { saveAt60: w.prefsOn } as T;
      if (method === 'media.post') return { id: 'p1', title: 'Post one', hasVideo: true, photos: [], groups: [], videos: [{ ref: 'r1' }] } as T;
      if (method === 'media.video') return structuredClone(w.stream) as T;
      if (method === 'media.downloadPace') return { connections: 2, gapMs: 0 } as T;
      if (method === 'media.downloadUpdate') {
        w.updates.push(a);
        const f = w.downloads.find((x) => x.id === a.id)?.files.find((x) => x.name === a.name);
        if (f) {
          for (const k of ['width', 'height', 'fps', 'bytes'] as const) if (typeof a[k] === 'number') f[k] = a[k];
          if (a.made60 === true) f.made60 = true;
          if (a.made60 === false) delete f.made60;
        }
        return { updated: !!f } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    native,
    transfers: {
      files: async (req: NativeFilesRequest): Promise<NativeFilesResult> => {
        await Promise.resolve();
        w.filesAsked.push(req);
        if (!w.fetched) throw refusal('HTTP_404', 'gone');
        for (const f of req.files) w.disk.set(`${req.id}/${f.name}`, { ...w.fetched });
        return { dir: `/x/${req.id}`, files: req.files.map((f) => ({ name: f.name, path: `/x/${req.id}/${f.name}`, bytes: w.fetched?.bytes ?? 1 })) };
      },
      cancel: () => Promise.resolve(true),
      videoInfo: (id, name) => Promise.resolve(w.disk.get(`${id}/${name}`) ?? null),
      active: () => Promise.resolve([]),
    },
    folder: {
      replace: (tempId, id, name, keepOld) => {
        const f = w.disk.get(`${tempId}/${name}`);
        if (!f) throw new Error('missing');
        const old = w.disk.get(`${id}/${name}`);
        if (keepOld && old) w.disk.set(`${id}/.${name}.f60old`, old);
        w.disk.set(`${id}/${name}`, f);
        w.disk.delete(`${tempId}/${name}`);
      },
      dropOld: (id, name) => void w.disk.delete(`${id}/.${name}.f60old`),
      restoreOld: (id, name) => {
        const aside = w.disk.get(`${id}/.${name}.f60old`);
        if (!aside) return;
        w.disk.set(`${id}/${name}`, aside);
        w.disk.delete(`${id}/.${name}.f60old`);
      },
      removeFolder: (id) => {
        for (const k of [...w.disk.keys()]) if (k.startsWith(`${id}/`)) w.disk.delete(k);
      },
      folders: () => [...new Set([...w.disk.keys()].map((k) => k.split('/')[0] as string))],
      recover: (id, name) => {
        const aside = w.disk.get(`${id}/.${name}.f60old`);
        if (!aside) return;
        if (!w.disk.has(`${id}/${name}`)) w.disk.set(`${id}/${name}`, aside);
        w.disk.delete(`${id}/.${name}.f60old`);
      },
    },
    store: {
      read: () => Promise.resolve(w.store.get(FPS60_FILE) ?? null),
      write: (text) => {
        w.store.set(FPS60_FILE, text);
        return Promise.resolve();
      },
    },
    timers: c.timers,
    now: c.now,
    downloading: (id) => w.downloading.has(id),
    wifiBlocked: () => w.wifiBlocked,
    cellularOk: () => false,
    problem: (p) => w.problems.push(p),
    log: (_l, m) => w.logs.push(m),
    changed: () => undefined,
    measured: () => undefined,
    busy: (on) => w.busy.push(on),
    moved: () => undefined,
  };
  return { q: createFps60Queue(deps), c };
}

const rung = (h: number, fps: number, extra: Partial<HlsRung> = {}): HlsRung => ({ url: `https://cdn.example.test/p1/r${h}_${fps}.m3u8`, width: Math.round((h * 16) / 9), height: h, bandwidth: h * 1000 + fps, fps, ...extra });
const file = (w: World) => w.downloads[0]?.files[0];

describe('helpers', () => {
  it('names: the video index from the runner’s names, side folders the native side accepts', () => {
    expect(videoIndexOf('v01.mp4')).toBe(0);
    expect(videoIndexOf('v12.mov')).toBe(11);
    expect(videoIndexOf('p001.jpg')).toBeNull();
    expect(tempIdFor('s1_p1')).toBe('f60-s1_p1');
    const long = tempIdFor('x'.repeat(100));
    expect(long.length).toBeLessThanOrEqual(100);
    expect(long).toMatch(/^f60-x+-[0-9a-z]+$/);
  });

  it('the Downloads button counts only measured videos under 50 fps', () => {
    const list = [
      { id: 'a', files: [{ name: 'v01.mp4', kind: 'video' as const, bytes: 1, fps: 30 }, { name: 'v02.mp4', kind: 'video' as const, bytes: 1, fps: 60 }, { name: 'p001.jpg', kind: 'photo' as const, bytes: 1 }] },
      { id: 'b', files: [{ name: 'v01.mp4', kind: 'video' as const, bytes: 1 }] },
      { id: 'c', files: [{ name: 'v01.mp4', kind: 'video' as const, bytes: 1, fps: 48 }, { name: 'v02.mp4', kind: 'video' as const, bytes: 1, fps: 50 }] },
    ];
    expect(slowVideos(list)).toEqual([
      { id: 'a', name: 'v01.mp4' },
      { id: 'c', name: 'v01.mp4' },
    ]);
  });

  it('an HLS pick needs 50+ fps at the saved size or more; a bigger 30 fps top sends the pick’s own playlist', () => {
    const saved = { width: 1920, height: 1080 };
    expect(pickHlsRung({ url: 'M', variants: [rung(1080, 30), rung(720, 60)] }, saved)).toBeNull(); // 60 only smaller
    expect(pickHlsRung({ url: 'M', variants: [rung(1080, 30), rung(1080, 60)] }, saved)).toMatchObject({ url: 'M', rung: { fps: 60, height: 1080 } }); // top = pick: the master
    const r = pickHlsRung({ url: 'M', variants: [rung(1440, 30), rung(1080, 60)] }, saved);
    expect(r?.url).toBe('https://cdn.example.test/p1/r1080_60.m3u8');
    expect(pickHlsRung({ url: 'M', variants: [rung(1440, 30), rung(1080, 60, { separateAudio: true })] }, saved)).toBeNull(); // would be silent
    expect(pickHlsRung({ url: 'M', variants: [rung(1080, 60, { codecs: 'vp09.00.40.08' })] }, saved)).toBeNull(); // can't save VP9
    expect(isRealUpgrade({ width: 1920, height: 1080, fps: 59.94 }, saved)).toBe(true);
    expect(isRealUpgrade({ width: 1280, height: 720, fps: 60 }, saved)).toBe(false);
    expect(isRealUpgrade({ width: 1920, height: 1080, fps: 30 }, saved)).toBe(false);
    expect(isRealUpgrade(null, saved)).toBe(false);
  });
});

describe('the queue', () => {
  it('keeps its line across restarts, runs one job at a time, and waits while the post is downloading', async () => {
    const w = world();
    w.downloads.push({ sourceId: 's1', post: { id: 'p2', title: 'Post two', hasVideo: true }, at: 2, id: 's1_p2', files: [{ name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, fps: 25 }] });
    w.disk.set('s1_p2/v01.mp4', { width: 1920, height: 1080, fps: 25 });
    let release: (() => void) | null = null;
    let inFlight = 0;
    let most = 0;
    w.convert = (id, name) => {
      inFlight++;
      most = Math.max(most, inFlight);
      return new Promise((resolve) => {
        release = () => {
          inFlight--;
          w.disk.set(`${id}/${name}`, { width: 1920, height: 1080, fps: 60 });
          resolve({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 5 });
        };
      });
    };
    w.downloading.add('s1_p1');
    const { q } = queueFor(w);
    const r = await q.add([{ id: 's1_p1', name: 'v01.mp4' }, { id: 's1_p2', name: 'v01.mp4' }, { id: 's1_p1', name: 'v01.mp4' }], false);
    expect(r.queued).toBe(2);
    await flush();
    // p1 is downloading: p2 goes first; only one at a time.
    expect(w.converts).toEqual(['s1_p2/v01.mp4']);
    const saved = JSON.parse(w.store.get(FPS60_FILE) ?? '{}') as { jobs: { id: string }[] };
    expect(saved.jobs.map((j) => j.id)).toEqual(['s1_p1', 's1_p2']);

    // A restart: the line comes back from the file.
    const again = queueFor(w, clock(), { native: { ...nativeOf(w), convert: () => new Promise<Fps60Made>(() => undefined) } }).q;
    expect((await again.status()).waiting).toBe(2);

    (release as unknown as () => void)();
    await flush();
    expect(most).toBe(1);
    expect(file({ ...w, downloads: [w.downloads[1] as DownloadEntry] })).toMatchObject({ fps: 60, made60: true });
    expect(w.converts).toEqual(['s1_p2/v01.mp4']); // p1 still downloading
    w.downloading.delete('s1_p1');
    q.poke();
    await flush();
    expect(w.converts).toEqual(['s1_p2/v01.mp4', 's1_p1/v01.mp4']);
    (release as unknown as () => void)();
    await flush();
    expect(await q.status()).toMatchObject({ waiting: 0, done: 2, failed: 0 });
    expect(w.busy).toContain(true);
    expect(w.busy.at(-1)).toBe(false);
  });

  it('recheck: an HLS version at the same size with 60 fps is downloaded again and swapped in (no copy made)', async () => {
    const w = world({ stream: { url: 'https://cdn.example.test/p1/master.m3u8', type: 'hls', variants: [rung(1080, 30), rung(1080, 60)] } });
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    expect(w.converts).toEqual([]);
    expect(w.filesAsked).toHaveLength(1);
    expect(w.filesAsked[0]).toMatchObject({ id: 'f60-s1_p1', files: [{ url: 'https://cdn.example.test/p1/master.m3u8', name: 'v01.mp4', hls: true }], cellular: false });
    expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 60 });
    expect([...w.disk.keys()].some((k) => k.startsWith('f60-'))).toBe(false);
    expect(file(w)).toMatchObject({ fps: 60, bytes: 333 });
    expect(file(w)?.made60).toBeUndefined();
    expect(w.updates.at(-1)).toMatchObject({ id: 's1_p1', name: 'v01.mp4', fps: 60, made60: false });
  });

  it('recheck: a plain file the native header read says is 60 fps is downloaded again', async () => {
    const w = world({ stream: { url: 'https://cdn.example.test/p1/v.mp4', type: 'mp4', retag: true }, remote: { width: 1920, height: 1080, fps: 60 } });
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    expect(w.converts).toEqual([]);
    expect(w.filesAsked[0]?.files[0]).toMatchObject({ url: 'https://cdn.example.test/p1/v.mp4', retag: true });
    expect(file(w)).toMatchObject({ fps: 60 });
  });

  it('no better copy at the source (30 fps file, or a 60 fps one only smaller): the phone makes one', async () => {
    for (const over of [{ stream: { url: 'https://cdn.example.test/p1/v.mp4', type: 'mp4' as const }, remote: { width: 1920, height: 1080, fps: 30 } }, { stream: { url: 'M', type: 'hls' as const, variants: [rung(1080, 30), rung(720, 60)] } }]) {
      const w = world(over);
      const { q } = queueFor(w);
      await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
      await flush();
      expect(w.filesAsked).toHaveLength(0);
      expect(w.converts).toEqual(['s1_p1/v01.mp4']);
      expect(file(w)).toMatchObject({ fps: 60, made60: true, bytes: 222 });
      expect(w.updates.at(-1)).toMatchObject({ made60: true });
    }
  });

  it('never replaces the old file when the new one measures worse or the re-download fails; then makes one instead', async () => {
    for (const fetched of [{ width: 1920, height: 1080, fps: 30, bytes: 9 }, { width: 1280, height: 720, fps: 60, bytes: 9 }, null]) {
      const w = world({ stream: { url: 'https://cdn.example.test/p1/master.m3u8', type: 'hls', variants: [rung(1080, 60)] }, fetched });
      let replaced = 0;
      w.convert = () => {
        // The old file is still the original when the phone starts making its copy.
        replaced = w.disk.get('s1_p1/v01.mp4')?.fps ?? -1;
        return Promise.reject(refusal('FAILED', 'the encoder stopped'));
      };
      const { q } = queueFor(w);
      await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
      await flush();
      expect(w.filesAsked).toHaveLength(1);
      expect(replaced).toBe(30);
      expect(w.disk.get('s1_p1/v01.mp4')).toEqual({ width: 1920, height: 1080, fps: 30 });
      expect([...w.disk.keys()].some((k) => k.startsWith('f60-'))).toBe(false);
      expect(file(w)).toMatchObject({ fps: 30, bytes: 100 });
    }
  });

  it('NOT_CHARGING / HOT / PAUSED / BUSY: the job waits and is tried again; a power change tries at once', async () => {
    for (const [code, wait] of [['NOT_CHARGING', 'charger'], ['HOT', 'heat'], ['PAUSED', 'paused'], ['BUSY', 'busy']] as const) {
      const w = world();
      let refuse = true;
      const plain = w.convert;
      w.convert = (id, name) => (refuse ? Promise.reject(refusal(code)) : plain(id, name));
      const { q, c } = queueFor(w);
      await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
      await flush();
      expect(await q.status()).toMatchObject({ waiting: 1, wait, done: 0 });
      expect(w.problems).toEqual([]);
      // Still refused at the next look (3 min later): the source is not checked again (one check a day).
      await c.advance(WAIT_RETRY_MS);
      expect(w.converts).toHaveLength(2);
      refuse = false;
      q.poke();
      await flush();
      expect(w.converts).toHaveLength(3);
      expect(await q.status()).toMatchObject({ waiting: 0, done: 1 });
      expect(file(w)).toMatchObject({ fps: 60, made60: true });
    }
  });

  it('PAUSED says why: unplugged waits for the charger, hot for the phone to cool', async () => {
    for (const [reason, wait] of [['unplugged', 'charger'], ['hot', 'heat'], ['background', 'paused'], ['crashed', 'crashed']] as const) {
      const w = world();
      w.convert = () => Promise.reject(Object.assign(refusal('PAUSED'), { detail: { reason } }));
      const { q } = queueFor(w);
      await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
      await flush();
      expect(await q.status()).toMatchObject({ waiting: 1, wait });
    }
  });

  it('while the phone makes the copy nothing keeps the app running (it holds off screen); the check before it does', async () => {
    const w = world();
    let during: boolean | undefined;
    const plain = w.convert;
    w.convert = (id, name) => {
      during = w.busy.at(-1);
      return plain(id, name);
    };
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    expect(w.busy[0]).toBe(true);
    expect(during).toBe(false);
    expect(await q.status()).toMatchObject({ done: 1 });
  });

  it('a swap cut off by the app ending: the old file is put back at the next start, the side folder goes', async () => {
    const w = world();
    // Killed between the two moves: the old file is aside, the new one still in the side folder, the job still in line.
    w.disk.delete('s1_p1/v01.mp4');
    w.disk.set('s1_p1/.v01.mp4.f60old', { width: 1920, height: 1080, fps: 30 });
    w.disk.set('f60-s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 60 });
    w.store.set(FPS60_FILE, JSON.stringify({ schemaVersion: 1, jobs: [{ id: 's1_p1', name: 'v01.mp4', added: 1, wait: 'charger', retryAt: Number.MAX_SAFE_INTEGER }], done: 0, failed: 0 }));
    const { q } = queueFor(w);
    expect((await q.status()).waiting).toBe(1);
    expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 30 });
    expect([...w.disk.keys()].filter((k) => k.startsWith('f60-') || k.includes('f60old'))).toEqual([]);
  });

  it('ALREADY = done (measured again); HDR and FAILED end with a Download Problems record', async () => {
    const a = world();
    a.convert = () => {
      a.disk.set('s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 60 });
      return Promise.reject(refusal('ALREADY'));
    };
    const qa = queueFor(a).q;
    await qa.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    expect(await qa.status()).toMatchObject({ done: 1, failed: 0 });
    expect(file(a)).toMatchObject({ fps: 60 });

    for (const [code, message] of [['HDR', 'HDR videos can’t be made 60 fps on this iPhone.'], ['FAILED', 'the encoder stopped']] as const) {
      const w = world();
      w.convert = () => Promise.reject(refusal(code, code === 'HDR' ? 'HDR' : 'the encoder stopped'));
      const { q } = queueFor(w);
      await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
      await flush();
      expect(await q.status()).toMatchObject({ waiting: 0, done: 0, failed: 1 });
      expect(w.problems).toHaveLength(1);
      expect(w.problems[0]).toMatchObject({ id: 's1_p1', sourceId: 's1', postId: 'p1', title: 'Post one', code, message, outcome: 'fps60', detail: { 'page.step': '60 fps copy', file: 'v01.mp4' } });
      expect(file(w)).toMatchObject({ fps: 30 });
    }
  });

  it('UNSUPPORTED stops every job once and says why; caps saying unsupported does the same at start', async () => {
    const w = world();
    w.downloads.push({ sourceId: 's1', post: { id: 'p2', title: 'Post two', hasVideo: true }, at: 2, id: 's1_p2', files: [{ name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, fps: 25 }] });
    w.convert = () => Promise.reject(refusal('UNSUPPORTED'));
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }, { id: 's1_p2', name: 'v01.mp4' }], false);
    await flush();
    expect(w.converts).toHaveLength(1);
    expect(await q.status()).toMatchObject({ supported: false, available: true, waiting: 0, why: UNSUPPORTED_DEFAULT });
    expect(w.logs.filter((l) => l.includes('can’t make 60 fps copies'))).toHaveLength(1);
    await expect(q.add([{ id: 's1_p1', name: 'v01.mp4' }], false)).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    const w2 = world();
    const q2 = queueFor(w2, clock(), { native: nativeOf(w2, { supported: false, why: 'needs iOS 26' }) }).q;
    expect(await q2.status()).toMatchObject({ supported: false, why: 'needs iOS 26' });
  });

  it('the setting off: a new measured download gets no job; turning it off drops waiting automatic jobs only', async () => {
    const w = world({ prefsOn: false });
    const { q } = queueFor(w);
    expect((await q.add([{ id: 's1_p1', name: 'v01.mp4' }], true)).queued).toBe(0);
    await flush();
    expect(w.converts).toEqual([]);

    const on = world();
    on.convert = () => Promise.reject(refusal('NOT_CHARGING'));
    on.downloads.push({ sourceId: 's1', post: { id: 'p2', title: 'Post two', hasVideo: true }, at: 2, id: 's1_p2', files: [{ name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, fps: 40 }] });
    const q2 = queueFor(on).q;
    // Automatic: only 31 fps or less; a tap: anything under 50.
    expect((await q2.add([{ id: 's1_p2', name: 'v01.mp4' }], true)).queued).toBe(0);
    expect((await q2.add([{ id: 's1_p1', name: 'v01.mp4' }], true)).queued).toBe(1);
    expect((await q2.add([{ id: 's1_p2', name: 'v01.mp4' }], false)).queued).toBe(1);
    await flush();
    await q2.setting(false);
    expect(q2.jobs().map((j) => j.id)).toEqual(['s1_p2']);
  });

  it('a removed download’s jobs go', async () => {
    const w = world();
    w.convert = () => Promise.reject(refusal('NOT_CHARGING'));
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    await q.removed('s1_p1');
    expect(q.jobs()).toEqual([]);
  });

  it('Wi-Fi only on cellular: the re-download check waits for Wi-Fi', async () => {
    const w = world({ wifiBlocked: true, stream: { url: 'M', type: 'hls', variants: [rung(1080, 60)] } });
    const { q } = queueFor(w);
    await q.add([{ id: 's1_p1', name: 'v01.mp4' }], false);
    await flush();
    expect(w.filesAsked).toEqual([]);
    expect(w.converts).toEqual([]);
    expect(await q.status()).toMatchObject({ waiting: 1, wait: 'wifi' });
    w.wifiBlocked = false;
    q.poke();
    await flush();
    expect(w.filesAsked).toHaveLength(1);
  });
});

describe('older app builds (no native 60 fps members)', () => {
  it('the wrapper is null when fps60Convert is missing, and the queue says it needs the next build', async () => {
    const base = { videoInfo: () => undefined } as unknown as NativeTransfers;
    expect(createFps60Native(base)).toBeNull();
    expect(createFps60Native(null)).toBeNull();
    const w = world();
    const { q } = queueFor(w, clock(), { native: null });
    expect(await q.status()).toMatchObject({ available: false, supported: false, why: NEEDS_BUILD });
    await expect(q.add([{ id: 's1_p1', name: 'v01.mp4' }], false)).rejects.toMatchObject({ code: 'UNSUPPORTED', message: NEEDS_BUILD });
  });

  it('the wrapper speaks the contract: JSON answers, error JSON codes, remoteVideoInfo optional', async () => {
    const calls: string[] = [];
    const t = {
      fps60Caps: (cb: (e: string | null, r: string | null) => void) => cb(null, '{"supported":true}'),
      fps60Convert: (id: string, name: string, cb: (e: string | null, r: string | null) => void) => {
        calls.push(`${id}/${name}`);
        if (name === 'bad.mp4') cb(JSON.stringify({ message: 'Plug in', code: 'NOT_CHARGING' }), null);
        else cb(null, JSON.stringify({ ok: true, fps: 60, width: 10, height: 10, bytes: 3, seconds: 1 }));
      },
      fps60Progress: (cb: (e: string | null, r: string | null) => void) => cb(null, '{}'),
      fps60Cancel: (cb: (e: string | null, r: string | null) => void) => cb(null, '{"cancelled":false}'),
    } as unknown as NativeTransfers;
    const n = createFps60Native(t);
    expect(n).not.toBeNull();
    expect(await n?.caps()).toEqual({ supported: true });
    expect(await n?.convert('a', 'v01.mp4')).toMatchObject({ ok: true, fps: 60 });
    await expect(n?.convert('a', 'bad.mp4')).rejects.toMatchObject({ code: 'NOT_CHARGING', message: 'Plug in' });
    expect(await n?.progress()).toEqual({});
    expect(n?.remoteInfo).toBeNull();
    const withRemote = createFps60Native({ ...t, remoteVideoInfo: (_u: string, h: string, cb: (e: string | null, r: string | null) => void) => cb(null, JSON.stringify({ width: 1920, height: 1080, fps: h.includes('Referer') ? 60 : 30 })) });
    expect(await withRemote?.remoteInfo?.('https://x.test/v.mp4', { Referer: 'https://x.test/' })).toEqual({ width: 1920, height: 1080, fps: 60 });
  });
});

describe('the swap on the phone’s file calls', () => {
  it('moves the old file aside, puts the new one in, and puts the old one back when the move fails', () => {
    const files = new Map<string, string>([
      ['/L/GalleryDownloads/s1_p1/v01.mp4', 'old'],
      ['/L/GalleryDownloads/f60-s1_p1/v01.mp4', 'new'],
    ]);
    const dirs = new Set(['/L/GalleryDownloads', '/L/GalleryDownloads/s1_p1', '/L/GalleryDownloads/f60-s1_p1']);
    let failMove = false;
    const fs = {
      exists: (p: string) => files.has(p) || dirs.has(p),
      isDirectory: (p: string) => dirs.has(p),
      move: (a: string, b: string) => {
        if (failMove && a.includes('f60-')) throw new Error('disk full');
        files.set(b, files.get(a) as string);
        files.delete(a);
      },
      remove: (p: string) => {
        for (const k of [...files.keys()]) if (k === p || k.startsWith(`${p}/`)) files.delete(k);
        dirs.delete(p);
      },
      list: () => [...dirs].filter((d) => d.split('/').length === 4).map((d) => d.split('/')[3] as string),
    };
    const folder = fps60Folder(fs as never, '/L/');
    failMove = true;
    expect(() => folder.replace('f60-s1_p1', 's1_p1', 'v01.mp4')).toThrow('disk full');
    expect(files.get('/L/GalleryDownloads/s1_p1/v01.mp4')).toBe('old');
    failMove = false;
    folder.replace('f60-s1_p1', 's1_p1', 'v01.mp4');
    expect(files.get('/L/GalleryDownloads/s1_p1/v01.mp4')).toBe('new');
    expect([...files.keys()].some((k) => k.includes('f60old'))).toBe(false);
    expect(folder.folders().sort()).toEqual(['f60-s1_p1', 's1_p1']);
    folder.removeFolder('f60-s1_p1');
    expect(() => folder.removeFolder('s1_p1')).toThrow(); // a download's own folder is never removed here
    expect(() => folder.replace('f60-x', '../etc', 'v01.mp4')).toThrow();
  });
});
