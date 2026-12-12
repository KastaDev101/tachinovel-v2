/**
 * Settings › Manhwa › Browse Tabs (owner, 2026-12-12): the owner's changes to which sources feed which Browse tab, kept
 * by the core (src/core/browse-tabs.ts: synced, in backups; manga.browseTabs.get / .set). The page holds a copy in
 * localStorage so the first paint of Browse already uses it; the core's answer replaces it. Demo mode stays on the page
 * (nothing goes to the core), like the source switches (shell/source-switches.ts).
 * Browse, search, genres, a series page's genre chips and Settings › Manhwa › Sources read it through source-groups.ts.
 */
import { signal } from '@preact/signals';
import { callCore } from '../capacitor-client.ts';
import { BROWSE_GROUPS, inGroup, inGroupByDefault, type BrowseGroup, type TabOverrides } from './source-groups.ts';
import { mangaDemo } from './state.ts';
import type { MangaSource } from './types.ts';

export const BROWSE_TABS_KEY = 'tachinovel.v2.manga.browseTabs';

/** Known tabs only, booleans only (the page's copy can be anything an older build or a hand edit left). */
export function cleanOverrides(v: unknown): TabOverrides {
  const out: Partial<Record<BrowseGroup, Record<string, boolean>>> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const tab of BROWSE_GROUPS) {
    const t = (v as Record<string, unknown>)[tab];
    if (!t || typeof t !== 'object' || Array.isArray(t)) continue;
    const ids: Record<string, boolean> = {};
    for (const [id, on] of Object.entries(t as Record<string, unknown>)) if (id && typeof on === 'boolean') ids[id] = on;
    if (Object.keys(ids).length) out[tab] = ids;
  }
  return out;
}

function readLocal(): TabOverrides {
  try {
    return cleanOverrides(JSON.parse(localStorage.getItem(BROWSE_TABS_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

function writeLocal(v: TabOverrides): void {
  try {
    localStorage.setItem(BROWSE_TABS_KEY, JSON.stringify(v));
  } catch {
    // kept for this run
  }
}

export const mangaTabOverrides = signal<TabOverrides>(readLocal());
let changes = 0;

function apply(v: unknown): void {
  const clean = cleanOverrides(v);
  mangaTabOverrides.value = clean;
  writeLocal(clean);
}

/** The core's changes (call when the section's sources load and after a restore). An older core: the page's copy stays. */
export async function loadBrowseTabs(): Promise<void> {
  if (mangaDemo.peek()) return;
  const before = changes;
  try {
    const v = await callCore<TabOverrides>('manga.browseTabs.get');
    // A switch flipped while the answer was on its way wins (its own answer applies it).
    if (changes === before) apply(v);
  } catch {
    // an older core: the page's copy is the list
  }
}

function send(args: { tab: BrowseGroup; sourceId?: string; on?: boolean | null; reset?: boolean }, next: TabOverrides, undo: TabOverrides): Promise<void> {
  changes++;
  mangaTabOverrides.value = next;
  writeLocal(next);
  if (mangaDemo.peek()) return Promise.resolve();
  return callCore<TabOverrides>('manga.browseTabs.set', args).then(apply, (err: unknown) => {
    // Not saved: back to what it was, and the caller tells the owner.
    mangaTabOverrides.value = undo;
    writeLocal(undo);
    throw err;
  });
}

/** One source in or out of one tab (an explicit choice: it holds even if the adapter's own groups change later). */
export function setBrowseTab(tab: BrowseGroup, sourceId: string, on: boolean): Promise<void> {
  const cur = mangaTabOverrides.peek();
  const next: TabOverrides = { ...cur, [tab]: { ...cur[tab], [sourceId]: on } };
  return send({ tab, sourceId, on }, next, cur);
}

/** A whole tab back to its defaults (every source where its adapter puts it). */
export function resetBrowseTab(tab: BrowseGroup): Promise<void> {
  const cur = mangaTabOverrides.peek();
  const next: TabOverrides = { ...cur };
  delete (next as Record<string, unknown>)[tab];
  return send({ tab, reset: true }, next, cur);
}

/** Sources in a tab that differ from their default (what Reset would undo). */
export function changedIn(tab: BrowseGroup, list: readonly MangaSource[], o: TabOverrides = mangaTabOverrides.value): number {
  return list.filter((s) => inGroup(s, tab, false, o) !== inGroupByDefault(s, tab)).length;
}
