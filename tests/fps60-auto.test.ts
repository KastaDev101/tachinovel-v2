/**
 * Upgrade Saved Videos to 60 fps Automatically (src/core/media/fps60-auto.ts + the queue's recheck in fps60.ts), on
 * synthetic downloads only (*.test addresses, no site, no phone):
 * - the scheduler: Wi-Fi only (and never off screen, during downloads or while reading/playing), one check at a time
 *   with a gap, each video's result remembered with backoff (and kept across restarts), the setting off = nothing runs;
 * - the swap: the old file stays until the new one measures 50+ fps in place; any failure leaves the old one;
 * - the saved item keeps everything attached: same download id, post, date and other files; no save/like/history call;
 * - a recheck never runs beside a 60 fps job and never makes a copy on the phone;
 * - the Settings row, its summary, media.prefs and the backup carry the setting.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { DownloadEntry } from '../src/core/media/service.ts';
import type { MediaStream } from '../src/core/media/contract.ts';
import type { NativeFilesRequest, NativeFilesResult } from '../src/core/media/download-runner.ts';
import type { Fps60Made, VideoFacts } from '../src/core/downloads/transfers.ts';
import { createFps60Queue, FPS60_FILE, fps60Folder, type Fps60AutoWait, type Fps60Deps, type RecheckOutcome } from '../src/core/media/fps60.ts';
import { ACTIVE_METHODS, AUTO_TIMING, CHECKS_FILE, createFps60Auto, dueVideos, ERROR_BACKOFF_MS, NONE_BACKOFF_MS, nextRecord } from '../src/core/media/fps60-auto.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import type { HlsRung } from '../src/core/media/variants.ts';

const DAY = 86_400_000;
const flush = async (n = 40): Promise<void> => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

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
    pending: () => due.size,
    async advance(ms: number): Promise<void> {
      const end = now + ms;
      for (;;) {
        const next = [...due].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        now = Math.max(now, next[1].at);
        due.delete(next[0]);
        next[1].fn();
        await flush(10);
      }
      now = end;
      await flush();
    },
  };
}

const video = (id: string, fps: number | undefined, extra: Partial<DownloadEntry['files'][number]> = {}, at = 1): DownloadEntry => ({
  sourceId: 's1',
  post: { id: `p_${id}`, title: `Post ${id}`, hasVideo: true },
  at,
  id,
  files: [{ name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, ...(fps !== undefined ? { fps } : {}), ...extra }],
});

// ---------------------------------------------------------------- the scheduler, with a stand-in queue

interface Sched {
  downloads: DownloadEntry[];
  block: Fps60AutoWait | null;
  answers: RecheckOutcome[];
  asked: string[];
  /** A recheck that doesn't end until released. */
  hold: boolean;
  release: (() => void) | null;
  inFlight: number;
  most: number;
  queued: string[];
  prefsOn: boolean;
  store: Map<string, string>;
}

function sched(over: Partial<Sched> = {}) {
  const s: Sched = { downloads: [video('a', 30), video('b', 25, {}, 2)], block: null, answers: [], asked: [], hold: false, release: null, inFlight: 0, most: 0, queued: [], prefsOn: true, store: new Map(), ...over };
  const c = clock();
  const make = () =>
    createFps60Auto({
      call: <T>(method: string): Promise<T> => {
        if (method === 'media.downloads') return Promise.resolve(structuredClone(s.downloads) as T);
        if (method === 'media.prefs') return Promise.resolve({ autoUpgrade60: s.prefsOn } as T);
        return Promise.reject(new Error(`unexpected ${method}`));
      },
      queue: {
        recheck: async (item) => {
          s.asked.push(`${item.id}/${item.name}`);
          s.inFlight++;
          s.most = Math.max(s.most, s.inFlight);
          if (s.hold) await new Promise<void>((r) => (s.release = r));
          s.inFlight--;
          return s.answers.shift() ?? 'none';
        },
        status: () => Promise.resolve({ queued: s.queued }),
      },
      store: {
        read: () => Promise.resolve(s.store.get(CHECKS_FILE) ?? null),
        write: (t) => {
          s.store.set(CHECKS_FILE, t);
          return Promise.resolve();
        },
      },
      timers: c.timers,
      now: c.now,
      blocked: () => s.block,
      log: () => undefined,
      changed: () => undefined,
    });
  return { s, c, make };
}

