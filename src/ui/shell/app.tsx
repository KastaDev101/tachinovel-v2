/**
 * v2 app shell (replaces v1's ui/app.tsx at build time: tools/v1.ts appShellPlugin). Same boot, appearance, global
 * listeners and navigation stack as v1's; the stack's root is the sectioned shell instead of v1's five tabs:
 *
 *   Web Novels  Library · Browse · Downloads · History · More   (v1's screens; no Updates tab: new chapters in Library)
 *   Manhwa      Library · Browse · Downloads · History · More   (src/ui/manga; New Chapters is a Library filter)
 *   Anime       Library · Browse · Downloads · History · More   (src/ui/anime; Browse = a discovery home, sources in Settings)
 *   ERO         Home · Saved · Downloads · Recent · Watch       (src/ui/media/ero-section.ts)
 *   Settings    app-wide settings + a page per content type     (settings-screens.tsx)
 *
 * Every section and tab stays mounted once shown (state kept); a section switch opens it on its default page at the
 * top (sections.ts selectSection), tab switches inside a section keep each tab's scroll; pushed screens slide over the whole shell
 * (v1's Navigator: iOS push/pop, interactive edge-swipe back).
 */
import { useComputed } from '@preact/signals';
import { render, type VNode } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { CategoryPickerHost } from '@v1/ui/components/category-picker.tsx';
import { ErrorState, ToastHost } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Navigator } from '@v1/ui/components/navigator.tsx';
import { NoticeHost } from '@v1/ui/components/notice-banner.tsx';
import { bridge } from '@v1/ui/bridge/client.ts';
import { installPressManager } from '@v1/ui/lib/gestures.ts';
import { DiagnosticsScreen } from '@v1/ui/screens/diagnostics.tsx';
import { ForYouScreen, GenreScreen, LatestScreen } from '@v1/ui/screens/genre.tsx';
// Their own script (www/ui-novel-screens.js, tools/ui-chunk.ts NOVEL_SCREENS_CHUNK).
import { GlobalSearchScreen, SourceScreen } from '../novel-screens/lazy.tsx';
import { HelpScreen } from '@v1/ui/screens/help.tsx';
import { HistoryScreen } from '@v1/ui/screens/history.tsx';
import { LibraryScreen } from '@v1/ui/screens/library.tsx';
import { MigrateScreen, MigrateSearchScreen } from '@v1/ui/screens/migrate.tsx';
import { NarrationScreen } from '@v1/ui/screens/narration.tsx';
import { NovelScreen } from '@v1/ui/screens/novel.tsx';
import { LaunchIntro } from '@v1/ui/screens/onboarding.tsx';
import { ReaderTips } from '@v1/ui/screens/reader-tips.tsx';
import { ReaderScreen } from '@v1/ui/screens/reader/reader.tsx';
import { SettingsScreen } from '@v1/ui/screens/settings.tsx';
import { SourceSettingsScreen } from '@v1/ui/screens/source-settings.tsx';
// Insights is its own script (src/ui/insights, 2026-12-12): index.html keeps its budget.
import { StatsScreen } from '../insights/lazy.tsx';
import { installLifecycle } from '@v1/ui/state/lifecycle.ts';
import { activeTab, pop, popToRoot, push, selectTab, stack, type Route, type TabName } from '@v1/ui/state/nav.ts';
import { boot, bootError, booted, installEventListeners, library, settings } from '@v1/ui/state/store.ts';
import { installBackLabels } from './back-label.ts';
import { ensureShellSymbols } from './icons.ts';
import { renderV2Route, type V2Route } from './routes.tsx';
import { SectionBar, type BarTab } from './section-bar.tsx';
import { activeSection, installSections, mangaTab, sectionHome, selectMangaTab, swipePeek, type SectionId } from './sections.ts';
import { NovelBrowseScreen } from '../novels/browse.tsx';
import { closeVoicePanels } from '../native/panel.ts';
import { installTabSwipe } from './tab-swipe.ts';
import { NovelMoreScreen, SettingsHome } from './settings-screens.tsx';
import { installNovelNewChapters, novelLibraryDot } from './new-chapters.ts';
import { installNovelChapterView } from './novel-chapter-view.ts';
import { installNovelAddTo } from './novel-add-to.ts';
import { installNovelDownloadsList } from './novel-downloads-list.tsx';
import { installNovelTabs, NOVEL_DOWNLOADS_SLOT, NovelDownloadsTab } from './novel-tabs.tsx';
import { MangaLazy, mangaUpdatesBadge, preloadMangaUi } from '../manga/lazy.tsx';
import { AnimeSection, animeBarTabs } from '../anime/section.tsx';
import { preloadAnimeUi } from '../anime/lazy.tsx';
import { EroSection, eroBarTabs } from '../media/ero-host.tsx';
import { eroHomeScript } from '../ero-home/lazy.ts';
import './shell.css';
import './tokens-a.css'; // design A token + component layer: after every v1 and shell style (DECISION.md §3)
import './screen-props.ts';

