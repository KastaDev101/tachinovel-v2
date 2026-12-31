/**
 * More Like This's titles for a series (pure; recs.tsx draws them): AniList's recommendations of the same series (the
 * lookup candidate the series matcher says is it, never a sequel listed first), voted up by readers; when fewer than
 * MIN_RECS, topped up with top-rated titles that have its AniList tags (two strongest), or, when AniList doesn't know
 * it, its source's genres that AniList also has. The series itself is never suggested.
 */
import type { MetaKind, MetaMatch, MetaPage, MetaTitle, MetaTopArgs } from '../../core/meta/contract.ts';
import { findMeta } from './match.ts';

/** Tiles in a row. */
export const ROW_ITEMS = 15;
/** More Like This tops up from tags when readers recommended fewer than this. */
const MIN_RECS = 8;

export interface Similar {
  items: MetaTitle[];
  note: string;
}

/** What to show for a series: readers' recommendations of the same series first, then top-rated titles with its tags. */
export async function similarTo(kind: MetaKind, series: { title: string; genres: readonly string[] }, ask: { lookup: (title: string) => Promise<MetaMatch[]>; top: (a: MetaTopArgs) => Promise<MetaPage>; genres: () => Promise<string[]> }): Promise<Similar> {
  const self = { title: series.title };
  const match = findMeta(kind, self, await ask.lookup(series.title));
  // Never the series itself (its own entry, or another entry of it: a sequel's recommendations can name it).
  const notSelf = (m: MetaTitle): boolean => m.id !== match?.id && findMeta(kind, self, [m]) === null;
  const items: MetaTitle[] = [];
  const add = (list: readonly MetaTitle[]): void => {
    for (const m of list) if (items.length < ROW_ITEMS && notSelf(m) && !items.some((x) => x.id === m.id)) items.push(m);
  };
  add(match?.recommendations ?? []);
  const fromRecs = items.length;
  if (items.length >= MIN_RECS) return { items, note: 'What its readers also liked.' };
  // Top up from its tags (AniList's own, when the series was found), else from the genres the source lists.
  let filler: { args: Partial<MetaTopArgs>; note: string } | null = null;
  if (match && match.tags.length > 0) {
    const tags = match.tags.slice(0, 2);
    filler = { args: { tags }, note: `Top rated with its tags: ${tags.join(', ')}.` };
  } else {
    const known = await ask.genres().catch(() => [] as string[]);
    const lower = new Map(known.map((g) => [g.toLowerCase(), g] as const));
    const genres = [...new Set(series.genres.map((g) => lower.get(g.trim().toLowerCase())).filter((g): g is string => g !== undefined))].slice(0, 2);
    if (genres.length) filler = { args: { genres }, note: `Top rated in ${genres.join(' and ')}.` };
  }
  if (filler) add((await ask.top({ kind, ...filler.args, page: 1 })).items);
  const note = fromRecs > 0 ? (filler && items.length > fromRecs ? 'What its readers also liked, then more like it.' : 'What its readers also liked.') : (filler?.note ?? '');
  return { items, note };
}

