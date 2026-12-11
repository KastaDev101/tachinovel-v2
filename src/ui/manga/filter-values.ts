/**
 * How the manga filter sheet keeps its picks (source.tsx) so core-adapter.ts can turn them into the core's filter
 * values. One plain value per filter id (`Record<string, string | string[]>`, so the URL-free list calls stay simple):
 * - select / sort / text: the string;
 * - multi: the picked option values; with canExclude an excluded value carries the EXCLUDED prefix;
 * - check: '1' on, '-1' excluded (canExclude), missing = off;
 * - range: [from, to] as typed ('' = open end).
 * A filter with nothing picked has no entry.
 */

export type MangaFilterPicks = Record<string, string | string[]>;

/** Marks an excluded option in a multi filter's list (never part of a real option id). */
export const EXCLUDED = '\u0000';

export type TriState = 'none' | 'include' | 'exclude';

/** An option's state in a multi filter's picks. */
export function triState(picked: readonly string[], value: string): TriState {
  if (picked.includes(value)) return 'include';
  if (picked.includes(EXCLUDED + value)) return 'exclude';
  return 'none';
}

/** Next tap: off → included → excluded (only when the filter can exclude) → off. */
export function cycleTri(picked: readonly string[], value: string, canExclude: boolean): string[] {
  const rest = picked.filter((v) => v !== value && v !== EXCLUDED + value);
  const s = triState(picked, value);
  if (s === 'none') return [...rest, value];
  if (s === 'include' && canExclude) return [...rest, EXCLUDED + value];
  return rest;
}

/** Included and excluded option values of a multi filter's picks. */
export function splitTri(picked: readonly string[]): { included: string[]; excluded: string[] } {
  return {
    included: picked.filter((v) => !v.startsWith(EXCLUDED)),
    excluded: picked.filter((v) => v.startsWith(EXCLUDED)).map((v) => v.slice(EXCLUDED.length)),
  };
}

/** The picks with `id` set, or removed when the value is empty (so counts and "changed" stay right). */
export function withPick(picks: MangaFilterPicks, id: string, value: string | string[]): MangaFilterPicks {
  const empty = Array.isArray(value) ? value.every((v) => v === '') : value === '';
  const { [id]: _old, ...rest } = picks;
  return empty ? rest : { ...rest, [id]: value };
}

/** A typed number of a range end, or undefined when empty or not a number. */
export function rangeEnd(v: string | undefined, decimal: boolean): number | undefined {
  if (v === undefined || v.trim() === '') return undefined;
  const n = decimal ? Number.parseFloat(v) : Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : undefined;
}
