/**
 * The Manhwa reader's look-and-feel settings (scale, side padding, crop, background, tap extras, auto-scroll speed):
 * global defaults plus per-series overrides, kept on this device under their own key (in backups: ui-keys.ts).
 * Gap and Tap Zones keep their global default in prefs.ts (Settings › Manhwa edits them) but can be overridden per
 * series here too. Pure parsing and resolving (unit-tested); the signal and writers sit at the bottom.
 */
import { signal } from '@preact/signals';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { mangaPrefs, type MangaPrefs, type TapZones } from './prefs.ts';

export type ScaleMode = 'screen' | 'width' | 'height' | 'original' | 'smart';
export type ReaderBg = 'black' | 'white' | 'gray' | 'auto';

export interface ReaderSettings {
  gap: boolean;
  tapZones: TapZones;
  /** Paged modes: how a page fits the screen. Smart: tall pages fit the screen, wide spreads fit the height (pan across). */
  scale: ScaleMode;
  /** Webtoon: empty space on each side, percent of the width (0–25). */
  sidePad: number;
  /** Trim uniform white/black margins (paged: all sides; webtoon: the sides only, so slices still join). */
  crop: boolean;
  bg: ReaderBg;
  invertTaps: boolean;
  /** A small "3 / 20" while the bars are hidden. */
  pageNumber: boolean;
  /** Double tap zooms in (2x at the finger); single taps then wait a moment to tell. */
  doubleTapZoom: boolean;
  grayscale: boolean;
  /** Auto-scroll speed in points per second (webtoon). */
  autoSpeed: number;
}

export type SeriesOverrides = Partial<ReaderSettings>;
export interface ReaderStore {
  defaults: Partial<Omit<ReaderSettings, 'gap' | 'tapZones'>>;
  series: Record<string, SeriesOverrides>;
}

export const READER_KEY = 'tachinovel.v2.manga.reader';
export const AUTO_SPEED = { min: 20, max: 400, step: 10 } as const;
export const READER_DEFAULTS: Omit<ReaderSettings, 'gap' | 'tapZones'> = {
  scale: 'screen',
  sidePad: 0,
  crop: false,
  bg: 'black',
  invertTaps: false,
  // Off (2026-12-11): with the bars hidden the screen shows only the pages unless this is chosen.
  pageNumber: false,
  doubleTapZoom: false,
  grayscale: false,
  autoSpeed: 80,
};

const SCALES: readonly string[] = ['screen', 'width', 'height', 'original', 'smart'];
const BGS: readonly string[] = ['black', 'white', 'gray', 'auto'];
export const TAP_ZONES: readonly TapZones[] = ['edges', 'lr', 'kindle', 'edge', 'off'];
const BOOLS = ['gap', 'crop', 'invertTaps', 'pageNumber', 'doubleTapZoom', 'grayscale'] as const;

/** Only the valid fields of an override object (unknown or out-of-range values dropped). */
export function cleanOverrides(v: unknown): SeriesOverrides {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const out: SeriesOverrides = {};
  for (const k of BOOLS) if (typeof o[k] === 'boolean') out[k] = o[k];
  if (TAP_ZONES.includes(o['tapZones'] as TapZones)) out.tapZones = o['tapZones'] as TapZones;
  if (SCALES.includes(o['scale'] as string)) out.scale = o['scale'] as ScaleMode;
  if (BGS.includes(o['bg'] as string)) out.bg = o['bg'] as ReaderBg;
  const pad = o['sidePad'];
  if (typeof pad === 'number' && pad >= 0 && pad <= 25) out.sidePad = Math.round(pad);
  const sp = o['autoSpeed'];
  if (typeof sp === 'number' && sp >= AUTO_SPEED.min && sp <= AUTO_SPEED.max) out.autoSpeed = Math.round(sp);
  return out;
}

