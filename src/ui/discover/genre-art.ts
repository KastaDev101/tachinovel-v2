/**
 * Covers for genre cards (genre-browse.tsx) from titles that really have the genre: every series page a user opens
 * hands its own genres and cover in (rememberGenreArt), and so do lists whose titles were checked against the genre
 * (Manhwa's Recommended row: verified genre queries, each title's own genres). A card then shows the cover of such a
 * title, never an unrelated one; a genre nobody has seen yet keeps its colour and the card's pattern.
 *
 * One store per app run on globalThis (the main bundle and the Manhwa/Anime scripts each compile this file; they share
 * the one copy), kept in localStorage (small: at most MAX_GENRES genres x PER_GENRE covers per section).
 */
import { genreKey, hasGenre } from './genre-match.ts';
import type { GenreCardData } from './genre-browse.tsx';

export type ArtSection = 'novels' | 'manga' | 'anime';

/** [cover, title id] pairs per genre key, newest first. */
type Store = Partial<Record<ArtSection, Record<string, [string, string][]>>>;

const KEY = 'tachinovel.v2.genreArt';
const MAX_GENRES = 300;
const PER_GENRE = 4;
/** Longer cover strings are inline pictures too big to keep (a URL is far shorter). */
const MAX_COVER = 3000;

const g = globalThis as { __tnGenreArt?: Store; __tnGenreArtSave?: ReturnType<typeof setTimeout> | undefined };

function store(): Store {
  if (!g.__tnGenreArt) {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      g.__tnGenreArt = raw && typeof raw === 'object' ? raw : {};
    } catch {
      g.__tnGenreArt = {};
    }
  }
  return g.__tnGenreArt;
}

function save(): void {
  if (g.__tnGenreArtSave) return;
  g.__tnGenreArtSave = setTimeout(() => {
    g.__tnGenreArtSave = undefined;
    try {
      localStorage.setItem(KEY, JSON.stringify(store()));
    } catch {
      /* storage full or off: covers stay for this run */
    }
  }, 400);
}

/** A title's own genres and its cover: each genre may show it. */
export function rememberGenreArt(section: ArtSection, genres: readonly string[], cover: string | undefined, id: string): void {
  // A picture the page could show (inline pictures only when small: the demo's drawn covers).
  if (!cover || !genres.length || cover.length > MAX_COVER) return;
  const s = (store()[section] ??= {});
  let changed = false;
  for (const name of genres) {
    const k = genreKey(name);
    if (!k) continue;
    const list = s[k] ?? [];
    if (list[0]?.[1] === id && list[0][0] === cover) continue;
    // Re-added at the end: the genres seen longest ago drop first.
    delete s[k];
    s[k] = [[cover, id] as [string, string], ...list.filter((x) => x[1] !== id)].slice(0, PER_GENRE);
    changed = true;
  }
  if (!changed) return;
  const keys = Object.keys(s);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_GENRES))) delete s[k];
  save();
}

/** A title the screen already holds: its id, cover and (when the list gives them) its own genres. */
export interface ArtTitle {
  id: string;
  cover?: string | undefined;
  genres?: readonly string[] | undefined;
}

/**
 * Cards for `names`: each one's cover from `pool` (titles on screen whose own genres include it), then from the
 * remembered titles, never one card's cover twice and never `own` (the series the page is about) while another title
 * fits; `own`'s cover then goes to the first card still without one (it has every genre it lists).
 */
export function genreArtCards(section: ArtSection, names: readonly string[], opts: { pool?: readonly ArtTitle[]; own?: ArtTitle } = {}): GenreCardData[] {
  const mem = store()[section] ?? {};
  const used = new Set<string>();
  const ownId = opts.own?.id;
  let ownUsed = false;
  return names.map((name) => {
    const fromPool = opts.pool?.find((t) => t.cover && t.id !== ownId && !used.has(t.cover) && hasGenre(t.genres, name));
    const fromMem = fromPool ? undefined : (mem[genreKey(name)] ?? []).find(([c, id]) => id !== ownId && !used.has(c));
    let art = fromPool?.cover ?? fromMem?.[0];
    if (!art && !ownUsed && opts.own?.cover && !used.has(opts.own.cover)) {
      art = opts.own.cover;
      ownUsed = true;
    }
    if (!art) return { name };
    used.add(art);
    return { name, art };
  });
}
