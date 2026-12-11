/**
 * Every listing of a series the merged Browse screens found (discover.tsx): opening a tile remembers them, so the
 * series page can say "Also on: …" and switch source without asking every source again. Kept for this run only; a
 * series page opened some other way (library, a restored screen) looks the others up itself (also-on-sheet.tsx).
 */
import type { MangaSummary } from './types.ts';

const listings = new Map<string, readonly MangaSummary[]>();
const idOf = (m: Pick<MangaSummary, 'sourceId' | 'key'>): string => `${m.sourceId}:${m.key}`;

/** Remembers all listings of one series (each one points at the whole set). */
export function rememberSeries(items: readonly MangaSummary[]): void {
  if (items.length < 2) return;
  if (listings.size > 4000) listings.clear();
  for (const m of items) listings.set(idOf(m), items);
}

/** The other listings of the series `sourceId:key`, if a merged screen found any. */
export function otherListings(id: string): MangaSummary[] {
  return (listings.get(id) ?? []).filter((m) => idOf(m) !== id);
}
