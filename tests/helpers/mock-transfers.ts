/**
 * A Node stand-in for `__native.transfers` / `__native.animeTransfers` (NativeHostAPI+Transfers.swift): the gallery
 * downloader answers every request at once with its files "saved", the anime downloader finishes each episode a moment
 * after it starts. Tests steer it through `control` (hold a request, fail one, switch the app to the background).
 */
import type { NativeAnimeTransfers, NativeTransfers } from '../../src/core/native-api.ts';

export interface FilesRequest {
  id: string;
  files: { url: string; headers: Record<string, string>; name: string }[];
  cellular: boolean;
  site?: string;
  connections?: number;
  gapMs?: number;
  parallel?: number;
}

export interface TransfersControl {
  /** Every files() request, in order. */
  readonly files: FilesRequest[];
  /** Every anime start request, in order. */
  readonly animeStarts: { id: string; url: string }[];
  readonly cancelled: { id: string; keep: boolean }[];
  readonly animeRemoved: string[];
  /** false: the app is in the background. */
  front: boolean;
  /** Answer a files() request: a result (default: every file saved, 1000 bytes), an error JSON, or 'hold'. */
  onFiles?: (req: FilesRequest) => { error: string } | 'hold' | undefined;
  /** Anime: ms until a started episode finishes (default 20); null = never by itself. */
  animeFinishMs: number | null;
  /** Sends a native event to the core's listener. */
  emit(event: string, payload: Record<string, unknown>): void;
  /** Settles a held files() request. */
  release(id: string): void;
  /** videoInfo's frame rate per "id/name" (default 30). */
  readonly fps: Map<string, number>;
  /** fps60Convert calls ("id/name"), when made with `{ fps60: true }`. */
  readonly converts: string[];
  /** Answer an fps60Convert call: an error JSON {message, code}, or undefined = made (videoInfo then reads 60). */
  onConvert?: (id: string, name: string) => { message: string; code: string } | undefined;
}

export interface MockTransfersOptions {
  /** Add the 60 fps members (fps60Caps/Convert/Progress/Cancel, remoteVideoInfo): builds that have them. */
  fps60?: boolean;
}

export function mockTransfers(opts: MockTransfersOptions = {}): { transfers: NativeTransfers; animeTransfers: NativeAnimeTransfers; control: TransfersControl } {
  let listener: ((event: string, json: string) => void) | null = null;
  const held = new Map<string, (cancelled?: boolean) => void>();
  const running = new Set<string>();
  const animeRunning = new Set<string>();
  const control: TransfersControl = {
    files: [],
    animeStarts: [],
    cancelled: [],
    animeRemoved: [],
    front: true,
    animeFinishMs: 20,
    emit: (event, payload) => listener?.(event, JSON.stringify(payload)),
    release: (id) => {
      const fn = held.get(id);
      held.delete(id);
      fn?.();
    },
    fps: new Map(),
    converts: [],
  };
  const later = (fn: () => void): void => void setImmediate(fn);
  const transfers: NativeTransfers = {
    files(json, cb) {
      const req = JSON.parse(json) as FilesRequest;
      control.files.push(req);
      running.add(req.id);
      const answer = control.onFiles?.(req);
      const finish = (cancelled = false): void => {
        running.delete(req.id);
        if (cancelled) return cb(JSON.stringify({ message: 'Cancelled', code: 'CANCELLED' }), null);
        if (answer && answer !== 'hold') return cb(answer.error, null);
        control.emit('progress', { id: req.id, done: req.files.length, total: req.files.length, fraction: 1, bytes: 1000 * req.files.length });
        cb(null, JSON.stringify({ dir: `/mock/GalleryDownloads/${req.id}`, files: req.files.map((f) => ({ name: f.name, path: `/mock/GalleryDownloads/${req.id}/${f.name}`, bytes: 1000 })), skipped: [] }));
      };
      if (answer === 'hold') held.set(req.id, finish);
      else later(finish);
    },
    cancel(id, keep, cb) {
      control.cancelled.push({ id, keep });
      const fn = held.get(id);
      held.delete(id);
      running.delete(id);
      later(() => cb(null, !keep));
      // A cancelled native request ends with CANCELLED, like GalleryDownloader.
      if (fn) later(() => fn(true));
    },
    status(id, cb) {
      later(() => cb(null, JSON.stringify({ active: running.has(id), done: 0, total: 0, fraction: 0, files: [] })));
    },
    active(cb) {
      later(() => cb(null, JSON.stringify([...running])));
    },
    videoInfo(id, name, cb) {
      later(() => cb(null, JSON.stringify({ width: 1920, height: 1080, duration: 60, fps: control.fps.get(`${id}/${name}`) ?? 30 })));
    },
    power(cb) {
      later(() => cb(null, JSON.stringify({ thermal: 'nominal', lowPower: false, cellular: false, networkKnown: true, constrained: false })));
    },
    inForeground: () => control.front,
    listen(cb) {
      listener = cb;
    },
  };
  if (opts.fps60) {
    Object.assign(transfers, {
      fps60Caps: (cb: (e: string | null, r: string | null) => void) => later(() => cb(null, '{"supported":true}')),
      fps60Convert: (id: string, name: string, cb: (e: string | null, r: string | null) => void) => {
        control.converts.push(`${id}/${name}`);
        const err = control.onConvert?.(id, name);
        later(() => {
          if (err) return cb(JSON.stringify(err), null);
          control.fps.set(`${id}/${name}`, 60);
          cb(null, JSON.stringify({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 2000, seconds: 1 }));
        });
      },
      fps60Progress: (cb: (e: string | null, r: string | null) => void) => later(() => cb(null, '{}')),
      fps60Cancel: (cb: (e: string | null, r: string | null) => void) => later(() => cb(null, '{"cancelled":false}')),
      remoteVideoInfo: (_url: string, _headers: string, cb: (e: string | null, r: string | null) => void) => later(() => cb(null, JSON.stringify({ width: 1920, height: 1080, fps: 30 }))),
    });
  }
  const animeTransfers: NativeAnimeTransfers = {
    start(json, cb) {
      const req = JSON.parse(json) as { id: string; url: string };
      control.animeStarts.push({ id: req.id, url: req.url });
      animeRunning.add(req.id);
      later(() => cb(null, true));
      const ms = control.animeFinishMs;
      if (ms === null) return;
      setTimeout(() => {
        if (!animeRunning.has(req.id)) return;
        animeRunning.delete(req.id);
        control.emit('anime.progress', { id: req.id, fraction: 1, bytes: 5000 });
        control.emit('anime.finished', { id: req.id, ok: true, path: `file:///mock/AnimeDownloads/${req.id}.movpkg`, bytes: 5000 });
      }, ms);
    },
    pause(id, cb) {
      animeRunning.delete(id);
      later(() => cb(null, true));
    },
    resume(_id, cb) {
      later(() => cb(null, false));
    },
    remove(idsJson, cb) {
      const ids = JSON.parse(idsJson) as string[];
      for (const id of ids) animeRunning.delete(id);
      control.animeRemoved.push(...ids);
      later(() => cb(null, ids.length));
    },
    state(idsJson, cb) {
      const ids = JSON.parse(idsJson) as string[];
      later(() => cb(null, JSON.stringify(ids.map((id) => ({ id, status: animeRunning.has(id) ? 'running' : 'missing' })))));
    },
    prune(_keepJson, cb) {
      later(() => cb(null, JSON.stringify({ removed: 0, bytes: 0 })));
    },
  };
  return { transfers, animeTransfers, control };
}
