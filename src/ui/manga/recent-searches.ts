/** Manhwa › Search's recent searches (newest first, 12 at most), kept on this device only. */
const KEY = 'tachinovel.v2.manga.recentSearches';
export const RECENT_MAX = 12;

/** The list with `q` on top (a repeat, in any case, moves up instead of showing twice). */
export function withRecent(list: readonly string[], q: string, max = RECENT_MAX): string[] {
  const t = q.trim().replace(/\s+/g, ' ');
  if (!t) return [...list];
  return [t, ...list.filter((x) => x.toLowerCase() !== t.toLowerCase())].slice(0, max);
}

export function readRecent(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}

export function writeRecent(list: readonly string[]): string[] {
  try {
    if (list.length) localStorage.setItem(KEY, JSON.stringify(list));
    else localStorage.removeItem(KEY);
  } catch {
    // storage full: kept for this run
  }
  return [...list];
}
