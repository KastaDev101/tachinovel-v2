/**
 * Web Novels › Browse discovery rules (pure; unit-tested in tests/novel-discovery.test.ts):
 *   - which sources feed the discovery rows (Popular, Latest Updates, Popular in <genre>, Popular's See All): Settings ›
 *     Web Novels › Hide Machine-Translated Sources (on by default) leaves the machine-translation sources out of them.
 *     They stay installed, searchable in global search and openable from the Sources row;
 *   - one tile per novel when several sources list it (normalized titles; the first copy is kept, the others counted);
 *   - the genres you read most (the Popular in <genre> rows), from the genres of the library novels you read.
 * No runtime imports (tests load it without v1's UI): the genre engine comes in as `key` / `supported`.
 */
import type { AppSettings, SourceInfo } from '@v1/shared/contracts/domain.ts';
import type { DeepPartial } from '@v1/shared/contracts/protocol.ts';

/**
 * Machine-translation sources from the LNReader plugin index (plugin ids): raw machine translations of web novels, the
 * low-quality listings Hide Machine-Translated Sources keeps out of the Browse home's discovery rows.
 */
export const MTL_SOURCE_IDS: readonly string[] = ['lnmtl', 'mtlnovel', 'mtl-novel', 'wuxiamtl', 'pandamtl', 'sonicmtl', 'noblemtl', 'impatientmtlreader', 'machineslicedbread', 'WTRLAB', 'mylasted'];

const MTL = new Set(MTL_SOURCE_IDS.map((id) => id.toLowerCase()));

/** A machine-translation source (MTL_SOURCE_IDS; plugin ids compared without case). */
export function isMachineTranslated(pluginId: string): boolean {
  return MTL.has(pluginId.toLowerCase());
}

/**
 * The v1 settings field this adds (core default `true`, validated and backed up with the other settings: build patch
 * tools/v1-novel-discovery.ts). Optional here because vendor/v1's AppSettings type doesn't declare it.
 */
export interface DiscoverySettings {
  hideMachineTranslated?: boolean;
}

/** Hide Machine-Translated Sources: on unless turned off (also before the core's settings arrive). */
export function hidesMachineTranslated(s: AppSettings): boolean {
  return (s as AppSettings & DiscoverySettings).hideMachineTranslated !== false;
}

/** The settings patch that turns it on or off (for v1's patchSettings). */
export function machineTranslatedPatch(hide: boolean): DeepPartial<AppSettings> {
  const patch: DeepPartial<AppSettings> & DiscoverySettings = { hideMachineTranslated: hide };
  return patch;
}

/** The sources that feed the discovery rows: all of `list` (order kept), minus machine-translation ones when hidden. */
export function discoverySources<T extends Pick<SourceInfo, 'id'>>(list: readonly T[], hideMtl: boolean): T[] {
  return hideMtl ? list.filter((s) => !isMachineTranslated(s.id)) : [...list];
}

// ---------- one tile per novel ----------

/** A trailing "(Web Novel)", "[WN]", "(LN)", "(Novel)", "(MTL)"… tag: how sites mark the format, not part of the title. */
const TRAILING_TAG = /\s*[([{]\s*(?:web\s*novel|wn|light\s*novel|ln|novel|mtl|raw)\s*[)\]}]\s*$/iu;

/**
 * The title as several sources would agree on it: case, accents, punctuation and spacing ignored, trailing format
 * tags dropped ("The Clockwork Heir (Web Novel)" = "the clockwork-heir"). Empty when nothing is left (never merged).
 */
export function novelTitleKey(name: string): string {
  let t = name.normalize('NFKD').replace(/\p{M}+/gu, '');
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(TRAILING_TAG, '');
  }
  return t
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

interface Listing {
  pluginId: string;
  path: string;
  name: string;
}

const listingKey = (it: Listing): string => `${it.pluginId}:${it.path}`;

/** A novel as one tile: the first copy seen, and how many other sources list it too. */
export interface NovelTile<T extends Listing> {
  item: T;
  /** Other sources with the same title (not counting the shown copy's own source). */
  also: number;
}

/**
 * Keeps one tile per novel across sources, in arrival order. `add` returns the new tile, or null when the listing was
 * already there (the same listing, or the same title: then the existing tile's `also` counts its source once).
 */