describe('the automatic recheck: when it runs', () => {
  it('Wi-Fi only: on cellular (or Low Data / Low Power Mode) nothing is asked; on Wi-Fi it goes', async () => {
    const { s, c, make } = sched({ block: 'network' });
    const a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS + 10 * AUTO_TIMING.LOOK_MS);
    expect(s.asked).toEqual([]);
    expect(a.status()).toMatchObject({ on: true, wait: 'network', checking: false });
    s.block = null;
    await c.advance(AUTO_TIMING.LOOK_MS);
    expect(s.asked).toHaveLength(1);
  });

  it('never off screen, during downloads or while reading/playing; off screen it waits for the app to come back', async () => {
    for (const block of ['downloads', 'active'] as const) {
      const { s, c, make } = sched({ block });
      await make().start();
      await c.advance(AUTO_TIMING.FIRST_MS + 5 * AUTO_TIMING.LOOK_MS);
      expect(s.asked).toEqual([]);
    }
    const { s, c, make } = sched({ block: 'background' });
    const a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(c.pending()).toBe(0); // no timer runs off screen
    s.block = null;
    a.poke(); // back on screen
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(s.asked).toHaveLength(1);
    expect(ACTIVE_METHODS.test('media.video')).toBe(true);
    expect(ACTIVE_METHODS.test('manga.pages')).toBe(true);
    expect(ACTIVE_METHODS.test('progress.save')).toBe(true);
    expect(ACTIVE_METHODS.test('media.fps60Status')).toBe(false);
    expect(ACTIVE_METHODS.test('media.downloads')).toBe(false);
  });

  it('one at a time, with a gap between checks', async () => {
    const { s, c, make } = sched({ hold: true, downloads: [video('a', 30), video('b', 30, {}, 2), video('c', 30, {}, 3)] });
    const a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(s.asked).toHaveLength(1);
    expect(a.status().checking).toBe(true);
    a.poke(0);
    await c.advance(10 * AUTO_TIMING.LOOK_MS); // still held: nothing else starts
    expect(s.asked).toHaveLength(1);
    s.release?.();
    await flush();
    await c.advance(AUTO_TIMING.GAP_MS - 1000);
    expect(s.asked).toHaveLength(1); // the gap
    await c.advance(1000);
    expect(s.asked).toHaveLength(2);
    expect(s.most).toBe(1);
    // Newest download first among the never-checked.
    expect(s.asked).toEqual(['c/v01.mp4', 'b/v01.mp4']);
  });

  it('remembers each result with backoff (no better copy: 7 then 14 days; site error: 6 h), across restarts', async () => {
    const { s, c, make } = sched({ downloads: [video('a', 30)], answers: ['none'] });
    let a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(s.asked).toEqual(['a/v01.mp4']);
    expect(a.records()['a/v01.mp4']).toMatchObject({ result: 'none', tries: 1, next: c.now() + (NONE_BACKOFF_MS[0] ?? 0) });
    await c.advance(7 * DAY - 10 * 60_000);
    expect(s.asked).toHaveLength(1); // not asked again and again
    // A restart: the record is read back (the old instance stops first).
    await a.setting(false);
    a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(s.asked).toHaveLength(1);
    s.answers = ['none'];
    await c.advance(AUTO_TIMING.MAX_SLEEP_MS);
    expect(s.asked).toHaveLength(2);
    expect(a.records()['a/v01.mp4']).toMatchObject({ result: 'none', tries: 2 });
    const r2 = a.records()['a/v01.mp4'];
    expect((r2?.next ?? 0) - (r2?.at ?? 0)).toBe(NONE_BACKOFF_MS[1]);
    expect(nextRecord(undefined, 'error', 0)).toMatchObject({ result: 'error', tries: 1, next: ERROR_BACKOFF_MS[0] });
    expect(nextRecord({ at: 0, result: 'error', tries: 9, next: 0 }, 'error', 0)?.next).toBe(ERROR_BACKOFF_MS.at(-1));
    expect(nextRecord({ at: 0, result: 'error', tries: 3, next: 0 }, 'none', 0)).toMatchObject({ tries: 1, next: NONE_BACKOFF_MS[0] });
    expect(nextRecord(undefined, 'busy', 0)).toBeUndefined();
    expect(nextRecord(undefined, 'gone', 0)).toBeNull();
  });

  it('counts upgrades for the summary; a removed download loses its record', async () => {
    const { s, c, make } = sched({ answers: ['upgraded', 'upgraded'] });
    const a = make();
    await a.start();
    await c.advance(AUTO_TIMING.FIRST_MS + AUTO_TIMING.GAP_MS);
    expect(a.status()).toMatchObject({ upgraded: 2, lastAt: expect.any(Number) as number });
    expect(JSON.parse(s.store.get(CHECKS_FILE) ?? '{}')).toMatchObject({ upgraded: 2 });
    s.downloads = s.downloads.filter((x) => x.id !== 'a');
    a.poke(0);
    await c.advance(AUTO_TIMING.LOOK_MS);
    expect(Object.keys(a.records())).toEqual(['b/v01.mp4']);
  });

  it('the setting off: nothing runs; on again: it goes', async () => {
    const off = sched({ prefsOn: false });
    const a0 = off.make();
    await a0.start();
    a0.poke(0);
    await off.c.advance(30 * DAY);
    expect(off.s.asked).toEqual([]);
    expect(a0.status()).toMatchObject({ on: false, wait: 'off' });

    const { s, c, make } = sched();
    const a = make();
    await a.start();
    await a.setting(false);
    a.poke(0);
    await c.advance(30 * DAY);
    expect(s.asked).toEqual([]);
    await a.setting(true);
    await c.advance(AUTO_TIMING.FIRST_MS);
    expect(s.asked).toHaveLength(1);
  });

  it('picks only measured videos under 60 fps (59.94 counts as 60), not made on the phone and not in the 60 fps line', () => {
    const list = [video('a', 30), video('b', 60), video('c', undefined), video('d', 30, { made60: true }), video('e', 49.9), video('f', 55), video('g', 24), video('h', 59.94)];
    expect(dueVideos(list, {}, new Set(['g/v01.mp4']), 0).map((x) => x.id)).toEqual(['a', 'e', 'f']);
    expect(dueVideos(list, { 'a/v01.mp4': { at: 5, result: 'none', tries: 1, next: 10 } }, new Set(), 9).map((x) => x.id)).toEqual(['e', 'f', 'g']);
    expect(dueVideos(list, { 'a/v01.mp4': { at: 5, result: 'none', tries: 1, next: 10 } }, new Set(), 10).map((x) => x.id)).toEqual(['e', 'f', 'g', 'a']);
  });
});

