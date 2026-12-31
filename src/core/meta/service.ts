/**
 * The metadata client (personal flavor): Top Rated lists, a title's recommendations and tags, and the genre names, from
 * AniList (meta/anilist.ts). Every answer is kept in the core's parsed-results cache (net/result-cache.ts, memory and
 * device): fresh for a day (lookups three days, genres a week), and shown up to a week old while a fresh copy loads, so
 * a list is asked of AniList at most about once a day per filter. Requests go through one RateGroup (media/rate.ts:
 * at most 2 at once, 700 ms apart ≈ 85 a minute, under AniList's 90; a 429 waits out Retry-After and slows the pace)
 * with a 20 s timeout each. Pull to refresh (`refresh`) asks again and replaces the copy.
 */
import type { MediaHttpResponse } from '../media/contract.ts';
import type { RateGroup } from '../media/rate.ts';
import { ResultCache } from '../net/result-cache.ts';
import { ANILIST_URL, AniListError, genresQuery, lookupQuery, parseGenres, parseLookup, parsePage, topQuery, type GraphQlRequest } from './anilist.ts';
import type { MetaKind, MetaLookupArgs, MetaMatch, MetaMethods, MetaPage, MetaTopArgs } from './contract.ts';

const HOUR = 3600_000;
export const META_CACHE = {
  LIST_FRESH_MS: 24 * HOUR,
  LOOKUP_FRESH_MS: 72 * HOUR,
  GENRES_FRESH_MS: 7 * 24 * HOUR,
  /** A copy this old is still shown while a fresh one loads (and when AniList can't be reached). */
  STALE_MS: 7 * 24 * HOUR,
  TIMEOUT_MS: 20_000,
};
/** AniList's pace: requests at once and the gap between starts. */
export const META_RATE = { maxConcurrent: 2, minGapMs: 700 };

const CACHE_ID = 'meta:anilist';
const CACHE_VERSION = '1';

export interface MetaServiceDeps {
  /** A POST; rejects with the network error (no connection, timeout). */
  post(url: string, body: string, headers: Record<string, string>, timeoutMs: number): Promise<MediaHttpResponse>;
  results: ResultCache;
  rate: RateGroup;
}

const invalid = (message: string): Error => Object.assign(new Error(message), { code: 'INVALID_ARGS' });

function kindOf(v: unknown): MetaKind {
  if (v === 'novel' || v === 'manga') return v;
  throw invalid('kind must be novel or manga');
}

const cleanList = (v: unknown, max: number): string[] | undefined => {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw invalid('genres and tags must be lists of names');
  const out = [...new Set((v as string[]).map((s) => s.trim()).filter(Boolean))].slice(0, max);
  return out.length ? out : undefined;
};

/** The arguments as the cache keys them (validated; absent filters left out). */
export function cleanTopArgs(a: unknown): MetaTopArgs {
  const o = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
  const kind = kindOf(o.kind);
  const out: MetaTopArgs = { kind };
  if (o.origin !== undefined && o.origin !== null) {
    if (o.origin !== 'KR' && o.origin !== 'CN' && o.origin !== 'JP') throw invalid('origin must be KR, CN or JP');
    out.origin = o.origin;
  }
  if (o.status !== undefined && o.status !== null) {
    if (o.status !== 'finished' && o.status !== 'ongoing') throw invalid('status must be finished or ongoing');
    out.status = o.status;
  }
  if (o.genre !== undefined && o.genre !== null) {
    if (typeof o.genre !== 'string') throw invalid('genre must be a name');
    if (o.genre.trim()) out.genre = o.genre.trim();
  }
  const genres = cleanList(o.genres, 3);
  if (genres) out.genres = genres;
  const tags = cleanList(o.tags, 3);
  if (tags) out.tags = tags;
  if (o.sort !== undefined && o.sort !== null) {
    if (o.sort !== 'score' && o.sort !== 'popularity') throw invalid('sort must be score or popularity');
    out.sort = o.sort;
  }
  const page = typeof o.page === 'number' && Number.isFinite(o.page) ? Math.floor(o.page) : 1;
  if (page < 1 || page > 50) throw invalid('page must be 1-50');
  out.page = page;
  return out;
}

