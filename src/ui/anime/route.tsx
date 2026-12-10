/** The pushed Anime screens (route { name: 'anime', to }, route-types.ts), rendered by the lazy script. */
import type { VNode } from 'preact';
import type { AnimeTo } from '../shell/route-types.ts';
import { AnimeSearchScreen, AnimeSourceScreen } from './browse.tsx';
import { AnimeSeriesScreen } from './series.tsx';
import { AnimePlayerScreen } from './web-player.tsx';

export function AnimeRoute({ to }: { to: AnimeTo }): VNode {
  switch (to.screen) {
    case 'source':
      return <AnimeSourceScreen sourceId={to.sourceId} {...(to.query !== undefined ? { query: to.query } : {})} />;
    case 'series':
      return <AnimeSeriesScreen sourceId={to.sourceId} animeKey={to.key} {...(to.preview ? { preview: to.preview } : {})} />;
    case 'search':
      return <AnimeSearchScreen {...(to.query !== undefined ? { query: to.query } : {})} />;
    case 'player':
      return <AnimePlayerScreen sourceId={to.sourceId} animeKey={to.key} episode={to.episode} />;
  }
}
