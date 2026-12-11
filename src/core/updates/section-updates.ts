/**
 * Update checks for the Manhwa and Anime libraries (personal flavor), next to Web Novels' own check: the same
 * BGAppRefreshTask (BackgroundRefresh.swift → updates.backgroundCheck) runs them, and the pull-to-refresh of each
 * section's Updates screen runs the same check (round-robin.ts) right away.
 *
 * Per section (Settings › Manhwa / Settings › Anime › Update Checks):
 *   synced  <section>/update-settings.json   on/off, how often, Wi-Fi only, ongoing series only, skip unstarted /
 *                                            unread series and chosen categories (follows iCloud)
 *   local   <section>/update-state.json      where the round robin stopped, when the pass began, and what was found
 *                                            since Updates was last opened (the notification's running total)
 * A background run checks a section when it is on, due (its interval since the pass began, or a pass a deadline cut
 * short), and on Wi-Fi when that is asked. Sources turned off or no longer installed are never checked (the services
 * leave them out of their units). Pure parts are unit-tested (tests/section-updates.test.ts).
 *
 * Web Novels (both flavors) keep the same two files under novels/ for their background check (Settings › Library ›
 * Updates: Check in the Background, How Often, Only on Wi-Fi): v1's whole-library check runs when on and due; its
 * state is just when the last run began and whether it finished (no round robin, no running total: native words the
 * notice from the check's own count). refreshHours() turns every section's settings into when iOS is asked for the
 * next background run (BackgroundRefresh.swift).
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { RoundRobinResult } from './round-robin.ts';

export type UpdateSection = 'manga' | 'anime';
export const UPDATE_SECTIONS: readonly UpdateSection[] = ['manga', 'anime'];
/** The sections with update-check settings: Manhwa, Anime and Web Novels (whose check is v1's). */
export type SettingsSection = UpdateSection | 'novels';

/**
 * How often (hours). Web Novels' background check asks iOS for a run every 4 hours (BackgroundRefresh.schedule), so 4 h
 * is the shortest step; iOS picks the actual times (more often for an app used daily).
 */
export const UPDATE_INTERVALS_H: readonly number[] = [4, 6, 12, 24, 48, 168];

export interface SectionUpdateSettings {
  /** Check in the background (the pull-to-refresh works either way). */
  enabled: boolean;
  intervalHours: number;
  /** Background checks only on Wi-Fi. */
  wifiOnly: boolean;
  /** Skip series the source marks completed / finished (background and pull-to-refresh). */
  ongoingOnly: boolean;
  /** Skip series not started (no chapter / episode read or watched, none opened). Manhwa and Anime. */
  skipUnstarted: boolean;
  /** Skip series that still have unread chapters / unwatched episodes (catch up first). Manhwa and Anime. */
  skipUnread: boolean;
  /** Manhwa categories never checked, by name ('' = Default). Anime has the same per list (its lists' own switch). */
  skipCategories: string[];
}

export const DEFAULT_UPDATE_SETTINGS: SectionUpdateSettings = { enabled: true, intervalHours: 6, wifiOnly: false, ongoingOnly: false, skipUnstarted: false, skipUnread: false, skipCategories: [] };
/** Web Novels: every background run, as before the setting existed (the skip settings aren't offered for novels). */
export const NOVEL_UPDATE_SETTINGS: SectionUpdateSettings = { enabled: true, intervalHours: 4, wifiOnly: false, ongoingOnly: false, skipUnstarted: false, skipUnread: false, skipCategories: [] };

export { skipForUpdate, type UpdateSkipFacts, type UpdateSkipRules } from './skip.ts';
const defaultsFor = (s: SettingsSection): SectionUpdateSettings => (s === 'novels' ? NOVEL_UPDATE_SETTINGS : DEFAULT_UPDATE_SETTINGS);

/** With every section off, iOS is still asked once a day (the app-update check rides the same background run). */
export const IDLE_REFRESH_HOURS = 24;

/**
 * When to ask iOS for the next background run (hours from `now`): the soonest any section that is on becomes due
 * (now = due, floored at 1 h), else IDLE_REFRESH_HOURS. iOS treats it as "not before"; the core still decides at the
 * run which sections are due (dueReason).
 */
