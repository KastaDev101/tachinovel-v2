/**
 * Manhwa › Browse as a discovery home (owner, 2026-12-10: no source lists or "add source" in normal use): a featured
 * hero, Continue Reading, Recommended for You (the shared taste profile, src/ui/discover/taste.ts), Popular,
 * Latest Updates and Genres. Every row merges all enabled sources (dedupe by normalized title: manga lists carry no
 * AniList id); a row no source can fill is hidden, never an error per source; one quiet offline/empty state covers
 * the screen. Sources are managed in Settings › Manhwa (settings-sources.tsx).
 *
 * Also here: search across every source (one merged grid, library matches first) and a genre's grid. With Show 18+
 * Titles on and an 18+ source turned on, the genre chips start with ERO: one grid from the 18+ sources only.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { SearchField, Spinner } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { NovelGrid, type GridNovel } from '@v1/ui/components/novel-grid.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { DiscoverHero, DiscoverRow, GenreChips, type HeroSlide } from '../discover/home.tsx';
import { createFanout, type Fanout, homeSources, TASTE_SOURCES } from '../discover/fanout.ts';
import { Deduper, dedupeKey, mergeInterleaved, settledLists } from '../discover/merge.ts';
import { orderGenres, tasteQueries, tasteRank, type TasteHit } from '../discover/taste.ts';
import { pushV2 } from '../shell/routes.tsx';
import { DemoNote, useMangaReselect } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, mangaAdultSources, mangaCall, mangaEnabledSources, mangaLibrary, mangaLibraryKeys, mangaSources, mangaVersion } from './data.ts';
import { mangaPrefs } from './prefs.ts';
import type { MangaFilter, MangaHistoryEntry, MangaListPage, MangaSource, MangaSummary } from './types.ts';

const idOf = (m: Pick<MangaSummary, 'sourceId' | 'key'>): string => `${m.sourceId}:${m.key}`;
const namesOf = (m: MangaSummary): { titles: string[] } => ({ titles: [m.title] });
const openSeries = (m: MangaSummary): void => pushV2({ name: 'mangaSeries', sourceId: m.sourceId, key: m.key, preview: m });
const offline = (reason: unknown): boolean => toUiError(reason).offline || (reason as { code?: string } | null)?.code === 'NETWORK';

/** A cover tile in a row (same look as global search). */
function MangaTile({ m }: { m: MangaSummary }): VNode {
  const lib = mangaLibraryKeys.value.has(idOf(m));
  return (
    <button type="button" class={`gs-item tap tap-scale${lib ? ' is-in-library' : ''}`} onClick={() => openSeries(m)} aria-label={lib ? `${m.title}, in library` : m.title} data-testid="manga-tile" data-id={idOf(m)}>
      <span class="grid-cover-wrap">
        <Cover src={m.cover} title={m.title} />
        {lib && (
          <span class="badges">
            <span class="badge badge-library">In library</span>
          </span>
        )}
      </span>
      <span class="gs-name clamp-2">{m.title}</span>
    </button>
  );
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

export const genreFilterOf = (defs: readonly MangaFilter[]): MangaFilter | null => defs.find((f) => f.type === 'multi' && /genre|tag/i.test(`${f.id} ${f.name}`) && f.options.length > 0) ?? null;

function listingFor(s: MangaSource, kind: 'popular' | 'latest'): string | null {
  const re = kind === 'popular' ? /popular|hot|trend|top|view/i : /latest|updat|new|recent/i;
  return s.listings.find((l) => re.test(`${l.id} ${l.name}`))?.id ?? (kind === 'popular' ? (s.listings[0]?.id ?? null) : null);
}

const list = (sourceId: string, args: { listing?: string; query?: string; filters?: Record<string, string | string[]>; background?: boolean }, page = 1): Promise<MangaListPage> =>
  mangaCall<MangaListPage>('manga.list', { sourceId, page, filters: args.filters ?? {}, ...(args.query ? { query: args.query } : { listing: args.listing }), ...(args.background ? { background: true } : {}) });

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

const resume = (h: MangaHistoryEntry): void => pushV2({ name: 'mangaReader', sourceId: h.sourceId, key: h.key, chapterKey: h.chapterKey, title: h.title });

function ResumeTile({ h }: { h: MangaHistoryEntry }): VNode {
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

interface Home {
  hero: MangaSummary[] | null;
  recommended: MangaSummary[] | null;
  popular: MangaSummary[] | null;
  latest: MangaSummary[] | null;
  genres: string[] | null;
  offline: boolean;
}

const LOADING: Home = { hero: null, recommended: null, popular: null, latest: null, genres: null, offline: false };
const DONE_EMPTY: Home = { hero: [], recommended: [], popular: [], latest: [], genres: [], offline: false };

/**
 * The merged home. Asks the most used sources only (homeSources), through `fan` (a few requests at once, per source
 * and in all), as background calls (their page renders wait behind the reader's); the taste rows start once Popular
 * and Latest have painted, from the most used few sources.
 */
async function loadHome(all: readonly MangaSource[], skip: ReadonlySet<string>, set: (patch: Partial<Home>) => void, adult: boolean, fan: Fanout, used: readonly string[]): Promise<void> {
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

  const row = async (kind: 'popular' | 'latest'): Promise<MangaSummary[]> => {
    const r = await Promise.allSettled(
      sources.map(async (s) => {
        const listing = listingFor(s, kind);
        return listing ? safe((await track(fan.run(s.id, () => list(s.id, { listing, background: true })))).items) : [];
      }),
    );
    return mergeInterleaved(settledLists(r).lists, namesOf, 20);
  };
  const popular = row('popular').then((r) => (set({ popular: r }), r));
  const latest = row('latest').then((r) => (set({ latest: r }), r));

  const recommended = (async () => {
    // After Popular and Latest have painted: they are what the screen shows first.
    await Promise.allSettled([popular, latest]);
    const hits: TasteHit<MangaSummary>[] = [];
    await Promise.allSettled(
      sources.slice(0, TASTE_SOURCES).map(async (s, i) => {
        const def = genreFilterOf(defs[i] ?? []);
        if (!def) return;
        const queries = tasteQueries(
          def.options.map((o) => ({ id: o.value, name: o.label })),
          { adult, max: 4 },
        );
        const pages = await Promise.allSettled(
          queries.map((q) => track(fan.run(s.id, () => list(s.id, { listing: listingFor(s, 'popular') ?? '', filters: { [def.id]: q.ids }, background: true }))).then((p) => ({ q, p }))),
        );
        for (const r of pages) {
          if (r.status !== 'fulfilled') continue;
          for (const m of r.value.p.items) hits.push({ item: m, key: dedupeKey(m.title), title: m.title, weight: r.value.q.weight, genres: r.value.q.names, ...(m.nsfw ? { adult: true } : {}) });
        }
      }),
    );
    const out = tasteRank(hits, { skip, limit: 20, adult });
    set({ recommended: out });
    return out;
  })();

  const [p, , rec] = await Promise.all([popular, latest, recommended]);
  set({ hero: mergeInterleaved([rec.slice(0, 3), p], namesOf, 5, new Deduper()), offline: calls > 0 && offlineFails === calls });
}

export function MangaBrowseScreen(): VNode {
  const sources = mangaEnabledSources.value;
  const installed = mangaSources.value;
  const [home, setHome] = useState<Home>(LOADING);
  const [listError, setListError] = useState<UiError | null>(null);
  const [cr, setCr] = useState<MangaHistoryEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [round, setRound] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('browse', scroller);
  const version = mangaVersion.value;

  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().then(() => setListError(null), (e: unknown) => setListError(toUiError(e)));
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
  }, []);

  useEffect(() => {
    let live = true;
    void mangaCall<MangaHistoryEntry[]>('manga.history.list', { limit: 60 })
      .catch(() => [] as MangaHistoryEntry[])
      .then((h) => live && setCr(resumeReading(h)));
    return () => {
      live = false;
    };
  }, [version]);

  const sourceKey = (sources ?? []).map((s) => `${s.id}@${s.version ?? ''}`).join(',');
  const adult = mangaPrefs.value.adult;
  useEffect(() => {
    if (!sources) return;
    if (sources.length === 0) {
      setHome(DONE_EMPTY);
      return;
    }
    let live = true;
    setHome(LOADING);
    const entries = mangaLibrary.peek()?.entries ?? [];
    const skip = new Set(entries.map((e) => dedupeKey(e.title)));
    const fan = createFanout();
    const used = [...entries.map((e) => e.sourceId), ...(cr ?? []).map((h) => h.sourceId)];
    void loadHome(sources, skip, (patch) => live && setHome((h) => ({ ...h, ...patch })), adult, fan, used).catch(() => live && setHome(DONE_EMPTY));
    return () => {
      live = false;
      fan.stop();
    };
  }, [sourceKey, round, adult]);

  const refresh = async (): Promise<void> => {
    await loadMangaSources().catch((e: unknown) => setListError(toUiError(e)));
    setRound((n) => n + 1);
  };

  const reading = useMemo(() => new Map((cr ?? []).map((h) => [idOf(h), h] as const)), [cr]);
  const slides: HeroSlide[] | null = home.hero
    ? home.hero.map((m) => {
        const r = reading.get(idOf(m));
        return {
          id: idOf(m),
          title: m.title,
          art: m.cover,
          kicker: r ? `Continue · ${r.chapterTitle}` : 'Featured',
          ...(m.author ? { meta: m.author } : {}),
          playLabel: r ? 'Continue' : 'Read Now',
          onPlay: () => (r ? resume(r) : openSeries(m)),
          onInfo: () => openSeries(m),
        };
      })
    : null;

  const loaded = home.hero !== null && home.recommended !== null && home.popular !== null && home.latest !== null;
  const nothing = loaded && (cr?.length ?? 0) === 0 && [home.hero, home.recommended, home.popular, home.latest].every((l) => l?.length === 0);

  let body: VNode;
  if (!installed && listError) body = <ErrorState error={listError} onRetry={() => void refresh()} />;
  else if (!sources) body = <SkeletonGrid count={6} columns={3} />;
  else if ((installed?.length ?? 0) === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="book" title="No Manhwa Yet" message="Series show up here once a source is set up in Settings › Manhwa." action={{ label: 'Open Manhwa Settings', onClick: () => pushV2({ name: 'settingsManga' }) }} testId="manga-no-sources" />
      </div>
    );
  else if (sources.length === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="book" title="Every Source Is Off" message="Turn a source back on in Settings › Manhwa." action={{ label: 'Open Manhwa Settings', onClick: () => pushV2({ name: 'settingsManga' }) }} testId="manga-browse-off" />
      </div>
    );
  else if (nothing)
    body = (
      <div class="dc-state">
        {home.offline ? (
          <ErrorState error={{ code: 'NETWORK', message: 'Browsing needs a connection. Downloaded chapters still open.', retryable: true, offline: true }} onRetry={() => setRound((n) => n + 1)} />
        ) : (
          <EmptyState icon="book" title="Nothing to Show Yet" message="Pull down to try again." testId="manga-browse-nothing" />
        )}
      </div>
    );
  else
    body = (
      <div data-testid="manga-discover">
        <DiscoverHero slides={slides} testId="manga-hero" />
        {cr && cr.length > 0 && <DiscoverRow title="Continue Reading" items={cr} testId="manga-row-continue" render={(h) => <ResumeTile key={idOf(h)} h={h} />} />}
        <DiscoverRow title="Recommended for You" items={home.recommended} testId="manga-row-recommended" note="Action fantasy, regression, academy and dark thrillers first." render={(m) => <MangaTile key={idOf(m)} m={m} />} />
        <DiscoverRow title="Popular" items={home.popular} testId="manga-row-popular" render={(m) => <MangaTile key={idOf(m)} m={m} />} />
        <DiscoverRow title="Latest Updates" items={home.latest} testId="manga-row-latest" render={(m) => <MangaTile key={idOf(m)} m={m} />} />
        <GenreChips genres={withEroChip(home.genres, mangaAdultSources.value.length > 0)} onPick={(g) => pushV2(g === ERO_CHIP ? { name: 'mangaGenre', genre: ERO_CHIP, adult: true } : { name: 'mangaGenre', genre: g })} testId="manga-genres" />
      </div>
    );

  return (
    <Screen
      title="Browse"
      large
      scrollRef={scroller}
      onRefresh={refresh}
      testId="screen-manga-browse"
      accessory={
        (installed?.length ?? 0) > 0 ? (
          <div class="mg-browse-acc">
            <SearchField value={query} onInput={setQuery} onSubmit={(q) => q.trim() && pushV2({ name: 'mangaSearch', query: q.trim() })} placeholder="Search manhwa" testId="manga-global-search-field" />
          </div>
        ) : undefined
      }
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}

/** Browse's ERO chip (titles from the 18+ sources only). */
export const ERO_CHIP = 'ERO';

/** The genre chips with ERO first while an 18+ source is shown (a site genre of the same name folds into it). */
export function withEroChip(genres: readonly string[] | null, adultSources: boolean): string[] | null {
  if (!genres) return null;
  return adultSources ? [ERO_CHIP, ...genres.filter((g) => g.toUpperCase() !== ERO_CHIP)] : [...genres];
}

// ---- one grid merged from every source: search, a genre ----

type Req = (page: number) => Promise<MangaListPage>;

/** Pages every enabled source in step (page 1 of each merged, then page 2 of those with more, ...). */
function useMergedGrid(key: string, request: (s: MangaSource, defs: MangaFilter[]) => Req | null): { items: MangaSummary[] | null; error: UiError | null; loading: boolean; hasMore: boolean; more: () => void; reload: () => void } {
  const sources = mangaEnabledSources.value;
  const [items, setItems] = useState<MangaSummary[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [loading, setLoading] = useState(false);
  const [pages, setPages] = useState<Map<string, number | null>>(new Map());
  const [round, setRound] = useState(0);
  const seq = useRef(0);
  const seen = useRef(new Deduper());
  const busy = useRef(false);
  const sourceKey = (sources ?? []).map((s) => s.id).join(',');

  async function load(reset: boolean, from: Map<string, number | null>): Promise<void> {
    if (busy.current && !reset) return;
    const n = ++seq.current;
    busy.current = true;
    setLoading(true);
    const all = await Promise.all((sources ?? []).map(async (s) => ({ s, req: request(s, await filtersOf(s)) })));
    const active = all.filter((x) => x.req && (reset || typeof from.get(x.s.id) === 'number'));
    const res = await Promise.allSettled(active.map((x) => (x.req as Req)(reset ? 1 : (from.get(x.s.id) as number))));
    if (n !== seq.current) return;
    const next = new Map(reset ? [] : from);
    const lists: MangaSummary[][] = [];
    let failed = 0;
    let lastErr: unknown = null;
    res.forEach((r, i) => {
      const x = active[i];
      if (!x) return;
      const at = reset ? 1 : (from.get(x.s.id) as number);
      if (r.status === 'fulfilled') {
        // Show 18+ Titles off: titles a general source marks 18+ stay out too.
        lists.push(mangaPrefs.peek().adult ? r.value.items : r.value.items.filter((m) => !m.nsfw));
        next.set(x.s.id, r.value.hasNext ? at + 1 : null);
      } else {
        failed++;
        lastErr = r.reason;
        next.set(x.s.id, null);
      }
    });
    if (reset) seen.current = new Deduper();
    const merged = mergeInterleaved(lists, namesOf, Infinity, seen.current);
    setItems((old) => (reset || !old ? merged : [...old, ...merged]));
    setPages(next);
    setError(active.length > 0 && failed === active.length ? toUiError(lastErr) : null);
    busy.current = false;
    setLoading(false);
  }

  useEffect(() => {
    if (!sources) return;
    setItems(null);
    setError(null);
    void load(true, new Map());
  }, [key, sourceKey, round]);

  return { items, error, loading, hasMore: [...pages.values()].some((p) => p !== null), more: () => void load(false, pages), reload: () => setRound((r) => r + 1) };
}

type Item = GridNovel & { m: MangaSummary };

function MergedGrid(props: { grid: ReturnType<typeof useMergedGrid>; empty: VNode; testId: string; lead?: readonly MangaSummary[] }): VNode {
  const { grid } = props;
  const inLib = mangaLibraryKeys.value;
  const sentinel = useRef<HTMLDivElement>(null);
  const cb = useRef(grid.more);
  cb.current = grid.more;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !grid.hasMore || grid.loading) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && cb.current(), { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [grid.hasMore, grid.loading, grid.items]);
  const all = useMemo(() => mergeInterleaved([props.lead ?? [], grid.items ?? []], namesOf), [props.lead, grid.items]);
  const items: Item[] = all.map((m) => ({ key: idOf(m), name: m.title, cover: m.cover, ...(m.author ? { subtitle: m.author } : {}), m }));
  if (!grid.items && grid.error && !props.lead?.length) return <ErrorState error={grid.error} onRetry={grid.reload} />;
  if (!grid.items && !props.lead?.length) return <SkeletonGrid count={9} columns={3} />;
  if (items.length === 0) return grid.error ? <ErrorState error={grid.error} onRetry={grid.reload} /> : props.empty;
  return (
    <>
      <NovelGrid items={items} display="comfortable" columns={3} onOpen={(it) => openSeries(it.m)} badges={(it) => ({ inLibrary: inLib.has(idOf(it.m)) })} testId={props.testId} />
      <div ref={sentinel} class="mg-more">
        {grid.loading ? <Spinner /> : grid.hasMore ? null : <span class="list-footnote">End of the list</span>}
      </div>
    </>
  );
}

/** Search every enabled source at once: one grid (library matches first), merged and de-duplicated. */
export function MangaGlobalSearchScreen(props: { query?: string }): VNode {
  const [text, setText] = useState(props.query ?? '');
  const [query, setQuery] = useState(props.query ?? '');
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
  }, []);
  const grid = useMergedGrid(query, (s) => (query ? (page) => list(s.id, { query }, page) : null));
  const q = query.toLowerCase();
  const lib = useMemo(() => (q ? (mangaLibrary.value?.entries ?? []).filter((e) => e.title.toLowerCase().includes(q)) : []), [q, mangaLibrary.value]);
  return (
    <Screen title="Search" back testId="screen-manga-search" accessory={<SearchField value={text} onInput={setText} onSubmit={(v) => setQuery(v.trim())} placeholder="Search manhwa" autoFocus={!props.query} testId="manga-gs-field" />}>
      <DemoNote />
      {!query ? (
        <EmptyState icon="magnifyingglass" title="Search Manhwa" message="Every source is searched at once." />
      ) : (
        <MergedGrid grid={grid} lead={lib} testId="manga-search-grid" empty={<EmptyState icon="magnifyingglass" title="No Results" message={`Nothing for “${query}”. Try fewer words, or another spelling.`} testId="manga-gs-empty" />} />
      )}
    </Screen>
  );
}

