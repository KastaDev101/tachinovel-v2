/**
 * Anime › Browse: the installed anime sources (each opens its catalogue), a search across all of them, and adding a
 * source file from Files. Plus the search screen (one row of results per source, streaming in) and a source's own
 * screen: its shelves, then its whole catalogue with filters (genre, season, year, format, status, sort) and search,
 * as an endless list the engine paces within the site's limits.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, CheckRow, Row, SearchField, Section, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { UiError } from '@v1/ui/bridge/client.ts';
import type { AnimeEntry, AnimeFilterDef, AnimeFilters, AnimePage, AnimeShelf, AnimeSourceInfo } from '../../core/anime/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { AnimeGrid, AnimeTile, animeUiError, DemoNote, entryLine, MoreSentinel, useAnimeReselect, useAsync, type TileItem } from './common.tsx';
import { animeCall, animeSources, loadAnimeSources } from './data.ts';

function SourceIcon({ s }: { s: AnimeSourceInfo }): VNode {
  let h = 0;
  for (let i = 0; i < s.name.length; i++) h = (h * 31 + s.name.charCodeAt(i)) % 360;
  return (
    <span class="an-srcicon" style={{ background: s.icon ? undefined : `hsl(${h},55%,48%)` }} aria-hidden="true">
      {s.icon ? <img src={s.icon} alt="" decoding="async" /> : <span>{s.name.slice(0, 1).toUpperCase()}</span>}
    </span>
  );
}

const openSeries = (sourceId: string, e: AnimeEntry): void => pushV2({ name: 'anime', to: { screen: 'series', sourceId, key: e.key, preview: e } });
const tile = (sourceId: string, e: AnimeEntry): TileItem => ({ id: `${sourceId}\u0001${e.key}`, entry: e, sub: entryLine(e) });

export function AnimeBrowseScreen(): VNode {
  const list = animeSources.value;
  const [error, setError] = useState<UiError | null>(null);
  const [query, setQuery] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  useAnimeReselect('browse', scroller);
  const load = (): Promise<void> =>
    loadAnimeSources().then(
      () => setError(null),
      (e: unknown) => setError(animeUiError(e)),
    );
  useEffect(() => {
    if (!animeSources.peek()) void load();
  }, []);

  async function addFile(): Promise<void> {
    try {
      const info = await animeCall<AnimeSourceInfo | null>('anime.add');
      if (info) {
        showToast(`${info.name} added`);
        await load();
      }
    } catch (err) {
      errorToast(animeUiError(err).message);
    }
  }

  let body: VNode;
  if (!list && error) body = <ErrorState error={error} onRetry={() => void load()} />;
  else if (!list) body = <SkeletonRows count={3} thumb />;
  else if (list.length === 0)
    body = <EmptyState icon="tv" title="No Anime Sources" message="Add a source file from Files, or turn on Demo Sources in Anime Settings to try the section." action={{ label: 'Add from Files', onClick: () => void addFile() }} testId="anime-browse-empty" />;
  else
    body = (
      <>
        <Section header="Sources">
          {list.map((s) => (
            <Row key={s.id} leading={<SourceIcon s={s} />} title={s.name} subtitle={[s.lang.toUpperCase(), `v${s.version}`, s.adult ? '18+' : ''].filter(Boolean).join(' · ')} chevron onClick={() => pushV2({ name: 'anime', to: { screen: 'source', sourceId: s.id } })} testId={`anime-source-${s.id}`} />
          ))}
        </Section>
        <Section footer="Sources are files you add yourself. Each one is paced to its site’s limits.">
          <Row title="Add Source from Files" tint onClick={() => void addFile()} testId="anime-add-source" />
        </Section>
      </>
    );

  return (
    <Screen
      title="Browse"
      large
      scrollRef={scroller}
      testId="screen-anime-browse"
      onRefresh={load}
      accessory={
        list && list.length > 0 ? (
          <div class="an-acc">
            <SearchField value={query} onInput={setQuery} onSubmit={(v) => v.trim() && pushV2({ name: 'anime', to: { screen: 'search', query: v.trim() } })} placeholder="Search all anime sources" testId="anime-search-input" />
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

/** One row of results per source, each loading on its own. */
export function AnimeSearchScreen(props: { query?: string }): VNode {
  const [query, setQuery] = useState(props.query ?? '');
  const [submitted, setSubmitted] = useState(props.query ?? '');
  const sources = useAsync(() => (animeSources.peek() ? Promise.resolve(animeSources.peek() as AnimeSourceInfo[]) : loadAnimeSources()), []);
  return (
    <Screen
      title="Search"
      back
      testId="screen-anime-search"
      accessory={
        <div class="an-acc">
          <SearchField value={query} onInput={setQuery} onSubmit={(v) => setSubmitted(v.trim())} placeholder="Search all anime sources" testId="anime-search-input" />
        </div>
      }
    >
      <DemoNote />
      {!submitted ? (
        <EmptyState icon="magnifyingglass" title="Search Anime" message="Every source is searched at once." />
      ) : !sources.data ? (
        <SkeletonRows count={3} />
      ) : (
        sources.data.map((s) => <SearchRow key={`${s.id}:${submitted}`} source={s} query={submitted} />)
      )}
    </Screen>
  );
}

