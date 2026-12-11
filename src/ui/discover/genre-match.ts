/**
 * Genre names compared across sources (Manhwa and Anime genre rows/grids, the taste rows, and the private live genre
 * audit, tachinovel-private/manga/genreaudit.mjs, which imports this file as is: keep it free of imports).
 *
 * Accuracy rule (owner, 2026-12-11): a genre grid shows a series only when its own data says it has that genre. Names
 * match only when they are the same word after normalizing case, accents and punctuation ("Sci-Fi" = "sci fi"), or
 * are listed below as exact equivalents (spelling variants and plain abbreviations). Nothing fuzzy: "Romance" never
 * matches "Romantic Comedy", "Martial Arts" never matches "Murim", "Yaoi" never matches "BL".
 */

/** "Sci-Fi" → "scifi", "Slice of Life" → "sliceoflife". */
export const normGenreName = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');

/**
 * Exact equivalents only (vetted by hand): each row is one genre; the first entry is its key. Add a row only when
 * every name in it means exactly the same genre on every site.
 */
const EQUIVALENTS: readonly (readonly string[])[] = [
  ['scifi', 'sciencefiction'],
  ['shounen', 'shonen'],
  ['shoujo', 'shojo'],
  ['shounenai', 'shonenai'],
  ['shoujoai', 'shojoai'],
  ['boyslove', 'boylove', 'bl'],
  ['girlslove', 'girllove', 'gl'],
  ['sports', 'sport'],
  ['martialarts', 'martialart'],
  ['webtoons', 'webtoon'],
  ['monsters', 'monster'],
  ['doujinshi', 'doujin'],
  ['4koma', 'yonkoma'],
];

const KEY = new Map<string, string>();
for (const row of EQUIVALENTS) for (const n of row) KEY.set(n, row[0] as string);

/** The genre's key: names with the same key are the same genre. */
export function genreKey(name: string): string {
  const n = normGenreName(name);
  return KEY.get(n) ?? n;
}

export function sameGenre(a: string, b: string): boolean {
  const k = genreKey(a);
  return k !== '' && k === genreKey(b);
}

/** A series' own tags name the genre. */
export function hasGenre(tags: readonly string[] | undefined, genre: string): boolean {
  if (!tags?.length) return false;
  const k = genreKey(genre);
  return k !== '' && tags.some((t) => genreKey(t) === k);
}

/**
 * Whether a listed series may stay in a row for `genres` without opening it: its own list tags decide when it has
 * them; without tags only a filter that passed the live genre audit (`verified`) is trusted.
 */
export function listedWithGenres(tags: readonly string[] | undefined, genres: readonly string[], verified: boolean): boolean {
  return tags?.length ? hasAllGenres(tags, genres) : verified;
}

/** A series' own tags name every one of the genres. */
export function hasAllGenres(tags: readonly string[] | undefined, genres: readonly string[]): boolean {
  return genres.length > 0 && genres.every((g) => hasGenre(tags, g));
}
