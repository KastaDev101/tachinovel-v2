/**
 * AniList's GraphQL API (https://graphql.anilist.co, public, no key; docs https://docs.anilist.co): the queries the
 * metadata client sends and the parsing of their answers into meta/contract.ts shapes. Pure (no network, no app
 * imports): unit-tested from hand-written fixtures in tests/fixtures/meta/.
 *
 * Queries name only the arguments in use (an absent filter is left out, not sent as null). Adult entries are never
 * asked for (isAdult: false), and adult or spoiler tags are dropped.
 */
import type { MetaKind, MetaMatch, MetaPage, MetaStatus, MetaTitle, MetaTopArgs } from './contract.ts';

export const ANILIST_URL = 'https://graphql.anilist.co';
/** Rows per page of a ranked list. */
export const PER_PAGE = 30;
/** Search hits a lookup returns (the UI picks the one that is the same series). */
export const LOOKUP_HITS = 4;
/** Recommendations kept per hit. */
export const RECS_PER_TITLE = 15;
/**
 * A score-ranked list only counts titles at least this many users list (a 95 from 12 users is not a ranking). Novels
 * have fewer readers on AniList, so a lower bar.
 */
export const MIN_POPULARITY: Record<MetaKind, number> = { manga: 1000, novel: 150 };
/** Tags at least this relevant (AniList's rank, 0–100) describe the title. */
const TAG_RANK = 60;
const MAX_TAGS = 6;

const FIELDS = 'id title { romaji english native } synonyms coverImage { large } averageScore popularity status countryOfOrigin format genres startDate { year } chapters isAdult';

export interface GraphQlRequest {
  query: string;
  variables: Record<string, unknown>;
}

/** The kind's format filter: novels are format NOVEL; comics format MANGA (manhwa, manhua, manga; no one-shots). */
function formatArg(kind: MetaKind): string {
  return kind === 'novel' ? 'format: NOVEL' : 'format_in: [MANGA]';
}

/** A ranked list's query (Top Rated, its filters, the same-tag fallback). */
export function topQuery(a: MetaTopArgs): GraphQlRequest {
  const decl = ['$page: Int', '$perPage: Int'];
  const args = ['type: MANGA', formatArg(a.kind), 'isAdult: false'];
  const variables: Record<string, unknown> = { page: Math.max(1, Math.floor(a.page ?? 1)), perPage: PER_PAGE };
  const add = (name: string, type: string, arg: string, value: unknown): void => {
    decl.push(`$${name}: ${type}`);
    args.push(`${arg}: $${name}`);
    variables[name] = value;
  };
  if (a.origin) add('country', 'CountryCode', 'countryOfOrigin', a.origin);
  if (a.status) add('status', 'MediaStatus', 'status', a.status === 'finished' ? 'FINISHED' : 'RELEASING');
  if (a.genre) add('genre', 'String', 'genre', a.genre);
  if (a.genres?.length) add('genreIn', '[String]', 'genre_in', a.genres);
  if (a.tags?.length) add('tagIn', '[String]', 'tag_in', a.tags);
  const byScore = (a.sort ?? 'score') === 'score';
  add('sort', '[MediaSort]', 'sort', byScore ? ['SCORE_DESC', 'POPULARITY_DESC'] : ['POPULARITY_DESC', 'SCORE_DESC']);
  if (byScore) add('minPop', 'Int', 'popularity_greater', MIN_POPULARITY[a.kind]);
  const query = `query (${decl.join(', ')}) { Page(page: $page, perPage: $perPage) { pageInfo { hasNextPage } media(${args.join(', ')}) { ${FIELDS} } } }`;
  return { query, variables };
}

/** Search hits for a title, each with its tags and recommendations. */
export function lookupQuery(kind: MetaKind, title: string): GraphQlRequest {
  const query = `query ($search: String, $perPage: Int, $recs: Int) { Page(page: 1, perPage: $perPage) { media(search: $search, type: MANGA, ${formatArg(kind)}, isAdult: false, sort: [SEARCH_MATCH]) { ${FIELDS} tags { name rank isAdult isMediaSpoiler isGeneralSpoiler } recommendations(sort: [RATING_DESC], perPage: $recs) { nodes { rating mediaRecommendation { ${FIELDS} } } } } } }`;
  return { query, variables: { search: title, perPage: LOOKUP_HITS, recs: RECS_PER_TITLE } };
}

export function genresQuery(): GraphQlRequest {
  return { query: 'query { GenreCollection }', variables: {} };
}

/** A GraphQL answer the service refused (`errors`), or one with no data. */
export class AniListError extends Error {
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AniListError';
    this.status = status;
  }
}

