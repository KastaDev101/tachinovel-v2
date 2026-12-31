/**
 * AniList GraphQL answered from hand-written fixtures (tests/fixtures/meta, written from AniList's public schema; no
 * real data, never fetched): `metaRouter` plugs into the native mock's router, so the core's meta.* handlers run their
 * real code against these shapes and no request leaves the PC. Which fixture answers is read from the POSTed query and
 * variables, like the real API would read them.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { NativeHttpRequest } from '../../src/core/native-api.ts';
import type { Route } from './native-mock.ts';

const dir = path.resolve(import.meta.dirname, '..', 'fixtures', 'meta');

export const META_FIXTURE = {
  topNovel: 'top-novel.json',
  topNovelPage2: 'top-novel-page2.json',
  topMangaKr: 'top-manga-kr.json',
  topMangaTags: 'top-manga-tags.json',
  lookupManga: 'lookup-manga.json',
  lookupNovel: 'lookup-novel.json',
  genres: 'genres.json',
  error429: 'error-429.json',
} as const;

export function metaFixture(name: string): string {
  return readFileSync(path.join(dir, name), 'utf8');
}

export interface MetaAsk {
  query: string;
  variables: Record<string, unknown>;
}

/** The query and variables of an AniList POST. */
export function metaAsk(req: Pick<NativeHttpRequest, 'body'>): MetaAsk {
  const o = JSON.parse(req.body ?? '{}') as { query?: string; variables?: Record<string, unknown> };
  return { query: o.query ?? '', variables: o.variables ?? {} };
}

/** Which fixture AniList would answer this ask with. */
export function metaFixtureFor(ask: MetaAsk): string {
  const q = ask.query;
  const v = ask.variables;
  if (q.includes('GenreCollection')) return META_FIXTURE.genres;
  const novel = q.includes('format: NOVEL');
  if (typeof v.search === 'string') return novel ? META_FIXTURE.lookupNovel : META_FIXTURE.lookupManga;
  if (novel) return Number(v.page ?? 1) >= 2 ? META_FIXTURE.topNovelPage2 : META_FIXTURE.topNovel;
  if (v.tagIn !== undefined) return META_FIXTURE.topMangaTags;
  return META_FIXTURE.topMangaKr;
}

export interface MetaRouterOptions {
  /** Answer every ask with this instead (an error fixture, a status). */
  fail?: { status: number; fixture?: string };
}

/** The native mock's router for graphql.anilist.co (undefined for every other URL). */
export function metaRouter(opts: MetaRouterOptions = {}): (req: NativeHttpRequest) => Route | undefined {
  return (req) => {
    if (!req.url.startsWith('https://graphql.anilist.co')) return undefined;
    if (opts.fail) return { status: opts.fail.status, body: opts.fail.fixture ? metaFixture(opts.fail.fixture) : 'error', headers: { 'content-type': 'application/json' } };
    return { status: 200, body: metaFixture(metaFixtureFor(metaAsk(req))), headers: { 'content-type': 'application/json' } };
  };
}

/** The AniList asks the core sent. */
export function metaAsks(requests: readonly NativeHttpRequest[]): MetaAsk[] {
  return requests.filter((r) => r.url.startsWith('https://graphql.anilist.co')).map(metaAsk);
}
