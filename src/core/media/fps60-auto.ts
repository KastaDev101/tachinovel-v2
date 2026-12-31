/**
 * Upgrade Saved Videos to 60 fps Automatically (Settings › ERO, on by default; owner 2026-12-31: "saved videos below
 * 60 fps get rechecked for a better copy and replaced"). The one download the app makes by itself: it only ever
 * REPLACES a video he already chose to save, never adds one.
 *
 * While the app is open and idle, saved videos under 60 fps (measured, not made on this iPhone, not in the 60 fps line)
 * are rechecked ONE AT A TIME through the 60 fps queue's `recheck` (fps60.ts: the site's own copy at the same or a
 * larger size is downloaded beside the old file and swapped in only once it measures right; the old file stays on any
 * failure). Under 50 fps a 50+ fps copy counts; 50-59 fps only a copy the site says is 60 BEFORE it is downloaded (an
 * HLS version's FRAME-RATE, or a plain file's first bytes read natively): unknown or 50 = left alone, backed off.
 * A check starts only when:
 *   - the app is on screen (never in the background);
 *   - the phone is on Wi-Fi or a wire, not cellular, and the app's read-ahead allowance is 'full' (src/ui/net-policy.ts:
 *     no Low Data Mode, no Low Power Mode);
 *   - the ERO download line is empty, and no 60 fps job holds the slot;
 *   - nothing was read or played for a minute (a video, a reel, a manhwa page, a chapter, narration: `ACTIVE_METHODS`,
 *     stamped by core.ts on every page call);
 * and at least GAP_MS after the last one.
 *
 * Each video's last check is kept in media/fps60-checks.json (device only, like the downloads index it points into,
 * which backups never carry): when, what it found, and when to ask again. No better copy: again after 7, 14, 30, then
 * every 60 days; the site didn't answer or the copy didn't download: after 6 h, 1, 3, then 7 days. Videos whose
 * download was removed lose their record. Videos with no better copy still get the copy made on this iPhone exactly as
 * before (Save Videos at 60 fps queues new downloads at 31 fps or less; a tap queues any): this file never queues one.
 *
 * Pure apart from its deps (tests/fps60-auto.test.ts); core-runners.ts wires it.
 */
import type { DownloadEntry, MediaPrefs } from './service.ts';
import { SIXTY_FPS, type Fps60AutoStatus, type Fps60AutoWait, type RecheckOutcome } from './fps60.ts';
import type { Timers } from '../downloads/timers.ts';

export const CHECKS_FILE = 'media/fps60-checks.json';
const DAY = 86_400_000;
export const AUTO_TIMING = {
  /** After launch or coming back on screen: the app's own screens load first. */
  FIRST_MS: 45_000,
  /** Between two checks (gentle on the sites). */
  GAP_MS: 2 * 60_000,
  /** A blocked check looks again this often (while the app is on screen). */
  LOOK_MS: 60_000,
  /** Reading or playing in the last minute: not now. */
  QUIET_MS: 60_000,
  /** Nothing due: looks again at the earliest due time, at most this long from now. */
  MAX_SLEEP_MS: 6 * 3600_000,
};
/** No better copy at the source: asked again after these (the last repeats). */
export const NONE_BACKOFF_MS = [7 * DAY, 14 * DAY, 30 * DAY, 60 * DAY];
/** The site didn't answer, or its copy didn't download: asked again after these. */
export const ERROR_BACKOFF_MS = [6 * 3600_000, DAY, 3 * DAY, 7 * DAY];
/** An upgraded video measures 50+ fps and is never picked again; its record is kept this long for the summary. */
const UPGRADED_KEEP_MS = 365 * DAY;
const MAX_RECORDS = 20_000;

/** Page calls that mean the owner is reading or playing right now (core.ts stamps them). */
export const ACTIVE_METHODS = /^(media\.(video|progress|warmVideo)|manga\.(pages|progress\.set)|anime\.(streams|progress\.set)|chapter\.get|progress\.save|narration\.chapterText)$/;

export interface CheckRecord {
  at: number;
  result: 'upgraded' | 'none' | 'error';
  /** Checks in a row with this result (the backoff step). */
  tries: number;
  /** Not asked again before this. */
  next: number;
}

interface ChecksFile {
  schemaVersion: 1;
  /** "downloadId/fileName" → its last check. */
  items: Record<string, CheckRecord>;
  upgraded: number;
  lastAt?: number;
}

