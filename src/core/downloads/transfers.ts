/**
 * The native downloaders as promises for the core's download queues (`__native.transfers` / `__native.animeTransfers`,
 * NativeHostAPI+Transfers.swift). Missing in app builds before the core ran the queues: then null, and the page runs
 * them as before. Errors carry the native code and detail (the callback's error is JSON {message, code, detail?}).
 */
import type { NativeAnimeTransfers, NativeHost, NativeTransfers } from '../native-api.ts';
import type { GalleryTransfers, NativeFilesRequest, NativeFilesResult, NativeStatus } from '../media/download-runner.ts';

export interface TransferError extends Error {
  code: string;
  detail?: Record<string, string>;
}

/** The callback's error as an Error with the native code (plain text from older builds: code NATIVE). */
export function transferError(raw: string): TransferError {
  try {
    const o = JSON.parse(raw) as { message?: unknown; code?: unknown; detail?: unknown } | null;
    if (o && typeof o === 'object' && typeof o.message === 'string') {
      const e = new Error(o.message) as TransferError;
      e.code = typeof o.code === 'string' ? o.code : 'NATIVE';
      if (o.detail && typeof o.detail === 'object') {
        const detail: Record<string, string> = {};
        for (const [k, v] of Object.entries(o.detail as Record<string, unknown>)) if (typeof v === 'string') detail[k] = v;
        e.detail = detail;
      }
      return e;
    }
  } catch {
    // plain text
  }
  const e = new Error(raw) as TransferError;
  e.code = 'NATIVE';
  return e;
}

