/**
 * Range picks for select modes (Manhwa chapter list, Anime episode list): a long-press while selecting picks every
 * row between the last pick and the pressed one, in the order shown (filters and sort applied).
 */

/** The keys from `from` to `to` inclusive, in `order`'s order ([] when either is not shown). */
export function rangeKeys<K>(order: readonly K[], from: K, to: K): K[] {
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0) return [];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** `picked` plus the range from the last pick (or the pressed row itself) to the pressed row. */
export function addRange<K>(picked: ReadonlySet<K>, order: readonly K[], last: K | null, pressed: K): Set<K> {
  const next = new Set(picked);
  for (const k of rangeKeys(order, last ?? pressed, pressed)) next.add(k);
  return next;
}

/** The shown keys that are not picked. */
export function invertKeys<K>(order: readonly K[], picked: ReadonlySet<K>): K[] {
  return order.filter((k) => !picked.has(k));
}

/** Select All when not everything is selected, else none. */
export function selectAllOrNone<K>(all: readonly K[], picked: ReadonlySet<K>): Set<K> {
  return all.length > 0 && all.every((k) => picked.has(k)) ? new Set() : new Set(all);
}

/** Every shown key not selected (the rest drop). */
export function invertSelection<K>(all: readonly K[], picked: ReadonlySet<K>): Set<K> {
  return new Set(all.filter((k) => !picked.has(k)));
}
