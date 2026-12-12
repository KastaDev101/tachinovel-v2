/**
 * One anime source's own catalogue (opened from Settings › Anime › a source › Browse Catalogue; normal Browse is the
 * merged discovery home, discover.tsx): its shelves, then its whole catalogue with filters (genre, season, year,
 * format, status, sort) and search, as an endless list the engine paces within the site's limits.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, CheckRow, SearchField, Section, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import type { UiError } from '@v1/ui/bridge/client.ts';
import type { AnimeEntry, AnimeFilterDef, AnimeFilters, AnimePage, AnimeShelf, AnimeSourceInfo } from '../../core/anime/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { sourceAvatar } from '../shell/source-avatar.ts';
import { AnimeGrid, AnimeTile, animeUiError, DemoNote, entryLine, MoreSentinel, useAsync, type TileItem } from './common.tsx';
import { animeCall, animeSources, loadAnimeSources } from './data.ts';

/**
 * A source's icon in an app-icon squircle: its picture (the icon packed into the app file, else the source's own icon
 * URL), or its first letter on a colour from its name when there is none or the picture fails to load.
 */
export function SourceIcon({ s }: { s: Pick<AnimeSourceInfo, 'name' | 'icon'> }): VNode {
  const [failed, setFailed] = useState<string | null>(null);
  const { pic, letter, hue } = sourceAvatar(s.name, s.icon, failed);
  return (
    <span class={`an-srcicon${pic ? ' has-img' : ''}`} style={{ background: pic ? undefined : `hsl(${hue},55%,48%)` }} aria-hidden="true" data-testid="source-icon">
      {pic ? <img src={pic} alt="" decoding="async" onError={() => setFailed(pic)} /> : <span>{letter}</span>}
    </span>
  );
}

const openSeries = (sourceId: string, e: AnimeEntry): void => pushV2({ name: 'anime', to: { screen: 'series', sourceId, key: e.key, preview: e } });
const tile = (sourceId: string, e: AnimeEntry): TileItem => ({ id: `${sourceId}\u0001${e.key}`, sourceId, entry: e, sub: entryLine(e) });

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
        // One tile per show: a season of a show already on screen (any page) is skipped (anime/franchise.ts tags).
        const seen = new Set(base.flatMap((e) => [e.key, ...(e.group?.keys ?? [])]));
        const out = [...base];
        for (const e of page.items) {
          if (seen.has(e.key) || e.group?.keys.some((k) => seen.has(k))) continue;
          out.push(e);
          seen.add(e.key);
          for (const k of e.group?.keys ?? []) seen.add(k);
        }
        return out;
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
