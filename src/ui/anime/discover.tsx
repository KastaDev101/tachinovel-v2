/**
 * Anime › Browse as a streaming-app home (owner, 2026-12-10: "just anime and genres and recommended", no sources):
 * a featured hero, Continue Watching, Recommended for You (the shared taste profile, src/ui/discover/taste.ts),
 * Trending, New Episodes, Genres, Top Rated and any other shelf the sources offer. Every row merges all enabled
 * sources (dedupe: AniList id, else the normalized title); a row no source can fill is hidden, never an error per
 * source. One quiet offline/empty state covers the whole screen. Source management lives in Settings › Anime.
 *
 * Also here: search across every source (one merged, de-duplicated grid that keeps loading) and a genre's grid.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { SearchField, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import type { AnimeEntry, AnimeFilterDef, AnimeFilters, AnimeHistoryEntry, AnimePage, AnimeSettings, AnimeShelf, AnimeSourceInfo } from '../../core/anime/contract.ts';
import { DiscoverHero, DiscoverRow, GenreChips, type HeroSlide } from '../discover/home.tsx';
import { createFanout, type Fanout, homeSources, TASTE_SOURCES } from '../discover/fanout.ts';
import { Deduper, dedupeKey, mergeInterleaved, settledLists } from '../discover/merge.ts';
import { genreKey, listedWithGenres } from '../discover/genre-match.ts';
import { orderGenres, tasteQueries, tasteRank, type TasteHit } from '../discover/taste.ts';
import { pushV2 } from '../shell/routes.tsx';
import { AnimeGrid, animeImage, AnimeTile, DemoNote, entryLine, MoreSentinel, nameOf, Poster, ProgressBar, useAnimeReselect, type TileItem } from './common.tsx';
import { animeCall, animeEnabledSources, animeLibrary, animeRemovedTitles, animeSources, animeVersion, loadAnimeLibrary, loadAnimeSources } from './data.ts';
import { playEpisode } from './player.ts';
import { errorToast } from '@v1/ui/state/toast.ts';
import type { AnimeEpisodeWithState } from '../../core/anime/contract.ts';
import { CountBar } from '../discover/count-bar.tsx';
import { rangeLabel, setCountFilter, type CountScreen } from '../discover/count-filter.ts';
import { CountFilterSheet } from '../discover/count-sheet.tsx';
import { maxAgeFor, useCountView } from '../discover/count-ui.tsx';
import { animeCountJob, animeCountOf, animeCounts } from './counts.ts';

/** One title from one source. */
export interface Hit {
  sourceId: string;
  entry: AnimeEntry;
}

const titlesOf = (e: Pick<AnimeEntry, 'title' | 'key'>): (string | undefined)[] => [e.title.english, e.title.romaji, e.title.native];
const namesOf = (h: Hit): { titles: (string | undefined)[]; anilist?: number | undefined } => ({ titles: titlesOf(h.entry), anilist: h.entry.ids?.anilist });
const keyOf = (h: Hit): string => dedupeKey(nameOf(h.entry.title, h.entry.key), h.entry.ids?.anilist);
const ref = (sourceId: string, key: string): string => `${sourceId}\u0001${key}`;
const tileOf = (h: Hit): TileItem => ({ id: ref(h.sourceId, h.entry.key), sourceId: h.sourceId, entry: h.entry, sub: entryLine(h.entry) });
const openSeries = (h: Hit): void => pushV2({ name: 'anime', to: { screen: 'series', sourceId: h.sourceId, key: h.entry.key, preview: h.entry } });
/** A home row without the titles their site took down (seen on the series page, data.ts animeRemovedTitles). */
function withoutRemoved(patch: Partial<Home>): Partial<Home> {
  const gone = animeRemovedTitles.peek();
  if (gone.size === 0) return patch;
  const keep = (l: Hit[]): Hit[] => l.filter((h) => !gone.has(ref(h.sourceId, h.entry.key)));
  const out: Partial<Home> = { ...patch };
  for (const k of ['hero', 'recommended', 'trending', 'latest', 'top'] as const) {
    const l = patch[k];
    if (l) out[k] = keep(l);
  }
  if (patch.extra) out.extra = patch.extra.map((e) => ({ name: e.name, items: keep(e.items) })).filter((e) => e.items.length > 0);
  return out;
}
const offline = (reason: unknown): boolean => toUiError(reason).offline || (reason as { code?: string } | null)?.code === 'NETWORK';

