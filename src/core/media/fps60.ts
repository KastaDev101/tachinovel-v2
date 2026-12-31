/**
 * Save Videos at 60 fps (owner 2026-12-20: "gallery video downloads should be at least 60 fps"). A queue in the core,
 * kept in media/fps60-queue.json (device only), one job at a time. A job takes one downloaded video under 50 fps to 60:
 *
 *   1. RECHECK SOURCE: the post is resolved again the way a download does it (media.post → media.video). An HLS stream's
 *      versions (variants.ts, read by media.video) are looked through for one at 50 fps or more with at least the saved
 *      file's pixels; a plain file is read from its first bytes natively (remoteVideoInfo).
 *   2. A real 50+ fps copy exists: it is DOWNLOADED AGAIN into a side folder (f60-<id>), measured there, and only when it
 *      measures 50+ fps at the same or a larger size is it put in place of the old file (the old file stays on any
 *      failure). Its facts are the site's own: the post's badge follows them (media.downloadUpdate made60: false).
 *   3. Otherwise the iPhone MAKES a 60 fps copy in place (native fps60Convert, iOS 26 frame interpolation; native only
 *      runs it while charging, cool and with the app on screen). Marked made60 so the stream's facts never take its frame rate.
 *   After either, the file is measured again and media.downloadUpdate gets the new numbers: the Downloads quality pill
 *   reads "1080p · 60".
 *
 * Native refusals: NOT_CHARGING / HOT / PAUSED / BUSY → the job waits and is tried again (every few minutes, at once on a
 * power change); ALREADY → done; UNSUPPORTED → this iPhone can't make copies: said once, every job stops; HDR / FAILED /
 * anything else → the job ends with its reason in ERO › Download Problems (outcome 'fps60'). A job never runs while a
 * download of the same post is in the download queue. App builds without the native members: the feature says it needs
 * the next app build (nothing is queued, nothing crashes).
 *
 * RECHECK ONLY (`recheck`, driven by fps60-auto.ts: Upgrade Saved Videos to 60 fps Automatically): steps 1-2 for one
 * saved video, never a copy made, never while a job runs; it holds the same one-at-a-time slot, so a job and a recheck
 * never overlap. Its video is kept in the file (`checking`) while it runs, so a swap cut off by the app ending is put
 * right at the next start like a job's.
 *
 * The swap keeps the old file aside (.<name>.f60old) until the new one, in its place, measures 50+ fps at the same or
 * a larger size again; a worse measure puts the old one back.
 *
 * Pure apart from its deps (the core's handler table, the native downloader, the downloads folder, timers): the tests run
 * it in Node (tests/fps60.test.ts); core-runners.ts wires it.
 */
import type { MediaPostDetail, MediaStream } from './contract.ts';
import type { DownloadEntry, DownloadFile, MediaPrefs } from './service.ts';
import type { GalleryTransfers, ProblemNote } from './download-runner.ts';
import type { Fps60Native, VideoFacts } from '../downloads/transfers.ts';
import { pixelsOf, playableCodecs, topRung, type HlsRung } from './variants.ts';
import type { Timers } from '../downloads/timers.ts';
import type { NativeFs } from '../native-api.ts';

export const FPS60_FILE = 'media/fps60-queue.json';
/** New downloads measured at this frame rate or less get a job by themselves (the setting on). */
export const AUTO_MAX_FPS = 31;
/** "Upgrade to 60 fps" takes every video under this. */
export const UPGRADE_BELOW = 50;
/** A site copy at this frame rate or more counts as a real high-frame-rate copy. */
export const REAL_MIN_FPS = 50;
/** "60 fps" (a 59.94 stream counts): what a saved 50-59 fps video must be offered before it is downloaded again. */
export const SIXTY_FPS = 59.9;

/**
 * The frame rate a replacement must have for a video saved at `saved` fps: under 50 → 50 or more (a real
 * high-frame-rate copy); 50-59 → 60 (owner: "at least 60 fps"; another 50 fps copy is never fetched).
 */
export function minFpsFor(saved: number | undefined): number {
  return typeof saved === 'number' && saved >= REAL_MIN_FPS ? SIXTY_FPS : REAL_MIN_FPS;
}
/** A waiting job (charger, heat, busy) is tried again after this. */
export const WAIT_RETRY_MS = 3 * 60_000;
/** The running copy's progress is read this often. */
export const PROGRESS_POLL_MS = 1500;
/** A source checked and found without a better copy is not checked again for this long (a refused convert retries). */
export const RECHECK_KEEP_MS = 24 * 3600_000;
/** Side folders of re-downloads start with this (GalleryDownloads/f60-<id>). */
export const TEMP_PREFIX = 'f60-';

export const NEEDS_BUILD = 'Making 60 fps copies needs the next app build.';
export const UNSUPPORTED_DEFAULT = 'This iPhone can’t make 60 fps copies (needs iOS 26 and a supported chip).';

/** Why the next job waits. */
export type Fps60Wait = 'charger' | 'heat' | 'paused' | 'busy' | 'wifi' | 'download' | 'crashed';
const WAIT_CODES: Record<string, Fps60Wait> = { NOT_CHARGING: 'charger', HOT: 'heat', PAUSED: 'paused', BUSY: 'busy' };
/** PAUSED mid-copy says why in detail.reason (GalleryFps60.swift): the wait the page shows. */
const PAUSE_REASONS: Record<string, Fps60Wait> = { hot: 'heat', unplugged: 'charger', background: 'paused', cancelled: 'paused', crashed: 'crashed' };

