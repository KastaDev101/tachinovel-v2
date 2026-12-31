/**
 * Screens v2 pushes on v1's navigation stack (same Navigator: push/pop animation, edge-swipe back, kept state).
 * v1's Route union doesn't know them, so they go through pushV2(); the shell's route table renders them here.
 * Names are plain identifiers (the Navigator puts them in a class name: layer-<name>).
 */
import type { VNode } from 'preact';
import { push, type Route } from '@v1/ui/state/nav.ts';
import type { V2Route } from './route-types.ts';
import { AnimeLazy } from '../anime/lazy.tsx';
import { HealNotesLazy } from '../heal/lazy.tsx';
import { MangaLazy } from '../manga/lazy.tsx';
import { NovelPopularScreen } from '../novels/popular.tsx';
import { NovelSourcesScreen } from '../novels/sources.tsx';
import { RecsScreen } from '../recs/lazy.tsx';
import { VaultSettingsScreen } from '../vault/lazy.tsx';
import { EroSettingsScreen, NovelSettingsScreen, PcSyncScreen } from './settings-screens.tsx';

export type { V2Route } from './route-types.ts';

export function pushV2(route: V2Route): void {
  push(route as unknown as Route);
}

export function renderV2Route(route: V2Route): VNode {
  switch (route.name) {
    case 'settingsNovels':
      return <NovelSettingsScreen />;
    case 'settingsManga':
      return <MangaLazy name="MangaSettingsScreen" props={{}} />;
    case 'settingsEro':
      return <EroSettingsScreen />;
    case 'settingsSync':
      return <PcSyncScreen />;
    case 'settingsVault':
      return <VaultSettingsScreen />;
    case 'mangaSource':
      return <MangaLazy name="MangaSourceScreen" props={{ sourceId: route.sourceId, ...(route.query !== undefined ? { query: route.query } : {}), ...(route.listing ? { listing: route.listing } : {}) }} />;
    case 'mangaSeries':
      return <MangaLazy name="MangaSeriesScreen" props={{ sourceId: route.sourceId, mangaKey: route.key, ...(route.preview ? { preview: route.preview } : {}) }} />;
    case 'mangaReader':
      return <MangaLazy name="MangaReaderScreen" props={{ sourceId: route.sourceId, mangaKey: route.key, chapterKey: route.chapterKey, ...(route.title ? { title: route.title } : {}), ...(route.atEnd ? { atEnd: true } : {}) }} />;
    case 'mangaSearch':
      return <MangaLazy name="MangaGlobalSearchScreen" props={route.query !== undefined ? { query: route.query } : {}} />;
    case 'mangaGenre':
      return <MangaLazy name="MangaGenreScreen" props={{ genre: route.genre, ...(route.adult ? { adult: true } : {}), ...(route.group ? { group: route.group } : {}) }} />;
    case 'mangaDownloads':
      return <MangaLazy name="MangaDownloadsScreen" props={{}} />;
    case 'mangaForYou':
      return <MangaLazy name="MangaForYouScreen" props={{}} />;
    case 'mangaCategories':
      return <MangaLazy name="MangaCategoriesScreen" props={{}} />;
    case 'mangaUpdates':
      return <MangaLazy name="MangaNewChaptersScreen" props={{}} />;
    case 'mangaMigrate':
      return <MangaLazy name="MangaMigrateScreen" props={{ sourceId: route.sourceId, mangaKey: route.key, ...(route.title ? { title: route.title } : {}) }} />;
    case 'mangaMigrateAll':
      return <MangaLazy name="MangaMigrateAllScreen" props={{ sourceId: route.sourceId, ...(route.keys ? { keys: route.keys } : {}) }} />;
    case 'mangaBrowseTab':
      return <MangaLazy name="MangaBrowseTabScreen" props={{ tab: route.tab }} />;
    case 'mangaSources':
      return <MangaLazy name="MangaSourcesScreen" props={{}} />;
    case 'novelSources':
      return <NovelSourcesScreen />;
    case 'novelPopular':
      return <NovelPopularScreen />;
    case 'topRated': {
      const p = { ...(route.origin ? { origin: route.origin } : {}), ...(route.genre ? { genre: route.genre } : {}) };
      return route.kind === 'manga' ? <MangaLazy name="MangaTopRatedScreen" props={p} /> : <RecsScreen name="NovelTopRatedScreen" props={p} />;
    }
    case 'healNotes':
      return <HealNotesLazy />;
    case 'settingsAnime':
      return <AnimeLazy name="AnimeSettingsScreen" props={{}} testId="anime-loading-settings" />;
    case 'anime':
      return <AnimeLazy name="AnimeRoute" props={{ to: route.to }} />;
  }
}