function HitTile({ h }: { h: Hit }): VNode {
  const item = tileOf(h);
  return <AnimeTile item={item} libraryKey={item.id} onOpen={() => openSeries(h)} />;
}

// ---- which shelf is which, and the catalogue sort that stands in when a source has no such shelf ----

export type RowKind = 'trending' | 'latest' | 'top';
const SHELF_RE: Record<RowKind, RegExp> = {
  trending: /trend|popular|hot\b/i,
  latest: /airing|latest|recent|new|season|updat/i,
  top: /\btop\b|score|rated|best/i,
};
const SORT_RE: Record<RowKind, RegExp> = { trending: /trend|popular/i, latest: /updat|recent|latest|newest|airing/i, top: /score|rating|top/i };


/** The hero's Watch Now on a show not started: its first episode as the source numbers it (not always 1). */
async function playFirst(h: { sourceId: string; entry: AnimeEntry }): Promise<void> {
  let first = 1;
  try {
    const eps = await animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: h.sourceId, key: h.entry.key });
    if (!eps.length) return void errorToast('No episodes to play yet');
    first = eps.reduce((m, e) => (e.number < m ? e.number : m), eps[0]?.number ?? 1);
  } catch {
    // the list didn't load: the player tries episode 1 and says what went wrong
  }
  await playEpisode({ sourceId: h.sourceId, key: h.entry.key, episode: first, name: nameOf(h.entry.title, h.entry.key), cover: h.entry.cover, mal: h.entry.ids?.mal });
}
export function shelfKind(sh: Pick<AnimeShelf, 'id' | 'name'>): RowKind | null {
  const s = `${sh.id} ${sh.name}`;
  for (const k of ['trending', 'top', 'latest'] as const) if (SHELF_RE[k].test(s)) return k;
  return null;
}

function sortFor(src: AnimeSourceInfo, kind: RowKind): AnimeFilters | null {
  const def = src.filters.find((f) => f.kind === 'sort');
  const opt = def?.options?.find((o) => SORT_RE[kind].test(`${o.id} ${o.name}`));
  return def && opt ? { [def.id]: opt.id } : null;
}

/** A source's genre filter (by id or name), or none. */
export function genreFilter(src: Pick<AnimeSourceInfo, 'filters'>): AnimeFilterDef | null {
  return src.filters.find((f) => (f.kind === 'multi' || f.kind === 'tri') && /genre/i.test(`${f.id} ${f.name}`) && (f.options?.length ?? 0) > 0) ?? null;
}

function genreValue(def: AnimeFilterDef, ids: string[]): AnimeFilters[string] {
  return def.kind === 'tri' ? { include: ids, exclude: [] } : ids;
}

const listOf = (sourceId: string, filters: AnimeFilters, query?: string, next = ''): Promise<AnimePage<AnimeEntry>> => animeCall<AnimePage<AnimeEntry>>('anime.list', { sourceId, filters, next, ...(query ? { query } : {}) });

// ---- Continue Watching ----

interface Resume {
  sourceId: string;
  key: string;
  name: string;
  art?: string | undefined;
  cover?: string | undefined;
  episode: number;
  progress?: number | undefined;
  mal?: number | undefined;
  at: number;
}

