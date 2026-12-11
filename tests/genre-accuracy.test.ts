/**
 * Genre rows and grids are accurate by construction (owner rule 2026-12-11: a genre row showed a series whose own
 * genres were two other ones). A non-matching series must never reach a genre grid, whatever a source answers:
 * an adapter that ignores the filter, a list with wrong tags, an unaudited filter, a source without the genre.
 */
import { describe, expect, it } from 'vitest';
import { genreKey, hasGenre, listedWithGenres, sameGenre } from '../src/ui/discover/genre-match.ts';
import { createGenreLookup, genrePlan, genreRequest, keepGenre, type GenreList } from '../src/ui/manga/genre-grid.ts';
import type { MangaFilter, MangaSummary } from '../src/ui/manga/types.ts';
import { cleanEntry, filtersFromJs } from '../src/core/manga/js/host.ts';
import { cleanEntry as cleanAnimeEntry, cleanFilterDefs } from '../src/core/anime/js/host.ts';

const GENRES = ['Action', 'Fantasy', 'Drama', 'Sports', 'Romance', 'Sci-Fi'];
const genreFilter = (verified: boolean): MangaFilter => ({ id: 'genres', name: 'Genres', type: 'multi', options: GENRES.map((g) => ({ value: g.toLowerCase(), label: g })), ...(verified ? { verified: true } : {}) });
const m = (key: string, tags?: string[]): MangaSummary => ({ sourceId: 'demo-x', key, title: key, ...(tags ? { tags } : {}) });

/** A source whose list ignores the filter: always the same popular page, whatever genre was asked. */
function ignoringList(items: MangaSummary[]): { list: GenreList; asked: Record<string, string[]>[] } {
  const asked: Record<string, string[]>[] = [];
  return {
    asked,
    list: (_id, filters) => {
      asked.push(filters);
      return Promise.resolve({ items, hasNext: false });
    },
  };
}

describe('genre names (genre-match.ts)', () => {
  it('matches the same genre after normalizing, and vetted exact equivalents only', () => {
    expect(sameGenre('Sci-Fi', 'sci fi')).toBe(true);
    expect(sameGenre('Science Fiction', 'Sci-Fi')).toBe(true);
    expect(sameGenre('Shounen', 'Shonen')).toBe(true);
    expect(sameGenre('Sport', 'Sports')).toBe(true);
    expect(genreKey('  Slice of Life ')).toBe('sliceoflife');
  });

  it('never joins different genres (no fuzzy matching)', () => {
    expect(sameGenre('Romance', 'Romantic Comedy')).toBe(false);
    expect(sameGenre('Martial Arts', 'Murim')).toBe(false);
    expect(sameGenre('Yaoi', 'BL')).toBe(false);
    expect(sameGenre('Action', 'Action Fantasy')).toBe(false);
    expect(sameGenre('', '')).toBe(false);
    expect(hasGenre(['Drama', 'Sports'], 'Action')).toBe(false);
    expect(hasGenre(['Drama', 'Sports'], 'Sport')).toBe(true);
  });

  it('a listed series stays by its own tags; without tags only from an audited filter', () => {
    expect(listedWithGenres(['Drama', 'Sports'], ['Action'], true)).toBe(false);
    expect(listedWithGenres(['Action', 'Fantasy'], ['Action', 'Fantasy'], false)).toBe(true);
    expect(listedWithGenres(['Action'], ['Action', 'Fantasy'], true)).toBe(false);
    expect(listedWithGenres(undefined, ['Action'], true)).toBe(true);
    expect(listedWithGenres([], ['Action'], false)).toBe(false);
  });
});

