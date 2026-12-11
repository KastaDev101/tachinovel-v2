/**
 * Manhwa › Categories: the core keeps MAX_MANGA_CATEGORIES (manga/service.ts cleanCategories); a save past it would make
 * the newest category vanish without a word, so the screen says so instead (categories.tsx saveCategories).
 */
import { MAX_MANGA_CATEGORIES } from '../../core/manga/contract.ts';

/** The message when `count` categories would pass the cap, else null. */
export function categoryCapMessage(count: number): string | null {
  return count > MAX_MANGA_CATEGORIES ? `You can have up to ${MAX_MANGA_CATEGORIES} categories. Delete one to add another.` : null;
}
