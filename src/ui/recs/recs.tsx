/**
 * Top Rated and More Like This (personal flavor; this script is ui-recs.js, loaded by lazy.tsx):
 *  - TopRow: a Browse row of the metadata service's ranked list (Web Novels: AniList novels; Manhwa: Korean by default),
 *    header → See All;
 *  - TopRatedScreen: See All, a ranked grid (rank, score, the source line) with Origin, Status and Genre filters,
 *    the next page as you near the end;
 *  - MoreLikeThis: a series page's row: what readers of it also liked (AniList recommendations of the same series,
 *    checked by the series matcher), then top-rated titles with its tags (or its genres) to fill it.
 * Every tile is matched to the owner's sources (match.ts): his library first ("In library"), then his sources, a few
 * searches at a time, filling in as they answer; titles he has read are dimmed ("Read · …"). A tap opens the best
 * match (library copy first), or, found nowhere, the section's search of every source for the title: never a guess.
 * Rows and More Like This start loading (and matching) only as they come within about a screen.
 * States: skeletons while loading, an empty line, the error (offline worded as such) with Retry.
 */
import './recs.css';
import type { ComponentChildren, VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen, useScroller } from '@v1/ui/components/screen.tsx';
import type { MetaKind, MetaMatch, MetaOrigin, MetaPage, MetaTitle, MetaTopArgs } from '../../core/meta/contract.ts';
import { callCore } from '../capacitor-client.ts';
import { findListing, Matcher, type MatchState, scoreLabel, sourceLine } from './match.ts';
import { ROW_ITEMS, similarTo, type Similar } from './similar.ts';
import type { Listing, RecsProvider } from './types.ts';

/** Starts loading this far below the screen. */
const NEAR = '900px';

type Filters = Pick<MetaTopArgs, 'origin' | 'status' | 'genre'>;

export const ORIGIN_LABEL: Record<MetaKind, Record<MetaOrigin, string>> = {
  manga: { KR: 'Korean (Manhwa)', CN: 'Chinese (Manhua)', JP: 'Japanese (Manga)' },
  novel: { KR: 'Korean', CN: 'Chinese', JP: 'Japanese' },
};

const top = (args: MetaTopArgs): Promise<MetaPage> => callCore<MetaPage>('meta.top', args);

// ---------- matching, shared per section and set of sources ----------

const matchers = new Map<MetaKind, Matcher>();
const store = {
  get: (k: string): string | null => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string): void => localStorage.setItem(k, v),
};

function useMatcher(p: RecsProvider): Matcher {
  const sources = p.sources();
  const key = sources.map((s) => s.id).join(',');
  return useMemo(() => {
    const old = matchers.get(p.kind);
    if (old && old.sourcesKey === key) return old;
    old?.stop();
    const m = new Matcher({ kind: p.kind, sources, search: (id, q) => p.search(id, q), now: () => Date.now(), store });
    matchers.set(p.kind, m);
    return m;
  }, [p.kind, key]);
}

function useMatchState(matcher: Matcher, m: MetaTitle, on: boolean): MatchState | undefined {
  const [, tick] = useState(0);
  useEffect(() => matcher.subscribe(() => tick((n) => n + 1)), [matcher]);
  useEffect(() => {
    if (on) matcher.want(m);
  }, [matcher, m.id, on]);
  return matcher.get(m);
}

