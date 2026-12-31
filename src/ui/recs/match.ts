/**
 * Ranked title → the owner's sources. A title from the metadata service (src/core/meta) is looked for in his library
 * first (no request), then on his sources: each source's own search for the title's English name (then its romanized
 * one if nothing turned up), every result checked with the app's series matcher (discover/series-match.ts: main title,
 * alt titles, typos; sequels, other seasons and generic titles kept apart). Only a listing that is surely the same
 * series counts: a title found nowhere says so and never links to a guess.
 *
 * Matcher: a few searches at a time (3), sources in the section's order, at most 8 per title, stopping after 2 hits
 * (the tile names them; it never claims to have checked every source). The same search on the same source is asked
 * once. Results are kept a day on this device (`store`), per title and set of sources; failures aren't kept.
 */
import type { MetaKind, MetaTitle } from '../../core/meta/contract.ts';
import { findSameSeries, type SeriesView } from '../discover/series-match.ts';
import type { Listing, SourceRef } from './types.ts';

export const MATCH = { CONCURRENCY: 3, MAX_SOURCES: 8, STOP_AFTER: 2, KEEP_MS: 24 * 3600_000, MAX_KEPT: 300, MAX_COVER_CHARS: 1000 };

/** A format tag sites add to a novel's title ("(Web Novel)", "[LN]", "Light Novel"): not part of the title. */
const NOVEL_TAG = /\s*(?:[([{]\s*(?:web\s*novel|wn|light\s*novel|ln|novel|mtl|raw)\s*[)\]}]|[-–:]?\s*(?:web|light)\s+novel)\s*$/iu;

/** The title as matched: for novels the format tags off both sides (the matcher keeps a novel and its comic apart). */
export function matchTitle(kind: MetaKind, title: string): string {
  if (kind !== 'novel') return title;
  let t = title;
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(NOVEL_TAG, '');
  }
  return t.trim() || title;
}

export function metaView(kind: MetaKind, m: MetaTitle): SeriesView {
  const [first, ...rest] = m.titles.length ? m.titles : [m.title];
  return { title: matchTitle(kind, first ?? m.title), altTitles: rest.map((t) => matchTitle(kind, t)) };
}

export function listingView(kind: MetaKind, l: Listing): SeriesView {
  return { title: matchTitle(kind, l.title), altTitles: (l.altTitles ?? []).map((t) => matchTitle(kind, t)) };
}

/** The listing that is surely the same series as `m`, or null. */
export function findListing<T extends Listing>(kind: MetaKind, m: MetaTitle, list: readonly T[]): T | null {
  if (list.length === 0) return null;
  return findSameSeries(metaView(kind, m), list, (l) => listingView(kind, l));
}

/** The candidate (of a metadata lookup) that is surely `view`'s series, or null. */
export function findMeta<T extends MetaTitle>(kind: MetaKind, view: { title: string; altTitles?: readonly string[] }, candidates: readonly T[]): T | null {
  return findSameSeries({ title: matchTitle(kind, view.title), altTitles: (view.altTitles ?? []).map((t) => matchTitle(kind, t)) }, candidates, (c) => metaView(kind, c));
}

const LATIN = /^[\p{Script=Latin}\p{N}\p{P}\p{Zs}\p{S}]+$/u;

