/**
 * Manhwa › Browse, layout C (owner's pick, 2026-12-10; design docs/design/browse-groups/NOTES.md, mockups 09–13):
 * the group pills General · Romance · Manga · ERO 18+ sit pinned under the bar, and each group is ONE scroll: its
 * discovery home (hero, Continue Reading and Recommended for You on General only, Popular, Latest Updates, Top Rated (src/ui/recs), Genres)
 * flows straight into "Everything in <group>", an endless merged grid (useMergedGrid, discover.tsx). No toggle.
 *
 * - Header: the search field folds into a bar button as you scroll (tied to the scroll, like iOS); once the grid is
 *   reached a context bar ("Everything in General · Popular ▾ · filter") joins the pills and back-to-top takes the
 *   grid button's place. Pills and context bar hide on scroll-down and come back on scroll-up (transform/opacity
 *   only, browse-header.ts), so the grid gets the screen. The content's top inset never changes, so nothing shifts.
 * - Each group stays mounted once seen (hidden while another is picked): it keeps its home, its loaded grid pages and
 *   its scroll offset, so switching back is instant and lands where you were. Tapping the picked pill scrolls to top.
 * - The grid is virtualized (v1 VirtualList, rows of three fixed 2:3 tiles with a fixed text box): memory stays flat
 *   after thousands of tiles, covers lazy-load and fade in, nothing shifts. Rows' See All jumps to the grid with
 *   that sort.
 * - Swipe left/right on the pill bar (only while it fits without scrolling) picks the next group; the section's tab
 *   swipe (shell/tab-swipe.ts) never starts on pills, the hero or the rows (they claim the gesture).
 * - ERO only while Show 18+ Titles is on and an 18+ source is on (source-groups.ts browseGroups); a saved ERO falls
 *   back to General. Pull to refresh reloads the picked group.
 */
import './browse.css';
import '../shell/screen-props.ts'; // Screen's design-A props (largeTitle)
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { SearchField, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen, useScroller } from '@v1/ui/components/screen.tsx';
import { VirtualList } from '@v1/ui/components/virtual-list.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { DiscoverHero, DiscoverRow, type HeroSlide } from '../discover/home.tsx';
import { genreArtCards } from '../discover/genre-art.ts';
import { GenreCardRow } from '../discover/genre-browse.tsx';
import { createFanout } from '../discover/fanout.ts';
import { pushV2 } from '../shell/routes.tsx';
import { COLS, everythingNote, gridRowHeight, headerStep, pillSwipe, type HeaderState } from './browse-header.ts';
import { mangaBrowseGroup, setMangaBrowseGroup } from './browse-group.ts';
import { mangaTabOverrides } from './browse-tabs.ts';
import { MangaSourcesRow } from './sources-list.tsx';
import { MangaTopRow } from './recs-provider.tsx';
import { DemoNote, useMangaReselect } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, mangaCall, mangaEnabledSources, mangaLibrary, mangaSources, mangaVersion } from './data.ts';
import { DONE_EMPTY, GridTile, type Grid, type Home, idOf, listingFor, list, loadHome, LOADING, MangaTile, openTile, resume, resumeReading, ResumeTile, type Tile, useMergedGrid } from './discover.tsx';
import { mangaPrefs } from './prefs.ts';
import { CountBar } from '../discover/count-bar.tsx';
import { countFilters, rangeLabel, setCountFilter } from '../discover/count-filter.ts';
import { CountFilterSheet } from '../discover/count-sheet.tsx';
import type { CountView } from '../discover/count-ui.tsx';
import { COUNTING_PAGE_LIMIT, useTileCounts } from './count-controls.tsx';
import { browseGroups, effectiveGroup, GROUP_LABEL, sourcesForBrowse, type BrowseGroup } from './source-groups.ts';
import type { MangaHistoryEntry, MangaSource } from './types.ts';

