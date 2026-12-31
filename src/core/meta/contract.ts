/**
 * Ratings and recommendations from a public metadata service (AniList's GraphQL API, https://graphql.anilist.co: public,
 * no key), for Web Novels and Manhwa: Top Rated lists and "More Like This" (src/ui/recs). Personal flavor only. The
 * core asks the service (meta/service.ts: a day's cache, AniList's rate limit); the UI matches each title to the
 * owner's own sources (src/ui/recs/match.ts). Types only: the UI imports them too.
 *
 * Kinds: `novel` = AniList format NOVEL (light novels and web novels from Korea, China and Japan); `manga` = format
 * MANGA (manhwa, manhua and manga; countryOfOrigin KR / CN / JP tells them apart). Adult entries are never asked for.
 */

export type MetaKind = 'novel' | 'manga';
/** Country of origin filter: Korean, Chinese, Japanese. */
export type MetaOrigin = 'KR' | 'CN' | 'JP';
/** Publishing status as the UI shows it (AniList's FINISHED / RELEASING / HIATUS / CANCELLED / NOT_YET_RELEASED). */
export type MetaStatus = 'finished' | 'ongoing' | 'hiatus' | 'cancelled' | 'upcoming';
export type MetaSort = 'score' | 'popularity';

/** One title as the metadata service lists it. */
export interface MetaTitle {
  /** The service's id (AniList Media id). */
  id: number;
  /** Shown: the English title when there is one, else the romanized one. */
  title: string;
  /** Every title it goes by (English, romanized, native, synonyms), for matching listings on the owner's sources. */
  titles: string[];
  cover?: string;
  /** Mean user score, 0–100. */
  score?: number;
  /** How many users list it. */
  popularity?: number;
  status?: MetaStatus;
  /** ISO country of origin (KR, CN, JP, TW). */
  origin?: string;
  /** AniList format (MANGA, NOVEL, ONE_SHOT). */
  format?: string;
  genres: string[];
  year?: number;
  chapters?: number;
}

export interface MetaPage {
  items: MetaTitle[];
  page: number;
  hasMore: boolean;
}

export interface MetaTopArgs {
  kind: MetaKind;
  origin?: MetaOrigin;
  /** finished = FINISHED, ongoing = RELEASING. */
  status?: 'finished' | 'ongoing';
  /** One genre (the See All filter). */
  genre?: string;
  /** Any of these genres (More Like This's fallback). */
  genres?: string[];
  /** Any of these tags (More Like This's fallback). */
  tags?: string[];
  sort?: MetaSort;
  /** 1-based. */
  page?: number;
  /** Pull to refresh: ask the service again instead of the day's copy. */
  refresh?: boolean;
}

/** A search hit for a series the owner opened, with what readers of it also liked and its tags. */
export interface MetaMatch extends MetaTitle {
  /** AniList user recommendations, best rated first (adult ones and other kinds left out). */
  recommendations: MetaTitle[];
  /** Its strongest tags (no spoiler or adult tags), most relevant first. */
  tags: string[];
}

export interface MetaLookupArgs {
  kind: MetaKind;
  title: string;
  refresh?: boolean;
}

export interface MetaMethods {
  /** A ranked list (Top Rated rows and See All; More Like This's same-tag fallback). Cached a day. */
  'meta.top': { args: MetaTopArgs; result: MetaPage };
  /** The service's best search hits for a title (the UI checks which one is the same series). Cached a day. */
  'meta.lookup': { args: MetaLookupArgs; result: { candidates: MetaMatch[] } };
  /** The service's genre names (See All's genre filter). Cached a week. */
  'meta.genres': { args: { refresh?: boolean } | undefined; result: string[] };
}
