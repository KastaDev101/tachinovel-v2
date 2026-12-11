/**
 * The Anime section's data. Calls go to the core's anime engine (core.ts anime.*), or to the demo (demo.ts: the same
 * engine on a browser store with a made-up site, no network; its own script, ui-anime-demo.js, loaded on the first
 * call it answers) when:
 *   - Demo Sources is on (Settings › Anime; tests and sweeps turn it on so they never reach a real site), or
 *   - the core has no anime engine (an older core, or the store flavor, answers UNKNOWN_METHOD).
 * The screens show a "Demo" note while the demo answers.
 */
import { computed, effect, signal } from '@preact/signals';
import { stack } from '@v1/ui/state/nav.ts';
import { callCore } from '../capacitor-client.ts';
import { withPackedIcons } from '../shell/packed-icons.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { createSourceSwitches } from '../shell/source-switches.ts';
import type { AnimeLibrary, AnimeLibraryEntry, AnimeListInfo, AnimeSourceInfo, AnimeUpdateEntry } from '../../core/anime/contract.ts';
import { ANIME_STARTER_LISTS, defaultListId } from '../../core/anime/lists.ts';
import { errorToast } from '@v1/ui/state/toast.ts';
import { toUiError } from '@v1/ui/bridge/client.ts';
import type { AnimeDemoApi } from './demo-entry.ts';
import type { AnimeDemoEngineReady } from './demo-engine-entry.ts';
import { clearDemoStore } from './demo-store.ts';
import { lazyScript } from '../shell/lazy-script.tsx';
import { countNewEpisodes } from './updates-badge.ts';
import { activeSection, animeTab } from '../shell/sections.ts';
import { ANIME_DEMO_KEY, animeDemo, animeDemoChosen, animeLibrary, animeLists, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

export { animeDemo, animeDemoChosen, animeLibrary, animeLibraryKeys, animeLists, animeNewEpisodes, animeSources, animeVersion } from './state.ts';

function noEngine(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === 'UNKNOWN_METHOD' || /Unknown method anime\./.test(e?.message ?? '');
}

/** ui-anime-demo-engine.js (demo-engine-entry.ts): the engine the demo runs on, loaded just before ui-anime-demo.js. */
const animeDemoEngineScript = lazyScript<AnimeDemoEngineReady>('ui-anime-demo-engine.js', '__tnAnimeDemoEngine', 'The Anime demo didn’t load');
/** ui-anime-demo.js (demo-entry.ts): the demo. Loaded before the first call it answers, so it has run while Demo Sources answer. */
export const animeDemoScript = lazyScript<AnimeDemoApi>('ui-anime-demo.js', '__tnAnimeDemo', 'The Anime demo didn’t load', animeDemoEngineScript);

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
  animeLists.value = null;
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
  showAnimeLibrary(lib);
  return lib.entries;
}

function showAnimeLibrary(lib: AnimeLibrary): void {
  animeLibrary.value = lib.entries;
  animeLists.value = lib.lists?.length ? lib.lists : ANIME_STARTER_LISTS.map((l) => ({ ...l }));
}

/** The lists in tab order (the starting lists until the library has loaded). */
export function currentAnimeLists(): readonly AnimeListInfo[] {
  return animeLists.peek() ?? ANIME_STARTER_LISTS;
}

/** A list's name (a starting list's own name when the library hasn't loaded yet). */
export function animeListName(id: string, lists: readonly AnimeListInfo[] | null = animeLists.value): string {
  return lists?.find((l) => l.id === id)?.name ?? ANIME_STARTER_LISTS.find((l) => l.id === id)?.name ?? 'Library';
}

/**
 * Saves the whole list of lists (Anime › More › Lists; a series page's New List…): optimistic, put back with an
 * error toast if it fails. Shows on a deleted list move to `moveTo[id]`.
 */
export async function saveAnimeLists(next: AnimeListInfo[], moveTo?: Record<string, string>): Promise<boolean> {
  const before = animeLists.peek();
  animeLists.value = next;
  try {
    showAnimeLibrary(await animeCall<AnimeLibrary>('anime.library.setLists', { lists: next, ...(moveTo ? { moveTo } : {}) }));
    animeChanged();
    return true;
  } catch (err) {
    animeLists.value = before;
    errorToast(toUiError(err).message);
    return false;
  }
}

/** The list the last Add to Library used (kept on this device and in backups: src/core/backup/ui-keys.ts). */
const LAST_LIST_KEY = 'tachinovel.v2.anime.lastList';
/** The last-used list if it still exists, else Plan to Watch, else the first list. */
export function lastAnimeList(lists: readonly AnimeListInfo[] = currentAnimeLists()): string {
  let v: string | null = null;
  try {
    v = localStorage.getItem(LAST_LIST_KEY);
  } catch {
    // storage blocked: the default below
  }
  return v && lists.some((l) => l.id === v) ? v : defaultListId(lists.length ? lists : ANIME_STARTER_LISTS);
}
export function rememberAnimeList(id: string): void {
  try {
    localStorage.setItem(LAST_LIST_KEY, id);
  } catch {
    // storage full: not remembered
  }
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

const SEEN_KEY = 'tachinovel.v2.anime.updatesSeen';

/** When the Library (or New Episodes) was last on screen (what was found after it counts as new: the tab's dot). */
export function animeUpdatesSeenAt(): number {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** The Library or New Episodes on screen: the dot clears, and the background check's notification total starts over. */
export function markAnimeUpdatesSeen(): void {
  try {
    localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    // kept for this run
  }
  animeNewEpisodes.value = 0;
  if (!animeDemo.peek()) void callCore('updates.sections.seen', { section: 'anime' }).catch(() => undefined);
}

/** New episodes for the badge (updates-badge.ts): found since New Episodes was last opened, not watched. */
export function countNewAnime(list: readonly AnimeUpdateEntry[], seenAt = animeUpdatesSeenAt()): number {
  return countNewEpisodes(list, seenAt);
}

export async function refreshAnimeBadge(): Promise<void> {
  try {
    animeNewEpisodes.value = countNewAnime(await animeCall<AnimeUpdateEntry[]>('anime.updates.list'));
  } catch {
    // keep the last count
  }
}

// The Library on screen (nothing pushed over it; its New Episodes row is at the top): what was found so far is seen.
effect(() => {
  if (activeSection.value === 'anime' && animeTab.value === 'library' && stack.value.length <= 1 && animeNewEpisodes.value > 0) markAnimeUpdatesSeen();
});

/** After a change that the library, Updates, History and series pages show. */
export function animeChanged(): void {
  animeVersion.value++;
  void loadAnimeLibrary().catch(() => undefined);
  void refreshAnimeBadge();
}

// A restore replaced or merged the library, progress, history and source switches in the core: reload what's shown.
onBackupRestored(() => {
  void loadAnimeSourceSwitches();
  animeChanged();
});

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