export interface Fps60Job {
  id: string;
  name: string;
  added: number;
  /** Queued by the setting (a new download), not by a tap: turning the setting off drops it. */
  auto?: boolean;
  /** The source was checked at this time and had no better copy: straight to making one. */
  checked?: number;
  wait?: Fps60Wait;
  retryAt?: number;
}

interface QueueFile {
  schemaVersion: 1;
  jobs: Fps60Job[];
  done: number;
  failed: number;
  /** This iPhone can't make copies (native UNSUPPORTED or caps): why. */
  unsupported?: string;
  /** The video a recheck is on (its swap is put right at the next start if the app ended mid-way). */
  checking?: { id: string; name: string };
}

export type Fps60Step = 'check' | 'download' | 'convert';

/** How a recheck ended: upgraded (replaced by the site's copy), none (no better copy), error (try again later), busy (a job runs: not now), skip (in line, or already 50+ fps), gone (removed). */
export type RecheckOutcome = 'upgraded' | 'none' | 'error' | 'busy' | 'skip' | 'gone';

/** Why the automatic recheck waits (fps60-auto.ts). */
export type Fps60AutoWait = 'off' | 'background' | 'network' | 'downloads' | 'active';

/** Upgrade Saved Videos to 60 fps Automatically (fps60-auto.ts), as Settings › ERO shows it. */
export interface Fps60AutoStatus {
  on: boolean;
  /** Saved videos replaced by the site's 60 fps copy so far. */
  upgraded: number;
  /** When the last one was. */
  lastAt?: number;
  /** A check runs now. */
  checking: boolean;
  /** Saved videos under 60 fps due for a check (as of the last look). */
  due: number;
  wait?: Fps60AutoWait;
}

export interface Fps60Status {
  /** The app build has the copy maker (fps60Convert). */
  available: boolean;
  /** This iPhone can make copies (false also when not available). */
  supported: boolean;
  /** Settings › ERO › Save Videos at 60 fps. */
  on: boolean;
  running?: { id: string; name: string; title: string; step: Fps60Step; done: number };
  /** Jobs in line, the running one not counted. */
  waiting: number;
  /** Every video in line, running one included, as "id/name" (the Downloads screen counts the rest). */
  queued: string[];
  done: number;
  failed: number;
  /** Why the next job waits (when it does). */
  wait?: Fps60Wait;
  /** Why the feature can't run here (needs the next build / this iPhone can't). */
  why?: string;
  /** The automatic recheck is on one saved video (not a job: never counted in `waiting`). */
  rechecking?: { id: string; name: string; step: 'check' | 'download'; done: number };
  /** Upgrade Saved Videos to 60 fps Automatically (added by core-runners.ts). */
  auto?: Fps60AutoStatus;
}

/** The downloads folder, for the swap after a re-download (paths are plain ids and names). */
export interface Fps60Folder {
  /**
   * Puts `tempId/name` in place of `id/name`; the old file goes only once the new one is there. Throws on failure (the
   * old file back in place). `keepOld`: the old file stays aside until dropOld (the new one measured right) or
   * restoreOld (it didn't).
   */
  replace(tempId: string, id: string, name: string, keepOld?: boolean): void;
  /** The old file kept aside by replace(…, true) is deleted. */
  dropOld(id: string, name: string): void;
  /** The old file kept aside by replace(…, true) goes back in place of the new one. */
  restoreOld(id: string, name: string): void;
  /** Deletes a whole side folder (never a download's own: callers pass f60- ids only). */
  removeFolder(id: string): void;
  /** Every folder name in the downloads folder. */
  folders(): string[];
  /** After a swap cut off by the app ending: the old file back if the new one never got in place, else its copy gone. */
  recover(id: string, name: string): void;
}

export interface Fps60Deps {
  /** The core's handlers (media.downloads, media.post, media.video, media.downloadUpdate, media.prefs, media.downloadPace). */
  call<T>(method: string, args?: Record<string, unknown>): Promise<T>;
  /** The copy maker; null on app builds without it. */
  native: Fps60Native | null;
  /** The native downloader (re-downloads, measuring; `active` = its running ids, for leftover side folders). */
  transfers: (Pick<GalleryTransfers, 'files' | 'cancel' | 'videoInfo'> & { active?(): Promise<string[]> }) | null;
  /** Null: no swap possible, so no re-download (straight to making a copy). */
  folder: Fps60Folder | null;
  store: { read(): Promise<string | null>; write(text: string): Promise<void> };
  timers: Timers;
  now(): number;
  /** A download of this post is in the download queue (running or waiting). */
  downloading(id: string): boolean;
  /** "Download on Wi-Fi only" is on and the phone is on cellular: re-downloads wait. */
  wifiBlocked(): boolean;
  /** Cellular may be used for downloads (the queue's own setting). */
  cellularOk(): boolean;
  problem(p: ProblemNote): void;
  log(level: 'info' | 'warn', message: string): void;
  /** The status changed (the page redraws). */
  changed(): void;
  /** A download's file was replaced or re-measured (its tile pill redraws). */
  measured(id: string): void;
  /** A job runs (keeps the app running with the screen off, like downloads). */
  busy(on: boolean): void;
  /** Something moved (the keep-alive's stall check). */
  moved(): void;
}