function ask<T>(fn: (cb: (error: string | null, result: T | null) => void) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    try {
      fn((error, result) => {
        if (settled) return;
        settled = true;
        if (error !== null && error !== undefined) reject(transferError(error));
        else resolve(result as T);
      });
    } catch (err) {
      settled = true;
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

const parse = <T>(json: string | null, fallback: T): T => {
  try {
    return json ? (JSON.parse(json) as T) : fallback;
  } catch {
    return fallback;
  }
};

export interface PowerState {
  thermal?: string;
  lowPower?: boolean;
  cellular?: boolean;
  networkKnown?: boolean;
  constrained?: boolean;
}

/** A measured video (native videoInfo / remoteVideoInfo). */
export interface VideoFacts {
  width: number;
  height: number;
  duration?: number;
  fps?: number;
}
/** A finished 60 fps copy (fps60Convert). */
export interface Fps60Made {
  ok: boolean;
  fps?: number;
  width?: number;
  height?: number;
  bytes?: number;
  seconds?: number;
}
/**
 * The 60 fps copy maker (GalleryFps60*.swift) as promises. Null on app builds without it (each member is checked with
 * typeof, never called blind). Refusals reject with a TransferError whose code is the native one.
 */
export interface Fps60Native {
  caps(): Promise<{ supported: boolean; why?: string }>;
  convert(id: string, name: string): Promise<Fps60Made>;
  progress(): Promise<{ id?: string; name?: string; done?: number }>;
  cancel(): Promise<{ cancelled: boolean }>;
  /** Null when this build can't read a remote file's header (remoteVideoInfo missing). */
  remoteInfo: ((url: string, headers: Record<string, string>) => Promise<VideoFacts | null>) | null;
}

/** `transfers`' 60 fps members, or null when the app build has no fps60Convert (older builds: no crash, a clear note). */
export function createFps60Native(t: NativeTransfers | undefined | null): Fps60Native | null {
  if (!t || typeof t.fps60Convert !== 'function' || typeof t.fps60Caps !== 'function' || typeof t.fps60Progress !== 'function' || typeof t.fps60Cancel !== 'function') return null;
  const caps = t.fps60Caps.bind(t);
  const convert = t.fps60Convert.bind(t);
  const progress = t.fps60Progress.bind(t);
  const cancel = t.fps60Cancel.bind(t);
  const remote = typeof t.remoteVideoInfo === 'function' ? t.remoteVideoInfo.bind(t) : null;
  return {
    caps: async () => {
      const r = parse<{ supported?: unknown; why?: unknown } | null>(await ask<string>((cb) => caps(cb)), null);
      return { supported: r?.supported === true, ...(typeof r?.why === 'string' && r.why ? { why: r.why } : {}) };
    },
    convert: async (id, name) => parse<Fps60Made>(await ask<string>((cb) => convert(id, name, cb)), { ok: false }),
    progress: async () => parse<{ id?: string; name?: string; done?: number }>(await ask<string>((cb) => progress(cb)), {}),
    cancel: async () => parse<{ cancelled: boolean }>(await ask<string>((cb) => cancel(cb)), { cancelled: false }),
    remoteInfo: remote
      ? async (url, headers) => {
          const r = parse<VideoFacts | null>(await ask<string>((cb) => remote(url, JSON.stringify(headers), cb)), null);
          return r && r.width > 0 && r.height > 0 ? r : null;
        }
      : null,
  };
}

export interface CoreTransfers extends GalleryTransfers {
  /** The 60 fps copy maker, or null (app builds before it). */
  fps60: Fps60Native | null;
  power(): Promise<PowerState>;
  /** The app is on screen (older native sides: always true). */
  inForeground(): boolean;
  /** One of the downloaders' events ("progress", "cancelled", "power", "foreground", "anime.progress", "anime.finished"). */
  on(event: string, fn: (payload: Record<string, unknown>) => void): () => void;
}

export interface AnimeStartRequest {
  id: string;
  url: string;
  headers: Record<string, string>;
  audio: 'sub' | 'dub';
  maxHeight?: number;
  cellular: boolean;
  title: string;
}
export interface AnimeNativeState {
  id: string;
  status: 'running' | 'paused' | 'done' | 'failed' | 'missing';
  fraction?: number;
  path?: string;
  bytes?: number;
  error?: string;
  code?: string;
}
export interface CoreAnimeTransfers {
  start(r: AnimeStartRequest): Promise<boolean>;
  pause(id: string): Promise<boolean>;
  resume(id: string): Promise<boolean>;
  remove(ids: string[]): Promise<number>;
  state(ids: string[]): Promise<AnimeNativeState[]>;
  prune(keep: string[]): Promise<{ removed: number; bytes: number }>;
}

/** `__native.transfers` with one listener shared by every queue (its events fan out by name). */
export function createTransfers(host: Pick<NativeHost, 'transfers'>): CoreTransfers | null {
  const t: NativeTransfers | undefined = host.transfers;
  if (!t) return null;
  const subs = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  const progress = new Map<string, (fraction: number, bytes?: number, done?: number) => void>();
  t.listen((event, json) => {
    const p = parse<Record<string, unknown>>(json, {});
    if (event === 'progress' && typeof p.id === 'string' && typeof p.fraction === 'number') progress.get(p.id)?.(p.fraction, typeof p.bytes === 'number' ? p.bytes : undefined, typeof p.done === 'number' ? p.done : undefined);
    for (const fn of [...(subs.get(event) ?? [])]) {
      try {
        fn(p);
      } catch {
        // one listener's failure never stops the others
      }
    }
  });
  return {
    async files(req: NativeFilesRequest, onProgress) {
      progress.set(req.id, onProgress);
      try {
        return parse<NativeFilesResult>(await ask<string>((cb) => t.files(JSON.stringify(req), cb)), { dir: '', files: [] });
      } finally {
        if (progress.get(req.id) === onProgress) progress.delete(req.id);
      }
    },
    cancel: (id, keep) => ask<boolean>((cb) => t.cancel(id, keep, cb)),
    status: async (id) => parse<NativeStatus>(await ask<string>((cb) => t.status(id, cb)), { active: false, done: 0, total: 0, fraction: 0, files: [] }),
    active: async () => parse<string[]>(await ask<string>((cb) => t.active(cb)), []),
    videoInfo: async (id, name) => parse<{ width: number; height: number; duration?: number; fps?: number } | null>(await ask<string>((cb) => t.videoInfo(id, name, cb)), null),
    fps60: createFps60Native(t),
    power: async () => parse<PowerState>(await ask<string>((cb) => t.power(cb)), {}),
    inForeground: () => {
      try {
        return t.inForeground();
      } catch {
        return true;
      }
    },
    on(event, fn) {
      let set = subs.get(event);
      if (!set) subs.set(event, (set = new Set()));
      set.add(fn);
      return () => void set.delete(fn);
    },
  };
}

export function createAnimeTransfers(host: Pick<NativeHost, 'animeTransfers'>): CoreAnimeTransfers | null {
  const a: NativeAnimeTransfers | undefined = host.animeTransfers;
  if (!a) return null;
  return {
    start: (r) => ask<boolean>((cb) => a.start(JSON.stringify(r), cb)),
    pause: (id) => ask<boolean>((cb) => a.pause(id, cb)),
    resume: (id) => ask<boolean>((cb) => a.resume(id, cb)),
    remove: (ids) => ask<number>((cb) => a.remove(JSON.stringify(ids), cb)),
    state: async (ids) => parse<AnimeNativeState[]>(await ask<string>((cb) => a.state(JSON.stringify(ids), cb)), []),
    prune: async (keep) => parse<{ removed: number; bytes: number }>(await ask<string>((cb) => a.prune(JSON.stringify(keep), cb)), { removed: 0, bytes: 0 }),
  };
}
