/**
 * Manhwa reader settings and Show 18+ Titles, kept on this device. The reading mode defaults to the series' own way (webtoon strip for
 * manhwa, right-to-left for manga) unless the user picked one for that series or changed the default.
 */
import { signal } from '@preact/signals';
import { callCore } from '../capacitor-client.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import type { MangaViewer } from './types.ts';

export type ReaderMode = 'webtoon' | 'ltr' | 'rtl' | 'double';
export type TapZones = 'edges' | 'lr' | 'kindle' | 'edge' | 'off';

export interface MangaPrefs {
  /** 'auto' = the series' own way. */
  mode: 'auto' | ReaderMode;
  /** Space between webtoon pages. */
  gap: boolean;
  /** Pages loaded ahead of the one shown. */
  preload: number;
  tapZones: TapZones;
  keepAwake: boolean;
  /** Settings › Manhwa › Show 18+ Titles: adult titles and genres on the Browse home and in the recommendations. */
  adult: boolean;
  /** Per-series mode picked in the reader ("sourceId:key" → mode). */
  perSeries: Record<string, ReaderMode>;
  /**
   * Settings › Manhwa › Sources ★ Preferred: source ids without "-manga" (preferred.ts). Absent until the owner
   * changes it (the default six apply); kept in these prefs so a backup carries it.
   */
  preferred?: string[];
  /**
   * The categories the last Add to Library put a series in (category ids; [] = Default). The Add to Library sheet
   * starts with them checked and a long-press on Add to Library uses them straight away. Absent until first used.
   */
  lastCategories?: string[];
  /**
   * A series page's chapter list view, as the user left it ("sourceId:key" → filters and order), like Tachimanga
   * keeps it per series. Only series that differ from the default (newest first, no filter) are kept.
   */
  chapterView?: Record<string, ChapterView>;
}

/** The chapter list's order and filters on a series page. */
export interface ChapterView {
  /** Newest first (the default) or oldest first. */
  desc: boolean;
  unread: boolean;
  /** Downloaded chapters only. */
  saved: boolean;
  bookmarked: boolean;
}

export const DEFAULT_CHAPTER_VIEW: ChapterView = { desc: true, unread: false, saved: false, bookmarked: false };
const MAX_CHAPTER_VIEWS = 500;

function parseChapterViews(raw: unknown): Record<string, ChapterView> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, ChapterView> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(-MAX_CHAPTER_VIEWS)) {
    if (!v || typeof v !== 'object' || k.length > 300) continue;
    const o = v as Partial<Record<keyof ChapterView, unknown>>;
    out[k] = { desc: o.desc !== false, unread: o.unread === true, saved: o.saved === true, bookmarked: o.bookmarked === true };
  }
  return out;
}

const KEY = 'tachinovel.v2.manga.prefs';
const DEFAULTS: MangaPrefs = { mode: 'auto', gap: false, preload: 3, tapZones: 'edges', keepAwake: true, adult: true, perSeries: {} };
const MODES: readonly string[] = ['webtoon', 'ltr', 'rtl', 'double'];

export function parsePrefs(raw: string | null): MangaPrefs {
  let v: Partial<MangaPrefs>;
  try {
    v = raw ? (JSON.parse(raw) as Partial<MangaPrefs>) : {};
  } catch {
    v = {};
  }
  const per: Record<string, ReaderMode> = {};
  for (const [k, m] of Object.entries(v.perSeries ?? {})) if (MODES.includes(m)) per[k] = m;
  return {
    mode: v.mode === 'auto' || MODES.includes(v.mode as string) ? (v.mode as MangaPrefs['mode']) : DEFAULTS.mode,
    gap: typeof v.gap === 'boolean' ? v.gap : DEFAULTS.gap,
    preload: typeof v.preload === 'number' && v.preload >= 1 && v.preload <= 10 ? Math.round(v.preload) : DEFAULTS.preload,
    tapZones: (['edges', 'lr', 'kindle', 'edge', 'off'] as unknown[]).includes(v.tapZones) ? (v.tapZones as TapZones) : DEFAULTS.tapZones,
    keepAwake: typeof v.keepAwake === 'boolean' ? v.keepAwake : DEFAULTS.keepAwake,
    adult: typeof v.adult === 'boolean' ? v.adult : DEFAULTS.adult,
    perSeries: per,
    ...(Array.isArray(v.preferred) ? { preferred: v.preferred.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 80).slice(0, 200) } : {}),
    ...(Array.isArray(v.lastCategories) ? { lastCategories: v.lastCategories.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 80).slice(0, 50) } : {}),
    ...(parseChapterViews(v.chapterView) ? { chapterView: parseChapterViews(v.chapterView) } : {}),
  };
}

function read(): MangaPrefs {
  try {
    return parsePrefs(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULTS };
  }
}

export const mangaPrefs = signal<MangaPrefs>(read());
// A restore wrote the backup's prefs back: show them (and never save this run's old copy over them).
onBackupRestored(() => (mangaPrefs.value = read()));

export function setMangaPrefs(patch: Partial<MangaPrefs>): void {
  const next = { ...mangaPrefs.peek(), ...patch };
  // The home server backs up ERO only while 18+ is on (src/core/vault): tell it when the switch moves.
  if (patch.adult !== undefined && patch.adult !== mangaPrefs.peek().adult) void callCore('vault.adult', { on: patch.adult }).catch(() => undefined);
  mangaPrefs.value = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // storage full: kept for this run
  }
}

/** The mode a series opens in. */
export function modeFor(id: string, viewer: MangaViewer | undefined, prefs: MangaPrefs = mangaPrefs.peek()): ReaderMode {
  const own = prefs.perSeries[id];
  if (own) return own;
  if (prefs.mode !== 'auto') return prefs.mode;
  return viewer === 'rtl' ? 'rtl' : viewer === 'ltr' ? 'ltr' : 'webtoon';
}

export function setSeriesMode(id: string, mode: ReaderMode): void {
  setMangaPrefs({ perSeries: { ...mangaPrefs.peek().perSeries, [id]: mode } });
}

/** How a series page shows its chapters (saved per series; the default when never changed). */
export function chapterViewOf(id: string, prefs: MangaPrefs = mangaPrefs.peek()): ChapterView {
  return prefs.chapterView?.[id] ?? DEFAULT_CHAPTER_VIEW;
}

/** Keep a series page's chapter order and filters (a reopen, a relaunch and a backup bring them back). */
export function setChapterView(id: string, view: ChapterView): void {
  const cur = chapterViewOf(id);
  if (cur.desc === view.desc && cur.unread === view.unread && cur.saved === view.saved && cur.bookmarked === view.bookmarked) return;
  const all = { ...(mangaPrefs.peek().chapterView ?? {}) };
  delete all[id];
  const isDefault = view.desc && !view.unread && !view.saved && !view.bookmarked;
  if (!isDefault) all[id] = { ...view };
  // The most recently changed series last; the oldest go once there are too many.
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_CHAPTER_VIEWS))) delete all[k];
  setMangaPrefs({ chapterView: all });
}

/** A migration moves the series' chapter list view to its new id (kept when the new id already has its own). */
export function moveChapterView(from: string, to: string): void {
  if (from === to) return;
  const all = mangaPrefs.peek().chapterView ?? {};
  const view = all[from];
  if (!view) return;
  const { [from]: _gone, ...rest } = all;
  setMangaPrefs({ chapterView: rest[to] ? rest : { ...rest, [to]: view } });
}

export const MODE_LABEL: Record<ReaderMode, string> = { webtoon: 'Webtoon', ltr: 'Left to Right', rtl: 'Right to Left', double: 'Double Page' };