/** Started episodes first (from History), then the next episode of shows being watched (Library); newest first. */
export function resumeList(history: readonly AnimeHistoryEntry[], library: readonly NonNullable<typeof animeLibrary.value>[number][], limit = 12): Resume[] {
  const out = new Map<string, Resume>();
  const lib = new Map(library.map((e) => [ref(e.sourceId, e.key), e] as const));
  for (const h of history) {
    const k = ref(h.sourceId, h.key);
    if (out.has(k)) continue;
    const done = h.duration > 0 && h.position / h.duration >= 0.9;
    const le = lib.get(k);
    if (le && (le.list === 'completed' || le.list === 'dropped')) continue;
    if (!done) out.set(k, { sourceId: h.sourceId, key: h.key, name: h.name, art: h.image ?? le?.banner ?? h.cover, cover: h.cover, episode: h.episode, progress: h.duration ? h.position / h.duration : undefined, mal: le?.ids.mal, at: h.at });
    else if (le?.nextEpisode !== undefined) out.set(k, { sourceId: h.sourceId, key: h.key, name: le.name, art: le.banner ?? le.cover, cover: le.cover, episode: le.nextEpisode, progress: le.nextProgress, mal: le.ids.mal, at: h.at });
  }
  for (const e of library) {
    const k = ref(e.sourceId, e.key);
    if (out.has(k) || e.list !== 'watching' || e.nextEpisode === undefined || !e.lastWatchedAt) continue;
    out.set(k, { sourceId: e.sourceId, key: e.key, name: e.name, art: e.banner ?? e.cover, cover: e.cover, episode: e.nextEpisode, progress: e.nextProgress, mal: e.ids.mal, at: e.lastWatchedAt });
  }
  return [...out.values()].sort((a, b) => b.at - a.at).slice(0, limit);
}

const resume = (r: Resume): void => void playEpisode({ sourceId: r.sourceId, key: r.key, episode: r.episode, name: r.name, cover: r.cover, mal: r.mal });

function ResumeTile({ r }: { r: Resume }): VNode {
  return (
    <button type="button" class="an-cw tap tap-dim" onClick={() => resume(r)} data-testid="anime-continue-item">
      <Poster src={animeImage(r.sourceId, r.art)} class="is-wide">
        <span class="an-cw-play">
          <Icon name="play.fill" size={16} />
        </span>
        <ProgressBar value={r.progress} class="is-cover" />
      </Poster>
      <span class="an-tile-title ellipsis">{r.name}</span>
      <span class="an-tile-sub">Episode {r.episode}</span>
    </button>
  );
}

// ---- the home ----

interface Home {
  hero: Hit[] | null;
  recommended: Hit[] | null;
  trending: Hit[] | null;
  latest: Hit[] | null;
  top: Hit[] | null;
  extra: { name: string; items: Hit[] }[] | null;
  genres: string[] | null;
  /** Every source call finished and every one failed offline. */
  offline: boolean;
}

const LOADING: Home = { hero: null, recommended: null, trending: null, latest: null, top: null, extra: null, genres: null, offline: false };
const DONE_EMPTY: Home = { hero: [], recommended: [], trending: [], latest: [], top: [], extra: [], genres: [], offline: false };

/**
 * The merged home. Asks the most used sources only (homeSources), through `fan` (a few requests at once, per source
 * and in all); the taste rows start once the shelves' rows have painted, from the most used few sources.
 */
