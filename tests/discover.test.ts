/** The discovery homes' pure parts (src/ui/discover): merging rows from several sources, and the taste profile. */
import { describe, expect, it } from 'vitest';
import { Deduper, dedupeKey, mergeInterleaved, normTitle, settledLists } from '../src/ui/discover/merge.ts';
import { isAdultGenre, orderGenres, tasteExcluded, tasteQueries, tasteRank, type TasteHit } from '../src/ui/discover/taste.ts';

describe('merge', () => {
  it('normalizes titles: case, accents, punctuation, ×, a leading "the"', () => {
    expect(normTitle('The Hunter × Hunter (2011)')).toBe('hunter x hunter 2011');
    expect(normTitle('Pokémon: Horizons!')).toBe('pokemon horizons');
    expect(normTitle('Fate/stay night & Friends')).toBe(normTitle('fate stay night and friends'));
    expect(dedupeKey('Anything', 42)).toBe('al:42');
    expect(dedupeKey('The Show')).toBe('t:show');
  });

  it('dedupes by AniList id, or by any title when an id is missing on either side', () => {
    const d = new Deduper();
    expect(d.add(['Starfall Academy', 'Hoshifuri Gakuen'], 100)).toBe(true);
    expect(d.add(['Different English Name'], 100)).toBe(false); // same id
    expect(d.add(['hoshifuri gakuen'])).toBe(false); // no id, same romaji
    expect(d.add(['Starfall Academy Season 2'], 101)).toBe(true);
    expect(d.has(['STARFALL ACADEMY'])).toBe(true);
  });

  it('interleaves sources so one never fills the row, skipping duplicates, up to a limit', () => {
    type T = { t: string; id?: number };
    const a: T[] = [{ t: 'A1', id: 1 }, { t: 'A2', id: 2 }, { t: 'Shared', id: 9 }];
    const b: T[] = [{ t: 'Shared (2026)', id: 9 }, { t: 'B2' }, { t: 'a1' }];
    const out = mergeInterleaved([a, b], (x) => ({ titles: [x.t], anilist: x.id }));
    expect(out.map((x) => x.t)).toEqual(['A1', 'Shared (2026)', 'A2', 'B2']);
    expect(mergeInterleaved([a, b], (x) => ({ titles: [x.t], anilist: x.id }), 2)).toHaveLength(2);
  });

  it('settledLists keeps what answered and says when every source failed offline', () => {
    const ok: PromiseSettledResult<number[]> = { status: 'fulfilled', value: [1] };
    const off: PromiseSettledResult<number[]> = { status: 'rejected', reason: { offline: true } };
    const isOff = (r: unknown): boolean => (r as { offline?: boolean }).offline === true;
    expect(settledLists([ok, off], isOff)).toEqual({ lists: [[1]], failed: 1, offline: false });
    expect(settledLists([off, off], isOff).offline).toBe(true);
    expect(settledLists([], isOff).offline).toBe(false);
  });
});

describe('taste profile', () => {
  const options = ['Action', 'Fantasy', 'School', 'Horror', 'Thriller', 'Romance', 'Ecchi', 'Comedy', 'System'].map((g) => ({ id: g.toLowerCase(), name: g }));

  it('asks for the liked genres a source has (Action + Fantasy together), mature only with the adult setting', () => {
    const q = tasteQueries(options, { adult: false, max: 10 });
    expect(q[0]).toMatchObject({ group: 'action-fantasy', ids: ['action', 'fantasy'] });
    expect(q.map((x) => x.ids.join('+'))).toEqual(['action+fantasy', 'system', 'school', 'thriller', 'horror']);
    expect(tasteQueries(options, { adult: true, max: 10 }).some((x) => x.ids.includes('ecchi'))).toBe(true);
    expect(tasteQueries(options, { adult: false }).length).toBeLessThanOrEqual(5);
    expect(tasteQueries([{ id: 'x', name: 'Cooking' }], { adult: true })).toEqual([]);
  });

  it('excludes villainess stories and pure romance, keeps romance as a subplot', () => {
    expect(tasteExcluded('I Became the Villainess of the Story')).toBe(true);
    expect(tasteExcluded('Otome Game Survival')).toBe(true);
    expect(tasteExcluded('Quiet Love', ['Romance'])).toBe(true);
    expect(tasteExcluded('Quiet Love', ['Romance', 'Comedy'])).toBe(true);
    expect(tasteExcluded('Blade and Heart', ['Romance', 'Action'])).toBe(false);
    expect(tasteExcluded('Solo Hunter')).toBe(false);
  });

  it('ranks titles found by more liked queries first, drops skipped and excluded ones', () => {
    const hit = (key: string, weight: number, genres: string[], score?: number): TasteHit<string> => ({ item: key, key, title: key, weight, genres, ...(score !== undefined ? { score } : {}) });
    const ranked = tasteRank([hit('solo', 3, ['Action', 'Fantasy']), hit('academy', 2, ['School']), hit('solo', 2, ['School']), hit('owned', 3, ['Action']), hit('villainess tea party', 3, ['Action']), hit('gem', 2, ['Horror'], 90)], { skip: new Set(['owned']) });
    expect(ranked).toEqual(['solo', 'gem', 'academy']);
  });

  it('Show 18+ Titles off drops adult titles and adult-genre finds from the ranking; on (the default) keeps them', () => {
    const hits: TasteHit<string>[] = [
      { item: 'clean', key: 'clean', title: 'Clean', weight: 3, genres: ['Action'] },
      { item: 'marked', key: 'marked', title: 'Marked', weight: 3, genres: ['Action'], adult: true },
      { item: 'spicy', key: 'spicy', title: 'Spicy', weight: 1.5, genres: ['Ecchi'] },
      { item: 'smut', key: 'smut', title: 'Smut', weight: 1, genres: ['Smut'] },
    ];
    expect(tasteRank(hits, { adult: false })).toEqual(['clean']);
    expect(tasteRank(hits, { adult: true })).toEqual(['clean', 'marked', 'spicy', 'smut']);
    expect(tasteRank(hits)).toHaveLength(4); // callers without the setting: unchanged
    expect(isAdultGenre('ecchi')).toBe(true);
    expect(isAdultGenre('Mature')).toBe(true);
    expect(isAdultGenre('Hentai')).toBe(true);
    expect(isAdultGenre('Action')).toBe(false);
  });

  it('orders genre chips: liked first, the rest A-Z, adult and excluded ones hidden', () => {
    expect(orderGenres(['Romance', 'Comedy', 'Horror', 'Action', 'Ecchi', 'Villainess', 'Fantasy', 'action'])).toEqual(['Action', 'Fantasy', 'Horror', 'Comedy', 'Romance']);
    expect(orderGenres(['Ecchi', 'Action'], undefined, true)).toEqual(['Action', 'Ecchi']);
  });
});
