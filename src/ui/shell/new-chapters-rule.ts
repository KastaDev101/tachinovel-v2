/** The New Chapters rules (pure, unit-tested; src/ui/shell/new-chapters.ts uses them). */
/** The "New Chapters" filter: series with unread chapters an update check found in this window. */
export const NEW_WINDOW_MS = 7 * 86_400_000;

export type NewSection = 'novels' | 'manga' | 'anime';

/** The keys (series) with an unread found chapter inside the window. */
export function freshKeys<T>(list: readonly T[], o: { key: (u: T) => string; foundAt: (u: T) => number; unread: (u: T) => boolean; now: number }): Set<string> {
  const out = new Set<string>();
  for (const u of list) if (o.unread(u) && o.foundAt(u) > o.now - NEW_WINDOW_MS) out.add(o.key(u));
  return out;
}

/** True when something unread was found after `seenAt` (the Library tab's dot). */
export function newSince<T>(list: readonly T[], seenAt: number, o: { foundAt: (u: T) => number; unread: (u: T) => boolean }): boolean {
  return list.some((u) => o.unread(u) && o.foundAt(u) > seenAt);
}
