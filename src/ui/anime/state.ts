/**
 * The Anime section's shared state (signals). It lives in the main UI bundle: the section bar's Updates badge reads
 * it before the Anime screens (a separate script, lazy.tsx) have loaded, and those screens use the same signals.
 */
import { computed, signal } from '@preact/signals';
import type { AnimeLibraryEntry, AnimeListInfo, AnimeSourceInfo } from '../../core/anime/contract.ts';

export const ANIME_DEMO_KEY = 'tachinovel.v2.anime.demoOn';

function demoSaved(): boolean {
  try {
    return localStorage.getItem(ANIME_DEMO_KEY) === '1';
  } catch {
    return false;
  }
}

/** True while the demo provider answers (Demo Sources on, or no anime engine in this core). */
export const animeDemo = signal(demoSaved());
/** The user's Demo Sources switch (not the no-engine fallback). */
export const animeDemoChosen = signal(demoSaved());
export const animeLibrary = signal<AnimeLibraryEntry[] | null>(null);
/** The library's lists in tab order (Anime › More › Lists), loaded with the library. */
export const animeLists = signal<AnimeListInfo[] | null>(null);
export const animeSources = signal<AnimeSourceInfo[] | null>(null);
/** New episodes found since the Library was last on screen (the Library tab's dot). */
export const animeNewEpisodes = signal(0);
/** Bumped when watch progress or the library changed (Updates / History / series pages reload when shown). */
export const animeVersion = signal(0);

/**
 * Every title the library covers: each entry's own key, the seasons it folded in (`members`) and the other known
 * seasons of its show (`group.keys`), so a tile of any season of a library show shows the "in library" mark.
 */
export const animeLibraryKeys = computed(() => {
  const out = new Set<string>();
  for (const e of animeLibrary.value ?? []) {
    for (const k of [e.key, ...(e.members ?? []), ...(e.group?.keys ?? [])]) out.add(`${e.sourceId}\u0001${k}`);
  }
  return out;
});