/** Whether `ref` is within about a screen of the scroller's view (stays true once it was). */
function useNear(): [{ current: HTMLDivElement | null }, boolean] {
  const ref = useRef<HTMLDivElement>(null);
  const scroller = useScroller();
  const [near, setNear] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setNear(true), { root: scroller.current, rootMargin: `${NEAR} 0px ${NEAR} 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, [near]);
  return [ref, near];
}

/** The owner's read series (history + library progress), loaded once per screen. */
function useReads(p: RecsProvider): readonly Listing[] {
  const [reads, setReads] = useState<readonly Listing[]>([]);
  useEffect(() => {
    let live = true;
    void p.reads().then((r) => live && setReads(r), () => undefined);
    return () => {
      live = false;
    };
  }, [p]);
  return reads;
}

interface TileCtx {
  provider: RecsProvider;
  matcher: Matcher;
  library: readonly Listing[];
  reads: readonly Listing[];
  /** Matching may start (the row is near the screen). */
  on: boolean;
}

function useTileCtx(provider: RecsProvider, on: boolean): TileCtx {
  const matcher = useMatcher(provider);
  const library = provider.library();
  const reads = useReads(provider);
  return { provider, matcher, library, reads, on };
}

// ---------- the tile ----------

function RecTile(props: { m: MetaTitle; ctx: TileCtx; rank?: number; grid?: boolean }): VNode {
  const { m, ctx } = props;
  const kind = ctx.provider.kind;
  const inLib = useMemo(() => findListing(kind, m, ctx.library), [m, ctx.library]);
  const read = useMemo(() => findListing(kind, m, ctx.reads) !== null, [m, ctx.reads]);
  const state = useMatchState(ctx.matcher, m, ctx.on && !inLib);
  const best = inLib ?? state?.hits[0] ?? null;
  const names = new Map<string, string>();
  for (const l of [inLib, ...(state?.hits ?? [])]) if (l) names.set(l.sourceId, ctx.provider.sourceName(l.sourceId));
  const line = sourceLine({ inLibrary: inLib, state, names, read });
  const score = scoreLabel(m.score);
  const status = inLib ? 'library' : state?.hits.length ? 'found' : (state?.status ?? 'waiting');
  const label = [props.rank ? `Number ${props.rank}` : '', m.title, score ? `score ${score} of 10` : '', inLib ? 'in library' : '', line].filter(Boolean).join(', ');
  const open = (): void => (best ? ctx.provider.open(best) : ctx.provider.searchAll(m.title));
  const cover = (
    <span class="grid-cover-wrap">
      {/* AniList's cover; without one, the matched source's (Web Novels covers may need the source's own download). */}
      <Cover src={m.cover ?? best?.cover} pluginId={!m.cover && best?.cover && kind === 'novel' ? best.sourceId : undefined} title={m.title} />
      {inLib && (
        <span class="badges">
          <span class="badge badge-library">In library</span>
        </span>
      )}
      {score && (
        <span class="rc-score tabular" data-testid="recs-score" aria-hidden="true">
          <Icon name="star.fill" size={10} />
          {score}
        </span>
      )}
      {props.rank !== undefined && (
        <span class="rc-rank tabular" data-testid="recs-rank" aria-hidden="true">
          {props.rank}
        </span>
      )}
    </span>
  );
  const common = { onClick: open, 'aria-label': label, 'data-testid': 'recs-tile', 'data-id': m.id, 'data-match': status, 'data-title': m.title } as const;
  const cls = `${inLib ? ' is-in-library' : ''}${read ? ' rc-is-read' : ''}`;
  if (props.grid)
    return (
      <div class={`grid-item${cls}`}>
        <button type="button" class="grid-hit tap tap-scale" {...common}>
          {cover}
          <span class="grid-text">
            <span class="grid-title clamp-2">{m.title}</span>
            <span class="grid-subtitle ellipsis rc-src" data-testid="recs-source">
              {line}
            </span>
          </span>
        </button>
      </div>
    );
  return (
    <button type="button" class={`gs-item tap tap-scale${cls}`} {...common}>
      {cover}
      <span class="gs-name clamp-2">{m.title}</span>
      <span class="dc-tile-sub ellipsis rc-src" data-testid="recs-source">
        {line}
      </span>
    </button>
  );
}

// ---------- a row in its own states ----------

/**
 * A titled horizontal row (the discovery home's look: discover/home.tsx's DiscoverRow, whose script the recs script
 * can't import; its CSS is in the main bundle): skeleton tiles while `items` is null, the header taps to See All.
 */
function RecRow(props: { title: string; items: readonly MetaTitle[] | null; render: (m: MetaTitle, i: number) => VNode; testId: string; onMore?: () => void; note?: string }): VNode {
  return (
    <section class="dc-row" data-testid={props.testId} aria-busy={props.items ? undefined : 'true'}>
      <div class="dc-row-head">
        {props.onMore && props.items ? (
          <h2 class="dc-row-title">
            <button type="button" class="dc-row-more tap tap-dim" onClick={props.onMore} aria-label={`${props.title}, See All`} data-testid={`${props.testId}-more`}>
              {props.title}
              <Icon name="chevron.right" size={18} class="dc-row-chev" />
            </button>
          </h2>
        ) : (
          <h2 class="dc-row-title">{props.title}</h2>
        )}
      </div>
      {props.note && <p class="dc-row-note">{props.note}</p>}
      <div class="dc-hrow hscroll" data-noswipe>
        {props.items
          ? props.items.map((m, i) => props.render(m, i))
          : Array.from({ length: 4 }, (_, i) => (
              <span class="dc-skel-tile" key={i} aria-hidden="true">
                <span class="dc-skel-cover skel" />
                <span class="dc-skel-line skel" />
              </span>
            ))}
      </div>
    </section>
  );
}

function RowFrame(props: { title: string; testId: string; children: VNode }): VNode {
  return (
    <section class="dc-row" data-testid={props.testId}>
      <div class="dc-row-head">
        <h2 class="dc-row-title">{props.title}</h2>
      </div>
      {props.children}
    </section>
  );
}

function RowError(props: { title: string; testId: string; error: UiError; onRetry: () => void }): VNode {
  return (
    <RowFrame title={props.title} testId={props.testId}>
      <div class="rc-row-state" data-testid={`${props.testId}-error`}>
        <ErrorState error={props.error} onRetry={props.onRetry} compact />
      </div>
    </RowFrame>
  );
}

function RowEmpty(props: { title: string; testId: string; message: string }): VNode {
  return (
    <RowFrame title={props.title} testId={props.testId}>
      <p class="dc-row-note rc-row-empty" data-testid={`${props.testId}-empty`}>
        {props.message}
      </p>
    </RowFrame>
  );
}

/** A Browse row of a ranked list; header → See All. */
export function TopRow(props: { provider: RecsProvider; title: string; args?: Filters; testId: string; onMore: () => void; note?: string }): VNode {
  const [ref, near] = useNear();
  const [items, setItems] = useState<MetaTitle[] | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [round, setRound] = useState(0);
  const argsKey = JSON.stringify(props.args ?? {});
  useEffect(() => {
    if (!near) return;
    let live = true;
    setItems(null);
    setError(null);
    top({ kind: props.provider.kind, ...(props.args ?? {}), page: 1 }).then(
      (pg) => live && setItems(pg.items.slice(0, ROW_ITEMS)),
      (err: unknown) => live && setError(toUiError(err)),
    );
    return () => {
      live = false;
    };
  }, [near, argsKey, round]);
  const ctx = useTileCtx(props.provider, near);
  let body: VNode | null;
  if (error) body = <RowError title={props.title} testId={props.testId} error={error} onRetry={() => setRound((n) => n + 1)} />;
  else if (items && items.length === 0) body = <RowEmpty title={props.title} testId={props.testId} message="Nothing ranked here yet." />;
  else body = <RecRow title={props.title} items={items} testId={props.testId} onMore={props.onMore} {...(props.note ? { note: props.note } : {})} render={(m, i) => <RecTile key={m.id} m={m} ctx={ctx} rank={i + 1} />} />;
  return (
    <div ref={ref} class="rc-row-wrap">
      {body}
    </div>
  );
}

// ---------- See All ----------

function FilterPill(props: { label: string; value: string; options: readonly (readonly [string, string])[]; onChange: (v: string) => void; testId: string }): VNode {
  const on = props.value !== '';
  const shown = props.options.find(([v]) => v === props.value)?.[1] ?? props.label;
  return (
    <label class={`rc-pill tap tap-dim${on ? ' is-on' : ''}`}>
      <span class="rc-pill-text ellipsis">{shown}</span>
      <Icon name="chevron.down" size={11} />
      <select class="rc-pill-select" aria-label={props.label} value={props.value} onChange={(e) => props.onChange(e.currentTarget.value)} data-testid={props.testId}>
        {props.options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  );
}

interface Pages {
  items: MetaTitle[];
  page: number;
  hasMore: boolean;
  loading: boolean;
  error: UiError | null;
}

const EMPTY_PAGES: Pages = { items: [], page: 0, hasMore: true, loading: true, error: null };

/** The grid's end (inside the Screen, whose scroller it watches): asks for the next page as it nears the screen. */
function PageEnd(props: { active: boolean; count: number; onEnd: () => void; children: ComponentChildren }): VNode {
  const el = useRef<HTMLDivElement>(null);
  const scroller = useScroller();
  const cb = useRef(props.onEnd);
  cb.current = props.onEnd;
  useEffect(() => {
    const node = el.current;
    if (!node || !props.active) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && cb.current(), { root: scroller.current, rootMargin: '0px 0px 900px 0px' });
    io.observe(node);
    return () => io.disconnect();
  }, [props.active, props.count]);
  return (
    <div ref={el} class="rc-more" data-testid="recs-top-more">
      {props.children}
    </div>
  );
}

export function TopRatedScreen(props: { provider: RecsProvider; origin?: MetaOrigin; status?: 'finished' | 'ongoing'; genre?: string }): VNode {
  const kind = props.provider.kind;
  const [f, setF] = useState<Filters>({ ...(props.origin ? { origin: props.origin } : {}), ...(props.status ? { status: props.status } : {}), ...(props.genre ? { genre: props.genre } : {}) });
  const [genres, setGenres] = useState<string[]>([]);
  const [pages, setPages] = useState<Pages>(EMPTY_PAGES);
  const [round, setRound] = useState(0);
  const loading = useRef(false);
  const fKey = JSON.stringify(f);
  const live = useRef(0);
  /** Pull to refresh waits for the first page. */
  const refreshed = useRef<(() => void)[]>([]);
  const settle = (page: number): void => {
    if (page === 1) for (const done of refreshed.current.splice(0)) done();
  };

  useEffect(() => {
    void callCore<string[]>('meta.genres').then(setGenres, () => undefined);
  }, []);

  const load = (page: number, base: Pages): void => {
    if (loading.current) return;
    loading.current = true;
    const gen = live.current;
    setPages({ ...base, loading: true, error: null });
    top({ kind, ...f, page }).then(
      (pg) => {
        if (gen !== live.current) return;
        loading.current = false;
        const seen = new Set(base.items.map((x) => x.id));
        setPages({ items: [...base.items, ...pg.items.filter((x) => !seen.has(x.id))], page, hasMore: pg.hasMore, loading: false, error: null });
        settle(page);
      },
      (err: unknown) => {
        if (gen !== live.current) return;
        loading.current = false;
        setPages({ ...base, loading: false, error: toUiError(err) });
        settle(page);
      },
    );
  };
  useEffect(() => {
    live.current++;
    loading.current = false;
    load(1, EMPTY_PAGES);
  }, [fKey, round]);

  const set = (patch: Partial<Record<keyof Filters, string>>): void => {
    const next: Record<string, string | undefined> = { ...f, ...patch };
    const clean: Filters = {};
    if (next.origin) clean.origin = next.origin as MetaOrigin;
    if (next.status) clean.status = next.status as 'finished' | 'ongoing';
    if (next.genre) clean.genre = next.genre;
    setF(clean);
  };
  const filtered = Boolean(f.origin || f.status || f.genre);

  const ctx = useTileCtx(props.provider, true);
  const more = useRef<() => void>(() => undefined);
  more.current = () => {
    if (pages.hasMore && !pages.loading && !pages.error && pages.page > 0) load(pages.page + 1, pages);
  };
  const paging = pages.hasMore && !pages.loading && !pages.error && pages.items.length > 0;

  const origins = ORIGIN_LABEL[kind];
  const bar = (
    <div class="rc-filters" data-testid="recs-filters">
      <FilterPill label="All Origins" value={f.origin ?? ''} options={[['', 'All Origins'], ...(Object.entries(origins) as [MetaOrigin, string][])]} onChange={(v) => set({ origin: v })} testId="recs-filter-origin" />
      <FilterPill label="Any Status" value={f.status ?? ''} options={[['', 'Any Status'], ['finished', 'Finished'], ['ongoing', 'Ongoing']]} onChange={(v) => set({ status: v })} testId="recs-filter-status" />
      <FilterPill label="All Genres" value={f.genre ?? ''} options={[['', 'All Genres'], ...(genres.includes(f.genre ?? '') || !f.genre ? [] : [[f.genre, f.genre] as const]), ...genres.map((g) => [g, g] as const)]} onChange={(v) => set({ genre: v })} testId="recs-filter-genre" />
    </div>
  );

  let body: VNode;
  if (pages.items.length === 0 && pages.loading) body = <SkeletonGrid count={9} columns={3} />;
  else if (pages.items.length === 0 && pages.error) body = <ErrorState error={pages.error} onRetry={() => setRound((n) => n + 1)} />;
  else if (pages.items.length === 0)
    body = (
      <EmptyState
        icon="star"
        title="No Titles Match"
        message={filtered ? 'Nothing ranked matches these filters.' : 'Nothing is ranked here yet.'}
        {...(filtered ? { action: { label: 'Clear Filters', onClick: () => setF({}) } } : {})}
        testId="recs-top-empty"
      />
    );
  else
    body = (
      <>
        <div class="novel-grid is-comfortable rc-grid" style={{ '--cols': '3' }} data-testid="recs-top-grid" data-tiles={pages.items.length}>
          {pages.items.map((m, i) => (
            <RecTile key={m.id} m={m} ctx={ctx} rank={i + 1} grid />
          ))}
        </div>
        <PageEnd active={paging} count={pages.items.length} onEnd={() => more.current()}>
          {pages.loading ? <Spinner /> : pages.error ? <ErrorState error={pages.error} onRetry={() => more.current()} compact /> : pages.hasMore ? null : <span class="list-footnote">End of the list</span>}
        </PageEnd>
        <p class="list-footnote rc-credit">Rankings and scores from AniList.</p>
      </>
    );

  return (
    <Screen title="Top Rated" back testId="screen-recs-top" onRefresh={() => new Promise<void>((done) => {
        refreshed.current.push(done);
        setRound((n) => n + 1);
      })} accessory={bar}>
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}

// ---------- More Like This ----------

export function MoreLikeThis(props: { provider: RecsProvider; title: string; genres: readonly string[]; testId?: string }): VNode {
  const testId = props.testId ?? 'recs-more-like-this';
  const [ref, near] = useNear();
  const [data, setData] = useState<Similar | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  const [round, setRound] = useState(0);
  const kind = props.provider.kind;
  const genresKey = props.genres.join('|');
  useEffect(() => {
    if (!near || !props.title) return;
    let live = true;
    setData(null);
    setError(null);
    similarTo(kind, { title: props.title, genres: props.genres }, {
      lookup: async (title) => (await callCore<{ candidates: MetaMatch[] }>('meta.lookup', { kind, title })).candidates,
      top,
      genres: () => callCore<string[]>('meta.genres'),
    }).then(
      (s) => live && setData(s),
      (err: unknown) => live && setError(toUiError(err)),
    );
    return () => {
      live = false;
    };
  }, [near, props.title, genresKey, round]);
  const ctx = useTileCtx(props.provider, near);
  const title = 'More Like This';
  let body: VNode | null;
  if (!props.title) body = null;
  else if (error) body = <RowError title={title} testId={testId} error={error} onRetry={() => setRound((n) => n + 1)} />;
  else if (data && data.items.length === 0) body = <RowEmpty title={title} testId={testId} message="Nothing to suggest for this one yet." />;
  else body = <RecRow title={title} items={data?.items ?? null} testId={testId} {...(data?.note ? { note: data.note } : {})} render={(m) => <RecTile key={m.id} m={m} ctx={ctx} />} />;
  return (
    <div ref={ref} class="rc-row-wrap rc-mlt" data-testid={`${testId}-wrap`}>
      {body}
    </div>
  );
}

