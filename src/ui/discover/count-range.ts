/**
 * The count filter's ranges as typed or picked (count-filter.ts has the rest): text like "100+", "100-200",
 * "less than 99"; the sheet's keypad fields (At Least / Between / Less Than) both ways; the quick picks. Compiled with
 * the sheet (count-sheet.tsx), not into the scripts that only filter.
 */
import { normalizeRange, type CountRange } from './count-filter.ts';

/** How the sheet's custom entry reads a range. */
export type CountMode = 'atLeast' | 'between' | 'lessThan';

export const COUNT_PRESETS: readonly CountRange[] = [{ min: 50 }, { min: 100 }, { min: 200 }, { min: 500 }];

/**
 * A typed range: "100+", "167", "at least 100", "100-200", "100–200", "100 to 200", "<99" / "less than 99" / "under 99"
 * (= 98 or fewer), "≤98" / "at most 98" / "98 or fewer", ">99" / "more than 99" (= 100 or more). Null when it isn't one.
 */
export function parseCountRange(text: string): CountRange | null {
  const t = text
    .toLowerCase()
    .replace(/[–—−]/g, '-')
    .replace(/,/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\b(chapters?|episodes?|ch|eps?)\b\.?/g, '')
    .trim();
  let m: RegExpExecArray | null;
  const n = (s: string | undefined): number => Number(s);
  if ((m = /^(\d+) ?(?:\+|or more|and up|plus)?$/.exec(t))) return normalizeRange({ min: n(m[1]) });
  if ((m = /^(?:>=|≥|at least|min) ?(\d+)$/.exec(t))) return normalizeRange({ min: n(m[1]) });
  if ((m = /^(?:>|more than|over) ?(\d+)$/.exec(t))) return normalizeRange({ min: n(m[1]) + 1 });
  if ((m = /^(\d+) ?(?:-|to) ?(\d+)$/.exec(t))) return normalizeRange({ min: n(m[1]), max: n(m[2]) });
  if ((m = /^(?:<=|≤|at most|max|up to) ?(\d+)$/.exec(t)) || (m = /^(\d+) ?(?:or less|or fewer)$/.exec(t))) return normalizeRange({ max: n(m[1]) });
  if ((m = /^(?:<|less than|under|fewer than|below) ?(\d+)$/.exec(t))) return n(m[1]) >= 1 ? normalizeRange({ max: n(m[1]) - 1 }) : null;
  return null;
}

const digits = (s: string): number | undefined => (/^\s*\d+\s*$/.test(s) ? Number(s) : undefined);

/** The sheet's custom entry (numeric keypad fields) as a range; null while incomplete. */
export function rangeFromForm(mode: CountMode, a: string, b = ''): CountRange | null {
  const x = digits(a);
  if (x === undefined) return null;
  if (mode === 'atLeast') return normalizeRange({ min: x });
  if (mode === 'lessThan') return x >= 1 ? normalizeRange({ max: x - 1 }) : null;
  const y = digits(b);
  return y === undefined ? null : normalizeRange({ min: x, max: y });
}

/** A range back in the sheet's fields (to edit it). */
export function formOf(r: CountRange | null): { mode: CountMode; a: string; b: string } {
  if (r?.min !== undefined && r.max !== undefined) return { mode: 'between', a: String(r.min), b: String(r.max) };
  if (r?.max !== undefined) return { mode: 'lessThan', a: String(r.max + 1), b: '' };
  return { mode: 'atLeast', a: r?.min !== undefined ? String(r.min) : '', b: '' };
}