export class TitleDedup<T extends Listing> {
  readonly tiles: NovelTile<T>[] = [];
  private readonly keys = new Set<string>();
  private readonly byTitle = new Map<string, { tile: NovelTile<T>; sources: Set<string> }>();

  add(item: T): NovelTile<T> | null {
    const key = listingKey(item);
    if (this.keys.has(key)) return null;
    this.keys.add(key);
    const title = novelTitleKey(item.name);
    const known = title ? this.byTitle.get(title) : undefined;
    if (known) {
      if (!known.sources.has(item.pluginId)) {
        known.sources.add(item.pluginId);
        known.tile.also++;
      }
      return null;
    }
    const tile: NovelTile<T> = { item, also: 0 };
    this.tiles.push(tile);
    if (title) this.byTitle.set(title, { tile, sources: new Set([item.pluginId]) });
    return tile;
  }

  /** Already has this listing (or its title)? */
  has(item: T): boolean {
    const title = novelTitleKey(item.name);
    return this.keys.has(listingKey(item)) || (title !== '' && this.byTitle.has(title));
  }
}

/**
 * One row from several sources' lists: round-robin (each source's best first), one tile per novel, at most `limit`.
 * The home rows; Popular's See All uses the same rule page by page (popular-pager.ts).
 */
export function interleaveNovels<T extends Listing>(lists: readonly (readonly T[])[], limit = 20): T[] {
  const d = new TitleDedup<T>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest && d.tiles.length < limit; i++) {
    for (const l of lists) {
      const it = l[i];
      if (it !== undefined) d.add(it);
      if (d.tiles.length >= limit) break;
    }
  }
  return d.tiles.map((t) => t.item);
}

/** "Also on 1 more source", "Also on 2 more sources"; null for one copy. */
export function alsoOnLabel(also: number): string | null {
  return also > 0 ? `Also on ${also} more ${also === 1 ? 'source' : 'sources'}` : null;
}

// ---------- the genres you read most ----------

/** How many Popular in <genre> rows the home shows. */
export const TOP_GENRES = 3;

/**
 * The genres you read most: `reads` = the genre lists of the novels you read, most recent first (one list per novel).
 * A genre counts once per novel; `key` folds spellings and synonyms (the home passes genre search's canonicalGenre:
 * "Sci-fi" = "Science Fiction"). Ties: a genre you
 * searched for more recently (`searches`, Browse › Genres' recent searches, newest first), then the one in the more
 * recently read novel. `supported` turns a genre into the name a source can search ("fantasy" → "Fantasy"), or null
 * when none of your sources can: those are skipped, so the rows never show a genre nothing can list. Only genres from
 * `reads` ever come out; no reads → [].
 */
export function topGenres(
  reads: readonly (readonly string[])[],
  opts: { key: (genre: string) => string; searches?: readonly (readonly string[])[]; supported?: (genre: string) => string | null; max?: number },
): string[] {
  const canonicalGenre = opts.key;
  const max = opts.max ?? TOP_GENRES;
  const stats = new Map<string, { label: string; count: number; first: number }>();
  reads.forEach((genres, i) => {
    const seen = new Set<string>();
    for (const g of genres) {
      const k = canonicalGenre(g);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const s = stats.get(k);
      if (s) s.count++;
      else stats.set(k, { label: g.trim(), count: 1, first: i });
    }
  });
  const searched = new Map<string, number>();
  (opts.searches ?? []).forEach((search, i) => {
    for (const g of search) {
      const k = canonicalGenre(g);
      if (k && !searched.has(k)) searched.set(k, i);
    }
  });
  const ranked = [...stats.entries()]
    .map(([k, s]) => ({ ...s, searched: searched.get(k) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => b.count - a.count || a.searched - b.searched || a.first - b.first || a.label.localeCompare(b.label));
  const out: string[] = [];
  const picked = new Set<string>();
  for (const r of ranked) {
    if (out.length >= max) break;
    const name = opts.supported ? opts.supported(r.label) : r.label;
    if (!name) continue;
    const k = canonicalGenre(name);
    if (picked.has(k)) continue;
    picked.add(k);
    out.push(name);
  }
  return out;
}