async function loadHome(all: readonly AnimeSourceInfo[], skip: ReadonlySet<string>, set: (patch: Partial<Home>) => void, fan: Fanout, used: readonly string[]): Promise<void> {
  const sources = homeSources(all, used);
  const settings = await animeCall<AnimeSettings>('anime.settings.get').catch(() => null);
  const adult = settings?.adult ?? true;
  let calls = 0;
  let offlineFails = 0;
  const track = <T,>(p: Promise<T>): Promise<T> => {
    calls++;
    return p.catch((err: unknown) => {
      if (offline(err)) offlineFails++;
      throw err;
    });
  };

  // Genres: every source's genre options, liked ones first.
  set({ genres: orderGenres(sources.flatMap((s) => genreFilter(s)?.options?.map((o) => o.name) ?? []), undefined, adult) });

  // Shelves (one request per source).
  const shelves = await Promise.allSettled(sources.map((s) => (s.can.home ? track(fan.run(s.id, () => animeCall<AnimeShelf[]>('anime.home', { sourceId: s.id }))) : Promise.resolve([] as AnimeShelf[]))));
  const perSource = sources.map((s, i) => {
    const r = shelves[i];
    return { s, shelves: r?.status === 'fulfilled' ? r.value : [] };
  });

  const rowFor = async (kind: RowKind): Promise<Hit[]> => {
    const lists = await Promise.allSettled(
      perSource.map(async ({ s, shelves: list }) => {
        const sh = list.find((x) => shelfKind(x) === kind);
        if (sh) return sh.items.map((entry) => ({ sourceId: s.id, entry }));
        const f = sortFor(s, kind);
        if (!f) return [];
        return (await track(fan.run(s.id, () => listOf(s.id, f)))).items.map((entry) => ({ sourceId: s.id, entry }));
      }),
    );
    return mergeInterleaved(settledLists(lists).lists, namesOf, 20);
  };

  const trending = rowFor('trending').then((r) => (set({ trending: r }), r));
  const latest = rowFor('latest').then((r) => (set({ latest: r }), r));
  const top = rowFor('top').then((r) => (set({ top: r }), r));

  // Shelves that are none of the above, merged by name across sources.
  const extras = new Map<string, { name: string; lists: Hit[][] }>();
  for (const { s, shelves: list } of perSource)
    for (const sh of list) {
      if (shelfKind(sh)) continue;
      const k = sh.name.trim().toLowerCase();
      const e = extras.get(k) ?? { name: sh.name, lists: [] };
      e.lists.push(sh.items.map((entry) => ({ sourceId: s.id, entry })));
      extras.set(k, e);
    }
  set({ extra: [...extras.values()].map((e) => ({ name: e.name, items: mergeInterleaved(e.lists, namesOf, 20) })).filter((e) => e.items.length > 0) });

  // Recommended: each source's genre filter asked for the liked genres, ranked by the taste profile.
  const recommended = (async () => {
    // After the rows have painted: they are what the screen shows first.
    await Promise.allSettled([trending, latest, top]);
    const hits: TasteHit<Hit>[] = [];
    await Promise.allSettled(
      sources.slice(0, TASTE_SOURCES).map(async (s) => {
        const def = genreFilter(s);
        // Only filters that passed the live genre audit (an unchecked one may answer titles without the genre).
        if (!def?.verified) return;
        const queries = tasteQueries(def.options ?? [], { adult, max: 4 });
        const pages = await Promise.allSettled(queries.map((q) => track(fan.run(s.id, () => listOf(s.id, { [def.id]: genreValue(def, q.ids) }))).then((p) => ({ q, p }))));
        for (const r of pages) {
          if (r.status !== 'fulfilled') continue;
          for (const entry of r.value.p.items) {
            // A title whose list entry names its genres stays only if they include the queried ones.
            if (!listedWithGenres(entry.genres, r.value.q.names, true)) continue;
            const h = { sourceId: s.id, entry };
            hits.push({ item: h, key: keyOf(h), title: titlesOf(entry).filter(Boolean).join(' / '), weight: r.value.q.weight, genres: r.value.q.names, ...(entry.score !== undefined ? { score: entry.score } : {}), ...(entry.adult ? { adult: true } : {}) });
          }
        }
      }),
    );
    const list = tasteRank(hits, { skip, limit: 20, adult });
    set({ recommended: list });
    return list;
  })();

  const [t, , tp, rec] = await Promise.all([trending, latest, top, recommended]);
  // The hero: trending titles with wide art first, then picks, then top rated.
  const seen = new Deduper();
  const pool = [...t, ...rec, ...tp];
  const withArt = pool.filter((h) => h.entry.banner);
  set({ hero: mergeInterleaved([withArt, pool], namesOf, 5, seen), offline: calls > 0 && offlineFails === calls });
}