// ---------------------------------------------------------------- the recheck on the real queue

type Facts = VideoFacts & { bytes?: number };
const rung = (h: number, fps: number): HlsRung => ({ url: `https://cdn.example.test/p/r${h}_${fps}.m3u8`, width: Math.round((h * 16) / 9), height: h, bandwidth: h * 1000 + fps, fps });

interface World {
  downloads: DownloadEntry[];
  disk: Map<string, Facts>;
  stream: MediaStream;
  /** What a re-download saves (null = it fails). */
  fetched: Facts | null;
  /** What the native measure reads at the final path once the new file is there (default: the new file's facts). */
  placedReads?: Facts;
  converts: string[];
  convert: () => Promise<Fps60Made>;
  methods: string[];
  /** The cellular flag of each re-download asked. */
  cellular: boolean[];
  store: Map<string, string>;
}

function world(over: Partial<World> = {}): World {
  return {
    downloads: [
      { sourceId: 's1', post: { id: 'p1', title: 'Post one', hasVideo: true, cover: 'https://img.example.test/c.jpg' }, at: 111, id: 's1_p1', files: [{ name: 'p001.jpg', kind: 'photo', bytes: 7 }, { name: 'v01.mp4', kind: 'video', bytes: 100, width: 1920, height: 1080, fps: 30 }] },
    ],
    disk: new Map([['s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 30, bytes: 100 }]]),
    stream: { url: 'https://cdn.example.test/p/master.m3u8', type: 'hls', variants: [rung(1080, 30), rung(1080, 60)] },
    fetched: { width: 1920, height: 1080, fps: 60, bytes: 333 },
    converts: [],
    convert: () => Promise.resolve({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 1 }),
    methods: [],
    cellular: [],
    store: new Map(),
    ...over,
  };
}

function queueFor(w: World, c = clock(), hold?: Promise<void>) {
  const deps: Fps60Deps = {
    call: async <T>(method: string, args?: Record<string, unknown>): Promise<T> => {
      await Promise.resolve();
      w.methods.push(method);
      const a = args ?? {};
      if (method === 'media.downloads') return structuredClone(w.downloads) as T;
      if (method === 'media.prefs') return { saveAt60: true } as T;
      if (method === 'media.post') return { id: 'p1', title: 'Post one', hasVideo: true, photos: [], groups: [], videos: [{ ref: 'r1' }] } as T;
      if (method === 'media.video') return structuredClone(w.stream) as T;
      if (method === 'media.downloadPace') return { connections: 2, gapMs: 0 } as T;
      if (method === 'media.downloadUpdate') {
        const f = w.downloads.find((x) => x.id === a.id)?.files.find((x) => x.name === a.name);
        if (f) for (const k of ['width', 'height', 'fps', 'bytes'] as const) if (typeof a[k] === 'number') f[k] = a[k];
        return { updated: !!f } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    native: {
      caps: () => Promise.resolve({ supported: true }),
      convert: (id, name) => {
        w.converts.push(`${id}/${name}`);
        return w.convert();
      },
      progress: () => Promise.resolve({}),
      cancel: () => Promise.resolve({ cancelled: true }),
      remoteInfo: () => Promise.resolve(null),
    },
    transfers: {
      files: async (req: NativeFilesRequest, progress?: (fraction: number) => void): Promise<NativeFilesResult> => {
        await Promise.resolve();
        w.cellular.push(req.cellular);
        progress?.(0.4);
        if (hold) await hold;
        if (!w.fetched) throw Object.assign(new Error('gone'), { code: 'HTTP_404' });
        for (const f of req.files) w.disk.set(`${req.id}/${f.name}`, { ...w.fetched });
        return { dir: `/x/${req.id}`, files: req.files.map((f) => ({ name: f.name, path: `/x/${req.id}/${f.name}`, bytes: w.fetched?.bytes ?? 1 })) };
      },
      cancel: () => Promise.resolve(true),
      videoInfo: (id, name) => Promise.resolve((!id.startsWith('f60-') && w.placedReads && w.disk.get(`${id}/.${name}.f60old`) ? w.placedReads : w.disk.get(`${id}/${name}`)) ?? null),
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
      write: (t) => {
        w.store.set(FPS60_FILE, t);
        return Promise.resolve();
      },
    },
    timers: c.timers,
    now: c.now,
    downloading: () => false,
    wifiBlocked: () => false,
    cellularOk: () => true, // the download line allows cellular: a recheck still never uses it
    problem: () => undefined,
    log: () => undefined,
    changed: () => undefined,
    measured: () => undefined,
    busy: () => undefined,
    moved: () => undefined,
  };
  return createFps60Queue(deps);
}

const vfile = (w: World) => w.downloads[0]?.files.find((f) => f.kind === 'video');
const leftovers = (w: World) => [...w.disk.keys()].filter((k) => k.startsWith('f60-') || k.includes('.f60old'));

describe('the recheck’s swap', () => {
  it('a 60 fps copy at the site replaces the old file; the old one goes only after the new one measured right in place', async () => {
    const w = world();
    const q = queueFor(w);
    expect(await q.recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('upgraded');
    expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 60, bytes: 333 });
    expect(vfile(w)).toMatchObject({ fps: 60, width: 1920, height: 1080, bytes: 333 });
    expect(leftovers(w)).toEqual([]);
    expect(w.converts).toEqual([]); // a recheck never makes a copy on the phone
    expect(w.cellular).toEqual([false]); // Wi-Fi only, even when the download line allows cellular
  });

  it('every failure leaves the old file: the copy doesn’t download, measures worse, or measures wrong once in place', async () => {
    const old = { width: 1920, height: 1080, fps: 30, bytes: 100 };
    const cases: [Partial<World>, RecheckOutcome][] = [
      [{ fetched: null }, 'error'],
      [{ fetched: { width: 1280, height: 720, fps: 60, bytes: 9 } }, 'none'],
      [{ placedReads: { width: 1920, height: 1080, fps: 30 } }, 'none'],
      [{ stream: { url: 'M', type: 'hls', variants: [rung(1080, 30), rung(720, 60)] } }, 'none'],
    ];
    for (const [over, outcome] of cases) {
      const w = world(over);
      const q = queueFor(w);
      expect(await q.recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe(outcome);
      expect(w.disk.get('s1_p1/v01.mp4')).toEqual(old);
      expect(vfile(w)).toMatchObject({ fps: 30, bytes: 100 });
      expect(leftovers(w)).toEqual([]);
    }
  });

  it('saved at 55 fps: only a copy the site lists as 60 is downloaded; 50 or an unknown rate = no download, backed off', async () => {
    const at55 = (stream: MediaStream, extra: Partial<World> = {}) => {
      const w = world({ stream, ...extra });
      const f = vfile(w);
      if (f) f.fps = 55;
      w.disk.set('s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 55, bytes: 100 });
      return w;
    };
    const asked = (w: World) => w.methods.filter((m) => m === 'media.downloadPace').length; // one per download asked
    // The source lists 60 (HLS FRAME-RATE): downloaded and replaced.
    const yes = at55({ url: 'https://cdn.example.test/p/master.m3u8', type: 'hls', variants: [rung(1080, 55), rung(1080, 60)] });
    expect(await queueFor(yes).recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('upgraded');
    expect(vfile(yes)).toMatchObject({ fps: 60, bytes: 333 });
    // The source lists 50: nothing downloaded, the old file kept, 'none' (backed off by the scheduler).
    const fifty = at55({ url: 'M', type: 'hls', variants: [rung(1080, 55), rung(1080, 50)] }, { fetched: { width: 1920, height: 1080, fps: 50, bytes: 9 } });
    expect(await queueFor(fifty).recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('none');
    expect(asked(fifty)).toBe(0);
    expect(vfile(fifty)).toMatchObject({ fps: 55, bytes: 100 });
    expect(nextRecord(undefined, 'none', 0)?.next).toBe(NONE_BACKOFF_MS[0]);
    // The rate can't be known up front (no FRAME-RATE in the playlist; a plain file whose header read gives nothing).
    const noRate: HlsRung = { url: 'https://cdn.example.test/p/r1080.m3u8', width: 1920, height: 1080, bandwidth: 9e6 };
    for (const stream of [{ url: 'M', type: 'hls', variants: [noRate] }, { url: 'https://cdn.example.test/p/v.mp4', type: 'mp4' }] as MediaStream[]) {
      const w = at55(stream);
      expect(await queueFor(w).recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('none');
      expect(asked(w)).toBe(0);
      expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 55 });
    }
    // Under 50 the rule stays: a 50 fps copy replaces a 30 fps one.
    const thirty = world({ stream: { url: 'M', type: 'hls', variants: [rung(1080, 30), rung(1080, 50)] }, fetched: { width: 1920, height: 1080, fps: 50, bytes: 5 } });
    expect(await queueFor(thirty).recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('upgraded');
    // A 55 fps video whose copy listed 60 but measures 50 once downloaded: the old one stays.
    const lied = at55({ url: 'M', type: 'hls', variants: [rung(1080, 60)] }, { fetched: { width: 1920, height: 1080, fps: 50, bytes: 9 } });
    expect(await queueFor(lied).recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('none');
    expect(lied.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 55 });
  });

  it('the saved item keeps everything attached: same id, post, date, other files; no save/like/history call', async () => {
    const w = world();
    const before = structuredClone(w.downloads[0]) as DownloadEntry;
    const q = queueFor(w);
    expect(await q.recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('upgraded');
    const after = w.downloads[0] as DownloadEntry;
    expect(after.id).toBe(before.id);
    expect(after.sourceId).toBe(before.sourceId);
    expect(after.post).toEqual(before.post);
    expect(after.at).toBe(before.at);
    expect(after.files.map((f) => f.name)).toEqual(before.files.map((f) => f.name));
    expect(after.files[0]).toEqual(before.files[0]); // the photo
    // Only reads and the file's own new numbers: Saved, likes, history and library links are never touched.
    expect([...new Set(w.methods)].sort()).toEqual(['media.downloadPace', 'media.downloadUpdate', 'media.downloads', 'media.post', 'media.prefs', 'media.video']);
  });

  it('never beside a 60 fps job; a video in the line or already 50+ fps is left to it', async () => {
    const w = world({ downloads: [...world().downloads, video('s1_p2', 25)] });
    w.disk.set('s1_p2/v01.mp4', { width: 1920, height: 1080, fps: 25 });
    let done: (() => void) | null = null;
    w.convert = () => new Promise((r) => (done = () => r({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 1 })));
    w.stream = { url: 'M', type: 'hls', variants: [rung(1080, 30)] }; // no better copy: the job makes one
    const q = queueFor(w);
    await q.add([{ id: 's1_p2', name: 'v01.mp4' }], false);
    await flush();
    expect(w.converts).toEqual(['s1_p2/v01.mp4']);
    expect(await q.recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('busy');
    expect(await q.recheck({ id: 's1_p2', name: 'v01.mp4' })).toBe('busy');
    (done as unknown as () => void)();
    await flush();
    expect(await q.recheck({ id: 's1_p1', name: 'v01.mp4' })).toBe('none');
    const fast = world({ downloads: [video('s1_p3', 59.94)] });
    expect(await queueFor(fast).recheck({ id: 's1_p3', name: 'v01.mp4' })).toBe('skip');
    expect(await queueFor(fast).recheck({ id: 'gone', name: 'v01.mp4' })).toBe('gone');
  });

  it('while it re-downloads, the Downloads line says so quietly (not counted as a job)', async () => {
    const w = world();
    let release: () => void = () => undefined;
    const q = queueFor(w, clock(), new Promise<void>((r) => (release = r)));
    const p = q.recheck({ id: 's1_p1', name: 'v01.mp4' });
    await flush();
    const st = await q.status();
    expect(st.rechecking).toMatchObject({ id: 's1_p1', name: 'v01.mp4', step: 'download', done: 0.4 });
    expect(st.running).toBeUndefined();
    expect(st.waiting).toBe(0);
    expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 30 }); // the old file plays meanwhile
    release();
    expect(await p).toBe('upgraded');
    expect((await q.status()).rechecking).toBeUndefined();
  });

  it('cut off by the app ending mid-swap: the old file is put back at the next start', async () => {
    const w = world();
    w.store.set(FPS60_FILE, JSON.stringify({ schemaVersion: 1, jobs: [], done: 0, failed: 0, checking: { id: 's1_p1', name: 'v01.mp4' } }));
    w.disk.delete('s1_p1/v01.mp4');
    w.disk.set('s1_p1/.v01.mp4.f60old', { width: 1920, height: 1080, fps: 30 });
    w.disk.set('f60-s1_p1/v01.mp4', { width: 1920, height: 1080, fps: 60 });
    const q = queueFor(w);
    await q.status();
    expect(w.disk.get('s1_p1/v01.mp4')).toMatchObject({ fps: 30 });
    expect(leftovers(w)).toEqual([]);
    expect((JSON.parse(w.store.get(FPS60_FILE) ?? '{}') as { checking?: unknown }).checking).toBeUndefined();
  });
});

describe('the swap on the phone’s file calls (keep the old one until measured)', () => {
  it('replace(…, keepOld) leaves the old file aside; restoreOld puts it back, dropOld deletes it', () => {
    const files = new Map<string, string>([
      ['/L/GalleryDownloads/s1_p1/v01.mp4', 'old'],
      ['/L/GalleryDownloads/f60-s1_p1/v01.mp4', 'new'],
    ]);
    const dirs = new Set(['/L/GalleryDownloads', '/L/GalleryDownloads/s1_p1', '/L/GalleryDownloads/f60-s1_p1']);
    const fs = {
      exists: (p: string) => files.has(p) || dirs.has(p),
      isDirectory: (p: string) => dirs.has(p),
      move: (a: string, b: string) => {
        files.set(b, files.get(a) as string);
        files.delete(a);
      },
      remove: (p: string) => void files.delete(p),
      list: () => [],
    };
    const folder = fps60Folder(fs as never, '/L');
    folder.replace('f60-s1_p1', 's1_p1', 'v01.mp4', true);
    expect(files.get('/L/GalleryDownloads/s1_p1/v01.mp4')).toBe('new');
    expect(files.get('/L/GalleryDownloads/s1_p1/.v01.mp4.f60old')).toBe('old');
    folder.restoreOld('s1_p1', 'v01.mp4');
    expect(files.get('/L/GalleryDownloads/s1_p1/v01.mp4')).toBe('old');
    expect(files.has('/L/GalleryDownloads/s1_p1/.v01.mp4.f60old')).toBe(false);
    files.set('/L/GalleryDownloads/f60-s1_p1/v01.mp4', 'new');
    folder.replace('f60-s1_p1', 's1_p1', 'v01.mp4', true);
    folder.dropOld('s1_p1', 'v01.mp4');
    expect(files.get('/L/GalleryDownloads/s1_p1/v01.mp4')).toBe('new');
    expect([...files.keys()].some((k) => k.includes('f60old'))).toBe(false);
  });
});

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

describe('the setting: Settings › ERO, media.prefs, backups', () => {
  it('Settings › ERO has the switch (hidden where the core doesn’t run it), wired to media.prefs autoUpgrade60, with the summary', () => {
    const ero = read('src/ui/media/ero-section.ts');
    expect(ero).toContain('Upgrade Saved Videos to 60 fps Automatically');
    expect(ero).toMatch(/callCore<\{ autoUpgrade60\?: boolean \}>\('media\.setPrefs', \{ autoUpgrade60: want \}\)/);
    expect(ero).toContain('auto60Row.hidden = !s?.auto');
    const row = ero.slice(ero.indexOf('data-testid="ero-auto60"'), ero.indexOf('</label>', ero.indexOf('data-testid="ero-auto60"')));
    expect(row).toContain('data-auto60-note');
    expect(row).not.toMatch(/share/i);
    const svc = read('src/core/media/service.ts');
    expect(svc).toContain('autoUpgrade60: raw?.autoUpgrade60 !== false');
    expect(svc).toMatch(/if \(typeof o\.autoUpgrade60 === 'boolean'\) p\.autoUpgrade60 = o\.autoUpgrade60;/);
    const runners = read('src/core/downloads/core-runners.ts');
    expect(runners).toMatch(/autoUpgrade60[\s\S]{0,120}startAuto\(\)\)\?\.setting\(auto\)/);
    expect(read('src/core/core.ts')).toContain('runners?.acted(String(env.method))');
  });

  it('the setting travels in a backup (media/prefs.json): replace takes it, merge keeps this phone’s', async () => {
    const mem = (): FileStore & { files: Map<string, string> } => {
      const files = new Map<string, string>();
      return {
        files,
        root: '/mem',
        isSynced: false,
        readText: (p) => Promise.resolve(files.get(p) ?? null),
        writeText: (p, t) => {
          files.set(p, t);
          return Promise.resolve();
        },
        readBase64: () => Promise.resolve(null),
        writeBase64: () => Promise.resolve(),
        exists: (p) => files.has(p),
        remove: (p) => void files.delete(p),
        move: () => undefined,
        list: () => [],
        size: () => 0,
        modifiedAt: () => 0,
        mkdirp: () => undefined,
        absolute: (p) => `/mem/${p}`,
      };
    };
    const a = { synced: mem(), local: mem() };
    a.local.files.set('media/prefs.json', JSON.stringify({ hideAi: true, saveAt60: true, autoUpgrade60: false, hidden: [] }));
    const data = await collectBackup(a, { ero: true });
    expect((data.ero?.['local/media/prefs.json'] as { autoUpgrade60?: boolean }).autoUpgrade60).toBe(false);
    const b = { synced: mem(), local: mem() };
    await restoreBackup(b, data, 'replace');
    expect(JSON.parse(b.local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ autoUpgrade60: false });
    const c = { synced: mem(), local: mem() };
    c.local.files.set('media/prefs.json', JSON.stringify({ autoUpgrade60: true, hidden: [] }));
    await restoreBackup(c, data, 'merge');
    expect(JSON.parse(c.local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ autoUpgrade60: true });
    // The checks file points into the downloads index, which backups never carry: it stays out too.
    expect(Object.keys(data.ero ?? {}).some((k) => k.includes('fps60'))).toBe(false);
  });
});