const STATUS: Record<string, MetaStatus> = { FINISHED: 'finished', RELEASING: 'ongoing', HIATUS: 'hiatus', CANCELLED: 'cancelled', NOT_YET_RELEASED: 'upcoming' };

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const int = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter((s): s is string => s !== undefined) : []);

/** The `data` of an answer, or throws what the service said. */
export function dataOf(text: string, status?: number): Json {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AniListError(`AniList answered ${status ?? '?'} with something that isn't JSON`, status);
  }
  const b = obj(body);
  const errors = Array.isArray(b?.errors) ? (b.errors as unknown[]) : [];
  const data = obj(b?.data);
  if (errors.length > 0 && !data) {
    const first = obj(errors[0]);
    throw new AniListError(`AniList: ${str(first?.message) ?? 'request refused'}`, int(first?.status) ?? status);
  }
  if (!data) throw new AniListError('AniList answered without data', status);
  return data;
}

/** One Media object → a MetaTitle; null for adult entries or ones without a usable title. */
export function parseMedia(v: unknown): MetaTitle | null {
  const m = obj(v);
  const id = int(m?.id);
  if (!m || id === undefined || m.isAdult === true) return null;
  const t = obj(m.title);
  const english = str(t?.english);
  const romaji = str(t?.romaji);
  const native = str(t?.native);
  const title = english ?? romaji ?? native;
  if (!title) return null;
  const titles: string[] = [];
  for (const x of [english, romaji, ...strings(m.synonyms), native]) if (x && !titles.includes(x)) titles.push(x);
  const cover = str(obj(m.coverImage)?.large);
  const score = int(m.averageScore);
  const popularity = int(m.popularity);
  const status = STATUS[str(m.status) ?? ''];
  const origin = str(m.countryOfOrigin);
  const format = str(m.format);
  const year = int(obj(m.startDate)?.year);
  const chapters = int(m.chapters);
  return {
    id,
    title,
    titles,
    ...(cover ? { cover } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(popularity !== undefined ? { popularity } : {}),
    ...(status ? { status } : {}),
    ...(origin ? { origin } : {}),
    ...(format ? { format } : {}),
    genres: strings(m.genres),
    ...(year !== undefined ? { year } : {}),
    ...(chapters !== undefined && chapters > 0 ? { chapters } : {}),
  };
}

/** Whether a title belongs to the kind (a novel list keeps NOVEL; a comic list keeps everything but NOVEL). */
export function ofKind(kind: MetaKind, t: MetaTitle): boolean {
  return kind === 'novel' ? t.format === 'NOVEL' : t.format !== 'NOVEL';
}

export function parsePage(text: string, page: number, status?: number): MetaPage {
  const p = obj(dataOf(text, status).Page);
  const items = (Array.isArray(p?.media) ? (p.media as unknown[]) : []).map(parseMedia).filter((x): x is MetaTitle => x !== null);
  return { items, page, hasMore: obj(p?.pageInfo)?.hasNextPage === true && items.length > 0 };
}

function parseTags(v: unknown): string[] {
  const out: { name: string; rank: number }[] = [];
  for (const raw of Array.isArray(v) ? (v as unknown[]) : []) {
    const t = obj(raw);
    const name = str(t?.name);
    if (!t || !name || t.isAdult === true || t.isMediaSpoiler === true || t.isGeneralSpoiler === true) continue;
    const rank = int(t.rank) ?? 0;
    if (rank >= TAG_RANK) out.push({ name, rank });
  }
  return out
    .sort((a, b) => b.rank - a.rank)
    .slice(0, MAX_TAGS)
    .map((t) => t.name);
}

export function parseLookup(text: string, kind: MetaKind, status?: number): MetaMatch[] {
  const p = obj(dataOf(text, status).Page);
  const out: MetaMatch[] = [];
  for (const raw of Array.isArray(p?.media) ? (p.media as unknown[]) : []) {
    const base = parseMedia(raw);
    if (!base) continue;
    const m = obj(raw);
    const nodes = Array.isArray(obj(m?.recommendations)?.nodes) ? (obj(m?.recommendations)?.nodes as unknown[]) : [];
    const recs: MetaTitle[] = [];
    for (const n of nodes) {
      const node = obj(n);
      // A recommendation readers voted down (rating ≤ 0) isn't one.
      if ((int(node?.rating) ?? 0) <= 0) continue;
      const r = parseMedia(node?.mediaRecommendation);
      if (r && r.id !== base.id && ofKind(kind, r) && !recs.some((x) => x.id === r.id)) recs.push(r);
    }
    out.push({ ...base, recommendations: recs, tags: parseTags(m?.tags) });
  }
  return out;
}

export function parseGenres(text: string, status?: number): string[] {
  const list = strings(dataOf(text, status).GenreCollection);
  // Adult-only genres are never offered (the lists never ask for adult entries).
  return list.filter((g) => !/^hentai$/i.test(g));
}
