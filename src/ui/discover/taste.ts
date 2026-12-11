/**
 * The owner's taste profile (memory tachinovel-manhwa-taste, 2026-12-10), shared by the Manhwa and Anime discovery
 * homes (compiled into both lazy scripts, tools/ui-chunk.ts). Pure functions, no app imports, so tests load it
 * directly.
 *
 *   likes:    action fantasy (leveling, regression, system, murim), academy, thriller/horror, and mature/ecchi
 *             (only with the section's adult setting on);
 *   excludes: villainess stories and pure romance (romance as a subplot is fine).
 *
 * Sources rarely give genres on a list entry, so "Recommended for you" asks each source's own genre filter for the
 * liked genres (tasteQueries), then ranks what comes back (tasteRank): a title found by several liked queries, or on
 * several sources, ranks higher; a better score breaks ties. Excluded titles never show.
 */

export interface TasteGroup {
  id: string;
  /** Genre names, any of which stands for the group (matched to a source's own options by name). */
  genres: readonly string[];
  /** Picked together when a source has them all (e.g. Action + Fantasy), else one at a time. */
  together?: boolean;
  weight: number;
  /** Only with the adult setting on. */
  adult?: boolean;
}

export const OWNER_TASTE: readonly TasteGroup[] = [
  { id: 'action-fantasy', genres: ['Action', 'Fantasy'], together: true, weight: 3 },
  { id: 'progression', genres: ['Regression', 'System', 'Leveling', 'Murim', 'Isekai'], weight: 3 },
  { id: 'academy', genres: ['Academy', 'School'], weight: 2 },
  { id: 'dark', genres: ['Thriller', 'Horror', 'Psychological'], weight: 2 },
  { id: 'mature', genres: ['Ecchi', 'Mature'], weight: 1.5, adult: true },
];

/** Never recommended (genre names, as a source names them). */
export const EXCLUDED_GENRES: readonly string[] = ['Villainess', 'Otome', 'Shoujo Ai', 'Josei Romance'];
/** Titles that give the story away. */
const EXCLUDED_TITLE = /\bvillain(?:ess|y)\b|\botome\b/i;
/** Genres that make romance "a subplot" rather than the whole story. */
const STORY_GENRES = new Set(['action', 'fantasy', 'adventure', 'thriller', 'horror', 'mystery', 'scifi', 'supernatural', 'psychological', 'regression', 'system', 'murim', 'leveling', 'academy', 'school', 'military', 'drama']);

/** "Sci-Fi" → "scifi", "Slice of Life" → "sliceoflife". */
export const normGenre = (s: string): string =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]/g, '');

export interface GenreOption {
  id: string;
  name: string;
}

export interface TasteQuery {
  group: string;
  weight: number;
  /** The source's option ids to filter by. */
  ids: string[];
  /** Their names (used as the found titles' genres). */
  names: string[];
}

/**
 * The genre filters to ask one source for: one query per liked group it can serve, at most `max` (sources are
 * paced; a home screen shouldn't queue dozens of requests).
 */
export function tasteQueries(options: readonly GenreOption[], opts: { adult: boolean; max?: number; taste?: readonly TasteGroup[] }): TasteQuery[] {
  const byName = new Map(options.map((o) => [normGenre(o.name), o] as const));
  const out: TasteQuery[] = [];
  for (const g of opts.taste ?? OWNER_TASTE) {
    if (g.adult && !opts.adult) continue;
    const have = g.genres.map((n) => byName.get(normGenre(n))).filter((o): o is GenreOption => !!o);
    if (have.length === 0) continue;
    if (g.together && have.length === g.genres.length) out.push({ group: g.id, weight: g.weight, ids: have.map((o) => o.id), names: have.map((o) => o.name) });
    else for (const o of have.slice(0, 2)) out.push({ group: g.id, weight: g.weight, ids: [o.id], names: [o.name] });
  }
  return out.slice(0, opts.max ?? 5);
}