/**
 * Every section's bar is Library · Browse · Downloads · History · More (owner, 2026-12-10: no Updates tab; new chapters
 * show in the Library). `id` is the bar's name for a tab; Downloads sits in v1's 'updates' slot (novel-tabs.tsx).
 */
const NOVEL_TABS: { name: TabName; id: string; label: string; icon: string; render: () => VNode }[] = [
  { name: 'library', id: 'library', label: 'Library', icon: 'books.vertical.fill', render: () => <LibraryScreen /> },
  { name: 'browse', id: 'browse', label: 'Browse', icon: 'safari', render: () => <NovelBrowseScreen /> },
  { name: NOVEL_DOWNLOADS_SLOT, id: 'downloads', label: 'Downloads', icon: 'arrow.down.circle', render: () => <NovelDownloadsTab /> },
  { name: 'history', id: 'history', label: 'History', icon: 'clock.fill', render: () => <HistoryScreen /> },
  { name: 'more', id: 'more', label: 'More', icon: 'ellipsis.circle.fill', render: () => <NovelMoreScreen /> },
];

const MANGA_TABS: { name: (typeof mangaTab)['value']; label: string; icon: string }[] = [
  { name: 'library', label: 'Library', icon: 'books.vertical.fill' },
  { name: 'browse', label: 'Browse', icon: 'safari' },
  { name: 'downloads', label: 'Downloads', icon: 'arrow.down.circle' },
  { name: 'history', label: 'History', icon: 'clock.fill' },
  { name: 'more', label: 'More', icon: 'ellipsis.circle.fill' },
];

function NovelSection({ active }: { active: boolean }): VNode {
  const tab = activeTab.value;
  // The library is always mounted: it is the boot payload's screen, and boot timing, WebContent recovery
  // (recovery.ts) and launch actions wait for its content even when the app reopens on another tab or section.
  const mounted = useRef(new Set<TabName>(['library']));
  if (active) mounted.current.add(tab);
  // A tab swipe's neighbour (tab-swipe.ts) mounts when the swipe starts.
  if (active) for (const id of swipePeek.value) mounted.current.add(NOVEL_TABS.find((t) => t.id === id)?.name ?? tab);
  return (
    <>
      {NOVEL_TABS.filter((t) => mounted.current.has(t.name)).map((t) => (
        <div class={`tab-pane${active && t.name === tab ? ' is-active' : ''}`} key={t.name} inert={!active || t.name !== tab} data-tab={t.id}>
          {t.render()}
        </div>
      ))}
    </>
  );
}

