/**
 * The anime Genres screen's sections and card covers (genres.tsx), pure (no app imports): which section each genre is
 * in, Browse's row, and each card's cover from titles that have the genre.
 */
import type { GenreCardData } from '../discover/genre-browse.tsx';
import { hasGenre } from '../discover/genre-match.ts';
import { isAdultGenre, normGenre, OWNER_TASTE } from '../discover/taste.ts';
import type { Hit } from './discover.tsx';

/** Most watched anime genres (Crunchyroll / AniList / MAL order of size), shown first after the owner's own. */
export const POPULAR_GENRES: readonly string[] = ['Action', 'Adventure', 'Fantasy', 'Comedy', 'Drama', 'Romance', 'Sci-Fi', 'Slice of Life'];
/** Moods and themes: what a show feels like or is about. */
export const THEME_GENRES: readonly string[] = ['Mystery', 'Thriller', 'Suspense', 'Psychological', 'Horror', 'Supernatural', 'Isekai', 'School', 'Mecha', 'Sports', 'Music', 'Military', 'Historical', 'Martial Arts', 'Super Power', 'Mahou Shoujo', 'Space', 'Gourmet', 'Award Winning'];
/** Who it is written for (MAL's "Demographics"). */
export const AUDIENCE_GENRES: readonly string[] = ['Shounen', 'Shoujo', 'Seinen', 'Josei', 'Kids'];

const inList = (list: readonly string[], name: string): boolean => list.some((g) => normGenre(g) === normGenre(name));

/** The owner's liked genres among `names`, in taste order (taste.ts). */
function likedOf(names: readonly string[], adult: boolean): string[] {
  const out: string[] = [];
  for (const g of OWNER_TASTE) {
    if (g.adult) continue;
    for (const n of g.genres) {
      const hit = names.find((x) => normGenre(x) === normGenre(n));
      if (hit && !out.includes(hit)) out.push(hit);
    }
  }
  return adult ? out : out.filter((n) => !isAdultGenre(n));
}

/**
 * The Genres screen's sections. `names` = orderGenres(...) of the sources' genre options (banned and, without the
 * 18+ setting, adult genres already out). Every genre is in exactly one section.
 */
export function animeGenreSections(names: readonly string[], adult: boolean): { title: string; genres: string[] }[] {
  const used = new Set<string>();
  const take = (pick: (n: string) => boolean, max = Infinity): string[] => {
    const out: string[] = [];
    for (const n of names) {
      if (out.length >= max || used.has(n) || !pick(n)) continue;
      used.add(n);
      out.push(n);
    }
    return out;
  };
  const liked = likedOf(names, adult);
  const forYou = take((n) => liked.includes(n), 6).sort((a, b) => liked.indexOf(a) - liked.indexOf(b));
  const order = (list: readonly string[]) => (a: string, b: string): number => list.findIndex((g) => normGenre(g) === normGenre(a)) - list.findIndex((g) => normGenre(g) === normGenre(b));
  const popular = take((n) => inList(POPULAR_GENRES, n)).sort(order(POPULAR_GENRES));
  const mature = adult ? take((n) => isAdultGenre(n)) : [];
  const themes = take((n) => inList(THEME_GENRES, n)).sort(order(THEME_GENRES));
  const audience = take((n) => inList(AUDIENCE_GENRES, n)).sort(order(AUDIENCE_GENRES));
  const rest = take(() => true);
  return [
    { title: 'For You', genres: forYou },
    { title: 'Popular', genres: popular },
    { title: 'Moods & Themes', genres: themes },
    { title: 'Audience', genres: audience },
    { title: 'Mature', genres: mature },
    { title: 'More Genres', genres: rest },
  ].filter((s) => s.genres.length > 0);
}

/** Browse's row of cards: For You, then Popular (at most 10). */
export function homeGenreNames(names: readonly string[]): string[] {
  const sections = animeGenreSections(names, names.some((n) => isAdultGenre(n)));
  return sections
    .filter((s) => s.title === 'For You' || s.title === 'Popular')
    .flatMap((s) => s.genres)
    .slice(0, 10);
}

/**
 * Each genre's cover: the first title in `pool` (most popular first) whose own list genres include it and whose cover
 * no earlier card took. A genre with no such title gets no cover (its colour only), never an unrelated one.
 */
export function genreCards(names: readonly string[], pool: readonly Hit[], image: (h: Hit) => string | undefined = (h) => h.entry.cover): GenreCardData[] {
  const used = new Set<string>();
  return names.map((name) => {
    const h = pool.find((x) => x.entry.cover && !used.has(x.entry.cover) && hasGenre(x.entry.genres, name));
    if (!h?.entry.cover) return { name };
    used.add(h.entry.cover);
    return { name, art: image(h) };
  });
}