const reasonOf = (err: unknown): string | undefined => {
  const r = (err as { detail?: { reason?: unknown } } | null)?.detail?.reason;
  return typeof r === 'string' ? r : undefined;
};
const codeOf = (err: unknown): string => {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : 'FAILED';
};
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const plainId = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(s);
const plainName = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9._-]{1,120}$/.test(s) && !s.includes('..');

/** The side folder a re-download of `id` goes into (an id the native side accepts: [A-Za-z0-9_-], at most 100). */
export function tempIdFor(id: string): string {
  const whole = `${TEMP_PREFIX}${id}`;
  if (whole.length <= 100) return whole;
  let h = 5381;
  for (let i = 0; i < id.length; i++) h = ((h * 33) ^ id.charCodeAt(i)) >>> 0;
  return `${TEMP_PREFIX}${id.slice(0, 80)}-${h.toString(36)}`;
}

/** The video's place in its post (v01.mp4 → 0), the order the download runner named them in; null for other names. */
export function videoIndexOf(name: string): number | null {
  const m = /^v(\d{1,3})\./.exec(name);
  return m ? Number(m[1]) - 1 : null;
}

/** Videos of downloads under `below` fps (measured ones only), as jobs to queue. */
export function slowVideos(list: readonly Pick<DownloadEntry, 'id' | 'files'>[], below = UPGRADE_BELOW): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = [];
  for (const d of list) for (const f of d.files) if (f.kind === 'video' && typeof f.fps === 'number' && f.fps > 0 && f.fps < below) out.push({ id: d.id, name: f.name });
  return out;
}

/** A real higher-frame-rate copy found at the source: what to download and what it should measure. */
export interface BetterCopy {
  url: string;
  headers: Record<string, string>;
  hls: boolean;
  retag?: boolean;
  fps: number;
  width?: number;
  height?: number;
}

/**
 * The HLS version to download for a real 50+ fps copy at least as big as the saved file, or null. The native saver
 * takes the stream's top version (most pixels, then frame rate): when that one is the pick (or as big and 50+ fps) the
 * stream address goes; otherwise the pick's own playlist goes, unless its sound is a separate rendition (silent alone).
 */
export function pickHlsRung(stream: Pick<MediaStream, 'url' | 'variants'>, saved: { width?: number; height?: number }, minFps = REAL_MIN_FPS): { url: string; rung: HlsRung } | null {
  const rungs = stream.variants ?? [];
  const floor = (saved.width ?? 0) * (saved.height ?? 0);
  // A version whose FRAME-RATE the playlist doesn't list never counts (its rate can't be known before downloading).
  const good = rungs.filter((r) => (r.fps ?? 0) >= minFps && pixelsOf(r) > 0 && pixelsOf(r) >= floor && playableCodecs(r.codecs));
  const pick = topRung(good);
  if (!pick) return null;
  const top = topRung(rungs);
  if (top && (top === pick || (pixelsOf(top) === pixelsOf(pick) && (top.fps ?? 0) >= minFps))) return { url: stream.url, rung: pick };
  return pick.separateAudio ? null : { url: pick.url, rung: pick };
}

/** Measured facts that are a real upgrade over `saved`: 50+ fps at the same or a larger size. */
export function isRealUpgrade(m: VideoFacts | null | undefined, saved: { width?: number; height?: number }, minFps = REAL_MIN_FPS): boolean {
  if (!m || !(m.width > 0) || !(m.height > 0) || !((m.fps ?? 0) >= minFps)) return false;
  return m.width * m.height >= (saved.width ?? 0) * (saved.height ?? 0);
}

