/**
 * Manhwa reader settings and Show 18+ Titles, kept on this device. The reading mode defaults to the series' own way (webtoon strip for
 * manhwa, right-to-left for manga) unless the user picked one for that series or changed the default.
 */
import { signal } from '@preact/signals';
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

export function setMangaPrefs(patch: Partial<MangaPrefs>): void {
  const next = { ...mangaPrefs.peek(), ...patch };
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

export const MODE_LABEL: Record<ReaderMode, string> = { webtoon: 'Webtoon', ltr: 'Left to Right', rtl: 'Right to Left', double: 'Double Page' };