function SearchRow(props: { source: AnimeSourceInfo; query: string }): VNode {
  const r = useAsync(() => animeCall<AnimePage<AnimeEntry>>('anime.list', { sourceId: props.source.id, query: props.query }), [props.source.id, props.query]);
  return (
    <section class="an-shelf" data-testid="anime-search-row">
      <button type="button" class="an-shelf-title is-link tap tap-dim" onClick={() => pushV2({ name: 'anime', to: { screen: 'source', sourceId: props.source.id, query: props.query } })}>
        {props.source.name}
      </button>
      {r.status === 'error' && r.error ? (
        <ErrorState error={r.error} onRetry={() => void r.reload()} compact />
      ) : !r.data ? (
        <div class="an-hrow">
          <Spinner size={22} />
        </div>
      ) : r.data.items.length === 0 ? (
        <p class="list-footnote">No results.</p>
      ) : (
        <div class="an-hrow hscroll">
          {r.data.items.map((e) => (
            <AnimeTile key={e.key} item={tile(props.source.id, e)} libraryKey={`${props.source.id}\u0001${e.key}`} onOpen={() => openSeries(props.source.id, e)} />
          ))}
        </div>
      )}
    </section>
  );
}

// ---- a source: shelves + endless catalogue with filters ----

function filterCount(f: AnimeFilters): number {
  return Object.entries(f).filter(([k, v]) => k !== 'sort' && (Array.isArray(v) ? v.length > 0 : v !== '')).length;
}