type Sort = 'popular' | 'latest';
const SORT_LABEL: Record<Sort, string> = { popular: 'Popular', latest: 'Latest' };
const PILL_LABEL: Record<BrowseGroup, string> = { general: 'General', romance: 'Romance', manga: 'Manga', ero: 'ERO 18+' };
const PILL_A11Y: Record<BrowseGroup, string> = { general: 'General', romance: 'Romance', manga: 'Manga', ero: 'ERO, 18 plus' };


function reducedMotion(): boolean {
  return window.__TACHI_DEV__?.noAnimations === true || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function scrollTo(sc: HTMLElement, top: number): void {
  sc.scrollTo({ top: Math.max(0, top), behavior: reducedMotion() ? 'auto' : 'smooth' });
}

// ---- the pills ----

function GroupPills(props: { groups: readonly BrowseGroup[]; group: BrowseGroup; onPick: (g: BrowseGroup) => void }): VNode {
  const row = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const live = useRef(props);
  live.current = props;
  // Native passive listeners (Preact's onTouch* names don't bind where the engine has no touch support).
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    let start: { x: number; y: number } | null = null;
    const onStart = (e: TouchEvent): void => {
      const t = e.touches[0];
      start = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
    };
    const onEnd = (e: TouchEvent): void => {
      const s = start;
      const t = e.changedTouches[0];
      const r = row.current;
      start = null;
      if (!s || !t || !r) return;
      const { groups, group, onPick } = live.current;
      const next = pillSwipe(groups, group, t.clientX - s.x, t.clientY - s.y, r.scrollWidth > r.clientWidth + 1);
      if (next) onPick(next);
    };
    const onCancel = (): void => {
      start = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onCancel, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onCancel);
    };
  }, []);
  return (
    // data-noswipe: the section's tab swipe never starts here; a sideways swipe on the bar picks the next group.
    <div class="mg-pills" data-noswipe ref={bar}>
      <div class="mg-pill-row hscroll" ref={row} role="tablist" aria-label="Browse groups" data-testid="manga-browse-groups" data-group={props.group}>
        {props.groups.map((g) => (
          <button
            type="button"
            key={g}
            role="tab"
            aria-selected={g === props.group}
            aria-label={PILL_A11Y[g]}
            class={`chip pressable mg-pill${g === props.group ? ' is-selected' : ''}`}
            onClick={() => props.onPick(g)}
            data-group={g}
            data-testid="manga-browse-pill"
          >
            {g === 'ero' ? (
              <>
                ERO <span class="pill-18">18+</span>
              </>
            ) : (
              PILL_LABEL[g]
            )}
          </button>
        ))}
      </div>
    </div>
  );
}

// ---- the endless grid ----

/**
 * The group's endless grid: virtualized rows of three, more pages as the end nears, each part's own state. `view`: the
 * chapter-count filter (its tiles shown: known passes and ones still being counted; more pages wait while many are).
 */