export function refreshHours(sections: readonly { settings: SectionUpdateSettings; state: SectionRunState }[], now: number): number {
  let soonest = Infinity;
  for (const { settings, state } of sections) {
    if (!settings.enabled) continue;
    const dueAt = state.passStartedAt === undefined || state.passComplete === false ? now : state.passStartedAt + settings.intervalHours * 3_600_000;
    soonest = Math.min(soonest, (dueAt - now) / 3_600_000);
  }
  return soonest === Infinity ? IDLE_REFRESH_HOURS : Math.max(1, Math.round(soonest * 100) / 100);
}

/** The state after a Web Novels background check: when it began and whether it finished in the time budget. */
export function afterNovelRun(state: SectionRunState, startedAt: number, finished: boolean, now: number): SectionRunState {
  return { ...state, passStartedAt: startedAt, passComplete: finished, lastRunAt: now };
}

export interface PendingNotice {
  items: number;
  series: string[];
  names: Record<string, string>;
}

export interface SectionRunState {
  schemaVersion: 1;
  cursor?: string;
  /** When the current (or last) pass over the library began. */
  passStartedAt?: number;
  /** The last pass got through every series (a deadline cut it short otherwise: the next run goes on). */
  passComplete?: boolean;
  lastRunAt?: number;
  /** Found since the new list was last opened (updates.sections.seen clears it): the notification's numbers. */
  pending: PendingNotice;
}

export type DueReason = 'due' | 'off' | 'not-due' | 'needs-wifi';

/** Network as native reports it to the background run; anything else counts as unknown (no Wi-Fi-only checks). */
export type NetworkKind = 'wifi' | 'cellular' | 'none';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const MAX_PENDING_SERIES = 200;

export function cleanUpdateSettings(v: unknown, base: SectionUpdateSettings = DEFAULT_UPDATE_SETTINGS): SectionUpdateSettings {
  const o = isObj(v) ? v : {};
  const bool = (k: 'enabled' | 'wifiOnly' | 'ongoingOnly' | 'skipUnstarted' | 'skipUnread'): boolean => {
    const v = o[k];
    return typeof v === 'boolean' ? v : base[k];
  };
  const h = o['intervalHours'];
  return {
    enabled: bool('enabled'),
    intervalHours: typeof h === 'number' && UPDATE_INTERVALS_H.includes(h) ? h : base.intervalHours,
    wifiOnly: bool('wifiOnly'),
    ongoingOnly: bool('ongoingOnly'),
    skipUnstarted: bool('skipUnstarted'),
    skipUnread: bool('skipUnread'),
    skipCategories: Array.isArray(o['skipCategories'])
      ? [...new Set((o['skipCategories'] as unknown[]).filter((c): c is string => typeof c === 'string' && c.length <= 60))].slice(0, 100)
      : [...base.skipCategories],
  };
}

export function emptyRunState(): SectionRunState {
  return { schemaVersion: 1, pending: { items: 0, series: [], names: {} } };
}

export function cleanRunState(v: unknown): SectionRunState {
  if (!isObj(v) || v['schemaVersion'] !== 1) return emptyRunState();
  const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const p = isObj(v['pending']) ? v['pending'] : {};
  const series = Array.isArray(p['series']) ? p['series'].filter((s): s is string => typeof s === 'string').slice(0, MAX_PENDING_SERIES) : [];
  const names: Record<string, string> = {};
  if (isObj(p['names'])) for (const [k, n] of Object.entries(p['names'])) if (typeof n === 'string' && series.includes(k)) names[k] = n.slice(0, 200);
  const out: SectionRunState = { schemaVersion: 1, pending: { items: Math.max(0, Math.floor(num(p['items']) ?? 0)), series, names } };
  if (typeof v['cursor'] === 'string') out.cursor = v['cursor'];
  const started = num(v['passStartedAt']);
  if (started !== undefined) out.passStartedAt = started;
  if (typeof v['passComplete'] === 'boolean') out.passComplete = v['passComplete'];
  const last = num(v['lastRunAt']);
  if (last !== undefined) out.lastRunAt = last;
  return out;
}

/** Whether a background run checks this section now. */
export function dueReason(s: SectionUpdateSettings, state: SectionRunState, now: number, network?: string): DueReason {
  if (!s.enabled) return 'off';
  if (s.wifiOnly && network !== 'wifi') return 'needs-wifi';
  if (state.passStartedAt === undefined) return 'due';
  // A pass the time budget cut short goes on at the next run.
  if (state.passComplete === false) return 'due';
  return now - state.passStartedAt >= s.intervalHours * 3_600_000 ? 'due' : 'not-due';
}