export interface Fps60AutoDeps {
  /** The core's handlers (media.downloads, media.prefs). */
  call<T>(method: string, args?: Record<string, unknown>): Promise<T>;
  queue: { recheck(item: { id: string; name: string }): Promise<RecheckOutcome>; status(): Promise<{ queued: string[] }> };
  store: { read(): Promise<string | null>; write(text: string): Promise<void> };
  timers: Timers;
  now(): number;
  /** Why a check can't start now, or null. */
  blocked(): Fps60AutoWait | null;
  log(level: 'info' | 'warn', message: string): void;
  /** The summary changed (Settings › ERO redraws). */
  changed(): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const step = (list: readonly number[], tries: number): number => list[Math.min(Math.max(tries, 1), list.length) - 1] ?? DAY;

/** The record after a check that ended `outcome` (null: forget it; undefined: leave it as it was). */
export function nextRecord(prev: CheckRecord | undefined, outcome: RecheckOutcome, now: number): CheckRecord | null | undefined {
  if (outcome === 'gone') return null;
  if (outcome === 'busy' || outcome === 'skip') return undefined;
  if (outcome === 'upgraded') return { at: now, result: 'upgraded', tries: 1, next: now + UPGRADED_KEEP_MS };
  const tries = prev?.result === outcome ? prev.tries + 1 : 1;
  return { at: now, result: outcome, tries, next: now + step(outcome === 'none' ? NONE_BACKOFF_MS : ERROR_BACKOFF_MS, tries) };
}

/**
 * Saved videos due for a check: measured under 60 fps, not made on this iPhone, not in the 60 fps line, and not
 * checked recently. Never checked first (newest download first), then the longest ago.
 */
export function dueVideos(list: readonly Pick<DownloadEntry, 'id' | 'at' | 'files'>[], items: Readonly<Record<string, CheckRecord>>, queued: ReadonlySet<string>, now: number): { id: string; name: string }[] {
  const out: { id: string; name: string; last: number; saved: number }[] = [];
  for (const d of list)
    for (const f of d.files) {
      if (f.kind !== 'video' || f.made60 === true || typeof f.fps !== 'number' || !(f.fps > 0) || f.fps >= SIXTY_FPS) continue;
      const key = `${d.id}/${f.name}`;
      const r = items[key];
      if (queued.has(key) || (r && r.next > now)) continue;
      out.push({ id: d.id, name: f.name, last: r?.at ?? 0, saved: d.at });
    }
  out.sort((a, b) => a.last - b.last || b.saved - a.saved);
  return out.map(({ id, name }) => ({ id, name }));
}

export function createFps60Auto(d: Fps60AutoDeps) {
  let file: ChecksFile = { schemaVersion: 1, items: {}, upgraded: 0 };
  let loaded: Promise<void> | null = null;
  let on = true;
  let timer: unknown = null;
  let timerAt = 0;
  let checking = false;
  let wait: Fps60AutoWait | undefined;
  let due = 0;

  const load = (): Promise<void> =>
    (loaded ??= (async () => {
      const text = await d.store.read().catch(() => null);
      if (text) {
        try {
          const o = JSON.parse(text) as unknown;
          if (isObj(o)) {
            const items: Record<string, CheckRecord> = {};
            if (isObj(o.items))
              for (const [k, v] of Object.entries(o.items)) {
                if (!isObj(v) || !/^[A-Za-z0-9_-]{1,100}\/[A-Za-z0-9._-]{1,120}$/.test(k)) continue;
                const result = v.result === 'upgraded' || v.result === 'none' || v.result === 'error' ? v.result : null;
                if (result) items[k] = { at: num(v.at), result, tries: Math.max(1, num(v.tries)), next: num(v.next) };
              }
            file = { schemaVersion: 1, items, upgraded: Math.max(0, num(o.upgraded)), ...(num(o.lastAt) ? { lastAt: num(o.lastAt) } : {}) };
          }
        } catch {
          d.log('warn', '60 fps rechecks: the checks file was unreadable; starting over');
        }
      }
      on = (await d.call<Pick<MediaPrefs, 'autoUpgrade60'> | null>('media.prefs').catch(() => null))?.autoUpgrade60 !== false;
    })());

  const save = (): void => {
    void d.store.write(JSON.stringify(file)).catch((err: unknown) => d.log('warn', `60 fps rechecks: not saved (${err instanceof Error ? err.message : String(err)})`));
  };

  /** The next look in `ms` (an earlier one already set stays, unless `replace`). */
  const arm = (ms: number, replace = false): void => {
    const at = d.now() + ms;
    if (timer !== null) {
      if (!replace && timerAt <= at) return;
      d.timers.clear(timer);
    }
    timerAt = at;
    timer = d.timers.set(Math.max(0, ms), () => {
      timer = null;
      void tick();
    });
  };
  const disarm = (): void => {
    if (timer !== null) d.timers.clear(timer);
    timer = null;
  };

  const setWait = (w: Fps60AutoWait | undefined): void => {
    if (w === wait) return;
    wait = w;
    d.changed();
  };

  /** Records of videos no longer saved go. True when any went. */
  const prune = (list: readonly DownloadEntry[]): boolean => {
    const have = new Set<string>();
    for (const x of list) for (const f of x.files) if (f.kind === 'video') have.add(`${x.id}/${f.name}`);
    let gone = false;
    for (const k of Object.keys(file.items))
      if (!have.has(k)) {
        delete file.items[k];
        gone = true;
      }
    const keys = Object.keys(file.items);
    if (keys.length > MAX_RECORDS) {
      for (const k of keys.sort((a, b) => (file.items[a]?.at ?? 0) - (file.items[b]?.at ?? 0)).slice(0, keys.length - MAX_RECORDS)) delete file.items[k];
      gone = true;
    }
    return gone;
  };

  async function tick(): Promise<void> {
    await load();
    if (!on) return setWait('off');
    if (checking) return;
    const b = d.blocked();
    if (b) {
      setWait(b);
      // Off screen nothing runs: coming back (poke) looks again.
      if (b !== 'background') arm(AUTO_TIMING.LOOK_MS);
      return;
    }
    const list = await d.call<DownloadEntry[]>('media.downloads').catch((): DownloadEntry[] | null => null);
    if (!list) return arm(AUTO_TIMING.LOOK_MS);
    if (prune(list)) save();
    const queued = new Set((await d.queue.status().catch(() => ({ queued: [] as string[] }))).queued);
    const now = d.now();
    const todo = dueVideos(list, file.items, queued, now);
    if (due !== todo.length) {
      due = todo.length;
      d.changed();
    }
    const next = todo[0];
    if (!next) {
      setWait(undefined);
      // The earliest record due again (a new slow download pokes sooner).
      const soonest = Math.min(...Object.values(file.items).map((r) => r.next).filter((t) => t > now), now + AUTO_TIMING.MAX_SLEEP_MS);
      return arm(Math.max(AUTO_TIMING.LOOK_MS, soonest - now));
    }
    // Conditions may have changed while the list was read.
    const late = d.blocked();
    if (late) {
      setWait(late);
      if (late !== 'background') arm(AUTO_TIMING.LOOK_MS);
      return;
    }
    checking = true;
    setWait(undefined);
    d.changed();
    let outcome: RecheckOutcome;
    try {
      outcome = await d.queue.recheck(next);
    } catch (err) {
      d.log('warn', `60 fps rechecks: ${next.id}/${next.name} ended (${err instanceof Error ? err.message : String(err)})`);
      outcome = 'error';
    } finally {
      checking = false;
    }
    const key = `${next.id}/${next.name}`;
    const rec = nextRecord(file.items[key], outcome, d.now());
    if (rec === null) delete file.items[key];
    else if (rec) file.items[key] = rec;
    if (outcome === 'upgraded') {
      file.upgraded++;
      file.lastAt = d.now();
      if (due > 0) due--;
      d.log('info', `60 fps rechecks: ${key} upgraded to the site's 60 fps copy (${file.upgraded} so far)`);
    }
    if (rec !== undefined) save();
    d.changed();
    arm(outcome === 'busy' ? AUTO_TIMING.LOOK_MS : AUTO_TIMING.GAP_MS);
  }

  return {
    /** At launch (a moment after): the first look after FIRST_MS. */
    async start(): Promise<void> {
      await load();
      if (on) arm(AUTO_TIMING.FIRST_MS);
      else wait = 'off';
    },
    status: (): Fps60AutoStatus => ({ on, upgraded: file.upgraded, ...(file.lastAt ? { lastAt: file.lastAt } : {}), checking, due, ...(wait ? { wait } : {}) }),
    /** Settings › ERO › Upgrade Saved Videos to 60 fps Automatically changed. Off: no new check starts. */
    async setting(value: boolean): Promise<void> {
      await load();
      on = value;
      if (on) {
        wait = undefined;
        arm(AUTO_TIMING.FIRST_MS, true);
      } else {
        disarm();
        wait = 'off';
      }
      d.changed();
    },
    /** Back on screen, Wi-Fi back, a download ended: look again soon (`soon` ms, default FIRST_MS). */
    poke(soon: number = AUTO_TIMING.FIRST_MS): void {
      if (!loaded || !on || checking) return;
      arm(soon);
    },
    /** Tests: the records. */
    records: (): Readonly<Record<string, CheckRecord>> => file.items,
  };
}

export type Fps60Auto = ReturnType<typeof createFps60Auto>;