/** What to type into a source's search: the shown (English) title, then the romanized one; Latin script only. */
export function searchTerms(m: MetaTitle): string[] {
  const out: string[] = [];
  for (const t of [m.title, ...m.titles]) {
    if (out.length >= 2) break;
    if (t && LATIN.test(t) && !out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  }
  if (out.length === 0) out.push(m.title);
  return out;
}

export type MatchStatus = 'waiting' | 'searching' | 'done' | 'failed';

export interface MatchState {
  status: MatchStatus;
  /** Listings that are surely this title, in source order (library twins are the caller's). */
  hits: Listing[];
}

export interface KeptStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export interface MatcherDeps {
  kind: MetaKind;
  sources: readonly SourceRef[];
  search(sourceId: string, query: string): Promise<readonly Listing[]>;
  now(): number;
  store?: KeptStore;
  concurrency?: number;
  maxSources?: number;
  stopAfter?: number;
}

interface Kept {
  v: 1;
  rows: Record<string, { at: number; hits: Listing[] }>;
}

const slim = (l: Listing): Listing => ({
  sourceId: l.sourceId,
  key: l.key,
  title: l.title,
  ...(l.altTitles?.length ? { altTitles: [...l.altTitles].slice(0, 6) } : {}),
  ...(l.cover && l.cover.length <= MATCH.MAX_COVER_CHARS ? { cover: l.cover } : {}),
});

export class Matcher {
  private readonly d: MatcherDeps;
  private readonly states = new Map<number, MatchState>();
  private readonly listeners = new Set<() => void>();
  private readonly queue: MetaTitle[] = [];
  private readonly searches = new Map<string, Promise<readonly Listing[]>>();
  private running = 0;
  /** The sources it searches (ids in order): a new set needs a new matcher. */
  readonly sourcesKey: string;
  private readonly storeKey: string;
  private stopped = false;
  /** Searches asked of sources (tests). */
  asked = 0;

  constructor(d: MatcherDeps) {
    this.d = d;
    this.sourcesKey = d.sources.map((s) => s.id).join(',');
    this.storeKey = `tachinovel.v2.recs.matches.${d.kind}`;
  }

  get(m: MetaTitle): MatchState | undefined {
    return this.states.get(m.id) ?? this.kept(m);
  }

  /** Look for `m` (once): its state goes waiting → searching → done / failed, and listeners hear each change. */
  want(m: MetaTitle): void {
    if (this.states.has(m.id)) return;
    const kept = this.kept(m);
    if (kept) {
      this.states.set(m.id, kept);
      return;
    }
    if (this.d.sources.length === 0) {
      this.states.set(m.id, { status: 'done', hits: [] });
      this.emit();
      return;
    }
    this.states.set(m.id, { status: 'waiting', hits: [] });
    this.queue.push(m);
    this.pump();
  }

  subscribe(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Nothing more starts (the sources changed: a new matcher takes over). */
  stop(): void {
    this.stopped = true;
    this.queue.length = 0;
  }

  /** Failed titles go back to waiting and are asked again (Retry). */
  retryFailed(): void {
    for (const [id, s] of this.states) if (s.status === 'failed') this.states.delete(id);
    this.emit();
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }

  private pump(): void {
    const max = this.d.concurrency ?? MATCH.CONCURRENCY;
    while (!this.stopped && this.running < max && this.queue.length > 0) {
      const m = this.queue.shift() as MetaTitle;
      this.running++;
      void this.run(m).finally(() => {
        this.running--;
        this.pump();
      });
    }
  }

  private find(sourceId: string, query: string): Promise<readonly Listing[]> {
    const k = `${sourceId}|${query.toLowerCase()}`;
    let p = this.searches.get(k);
    if (!p) {
      this.asked++;
      p = this.d.search(sourceId, query);
      // A failed search may be asked again later (Retry), a good one is shared.
      p.catch(() => this.searches.delete(k));
      this.searches.set(k, p);
    }
    return p;
  }

  private async run(m: MetaTitle): Promise<void> {
    const sources = this.d.sources.slice(0, this.d.maxSources ?? MATCH.MAX_SOURCES);
    const stopAfter = this.d.stopAfter ?? MATCH.STOP_AFTER;
    const hits: Listing[] = [];
    let ok = 0;
    let failed = 0;
    this.states.set(m.id, { status: 'searching', hits: [] });
    this.emit();
    for (const term of searchTerms(m)) {
      for (const s of sources) {
        if (this.stopped || hits.length >= stopAfter) break;
        if (hits.some((h) => h.sourceId === s.id)) continue;
        try {
          const found = findListing(this.d.kind, m, await this.find(s.id, term));
          ok++;
          if (found) {
            hits.push(found);
            this.states.set(m.id, { status: 'searching', hits: [...hits] });
            this.emit();
          }
        } catch {
          failed++;
        }
      }
      if (hits.length > 0) break;
    }
    const status: MatchStatus = hits.length === 0 && ok === 0 && failed > 0 ? 'failed' : 'done';
    const state = { status, hits };
    this.states.set(m.id, state);
    if (status === 'done') this.keep(m, hits);
    this.emit();
  }

  private rowKey(m: MetaTitle): string {
    return `${m.id}|${this.sourcesKey}`;
  }

  private read(): Kept {
    try {
      const raw = this.d.store?.get(this.storeKey);
      const o = raw ? (JSON.parse(raw) as Kept) : null;
      if (o?.v === 1 && o.rows && typeof o.rows === 'object') return o;
    } catch {
      // unreadable: start over
    }
    return { v: 1, rows: {} };
  }

  private kept(m: MetaTitle): MatchState | undefined {
    if (!this.d.store) return undefined;
    const row = this.read().rows[this.rowKey(m)];
    if (!row || this.d.now() - row.at > MATCH.KEEP_MS || !Array.isArray(row.hits)) return undefined;
    return { status: 'done', hits: row.hits };
  }

  private keep(m: MetaTitle, hits: readonly Listing[]): void {
    if (!this.d.store) return;
    const o = this.read();
    const now = this.d.now();
    o.rows[this.rowKey(m)] = { at: now, hits: hits.map(slim) };
    const rows = Object.entries(o.rows)
      .filter(([, r]) => now - r.at <= MATCH.KEEP_MS)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MATCH.MAX_KEPT);
    try {
      this.d.store.set(this.storeKey, JSON.stringify({ v: 1, rows: Object.fromEntries(rows) } satisfies Kept));
    } catch {
      // full storage: kept for this run only
    }
  }
}

/** The tile's source line. */
export function sourceLine(o: { inLibrary: Listing | null; state: MatchState | undefined; names: ReadonlyMap<string, string>; read: boolean }): string {
  const name = (l: Listing): string => o.names.get(l.sourceId) ?? l.sourceId;
  let line: string;
  if (o.inLibrary) line = name(o.inLibrary);
  else if (o.state?.hits.length) line = `${name(o.state.hits[0] as Listing)}${o.state.hits.length > 1 ? ` +${o.state.hits.length - 1}` : ''}`;
  else if (!o.state || o.state.status === 'waiting' || o.state.status === 'searching') line = 'Looking in your sources…';
  else if (o.state.status === 'failed') line = 'Couldn’t check your sources';
  else line = 'Not in your sources';
  return o.read ? `Read · ${line}` : line;
}

/** AniList's 0–100 score as the badge shows it ("8.7"). */
export function scoreLabel(score: number | undefined): string | null {
  return score === undefined || score <= 0 ? null : (score / 10).toFixed(1);
}
