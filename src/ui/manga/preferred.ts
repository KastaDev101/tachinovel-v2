/**
 * Preferred sources (owner, 2026-12-10): when a series is on several sources, the tile, the series page and the
 * library-add check show the preferred one; recommendations and search rank them higher. Default: manga sites 1, 5,
 * 11, 16, 22 and 47. The owner changes the set with the ★ in Settings › Manhwa › Sources; it lives in the Manhwa prefs
 * (prefs.ts `preferred`, part of every backup). Ids are kept without the "-manga" suffix ("msite5-manga" → "msite5").
 */
import { computed } from '@preact/signals';
import { mangaPrefs, setMangaPrefs } from './prefs.ts';

export const DEFAULT_PREFERRED: readonly string[] = ['msite1', 'msite5', 'msite11', 'msite16', 'msite22', 'msite47'];

export const baseSourceId = (id: string): string => id.replace(/-manga$/, '');

/** The preferred set in effect (the saved list, or the default six). */
export function preferredSet(saved: readonly string[] | undefined): ReadonlySet<string> {
  return new Set(saved ?? DEFAULT_PREFERRED);
}

/** The saved list after turning `sourceId` on or off. */
export function togglePreferred(saved: readonly string[] | undefined, sourceId: string, on: boolean): string[] {
  const id = baseSourceId(sourceId);
  const rest = (saved ?? DEFAULT_PREFERRED).filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}

export const mangaPreferred = computed(() => preferredSet(mangaPrefs.value.preferred));

export function isPreferred(sourceId: string, set: ReadonlySet<string> = mangaPreferred.value): boolean {
  return set.has(baseSourceId(sourceId));
}

export function setPreferred(sourceId: string, on: boolean): void {
  setMangaPrefs({ preferred: togglePreferred(mangaPrefs.peek().preferred, sourceId, on) });
}
