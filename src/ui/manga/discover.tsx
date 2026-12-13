/**
 * Manhwa › Browse's building blocks (the screen itself, layout C with group pills, is browse.tsx): the discovery home's
 * loader (a featured hero, Continue Reading, Recommended for You from the shared taste profile in
 * src/ui/discover/taste.ts, Popular, Latest Updates and Genres; every row merges the group's sources, a row no source
 * can fill is hidden, never an error per source), the tiles, and the merged endless grid (`useMergedGrid`).
 *
 * Browse has groups (owner, 2026-12-10): General (default) · Romance · Manga · ERO (ERO only with Show 18+ Titles on).
 * The group picks the sources behind the home, its genres and search (source-groups.ts; 'mixed' sources: General search
 * only).
 *
 * Also here: search across the group's sources (one merged grid, library matches first) and a genre's grid.
 *
 * One tile per series (owner, 2026-12-10): rows, search and genre grids merge listings of the same series from several
 * sources (src/ui/discover/series-match.ts: main title / alt titles / typos, guarded against sequels and generic
 * titles). The tile shows the Preferred source's listing (preferred.ts), its logo in the corner and "+N" for the other
 * sources; opening it remembers them all for the series page's "Also on" (also-on.ts). Search streams in: each source's
 * answer merges as it arrives (library matches, then exact titles, then preferred sources, then the rest; after the
 * first answers settle, new tiles only go at the end, so nothing jumps).
 */
import { rememberGenreArt } from '../discover/genre-art.ts';
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Cover } from '@v1/ui/components/cover.tsx';
import { createFanout, type Fanout, homeSources, TASTE_SOURCES } from '../discover/fanout.ts';
import { cachedCoverHash, coverHashes } from '../discover/cover-hash.ts';
import { exactTitleHit, mergeSeriesInterleaved, SeriesMerger, type MergedSeries, type MergerOptions, type SeriesView } from '../discover/series-match.ts';
import { orderGenres, tasteQueries, tasteRank, type TasteHit } from '../discover/taste.ts';
import { pushV2 } from '../shell/routes.tsx';
import { mangaBrowseGroup } from './browse-group.ts';
import { mangaTabOverrides } from './browse-tabs.ts';
import { rememberSeries } from './also-on.ts';
import { SourceBadge } from './common.tsx';
import { CountBadge } from '../discover/count-ui.tsx';
import { mangaCounts, seriesCount } from './counts.ts';
import { createGenreLookup, genreFilterOf, keepGenre } from './genre-grid.ts';
import { mangaCall, mangaEnabledSources, mangaLibrary, mangaLibraryKeys, mangaSources } from './data.ts';
import { mangaPrefs } from './prefs.ts';
import { isPreferred, mangaPreferred } from './preferred.ts';
import { browseGroups, effectiveGroup, sourcesForBrowse, type BrowseGroup } from './source-groups.ts';
import type { MangaDetails, MangaFilter, MangaHistoryEntry, MangaLibraryEntry, MangaListPage, MangaSource, MangaSummary } from './types.ts';

export const idOf = (m: Pick<MangaSummary, 'sourceId' | 'key'>): string => `${m.sourceId}:${m.key}`;
const openSeries = (m: MangaSummary): void => pushV2({ name: 'mangaSeries', sourceId: m.sourceId, key: m.key, preview: m });
export const offline = (reason: unknown): boolean => toUiError(reason).offline || (reason as { code?: string } | null)?.code === 'NETWORK';

/** One series as a tile: every source's listing of it, and the one shown. */
export type Tile = MergedSeries<MangaSummary>;
const NO_ITEMS: readonly MangaSummary[] = [];
/** Recommendations: a preferred source's hit counts this much more. */
const PREFERRED_WEIGHT = 1.5;

const viewOf = (m: MangaSummary): SeriesView => ({ title: m.title, altTitles: m.altTitles, author: m.author, chapters: (m as Partial<MangaLibraryEntry>).chapterCount });

