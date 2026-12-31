/**
 * The Manhwa section's data. Calls go to the core's manga engine (core-adapter.ts turns them into its shapes), or to
 * the demo provider (demo.ts: fake sources, generated pages, no network; its own script, ui-manga-demo.js, loaded on
 * the first call it answers) when:
 *   - Demo Sources is on (Settings › Manhwa; tests and sweeps turn it on so they never reach a real site), or
 *   - the core has no manga engine (an older core answers UNKNOWN_METHOD).
 * The screens show a "Demo" note while the demo answers.
 */
import { computed, effect, signal } from '@preact/signals';
import { stack } from '@v1/ui/state/nav.ts';
import { callCore } from '../capacitor-client.ts';
import { createSourceSwitches } from '../shell/source-switches.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { coreAnswer } from './core-adapter.ts';
import { loadBrowseTabs } from './browse-tabs.ts';
import type { MangaDemoApi } from './demo-entry.ts';
import { lazyScript } from '../shell/lazy-script.tsx';
import { mangaPrefs, moveChapterView, setMangaPrefs } from './prefs.ts';
import { moveSeriesSettings } from './reader-prefs.ts';
import { visibleSources } from './source-groups.ts';
import { countNew as countNewSince } from './updates-badge.ts';
import { freshKeys } from '../shell/new-chapters.ts';
import { activeSection, mangaTab } from '../shell/sections.ts';
import { healHidden, healObserve, registerHealSection } from '../heal/state.ts';
import { demoChosen, DEMO_KEY, mangaDemo, mangaLibrary, mangaSources, mangaUnreadUpdates, mangaVersion } from './state.ts';
import type { MangaLibrary, MangaPageImage, MangaSource, MangaUpdate } from './types.ts';

export { demoChosen, mangaDemo, mangaLibrary, mangaLibraryKeys, mangaSources, mangaUnreadUpdates, mangaVersion } from './state.ts';

function noEngine(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === 'UNKNOWN_METHOD' || /Unknown method manga\./.test(e?.message ?? '');
}

/** ui-manga-demo.js (demo-entry.ts): Demo Sources. */
export const mangaDemoScript = lazyScript<MangaDemoApi>('ui-manga-demo.js', '__tnMangaDemo', 'The Manhwa demo didn’t load');

async function demoCall<T>(method: string, args?: unknown): Promise<T> {
  return (await mangaDemoScript.load()).demoCall<T>(method, args);
}

export async function mangaCall<T>(method: string, args?: unknown): Promise<T> {
  let r: T;
  try {
    r = await answer<T>(method, args);
  } catch (err) {
    // Self-healing sources (src/ui/heal): every source call's outcome, demo and core alike.
    healObserve(method, args, err ?? new Error('failed'));
    throw err;
  }
  healObserve(method, args, null);
  if (method === 'manga.migrate') afterMigrate(args);
  return r;
}

async function answer<T>(method: string, args?: unknown): Promise<T> {
  if (mangaDemo.peek()) return demoCall<T>(method, args);
  try {
    return (await coreAnswer((m, a) => callCore(m, a), method, args)) as T;
  } catch (err) {
    if (!noEngine(err)) throw err;
    mangaDemo.value = true;
    return demoCall<T>(method, args);
  }
}