/** A refused or failed answer in the bridge's words (retryable: AniList is busy, down, or the request timed out). */
function wireError(err: unknown): Error {
  if (err instanceof AniListError) {
    const busy = err.status === 429;
    const down = err.status !== undefined && err.status >= 500;
    return Object.assign(new Error(busy ? 'AniList is busy right now (too many requests). Try again in a minute.' : down ? 'AniList is having trouble right now. Try again later.' : err.message), {
      code: busy || down ? 'NETWORK' : 'UNKNOWN',
      retryable: busy || down,
      // The app's failure wording (ErrorState: "Rate Limited" / "Site Down", with Try Again), not "Can't Connect".
      ...(busy ? { reason: 'rate-limited' } : down ? { reason: 'site-down' } : {}),
    });
  }
  return err instanceof Error ? err : new Error(String(err));
}

export class MetaService {
  private readonly d: MetaServiceDeps;
  constructor(d: MetaServiceDeps) {
    this.d = d;
  }

  private async ask(req: GraphQlRequest): Promise<{ text: string; status: number }> {
    const body = JSON.stringify(req);
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
    const r = await this.d.rate.fetch(ANILIST_URL, () => this.d.post(ANILIST_URL, body, headers, META_CACHE.TIMEOUT_MS));
    // GraphQL errors come back as 400/404 with a JSON body: dataOf reads them; a non-JSON failure page is a status error.
    if (r.status !== 200 && !/^\s*\{/.test(r.text)) throw new AniListError(`AniList answered ${r.status}`, r.status);
    return { text: r.text, status: r.status };
  }

  private cached<T>(call: string, args: unknown, freshMs: number, refresh: boolean, compute: () => Promise<T>): Promise<T> {
    const key = ResultCache.key(CACHE_ID, CACHE_VERSION, call, args);
    const run = async (): Promise<T> => {
      try {
        return await compute();
      } catch (err) {
        throw wireError(err);
      }
    };
    if (refresh)
      return run().then((v) => {
        this.d.results.put(key, v);
        return v;
      });
    return this.d.results.get(key, { freshMs, staleMs: META_CACHE.STALE_MS }, run);
  }

  top(raw: unknown): Promise<MetaPage> {
    const args = cleanTopArgs(raw);
    const refresh = (raw as { refresh?: unknown } | null)?.refresh === true;
    return this.cached('top', args, META_CACHE.LIST_FRESH_MS, refresh, async () => {
      const r = await this.ask(topQuery(args));
      return parsePage(r.text, args.page ?? 1, r.status);
    });
  }

  lookup(raw: unknown): Promise<{ candidates: MetaMatch[] }> {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Partial<MetaLookupArgs>;
    const kind = kindOf(o.kind);
    const title = typeof o.title === 'string' ? o.title.trim().slice(0, 200) : '';
    if (!title) throw invalid('title is required');
    return this.cached('lookup', { kind, title: title.toLowerCase() }, META_CACHE.LOOKUP_FRESH_MS, o.refresh === true, async () => {
      const r = await this.ask(lookupQuery(kind, title));
      return { candidates: parseLookup(r.text, kind, r.status) };
    });
  }

  genres(raw: unknown): Promise<string[]> {
    const refresh = (raw as { refresh?: unknown } | null)?.refresh === true;
    return this.cached('genres', null, META_CACHE.GENRES_FRESH_MS, refresh, async () => {
      const r = await this.ask(genresQuery());
      return parseGenres(r.text, r.status);
    });
  }

  handlers(): { [K in keyof MetaMethods]: (args: MetaMethods[K]['args']) => Promise<MetaMethods[K]['result']> } {
    return {
      'meta.top': (a) => this.top(a),
      'meta.lookup': (a) => this.lookup(a),
      'meta.genres': (a) => this.genres(a),
    };
  }
}
