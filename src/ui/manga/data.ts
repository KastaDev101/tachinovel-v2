/**
 * The Manhwa section's data. Calls go to the core's manga engine (core-adapter.ts turns them into its shapes), or to
 * the demo provider (demo.ts: fake sources, generated pages, no network) when:
 *   - Demo Sources is on (Settings › Manhwa; tests and sweeps turn it on so they never reach a real site), or
 *   - the core has no manga engine (an older core answers UNKNOWN_METHOD).
 * The screens show a "Demo" note while the demo answers.
 */
import { computed, signal } from '@preact/signals';
import { callCore } from '../capacitor-client.ts';
import { coreAnswer } from './core-adapter.ts';
import { demoCall } from './demo.ts';
import type { MangaLibrary, MangaSource, MangaUpdate } from './types.ts';

const DEMO_KEY = 'tachinovel.v2.manga.demoOn';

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
export const mangaUnreadUpdates = signal(0);
/** Bumped when reading progress or the library changed (Updates / History / series pages reload when shown). */
export const mangaVersion = signal(0);

export const mangaLibraryKeys = computed(() => new Set((mangaLibrary.value?.entries ?? []).map((e) => `${e.sourceId}:${e.key}`)));

function noEngine(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === 'UNKNOWN_METHOD' || /Unknown method manga\./.test(e?.message ?? '');
}

export async function mangaCall<T>(method: string, args?: unknown): Promise<T> {
  if (mangaDemo.peek()) return demoCall<T>(method, args);
  try {
    return (await coreAnswer((m, a) => callCore(m, a), method, args)) as T;
  } catch (err) {
    if (!noEngine(err)) throw err;
    mangaDemo.value = true;
    return demoCall<T>(method, args);
  }
}

/** Settings › Manhwa › Demo Sources. Everything reloads from the other provider. */
export function setDemoSources(on: boolean): void {
  try {
    if (on) localStorage.setItem(DEMO_KEY, '1');
    else localStorage.removeItem(DEMO_KEY);
  } catch {
    // kept for this run
  }
  demoChosen.value = on;
  mangaDemo.value = on;
  mangaSources.value = null;
  mangaLibrary.value = null;
  void loadMangaSources().catch(() => undefined);
  mangaChanged();
}

export async function loadMangaLibrary(): Promise<MangaLibrary> {
  const lib = await mangaCall<MangaLibrary>('manga.library.get');
  mangaLibrary.value = lib;
  return lib;
}

export async function loadMangaSources(): Promise<MangaSource[]> {
  const list = await mangaCall<MangaSource[]>('manga.sources');
  mangaSources.value = list;
  return list;
}

const SEEN_KEY = 'tachinovel.v2.manga.updatesSeen';

/** When Updates was last opened (what was found after it counts as new). */
export function updatesSeenAt(): number {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
}

export function markUpdatesSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    // kept for this run
  }
  mangaUnreadUpdates.value = 0;
}

/** New chapters for the badge: unread where the engine knows, else found since Updates was last opened. */
export function countNew(list: readonly MangaUpdate[], seenAt = updatesSeenAt()): number {
  return list.filter((u) => (u.read !== undefined ? !u.read : u.foundAt > seenAt)).length;
}

export async function refreshMangaBadge(): Promise<void> {
  try {
    mangaUnreadUpdates.value = countNew(await mangaCall<MangaUpdate[]>('manga.updates.list', { limit: 200 }));
  } catch {
    // keep the last count
  }
}

/** After a change that the library, Updates and History show. */
export function mangaChanged(): void {
  mangaVersion.value++;
  void loadMangaLibrary().catch(() => undefined);
  void refreshMangaBadge();
}