/** How the merged screens group listings (one tile per series, the preferred source's listing shown). */
function mergeOpts(extra: Partial<MergerOptions<MangaSummary>> = {}): MergerOptions<MangaSummary> {
  const pre = mangaPreferred.peek();
  return { view: viewOf, id: idOf, sourceId: (m) => m.sourceId, preferred: (id) => isPreferred(id, pre), cover: (m) => m.cover, coverHash: cachedCoverHash, ...extra };
}

/** Tiles from several rows, one per series, taking from each row in turn. */
function mergeTiles(rows: readonly (readonly Tile[])[], limit: number): Tile[] {
  const seen = new SeriesMerger<MangaSummary>(mergeOpts({ coverHash: undefined }));
  const out: Tile[] = [];
  const longest = Math.max(0, ...rows.map((r) => r.length));
  for (let i = 0; i < longest; i++)
    for (const r of rows) {
      const t = r[i];
      if (!t || t.items.some((m) => seen.match(m))) continue;
      seen.add(t.shown);
      out.push(t);
      if (out.length >= limit) return out;
    }
  return out;
}

let libIndex: { entries: readonly MangaSummary[]; m: SeriesMerger<MangaSummary> } | null = null;

/** The library listing of a tile's series, from any source (exact key first, then a sure title match). */
function libraryTwin(g: Tile, entries: readonly MangaSummary[], keys: ReadonlySet<string>): MangaSummary | undefined {
  const own = g.items.find((m) => keys.has(idOf(m)));
  if (own || entries.length === 0) return own;
  if (libIndex?.entries !== entries) {
    const m = new SeriesMerger<MangaSummary>(mergeOpts({ coverHash: undefined, cover: undefined }));
    m.addAll(entries);
    libIndex = { entries, m };
  }
  for (const m of g.items) {
    const hit = libIndex.m.match(m);
    if (hit) return hit.shown;
  }
  return undefined;
}

function useLibraryTwin(g: Tile): MangaSummary | undefined {
  return libraryTwin(g, mangaLibrary.value?.entries ?? NO_ITEMS, mangaLibraryKeys.value);
}

/** Opens a tile: the library's listing when the series is in the library, else the shown one; the series page learns the rest. */
export function openTile(g: Tile, lib?: MangaSummary): void {
  rememberSeries(lib && !g.items.some((m) => idOf(m) === idOf(lib)) ? [lib, ...g.items] : g.items);
  openSeries(lib ?? g.shown);
}

const sourceCount = (g: Tile): number => new Set(g.items.map((m) => m.sourceId)).size;

function tileLabel(g: Tile, lib: MangaSummary | undefined): string {
  const name = mangaSources.value?.find((s) => s.id === g.shown.sourceId)?.name ?? g.shown.sourceId;
  const n = sourceCount(g);
  return `${g.shown.title}, ${name}${n > 1 ? `, on ${n} sources` : ''}${lib ? ', in library' : ''}`;
}

/** The shown source's logo in the cover's top-right corner, "+N" before it when more sources have the series. */
function SourceCorner({ g }: { g: Tile }): VNode {
  const s = mangaSources.value?.find((x) => x.id === g.shown.sourceId);
  const more = sourceCount(g) - 1;
  return (
    <span class="mg-tile-src" data-testid="manga-tile-source" data-source={g.shown.sourceId}>
      {more > 0 && <span class="mg-tile-more tabular">+{more}</span>}
      <SourceBadge name={s?.name ?? g.shown.sourceId} icon={s?.icon} size={20} />
    </span>
  );
}

/** A cover tile in a row (same look as global search). */
export function MangaTile({ g }: { g: Tile }): VNode {
  const lib = useLibraryTwin(g);
  const m = g.shown;
  return (
    <button type="button" class={`gs-item tap tap-scale${lib ? ' is-in-library' : ''}`} onClick={() => openTile(g, lib)} aria-label={tileLabel(g, lib)} data-testid="manga-tile" data-id={idOf(m)}>
      <span class="grid-cover-wrap">
        <Cover src={m.cover} title={m.title} />
        {lib && (
          <span class="badges">
            <span class="badge badge-library">In library</span>
          </span>
        )}
        <SourceCorner g={g} />
      </span>
      <span class="gs-name clamp-2">{m.title}</span>
    </button>
  );
}

