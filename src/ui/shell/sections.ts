/**
 * The app's four main sections (owner's "option 3", 2026-12-10): Web Novels · Manhwa · ERO · Settings. Each content
 * section has its own bottom bar (its own tabs); a leading switcher button swaps the bar for the four sections.
 * Settings shows the four sections as its bar. The store flavor has Web Novels and Settings only.
 *
 * Web Novels' tabs are v1's own (nav.ts activeTab: library, updates, browse, history, plus "more" for its More tab),
 * so every v1 screen, selectTab() call and tab reselect keeps working. While another section shows, activeTab is
 * parked on 'more' (no v1 tab screen counts as visible: their useRefreshWhenShown waits until they show again).
 * A v1 selectTab() from anywhere (onboarding, Help, Insights) brings Web Novels back.
 *
 * Section and tabs are remembered on this device (the app reopens where it was left).
 */
import { effect, signal } from '@preact/signals';
import { activeTab, stack, type TabName } from '@v1/ui/state/nav.ts';

export type SectionId = 'novels' | 'manhwa' | 'ero' | 'settings';
export type MangaTab = 'library' | 'updates' | 'browse' | 'history' | 'more';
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
  { id: 'ero', label: 'ERO', short: 'ERO', icon: 'flame.fill' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: 'gearshape.fill' },
];

/** The sections this build has (galleries and manhwa are personal-flavor only). */
export function sectionsFor(flavor: 'personal' | 'store'): SectionInfo[] {
  return flavor === 'personal' ? ALL : ALL.filter((s) => s.id === 'novels' || s.id === 'settings');
}

export const SECTIONS = sectionsFor(__FLAVOR__ === 'personal' ? 'personal' : 'store');

export const SECTIONS_KEY = 'tachinovel.v2.sections';
/** ERO used to be a 6th tab; a phone that had it on opens in the ERO section once. */
const OLD_ERO_KEY = 'tachinovel.v2.eroTab';

export interface SavedSections {
  section: SectionId;
  novel: TabName;
  manga: MangaTab;
  ero: EroTab;
}

const NOVEL_TABS: readonly TabName[] = ['library', 'updates', 'browse', 'history', 'more'];
const MANGA_TABS: readonly MangaTab[] = ['library', 'updates', 'browse', 'history', 'more'];
const ERO_TABS: readonly EroTab[] = ['home', 'saved', 'downloads', 'recent', 'watch'];

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** What was saved, made safe (unknown values fall back to the defaults; a section this build lacks → Web Novels). */
export function parseSaved(raw: string | null, have: readonly SectionInfo[] = SECTIONS, oldEro = false): SavedSections {
  const out: SavedSections = { section: 'novels', novel: 'library', manga: 'library', ero: 'home' };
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
  if (ERO_TABS.includes(v.ero as EroTab)) out.ero = v.ero as EroTab;
  return out;
}

function readSaved(): SavedSections {
  const s = store();
  const oldEro = s?.getItem(OLD_ERO_KEY) === '1';
  const saved = parseSaved(s?.getItem(SECTIONS_KEY) ?? null, SECTIONS, oldEro);
  try {
    s?.removeItem(OLD_ERO_KEY);
  } catch {
    // read-only storage: harmless
  }
  return saved;
}

const initial = readSaved();

export const activeSection = signal<SectionId>(initial.section);
export const mangaTab = signal<MangaTab>(initial.manga);
export const eroTab = signal<EroTab>(initial.ero);
/** The bar shows the four sections instead of the section's tabs. */
export const switcherOpen = signal(false);
/** Tapping the active tab again (scroll to top), per section. */
export const mangaReselect = signal<{ tab: MangaTab; n: number }>({ tab: 'library', n: 0 });
export const eroReselect = signal<{ tab: EroTab; n: number }>({ tab: 'home', n: 0 });

/** Web Novels' tab while another section shows (activeTab is parked on 'more' meanwhile). */
let novelMemory: TabName = initial.novel;
/** True while the shell itself moves activeTab (not a v1 selectTab). */
let parking = false;

function setActiveTab(t: TabName): void {
  parking = true;
  try {
    activeTab.value = t;
  } finally {
    parking = false;
  }
}

/** The tab Web Novels shows (or will show when it comes back). */
export function novelTab(): TabName {
  return activeSection.peek() === 'novels' ? activeTab.peek() : novelMemory;
}

export function selectSection(id: SectionId): void {
  switcherOpen.value = false;
  if (!SECTIONS.some((s) => s.id === id) || activeSection.peek() === id) return;
  const was = activeSection.peek();
  if (was === 'novels') novelMemory = activeTab.peek();
  activeSection.value = id;
  setActiveTab(id === 'novels' ? novelMemory : 'more');
}

export function selectMangaTab(t: MangaTab): void {
  if (mangaTab.peek() === t) mangaReselect.value = { tab: t, n: mangaReselect.peek().n + 1 };
  else mangaTab.value = t;
}

export function selectEroTab(t: EroTab): void {
  if (eroTab.peek() === t) eroReselect.value = { tab: t, n: eroReselect.peek().n + 1 };
  else eroTab.value = t;
}

/** Native callers and deep links: show a section (and one of its tabs) whatever was on screen. */
export function openSection(id: SectionId, tab?: TabName | MangaTab | EroTab): void {
  selectSection(id);
  if (!tab) return;
  if (id === 'novels') setActiveTab(tab as TabName);
  else if (id === 'manhwa') mangaTab.value = tab as MangaTab;
  else if (id === 'ero') eroTab.value = tab as EroTab;
}

let installed = false;

/** Wires v1's nav state to the sections and remembers them (once, at shell start). */
export function installSections(): void {
  if (installed) return;
  installed = true;
  // The first frame: v1's activeTab starts as 'library'; put it where the saved section wants it.
  setActiveTab(activeSection.peek() === 'novels' ? initial.novel : 'more');
  // A v1 selectTab() while another section shows (Library's "Browse Sources", onboarding, Help, Insights): back
  // to Web Novels on that tab.
  activeTab.subscribe((t) => {
    if (parking || activeSection.peek() === 'novels') return;
    novelMemory = t;
    switcherOpen.value = false;
    activeSection.value = 'novels';
  });
  // A novel or chapter pushed right over the sections (the home-screen widget's deep link, a link while running,
  // Recovery) belongs to Web Novels: going back lands there, not in the section that happened to show.
  stack.subscribe((s) => {
    const first = s[1]?.route.name;
    if ((first === 'novel' || first === 'reader') && activeSection.peek() !== 'novels') {
      novelMemory = activeTab.peek() === 'more' ? novelMemory : activeTab.peek();
      activeSection.value = 'novels';
      setActiveTab(novelMemory);
    }
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const v: SavedSections = { section: activeSection.value, novel: activeSection.value === 'novels' ? activeTab.value : novelMemory, manga: mangaTab.value, ero: eroTab.value };
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      try {
        store()?.setItem(SECTIONS_KEY, JSON.stringify(v));
      } catch {
        // storage full: the app opens on Web Novels next time
      }
    }, 120);
  });
}