function EverythingGrid(props: { grid: Grid; view: CountView<Tile>; active: boolean; label: string; onClearCount: () => void }): VNode {
  const { grid, view } = props;
  const range = view.range;
  const scroller = useScroller();
  const [width, setWidth] = useState(() => scroller.current?.clientWidth || 440);
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc || !props.active) return;
    const set = (): void => {
      if (sc.clientWidth > 0) setWidth(sc.clientWidth);
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(sc);
    return () => ro.disconnect();
  }, [props.active]);

  const sentinel = useRef<HTMLDivElement>(null);
  const more = useRef(grid.more);
  more.current = grid.more;
  const tiles = view.items;
  const paging = props.active && grid.hasMore && !grid.loading && (!range || view.counting < COUNTING_PAGE_LIMIT);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !paging) return;
    // About two screens ahead, inside the screen's own scroller.
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && more.current(), { root: scroller.current, rootMargin: '0px 0px 1600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [paging, tiles?.length, grid.tiles?.length]);

  if (!tiles && grid.error) return <ErrorState error={grid.error} onRetry={grid.reload} compact />;
  if (!tiles || (tiles.length === 0 && grid.loading && !grid.tiles?.length)) return <SkeletonGrid count={9} columns={3} />;
  if (tiles.length === 0 && range && grid.tiles?.length) {
    // Everything loaded so far failed the range: keep paging, or say nothing passed.
    const want = rangeLabel(range, 'ch', true).replace(/^E/, 'e');
    return grid.loading || grid.hasMore ? (
      <div ref={sentinel} class="mg-more" data-testid="manga-count-looking">
        <Spinner />
        <span class="list-footnote">Looking for series with {want}…</span>
      </div>
    ) : (
      <EmptyState icon="number" title="No Series Match" message={`Nothing in ${props.label} has ${want}.`} action={{ label: 'Clear Filter', onClick: props.onClearCount }} testId="manga-count-empty" />
    );
  }
  if (tiles.length === 0)
    return grid.error ? (
      <ErrorState error={grid.error} onRetry={grid.reload} compact />
    ) : (
      <EmptyState icon="book" title="Nothing Here Yet" message={`No series in ${props.label} right now. Pull down to try again.`} testId="manga-everything-empty" />
    );
  const rows = Math.ceil(tiles.length / COLS);
  const rowH = gridRowHeight(width);
  const row = (i: number): VNode => (
    <div class="novel-grid is-comfortable mg-vrow" style={{ '--cols': String(COLS) }}>
      {tiles.slice(i * COLS, i * COLS + COLS).map((g: Tile) => (
        <GridTile key={g.key} g={g} {...(range ? { counting: true } : {})} />
      ))}
    </div>
  );
  return (
    <>
      <div class="mg-vgrid-wrap" data-testid="manga-everything-grid" data-tiles={tiles.length}>
        {props.active ? <VirtualList count={rows} rowHeight={rowH} overscan={4} renderRow={row} rowKey={(i) => i} class="mg-vgrid" /> : <div style={{ height: `${rows * rowH}px` }} />}
      </div>
      <div ref={sentinel} class="mg-more" data-testid="manga-everything-more">
        {grid.loading ? <Spinner /> : grid.hasMore ? null : <span class="list-footnote">End of the list</span>}
      </div>
    </>
  );
}

// ---- one group: its home, then everything ----

interface FeedProps {
  group: BrowseGroup;
  active: boolean;
  sources: MangaSource[];
  adult: boolean;
  round: number;
  cr: MangaHistoryEntry[] | null;
  sort: Sort;
  onSort: () => void;
  onSeeAll: (sort: Sort) => void;
  onGenres: (genres: readonly string[]) => void;
  /** Opens the chapter-count sheet (one for the screen, also opened from the context bar). */
  onCount: () => void;
}