function noAnimations(): boolean {
  return window.__TACHI_DEV__?.noAnimations === true || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function SectionsRoot(): VNode {
  const section = activeSection.value;
  // Web Novels is always mounted (its library is the boot screen, see NovelSection).
  const mounted = useRef(new Set<SectionId>(['novels']));
  mounted.current.add(section);
  const panes = useRef(new Map<SectionId, HTMLElement>());
  const first = useRef(true);

  useEffect(() => ensureShellSymbols(), []);

  // Swipe between the shown section's tabs (tab-swipe.ts), driven by the bar's own tab list.
  const rootEl = useRef<HTMLDivElement>(null);
  const barTabs = useRef<BarTab[]>([]);
  useEffect(() => (rootEl.current ? installTabSwipe(rootEl.current, () => barTabs.current) : undefined), []);

  // The section that comes in fades in (opacity only, 200 ms): instant like a tab switch, but readable as a change.
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const el = panes.current.get(section);
    if (el && !noAnimations()) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }, [section]);

  // A section opened on its default page (sections.ts selectSection: a switch or a re-tap): its shown tab back to the
  // top, at once after a switch, smoothly on a re-tap of the page that already shows.
  const home = sectionHome.value;
  useLayoutEffect(() => {
    if (home.n === 0) return;
    const tabPane = panes.current.get(home.section)?.querySelector<HTMLElement>(':scope > .tab-pane.is-active');
    for (const el of tabPane?.querySelectorAll<HTMLElement>('.screen-scroll, .tn-v.is-embedded > .body') ?? []) {
      if (home.smooth && !noAnimations()) el.scrollTo({ top: 0, behavior: 'smooth' });
      else el.scrollTop = 0;
    }
  }, [home.n]);

  let tabs: BarTab[] = [];
  if (section === 'novels') {
    const tab = activeTab.value;
    const dot = novelLibraryDot.value;
    tabs = NOVEL_TABS.map((t) => ({ id: t.id, label: t.label, icon: t.icon, active: t.name === tab, testId: `tab-${t.id}`, onClick: () => selectTab(t.name), ...(t.id === 'library' ? { dot } : {}) }));
  } else if (section === 'manhwa') {
    const tab = mangaTab.value;
    const dot = mangaUpdatesBadge.value > 0;
    tabs = MANGA_TABS.map((t) => ({ id: t.name, label: t.label, icon: t.icon, active: t.name === tab, testId: `manga-tab-${t.name}`, onClick: () => selectMangaTab(t.name), ...(t.name === 'library' ? { dot } : {}) }));
  } else if (section === 'anime') {
    tabs = animeBarTabs();
  } else if (section === 'ero') {
    tabs = eroBarTabs();
  }

  barTabs.current = tabs;

  const pane = (id: SectionId, body: VNode): VNode | null =>
    mounted.current.has(id) ? (
      <div
        class={`section-pane${section === id ? ' is-active' : ''}`}
        key={id}
        data-section={id}
        inert={section !== id}
        ref={(el) => {
          if (el) panes.current.set(id, el);
        }}
      >
        {body}
      </div>
    ) : null;

  return (
    <div class="tabs-root sections-root" data-section={section} ref={rootEl}>
      {pane('novels', <NovelSection active={section === 'novels'} />)}
      {__FLAVOR__ === 'personal' && pane('manhwa', <MangaLazy name="MangaSection" props={{ active: section === 'manhwa' }} />)}
      {__FLAVOR__ === 'personal' && pane('anime', <AnimeSection active={section === 'anime'} />)}
      {__FLAVOR__ === 'personal' && pane('ero', <EroSection active={section === 'ero'} />)}
      {pane(
        'settings',
        <div class="tab-pane is-active" data-tab="settings">
          <SettingsHome />
        </div>,
      )}
      <SectionBar tabs={tabs} />
    </div>
  );
}

function renderRoute(route: Route | V2Route): VNode {
  switch (route.name) {
    case 'tabs':
      return <SectionsRoot />;
    case 'novel':
      return <NovelScreen pluginId={route.pluginId} path={route.path} {...(route.preview ? { preview: route.preview } : {})} />;
    case 'reader':
      return <ReaderScreen pluginId={route.pluginId} novelPath={route.novelPath} chapterPath={route.chapterPath} {...(route.novelName !== undefined ? { novelName: route.novelName } : {})} />;
    case 'source':
      return <SourceScreen pluginId={route.pluginId} {...(route.query !== undefined ? { query: route.query } : {})} {...(route.openFilters ? { openFilters: true } : {})} {...(route.filters ? { filters: route.filters } : {})} {...(route.mode ? { mode: route.mode } : {})} />;
    case 'globalSearch':
      return <GlobalSearchScreen {...(route.query !== undefined ? { query: route.query } : {})} />;
    case 'genre':
      return <GenreScreen genre={route.genre} {...(route.pluginId !== undefined ? { pluginId: route.pluginId } : {})} {...(route.also ? { also: route.also } : {})} />;
    case 'latest':
      return <LatestScreen />;
    case 'forYou':
      return <ForYouScreen />;
    case 'sourceSettings':
      return <SourceSettingsScreen pluginId={route.pluginId} />;
    case 'settings':
      return <SettingsScreen page={route.page} />;
    case 'stats':
      return <StatsScreen />;
    case 'migrate':
      return <MigrateScreen />;
    case 'migrateSearch':
      return <MigrateSearchScreen pluginId={route.pluginId} path={route.path} />;
    case 'diagnostics':
      return <DiagnosticsScreen />;
    case 'help':
      return <HelpScreen />;
    case 'narration':
      return <NarrationScreen />;
    case 'settingsNovels':
    case 'settingsManga':
    case 'settingsEro':
    case 'settingsSync':
    case 'settingsVault':
    case 'mangaSource':
    case 'mangaSeries':
    case 'mangaReader':
    case 'mangaSearch':
    case 'mangaGenre':
    case 'mangaDownloads':
    case 'mangaForYou':
    case 'mangaCategories':
    case 'mangaUpdates':
    case 'mangaMigrate':
    case 'mangaMigrateAll':
    case 'mangaBrowseTab':
    case 'mangaSources':
    case 'novelSources':
    case 'novelPopular':
    case 'topRated':
    case 'healNotes':
    case 'settingsAnime':
    case 'anime':
      return renderV2Route(route);
  }
}