/** The lists that answered, preferred sources' first (they lead each round of the interleave). */
function answered<T>(sources: readonly MangaSource[], results: readonly PromiseSettledResult<T[]>[]): T[][] {
  const pre = mangaPreferred.peek();
  return sources
    .map((s, i) => ({ p: isPreferred(s.id, pre) ? 0 : 1, r: results[i] }))
    .filter((x): x is { p: number; r: PromiseFulfilledResult<T[]> } => x.r?.status === 'fulfilled')
    .sort((a, b) => a.p - b.p)
    .map((x) => x.r.value);
}

// ---- filters per source (the engine answers manga.filters; the demo puts them on the source too) ----

const filterCache = new Map<string, Promise<MangaFilter[]>>();
function filtersOf(s: MangaSource): Promise<MangaFilter[]> {
  if (s.filters?.length) return Promise.resolve(s.filters);
  let p = filterCache.get(s.id);
  if (!p) {
    p = mangaCall<MangaFilter[]>('manga.filters', { sourceId: s.id }).catch(() => [] as MangaFilter[]);
    filterCache.set(s.id, p);
  }
  return p;
}

export { genreFilterOf };

/** Genres from series details, for genre grids over sources whose genre filter isn't audited (genre-grid.ts; the genre grid itself is in search.tsx). */
export const genreLookup = createGenreLookup((m) => mangaCall<MangaDetails>('manga.details', { sourceId: m.sourceId, key: m.key, title: m.title }));

export function listingFor(s: MangaSource, kind: 'popular' | 'latest'): string | null {
  const re = kind === 'popular' ? /popular|hot|trend|top|view/i : /latest|updat|new|recent/i;
  return s.listings.find((l) => re.test(`${l.id} ${l.name}`))?.id ?? (kind === 'popular' ? (s.listings[0]?.id ?? null) : null);
}

export const list = (sourceId: string, args: { listing?: string; query?: string; filters?: Record<string, string | string[]>; background?: boolean }, page = 1): Promise<MangaListPage> =>
  mangaCall<MangaListPage>('manga.list', { sourceId, page, filters: args.filters ?? {}, ...(args.query ? { query: args.query } : { listing: args.listing }), ...(args.background ? { background: true } : {}) });

// ---- Browse modes ----

/** The enabled sources, the Browse mode in effect and the sources it uses (`search`: 'mixed' ones join General). */
export function useBrowseScope(search = false): { visible: MangaSource[] | null; group: BrowseGroup; groups: BrowseGroup[]; sources: MangaSource[] | null } {
  const visible = mangaEnabledSources.value;
  // Settings › Manhwa › Browse Tabs: the owner's changes to which sources feed which tab (home, genres and search).
  const tabs = mangaTabOverrides.value;
  const groups = browseGroups(visible ?? [], tabs);
  const group = effectiveGroup(mangaBrowseGroup.value, visible ?? [], tabs);
  return { visible, group, groups, sources: visible ? sourcesForBrowse(visible, group, search, tabs) : null };
}

// ---- Continue Reading ----

export function resumeReading(history: readonly MangaHistoryEntry[], limit = 12): MangaHistoryEntry[] {
  const seen = new Set<string>();
  const out: MangaHistoryEntry[] = [];
  for (const h of history) {
    const k = idOf(h);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(h);
    if (out.length >= limit) break;
  }
  return out;
}

export const resume = (h: MangaHistoryEntry): void => pushV2({ name: 'mangaReader', sourceId: h.sourceId, key: h.key, chapterKey: h.chapterKey, title: h.title });

export function ResumeTile({ h }: { h: MangaHistoryEntry }): VNode {
  return (
    <button type="button" class="gs-item tap tap-scale" onClick={() => resume(h)} aria-label={`${h.title}, continue ${h.chapterTitle}`} data-testid="manga-continue-item">
      <span class="grid-cover-wrap">
        <Cover src={h.cover} title={h.title} />
      </span>
      <span class="gs-name clamp-2">{h.title}</span>
      <span class="dc-tile-sub ellipsis">{h.chapterTitle}</span>
    </button>
  );
}