function GroupFeed(props: FeedProps): VNode {
  const { group, sources, adult, round } = props;
  const general = group === 'general';
  const [home, setHome] = useState<Home>(LOADING);
  const sourceKey = sources.map((s) => `${s.id}@${s.version ?? ''}`).join(',');
  useEffect(() => {
    if (sources.length === 0) {
      setHome(DONE_EMPTY);
      return;
    }
    let live = true;
    setHome(LOADING);
    const entries = mangaLibrary.peek()?.entries ?? [];
    const fan = createFanout();
    const used = [...entries.map((e) => e.sourceId), ...(props.cr ?? []).map((h) => h.sourceId)];
    void loadHome(sources, entries, (patch) => live && setHome((h) => ({ ...h, ...patch })), adult, fan, used, general).catch(() => live && setHome(DONE_EMPTY));
    return () => {
      live = false;
      fan.stop();
    };
  }, [sourceKey, round, adult]);

  const sort = props.sort;
  const grid = useMergedGrid(
    `${group}|${sort}|${round}`,
    (s) => {
      const listing = listingFor(s, sort);
      return listing ? (page) => list(s.id, { listing }, page) : null;
    },
    'genre',
    { group },
  );

  const view = useTileCounts('manga.browse', grid.tiles);
  const genres = home.genres;
  useEffect(() => {
    if (props.active && genres) props.onGenres(genres);
  }, [props.active, genres]);

  const cr = general ? props.cr : [];
  const reading = useMemo(() => new Map((cr ?? []).map((h) => [idOf(h), h] as const)), [cr]);
  const kicker = general ? 'Featured' : group === 'ero' ? '18+ · Featured' : `Featured in ${GROUP_LABEL[group]}`;
  const slides: HeroSlide[] | null = home.hero
    ? home.hero.map((g) => {
        const m = g.shown;
        const r = g.items.map((x) => reading.get(idOf(x))).find(Boolean);
        return {
          id: g.key,
          title: m.title,
          art: m.cover,
          kicker: r ? `Continue · ${r.chapterTitle}` : kicker,
          ...(m.author ? { meta: m.author } : {}),
          playLabel: r ? 'Continue' : 'Read Now',
          onPlay: () => (r ? resume(r) : openTile(g)),
          onInfo: () => openTile(g),
        };
      })
    : null;

  // Genre cards: covers of the rows' titles whose own genres name the genre, else titles seen with it (genre-art.ts).
  const genreCards = useMemo(
    () =>
      home.genres &&
      genreArtCards(
        'manga',
        home.genres.slice(0, 24),
        { pool: [home.recommended, home.popular, home.latest].flatMap((r) => r ?? []).map((t) => ({ id: idOf(t.shown), cover: t.shown.cover, genres: t.shown.tags })) },
      ),
    [home.genres, home.recommended, home.popular, home.latest],
  );
  const loaded = home.hero !== null && home.recommended !== null && home.popular !== null && home.latest !== null;
  const homeEmpty = loaded && (cr?.length ?? 0) === 0 && [home.hero, home.recommended, home.popular, home.latest].every((l) => l?.length === 0);
  const gridEmpty = grid.tiles !== null && grid.tiles.length === 0 && !grid.loading;
  // The sources filling the grid now (group, sort, count filter), not every source of the group (browse-header.ts).
  const note = everythingNote(view.items, grid.sources.length, grid.loading);
  const label = GROUP_LABEL[group];

  let body: VNode;
  if (homeEmpty && gridEmpty)
    // Nothing anywhere: one quiet state for the whole group (offline, or nothing yet).
    body = (
      <div class="dc-state">
        {home.offline || grid.error?.offline ? (
          <ErrorState error={{ code: 'NETWORK', message: 'Browsing needs a connection. Downloaded chapters still open.', retryable: true, offline: true }} onRetry={grid.reload} />
        ) : (
          <EmptyState icon="book" title="Nothing to Show Yet" message="Pull down to try again." testId="manga-browse-nothing" />
        )}
      </div>
    );
  else
    body = (
      <>
        {/* A home no source could fill is left out: the grid below still has series. */}
        {!homeEmpty && (
          <div data-testid="manga-discover">
            <DiscoverHero slides={slides} testId="manga-hero" />
            {cr && cr.length > 0 && <DiscoverRow title="Continue Reading" items={cr} testId="manga-row-continue" render={(h) => <ResumeTile key={idOf(h)} h={h} />} />}
            {general && <DiscoverRow title="Recommended for You" items={home.recommended} testId="manga-row-recommended" note="Action fantasy, regression, academy and dark thrillers first." render={(g) => <MangaTile key={g.key} g={g} />} />}
            <DiscoverRow title={general ? 'Popular' : `Popular in ${label}`} items={home.popular} testId="manga-row-popular" onMore={() => props.onSeeAll('popular')} render={(g) => <MangaTile key={g.key} g={g} />} />
            <DiscoverRow title="Latest Updates" items={home.latest} testId="manga-row-latest" onMore={() => props.onSeeAll('latest')} render={(g) => <MangaTile key={g.key} g={g} />} />
            <MangaTopRow group={group} />
            <GenreCardRow genres={genreCards} onPick={(g) => pushV2({ name: 'mangaGenre', genre: g })} testId="manga-genres" />
          </div>
        )}
        {/* Like ERO › Home: this tab's sources as cards (tap = that source on its own), See All = every source. */}
        <MangaSourcesRow title={general ? 'Sources' : `Sources in ${label}`} sources={sources} />
        <section class="mg-everything" data-everything data-testid="manga-everything" aria-label={`Everything in ${label}`}>
          <div class="dc-row-head">
            <h2 class="dc-row-title">Everything in {label}</h2>
            <SortButton sort={sort} onClick={props.onSort} testId="manga-everything-sort" />
          </div>
          {note && (
            <p class="dc-row-note" data-testid="manga-everything-note">
              {note}
            </p>
          )}
          <CountBar view={view} unit="ch" onEdit={props.onCount} onClear={() => setCountFilter('manga.browse', null)} testId="manga-count" />
          <div class="mg-grid-anchor" />
          <EverythingGrid grid={grid} view={view} active={props.active} label={label} onClearCount={() => setCountFilter('manga.browse', null)} />
        </section>
      </>
    );

  return (
    <div class={`mg-feed${props.active ? ' is-active' : ''}`} data-testid="manga-feed" data-group={group} aria-hidden={!props.active}>
      {group === 'ero' && (
        <p class="mg-adult-note" data-testid="manga-ero-note">
          <Icon name="lock.fill" size={13} />
          18+ sources only · Show 18+ Titles is on in Settings › Manhwa
        </p>
      )}
      {body}
    </div>
  );
}

