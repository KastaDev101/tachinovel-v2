/** The Manhwa Updates badge's rule (pure, unit-tested; data.ts keeps the seen time). */
import type { MangaUpdate } from './types.ts';

/**
 * New chapters for the badge: found since Updates was last opened (`seenAt`) and not read yet. Opening Updates clears
 * it for good (the seen time is kept), so a relaunch never brings back the same chapters.
 */
export function countNew(list: readonly Pick<MangaUpdate, 'foundAt' | 'read'>[], seenAt: number): number {
  return list.filter((u) => u.foundAt > seenAt && u.read !== true).length;
}
