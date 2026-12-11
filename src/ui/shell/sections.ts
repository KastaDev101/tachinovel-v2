/**
 * The app's main sections (owner's "option 3", 2026-12-10): Web Novels · Manhwa · Anime · ERO · Settings. Each
 * content section has its own bottom bar (its own tabs); a leading switcher button swaps the bar for the sections.
 * Settings shows the sections as its bar. The store flavor has Web Novels and Settings only. Anime's bar is
 * Library · Browse · Downloads · History · More (src/ui/anime/section.tsx).
 *
 * Web Novels' tabs are v1's own (nav.ts activeTab: library, updates, browse, history, plus "more" for its More tab),
 * so every v1 screen, selectTab() call and tab reselect keeps working. While another section shows, activeTab is
 * parked on 'more' (no v1 tab screen counts as visible: their useRefreshWhenShown waits until they show again).
 * A v1 selectTab() from anywhere (onboarding, Help, Insights) brings Web Novels back.
 *
 * Switching sections (owner, 2026-12-11) always lands on the section's default page at its root: Library for Web
 * Novels, Manhwa and Anime, Home for ERO, the Settings home for Settings; pushed screens are popped, gallery panels
 * closed (app.tsx) and the default page is scrolled to its top. Tapping the section that already shows does the same
 * (iOS: a re-tap pops to root; on the default page already, it scrolls to the top like a tab re-tap). A deep link or
 * a v1 selectTab() still goes to its own target (openSection's tab, the pushed novel), a tab swipe stays inside the
 * section, and coming back from the background changes nothing (no code runs). The app reopens (cold start) on the
 * section and tab it was left on.
 */
import { effect, signal } from '@preact/signals';
import { activeTab, popToRoot, stack, type TabName } from '@v1/ui/state/nav.ts';
import { parseSaved, SECTIONS, SECTIONS_KEY, type AnimeTab, type EroTab, type MangaTab, type SavedSections, type SectionId } from './sections-model.ts';

export { parseSaved, SECTIONS, SECTIONS_KEY, sectionsFor } from './sections-model.ts';
export type { AnimeTab, EroTab, MangaTab, SavedSections, SectionId, SectionInfo } from './sections-model.ts';

/** ERO used to be a 6th tab; a phone that had it on opens in the ERO section once. */
const OLD_ERO_KEY = 'tachinovel.v2.eroTab';

function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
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
export const animeTab = signal<AnimeTab>(initial.anime);
export const eroTab = signal<EroTab>(initial.ero);
/** The bar shows the sections instead of the section's tabs. */
export const switcherOpen = signal(false);
/**
 * Tabs of the shown section a tab swipe is peeking at (tab-swipe.ts): a section mounts these panes too, so the
 * neighbour can slide in beside the finger. Empty when no swipe runs.
 */
export const swipePeek = signal<readonly string[]>([]);
/** Tapping the active tab again (scroll to top), per section. */
export const mangaReselect = signal<{ tab: MangaTab; n: number }>({ tab: 'library', n: 0 });
export const animeReselect = signal<{ tab: AnimeTab; n: number }>({ tab: 'library', n: 0 });
export const eroReselect = signal<{ tab: EroTab; n: number }>({ tab: 'home', n: 0 });
/**
 * Bumped each time a section is opened on its default page (a switch, or a re-tap that moved it): the shell
 * (app.tsx) then scrolls that section's shown tab to the top and closes any gallery panel. n 0 = nothing yet.
 */
export const sectionHome = signal<{ section: SectionId; n: number; smooth: boolean }>({ section: initial.section, n: 0, smooth: false });

/** The page a section opens on when switched to (owner, 2026-12-11). Settings has one page (its home). */
export const SECTION_DEFAULT_TAB = { novels: 'library', manhwa: 'library', anime: 'library', ero: 'home' } as const satisfies Record<Exclude<SectionId, 'settings'>, TabName | MangaTab | AnimeTab | EroTab>;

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

