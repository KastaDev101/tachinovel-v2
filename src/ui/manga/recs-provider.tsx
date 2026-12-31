/**
 * Manhwa's side of Top Rated and More Like This (src/ui/recs; the recs script draws them, this script owns the Manhwa
 * data): the sources a ranked title is looked for on (every source that's on, never an 18+ one: these lists are not
 * for ERO; the Browse tab's own sources first, pinned first), each source's search, the library, reading history, the
 * series page and Search (every source). Demo Sources answer the same calls (data.ts), so tests never reach a site.
 */
import type { VNode } from 'preact';
import type { MetaOrigin } from '../../core/meta/contract.ts';
import { Recs, RecsScreen } from '../recs/lazy.tsx';
import { pushV2 } from '../shell/routes.tsx';
import type { Listing, RecsProvider } from '../recs/types.ts';
import { mangaTabOverrides } from './browse-tabs.ts';
import { mangaCall, mangaEnabledSources, mangaLibrary, mangaSources } from './data.ts';
import { inGroup, type BrowseGroup } from './source-groups.ts';
import type { MangaHistoryEntry, MangaListPage, MangaSummary } from './types.ts';

const HISTORY = 300;

const listing = (m: MangaSummary): Listing => ({ sourceId: m.sourceId, key: m.key, title: m.title, ...(m.altTitles?.length ? { altTitles: m.altTitles } : {}), ...(m.cover ? { cover: m.cover } : {}) });

const providers = new Map<BrowseGroup, RecsProvider>();

/** The provider for a Browse tab (its sources are asked first). */
export function mangaRecsProvider(prefer: BrowseGroup = 'general'): RecsProvider {
  let p = providers.get(prefer);
  if (p) return p;
  p = {
    kind: 'manga',
    sources() {
      const tabs = mangaTabOverrides.value;
      const on = (mangaEnabledSources.value ?? []).filter((s) => !s.nsfw);
      const rank = (s: (typeof on)[number]): number => (inGroup(s, prefer, true, tabs) ? 0 : 2) + (s.pinned ? 0 : 1);
      return on
        .map((s, i) => ({ s, i }))
        .sort((a, b) => rank(a.s) - rank(b.s) || a.i - b.i)
        .map(({ s }) => ({ id: s.id, name: s.name }));
    },
    sourceName(id) {
      return mangaSources.peek()?.find((s) => s.id === id)?.name ?? id;
    },
    async search(sourceId, query) {
      const page = await mangaCall<MangaListPage>('manga.list', { sourceId, page: 1, filters: {}, query, background: true });
      return page.items.map(listing);
    },
    library() {
      return (mangaLibrary.value?.entries ?? []).map(listing);
    },
    async reads() {
      const out = (mangaLibrary.peek()?.entries ?? []).filter((e) => e.lastReadAt !== undefined).map(listing);
      const history = await mangaCall<MangaHistoryEntry[]>('manga.history.list', { limit: HISTORY }).catch(() => []);
      return [...out, ...history.map(listing)];
    },
    open(hit) {
      pushV2({ name: 'mangaSeries', sourceId: hit.sourceId, key: hit.key, preview: { sourceId: hit.sourceId, key: hit.key, title: hit.title, ...(hit.cover ? { cover: hit.cover } : {}) } });
    },
    searchAll(query) {
      pushV2({ name: 'mangaSearch', query });
    },
  };
  providers.set(prefer, p);
  return p;
}

/** Manhwa › Browse › Top Rated › See All (route topRated, kind manga): Japanese titles are looked for on the Manga tab's sources first. */
export function MangaTopRatedScreen(p: { origin?: MetaOrigin; genre?: string }): VNode {
  return <RecsScreen name="TopRatedScreen" props={{ provider: mangaRecsProvider(p.origin === 'JP' ? 'manga' : 'general'), ...p }} />;
}

const TOP: Partial<Record<BrowseGroup, { title: string; note: string; args: { origin: MetaOrigin; genre?: string } }>> = {
  general: { title: 'Top Rated Manhwa', note: 'Highest rated Korean comics on AniList.', args: { origin: 'KR' } },
  romance: { title: 'Top Rated Romance', note: 'Highest rated Korean romance on AniList.', args: { origin: 'KR', genre: 'Romance' } },
  manga: { title: 'Top Rated Manga', note: 'Highest rated Japanese comics on AniList.', args: { origin: 'JP' } },
};

/** Manhwa › Browse's Top Rated row for a tab (none on ERO: these lists aren't for 18+). */
export function MangaTopRow(p: { group: BrowseGroup }): VNode | null {
  const t = TOP[p.group];
  if (!t) return null;
  return <Recs view="TopRow" props={{ provider: mangaRecsProvider(p.group), title: t.title, note: t.note, args: t.args, testId: 'manga-row-top-rated', onMore: () => pushV2({ name: 'topRated', kind: 'manga', ...t.args }) }} />;
}

/** A Manhwa series page's More Like This (after the chapter list). */
export function MangaMoreLikeThis(p: { title: string; genres: readonly string[] }): VNode {
  return <Recs view="MoreLikeThis" props={{ provider: mangaRecsProvider('general'), title: p.title, genres: p.genres, testId: 'manga-more-like-this' }} />;
}
