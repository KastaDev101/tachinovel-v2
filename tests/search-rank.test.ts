import { describe, expect, it } from 'vitest';
import { bestMatches, didYouMean, matchScore, norm, rankByMatch } from '../src/ui/media/search-rank.ts';

describe('gallery search matching', () => {
  it('normalizes accents, case and punctuation', () => {
    expect(norm('  Café—Été! ')).toBe('cafe ete');
  });
  it('scores exact > phrase > all words > some words > none', () => {
    const q = 'red dress';
    const s = ['Red Dress', 'Studio set: red dress part 2', 'Dress in red, studio', 'Red shoes', 'Beach'].map((t) => matchScore(t, q));
    expect(s[0]).toBe(4);
    expect(s[1]).toBe(3);
    expect(s[2]).toBeGreaterThanOrEqual(2);
    expect(s[2]).toBeLessThan(3);
    expect(s[3]).toBeGreaterThan(0);
    expect(s[3]).toBeLessThan(2);
    expect(s[4]).toBe(0);
  });
  it('tolerates one typo in longer words and prefixes', () => {
    expect(matchScore('Cosplay collection', 'cosplya')).toBeGreaterThanOrEqual(2);
    expect(matchScore('Photographer set', 'photo')).toBeGreaterThanOrEqual(2);
    expect(matchScore('Cat', 'car')).toBe(0);
  });
  it('lifts strong matches but keeps site order among equals and drops nothing', () => {
    const items = ['Beach day', 'Night walk', 'Night walk two', 'Walk'];
    expect(rankByMatch(items, 'night walk', (x) => x)).toEqual(['Night walk', 'Night walk two', 'Walk', 'Beach day']);
  });
  it('finds names by alias and suggests close spellings', () => {
    const genres = [{ n: 'Cosplay', aka: ['costume play'] }, { n: 'Outdoor', aka: [] }];
    expect(bestMatches(genres, 'costume', (g) => [g.n, ...g.aka]).map((g) => g.n)).toEqual(['Cosplay']);
    expect(didYouMean('outdor', ['Cosplay', 'Outdoor'])).toBe('Outdoor');
    expect(didYouMean('outdoor', ['Outdoor'])).toBe(null);
    expect(didYouMean('xyz', ['Outdoor'])).toBe(null);
  });
});