export function AnimeBrowseScreen(): VNode {
  const sources = animeEnabledSources.value;
  const installed = animeSources.value;
  const [home, setHome] = useState<Home>(LOADING);
  const [listError, setListError] = useState<UiError | null>(null);
  const [cw, setCw] = useState<Resume[] | null>(null);
  const [query, setQuery] = useState('');
  const [round, setRound] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  useAnimeReselect('browse', scroller);
  const lib = animeLibrary.value;
  const version = animeVersion.value;

  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().then(() => setListError(null), (e: unknown) => setListError(toUiError(e)));
    if (!animeLibrary.peek()) void loadAnimeLibrary().catch(() => undefined);
  }, []);

  // Continue Watching follows progress (reloads when something was watched).
  useEffect(() => {
    let live = true;
    void animeCall<AnimeHistoryEntry[]>('anime.history.list', { limit: 80 })
      .catch(() => [] as AnimeHistoryEntry[])
      .then((h) => live && setCw(resumeList(h, animeLibrary.peek() ?? [])));
    return () => {
      live = false;
    };
  }, [version, lib]);

  const sourceKey = (sources ?? []).map((s) => `${s.id}@${s.version}`).join(',');
  useEffect(() => {
    if (!sources) return;
    if (sources.length === 0) {
      setHome(DONE_EMPTY);
      return;
    }
    let live = true;
    setHome(LOADING);
    const entries = animeLibrary.peek() ?? [];
    const skip = new Set(entries.map((e) => dedupeKey(e.name, e.ids.anilist)));
    const fan = createFanout();
    const used = [...entries.map((e) => e.sourceId), ...(cw ?? []).map((r) => r.sourceId)];
    void loadHome(sources, skip, (patch) => live && setHome((h) => ({ ...h, ...withoutRemoved(patch) })), fan, used).catch(
      () => live && setHome((h) => ({ ...DONE_EMPTY, ...Object.fromEntries(Object.entries(h).filter(([, v]) => v !== null)) })),
    );
    return () => {
      live = false;
      fan.stop();
    };
  }, [sourceKey, round]);

  const refresh = async (): Promise<void> => {
    await loadAnimeSources().catch((e: unknown) => setListError(toUiError(e)));
    setRound((n) => n + 1);
  };

  const cwIds = useMemo(() => new Map((cw ?? []).map((r) => [ref(r.sourceId, r.key), r] as const)), [cw]);
  const slides: HeroSlide[] | null = home.hero
    ? home.hero.map((h) => {
        const r = cwIds.get(ref(h.sourceId, h.entry.key));
        return {
          id: ref(h.sourceId, h.entry.key),
          title: nameOf(h.entry.title, h.entry.key),
          art: animeImage(h.sourceId, h.entry.banner ?? h.entry.cover),
          kicker: r ? `Continue · Episode ${r.episode}` : 'Featured',
          meta: entryLine(h.entry),
          playLabel: r ? 'Resume' : 'Watch Now',
          onPlay: () => (r ? resume(r) : void playFirst(h)),
          onInfo: () => openSeries(h),
        };
      })
    : null;

  const loaded = home.hero !== null && home.recommended !== null && home.trending !== null && home.latest !== null && home.top !== null && home.extra !== null;
  const nothing = loaded && (cw?.length ?? 0) === 0 && [home.hero, home.recommended, home.trending, home.latest, home.top].every((l) => l?.length === 0) && home.extra?.length === 0;

  let body: VNode;
  if (!installed && listError) body = <ErrorState error={listError} onRetry={() => void refresh()} />;
  else if (!sources) body = <SkeletonGrid count={6} columns={3} />;
  else if ((installed?.length ?? 0) === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="tv" title="No Anime Yet" message="Anime shows up here once a source is set up in Settings › Anime." action={{ label: 'Open Anime Settings', onClick: () => pushV2({ name: 'settingsAnime' }) }} testId="anime-browse-empty" />
      </div>
    );
  else if (sources.length === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="tv" title="Every Source Is Off" message="Turn a source back on in Settings › Anime." action={{ label: 'Open Anime Settings', onClick: () => pushV2({ name: 'settingsAnime' }) }} testId="anime-browse-off" />
      </div>
    );
  else if (nothing)
    body = (
      <div class="dc-state">
        {home.offline ? (
          <ErrorState error={{ code: 'NETWORK', message: 'Anime needs a connection. Downloaded episodes still play.', retryable: true, offline: true }} onRetry={() => setRound((n) => n + 1)} />
        ) : (
          <EmptyState icon="tv" title="Nothing to Show Yet" message="Pull down to try again." testId="anime-browse-nothing" />
        )}
      </div>
    );
  else
    body = (
      <div data-testid="anime-discover">
        <DiscoverHero slides={slides} testId="anime-hero" />
        {cw && cw.length > 0 && <DiscoverRow title="Continue Watching" items={cw} wide testId="anime-row-continue" render={(r) => <ResumeTile key={ref(r.sourceId, r.key)} r={r} />} />}
        <DiscoverRow title="Recommended for You" items={home.recommended} testId="anime-row-recommended" note="Action fantasy, regression and leveling, academy and dark thrillers first; villainess and romance-only stories never show." render={(h) => <HitTile key={keyOf(h)} h={h} />} />
        <DiscoverRow title="Trending Now" items={home.trending} testId="anime-row-trending" render={(h) => <HitTile key={keyOf(h)} h={h} />} />
        <DiscoverRow title="New Episodes" items={home.latest} testId="anime-row-latest" render={(h) => <HitTile key={keyOf(h)} h={h} />} />
        <GenreChips genres={home.genres} onPick={(g) => pushV2({ name: 'anime', to: { screen: 'genre', genre: g } })} testId="anime-genres" />
        <DiscoverRow title="Top Rated" items={home.top} testId="anime-row-top" render={(h) => <HitTile key={keyOf(h)} h={h} />} />
        {(home.extra ?? []).map((e) => (
          <DiscoverRow key={e.name} title={e.name} items={e.items} testId="anime-row-extra" render={(h) => <HitTile key={keyOf(h)} h={h} />} />
        ))}
      </div>
    );

  return (
    <Screen
      title="Browse"
      large
      scrollRef={scroller}
      testId="screen-anime-browse"
      onRefresh={refresh}
      accessory={
        (installed?.length ?? 0) > 0 ? (
          <div class="an-acc">
            <SearchField value={query} onInput={setQuery} onSubmit={(v) => v.trim() && pushV2({ name: 'anime', to: { screen: 'search', query: v.trim() } })} placeholder="Search anime" testId="anime-search-input" />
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

// ---- one grid merged from every source: search results, a genre ----

interface Cursor {
  sourceId: string;
  next: string | null;
}

/**
 * Pages every enabled source in step: the first page of each, merged and de-duplicated, then the next page of each
 * source that has more when the end of the grid scrolls in. A source that fails is left out quietly; only when
 * every source fails does the grid show one error.
 */
function useMergedGrid(args: { key: string; request: (s: AnimeSourceInfo) => ((next: string) => Promise<AnimePage<AnimeEntry>>) | null }): { items: Hit[] | null; error: UiError | null; more: () => void; hasMore: boolean; loading: boolean; reload: () => void } {
  const sources = animeEnabledSources.value;
  const [items, setItems] = useState<Hit[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [loading, setLoading] = useState(false);
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [round, setRound] = useState(0);
  const seq = useRef(0);
  const seen = useRef(new Deduper());
  const busy = useRef(false);
  const sourceKey = (sources ?? []).map((s) => s.id).join(',');

  async function page(reset: boolean, from: Cursor[]): Promise<void> {
    if (busy.current && !reset) return;
    const n = ++seq.current;
    busy.current = true;
    setLoading(true);
    const active = (sources ?? []).map((s) => ({ s, req: args.request(s), at: from.find((c) => c.sourceId === s.id) })).filter((x) => x.req && (reset || (x.at && x.at.next !== null)));
    const res = await Promise.allSettled(active.map((x) => (x.req as (next: string) => Promise<AnimePage<AnimeEntry>>)(reset ? '' : (x.at?.next ?? ''))));
    if (n !== seq.current) return;
    const next: Cursor[] = reset ? [] : from.map((c) => ({ ...c }));
    const lists: Hit[][] = [];
    let failed = 0;
    let lastErr: unknown = null;
    res.forEach((r, i) => {
      const x = active[i];
      if (!x) return;
      let c = next.find((y) => y.sourceId === x.s.id);
      if (!c) {
        c = { sourceId: x.s.id, next: null };
        next.push(c);
      }
      if (r.status === 'fulfilled') {
        lists.push(r.value.items.map((entry) => ({ sourceId: x.s.id, entry })));
        c.next = r.value.hasNext && r.value.next ? r.value.next : null;
      } else {
        failed++;
        lastErr = r.reason;
        c.next = null;
      }
    });
    if (reset) seen.current = new Deduper();
    const merged = mergeInterleaved(lists, namesOf, Infinity, seen.current);
    setItems((old) => (reset || !old ? merged : [...old, ...merged]));
    setCursors(next);
    setError(active.length > 0 && failed === active.length && (reset || !items?.length) ? toUiError(lastErr) : null);
    busy.current = false;
    setLoading(false);
  }

  useEffect(() => {
    if (!sources) return;
    setItems(null);
    setError(null);
    void page(true, []);
  }, [args.key, sourceKey, round]);

  return {
    items,
    error,
    loading,
    hasMore: cursors.some((c) => c.next !== null),
    more: () => void page(false, cursors),
    reload: () => setRound((n) => n + 1),
  };
}

/** Titles still being counted beyond which the grid stops asking for more pages (they fill the screen anyway). */
const COUNTING_PAGE_LIMIT = 12;

/**
 * A merged grid with the episode-count filter its screen type keeps (count-filter.ts): titles whose count is known and
 * passes, and ones still being counted ("Counting…", counted in the background); the bar above it and its sheet.
 */
function MergedGrid(props: { grid: ReturnType<typeof useMergedGrid>; empty: VNode; testId: string; screen: CountScreen }): VNode {
  const { grid } = props;
  const [countOpen, setCountOpen] = useState(false);
  const view = useCountView(animeCounts, props.screen, grid.items, (h, age) => ({ count: animeCountOf(h.sourceId, h.entry, age), job: animeCountJob(h.sourceId, h.entry.key) }));
  const range = view.range;
  const version = animeCounts.version.value;
  const tiles = useMemo(
    () =>
      (view.items ?? []).map((h) => {
        const t = tileOf(h);
        // Under a range: a counted title's count in its line, "Counting…" until it's known.
        if (range && !(h.entry.counts?.sub ?? h.entry.episodes)) {
          const c = animeCountOf(h.sourceId, h.entry, maxAgeFor(range));
          t.sub = c !== undefined ? entryLine({ ...h.entry, episodes: c }) : [t.sub, 'Counting…'].filter(Boolean).join(' · ');
        }
        return { ...t, hit: h };
      }),
    [grid.items, range?.min, range?.max, version],
  );
  const clear = (): void => setCountFilter(props.screen, null);
  const paging = grid.hasMore && !grid.loading && (!range || view.counting < COUNTING_PAGE_LIMIT);
  const bar = (
    <>
      <CountBar view={view} unit="ep" onEdit={() => setCountOpen(true)} onClear={clear} testId="anime-count" />
      <CountFilterSheet open={countOpen} unit="ep" value={range} onApply={(r) => setCountFilter(props.screen, r)} onClose={() => setCountOpen(false)} testId="anime-count-sheet" />
    </>
  );
  if (!grid.items && grid.error) return <ErrorState error={grid.error} onRetry={grid.reload} />;
  if (!grid.items) return <SkeletonGrid count={9} columns={3} />;
  if (range && grid.items.length > 0 && tiles.length === 0) {
    // Everything loaded so far failed the range: keep paging, or say nothing passed.
    const want = rangeLabel(range, 'ep', true).replace(/^E/, 'e');
    return (
      <>
        {bar}
        {grid.hasMore || grid.loading ? (
          <MoreSentinel active={paging} onMore={grid.more}>
            <span data-testid="anime-count-looking" class="list-footnote">
              <Spinner size={22} /> Looking for anime with {want}…
            </span>
          </MoreSentinel>
        ) : (
          <EmptyState icon="number" title="No Anime Match" message={`Nothing here has ${want}.`} action={{ label: 'Clear Filter', onClick: clear }} testId="anime-count-empty" />
        )}
      </>
    );
  }
  if (grid.items.length === 0) {
    if (grid.error) return <ErrorState error={grid.error} onRetry={grid.reload} />;
    // Nothing kept yet but more pages (a genre grid drops titles without the genre): keep looking.
    if (grid.hasMore || grid.loading)
      return (
        <MoreSentinel active={grid.hasMore && !grid.loading} onMore={grid.more}>
          <Spinner size={22} />
        </MoreSentinel>
      );
    return props.empty;
  }
  return (
    <>
      {bar}
      <AnimeGrid
        items={tiles}
        testId={props.testId}
        libraryKey={(it) => it.id}
        onOpen={(it) => openSeries((it as (typeof tiles)[number]).hit)}
        footer={
          <MoreSentinel active={paging} onMore={grid.more}>
            {grid.loading ? <Spinner size={22} /> : grid.hasMore ? null : <span class="list-footnote">End of the list</span>}
          </MoreSentinel>
        }
      />
    </>
  );
}

/** Search every enabled source at once: one grid, merged and de-duplicated, best matches of each source first. */
export function AnimeSearchScreen(props: { query?: string }): VNode {
  const [query, setQuery] = useState(props.query ?? '');
  const [submitted, setSubmitted] = useState(props.query ?? '');
  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
  }, []);
  const grid = useMergedGrid({ key: submitted, request: (s) => (submitted ? (next) => listOf(s.id, {}, submitted, next) : null) });
  return (
    <Screen
      title="Search"
      back
      testId="screen-anime-search"
      accessory={
        <div class="an-acc">
          <SearchField value={query} onInput={setQuery} onSubmit={(v) => setSubmitted(v.trim())} placeholder="Search anime" autoFocus={!props.query} testId="anime-search-input" />
        </div>
      }
    >
      <DemoNote />
      {!submitted ? (
        <EmptyState icon="magnifyingglass" title="Search Anime" message="Shows, movies and specials, all in one place." />
      ) : (
        <MergedGrid grid={grid} screen="anime.search" testId="anime-search-grid" empty={<EmptyState icon="magnifyingglass" title="No Results" message={`Nothing for “${submitted}”. Try fewer words, or another spelling.`} testId="anime-search-empty" />} />
      )}
      <div class="list-bottom-pad" />
    </Screen>
  );
}

/** A genre's grid: every enabled source whose genre filter has it, merged. */
export function AnimeGenreScreen(props: { genre: string }): VNode {
  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
  }, []);
  const want = genreKey(props.genre);
  const grid = useMergedGrid({
    key: props.genre,
    request: (s) => {
      // Only sources whose genre filter has this exact genre (genre-match.ts); each title is kept only when its own
      // list genres name it, or (no genres in the list) when the filter passed the live genre audit.
      const def = genreFilter(s);
      const opt = want ? def?.options?.find((o) => genreKey(o.name) === want) : undefined;
      if (!def || !opt) return null;
      const verified = def.verified === true;
      return async (next) => {
        const p = await listOf(s.id, { [def.id]: genreValue(def, [opt.id]) }, undefined, next);
        return { ...p, items: p.items.filter((e) => listedWithGenres(e.genres, [props.genre], verified)) };
      };
    },
  });
  return (
    <Screen title={props.genre} back testId="screen-anime-genre">
      <DemoNote />
      <MergedGrid grid={grid} screen="anime.genre" testId="anime-genre-grid" empty={<EmptyState icon="tv" title="Nothing Here Yet" message={`No ${props.genre} anime right now.`} testId="anime-genre-empty" />} />
      <div class="list-bottom-pad" />
    </Screen>
  );
}
