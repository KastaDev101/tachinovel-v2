/**
 * The metadata client (src/core/meta): AniList's answers parsed from hand-written fixtures (tests/fixtures/meta, written
 * from the public schema, never fetched), the queries it sends, and the service's cache (a day for lists), its
 * argument checks and its error wording. No request leaves the PC: `post` is a fake answering from the fixtures.
 */
import { describe, expect, it } from 'vitest';
import { lookupQuery, MIN_POPULARITY, parseGenres, parseLookup, parsePage, PER_PAGE, topQuery } from '../src/core/meta/anilist.ts';
import { cleanTopArgs, META_CACHE, MetaService } from '../src/core/meta/service.ts';
import { RateGroup } from '../src/core/media/rate.ts';
import { ResultCache } from '../src/core/net/result-cache.ts';
import { META_FIXTURE, metaAsk, metaFixture, metaFixtureFor } from './helpers/meta-fixtures.ts';

describe('AniList answers (fixtures)', () => {
  it('a Top Rated page: titles, scores, origin, status; adult entries dropped; English title first', () => {
    const pg = parsePage(metaFixture(META_FIXTURE.topNovel), 1, 200);
    expect(pg.page).toBe(1);
    expect(pg.hasMore).toBe(true);
    expect(pg.items.map((m) => m.id)).toEqual([900001, 900002, 900003, 900004, 900005, 900007]);
    expect(pg.items.some((m) => m.title === 'Adult Entry')).toBe(false);
    const [heir, europa, pale] = pg.items;
    expect(heir).toMatchObject({ title: 'The Clockwork Heir', score: 91, origin: 'JP', status: 'ongoing', format: 'NOVEL' });
    expect(europa).toMatchObject({ title: 'Signal From Europa', origin: 'KR', status: 'finished', chapters: 412 });
    // No English title: the romanized one is shown; synonyms are alt titles for matching.
    expect(pale?.title).toBe('Pale Harbor');
    expect(pale?.titles).toContain('Cangbai Gang');
    const glass = pg.items.find((m) => m.id === 900007);
    expect(glass?.score).toBeUndefined();
    expect(glass?.cover).toBeUndefined();
    expect(glass?.status).toBe('upcoming');
    expect(pg.items.find((m) => m.id === 900005)?.status).toBe('hiatus');
  });

  it('the last page says so', () => {
    const pg = parsePage(metaFixture(META_FIXTURE.topNovelPage2), 2, 200);
    expect(pg.hasMore).toBe(false);
    expect(pg.items.map((m) => m.title)).toEqual(['Starfall Academy', 'Library of Lost Doors']);
  });

  it('a lookup: tags without spoilers, adult ones or low ranks; recommendations voted up, not adult, same kind, not itself', () => {
    const c = parseLookup(metaFixture(META_FIXTURE.lookupManga), 'manga', 200);
    expect(c.map((m) => m.id)).toEqual([920010, 920001]);
    const m = c[1];
    expect(m?.tags).toEqual(['Regression', 'Swordplay', 'Male Protagonist']);
    expect(m?.recommendations.map((r) => r.title)).toEqual(['The Last Necromancer', 'Heavenly Duke', 'A Recommendation No Source Lists']);
    // The novel of the same series is a different kind: not a manga recommendation.
    expect(m?.recommendations.some((r) => r.format === 'NOVEL')).toBe(false);
    const n = parseLookup(metaFixture(META_FIXTURE.lookupNovel), 'novel', 200)[0];
    expect(n?.recommendations.map((r) => r.id)).toEqual([900003, 900012]);
    expect(n?.tags).toEqual(['Steampunk', 'Inheritance']);
  });

  it('genre names (no adult genre) and refused answers', () => {
    const g = parseGenres(metaFixture(META_FIXTURE.genres), 200);
    expect(g).toContain('Romance');
    expect(g).not.toContain('Hentai');
    expect(() => parsePage(metaFixture(META_FIXTURE.error429), 1, 429)).toThrow(/Too Many Requests/);
    expect(() => parsePage('<html>oops</html>', 1, 502)).toThrow(/isn't JSON/);
  });
});

describe('AniList queries', () => {
  it('Top Rated novels: NOVEL format, no adult, by score with a popularity floor, only the filters given', () => {
    const q = topQuery({ kind: 'novel', page: 2 });
    expect(q.query).toContain('format: NOVEL');
    expect(q.query).toContain('isAdult: false');
    expect(q.query).not.toContain('countryOfOrigin:');
    expect(q.variables).toMatchObject({ page: 2, perPage: PER_PAGE, sort: ['SCORE_DESC', 'POPULARITY_DESC'], minPop: MIN_POPULARITY.novel });
  });

  it('Top Rated manhwa: comics (not novels) of an origin, status and genre', () => {
    const q = topQuery({ kind: 'manga', origin: 'KR', status: 'finished', genre: 'Romance' });
    expect(q.query).toContain('format_in: [MANGA]');
    expect(q.query).toContain('countryOfOrigin: $country');
    expect(q.variables).toMatchObject({ country: 'KR', status: 'FINISHED', genre: 'Romance' });
    expect(topQuery({ kind: 'manga', status: 'ongoing' }).variables.status).toBe('RELEASING');
    expect(topQuery({ kind: 'manga', tags: ['Regression'] }).variables.tagIn).toEqual(['Regression']);
    expect(topQuery({ kind: 'manga', sort: 'popularity' }).variables.minPop).toBeUndefined();
  });

  it('a lookup searches the title with tags and recommendations', () => {
    const q = lookupQuery('manga', 'Crimson Blacksmith');
    expect(q.variables.search).toBe('Crimson Blacksmith');
    expect(q.query).toContain('recommendations(sort: [RATING_DESC]');
    expect(q.query).toContain('isAdult: false');
  });

  it('the test router picks the fixture AniList would answer with', () => {
    const ask = (r: { query: string; variables: Record<string, unknown> }) => metaFixtureFor(metaAsk({ body: JSON.stringify(r) }));
    expect(ask(topQuery({ kind: 'novel' }))).toBe(META_FIXTURE.topNovel);
    expect(ask(topQuery({ kind: 'novel', page: 2 }))).toBe(META_FIXTURE.topNovelPage2);
    expect(ask(topQuery({ kind: 'manga', origin: 'KR' }))).toBe(META_FIXTURE.topMangaKr);
    expect(ask(topQuery({ kind: 'manga', tags: ['Regression'] }))).toBe(META_FIXTURE.topMangaTags);
    expect(ask(lookupQuery('novel', 'x'))).toBe(META_FIXTURE.lookupNovel);
    expect(ask(lookupQuery('manga', 'x'))).toBe(META_FIXTURE.lookupManga);
  });
});

function service(opts: { status?: number; body?: (body: string) => string } = {}) {
  // Real time plus a jump the tests add (the rate group's waits run on real timers).
  const clock = { skip: 0, get t(): number {
    return Date.now() + this.skip;
  } };
  const posts: string[] = [];
  const timer = { set: (ms: number, cb: () => void) => setTimeout(cb, ms) as unknown as number, clear: (id: number) => clearTimeout(id) };
  const rate = new RateGroup(() => clock.t, timer);
  rate.setHint({ maxConcurrent: 2, minGapMs: 0 });
  const results = new ResultCache({ now: () => clock.t });
  const svc = new MetaService({
    results,
    rate,
    post: (url, body) => {
      posts.push(body);
      const text = opts.body ? opts.body(body) : metaFixture(metaFixtureFor(metaAsk({ body })));
      return Promise.resolve({ status: opts.status ?? 200, url, text, headers: {} });
    },
  });
  return { svc, posts, clock };
}

describe('the metadata service', () => {
  it('keeps a list a day: the same ask within the day is not sent again; after it, a fresh copy is fetched', async () => {
    const { svc, posts, clock } = service();
    const a = await svc.top({ kind: 'novel' });
    const b = await svc.top({ kind: 'novel', page: 1 });
    expect(b).toEqual(a);
    expect(posts.length).toBe(1);
    // Another filter is another list.
    await svc.top({ kind: 'novel', status: 'finished' });
    expect(posts.length).toBe(2);
    clock.skip += META_CACHE.LIST_FRESH_MS - 1000;
    await svc.top({ kind: 'novel' });
    expect(posts.length).toBe(2);
    // A day on: the copy is still answered while a fresh one loads.
    clock.skip += 2000;
    expect(await svc.top({ kind: 'novel' })).toEqual(a);
    await new Promise((r) => setTimeout(r, 20));
    expect(posts.length).toBe(3);
  });

  it('refresh asks again and replaces the copy', async () => {
    const { svc, posts } = service();
    await svc.top({ kind: 'manga', origin: 'KR' });
    await svc.top({ kind: 'manga', origin: 'KR', refresh: true });
    expect(posts.length).toBe(2);
    await svc.top({ kind: 'manga', origin: 'KR' });
    expect(posts.length).toBe(2);
  });

  it('lookups are keyed by title (any case), genres once', async () => {
    const { svc, posts } = service();
    const a = await svc.lookup({ kind: 'manga', title: 'Crimson Blacksmith' });
    await svc.lookup({ kind: 'manga', title: 'crimson blacksmith' });
    expect(posts.length).toBe(1);
    expect(a.candidates[1]?.title).toBe('Crimson Blacksmith');
    await svc.genres(undefined);
    await svc.genres(undefined);
    expect(posts.length).toBe(2);
  });

  it('checks its arguments', () => {
    const { svc } = service();
    expect(() => cleanTopArgs({ kind: 'anime' })).toThrow(/kind/);
    expect(() => cleanTopArgs({ kind: 'manga', origin: 'US' })).toThrow(/origin/);
    expect(() => cleanTopArgs({ kind: 'manga', page: 99 })).toThrow(/page/);
    expect(cleanTopArgs({ kind: 'manga', tags: ['a', 'b', 'c', 'd'], genre: ' ' })).toEqual({ kind: 'manga', tags: ['a', 'b', 'c'], page: 1 });
    expect(() => svc.lookup({ kind: 'manga', title: '  ' })).toThrow(/title/);
    try {
      cleanTopArgs({ kind: 'x' });
    } catch (e) {
      expect((e as { code?: string }).code).toBe('INVALID_ARGS');
    }
  });

  it('a busy AniList (429) is a retryable NETWORK error in plain words, and nothing is cached', async () => {
    const { svc, posts } = service({ status: 429, body: () => metaFixture(META_FIXTURE.error429) });
    const err = (await svc.top({ kind: 'novel' }).catch((e: unknown) => e)) as { code?: string; retryable?: boolean; message?: string };
    expect(err.code).toBe('NETWORK');
    expect(err.retryable).toBe(true);
    expect(err.message).toBe('AniList is busy right now (too many requests). Try again in a minute.');
    expect((err as { reason?: string }).reason).toBe('rate-limited');
    // Asked again (after the pause a 429 asks for), not answered from a cache.
    await svc.top({ kind: 'novel' }).catch(() => undefined);
    expect(posts.length).toBe(2);
  }, 20_000);

  it('a down AniList (5xx page) says so', async () => {
    const { svc } = service({ status: 503, body: () => '<html>down</html>' });
    const err = (await svc.genres(undefined).catch((e: unknown) => e)) as { code?: string; message?: string };
    expect(err.code).toBe('NETWORK');
    expect(err.message).toBe('AniList is having trouble right now. Try again later.');
    expect((err as { reason?: string }).reason).toBe('site-down');
  });
});
