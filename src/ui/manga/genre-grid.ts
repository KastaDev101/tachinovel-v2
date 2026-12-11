/**
 * Manhwa genre rows and grids, correct by construction (owner rule 2026-12-11, memory
 * tachinovel-everything-wired-and-real: a genre row showed a series whose only genres were two other ones).
 *
 * Why that happened: a genre list is a filtered list (core manga.list with filters and no query → the adapter's
 * popular(page, filters)), and adapters whose popular() ignored filters answered their default popular list
 * (fixed in the private adapters' finishAdapter, and every option now passes a live audit). This module makes sure no
 * source can put a wrong series in a genre grid again, whatever it answers:
 *   1. a source is asked only when its genre filter has the genre exactly (genre-match.ts: same name after
 *      normalizing, or a vetted exact equivalent); the others are left out and listed as not having it;
 *   2. every answer is checked against each series' own genres: a series whose list entry names genres stays only if
 *      they include this one; one without genres in the list stays as is only from a filter that passed the live
 *      genre audit (`verified`), else its details are opened first (rate-limited per source, cached) and it shows
 *      only if they name the genre. Never an unchecked pass.
 * The same rules serve the Recommended row's genre queries (discover.tsx) and every Browse group (General, Romance,
 * Manga, ERO pick the sources; the rules are per source).
 */
import { genreKey, hasAllGenres } from '../discover/genre-match.ts';
import type { MangaFilter, MangaListPage, MangaSummary } from './types.ts';

/** The source's genre filter: its first multi filter named genre/tag that has options. */
export const genreFilterOf = (defs: readonly MangaFilter[]): MangaFilter | null => defs.find((f) => f.type === 'multi' && /genre|tag/i.test(`${f.id} ${f.name}`) && f.options.length > 0) ?? null;

/** How to ask one source for a genre: its filter, the option value, and whether that filter passed the live audit. */
export interface GenrePlan {
  filterId: string;
  value: string;
  /** The source's own name for the genre. */
  label: string;
  verified: boolean;
}

/** The source's exact option for `genre`, or null (the source can't filter by it: leave it out). */
export function genrePlan(defs: readonly MangaFilter[], genre: string): GenrePlan | null {
  const def = genreFilterOf(defs);
  const k = genreKey(genre);
  if (!def || !k) return null;
  const opt = def.options.find((o) => genreKey(o.label) === k);
  return opt ? { filterId: def.id, value: opt.value, label: opt.label, verified: def.verified === true } : null;
}

/** A series' own genres from its details (null: couldn't be read, so it isn't shown). */
export type GenreLookup = (m: MangaSummary) => Promise<readonly string[] | null>;

/**
 * The series that have every one of `genres` by their own data (order kept): list genres when the entry has them;
 * else trusted from a verified filter; else looked up (details) first.
 */
export async function keepGenre(items: readonly MangaSummary[], genres: readonly string[], verified: boolean, lookup: GenreLookup): Promise<MangaSummary[]> {
  const checks = await Promise.all(
    items.map(async (m) => {
      if (m.tags?.length) return hasAllGenres(m.tags, genres);
      if (verified) return true;
      const tags = await lookup(m).catch(() => null);
      return tags !== null && hasAllGenres(tags, genres);
    }),
  );
  return items.filter((_, i) => checks[i]);
}

/** Lists one source's page with filters (discover.tsx `list`). */
export type GenreList = (sourceId: string, filters: Record<string, string[]>, page: number) => Promise<MangaListPage>;

/**
 * The page request for one source in a genre grid, or null when the source doesn't have the genre. Each page comes
 * back already checked (keepGenre).
 */
export function genreRequest(sourceId: string, defs: readonly MangaFilter[], genre: string, deps: { list: GenreList; lookup: GenreLookup }): ((page: number) => Promise<MangaListPage>) | null {
  const plan = genrePlan(defs, genre);
  if (!plan) return null;
  return async (page) => {
    const p = await deps.list(sourceId, { [plan.filterId]: [plan.value] }, page);
    return { items: await keepGenre(p.items, [genre], plan.verified, deps.lookup), hasNext: p.hasNext };
  };
}

/**
 * Looks series' genres up from their details: one entry per series for the session (failures aren't kept, so a later
 * screen may try again), at most `perSource` at a time per source (the core paces each site on top of this).
 */
export function createGenreLookup(details: (m: MangaSummary) => Promise<{ genres?: readonly string[] }>, perSource = 2, max = 2000): GenreLookup {
  const cache = new Map<string, Promise<readonly string[] | null>>();
  const running = new Map<string, number>();
  const waiting = new Map<string, (() => void)[]>();
  const slot = async (sourceId: string): Promise<void> => {
    if ((running.get(sourceId) ?? 0) < perSource) {
      running.set(sourceId, (running.get(sourceId) ?? 0) + 1);
      return;
    }
    await new Promise<void>((resolve) => waiting.set(sourceId, [...(waiting.get(sourceId) ?? []), resolve]));
  };
  const free = (sourceId: string): void => {
    const q = waiting.get(sourceId);
    const next = q?.shift();
    if (next) next(); // the slot passes straight to the next one waiting
    else running.set(sourceId, Math.max(0, (running.get(sourceId) ?? 1) - 1));
  };
  return (m) => {
    const id = `${m.sourceId}:${m.key}`;
    const hit = cache.get(id);
    if (hit) return hit;
    const p = (async (): Promise<readonly string[] | null> => {
      await slot(m.sourceId);
      try {
        const d = await details(m);
        return d.genres ?? [];
      } catch {
        cache.delete(id);
        return null;
      } finally {
        free(m.sourceId);
      }
    })();
    if (cache.size >= max) cache.delete(cache.keys().next().value as string);
    cache.set(id, p);
    return p;
  };
}