function SortButton(props: { sort: Sort; onClick: () => void; testId: string }): VNode {
  return (
    <button type="button" class="mg-sort tap tap-dim" onClick={props.onClick} aria-label={`Sort: ${SORT_LABEL[props.sort]}`} data-testid={props.testId} data-sort={props.sort}>
      {SORT_LABEL[props.sort]}
      <Icon name="chevron.down" size={13} />
    </button>
  );
}

// ---- the screen ----

export function MangaBrowseScreen(): VNode {
  const visible = mangaEnabledSources.value;
  const installed = mangaSources.value;
  // Settings › Manhwa › Browse Tabs: the owner's changes to which sources feed which tab.
  const tabs = mangaTabOverrides.value;
  const groups = browseGroups(visible ?? [], tabs);
  const group = effectiveGroup(mangaBrowseGroup.value, visible ?? [], tabs);
  const adult = mangaPrefs.value.adult;
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('browse', scroller);
  const version = mangaVersion.value;
  const [listError, setListError] = useState<UiError | null>(null);
  const [cr, setCr] = useState<MangaHistoryEntry[] | null>(null);
  const [query, setQuery] = useState('');
  const [rounds, setRounds] = useState<Partial<Record<BrowseGroup, number>>>({});
  const [sorts, setSorts] = useState<Partial<Record<BrowseGroup, Sort>>>({});
  const [bar, setBar] = useState<HeaderState>({ folded: false, grid: false });
  const [countOpen, setCountOpen] = useState(false);
  const countRange = countFilters.value['manga.browse'] ?? null;
  const genresOf = useRef<readonly string[]>([]);
  const [visited, setVisited] = useState<BrowseGroup[]>([]);
  const positions = useRef(new Map<BrowseGroup, number>());
  const header = useRef<{ reset: () => void; hold: (ms: number) => void }>({ reset: () => undefined, hold: () => undefined });
  const hasAcc = (installed?.length ?? 0) > 0;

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

  // Groups seen so far stay mounted (their home, grid pages and scroll kept); one that left (ERO with 18+ off) goes.
  const feeds = (visited.includes(group) ? visited : [...visited, group]).filter((g) => groups.includes(g));
  useEffect(() => {
    if (feeds.length !== visited.length || feeds.some((g, i) => visited[i] !== g)) setVisited(feeds);
  });

  // The picked group changed (a pill, a swipe on the bar, or a fallback): back to where that group was.
  const shown = useRef<BrowseGroup>(group);
  useLayoutEffect(() => {
    if (shown.current === group) return;
    shown.current = group;
    const sc = scroller.current;
    if (!sc) return;
    sc.scrollTop = positions.current.get(group) ?? 0;
    header.current.reset();
  }, [group]);

  const pick = (g: BrowseGroup): void => {
    const sc = scroller.current;
    if (g === group) {
      if (sc) scrollTo(sc, 0);
      return;
    }
    if (sc) positions.current.set(group, sc.scrollTop);
    setMangaBrowseGroup(g);
  };

  // The header: search folds with the scroll, pills + context bar hide going down and return going up.
  useLayoutEffect(() => {
    const sc = scroller.current;
    const screen = sc?.closest<HTMLElement>('.screen');
    if (!sc || !screen || !hasAcc) return;
    const q = <T extends HTMLElement>(sel: string): T | null => screen.querySelector<T>(sel);
    let m = { search: 0, pills: 0, acc: 0 };
    let st: HeaderState & { hidden: boolean; last: number; travel: number; fold: number } = { folded: false, grid: false, hidden: false, last: sc.scrollTop, travel: 0, fold: -1 };
    let holdUntil = 0;
    let raf = 0;
    const measure = (): void => {
      m = { search: q('.mg-c-search')?.offsetHeight ?? 0, pills: q('.mg-pills')?.offsetHeight ?? 0, acc: q('.navbar-accessory')?.offsetHeight ?? 0 };
    };
    const update = (): void => {
      raf = 0;
      // Reads first (layout), then writes (custom properties driving transforms).
      const top = sc.scrollTop;
      const rowBottom = q('.navbar-row')?.getBoundingClientRect().bottom ?? 0;
      const anchor = sc.querySelector<HTMLElement>('.mg-feed.is-active [data-everything]');
      const anchorTop = anchor ? anchor.getBoundingClientRect().top : Infinity;
      const next = headerStep(st, { top, searchH: m.search, line: rowBottom + m.pills, anchorTop, hold: performance.now() < holdUntil });
      if (next.fold !== st.fold) {
        screen.style.setProperty('--mg-fold', `${next.fold}px`);
        screen.style.setProperty('--mg-fold-p', m.search > 0 ? (next.fold / m.search).toFixed(3) : '0');
      }
      if (next.hidden !== st.hidden) {
        if (next.hidden) screen.setAttribute('data-bar', 'hidden');
        else screen.removeAttribute('data-bar');
      }
      if (next.grid !== st.grid) {
        if (next.grid) screen.setAttribute('data-grid', '');
        else screen.removeAttribute('data-grid');
      }
      if (next.folded !== st.folded || next.grid !== st.grid) setBar({ folded: next.folded, grid: next.grid });
      st = next;
    };
    const onScroll = (): void => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    header.current = {
      reset: () => {
        st = { ...st, last: sc.scrollTop, travel: 0, hidden: false };
        screen.removeAttribute('data-bar');
        onScroll();
      },
      hold: (ms) => {
        holdUntil = performance.now() + ms;
      },
    };
    // Hidden: the bar's bottom edge moves up to the title row (pills and their padding; the context bar below it
    // goes along and fades).
    const setHide = (): void => screen.style.setProperty('--mg-hide', `${Math.max(0, m.acc - m.search)}px`);
    measure();
    setHide();
    const ro = new ResizeObserver(() => {
      measure();
      setHide();
      onScroll();
    });
    for (const sel of ['.mg-c-search', '.mg-pills', '.navbar-accessory']) {
      const el = q(sel);
      if (el) ro.observe(el);
    }
    sc.addEventListener('scroll', onScroll, { passive: true });
    update();
    return () => {
      sc.removeEventListener('scroll', onScroll);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [hasAcc]);

  /** Scrolls the picked group to its grid (the first row right under the context bar). */
  const jumpToGrid = (): void => {
    const sc = scroller.current;
    const screen = sc?.closest<HTMLElement>('.screen');
    const vg = sc?.querySelector<HTMLElement>('.mg-feed.is-active .mg-grid-anchor');
    if (!sc || !screen || !vg) return;
    const rowBottom = screen.querySelector('.navbar-row')?.getBoundingClientRect().bottom ?? 0;
    const pills = screen.querySelector<HTMLElement>('.mg-pills')?.offsetHeight ?? 0;
    const ctx = screen.querySelector<HTMLElement>('.mg-ctx')?.offsetHeight ?? 0;
    const scTop = sc.getBoundingClientRect().top;
    const target = vg.getBoundingClientRect().top - scTop + sc.scrollTop - (rowBottom - scTop + pills + ctx) - 4;
    header.current.hold(900);
    scrollTo(sc, target);
  };

  const sortOf = (g: BrowseGroup): Sort => sorts[g] ?? 'popular';
  const setSort = (s: Sort): void => setSorts((x) => ({ ...x, [group]: s }));
  const chooseSort = async (): Promise<void> => {
    const opts: Sort[] = ['popular', 'latest'];
    const i = await actionSheet({ title: `Sort Everything in ${GROUP_LABEL[group]}`, actions: opts.map((s) => ({ title: SORT_LABEL[s] })) });
    const s = opts[i];
    if (s) setSort(s);
  };
  const chooseGenre = async (): Promise<void> => {
    const list = genresOf.current.slice(0, 16);
    if (list.length === 0) return;
    const i = await actionSheet({ title: 'Browse a Genre', message: `Every ${GROUP_LABEL[group]} source with it, merged.`, actions: list.map((g) => ({ title: g })) });
    const g = list[i];
    if (g) pushV2({ name: 'mangaGenre', genre: g });
  };

  const refresh = async (): Promise<void> => {
    await loadMangaSources().then(
      () => setListError(null),
      (e: unknown) => setListError(toUiError(e)),
    );
    setRounds((r) => ({ ...r, [group]: (r[group] ?? 0) + 1 }));
  };

  let body: VNode;
  if (!installed && listError) body = <ErrorState error={listError} onRetry={() => void refresh()} />;
  else if (!visible) body = <SkeletonGrid count={6} columns={3} />;
  else if ((installed?.length ?? 0) === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="book" title="No Manhwa Yet" message="Series show up here once a source is set up in Settings › Manhwa." action={{ label: 'Open Manhwa Settings', onClick: () => pushV2({ name: 'settingsManga' }) }} testId="manga-no-sources" />
      </div>
    );
  else if (visible.length === 0)
    body = (
      <div class="dc-state">
        <EmptyState icon="book" title="Every Source Is Off" message="Turn a source back on in Settings › Manhwa." action={{ label: 'Open Manhwa Settings', onClick: () => pushV2({ name: 'settingsManga' }) }} testId="manga-browse-off" />
      </div>
    );
  else
    body = (
      <>
        {feeds.map((g) => {
          const srcs = sourcesForBrowse(visible, g, false, tabs);
          return srcs.length === 0 ? (
            <div key={g} class={`mg-feed${g === group ? ' is-active' : ''}`} data-testid="manga-feed" data-group={g}>
              <div class="dc-state">
                {/* Every source of this tab is out (Settings › Manhwa › Browse Tabs) or off: its settings say which feed it. */}
                <EmptyState icon="book" title={`No Sources in ${GROUP_LABEL[g]}`} message={`Every source is out of the ${GROUP_LABEL[g]} tab or turned off. Choose which sources feed it, or pick another tab above.`} action={{ label: `Choose ${GROUP_LABEL[g]} Sources`, onClick: () => pushV2({ name: 'mangaBrowseTab', tab: g }) }} testId="manga-browse-group-empty" />
              </div>
            </div>
          ) : (
            <GroupFeed
              key={g}
              group={g}
              active={g === group}
              sources={srcs}
              adult={adult}
              round={rounds[g] ?? 0}
              cr={cr}
              sort={sortOf(g)}
              onSort={() => void chooseSort()}
              onSeeAll={(s) => {
                setSort(s);
                // After the new sort's first rows render (or its skeleton), so the jump lands on them.
                requestAnimationFrame(() => requestAnimationFrame(jumpToGrid));
              }}
              onGenres={(list) => (genresOf.current = list)}
              onCount={() => setCountOpen(true)}
            />
          );
        })}
      </>
    );

  const label = GROUP_LABEL[group];
  const right = hasAcc ? (
    <>
      {bar.grid ? (
        <button type="button" class="bar-btn tap tap-dim" aria-label="Back to top" onClick={() => scroller.current && scrollTo(scroller.current, 0)} data-testid="manga-browse-top">
          <Icon name="arrow.up.circle" size={24} />
        </button>
      ) : (
        <button type="button" class="bar-btn tap tap-dim" aria-label={`Everything in ${label}`} onClick={jumpToGrid} data-testid="manga-browse-jump">
          <Icon name="square.grid.2x2.fill" size={20} />
        </button>
      )}
      {bar.folded && (
        <button type="button" class="bar-btn tap tap-dim" aria-label="Search manhwa" onClick={() => pushV2({ name: 'mangaSearch' })} data-testid="manga-browse-search">
          <Icon name="magnifyingglass" size={20} />
        </button>
      )}
    </>
  ) : undefined;

  return (
    <Screen
      title="Browse"
      large
      scrollRef={scroller}
      onRefresh={refresh}
      testId="screen-manga-browse"
      class="mg-c"
      largeTitle={hasAcc ? false : undefined}
      right={right}
      accessory={
        hasAcc ? (
          <div class="mg-c-acc">
            <div class="mg-browse-acc mg-c-search" aria-hidden={bar.folded}>
              {/* Design A: the large title folds away with the search field (--mg-fold covers both). */}
              <div class="lt-block">
                <h1 class="lt-title" aria-hidden="true">
                  Browse
                </h1>
              </div>
              <SearchField value={query} onInput={setQuery} onSubmit={(v) => v.trim() && pushV2({ name: 'mangaSearch', query: v.trim() })} placeholder="Search manhwa" testId="manga-global-search-field" />
            </div>
            {groups.length > 1 ? <GroupPills groups={groups} group={group} onPick={pick} /> : <div class="mg-pills is-empty" />}
            <div class="mg-ctx" aria-hidden={!bar.grid} data-testid="manga-browse-context">
              <span class="mg-ctx-t ellipsis">Everything in {label}</span>
              <SortButton sort={sortOf(group)} onClick={() => void chooseSort()} testId="manga-context-sort" />
              <button type="button" class={`mg-sort tap tap-dim mg-ctx-count${countRange ? ' is-on' : ''}`} onClick={() => setCountOpen(true)} aria-label={countRange ? `Chapters: ${rangeLabel(countRange, 'ch', true)}. Change` : 'Filter by chapter count'} data-testid="manga-context-count">
                <Icon name="number" size={13} />
                {countRange ? rangeLabel(countRange, 'ch') : null}
              </button>
              <button type="button" class="bar-btn tap tap-dim mg-ctx-f" aria-label="Browse a genre" onClick={() => void chooseGenre()} data-testid="manga-context-filter">
                <Icon name="line.3.horizontal.decrease" size={20} />
              </button>
            </div>
          </div>
        ) : undefined
      }
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
      <CountFilterSheet open={countOpen} unit="ch" value={countRange} onApply={(r) => setCountFilter('manga.browse', r)} onClose={() => setCountOpen(false)} testId="manga-count-sheet" />
    </Screen>
  );
}