describe('manga genre grids (genre-grid.ts)', () => {
  it('asks a source only for its exact option; a source without the genre is left out', () => {
    expect(genrePlan([genreFilter(true)], 'sci fi')).toEqual({ filterId: 'genres', value: 'sci-fi', label: 'Sci-Fi', verified: true });
    expect(genrePlan([genreFilter(false)], 'Action')?.verified).toBe(false);
    expect(genrePlan([genreFilter(true)], 'Murim')).toBeNull();
    expect(genrePlan([genreFilter(true)], 'Romantic Comedy')).toBeNull();
    expect(genrePlan([], 'Action')).toBeNull();
    const asked: string[] = [];
    const req = genreRequest('demo-x', [genreFilter(true)], 'Murim', { list: (id) => (asked.push(id), Promise.resolve({ items: [], hasNext: false })), lookup: () => Promise.resolve([]) });
    expect(req).toBeNull();
    expect(asked).toEqual([]);
  });

  it('an adapter that ignores the filter never puts a series without the genre in the grid (tagged lists)', async () => {
    // The owner's case: the popular list came back for "Action"; one series is only Drama + Sports.
    const src = ignoringList([m('drama-sports', ['Drama', 'Sports']), m('action-fantasy', ['Action', 'Fantasy']), m('romance', ['Romance'])]);
    const req = genreRequest('demo-x', [genreFilter(true)], 'Action', { list: src.list, lookup: () => Promise.resolve(null) });
    const page = await req!(1);
    expect(page.items.map((x) => x.key)).toEqual(['action-fantasy']);
    expect(src.asked).toEqual([{ genres: ['action'] }]);
  });

  it('untagged series from an unaudited filter show only after their details name the genre', async () => {
    const details: Record<string, string[] | Error> = { a: ['Drama', 'Sports'], b: ['Action'], c: new Error('site down'), d: [] };
    const looked: string[] = [];
    const lookup = createGenreLookup((x) => {
      looked.push(x.key);
      const d = details[x.key];
      return d instanceof Error ? Promise.reject(d) : Promise.resolve({ genres: d ?? [] });
    });
    const src = ignoringList([m('a'), m('b'), m('c'), m('d'), m('e', ['Drama'])]);
    const page = await genreRequest('demo-x', [genreFilter(false)], 'Action', { list: src.list, lookup })!(1);
    expect(page.items.map((x) => x.key)).toEqual(['b']);
    // The tagged one was decided by its own tags (no details opened for it).
    expect(looked.sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('an audited filter is trusted for untagged series, but tagged mismatches still drop', async () => {
    const kept = await keepGenre([m('x'), m('y', ['Drama', 'Sports']), m('z', ['action'])], ['Action'], true, () => Promise.reject(new Error('not asked for audited filters')));
    expect(kept.map((x) => x.key)).toEqual(['x', 'z']);
  });

  it('a demo source with deliberately mismatched tags: nothing but the genre survives, over several pages', async () => {
    const pages: MangaSummary[][] = [
      [m('p1-wrong', ['Comedy']), m('p1-right', ['Fantasy', 'Action'])],
      [m('p2-wrong', ['Drama', 'Sports']), m('p2-wrong2', ['Romance'])],
    ];
    const list: GenreList = (_id, _f, page) => Promise.resolve({ items: pages[page - 1] ?? [], hasNext: page < pages.length });
    const req = genreRequest('demo-x', [genreFilter(true)], 'Fantasy', { list, lookup: () => Promise.resolve(null) })!;
    const p1 = await req(1);
    const p2 = await req(2);
    expect(p1.items.map((x) => x.key)).toEqual(['p1-right']);
    expect(p2.items).toEqual([]);
    expect(p2.hasNext).toBe(false);
  });

  it('the details lookup is cached per series and limited per source', async () => {
    let running = 0;
    let peak = 0;
    let calls = 0;
    const lookup = createGenreLookup(async () => {
      calls++;
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return { genres: ['Action'] };
    }, 2);
    const items = Array.from({ length: 8 }, (_, i) => m(`s${i}`));
    await Promise.all(items.map(lookup));
    await Promise.all(items.map(lookup));
    expect(calls).toBe(8);
    expect(peak).toBeLessThanOrEqual(2);
  });
});

describe('the engine carries what the rules need', () => {
  it('manga: a filter that passed the live audit says verified; list genres become tags', () => {
    const f = filtersFromJs([{ id: 'genres', name: 'Genres', kind: 'multi', verified: true, options: [{ id: 'a', name: 'Action' }] }, { id: 'tags', name: 'Tags', kind: 'tri', options: [{ id: 'b', name: 'B' }] }]);
    expect(f[0]).toMatchObject({ type: 'multi-select', verified: true });
    expect(f[1]).not.toHaveProperty('verified');
    expect(cleanEntry({ key: 'k', title: 't', genres: ['Drama', 'Sports', 3] })?.tags).toEqual(['Drama', 'Sports']);
    expect(cleanEntry({ key: 'k', title: 't' })).not.toHaveProperty('tags');
  });

  it('anime: list genres are kept; verified only on multi/tri filters', () => {
    expect(cleanAnimeEntry({ key: 'k', title: { english: 'T' }, genres: ['Action', ''] })?.genres).toEqual(['Action']);
    const defs = cleanFilterDefs([
      { id: 'genres', name: 'Genre', kind: 'multi', verified: true, options: [{ id: 'Action', name: 'Action' }] },
      { id: 'sort', name: 'Sort', kind: 'sort', verified: true, options: [{ id: '', name: 'Popular' }] },
    ]);
    expect(defs[0]?.verified).toBe(true);
    expect(defs[1]?.verified).toBeUndefined();
  });
});
