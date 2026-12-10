/**
 * The Anime section's data. Calls go to the core's anime engine (core.ts anime.*), or to the demo (demo.ts: the same
 * engine on a browser store with a made-up site, no network) when:
 *   - Demo Sources is on (Settings › Anime; tests and sweeps turn it on so they never reach a real site), or
 *   - the core has no anime engine (an older core, or the store flavor, answers UNKNOWN_METHOD).
 * The screens show a "Demo" note while the demo answers.
 */
import { callCore } from '../capacitor-client.ts';
import type { AnimeLibrary, AnimeLibraryEntry, AnimeSourceInfo, AnimeUpdateEntry } from '../../core/anime/contract.ts';
import { demoCall, resetDemo } from './demo.ts';
import { ANIME_DEMO_KEY, animeDemo, animeDemoChosen, animeLibrary, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

export { animeDemo, animeDemoChosen, animeLibrary, animeLibraryKeys, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

function noEngine(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === 'UNKNOWN_METHOD' || /Unknown method anime\./.test(e?.message ?? '');
}

export async function animeCall<T>(method: string, args?: unknown): Promise<T> {
  if (animeDemo.peek()) return demoCall<T>(method, args);
  try {
    return await callCore<T>(method, args);
  } catch (err) {
    if (!noEngine(err)) throw err;
    animeDemo.value = true;
    return demoCall<T>(method, args);
  }
}

/** Settings › Anime › Demo Sources. Everything reloads from the other provider. */
export function setAnimeDemo(on: boolean): void {
  try {
    if (on) localStorage.setItem(ANIME_DEMO_KEY, '1');
    else localStorage.removeItem(ANIME_DEMO_KEY);
  } catch {
    // kept for this run
  }
  animeDemoChosen.value = on;
  animeDemo.value = on;
  animeSources.value = null;
  animeLibrary.value = null;
  void loadAnimeSources().catch(() => undefined);
  animeChanged();
}

/** Settings › Anime › Reset Demo: the demo's library, progress and history start over. */
export function resetAnimeDemo(): void {
  resetDemo();
  animeChanged();
}

export async function loadAnimeLibrary(): Promise<AnimeLibraryEntry[]> {
  const lib = await animeCall<AnimeLibrary>('anime.library.get');
  animeLibrary.value = lib.entries;
  return lib.entries;
}

export async function loadAnimeSources(): Promise<AnimeSourceInfo[]> {
  const list = await animeCall<AnimeSourceInfo[]>('anime.sources');
  animeSources.value = list;
  return list;
}

export async function refreshAnimeBadge(): Promise<void> {
  try {
    animeNewEpisodes.value = (await animeCall<AnimeUpdateEntry[]>('anime.updates.list')).filter((u) => !u.watched && u.at * 1000 > Date.now() - 7 * 86400_000).length;
  } catch {
    // keep the last count
  }
}

/** After a change that the library, Updates, History and series pages show. */
export function animeChanged(): void {
  animeVersion.value++;
  void loadAnimeLibrary().catch(() => undefined);
  void refreshAnimeBadge();
}