/**
 * A genre's grid: every enabled source whose genre filter has it, merged. `adult` (Browse's ERO chip): the popular
 * lists of the enabled 18+ sources only (none while Show 18+ Titles is off).
 */
export function MangaGenreScreen(props: { genre: string; adult?: boolean }): VNode {
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
  }, []);
  const want = props.genre.toLowerCase().replace(/[^a-z0-9]/g, '');
  const grid = useMergedGrid(props.adult ? `adult:${props.genre}` : props.genre, (s, defs) => {
    if (props.adult) {
      const listing = listingFor(s, 'popular') ?? '';
      return s.nsfw && mangaPrefs.peek().adult ? (page) => list(s.id, { listing }, page) : null;
    }
    const def = genreFilterOf(defs);
    const opt = def?.options.find((o) => o.label.toLowerCase().replace(/[^a-z0-9]/g, '') === want);
    const listing = listingFor(s, 'popular') ?? '';
    return def && opt ? (page) => list(s.id, { listing, filters: { [def.id]: [opt.value] } }, page) : null;
  });
  return (
    <Screen title={props.genre} back testId="screen-manga-genre">
      <DemoNote />
      <MergedGrid grid={grid} testId="manga-genre-grid" empty={<EmptyState icon="book" title="Nothing Here Yet" message={`No ${props.genre} series right now.`} testId="manga-genre-empty" />} />
    </Screen>
  );
}