// ---- the home ----

export interface Home {
  hero: Tile[] | null;
  recommended: Tile[] | null;
  popular: Tile[] | null;
  latest: Tile[] | null;
  genres: string[] | null;
  offline: boolean;
}

export const LOADING: Home = { hero: null, recommended: null, popular: null, latest: null, genres: null, offline: false };
export const DONE_EMPTY: Home = { hero: [], recommended: [], popular: [], latest: [], genres: [], offline: false };

/**
 * The merged home. Asks the most used sources only (homeSources), through `fan` (a few requests at once, per source
 * and in all), as background calls (their page renders wait behind the reader's); the taste rows start once Popular
 * and Latest have painted, from the most used few sources. Every row is one tile per series (preferred sources lead
 * the interleave and are the listing shown); recommendations weigh preferred sources' hits up and skip series already
 * in the library (`library`), from any source. `taste` off (every Browse group but General): no Recommended row.
 */
export async function loadHome(all: readonly MangaSource[], library: readonly MangaLibraryEntry[], set: (patch: Partial<Home>) => void, adult: boolean, fan: Fanout, used: readonly string[], taste = true): Promise<void> {
  const sources = homeSources(all, used);
  // Settings › Manhwa › Show 18+ Titles off: adult titles and genres stay off the home.
  const safe = (items: MangaSummary[]): MangaSummary[] => (adult ? items : items.filter((m) => !m.nsfw));
  let calls = 0;
  let offlineFails = 0;
  const track = <T,>(p: Promise<T>): Promise<T> => {
    calls++;
    return p.catch((err: unknown) => {
      if (offline(err)) offlineFails++;
      throw err;
    });
  };
  const defs = await Promise.all(sources.map((s) => fan.run(s.id, () => filtersOf(s)).catch(() => [] as MangaFilter[])));
  set({ genres: orderGenres(defs.flatMap((d) => genreFilterOf(d)?.options.map((o) => o.label) ?? []), undefined, adult) });

  const row = async (kind: 'popular' | 'latest'): Promise<Tile[]> => {
    const r = await Promise.allSettled(
      sources.map(async (s) => {
        const listing = listingFor(s, kind);
        return listing ? safe((await track(fan.run(s.id, () => list(s.id, { listing, background: true })))).items) : [];
      }),
    );
    return mergeSeriesInterleaved(answered(sources, r), mergeOpts(), 20);
  };
  const popular = row('popular').then((r) => (set({ popular: r }), r));
  const latest = row('latest').then((r) => (set({ latest: r }), r));

  const recommended = (async (): Promise<Tile[]> => {
    if (!taste) {
      set({ recommended: [] });
      return [];
    }
    // After Popular and Latest have painted: they are what the screen shows first.
    await Promise.allSettled([popular, latest]);
    const pre = mangaPreferred.peek();
    const raw: { m: MangaSummary; weight: number; genres: readonly string[] }[] = [];
    await Promise.allSettled(
      sources.slice(0, TASTE_SOURCES).map(async (s, i) => {
        const def = genreFilterOf(defs[i] ?? []);
        // Only filters that passed the live genre audit: the row says why each title is here (its genres), so an
        // unchecked filter (one that may answer its default list) is left out (genre-grid.ts).
        if (!def?.verified) return;
        const queries = tasteQueries(
          def.options.map((o) => ({ id: o.value, name: o.label })),
          { adult, max: 4 },
        );
        const pages = await Promise.allSettled(
          queries.map((q) => track(fan.run(s.id, () => list(s.id, { listing: listingFor(s, 'popular') ?? '', filters: { [def.id]: q.ids }, background: true }))).then((p) => ({ q, p }))),
        );
        const boost = isPreferred(s.id, pre) ? PREFERRED_WEIGHT : 1;
        for (const r of pages) {
          if (r.status !== 'fulfilled') continue;
          // A series whose list entry names its genres stays only if they include the queried ones.
          for (const m of await keepGenre(r.value.p.items, r.value.q.names, true, genreLookup)) {
            raw.push({ m, weight: r.value.q.weight * boost, genres: r.value.q.names });
            // A checked member of these genres: its cover may stand for them on the genre cards.
            rememberGenreArt('manga', r.value.q.names, m.cover, idOf(m));
          }
        }
      }),
    );
    // One key per series across sources (the library first, so its series can be skipped whatever source they're from).
    const libIds = new Set(library.map(idOf));
    const merger = new SeriesMerger<MangaSummary>(mergeOpts({ pin: (m) => libIds.has(idOf(m)) }));
    merger.addAll(library);
    merger.addAll(raw.map((h) => h.m));
    merger.settle(true);
    const skip = new Set(library.map((e) => merger.groupOf(idOf(e))?.key ?? ''));
    const hits: TasteHit<Tile>[] = [];
    for (const h of raw) {
      const g = merger.groupOf(idOf(h.m));
      if (g) hits.push({ item: g, key: g.key, title: h.m.title, weight: h.weight, genres: h.genres, ...(h.m.nsfw ? { adult: true } : {}) });
    }
    const out = tasteRank(hits, { skip, limit: 20, adult });
    set({ recommended: out });
    return out;
  })();

  const [p, , rec] = await Promise.all([popular, latest, recommended]);
  set({ hero: mergeTiles([rec.slice(0, 3), p], 5), offline: calls > 0 && offlineFails === calls });
}

