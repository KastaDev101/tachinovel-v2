/** The pushed Anime screens (route { name: 'anime', to }, route-types.ts), rendered by the lazy script. */
import type { VNode } from 'preact';
import type { AnimeTo } from '../shell/route-types.ts';
import { AnimeSourceScreen } from './browse.tsx';
import { AnimeFeedScreen, AnimeGenreScreen, AnimeSearchScreen } from './discover.tsx';
import { AnimeGenresScreen } from './genres.tsx';
import { AnimeUpdatesScreen } from './lists.tsx';
import { AnimeListsScreen, AnimeMigrateScreen } from './more.tsx';
import { AnimeSeriesScreen } from './series.tsx';
import { AnimePlayerScreen } from './player-lazy.tsx';

export function AnimeRoute({ to }: { to: AnimeTo }): VNode {
  switch (to.screen) {
    case 'source':
      return <AnimeSourceScreen sourceId={to.sourceId} {...(to.query !== undefined ? { query: to.query } : {})} />;
    case 'series':
      return <AnimeSeriesScreen sourceId={to.sourceId} animeKey={to.key} {...(to.preview ? { preview: to.preview } : {})} />;
    case 'search':
      return <AnimeSearchScreen {...(to.query !== undefined ? { query: to.query } : {})} />;
    case 'genre':
      return <AnimeGenreScreen genre={to.genre} />;
    case 'genres':
      return <AnimeGenresScreen />;
    case 'feed':
      return <AnimeFeedScreen kind={to.kind} title={to.title} />;
    case 'updates':
      return <AnimeUpdatesScreen />;
    case 'lists':
      return <AnimeListsScreen />;
    case 'migrate':
      return <AnimeMigrateScreen sourceId={to.sourceId} animeKey={to.key} {...(to.title ? { title: to.title } : {})} {...(to.keys ? { keys: to.keys } : {})} />;
    case 'player':
      return <AnimePlayerScreen sourceId={to.sourceId} animeKey={to.key} episode={to.episode} />;
  }
}
