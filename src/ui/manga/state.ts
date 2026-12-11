/**
 * The Manhwa section's shared state (signals). It lives in the main UI bundle: the section bar's Updates badge reads
 * it before the Manhwa screens (a separate script, lazy.tsx) have loaded, and those screens use the same signals.
 */
import { computed, signal } from '@preact/signals';
import type { MangaLibrary, MangaSource } from './types.ts';

export const DEMO_KEY = 'tachinovel.v2.manga.demoOn';

function demoSaved(): boolean {
  try {
    return localStorage.getItem(DEMO_KEY) === '1';
  } catch {
    return false;
  }
}

/** True while the demo provider answers (Demo Sources on, or no manga engine in this core). */
export const mangaDemo = signal(demoSaved());
/** The user's Demo Sources switch (not the no-engine fallback). */
export const demoChosen = signal(demoSaved());
export const mangaLibrary = signal<MangaLibrary | null>(null);
export const mangaSources = signal<MangaSource[] | null>(null);
/** New chapters found since the Library was last on screen (the Library tab's dot). */
export const mangaUnreadUpdates = signal(0);
/** Bumped when reading progress or the library changed (Updates / History / series pages reload when shown). */
export const mangaVersion = signal(0);

export const mangaLibraryKeys = computed(() => new Set((mangaLibrary.value?.entries ?? []).map((e) => `${e.sourceId}:${e.key}`)));