// ---- one grid merged from every source: search, a genre ----

type Req = (page: number) => Promise<MangaListPage>;

/** A source's state in a merged grid ("Results from 5 of 6 sources", the ones that failed listed under it). */
export interface GridSource {
  id: string;
  name: string;
  state: 'loading' | 'ok' | 'error';
  error?: UiError;
}

export interface Grid {
  tiles: Tile[] | null;
  error: UiError | null;
  loading: boolean;
  hasMore: boolean;
  more: () => void;
  reload: () => void;
  sources: GridSource[];
  /** Sources in scope that weren't asked (a genre grid: they don't have that genre), named on the screen. */
  skipped: { id: string; name: string }[];
}

/** After the first answer, tiles settle this long; then new ones only go at the end (nothing on screen moves). */
const SETTLE_MS = 2500;
/** A borderline pair waits this long for its covers' fingerprints, then stays apart. */
const COVER_WAIT_MS = 2500;

interface GridState {
  seq: number;
  merger: SeriesMerger<MangaSummary> | null;
  /** Every answer in arrival order (page 1 streamed, later pages interleaved), to rebuild when the lead changes. */
  log: MangaSummary[][];
  ranks: WeakMap<MangaSummary, number>;
  pages: Map<string, number | null>;
  sources: GridSource[];
  skipped: { id: string; name: string }[];
  answered: number;
  loading: boolean;
  error: UiError | null;
  fan: Fanout | null;
  settleTimer: ReturnType<typeof setTimeout> | null;
  frozen: boolean;
  leadKey: string;
}

/**
 * One grid from the Browse mode's sources (`group`: that group's instead; 'search': + the 'mixed' sources in General; 'all': every enabled source),
 * one tile per series. Page 1 of every source is asked at once (through a fan-out: a few at a time, per source and in
 * all) and each answer merges as it arrives; `lead` (library matches) comes first, then (search) exact-title matches,
 * preferred sources, the rest, each tier interleaved by rank. More pages: every source with more, merged at the end.
 * A new key cancels what hasn't started and drops late answers.
 */