export function parseReaderStore(raw: string | null): ReaderStore {
  let v: { defaults?: unknown; series?: unknown };
  try {
    v = raw ? (JSON.parse(raw) as typeof v) : {};
  } catch {
    v = {};
  }
  const { gap: _g, tapZones: _t, ...defaults } = cleanOverrides(v.defaults);
  const series: Record<string, SeriesOverrides> = {};
  if (v.series && typeof v.series === 'object')
    for (const [id, o] of Object.entries(v.series as Record<string, unknown>)) {
      const c = cleanOverrides(o);
      if (Object.keys(c).length) series[id] = c;
    }
  return { defaults, series };
}

/** What the reader uses for a series: built-in defaults < global (prefs.ts gap/tap zones + defaults) < the series' own. */
export function resolveReader(prefs: Pick<MangaPrefs, 'gap' | 'tapZones'>, store: ReaderStore, id: string): ReaderSettings {
  return { ...READER_DEFAULTS, ...store.defaults, gap: prefs.gap, tapZones: prefs.tapZones, ...store.series[id] };
}

/** A setting written for all series (scope 'all': the global default) or for one series (scope = its id). */
export function withSetting(store: ReaderStore, scope: string, patch: SeriesOverrides): ReaderStore {
  const clean = cleanOverrides(patch);
  if (scope === 'all') {
    const { gap: _g, tapZones: _t, ...rest } = clean;
    return { ...store, defaults: { ...store.defaults, ...rest } };
  }
  return { ...store, series: { ...store.series, [scope]: { ...store.series[scope], ...clean } } };
}

export function withoutSeries(store: ReaderStore, id?: string): ReaderStore {
  if (id === undefined) return { ...store, series: {} };
  const { [id]: _drop, ...series } = store.series;
  return { ...store, series };
}

function read(): ReaderStore {
  try {
    return parseReaderStore(localStorage.getItem(READER_KEY));
  } catch {
    return parseReaderStore(null);
  }
}

export const readerStore = signal<ReaderStore>(read());
// A restore wrote the backup's reader settings back: use them from now on.
onBackupRestored(() => (readerStore.value = read()));

function save(next: ReaderStore): void {
  readerStore.value = next;
  try {
    localStorage.setItem(READER_KEY, JSON.stringify(next));
  } catch {
    // storage full: kept for this run
  }
}

/** For all series: gap and tap zones go to prefs.ts (Settings › Manhwa shows them), the rest to the defaults here. */
export function setReaderSetting(scope: string, patch: SeriesOverrides, setPrefs: (p: Partial<MangaPrefs>) => void): void {
  if (scope === 'all') {
    const p: Partial<MangaPrefs> = {};
    if (patch.gap !== undefined) p.gap = patch.gap;
    if (patch.tapZones !== undefined) p.tapZones = patch.tapZones;
    if (Object.keys(p).length) setPrefs(p);
  }
  save(withSetting(readerStore.peek(), scope, patch));
}

/**
 * A migrated series ("sourceId:key" → the target's): its reading mode (prefs.perSeries) and its own reader settings
 * move with it; the target's own, if it had any, win.
 */
export function moveSeriesSettings(from: string, to: string, setPrefs: (p: Partial<MangaPrefs>) => void): void {
  if (from === to) return;
  const per = mangaPrefs.peek().perSeries;
  const mode = per[from];
  if (mode !== undefined) {
    const { [from]: _gone, ...rest } = per;
    setPrefs({ perSeries: { ...rest, ...(rest[to] === undefined ? { [to]: mode } : {}) } });
  }
  const store = readerStore.peek();
  const own = store.series[from];
  if (own) {
    const { [from]: _old, ...series } = store.series;
    save({ ...store, series: { ...series, ...(series[to] === undefined ? { [to]: own } : {}) } });
  }
}

export function resetSeriesSettings(id?: string): void {
  save(withoutSeries(readerStore.peek(), id));
}

export const readerSettingsFor = (id: string): ReaderSettings => resolveReader(mangaPrefs.value, readerStore.value, id);