/**
 * The state after a run. `fullPass`: the run started from the beginning of the order (pull-to-refresh), so its own
 * start time begins the pass; a background run that continues an unfinished pass keeps that pass's start time.
 * `notify`: what it found joins the notification's running total (background runs; a pull-to-refresh happens on the
 * Updates screen itself, so the owner already sees it).
 */
export function afterRun(state: SectionRunState, r: RoundRobinResult, now: number, o: { fullPass: boolean; notify: boolean }): SectionRunState {
  const continuing = !o.fullPass && state.passComplete === false && state.passStartedAt !== undefined;
  const add = o.notify ? r : { newItems: 0, series: [] as string[], names: {} as Record<string, string> };
  const series = [...new Set([...state.pending.series, ...add.series])].slice(-MAX_PENDING_SERIES);
  const names: Record<string, string> = {};
  for (const k of series) {
    const n = add.names[k] ?? state.pending.names[k];
    if (n) names[k] = n;
  }
  const next: SectionRunState = {
    schemaVersion: 1,
    passStartedAt: continuing ? state.passStartedAt : now,
    passComplete: r.complete,
    lastRunAt: now,
    pending: { items: state.pending.items + add.newItems, series, names },
  };
  if (r.cursor !== undefined) next.cursor = r.cursor;
  return next;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "3 new chapters in 2 series" / "2 new episodes of <show>"; null when nothing is waiting. */
export function updateNotice(section: UpdateSection, p: PendingNotice): { title: string; body: string } | null {
  if (p.items <= 0) return null;
  const what = section === 'manga' ? plural(p.items, 'new chapter', 'new chapters') : plural(p.items, 'new episode', 'new episodes');
  const title = section === 'manga' ? 'Manhwa' : 'Anime';
  const only = p.series.length === 1 ? p.names[p.series[0] as string] : undefined;
  if (only) return { title, body: `${what} of ${only}` };
  if (p.series.length <= 1) return { title, body: `${what} in your library` };
  const where = section === 'manga' ? plural(p.series.length, 'series', 'series') : plural(p.series.length, 'show', 'shows');
  return { title, body: `${what} in ${where}` };
}

/** The two files of one section, read fresh each time (the settings follow iCloud). */
export class SectionUpdateStore {
  private readonly synced: FileStore;
  private readonly local: FileStore;
  private writing: Promise<void> = Promise.resolve();

  constructor(stores: { synced: FileStore; local: FileStore }) {
    this.synced = stores.synced;
    this.local = stores.local;
  }

  private static settingsPath = (s: SettingsSection): string => `${s}/update-settings.json`;
  private static statePath = (s: SettingsSection): string => `${s}/update-state.json`;

  private async readJson(store: FileStore, path: string): Promise<unknown> {
    const text = await store.readText(path).catch(() => null);
    if (!text) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }

  private write(store: FileStore, section: SettingsSection, path: string, value: unknown): Promise<void> {
    const run = this.writing.catch(() => undefined).then(async () => {
      try {
        store.mkdirp(section);
      } catch {
        // already there
      }
      await store.writeText(path, JSON.stringify(value));
    });
    this.writing = run;
    return run;
  }

  async settings(section: SettingsSection): Promise<SectionUpdateSettings> {
    return cleanUpdateSettings(await this.readJson(this.synced, SectionUpdateStore.settingsPath(section)), defaultsFor(section));
  }

  async setSettings(section: SettingsSection, patch: unknown): Promise<SectionUpdateSettings> {
    const next = cleanUpdateSettings(patch, await this.settings(section));
    await this.write(this.synced, section, SectionUpdateStore.settingsPath(section), { schemaVersion: 1, ...next });
    return next;
  }

  async state(section: SettingsSection): Promise<SectionRunState> {
    return cleanRunState(await this.readJson(this.local, SectionUpdateStore.statePath(section)));
  }

  async setState(section: SettingsSection, state: SectionRunState): Promise<void> {
    await this.write(this.local, section, SectionUpdateStore.statePath(section), state);
  }

  /** Updates was opened: the notification's running total starts over. */
  async seen(section: UpdateSection): Promise<void> {
    const st = await this.state(section);
    if (st.pending.items === 0 && st.pending.series.length === 0) return;
    await this.setState(section, { ...st, pending: { items: 0, series: [], names: {} } });
  }
}

export function isUpdateSection(v: unknown): v is UpdateSection {
  return v === 'manga' || v === 'anime';
}

export function isSettingsSection(v: unknown): v is SettingsSection {
  return v === 'novels' || isUpdateSection(v);
}
