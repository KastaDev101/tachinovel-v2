/**
 * Screens v2 pushes on v1's navigation stack (same Navigator: push/pop animation, edge-swipe back, kept state).
 * v1's Route union doesn't know them, so they go through pushV2(); the shell's route table renders them here.
 * Names are plain identifiers (the Navigator puts them in a class name: layer-<name>).
 */
import type { VNode } from 'preact';
import { push, type Route } from '@v1/ui/state/nav.ts';
import type { MangaSummary } from '../manga/types.ts';
import { MangaDownloadsScreen, MangaForYouScreen, MangaSettingsScreen } from '../manga/more.tsx';
import { MangaReaderScreen } from '../manga/reader.tsx';
import { MangaGlobalSearchScreen } from '../manga/search.tsx';
import { MangaSeriesScreen } from '../manga/series.tsx';
import { MangaSourceScreen } from '../manga/source.tsx';
import { EroSettingsScreen, NovelSettingsScreen, PcSyncScreen } from './settings-screens.tsx';

export type V2Route =
  | { name: 'settingsNovels' }
  | { name: 'settingsManga' }
  | { name: 'settingsEro' }
  | { name: 'settingsSync' }
  | { name: 'mangaSource'; sourceId: string; query?: string; listing?: string }
  | { name: 'mangaSeries'; sourceId: string; key: string; preview?: MangaSummary }
  | { name: 'mangaReader'; sourceId: string; key: string; chapterKey: string; title?: string; atEnd?: boolean }
  | { name: 'mangaSearch'; query?: string }
  | { name: 'mangaDownloads' }
  | { name: 'mangaForYou' };

export function pushV2(route: V2Route): void {
  push(route as unknown as Route);
}

export function renderV2Route(route: V2Route): VNode {
  switch (route.name) {
    case 'settingsNovels':
      return <NovelSettingsScreen />;
    case 'settingsManga':
      return <MangaSettingsScreen />;
    case 'settingsEro':
      return <EroSettingsScreen />;
    case 'settingsSync':
      return <PcSyncScreen />;
    case 'mangaSource':
      return <MangaSourceScreen sourceId={route.sourceId} {...(route.query !== undefined ? { query: route.query } : {})} {...(route.listing ? { listing: route.listing } : {})} />;
    case 'mangaSeries':
      return <MangaSeriesScreen sourceId={route.sourceId} mangaKey={route.key} {...(route.preview ? { preview: route.preview } : {})} />;
    case 'mangaReader':
      return <MangaReaderScreen sourceId={route.sourceId} mangaKey={route.key} chapterKey={route.chapterKey} {...(route.title ? { title: route.title } : {})} {...(route.atEnd ? { atEnd: true } : {})} />;
    case 'mangaSearch':
      return <MangaGlobalSearchScreen {...(route.query !== undefined ? { query: route.query } : {})} />;
    case 'mangaDownloads':
      return <MangaDownloadsScreen />;
    case 'mangaForYou':
      return <MangaForYouScreen />;
  }
}
