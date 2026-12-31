/**
 * The phone QA loop's UI event trail (qa-folder.ts): the last screens, tabs and JS errors, kept tiny in
 * localStorage and copied into the diagnostics folder by the native side. Screen names carry novel titles
 * and source ids, never chapter text, library lists or search terms.
 */
import type { Route } from '@v1/ui/state/nav.ts';
import type { AnimeTo, V2Route } from '../shell/route-types.ts';

export const TRAIL_KEY = 'tachinovel.v2.trail';
export const TRAIL_MAX = 60;

export interface TrailEntry {
  /** ISO time */
  t: string;
  e: 'screen' | 'tab' | 'error';
  d: string;
}

function describeAnime(to: AnimeTo): string {
  switch (to.screen) {
    case 'search':
    case 'updates':
    case 'lists':
    case 'genres':
      return `anime: ${to.screen}`;
    case 'feed':
      return `anime: feed ${to.kind}`;
    case 'genre':
      return `anime: genre ${to.genre}`;
    case 'series':
      return `anime: series ${to.preview?.title.english ?? to.preview?.title.romaji ?? to.key} (${to.sourceId})`;
    case 'player':
      return `anime: player ${to.key} ep ${to.episode} (${to.sourceId})`;
    case 'source':
      return `anime: source ${to.sourceId}`;
    case 'migrate':
      return `anime: migrate ${to.key} (${to.sourceId})`;
  }
}

/** One line per screen, readable in a log: "reader: Shadow Slave › novel/x/12". */
export function describeRoute(r: Route | V2Route): string {
  switch (r.name) {
    case 'mangaSource':
      return `mangaSource: ${r.sourceId}`;
    case 'mangaSeries':
      return `mangaSeries: ${r.preview?.title ?? r.key} (${r.sourceId})`;
    case 'mangaReader':
      return `mangaReader: ${r.title ?? r.key} › ${r.chapterKey} (${r.sourceId})`;
    case 'mangaMigrate':
      return `mangaMigrate: ${r.key} (${r.sourceId})`;
    case 'mangaBrowseTab':
      return `mangaBrowseTab: ${r.tab}`;
    case 'mangaSearch': // no query text
    case 'mangaGenre':
    case 'mangaDownloads':
    case 'mangaForYou':
    case 'mangaCategories':
    case 'mangaUpdates':
    case 'mangaMigrateAll':
    case 'mangaSources':
    case 'novelSources':
    case 'novelPopular':
    case 'topRated':
    case 'healNotes':
    case 'settingsNovels':
    case 'settingsManga':
    case 'settingsAnime':
    case 'settingsEro':
    case 'settingsSync':
    case 'settingsVault':
      return r.name;
    case 'anime': // no search text
      return describeAnime(r.to);
    case 'novel':
      return `novel: ${r.preview?.name ?? r.path} (${r.pluginId})`;
    case 'reader':
      return `reader: ${r.novelName ?? ''} › ${r.chapterPath} (${r.pluginId})`;
    case 'source':
      return `source: ${r.pluginId}${r.mode ? ` ${r.mode}` : ''}`;
    case 'settings':
      return `settings: ${r.page}`;
    case 'genre':
      return `genre: ${r.genre}`;
    case 'sourceSettings':
      return `sourceSettings: ${r.pluginId}`;
    case 'migrateSearch':
      return `migrateSearch: ${r.pluginId}`;
    case 'globalSearch': // no query text: searches stay private
    case 'tabs':
    case 'latest':
    case 'forYou':
    case 'stats':
    case 'migrate':
    case 'diagnostics':
    case 'help':
    case 'narration':
      return r.name;
  }
  // A route added later: its name, never undefined (the trail's effect reads the line).
  return nameOf(r);
}

function nameOf(r: unknown): string {
  const name = (r as { name?: unknown } | null)?.name;
  return typeof name === 'string' ? name : 'screen';
}

export function pushTrail(entry: Omit<TrailEntry, 't'>, store: Storage | null = safeStorage(), now = new Date()): void {
  if (!store) return;
  try {
    const list = JSON.parse(store.getItem(TRAIL_KEY) ?? '[]') as TrailEntry[];
    list.push({ t: now.toISOString(), ...entry, d: entry.d.slice(0, 200) });
    store.setItem(TRAIL_KEY, JSON.stringify(list.slice(-TRAIL_MAX)));
  } catch {
    // a broken or full store only costs the trail
  }
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}
