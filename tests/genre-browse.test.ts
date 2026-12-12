/**
 * Genre cards (src/ui/discover/genre-browse.tsx, src/ui/anime/genres.tsx): white names stay readable on every tone,
 * every genre lands in exactly one section, and a card's cover always comes from a title that has that genre.
 */
import { describe, expect, it } from 'vitest';
import { GENRE_TONES, genreTone } from '../src/ui/discover/genre-tones.ts';
import { animeGenreSections, genreCards, homeGenreNames } from '../src/ui/anime/genre-sections.ts';
import { orderGenres } from '../src/ui/discover/taste.ts';
import type { Hit } from '../src/ui/anime/discover.tsx';

const lum = (hex: string): number => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * (c[0] as number) + 0.7152 * (c[1] as number) + 0.0722 * (c[2] as number);
};

describe('genre card tones', () => {
  it.each(GENRE_TONES)('white text on %s passes WCAG AA (4.5:1)', (tone) => {
    expect((1.05 / (lum(tone) + 0.05))).toBeGreaterThanOrEqual(4.5);
  });

  it('neighbouring cards in the anime sections never share a tone', () => {
    for (const row of [['Action', 'Fantasy', 'School', 'Thriller', 'Horror', 'Psychological'], ['Adventure', 'Comedy', 'Drama', 'Romance', 'Sci-Fi', 'Slice of Life']])
      for (let i = 1; i < row.length; i++) expect(genreTone(row[i] as string)).not.toBe(genreTone(row[i - 1] as string));
  });

  it('a genre keeps its tone (by name, any spelling)', () => {
    expect(genreTone('Sci-Fi')).toBe(genreTone('sci fi'));
    expect(genreTone('Romance')).not.toBe(genreTone('Action'));
    expect(GENRE_TONES).toContain(genreTone('Some New Genre'));
  });
});

// Anime site 1's genre filter options (RECON), plus two adult ones and one the taste bans.
const SITE = ['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Hentai', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller', 'Villainess', 'School', 'Seinen'];

describe('anime genre sections', () => {
  it('owner taste first, then the popular ones, themes, audience; every genre once; banned never', () => {
    const names = orderGenres(SITE, undefined, false);
    const sections = animeGenreSections(names, false);
    expect(sections.map((s) => s.title)).toEqual(['For You', 'Popular', 'Moods & Themes', 'Audience', 'More Genres']);
    expect(sections[0]?.genres).toEqual(['Action', 'Fantasy', 'School', 'Thriller', 'Horror', 'Psychological']);
    expect(sections[1]?.genres).toEqual(['Adventure', 'Comedy', 'Drama', 'Romance', 'Sci-Fi', 'Slice of Life']);
    const all = sections.flatMap((s) => s.genres);
    expect(new Set(all).size).toBe(all.length);
    expect(all.sort()).toEqual(names.slice().sort());
    expect(all).not.toContain('Villainess');
    expect(all).not.toContain('Ecchi');
  });

  it('with the 18+ setting on, adult genres get their own Mature section', () => {
    const sections = animeGenreSections(orderGenres(SITE, undefined, true), true);
    expect(sections.find((s) => s.title === 'Mature')?.genres.sort()).toEqual(['Ecchi', 'Hentai']);
  });

  it('the Browse row is For You then Popular, ten at most', () => {
    expect(homeGenreNames(orderGenres(SITE, undefined, false))).toEqual(['Action', 'Fantasy', 'School', 'Thriller', 'Horror', 'Psychological', 'Adventure', 'Comedy', 'Drama', 'Romance']);
  });
});

describe('genre card covers', () => {
  const hit = (key: string, genres: string[], cover = `https://img.test/${key}.jpg`): Hit => ({ sourceId: 's', entry: { key, title: { english: key }, ids: {}, genres, cover } });

  it('each card shows a title that has the genre, no cover twice, none when nothing fits', () => {
    const pool = [hit('a', ['Action', 'Fantasy']), hit('b', ['Fantasy']), hit('c', ['Comedy']), hit('d', [])];
    const cards = genreCards(['Action', 'Fantasy', 'Horror', 'Comedy'], pool);
    expect(cards).toEqual([
      { name: 'Action', art: 'https://img.test/a.jpg' },
      { name: 'Fantasy', art: 'https://img.test/b.jpg' },
      { name: 'Horror' },
      { name: 'Comedy', art: 'https://img.test/c.jpg' },
    ]);
  });
});
