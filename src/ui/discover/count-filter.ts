/**
 * The chapter / episode count filter (owner, 2026-12-11): Manhwa's Browse grid, search, genre grids and Library, and
 * Anime's search, genre grids and Library show only series with at least N, between A and B, or fewer than N
 * chapters (episodes). This file is the pure part: the ranges, their labels, matching, and the filter each screen
 * type keeps (persisted, one per screen type). Counts and the background counting: count-cache.ts; the chip:
 * count-chip.tsx; the sheet: count-sheet.tsx.
 *
 * A range is inclusive: { min: 100 } = 100 or more, { min: 100, max: 200 } = 100 to 200, { max: 98 } = 98 or fewer
 * ("less than 99" is stored as max 98 and labelled "≤ 98", so the chip says exactly what passes).
 */
import { signal } from '@preact/signals';

export interface CountRange {
  min?: number;
  max?: number;
}

export type CountUnit = 'ch' | 'ep';

const LIMIT = 99_999;
const UNIT_WORD: Record<CountUnit, [string, string]> = { ch: ['chapter', 'chapters'], ep: ['episode', 'episodes'] };

const whole = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(LIMIT, Math.floor(v)) : undefined);

/** Whole numbers, min ≤ max (swapped if typed the other way), no "at least 0"; null when it lets everything through. */
export function normalizeRange(r: CountRange | null | undefined): CountRange | null {
  if (!r) return null;
  let min = whole(r.min);
  let max = whole(r.max);
  if (min === 0) min = undefined;
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
  if (min === undefined && max === undefined) return null;
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
}

/** Whether a count passes; undefined while the count isn't known (never a guess). */
export function countPasses(r: CountRange | null, n: number | undefined): boolean | undefined {
  if (!r) return true;
  if (n === undefined) return undefined;
  return (r.min === undefined || n >= r.min) && (r.max === undefined || n <= r.max);
}

export const sameRange = (a: CountRange | null | undefined, b: CountRange | null | undefined): boolean => (a?.min ?? null) === (b?.min ?? null) && (a?.max ?? null) === (b?.max ?? null);

/** "100+ ch", "100–200 ch", "≤ 98 ch" (chip); `long`: "100 or more chapters", "100 to 200 chapters", "98 or fewer chapters". */
export function rangeLabel(r: CountRange, unit: CountUnit, long = false): string {
  const [one, many] = UNIT_WORD[unit];
  if (long) {
    if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? `Exactly ${r.min} ${r.min === 1 ? one : many}` : `${r.min} to ${r.max} ${many}`;
    if (r.max !== undefined) return `${r.max} or fewer ${r.max === 1 ? one : many}`;
    return `${r.min ?? 0} or more ${many}`;
  }
  if (r.min !== undefined && r.max !== undefined) return r.min === r.max ? `${r.min} ${unit}` : `${r.min}–${r.max} ${unit}`;
  if (r.max !== undefined) return `≤ ${r.max} ${unit}`;
  return `${r.min ?? 0}+ ${unit}`;
}

/**
 * How many chapters (episodes) a list has, the way a reader counts them: one per chapter number (several uploads of
 * chapter 12 by different groups are one chapter), plus each one without a number. Locked ones count: they exist.
 */
export function countChapters(list: readonly { number?: number | undefined }[]): number {
  const nums = new Set<number>();
  let other = 0;
  for (const c of list) {
    if (typeof c.number === 'number' && Number.isFinite(c.number)) nums.add(c.number);
    else other++;
  }
  return nums.size + other;
}

/** "167 ch" / "1 ep" on a tile. */
export const countLabel = (n: number, unit: CountUnit): string => `${n > 9999 ? '9999+' : n} ${unit}`;

// ---- the filter each screen type keeps ----

/** Screen types with their own filter (Browse's groups share one). */
export type CountScreen = 'manga.browse' | 'manga.search' | 'manga.genre' | 'manga.library' | 'anime.search' | 'anime.genre' | 'anime.library' | 'anime.feed';

const FILTERS_KEY = 'tachinovel.v2.countFilters';

function readFilters(): Partial<Record<CountScreen, CountRange>> {
  try {
    const raw = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? '{}') as Record<string, CountRange>;
    const out: Partial<Record<CountScreen, CountRange>> = {};
    for (const [k, v] of Object.entries(raw)) {
      const r = normalizeRange(v);
      if (r) out[k as CountScreen] = r;
    }
    return out;
  } catch {
    return {};
  }
}

/** The filters by screen type (Manhwa and Anime each load their own copy of this module; their keys don't overlap). */
export const countFilters = signal<Partial<Record<CountScreen, CountRange>>>(readFilters());

export function setCountFilter(screen: CountScreen, r: CountRange | null): void {
  const range = normalizeRange(r);
  // From storage: the other section's copy of this module may have written its own screens since.
  const next = { ...countFilters.peek(), ...readFilters() };
  if (range) next[screen] = range;
  else delete next[screen];
  countFilters.value = next;
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(next));
  } catch {
    // kept for this run
  }
}

export const countFilterOf = (screen: CountScreen): CountRange | null => countFilters.value[screen] ?? null;