function cleanJobs(v: unknown): Fps60Job[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: Fps60Job[] = [];
  for (const x of v) {
    if (!isObj(x) || !plainId(x.id) || !plainName(x.name)) continue;
    const key = `${x.id}/${x.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const wait = typeof x.wait === 'string' && ['charger', 'heat', 'paused', 'busy', 'wifi', 'download', 'crashed'].includes(x.wait) ? (x.wait as Fps60Wait) : undefined;
    out.push({
      id: x.id,
      name: x.name,
      added: typeof x.added === 'number' ? x.added : 0,
      ...(x.auto === true ? { auto: true } : {}),
      ...(typeof x.checked === 'number' ? { checked: x.checked } : {}),
      ...(wait ? { wait } : {}),
      ...(typeof x.retryAt === 'number' ? { retryAt: x.retryAt } : {}),
    });
  }
  return out;
}

class Stop extends Error {
  constructor() {
    super('stopped');
  }
}

/** The job running now. */
interface Running {
  job: Fps60Job;
  step: Fps60Step;
  done: number;
  title: string;
  /** The download it belongs to was removed: end it. */
  stopped: boolean;
  /** Its re-download's side folder, while one runs. */
  tempId?: string;
  /** An automatic recheck (`recheck`), not a job in the line. */
  recheck?: boolean;
}

export function createFps60Queue(d: Fps60Deps) {
  let file: QueueFile = { schemaVersion: 1, jobs: [], done: 0, failed: 0 };
  let loaded: Promise<void> | null = null;
  let settingOn = true;
  let caps: { supported: boolean; why?: string } | null = null;
  let running: Running | null = null;
  let wakeTimer: unknown = null;
  let pumping = false;

  // ---- the file ----
  let writing = false;
  let writeAgain = false;
  const writeNow = async (): Promise<void> => {
    if (writing) {
      writeAgain = true;
      return;
    }
    writing = true;
    try {
      do {
        writeAgain = false;
        await d.store.write(JSON.stringify(file));
      } while (writeAgain);
    } catch (err) {
      d.log('warn', `60 fps copies: the queue wasn't saved (${messageOf(err)})`);
    } finally {
      writing = false;
    }
  };
  let changeTimer: unknown = null;
  /** The line changed: written, and the page told. */
  const changed = (): void => {
    void writeNow();
    notify();
  };
  /** Only the status moved (progress): the page told, nothing written. */
  const notify = (): void => {
    if (changeTimer !== null) return;
    changeTimer = d.timers.set(200, () => {
      changeTimer = null;
      d.changed();
    });
  };

  const load = (): Promise<void> =>
    (loaded ??= (async () => {
      const text = await d.store.read().catch(() => null);
      if (text) {
        try {
          const o = JSON.parse(text) as Partial<QueueFile> | null;
          if (isObj(o)) {
            file = {
              schemaVersion: 1,
              jobs: cleanJobs(o.jobs),
              done: typeof o.done === 'number' && o.done >= 0 ? o.done : 0,
              failed: typeof o.failed === 'number' && o.failed >= 0 ? o.failed : 0,
              ...(typeof o.unsupported === 'string' && o.unsupported ? { unsupported: o.unsupported } : {}),
              ...(isObj(o.checking) && plainId(o.checking.id) && plainName(o.checking.name) ? { checking: { id: o.checking.id, name: o.checking.name } } : {}),
            };
          }
        } catch {
          d.log('warn', '60 fps copies: the queue file was unreadable; starting empty');
        }
      }
      settingOn = (await d.call<Pick<MediaPrefs, 'saveAt60'> | null>('media.prefs').catch(() => null))?.saveAt60 !== false;
      // Side folders of re-downloads cut off by a restart (no native download runs in them now): gone.
      if (d.folder && d.transfers) {
        const active = new Set((await d.transfers.active?.().catch((): string[] => [])) ?? []);
        for (const n of d.folder.folders()) {
          if (!n.startsWith(TEMP_PREFIX) || active.has(n)) continue;
          try {
            // A swap may have been cut off between its two moves: the job is still in line, its old file is put back.
            for (const j of [...file.jobs, ...(file.checking ? [file.checking] : [])]) if (tempIdFor(j.id) === n) d.folder.recover(j.id, j.name);
            d.folder.removeFolder(n);
          } catch {
            // tried again next launch
          }
        }
      }
      // A recheck cut off by the app ending: its side folder (above) is gone, the old file is back if it had to be.
      if (file.checking) {
        const c = file.checking;
        try {
          d.folder?.recover(c.id, c.name);
        } catch {
          // a hidden leftover beside the download
        }
        delete file.checking;
        void writeNow();
      }
      if (d.native && !file.unsupported) {
        caps = await d.native.caps().catch(() => null);
        if (caps && !caps.supported) stopAll(caps.why || UNSUPPORTED_DEFAULT);
      }
    })());

  const stopAll = (why: string): void => {
    const first = !file.unsupported;
    file.unsupported = why;
    file.jobs = running ? file.jobs.filter((j) => j === running?.job) : [];
    if (first) d.log('warn', `60 fps copies: ${why} Every waiting job stopped.`);
    changed();
  };

  const status = (): Fps60Status => {
    const available = d.native !== null;
    const supported = available && !file.unsupported;
    // A recheck holds the slot but isn't a job: the line's own status reads as if nothing ran.
    const job = running && !running.recheck ? running : null;
    const head = file.jobs.find((j) => j !== running?.job);
    const wait = !job && head ? (head.wait ?? (d.downloading(head.id) ? 'download' : undefined)) : undefined;
    const rc = running?.recheck ? running : null;
    return {
      available,
      supported,
      on: settingOn,
      ...(job ? { running: { id: job.job.id, name: job.job.name, title: job.title, step: job.step, done: job.done } } : {}),
      ...(rc ? { rechecking: { id: rc.job.id, name: rc.job.name, step: rc.step === 'download' ? 'download' : 'check', done: rc.done } } : {}),
      waiting: file.jobs.filter((j) => j !== running?.job).length,
      queued: file.jobs.map((j) => `${j.id}/${j.name}`),
      done: file.done,
      failed: file.failed,
      ...(wait ? { wait } : {}),
      ...(!available ? { why: NEEDS_BUILD } : file.unsupported ? { why: file.unsupported } : {}),
    };
  };

  const entryOf = async (id: string): Promise<DownloadEntry | undefined> => (await d.call<DownloadEntry[]>('media.downloads').catch((): DownloadEntry[] => [])).find((x) => x.id === id);

  const problem = (entry: DownloadEntry | undefined, job: Fps60Job, code: string, message: string, detail: Record<string, string>): void => {
    const sourceId = entry?.sourceId ?? '';
    d.problem({
      id: job.id,
      sourceId,
      postId: entry?.post.id ?? '',
      title: entry?.post.title ?? '',
      code,
      message,
      detail: { 'page.step': '60 fps copy', file: job.name, ...detail },
      tries: 1,
      outcome: 'fps60',
      post: entry?.post ?? { id: '', title: '', hasVideo: true },
      at: d.now(),
    });
  };

  /** The saved file measured again, and recorded (bytes from the native answer when it has them). */
  const remeasure = async (id: string, name: string, extra: { bytes?: number; made60?: boolean; fallback?: VideoFacts }): Promise<VideoFacts | null> => {
    const m = d.transfers?.videoInfo ? await d.transfers.videoInfo(id, name).catch(() => null) : null;
    const facts = m && m.width > 0 && m.height > 0 ? m : (extra.fallback ?? null);
    await d.call('media.downloadUpdate', {
      id,
      name,
      ...(facts ? { width: facts.width, height: facts.height, ...(facts.fps && facts.fps > 0 ? { fps: facts.fps } : {}) } : {}),
      ...(extra.bytes && extra.bytes > 0 ? { bytes: extra.bytes } : {}),
      ...(extra.made60 !== undefined ? { made60: extra.made60 } : {}),
    }).catch(() => undefined);
    d.measured(id);
    return facts;
  };

  /** Step 1: the source's own higher-frame-rate copy, or null (none, no way to tell, or the site didn't answer). */
  const findBetter = async (entry: DownloadEntry, f: DownloadFile): Promise<BetterCopy | null> => {
    const index = videoIndexOf(f.name);
    if (index === null) return null;
    const det = await d.call<MediaPostDetail>('media.post', { sourceId: entry.sourceId, postId: entry.post.id, peek: true });
    const v = det?.videos?.[index];
    if (!v) return null;
    const s = await d.call<MediaStream>('media.video', { sourceId: entry.sourceId, ref: v.ref });
    if (!s?.url) return null;
    const saved = { ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) };
    if (s.type === 'hls') {
      const pick = pickHlsRung(s, saved, minFpsFor(f.fps));
      if (!pick) return null;
      return { url: pick.url, headers: s.headers ?? {}, hls: true, fps: pick.rung.fps ?? REAL_MIN_FPS, ...(pick.rung.width ? { width: pick.rung.width, height: pick.rung.height } : {}) };
    }
    if (!d.native?.remoteInfo) return null;
    const info = await d.native.remoteInfo(s.url, s.headers ?? {});
    // A plain file: its rate is read from its first bytes before anything is downloaded; unknown = left alone.
    if (!isRealUpgrade(info, saved, minFpsFor(f.fps)) || !info) return null;
    return { url: s.url, headers: s.headers ?? {}, hls: false, ...(s.retag ? { retag: true } : {}), fps: info.fps ?? REAL_MIN_FPS, width: info.width, height: info.height };
  };

  /**
   * Step 2: the better copy downloaded beside the old one, measured, swapped in, measured again in place (the old file
   * kept aside until then). 'replaced'; 'failed' (didn't download or couldn't be put in place: worth another try later);
   * 'worse' (it measured below the old one: the old file stays).
   */
  const redownload = async (r: Running, entry: DownloadEntry, f: DownloadFile, better: BetterCopy): Promise<'replaced' | 'failed' | 'worse'> => {
    const t = d.transfers;
    const folder = d.folder;
    if (!t || !folder) return 'failed';
    const tempId = tempIdFor(entry.id);
    r.step = 'download';
    r.done = 0;
    r.tempId = tempId;
    changed();
    const drop = (): void => {
      try {
        folder.removeFolder(tempId);
      } catch {
        // a leftover goes at the next start
      }
    };
    const pace = await d.call<{ connections?: number; gapMs?: number } | null>('media.downloadPace', { sourceId: entry.sourceId }).catch(() => null);
    const connections = pace?.connections ?? 2;
    let res;
    try {
      res = await t.files(
        {
          id: tempId,
          files: [{ url: better.url, headers: better.headers, name: f.name, ...(better.hls ? { hls: true } : {}), ...(better.retag ? { retag: true } : {}) }],
          // An automatic recheck is Wi-Fi only, whatever the download line allows (it never moves on to cellular).
          cellular: r.recheck ? false : d.cellularOk(),
          parallel: Math.min(4, connections),
          site: `media:${entry.sourceId}`,
          connections,
          gapMs: pace?.gapMs ?? 0,
        },
        (fraction) => {
          r.done = Math.max(0, Math.min(1, fraction));
          d.moved();
          notify();
        },
      );
    } catch (err) {
      drop();
      if (r.stopped) throw new Stop();
      d.log('warn', `60 fps copies: the site's ${better.fps} fps copy of ${entry.id}/${f.name} didn't download (${messageOf(err)}); the old file is kept`);
      return 'failed';
    }
    if (r.stopped) {
      drop();
      throw new Stop();
    }
    const saved = res.files.find((x) => x.name === f.name);
    const m = saved && t.videoInfo ? await t.videoInfo(tempId, f.name).catch(() => null) : null;
    const was = { ...(f.width ? { width: f.width } : {}), ...(f.height ? { height: f.height } : {}) };
    const min = minFpsFor(f.fps);
    if (!saved || !isRealUpgrade(m, was, min)) {
      drop();
      d.log('warn', `60 fps copies: the site's copy of ${entry.id}/${f.name} measured ${m ? `${m.width}x${m.height} at ${m.fps ?? '?'} fps` : 'nothing'}: the old file is kept`);
      return saved ? 'worse' : 'failed';
    }
    try {
      folder.replace(tempId, entry.id, f.name, true);
    } catch (err) {
      drop();
      d.log('warn', `60 fps copies: the site's copy of ${entry.id}/${f.name} couldn't be put in place (${messageOf(err)}); the old file is kept`);
      return 'failed';
    }
    // Measured again where it now is: only then does the old file go.
    const placed = t.videoInfo ? await t.videoInfo(entry.id, f.name).catch(() => null) : null;
    if (!isRealUpgrade(placed, was, min)) {
      try {
        folder.restoreOld(entry.id, f.name);
      } catch (err) {
        d.log('warn', `60 fps copies: the old file of ${entry.id}/${f.name} couldn't be put back (${messageOf(err)})`);
      }
      drop();
      d.log('warn', `60 fps copies: the site's copy of ${entry.id}/${f.name} didn't measure right in place: the old file is back`);
      return 'worse';
    }
    try {
      folder.dropOld(entry.id, f.name);
    } catch {
      // a hidden leftover; the new file is in place
    }
    drop();
    await remeasure(entry.id, f.name, { bytes: saved.bytes, made60: false, ...(placed ? { fallback: placed } : {}) });
    d.log('info', `60 fps copies: ${entry.id}/${f.name} replaced by the site's own ${Math.round(placed?.fps ?? m?.fps ?? better.fps)} fps copy`);
    return 'replaced';
  };

  /** Ends the running job and takes it out of the line. */
  const finish = (job: Fps60Job, outcome: 'done' | 'failed' | 'dropped'): void => {
    file.jobs = file.jobs.filter((j) => j !== job);
    if (outcome === 'done') file.done++;
    else if (outcome === 'failed') file.failed++;
    changed();
  };

  const waitJob = (job: Fps60Job, wait: Fps60Wait): void => {
    job.wait = wait;
    job.retryAt = d.now() + WAIT_RETRY_MS;
    // To the back of the line, so a job that can go (no charger needed: a re-download) isn't held behind it.
    file.jobs = [...file.jobs.filter((j) => j !== job), job];
    changed();
  };

  const runJob = async (job: Fps60Job): Promise<void> => {
    const entry = await entryOf(job.id);
    const f = entry?.files.find((x) => x.name === job.name && x.kind === 'video');
    if (!entry || !f) return finish(job, 'dropped'); // removed since it was queued
    const run: Running = { job, step: 'check', done: 0, title: entry.post.title, stopped: false };
    running = run;
    delete job.wait;
    delete job.retryAt;
    changed();
    if (typeof f.fps === 'number' && f.fps >= REAL_MIN_FPS) return finish(job, 'done');
    // 1-2: the site's own copy (needs the network; heavy, so it obeys Wi-Fi only).
    if (!job.checked || d.now() - job.checked > RECHECK_KEEP_MS) {
      if (d.wifiBlocked()) return waitJob(job, 'wifi');
      let better: BetterCopy | null = null;
      let clean = true;
      try {
        better = await findBetter(entry, f);
      } catch (err) {
        clean = false;
        d.log('warn', `60 fps copies: the source of ${entry.id} didn't answer (${messageOf(err)}); making a copy instead`);
      }
      if (run.stopped) throw new Stop();
      if (better && (await redownload(run, entry, f, better)) === 'replaced') return finish(job, 'done');
      if (clean) job.checked = d.now();
    }
    // 3: made on this iPhone.
    const native = d.native;
    if (!native) return waitJob(job, 'busy');
    run.step = 'convert';
    run.done = 0;
    // Copies are made only while the app is on screen (iOS refuses the GPU elsewhere), so off screen there is nothing
    // to keep the app running for: it sleeps with the copy held, and carries on when it is opened again.
    d.busy(false);
    notify();
    const r = run;
    const poll = (): void => {
      if (running !== r) return;
      void native
        .progress()
        .then((p) => {
          if (running !== r || typeof p.done !== 'number' || (p.id !== undefined && p.id !== job.id)) return;
          if (p.done > r.done) d.moved();
          r.done = Math.max(0, Math.min(1, p.done));
          notify();
        })
        .catch(() => undefined)
        .finally(() => {
          if (running === r) pollTimer = d.timers.set(PROGRESS_POLL_MS, poll);
        });
    };
    let pollTimer: unknown = d.timers.set(PROGRESS_POLL_MS, poll);
    try {
      const made = await native.convert(job.id, job.name);
      d.timers.clear(pollTimer);
      await remeasure(job.id, job.name, { ...(made.bytes ? { bytes: made.bytes } : {}), made60: true, ...(made.width && made.height ? { fallback: { width: made.width, height: made.height, fps: made.fps ?? 60 } } : {}) });
      d.log('info', `60 fps copies: made a 60 fps copy of ${job.id}/${job.name}${made.seconds ? ` in ${Math.round(made.seconds)} s` : ''}`);
      return finish(job, 'done');
    } catch (err) {
      d.timers.clear(pollTimer);
      if (run.stopped) throw new Stop();
      const code = codeOf(err);
      const wait = (code === 'PAUSED' ? PAUSE_REASONS[reasonOf(err) ?? ''] : undefined) ?? WAIT_CODES[code];
      if (wait) return waitJob(job, wait);
      if (code === 'ALREADY') {
        await remeasure(job.id, job.name, {});
        return finish(job, 'done');
      }
      if (code === 'UNSUPPORTED') {
        finish(job, 'dropped');
        return stopAll(messageOf(err) && !/^UNSUPPORTED$/.test(messageOf(err)) ? messageOf(err) : UNSUPPORTED_DEFAULT);
      }
      if (code === 'CANCELLED') return finish(job, 'dropped');
      const why = code === 'HDR' ? 'HDR videos can’t be made 60 fps on this iPhone.' : messageOf(err) || 'The 60 fps copy couldn’t be made.';
      problem(entry, job, code, why, {});
      d.log('warn', `60 fps copies: ${job.id}/${job.name} ended (${code}: ${why})`);
      return finish(job, 'failed');
    }
  };

  const schedule = (): void => {
    if (wakeTimer !== null) d.timers.clear(wakeTimer);
    wakeTimer = null;
    const times = file.jobs.map((j) => j.retryAt ?? 0).filter((t) => t > d.now());
    const blocked = file.jobs.some((j) => !j.retryAt || j.retryAt <= d.now());
    // Jobs held by a download of their post (or Wi-Fi) look again in a minute; refused ones at their time.
    const next = Math.min(blocked ? 60_000 : Infinity, ...times.map((t) => t - d.now()));
    if (Number.isFinite(next)) wakeTimer = d.timers.set(Math.max(1000, next), () => {
      wakeTimer = null;
      pump();
    });
  };

  const ready = (): Fps60Job | undefined => {
    const now = d.now();
    return file.jobs.find((j) => (!j.retryAt || j.retryAt <= now) && !d.downloading(j.id) && !(j.wait === 'wifi' && d.wifiBlocked()));
  };

  function pump(): void {
    if (pumping || running) return;
    pumping = true;
    void (async () => {
      await load();
      if (running || file.unsupported || !d.native) return;
      const job = ready();
      if (!job) {
        schedule();
        changed();
        return;
      }
      d.busy(true);
      try {
        await runJob(job);
      } catch (err) {
        if (err instanceof Stop) finish(job, 'dropped');
        else {
          // Not a refusal the native side named: the job ends with its reason kept (never retried in a loop).
          const entry = await entryOf(job.id);
          problem(entry, job, codeOf(err), messageOf(err) || 'The 60 fps copy couldn’t be made.', {});
          d.log('warn', `60 fps copies: ${job.id}/${job.name} ended (${messageOf(err)})`);
          finish(job, 'failed');
        }
      } finally {
        running = null;
        d.busy(false);
        changed();
      }
      pumping = false;
      pump();
    })().finally(() => {
      pumping = false;
    });
  }

  /** Stops the running job of `id` (the download was removed): its copy or re-download ends, the old file stays. */
  const stopRunning = (id: string): void => {
    const r = running;
    if (!r || r.job.id !== id) return;
    r.stopped = true;
    if (r.step === 'convert') void d.native?.cancel().catch(() => undefined);
    else if (r.step === 'download' && r.tempId) void d.transfers?.cancel(r.tempId, false).catch(() => undefined);
  };

  return {
    /** Reads the line and starts it (at launch, when it has jobs). */
    async start(): Promise<void> {
      await load();
      pump();
    },
    status: async (): Promise<Fps60Status> => {
      await load();
      return status();
    },
    /**
     * Queues videos of downloads. `auto`: a new download measured (the setting must be on; only ≤ 31 fps). A tap:
     * every listed video under 50 fps. Answers how many joined the line.
     */
    async add(items: readonly { id: string; name: string }[], auto: boolean): Promise<{ queued: number; status: Fps60Status }> {
      await load();
      if (!d.native) throw Object.assign(new Error(NEEDS_BUILD), { code: 'UNSUPPORTED' });
      if (file.unsupported) throw Object.assign(new Error(file.unsupported), { code: 'UNSUPPORTED' });
      if (auto && !settingOn) return { queued: 0, status: status() };
      const list = await d.call<DownloadEntry[]>('media.downloads').catch((): DownloadEntry[] => []);
      const have = new Set(file.jobs.map((j) => `${j.id}/${j.name}`));
      let queued = 0;
      for (const it of items) {
        if (!plainId(it.id) || !plainName(it.name) || have.has(`${it.id}/${it.name}`)) continue;
        const f = list.find((x) => x.id === it.id)?.files.find((x) => x.name === it.name && x.kind === 'video');
        const fps = f?.fps;
        if (typeof fps !== 'number' || !(fps > 0) || (auto ? fps > AUTO_MAX_FPS : fps >= UPGRADE_BELOW)) continue;
        have.add(`${it.id}/${it.name}`);
        file.jobs.push({ id: it.id, name: it.name, added: d.now(), ...(auto ? { auto: true } : {}) });
        queued++;
      }
      if (queued) {
        changed();
        pump();
      }
      return { queued, status: status() };
    },
    /** A download was removed: its jobs go (a running one stops; its old file was the one deleted anyway). */
    async removed(id: string): Promise<void> {
      await load();
      stopRunning(id);
      const before = file.jobs.length;
      file.jobs = file.jobs.filter((j) => j.id !== id || j === running?.job);
      if (file.jobs.length !== before) changed();
    },
    /** Settings › ERO › Save Videos at 60 fps changed: off drops the waiting jobs it queued (taps' jobs stay). */
    async setting(on: boolean): Promise<void> {
      await load();
      settingOn = on;
      if (!on) file.jobs = file.jobs.filter((j) => !j.auto || j === running?.job);
      changed();
    },
    /**
     * The automatic recheck (fps60-auto.ts): steps 1-2 for one saved video, in the line's one slot (never beside a
     * job), never a copy made. The caller decides when (Wi-Fi, app open, idle); this decides only whether it can.
     */
    async recheck(item: { id: string; name: string }): Promise<RecheckOutcome> {
      await load();
      if (pumping || running) return 'busy';
      if (!plainId(item.id) || !plainName(item.name)) return 'gone';
      if (file.jobs.some((j) => j.id === item.id && j.name === item.name)) return 'skip';
      if (!d.transfers || !d.folder) return 'skip';
      if (d.downloading(item.id)) return 'busy';
      const run: Running = { job: { id: item.id, name: item.name, added: d.now() }, step: 'check', done: 0, title: '', stopped: false, recheck: true };
      running = run;
      file.checking = { id: item.id, name: item.name };
      d.busy(true);
      try {
        const entry = await entryOf(item.id);
        const f = entry?.files.find((x) => x.name === item.name && x.kind === 'video');
        if (!entry || !f || run.stopped) return 'gone';
        if (f.made60 === true || (typeof f.fps === 'number' && f.fps >= SIXTY_FPS)) return 'skip';
        run.title = entry.post.title;
        changed();
        let better: BetterCopy | null;
        try {
          better = await findBetter(entry, f);
        } catch (err) {
          if (run.stopped) return 'gone';
          d.log('warn', `60 fps copies: the source of ${entry.id} didn't answer the recheck (${messageOf(err)})`);
          return 'error';
        }
        if (run.stopped) return 'gone';
        if (!better) return 'none';
        const r = await redownload(run, entry, f, better);
        return r === 'replaced' ? 'upgraded' : r === 'failed' ? 'error' : 'none';
      } catch (err) {
        if (err instanceof Stop) return 'gone';
        d.log('warn', `60 fps copies: the recheck of ${item.id}/${item.name} ended (${messageOf(err)})`);
        return 'error';
      } finally {
        if (running === run) running = null;
        delete file.checking;
        d.busy(false);
        changed();
        // Jobs that waited for the slot go now.
        pump();
      }
    },
    /** Power or network changed, the app came back, a download ended: waiting jobs look again now. */
    poke(): void {
      if (!loaded) return;
      for (const j of file.jobs) if (j.wait && j.wait !== 'download') j.retryAt = 0;
      pump();
    },
    /** Tests: the jobs in line. */
    jobs: (): readonly Fps60Job[] => file.jobs,
  };
}