/** The section shows its default page (Settings has only its home). */
function onDefaultTab(id: SectionId): boolean {
  if (id === 'novels') return activeTab.peek() === SECTION_DEFAULT_TAB.novels;
  if (id === 'manhwa') return mangaTab.peek() === SECTION_DEFAULT_TAB.manhwa;
  if (id === 'anime') return animeTab.peek() === SECTION_DEFAULT_TAB.anime;
  if (id === 'ero') return eroTab.peek() === SECTION_DEFAULT_TAB.ero;
  return true;
}

/**
 * The section bar's switch (and every caller that just names a section): the section on its default page, at the
 * root, scrolled to the top. The section that already shows, on its default page with nothing pushed: a smooth
 * scroll to the top (a re-tap).
 */
export function selectSection(id: SectionId): void {
  switcherOpen.value = false;
  if (!SECTIONS.some((s) => s.id === id)) return;
  const was = activeSection.peek();
  const pushed = stack.peek().length > 1;
  if (pushed) popToRoot();
  const retap = was === id && !pushed && onDefaultTab(id);
  // Tabs first, then the section, then v1's activeTab (parked on 'more' outside Web Novels): in this order no
  // subscriber sees a half-switched state (installSections' activeTab watcher reads activeSection).
  if (id === 'manhwa') mangaTab.value = SECTION_DEFAULT_TAB.manhwa;
  else if (id === 'anime') animeTab.value = SECTION_DEFAULT_TAB.anime;
  else if (id === 'ero') eroTab.value = SECTION_DEFAULT_TAB.ero;
  novelMemory = SECTION_DEFAULT_TAB.novels;
  if (was !== id) activeSection.value = id;
  setActiveTab(id === 'novels' ? SECTION_DEFAULT_TAB.novels : 'more');
  sectionHome.value = { section: id, n: sectionHome.peek().n + 1, smooth: retap };
}

export function selectMangaTab(t: MangaTab): void {
  if (mangaTab.peek() === t) mangaReselect.value = { tab: t, n: mangaReselect.peek().n + 1 };
  else mangaTab.value = t;
}

export function selectAnimeTab(t: AnimeTab): void {
  if (animeTab.peek() === t) animeReselect.value = { tab: t, n: animeReselect.peek().n + 1 };
  else animeTab.value = t;
}

export function selectEroTab(t: EroTab): void {
  if (eroTab.peek() === t) eroReselect.value = { tab: t, n: eroReselect.peek().n + 1 };
  else eroTab.value = t;
}

/** Native callers and deep links: show a section (and one of its tabs, else its default page) whatever was on screen. */
export function openSection(id: SectionId, tab?: TabName | MangaTab | AnimeTab | EroTab): void {
  selectSection(id);
  if (!tab) return;
  if (id === 'novels') setActiveTab(tab as TabName);
  else if (id === 'manhwa') mangaTab.value = tab as MangaTab;
  else if (id === 'anime') animeTab.value = tab as AnimeTab;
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
  // subscribe() also calls at once with the current value: only a change counts.
  let lastTab = activeTab.peek();
  activeTab.subscribe((t) => {
    const changed = t !== lastTab;
    lastTab = t;
    if (!changed || parking || activeSection.peek() === 'novels') return;
    novelMemory = t;
    switcherOpen.value = false;
    activeSection.value = 'novels';
  });
  // A novel or chapter pushed right over the sections (the home-screen widget's deep link, a link while running,
  // Recovery) belongs to Web Novels: going back lands there (on its default page, Library, as any section switch),
  // not in the section that happened to show.
  stack.subscribe((s) => {
    const first = s[1]?.route.name;
    if ((first === 'novel' || first === 'reader') && activeSection.peek() !== 'novels') {
      novelMemory = SECTION_DEFAULT_TAB.novels;
      activeSection.value = 'novels';
      setActiveTab(novelMemory);
    }
  });
  let timer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    const v: SavedSections = { section: activeSection.value, novel: activeSection.value === 'novels' ? activeTab.value : novelMemory, manga: mangaTab.value, anime: animeTab.value, ero: eroTab.value };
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
