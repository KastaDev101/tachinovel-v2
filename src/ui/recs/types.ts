/**
 * What Top Rated and More Like This (src/ui/recs) need from a section, so one script serves Web Novels and Manhwa: the
 * section's sources, a search on one of them, its library and reading history, and how to open a listing or search
 * every source. Web Novels' provider is in the recs script (novel-provider.ts); Manhwa's in ui-manga.js
 * (src/ui/manga/recs-provider.ts), which owns the Manhwa data. Types only (main bundle side).
 */
import type { MetaKind } from '../../core/meta/contract.ts';

/** One listing of a series on one of the owner's sources (or in his library). */
export interface Listing {
  sourceId: string;
  /** The source's own key for it (a novel's path, a manga's key). */
  key: string;
  title: string;
  altTitles?: readonly string[] | undefined;
  cover?: string | undefined;
}

export interface SourceRef {
  id: string;
  name: string;
}

export interface RecsProvider {
  kind: MetaKind;
  /** The sources a ranked title is looked for on, in the section's order (reads signals: call it while rendering). */
  sources(): SourceRef[];
  /** A source's name (any installed source: a library listing's may be off now). */
  sourceName(id: string): string;
  /** The first page of one source's search for `query`. */
  search(sourceId: string, query: string): Promise<readonly Listing[]>;
  /** The library's listings (reads signals: call it while rendering). */
  library(): readonly Listing[];
  /** Series the owner has read (history and library progress). */
  reads(): Promise<readonly Listing[]>;
  /** Opens a listing's series page. */
  open(hit: Listing): void;
  /** Opens the section's search of every source for `query`. */
  searchAll(query: string): void;
}