/** Every migration (Migrate, Migrate All, the series page's Switch Source): the series' reader mode and settings follow it. */
function afterMigrate(args: unknown): void {
  const a = (args ?? {}) as { dryRun?: unknown; from?: { sourceId?: unknown; key?: unknown }; to?: { sourceId?: unknown; key?: unknown } };
  if (a.dryRun === true) return;
  const id = (x: { sourceId?: unknown; key?: unknown } | undefined): string | null => (typeof x?.sourceId === 'string' && typeof x.key === 'string' ? `${x.sourceId}:${x.key}` : null);
  const from = id(a.from);
  const to = id(a.to);
  if (from && to) {
    moveSeriesSettings(from, to, setMangaPrefs);
    moveChapterView(from, to);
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
  void loadMangaSourceSwitches();
  void loadBrowseTabs();
  const list = await mangaCall<MangaSource[]>('manga.sources');
  mangaSources.value = list;
  return list;
}

/**
 * Sources turned off in Settings › Manhwa (kept installed; Browse, search and genres skip them). Kept by the core
 * (synced, in backups); this page holds a copy for the first paint (shell/source-switches.ts).
 */
const switches = createSourceSwitches({
  storageKey: 'tachinovel.v2.manga.disabledSources',
  listMethod: 'manga.sources.disabled',
  setMethod: 'manga.sources.setEnabled',
  call: (m, a) => callCore(m, a),
  demo: () => mangaDemo.peek(),
});
export const mangaDisabled = switches.disabled;
export const setMangaSourceEnabled = switches.set;
export const loadMangaSourceSwitches = switches.load;

/**
 * The sources Browse, search and genres merge: installed and turned on; 18+ sources only with Settings › Manhwa ›
 * Show 18+ Titles on. `null` while the list loads.
 */
export const mangaEnabledSources = computed(() => {
  if (!mangaSources.value) return null;
  // Sources self-healing found broken (src/ui/heal) stay out until a quiet re-test finds them working again.
  const broken = healHidden.value.manga;
  const on = visibleSources(mangaSources.value, mangaDisabled.value, mangaPrefs.value.adult);
  return broken.length ? on.filter((s) => !broken.includes(s.id)) : on;
});

// Self-healing reaches Manhwa through its own call (the demo or the core) and its source lists. The unfiltered list
// (installed, on, 18+ as set): the engine re-tests broken sources and searches the others when moving a series.
registerHealSection('manga', {
  call: (method, args) => mangaCall(method, args),
  sources: async () => {
    const all = mangaSources.peek() ?? (await loadMangaSources().catch(() => null));
    return { all, on: all ? visibleSources(all, mangaDisabled.peek(), mangaPrefs.peek().adult) : null };
  },
  changed: () => mangaChanged(),
});

export type TrialVerdict = 'keep' | 'drop';

/** The owner's Keep / Drop verdicts on candidate sources (kept by the core, synced; each change is an app.log line). */
export const mangaTrialVerdicts = signal<Record<string, TrialVerdict>>({});

export async function loadTrialVerdicts(): Promise<void> {
  try {
    mangaTrialVerdicts.value = await mangaCall<Record<string, TrialVerdict>>('manga.trial.verdicts');
  } catch {
    // an older core: no verdicts yet
  }
}

/** Keep (source on) / Drop (source off: Browse and search skip it) / null (undecided again; the switch stays). */
export async function setTrialVerdict(sourceId: string, verdict: TrialVerdict | null): Promise<void> {
  const r = await mangaCall<{ verdicts: Record<string, TrialVerdict> }>('manga.trial.set', { sourceId, verdict });
  mangaTrialVerdicts.value = r.verdicts;
  if (verdict !== null) setMangaSourceEnabled(sourceId, verdict === 'keep');
}

const SEEN_KEY = 'tachinovel.v2.manga.updatesSeen';

/** When the Library was last on screen (what was found after it counts as new: the Library tab's dot). */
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
  // The background check's notification total starts over (src/core/updates/section-updates.ts).
  if (!mangaDemo.peek()) void callCore('updates.sections.seen', { section: 'manga' }).catch(() => undefined);
}

/** New chapters for the dot (updates-badge.ts): found since the Library was last on screen, not read. */
export function countNew(list: readonly MangaUpdate[], seenAt = updatesSeenAt()): number {
  return countNewSince(list, seenAt);
}

/** Library series ("sourceId:key") with unread chapters an update check found this week: the New Chapters filter. */
export const mangaFreshSeries = signal<ReadonlySet<string>>(new Set());

export async function refreshMangaBadge(): Promise<void> {
  try {
    const list = await mangaCall<MangaUpdate[]>('manga.updates.list', { limit: 200 });
    mangaFreshSeries.value = freshKeys(list, { key: (u) => `${u.sourceId}:${u.key}`, foundAt: (u) => u.foundAt, unread: (u) => u.read !== true, now: Date.now() });
    mangaUnreadUpdates.value = countNew(list);
  } catch {
    // keep the last count
  }
}

// The Library on screen (nothing pushed over it): what was found so far is seen, so the tab's dot goes until the next
// find, and the background check's notification total starts over.
effect(() => {
  if (activeSection.value === 'manhwa' && mangaTab.value === 'library' && stack.value.length <= 1 && mangaUnreadUpdates.value > 0) markUpdatesSeen();
});

/**
 * A chapter's page list read ahead at the lowest priority (core net/prefetch.ts; the series screen's Resume chapter,
 * the reader's next one). One scope per series, so moving between its series screen and reader keeps the job.
 */
export function prefetchChapter(sourceId: string, key: string, chapterKey: string): Promise<{ pages?: MangaPageImage[] | null }> {
  return mangaCall<{ pages?: MangaPageImage[] | null }>('manga.prefetch', { sourceId, key, kind: 'chapter', chapterKey, scope: `manga:read:${sourceId}:${key}` }).catch(() => ({}));
}

/** After a change that the library, Updates and History show. */
export function mangaChanged(): void {
  mangaVersion.value++;
  void loadMangaLibrary().catch(() => undefined);
  void refreshMangaBadge();
}

// A restore replaced or merged the library, progress, history, Keep / Drop verdicts, source switches and Browse Tabs in the core.
onBackupRestored(() => {
  void loadMangaSourceSwitches();
  void loadBrowseTabs();
  void loadTrialVerdicts();
  mangaChanged();
});
