/**
 * The Anime section's data. Calls go to the core's anime engine (core.ts anime.*), or to the demo (demo.ts: the same
 * engine on a browser store with a made-up site, no network; its own script, ui-anime-demo.js, loaded on the first
 * call it answers) when:
 *   - Demo Sources is on (Settings › Anime; tests and sweeps turn it on so they never reach a real site), or
 *   - the core has no anime engine (an older core, or the store flavor, answers UNKNOWN_METHOD).
 * The screens show a "Demo" note while the demo answers.
 */
import { computed, signal } from '@preact/signals';
import { callCore } from '../capacitor-client.ts';
import { withPackedIcons } from '../shell/packed-icons.ts';
import { createSourceSwitches } from '../shell/source-switches.ts';
import type { AnimeLibrary, AnimeLibraryEntry, AnimeSourceInfo, AnimeUpdateEntry } from '../../core/anime/contract.ts';
import type { AnimeDemoApi } from './demo-entry.ts';
import { clearDemoStore } from './demo-store.ts';
import { lazyScript } from '../shell/lazy-script.tsx';
import { ANIME_DEMO_KEY, animeDemo, animeDemoChosen, animeLibrary, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

export { animeDemo, animeDemoChosen, animeLibrary, animeLibraryKeys, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

function noEngine(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === 'UNKNOWN_METHOD' || /Unknown method anime\./.test(e?.message ?? '');
}

/** ui-anime-demo.js (demo-entry.ts): the demo. Loaded before the first call it answers, so it has run while Demo Sources answer. */
export const animeDemoScript = lazyScript<AnimeDemoApi>('ui-anime-demo.js', '__tnAnimeDemo', 'The Anime demo didn’t load');

async function demoCall<T>(method: string, args?: unknown): Promise<T> {
  return (await animeDemoScript.load()).demoCall<T>(method, args);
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
  const demo = animeDemoScript.loaded();
  if (demo) demo.resetDemo();
  else clearDemoStore();
  animeChanged();
}

export async function loadAnimeLibrary(): Promise<AnimeLibraryEntry[]> {
  const lib = await animeCall<AnimeLibrary>('anime.library.get');
  animeLibrary.value = lib.entries;
  return lib.entries;
}

export async function loadAnimeSources(): Promise<AnimeSourceInfo[]> {
  void loadAnimeSourceSwitches();
  const list = await withPackedIcons(await animeCall<AnimeSourceInfo[]>('anime.sources'), 'anime.icons', animeCall);
  animeSources.value = list;
  return list;
}

/**
 * Sources turned off in Settings › Anime (kept installed; Browse, search and genres skip them). Kept by the core
 * (synced, in backups); this page holds a copy for the first paint (shell/source-switches.ts).
 */
const switches = createSourceSwitches({
  storageKey: 'tachinovel.v2.anime.disabledSources',
  listMethod: 'anime.sources.disabled',
  setMethod: 'anime.sources.setEnabled',
  call: (m, a) => callCore(m, a),
  demo: () => animeDemo.peek(),
});
export const animeDisabled = switches.disabled;
export const setAnimeSourceEnabled = switches.set;
export const loadAnimeSourceSwitches = switches.load;

/** The sources Browse merges: installed and turned on. `null` while the list loads. */
export const animeEnabledSources = computed(() => animeSources.value?.filter((s) => !animeDisabled.value.has(s.id)) ?? null);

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

/**
 * Titles a site took down (`sourceId\u0001key`), seen on their series page: Browse leaves them out from then on (a
 * site's own lists can lag behind its takedowns). Kept on this phone.
 */
const REMOVED_KEY = 'tachinovel.v2.anime.removedTitles';
function readRemoved(): Set<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(REMOVED_KEY) ?? '[]');
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
export const animeRemovedTitles = signal<ReadonlySet<string>>(readRemoved());
export function markAnimeRemoved(ref: string): void {
  if (animeRemovedTitles.peek().has(ref)) return;
  const next = new Set(animeRemovedTitles.peek()).add(ref);
  animeRemovedTitles.value = next;
  try {
    localStorage.setItem(REMOVED_KEY, JSON.stringify([...next].slice(-200)));
  } catch {
    // kept for this run
  }
}