export function useMergedGrid(key: string, request: (s: MangaSource, defs: MangaFilter[]) => Req | null, scope: 'genre' | 'search' | 'all' = 'genre', opts: { lead?: readonly MangaSummary[]; query?: string; group?: BrowseGroup } = {}): Grid {
  const scoped = useBrowseScope(scope === 'search');
  // `group`: a Browse group's own sources (its Everything grid, browse.tsx), whichever group is picked right now.
  const sources = scope === 'all' ? scoped.visible : opts.group && scoped.visible ? sourcesForBrowse(scoped.visible, opts.group, false, mangaTabOverrides.value) : scoped.sources;
  const lead = opts.lead ?? NO_ITEMS;
  const query = opts.query ?? '';
  const leadKey = lead.map(idOf).join(',');
  const [, setTick] = useState(0);
  const bump = (): void => setTick((n) => n + 1);
  const st = useRef<GridState>({ seq: 0, merger: null, log: [], ranks: new WeakMap(), pages: new Map(), sources: [], skipped: [], answered: 0, loading: false, error: null, fan: null, settleTimer: null, frozen: false, leadKey: '' });
  const S = st.current;
  const sourceKey = (sources ?? []).map((s) => s.id).join(',');
  const adultOk = (items: MangaSummary[]): MangaSummary[] => (mangaPrefs.peek().adult ? items : items.filter((m) => !m.nsfw));

  function makeMerger(): SeriesMerger<MangaSummary> {
    const leadIds = new Set(lead.map(idOf));
    const pre = mangaPreferred.peek();
    const m = new SeriesMerger<MangaSummary>(
      mergeOpts({
        pin: (x) => leadIds.has(idOf(x)),
        tier: (x) => {
          const base = leadIds.has(idOf(x)) ? 0 : query && exactTitleHit(query, viewOf(x)) ? 1 : isPreferred(x.sourceId, pre) ? 2 : 3;
          return base * 100_000 + (S.ranks.get(x) ?? 0);
        },
      }),
    );
    lead.forEach((x, i) => S.ranks.set(x, i));
    m.addAll(lead);
    return m;
  }

  /** Borderline pairs: fingerprint their covers, then decide (or, after a while, keep them apart). */
  function checkCovers(): void {
    const m = S.merger;
    if (!m) return;
    const { items, covers } = m.pending();
    if (!items.length) return;
    const seq = S.seq;
    const done = (force: boolean): void => {
      if (seq !== S.seq || S.merger !== m) return;
      m.settle(force);
      bump();
    };
    void coverHashes(covers).then(() => done(false));
    setTimeout(() => done(true), COVER_WAIT_MS);
  }

  function add(batch: MangaSummary[], page: number, round = false): void {
    const m = S.merger;
    if (!m || !batch.length) return;
    batch.forEach((x, i) => S.ranks.set(x, (page - 1) * 1000 + i));
    S.log.push(batch);
    if (!round) m.addAll(batch);
    if (!S.settleTimer && !S.frozen) {
      const seq = S.seq;
      S.settleTimer = setTimeout(() => {
        if (seq !== S.seq) return;
        S.frozen = true;
        S.merger?.freeze();
      }, SETTLE_MS);
    }
  }

  function setState(id: string, state: GridSource['state'], error?: UiError): void {
    S.sources = S.sources.map((x) => (x.id === id ? { ...x, state, ...(error ? { error } : {}) } : x));
  }

  function stop(): void {
    S.seq++;
    S.fan?.stop();
    S.fan = null;
    if (S.settleTimer) clearTimeout(S.settleTimer);
    S.settleTimer = null;
  }

  async function start(): Promise<void> {
    stop();
    const seq = S.seq;
    const fan = createFanout();
    S.fan = fan;
    S.log = [];
    S.ranks = new WeakMap();
    S.pages = new Map();
    S.answered = 0;
    S.frozen = false;
    S.error = null;
    S.loading = true;
    S.leadKey = leadKey;
    S.merger = makeMerger();
    S.sources = [];
    S.skipped = [];
    bump();
    const all = await Promise.all((sources ?? []).map(async (s) => ({ s, req: request(s, await filtersOf(s)) })));
    if (seq !== S.seq) return;
    const active = all.filter((x): x is { s: MangaSource; req: Req } => x.req !== null);
    S.sources = active.map((x) => ({ id: x.s.id, name: x.s.name, state: 'loading' }));
    S.skipped = all.filter((x) => x.req === null).map((x) => ({ id: x.s.id, name: x.s.name }));
    bump();
    let failed = 0;
    let lastErr: unknown = null;
    await Promise.allSettled(
      active.map(async (x) => {
        try {
          const page = await fan.run(x.s.id, () => x.req(1));
          if (seq !== S.seq) return;
          S.pages.set(x.s.id, page.hasNext ? 2 : null);
          S.answered++;
          setState(x.s.id, 'ok');
          add(adultOk(page.items), 1);
          checkCovers();
        } catch (err) {
          if (seq !== S.seq) return;
          failed++;
          lastErr = err;
          S.pages.set(x.s.id, null);
          setState(x.s.id, 'error', toUiError(err));
        }
        bump();
      }),
    );
    if (seq !== S.seq) return;
    S.loading = false;
    S.frozen = true;
    S.merger.freeze();
    S.error = active.length > 0 && failed === active.length ? toUiError(lastErr) : null;
    bump();
  }

  async function more(): Promise<void> {
    if (S.loading || !S.merger) return;
    const seq = S.seq;
    const fan = S.fan ?? createFanout();
    S.fan = fan;
    S.loading = true;
    bump();
    const pre = mangaPreferred.peek();
    const want = (sources ?? []).filter((s) => typeof S.pages.get(s.id) === 'number').sort((a, b) => Number(!isPreferred(a.id, pre)) - Number(!isPreferred(b.id, pre)));
    const res = await Promise.allSettled(
      want.map(async (s) => {
        const req = request(s, await filtersOf(s));
        const at = S.pages.get(s.id) as number;
        if (!req) return { s, at, page: { items: [], hasNext: false } };
        return { s, at, page: await fan.run(s.id, () => req(at)) };
      }),
    );
    if (seq !== S.seq) return;
    const lists: MangaSummary[][] = [];
    res.forEach((r, i) => {
      const s = want[i];
      if (!s) return;
      if (r.status === 'fulfilled') {
        S.pages.set(s.id, r.value.page.hasNext ? r.value.at + 1 : null);
        const items = adultOk(r.value.page.items);
        add(items, r.value.at, true);
        lists.push(items);
      } else S.pages.set(s.id, null);
    });
    // Later pages go below what is on screen, one from each source in turn.
    mergeSeriesInterleaved(lists, mergeOpts(), Infinity, S.merger);
    S.loading = false;
    checkCovers();
    bump();
  }

  useEffect(() => {
    if (!sources) return;
    void start();
    return stop;
  }, [key, sourceKey]);

  // The library matches changed (the library loaded after the answers): rebuild from what came in, nothing re-asked.
  useEffect(() => {
    if (!S.merger || S.leadKey === leadKey) return;
    S.leadKey = leadKey;
    const frozen = S.frozen;
    S.merger = makeMerger();
    for (const batch of S.log) S.merger.addAll(batch);
    S.merger.settle(true);
    if (frozen) S.merger.freeze();
    bump();
  }, [leadKey]);

  const tiles = S.merger && (S.answered > 0 || !S.loading || lead.length > 0) ? S.merger.list().slice() : null;
  return {
    tiles,
    error: S.error,
    loading: S.loading,
    hasMore: [...S.pages.values()].some((p) => p !== null),
    more: () => void more(),
    reload: () => void start(),
    sources: S.sources,
    skipped: S.skipped,
  };
}

/** A grid tile; its chapter count bottom-left when known, "Counting…" (`counting`: a count filter is on) until then. */
export function GridTile({ g, counting }: { g: Tile; counting?: boolean }): VNode {
  const lib = useLibraryTwin(g);
  const m = g.shown;
  void mangaCounts.version.value;
  const count = seriesCount(g.items);
  return (
    <div class={`grid-item${lib ? ' is-in-library' : ''}`}>
      <button type="button" class="grid-hit tap tap-scale" data-key={g.key} aria-label={tileLabel(g, lib)} onClick={() => openTile(g, lib)} data-testid="manga-grid-tile">
        <span class="grid-cover-wrap">
          <Cover src={m.cover} title={m.title} />
          {lib && (
            <span class="badges">
              <span class="badge badge-library">In library</span>
            </span>
          )}
          <SourceCorner g={g} />
          <CountBadge count={count} unit="ch" {...(counting && !mangaCounts.failed(idOf(m)) ? { counting: true } : {})} />
        </span>
        <span class="grid-text">
          <span class="grid-title clamp-2">{m.title}</span>
          {m.author && <span class="grid-subtitle ellipsis">{m.author}</span>}
        </span>
      </button>
    </div>
  );
}
