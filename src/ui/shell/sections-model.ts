/** The sections' names, tabs and saved state, parsed safely (no UI imports, so unit tests load it directly). */
import type { TabName } from '@v1/ui/state/nav.ts';

export type SectionId = 'novels' | 'manhwa' | 'anime' | 'ero' | 'settings';
/** Every section's bar is Library · Browse · Downloads · History · More (owner, 2026-12-10: no Updates tab). */
export type MangaTab = 'library' | 'browse' | 'downloads' | 'history' | 'more';
/** Anime's bar (owner, 2026-12-10): no Updates tab (new episodes show in Library); Downloads is a tab. */
export type AnimeTab = 'library' | 'browse' | 'downloads' | 'history' | 'more';
export type EroTab = 'home' | 'saved' | 'downloads' | 'recent' | 'watch';

export interface SectionInfo {
  id: SectionId;
  label: string;
  /** Short label in the switcher button ("Novels" fits the bar). */
  short: string;
  icon: string;
}

const ALL: SectionInfo[] = [
  { id: 'novels', label: 'Web Novels', short: 'Novels', icon: 'books.vertical.fill' },
  { id: 'manhwa', label: 'Manhwa', short: 'Manhwa', icon: 'book' },
  { id: 'anime', label: 'Anime', short: 'Anime', icon: 'tv' },
  { id: 'ero', label: 'Spicy', short: 'Spicy', icon: 'flame.fill' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: 'gearshape.fill' },
];

/** The sections this build has (manhwa, anime and galleries are personal-flavor only). */
export function sectionsFor(flavor: 'personal' | 'store'): SectionInfo[] {
  return flavor === 'personal' ? ALL : ALL.filter((s) => s.id === 'novels' || s.id === 'settings');
}

export const SECTIONS = sectionsFor(__FLAVOR__ === 'personal' ? 'personal' : 'store');

export const SECTIONS_KEY = 'tachinovel.v2.sections';
export interface SavedSections {
  section: SectionId;
  novel: TabName;
  manga: MangaTab;
  anime: AnimeTab;
  ero: EroTab;
}

const NOVEL_TABS: readonly TabName[] = ['library', 'updates', 'browse', 'history', 'more'];
// Web Novels' Downloads tab is v1's 'updates' slot (src/ui/shell/novel-tabs.tsx). Manhwa's old 'updates' → Library.
const MANGA_TABS: readonly MangaTab[] = ['library', 'browse', 'downloads', 'history', 'more'];
const ANIME_TABS: readonly AnimeTab[] = ['library', 'browse', 'downloads', 'history', 'more'];
const ERO_TABS: readonly EroTab[] = ['home', 'saved', 'downloads', 'recent', 'watch'];

/** What was saved, made safe (unknown values fall back to the defaults; a section this build lacks → Web Novels). */
export function parseSaved(raw: string | null, have: readonly SectionInfo[] = SECTIONS, oldEro = false): SavedSections {
  const out: SavedSections = { section: 'novels', novel: 'library', manga: 'library', anime: 'library', ero: 'home' };
  let v: Partial<SavedSections> | null = null;
  try {
    v = raw ? (JSON.parse(raw) as Partial<SavedSections>) : null;
  } catch {
    v = null;
  }
  if (!v && oldEro) v = { section: 'ero' };
  if (!v || typeof v !== 'object') return out;
  if (have.some((s) => s.id === v.section)) out.section = v.section as SectionId;
  if (NOVEL_TABS.includes(v.novel as TabName)) out.novel = v.novel as TabName;
  if (MANGA_TABS.includes(v.manga as MangaTab)) out.manga = v.manga as MangaTab;
  if (ANIME_TABS.includes(v.anime as AnimeTab)) out.anime = v.anime as AnimeTab;
  if (ERO_TABS.includes(v.ero as EroTab)) out.ero = v.ero as EroTab;
  return out;
}

