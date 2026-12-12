/** Genre card colours (genre-browse.tsx). Pure, no app imports. */

/**
 * Twelve deep tones that carry white text in light and dark mode (contrast >= 4.5:1 with #fff, checked in
 * tests/genre-browse.test.ts). A genre keeps its tone everywhere (the name picks it), so cards are recognisable.
 */
export const GENRE_TONES: readonly string[] = ['#8d2f3c', '#a3461f', '#7a5a12', '#2f6b2a', '#1d6b5f', '#1d5f7f', '#2b4c9a', '#4b3a9a', '#6e2f8f', '#8f2c6b', '#4a5560', '#6b4a36'];

/** Fixed tones for common genres (they read as the genre: red action, pink romance, green slice of life); others hash. */
const FIXED: Record<string, number> = {
  // Neighbours in the anime sections never share a tone (For You: Action, Fantasy, School, Thriller, Horror,
  // Psychological; Popular: Adventure, Comedy, Drama, Romance, Sci-Fi, Slice of Life).
  action: 0,
  adventure: 1,
  comedy: 2,
  sliceoflife: 3,
  sports: 3,
  school: 4,
  scifi: 5,
  mecha: 5,
  mystery: 5,
  fantasy: 6,
  supernatural: 7,
  psychological: 7,
  drama: 8,
  romance: 9,
  horror: 10,
  thriller: 11,
}

export const genreNameKey = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');

export function genreTone(name: string): string {
  const k = genreNameKey(name);
  const fixed = FIXED[k];
  if (fixed !== undefined) return GENRE_TONES[fixed] as string;
  let h = 0;
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return GENRE_TONES[h % GENRE_TONES.length] as string;
}