export function AnimeSourceScreen(props: { sourceId: string; query?: string }): VNode {
  const source = animeSources.value?.find((s) => s.id === props.sourceId);
  const [query, setQuery] = useState(props.query ?? '');
  const [submitted, setSubmitted] = useState(props.query ?? '');
  const [filters, setFilters] = useState<AnimeFilters>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [items, setItems] = useState<AnimeEntry[] | null>(null);
  const [next, setNext] = useState<string | null>('');
  const [error, setError] = useState<UiError | null>(null);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const busy = useRef(false);
  const browsing = !submitted && filterCount(filters) === 0 && !filters['sort'];
  const shelves = useAsync(() => (source?.can.home ? animeCall<AnimeShelf[]>('anime.home', { sourceId: props.sourceId }) : Promise.resolve([] as AnimeShelf[])), [props.sourceId, source?.can.home]);

  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
  }, []);

  async function more(reset = false): Promise<void> {
    if (busy.current && !reset) return;
    const cursor = reset ? '' : next;
    if (cursor === null) return;
    const n = ++seq.current;
    busy.current = true;
    setLoading(true);
    try {
      const page = await animeCall<AnimePage<AnimeEntry>>('anime.list', { sourceId: props.sourceId, ...(submitted ? { query: submitted } : {}), next: cursor, filters });
      if (n !== seq.current) return;
      setItems((old) => {
        const base = reset || !old ? [] : old;
        const seen = new Set(base.map((e) => e.key));
        return [...base, ...page.items.filter((e) => !seen.has(e.key))];
      });
      setNext(page.hasNext && page.next ? page.next : null);
      setError(null);
    } catch (err) {
      if (n === seq.current) setError(animeUiError(err));
    } finally {
      if (n === seq.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    setItems(null);
    setNext('');
    void more(true);
  }, [props.sourceId, submitted, JSON.stringify(filters)]);

  const tiles = useMemo(() => (items ?? []).map((e) => tile(props.sourceId, e)), [items, props.sourceId]);

  return (
    <Screen
      title={source?.name ?? 'Source'}
      back
      testId="screen-anime-source"
      right={<BarButton icon="line.3.horizontal.decrease" label="Filters" active={filterCount(filters) > 0 || !!filters['sort']} onClick={() => setSheetOpen(true)} testId="anime-filters-button" />}
      accessory={
        <div class="an-acc">
          <SearchField
            value={query}
            onInput={setQuery}
            onSubmit={(v) => setSubmitted(v.trim())}
            onCancel={() => {
              setQuery('');
              setSubmitted('');
            }}
            placeholder={`Search ${source?.name ?? 'this source'}`}
            testId="anime-source-search"
          />
        </div>
      }
      onRefresh={async () => {
        await Promise.all([more(true), shelves.reload()]);
      }}
    >
      <DemoNote />
      {browsing &&
        (shelves.data ?? []).map((sh) => (
          <section class="an-shelf" key={sh.id} data-testid="anime-shelf">
            <h2 class="an-shelf-title">{sh.name}</h2>
            <div class="an-hrow hscroll">
              {sh.items.map((e) => (
                <AnimeTile key={e.key} item={tile(props.sourceId, e)} libraryKey={`${props.sourceId}\u0001${e.key}`} onOpen={() => openSeries(props.sourceId, e)} />
              ))}
            </div>
          </section>
        ))}
      {browsing && (shelves.data?.length ?? 0) > 0 && <h2 class="an-shelf-title is-section">All Anime</h2>}
      {items === null && error ? (
        <ErrorState error={error} {...(error.retryable ? { onRetry: () => void more(true) } : {})} />
      ) : items === null ? (
        <SkeletonGrid count={9} columns={3} />
      ) : items.length === 0 ? (
        <EmptyState icon="magnifyingglass" title="No Results" message={submitted ? `Nothing for “${submitted}”${filterCount(filters) ? ' with these filters' : ''}.` : 'Nothing matches these filters.'} testId="anime-source-empty" />
      ) : (
        <AnimeGrid
          items={tiles}
          testId="anime-source-grid"
          libraryKey={(it) => it.id}
          onOpen={(it) => openSeries(props.sourceId, it.entry as AnimeEntry)}
          footer={
            <MoreSentinel active={next !== null && !error} onMore={() => void more()}>
              {error ? <ErrorState error={error} onRetry={() => void more()} compact /> : loading ? <Spinner size={22} /> : next === null ? <span class="list-footnote">End of the list</span> : null}
            </MoreSentinel>
          }
        />
      )}
      <div class="list-bottom-pad" />
      <FilterSheet open={sheetOpen} onClose={() => setSheetOpen(false)} defs={source?.filters ?? []} value={filters} onApply={(f) => setFilters(f)} />
    </Screen>
  );
}