export type Fps60Queue = ReturnType<typeof createFps60Queue>;

/**
 * The downloads folder (Library/Application Support/GalleryDownloads, the path GalleryDownloadStore.root() uses) for
 * the re-download swap, on the native file calls. The old file is moved aside first and deleted only once the new one
 * is in its place; a failed move puts it back.
 */
export function fps60Folder(fs: NativeFs, localRoot: string): Fps60Folder {
  const root = `${localRoot.replace(/\/+$/, '')}/GalleryDownloads`;
  const at = (id: string, name?: string): string => {
    if (!plainId(id) || (name !== undefined && !plainName(name))) throw new Error('Not a download file name');
    return name === undefined ? `${root}/${id}` : `${root}/${id}/${name}`;
  };
  return {
    replace(tempId, id, name, keepOld) {
      const src = at(tempId, name);
      const dest = at(id, name);
      const aside = at(id, `.${name}.f60old`);
      if (!fs.exists(src)) throw new Error('the new copy is missing');
      if (!fs.isDirectory(at(id))) throw new Error('the download’s folder is missing');
      if (fs.exists(aside)) fs.remove(aside);
      const had = fs.exists(dest);
      if (had) fs.move(dest, aside);
      try {
        fs.move(src, dest);
      } catch (err) {
        if (had) fs.move(aside, dest);
        throw err;
      }
      if (had && !keepOld) {
        try {
          fs.remove(aside);
        } catch {
          // a hidden leftover; the new file is in place
        }
      }
    },
    dropOld(id, name) {
      const aside = at(id, `.${name}.f60old`);
      if (fs.exists(aside)) fs.remove(aside);
    },
    restoreOld(id, name) {
      const dest = at(id, name);
      const aside = at(id, `.${name}.f60old`);
      if (!fs.exists(aside)) return;
      if (fs.exists(dest)) fs.remove(dest);
      fs.move(aside, dest);
    },
    recover(id, name) {
      const dest = at(id, name);
      const aside = at(id, `.${name}.f60old`);
      if (!fs.exists(aside)) return;
      if (fs.exists(dest)) fs.remove(aside);
      else fs.move(aside, dest);
    },
    removeFolder(id) {
      if (!id.startsWith(TEMP_PREFIX)) throw new Error('Only 60 fps side folders are removed here');
      const dir = at(id);
      if (fs.exists(dir)) fs.remove(dir);
    },
    folders() {
      try {
        return fs.isDirectory(root) ? fs.list(root) : [];
      } catch {
        return [];
      }
    },
  };
}
