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

/** Web Novels › Library's New Chapters filter, kept on this device (like Manhwa's Library filters). */
export const NOVEL_NEW_ONLY_KEY = 'tachinovel.v2.novels.newOnly';

export function readNewOnly(store: Pick<Storage, 'getItem'>): boolean {
  try {
    return store.getItem(NOVEL_NEW_ONLY_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeNewOnly(store: Pick<Storage, 'setItem' | 'removeItem'>, on: boolean): void {
  try {
    if (on) store.setItem(NOVEL_NEW_ONLY_KEY, '1');
    else store.removeItem(NOVEL_NEW_ONLY_KEY);
  } catch {
    // storage full: kept for this run
  }
}