function FilterSheet(props: { open: boolean; onClose: () => void; defs: AnimeFilterDef[]; value: AnimeFilters; onApply: (f: AnimeFilters) => void }): VNode {
  const [f, setF] = useState<AnimeFilters>(props.value);
  useEffect(() => {
    if (props.open) setF(props.value);
  }, [props.open]);
  const set = (id: string, v: AnimeFilters[string] | undefined): void =>
    setF((old) => {
      const n = { ...old };
      if (v === undefined || (Array.isArray(v) && v.length === 0)) delete n[id];
      else n[id] = v;
      return n;
    });
  const changed = JSON.stringify(f) !== JSON.stringify(props.value);
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title="Filters"
      detents={['large']}
      testId="anime-filter-sheet"
      left={<BarButton text="Reset" onClick={() => setF({})} disabled={Object.keys(f).length === 0} testId="anime-filter-reset" />}
      right={
        <BarButton
          text="Apply"
          bold
          onClick={() => {
            props.onApply(f);
            props.onClose();
          }}
          disabled={!changed}
          testId="anime-filter-apply"
        />
      }
    >
      {props.defs.map((d) => {
        if (d.kind === 'sort' || d.kind === 'select') {
          const cur = typeof f[d.id] === 'string' ? (f[d.id] as string) : d.kind === 'sort' ? (d.default ?? '') : '';
          return (
            <Section header={d.name} key={d.id}>
              {d.kind === 'select' && <CheckRow title="Any" checked={!cur} onClick={() => set(d.id, undefined)} testId={`anime-f-${d.id}-any`} />}
              {(d.options ?? []).map((o) => (
                <CheckRow key={o.id} title={o.name} checked={cur === o.id} onClick={() => set(d.id, d.kind === 'sort' && o.id === d.default ? undefined : o.id)} testId={`anime-f-${d.id}-${o.id}`} />
              ))}
            </Section>
          );
        }
        if (d.kind === 'multi' || d.kind === 'tri') {
          const raw = f[d.id];
          const cur = Array.isArray(raw) ? (raw as string[]) : raw && typeof raw === 'object' && 'include' in raw ? raw.include : [];
          return (
            <Section header={d.name} key={d.id}>
              <div class="an-chips">
                {(d.options ?? []).map((o) => {
                  const on = cur.includes(o.id);
                  return (
                    <button
                      type="button"
                      key={o.id}
                      class={`chip pressable${on ? ' is-selected' : ''}`}
                      aria-pressed={on}
                      onClick={() => {
                        const list = on ? cur.filter((x) => x !== o.id) : [...cur, o.id];
                        set(d.id, d.kind === 'tri' ? (list.length ? { include: list, exclude: [] } : undefined) : list);
                      }}
                      data-testid={`anime-f-${d.id}-${o.id}`}
                    >
                      {o.name}
                    </button>
                  );
                })}
              </div>
            </Section>
          );
        }
        if (d.kind === 'range' && d.min !== undefined && d.max !== undefined) {
          const raw = f[d.id];
          const [a, b] = Array.isArray(raw) && raw.length === 2 && typeof raw[0] === 'number' ? (raw as [number, number]) : [d.min, d.max];
          const years: number[] = [];
          for (let y = d.max; y >= d.min && years.length < 80; y--) years.push(y);
          const pick = (lo: number, hi: number): void => set(d.id, lo === d.min && hi === d.max ? undefined : [Math.min(lo, hi), Math.max(lo, hi)]);
          return (
            <Section header={d.name} key={d.id}>
              <div class="an-range-row">
                <select class="an-select" value={String(a)} aria-label={`${d.name} from`} onChange={(e) => pick(Number(e.currentTarget.value), b)} data-testid={`anime-f-${d.id}-from`}>
                  {years.map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
                <span>to</span>
                <select class="an-select" value={String(b)} aria-label={`${d.name} to`} onChange={(e) => pick(a, Number(e.currentTarget.value))} data-testid={`anime-f-${d.id}-to`}>
                  {years.map((y) => (
                    <option key={y} value={String(y)}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </Section>
          );
        }
        return null;
      })}
    </Sheet>
  );
}
