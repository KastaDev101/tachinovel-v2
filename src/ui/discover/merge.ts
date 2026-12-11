/**
 * Merging the same row from several sources into one (the discovery homes, search and genre grids). Pure, no app
 * imports. A title is the same show/series when its AniList id matches, or, when either side has no id, when its
 * normalized title matches ("Hunter × Hunter (2011)" = "hunter x hunter 2011").
 */

/** Lowercase, accents and punctuation dropped, "×" read as "x", spaces collapsed, a leading "the" dropped. */
export function normTitle(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[×✕]/g, 'x')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^the /, '');
}

/** The key a merged list dedupes on: `al:<id>` when the AniList id is known, else `t:<normalized title>`. */
export function dedupeKey(title: string, anilist?: number): string {
  return anilist ? `al:${anilist}` : `t:${normTitle(title)}`;
}

/** Remembers what a merged list already holds; `add` says whether an item is new (by AniList id OR title). */
export class Deduper {
  private readonly ids = new Set<number>();
  private readonly titles = new Set<string>();

  add(titles: readonly (string | undefined)[], anilist?: number): boolean {
    const norms = titles.filter((t): t is string => !!t).map(normTitle).filter(Boolean);
    if (anilist && this.ids.has(anilist)) return false;
    if (norms.some((t) => this.titles.has(t))) return false;
    if (anilist) this.ids.add(anilist);
    for (const t of norms) this.titles.add(t);
    return true;
  }

  has(titles: readonly (string | undefined)[], anilist?: number): boolean {
    if (anilist && this.ids.has(anilist)) return true;
    return titles.some((t) => !!t && this.titles.has(normTitle(t)));
  }
}

/**
 * One list from several (one per source), taking from each in turn so no single source fills the row, without
 * duplicates. `names` gives an item's titles (all of them: English, romaji...) and AniList id.
 */
export function mergeInterleaved<T>(lists: readonly (readonly T[])[], names: (item: T) => { titles: readonly (string | undefined)[]; anilist?: number | undefined }, limit = Infinity, seen = new Deduper()): T[] {
  const out: T[] = [];
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest && out.length < limit; i++) {
    for (const list of lists) {
      const item = list[i];
      if (item === undefined) continue;
      const n = names(item);
      if (seen.add(n.titles, n.anilist)) out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** Settled results of one call per source → the lists that answered, and whether every source failed offline. */
export function settledLists<T>(results: readonly PromiseSettledResult<T>[], isOffline: (reason: unknown) => boolean = () => false): { lists: T[]; failed: number; offline: boolean } {
  const lists: T[] = [];
  let failed = 0;
  let offline = 0;
  for (const r of results) {
    if (r.status === 'fulfilled') lists.push(r.value);
    else {
      failed++;
      if (isOffline(r.reason)) offline++;
    }
  }
  return { lists, failed, offline: results.length > 0 && offline === results.length };
}
