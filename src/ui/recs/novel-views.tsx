/** Web Novels' Top Rated row, See All and More Like This: the shared views with Web Novels' provider. */
import type { VNode } from 'preact';
import type { MetaOrigin } from '../../core/meta/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { novelProvider } from './novel-provider.ts';
import { MoreLikeThis, TopRatedScreen, TopRow } from './recs.tsx';

export function NovelTopRow(): VNode {
  return <TopRow provider={novelProvider} title="Top Rated" testId="novel-row-top-rated" note="Highest rated novels on AniList." onMore={() => pushV2({ name: 'topRated', kind: 'novel' })} />;
}

export function NovelTopRatedScreen(p: { origin?: MetaOrigin; genre?: string }): VNode {
  return <TopRatedScreen provider={novelProvider} {...p} />;
}

export function NovelMoreLikeThis(p: { pluginId: string; path: string; name: string; genres: readonly string[] }): VNode {
  return <MoreLikeThis provider={novelProvider} title={p.name} genres={p.genres} testId="novel-more-like-this" />;
}