/** Excluded by the taste profile: a villainess story, or romance with nothing else going on. */
export function tasteExcluded(title: string, genres?: readonly string[]): boolean {
  if (EXCLUDED_TITLE.test(title)) return true;
  if (!genres || genres.length === 0) return false;
  const g = genres.map(normGenre);
  const banned = new Set(EXCLUDED_GENRES.map(normGenre));
  if (g.some((x) => banned.has(x))) return true;
  return g.includes('romance') && !g.some((x) => STORY_GENRES.has(x));
}

export interface TasteHit<T> {
  item: T;
  /** The id merge.ts dedupes by (AniList id or normalized title). */
  key: string;
  title: string;
  weight: number;
  genres: readonly string[];
  /** 0-100 when known. */
  score?: number;
  /** The source marks it adult (an 18+ title). */
  adult?: boolean;
}

/** Genres that make a title adult-only, besides the profile's adult groups. */
const ADULT_GENRES = ['Adult', 'Hentai', 'Smut', 'Erotica', 'Pornographic'];

/** A genre shown only with the section's "Show 18+ Titles" setting on. */
export function isAdultGenre(name: string, taste: readonly TasteGroup[] = OWNER_TASTE): boolean {
  const k = normGenre(name);
  return ADULT_GENRES.some((g) => normGenre(g) === k) || taste.some((g) => g.adult && g.genres.some((n) => normGenre(n) === k));
}

/**
 * Merges every query's hits into one ranked list: the same title found again adds that query's weight (a title
 * that is both action fantasy and academy beats one that is only one of them); excluded titles and `skip` keys
 * (the library, what was watched or read) drop out, and adult ones too when `adult` is false (the setting off).
 */
export function tasteRank<T>(hits: readonly TasteHit<T>[], opts: { skip?: ReadonlySet<string>; limit?: number; adult?: boolean } = {}): T[] {
  const acc = new Map<string, { item: T; weight: number; genres: Set<string>; score: number; title: string; order: number }>();
  let order = 0;
  for (const h of hits) {
    if (opts.skip?.has(h.key)) continue;
    // "Show 18+ Titles" off: adult titles and adult-genre finds never show.
    if (opts.adult === false && (h.adult || h.genres.some((g) => isAdultGenre(g)))) continue;
    const a = acc.get(h.key);
    if (a) {
      a.weight += h.weight;
      for (const g of h.genres) a.genres.add(g);
      a.score = Math.max(a.score, h.score ?? 0);
    } else acc.set(h.key, { item: h.item, weight: h.weight, genres: new Set(h.genres), score: h.score ?? 0, title: h.title, order: order++ });
  }
  return [...acc.values()]
    .filter((a) => !tasteExcluded(a.title, [...a.genres]))
    .sort((a, b) => b.weight - a.weight || b.score - a.score || a.order - b.order)
    .slice(0, opts.limit ?? 24)
    .map((a) => a.item);
}

/** Liked genres first (in the profile's order), then the rest A-Z; excluded ones dropped. Names as given. */
export function orderGenres(names: readonly string[], taste: readonly TasteGroup[] = OWNER_TASTE, adult = false): string[] {
  const seen = new Map<string, string>();
  for (const n of names) {
    const k = normGenre(n);
    if (k && !seen.has(k)) seen.set(k, n);
  }
  const banned = new Set(EXCLUDED_GENRES.map(normGenre));
  const liked: string[] = [];
  for (const g of taste) {
    if (g.adult && !adult) continue;
    for (const n of g.genres) {
      const hit = seen.get(normGenre(n));
      if (hit && !liked.includes(hit)) liked.push(hit);
    }
  }
  const adultOnly = new Set(taste.filter((g) => g.adult).flatMap((g) => g.genres.map(normGenre)));
  const rest = [...seen.entries()]
    .filter(([k, n]) => !banned.has(k) && !liked.includes(n) && (adult || !adultOnly.has(k)))
    .map(([, n]) => n)
    .sort((a, b) => a.localeCompare(b));
  return [...liked, ...rest];
}