function Splash(): VNode {
  return (
    <div class="splash" aria-busy="true">
      <div class="splash-mark">
        <Icon name="books.vertical.fill" size={44} />
      </div>
    </div>
  );
}

function App(): VNode {
  const err = bootError.value;
  const ready = booted.value;
  const appearance = useComputed(() => settings.value.appearance).value;

  useEffect(() => {
    const root = document.documentElement;
    if (appearance === 'system') root.removeAttribute('data-appearance');
    else root.setAttribute('data-appearance', appearance);
  }, [appearance]);

  if (err) {
    return (
      <div class="boot-error">
        <ErrorState error={err} onRetry={() => void boot()} />
      </div>
    );
  }
  if (!ready) return <Splash />;
  return (
    <>
      <Navigator render={renderRoute} />
      <CategoryPickerHost />
      <NoticeHost />
      <ToastHost />
      <LaunchIntro />
      <ReaderTips />
    </>
  );
}

function applyDevSafeArea(): void {
  const flags = window.__TACHI_DEV__;
  const sa = flags?.safeArea;
  const root = document.documentElement;
  if (sa) {
    if (sa.top !== undefined) root.style.setProperty('--safe-top', `${sa.top}px`);
    if (sa.bottom !== undefined) root.style.setProperty('--safe-bottom', `${sa.bottom}px`);
    if (sa.left !== undefined) root.style.setProperty('--safe-left', `${sa.left}px`);
    if (sa.right !== undefined) root.style.setProperty('--safe-right', `${sa.right}px`);
  }
  if (flags?.noAnimations) root.classList.add('no-animations');
}

/**
 * A tachinovel://open link while the app runs (core app.openLink → `app.deepLink`): Web Novels, the novel, and the
 * chapter if the link names one. (v1 only handled the link a cold start carries: store.ts boot.)
 */
function installRunningDeepLinks(): void {
  bridge().on('app.deepLink', (p) => {
    if (!booted.peek() || !p?.pluginId || !p.novelPath) return;
    popToRoot();
    const entry = library.peek().find((e) => e.pluginId === p.pluginId && e.path === p.novelPath);
    push({ name: 'novel', pluginId: p.pluginId, path: p.novelPath, ...(entry ? { preview: entry } : {}) });
    if (p.chapterPath) push({ name: 'reader', pluginId: p.pluginId, novelPath: p.novelPath, chapterPath: p.chapterPath, ...(entry ? { novelName: entry.name } : {}) });
  });
}

export function start(): void {
  applyDevSafeArea();
  installBackLabels();
  installPressManager();
  installEventListeners();
  installLifecycle();
  installSections();
  // A section opened on its default page leaves no gallery/voice panel over it (a notification tapped while one was
  // open: the target shows). The bar itself sits under panels, so a tap on it never finds one open.
  sectionHome.subscribe((h) => {
    if (h.n > 0) closeVoicePanels();
  });
  installNovelTabs();
  installNovelNewChapters();
  installNovelChapterView();
  installNovelAddTo();
  installNovelDownloadsList();
  installRunningDeepLinks();
  window.addEventListener('keydown', (e) => {
    if ((e.key === 'Escape' || (e.altKey && e.key === 'ArrowLeft')) && !document.querySelector('.sheet-wrap, .mock-native')) {
      if (stack.peek().length > 1) pop();
    }
  });
  const host = document.getElementById('app');
  if (!host) throw new Error('#app missing');
  render(<App />, host);
  void boot();
  if (__FLAVOR__ === 'personal') {
    // The section the app reopens on loads its screens' script at once, alongside the boot call, instead of after the
    // first paint (cold start on Manhwa: the script used to start ~80 ms after the page, docs/perf/2026-12-11); the
    // others when the page is idle, so a first switch finds them ready.
    const opening = activeSection.peek();
    preloadMangaUi(opening === 'manhwa' ? 0 : 1500);
    preloadAnimeUi(opening === 'anime' ? 0 : 2500);
    if (opening === 'ero') void eroHomeScript.load().catch(() => undefined);
    else eroHomeScript.prefetch(3500);
  }
}
