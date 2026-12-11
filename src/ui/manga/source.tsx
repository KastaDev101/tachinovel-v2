/**
 * A manga source's page: its listings (Popular / Latest) as a segmented control, search, filters in a sheet, and a
 * cover grid that loads the next page as it scrolls in. Series already in the library are marked.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { BarButton, Button, CheckRow, SearchField, Section, Segmented } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { NovelGrid, type GridNovel } from '@v1/ui/components/novel-grid.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { DemoNote, NsfwMark } from './common.tsx';
import { loadMangaSources, mangaCall, mangaLibraryKeys, mangaSources } from './data.ts';
import { onNetRefreshed } from '../net-refreshed.ts';
import { prefetchLevel } from '../net-policy.ts';
import type { MangaFilter, MangaListPage, MangaSource, MangaSummary } from './types.ts';
import { cycleTri, triState, withPick, type TriState } from './filter-values.ts';

type Filters = Record<string, string | string[]>;
type Item = GridNovel & { m: MangaSummary };

export function activeFilterCount(f: Filters): number {
  return Object.values(f).filter((v) => (Array.isArray(v) ? v.length > 0 : v !== '')).length;
}

export function MangaSourceScreen(props: { sourceId: string; query?: string; listing?: string }): VNode {
  const [source, setSource] = useState<MangaSource | null>(() => mangaSources.peek()?.find((s) => s.id === props.sourceId) ?? null);
  const [listing, setListing] = useState(props.listing && props.listing !== 'filters' ? props.listing : '');
  const [query, setQuery] = useState(props.query ?? '');
  const [submitted, setSubmitted] = useState(props.query ?? '');
  const [searchOpen, setSearchOpen] = useState(props.query !== undefined);
  const [filters, setFilters] = useState<Filters>({});
  const [filtersOpen, setFiltersOpen] = useState(props.listing === 'filters');
  const [defs, setDefs] = useState<MangaFilter[]>([]);
  const [items, setItems] = useState<MangaSummary[] | null>(null);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiError | null>(null);
  const seq = useRef(0);
  const sentinel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const inLib = mangaLibraryKeys.value;

  useEffect(() => {
    void mangaCall<MangaFilter[]>('manga.filters', { sourceId: props.sourceId })
      .then(setDefs)
      .catch(() => setDefs([]));
    if (!source)
      void loadMangaSources()
        .then((l) => setSource(l.find((s) => s.id === props.sourceId) ?? null))
        .catch((err: unknown) => setError(toUiError(err)));
  }, []);

  const current = listing || source?.listings[0]?.id || 'popular';

  async function fetchPage(p: number): Promise<void> {
    const n = ++seq.current;
    setBusy(true);
    try {
      const args = { sourceId: props.sourceId, page: p, filters, ...(submitted ? { query: submitted } : { listing: current }) };
      const r = await mangaCall<MangaListPage>('manga.list', args);
      if (n !== seq.current) return;
      setItems((old) => (p === 1 || !old ? r.items : [...old, ...r.items.filter((x) => !old.some((o) => o.key === x.key))]));
      setHasNext(r.hasNext);
      setPage(p);
      setError(null);
    } catch (err) {
      if (n === seq.current) setError(toUiError(err));
    } finally {
      if (n === seq.current) setBusy(false);
    }
  }

  // A new listing, search or filter starts over from page 1.
  useEffect(() => {
    if (!source) return;
    setItems(null);
    prefetchedPage.current = 0;
    scroller.current?.scrollTo({ top: 0 });
    void fetchPage(1);
  }, [source, current, submitted, JSON.stringify(filters)]);

  // Shown from a saved copy and the site's list has changed since: page 1 is read again (still at the top only, so a
  // grid the owner scrolled into is never reset under him).
  const pageRef = useRef(page);
  pageRef.current = page;
  useEffect(
    () =>
      onNetRefreshed((e) => {
        if (e.section !== 'manga' || e.sourceId !== props.sourceId || e.call !== 'list') return;
        if ((e.args as { page?: unknown } | null)?.page === 1 && pageRef.current === 1) void fetchPage(1);
      }),
    [props.sourceId, current, submitted, JSON.stringify(filters)],
  );

  // The next page once the end of the grid comes near.
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNext || busy || error) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && void fetchPage(page + 1), { root: scroller.current, rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNext, busy, error, page, items]);

  // ---- idle prefetch (core net/prefetch.ts: lowest priority, one job at a time, only while this source is idle) ----
  const scope = `manga:list:${props.sourceId}|${current}|${submitted}|${JSON.stringify(filters)}`;
  const prefetch = (a: object): void => void mangaCall('manga.prefetch', { sourceId: props.sourceId, scope, filters, ...(submitted ? { query: submitted } : { listing: current }), ...a }).catch(() => undefined);
  // The next page once the end of the grid is about two screens away, so it is ready before the loader asks.
  const prefetchedPage = useRef(0);
  useEffect(() => {
    const el = sentinel.current;
    const root = scroller.current;
    if (!el || !hasNext || busy || error || prefetchedPage.current > page) return;
    const io = new IntersectionObserver(
      (e) => {
        if (!e.some((x) => x.isIntersecting) || prefetchedPage.current > page || prefetchLevel() === 'none') return;
        prefetchedPage.current = page + 1;
        prefetch({ kind: 'list', page: page + 1 });
      },
      { root, rootMargin: `${2 * (root?.clientHeight || innerHeight)}px 0px` },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [hasNext, busy, error, page, items]);
  // The tiles on screen once scrolling has rested for a moment, or 300 ms after they are drawn (Wi-Fi only): details +
  // chapter list ready to open.
  useEffect(() => {
    const root = scroller.current;
    if (!root || !items?.length) return;
    let t = 0;
    const dwell = (ms = 1200): void => {
      clearTimeout(t);
      t = window.setTimeout(() => {
        if (prefetchLevel() !== 'full') return;
        const box = root.getBoundingClientRect();
        const keys = [...root.querySelectorAll<HTMLElement>('[data-testid="manga-source-grid"] [data-key]')]
          .filter((x) => {
            const r = x.getBoundingClientRect();
            return r.bottom > box.top && r.top < box.bottom;
          })
          .slice(0, 4)
          .map((x) => x.dataset.key);
        if (keys.length) prefetch({ kind: 'series', keys });
      }, ms);
    };
    const scrolled = (): void => dwell();
    dwell(300);
    root.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      clearTimeout(t);
      root.removeEventListener('scroll', scrolled);
    };
  }, [items, scope]);

  const grid: Item[] = (items ?? []).map((m) => ({ key: m.key, name: m.title, cover: m.cover, ...(m.author ? { subtitle: m.author } : {}), m }));
  const nFilters = activeFilterCount(filters);

  let body: VNode;
  // A bot check: show the site so a person can pass it, then try again.
  const solve = async (): Promise<void> => {
    const r = await mangaCall<{ passed: boolean }>('manga.verify', { sourceId: props.sourceId }).catch(() => ({ passed: false }));
    if (r.passed) void fetchPage(1);
  };
  if (!items && error) body = <ErrorState error={error} onRetry={() => void fetchPage(1)} onSolve={solve} />;
  else if (!items) body = <SkeletonGrid count={12} columns={3} />;
  else if (items.length === 0)
    body = <EmptyState icon="magnifyingglass" title="No Results" message={submitted ? `Nothing on ${source?.name ?? 'this source'} matches “${submitted}”.` : nFilters ? 'No series match these filters.' : 'This list is empty.'} testId="manga-source-empty" />;
  else
    body = (
      <>
        <NovelGrid
          items={grid}
          display="comfortable"
          columns={3}
          onOpen={(it) => pushV2({ name: 'mangaSeries', sourceId: props.sourceId, key: it.m.key, preview: it.m })}
          badges={(it) => ({ inLibrary: inLib.has(`${props.sourceId}:${it.m.key}`) })}
          testId="manga-source-grid"
        />
        <div ref={sentinel} class="mg-more">
          {busy && <Spinner />}
          {error && !busy && (
            <Button variant="tinted" onClick={() => void fetchPage(page + 1)}>
              Retry
            </Button>
          )}
        </div>
      </>
    );

  return (
    <Screen
      title={source?.name ?? 'Source'}
      back
      scrollRef={scroller}
      testId="screen-manga-source"
      right={
        <>
          <BarButton icon="magnifyingglass" label="Search this source" active={searchOpen} onClick={() => setSearchOpen(!searchOpen)} testId="manga-source-search-btn" />
          {defs.length > 0 && <BarButton icon="line.3.horizontal.decrease" label="Filters" active={nFilters > 0} onClick={() => setFiltersOpen(true)} testId="manga-source-filters" />}
        </>
      }
      accessory={
        <div class="mg-browse-acc">
          {searchOpen ? (
            <SearchField
              value={query}
              onInput={setQuery}
              onSubmit={(q) => setSubmitted(q.trim())}
              onCancel={() => {
                setQuery('');
                setSubmitted('');
                setSearchOpen(false);
              }}
              placeholder={`Search ${source?.name ?? ''}`}
              autoFocus={props.query === undefined}
              testId="manga-source-search"
            />
          ) : (
            source &&
            source.listings.length > 1 && <Segmented options={source.listings.map((l) => ({ value: l.id, label: l.name }))} value={current} onChange={setListing} label="List" />
          )}
        </div>
      }
    >
      {source?.nsfw && (
        <p class="mg-demo">
          <NsfwMark /> Adult source
        </p>
      )}
      <DemoNote />
      {body}
      {defs.length > 0 && <FilterSheet open={filtersOpen} filters={defs} value={filters} onClose={() => setFiltersOpen(false)} onApply={setFilters} />}
    </Screen>
  );
}

function FilterSheet(props: { open: boolean; filters: MangaFilter[]; value: Filters; onClose: () => void; onApply: (f: Filters) => void }): VNode {
  const [draft, setDraft] = useState<Filters>(props.value);
  useEffect(() => {
    if (props.open) setDraft(props.value);
  }, [props.open]);
  const set = (id: string, v: string | string[]): void => setDraft(withPick(draft, id, v));
  const changed = JSON.stringify(draft) !== JSON.stringify(props.value);
  return (
    <Sheet
      open={props.open}
      onClose={props.onClose}
      title="Filters"
      detents={['medium', 'large']}
      testId="manga-filter-sheet"
      left={<BarButton text="Reset" onClick={() => setDraft({})} disabled={activeFilterCount(draft) === 0} testId="manga-filter-reset" />}
      right={
        <BarButton
          text="Apply"
          bold
          disabled={!changed}
          onClick={() => {
            props.onApply(draft);
            props.onClose();
          }}
          testId="manga-filter-apply"
        />
      }
    >
      <div class="grouped">
        {props.filters.map((f) => {
          const v = draft[f.id];
          if (f.type === 'multi' && f.canExclude) {
            // Include / exclude (like the novel filters): tap once to include, twice to exclude.
            const on = Array.isArray(v) ? v : [];
            return (
              <Section header={f.name} key={f.id} footer="Tap once to include, twice to exclude.">
                {f.options.map((o) => (
                  <TriRow key={o.value} title={o.label} state={triState(on, o.value)} onClick={() => set(f.id, cycleTri(on, o.value, true))} testId={`manga-filter-${f.id}-${o.value}`} />
                ))}
              </Section>
            );
          }
          if (f.type === 'text') {
            return (
              <Section header={f.name} key={f.id}>
                <div class="row">
                  <input class="filter-text" type="text" enterKeyHint="done" placeholder={f.placeholder ?? f.name} value={typeof v === 'string' ? v : ''} onInput={(e) => set(f.id, e.currentTarget.value)} data-testid={`manga-filter-${f.id}`} />
                </div>
              </Section>
            );
          }
          if (f.type === 'check') {
            const s: TriState = v === '1' ? 'include' : v === '-1' ? 'exclude' : 'none';
            const next = s === 'none' ? '1' : s === 'include' && f.canExclude ? '-1' : '';
            return (
              <Section key={f.id} {...(f.canExclude ? { footer: 'Tap once to include, twice to exclude.' } : {})}>
                {f.canExclude ? (
                  <TriRow title={f.name} state={s} onClick={() => set(f.id, next)} testId={`manga-filter-${f.id}`} />
                ) : (
                  <CheckRow title={f.name} checked={s === 'include'} onClick={() => set(f.id, next)} variant="checkbox" testId={`manga-filter-${f.id}`} />
                )}
              </Section>
            );
          }
          if (f.type === 'range') {
            const [from = '', to = ''] = Array.isArray(v) ? v : [];
            const mode = f.decimal ? 'decimal' : 'numeric';
            return (
              <Section header={f.name} key={f.id}>
                <div class="row">
                  <input class="filter-text" type="text" inputMode={mode} placeholder={f.min !== undefined ? `From ${f.min}` : 'From'} aria-label={`${f.name} from`} value={from} onInput={(e) => set(f.id, [e.currentTarget.value, to])} data-testid={`manga-filter-${f.id}-from`} />
                  <span aria-hidden="true">–</span>
                  <input class="filter-text" type="text" inputMode={mode} placeholder={f.max !== undefined ? `To ${f.max}` : 'To'} aria-label={`${f.name} to`} value={to} onInput={(e) => set(f.id, [from, e.currentTarget.value])} data-testid={`manga-filter-${f.id}-to`} />
                </div>
              </Section>
            );
          }
          if (f.type === 'multi') {
            const on = Array.isArray(v) ? v : [];
            return (
              <Section header={f.name} key={f.id}>
                <div class="mg-chips">
                  {f.options.map((o) => (
                    <button type="button" key={o.value} class={`chip pressable${on.includes(o.value) ? ' is-selected' : ''}`} aria-pressed={on.includes(o.value)} onClick={() => set(f.id, on.includes(o.value) ? on.filter((x) => x !== o.value) : [...on, o.value])} data-testid={`manga-filter-${f.id}-${o.value}`}>
                      {o.label}
                    </button>
                  ))}
                </div>
              </Section>
            );
          }
          const cur = typeof v === 'string' ? v : (f.options[0]?.value ?? '');
          return (
            <Section header={f.name} key={f.id}>
              {f.options.map((o) => (
                <CheckRow key={o.value} title={o.label} checked={cur === o.value} onClick={() => set(f.id, o.value)} testId={`manga-filter-${f.id}-${o.value || 'any'}`} />
              ))}
            </Section>
          );
        })}
      </div>
    </Sheet>
  );
}

/** A filter option with three states (the novel filter sheet's include / exclude rows). */
function TriRow(props: { title: string; state: TriState; onClick: () => void; testId: string }): VNode {
  const s = props.state;
  return (
    <button type="button" class="row tap tap-row" onClick={props.onClick} aria-label={`${props.title}: ${s === 'none' ? 'any' : s === 'include' ? 'included' : 'excluded'}`} data-testid={props.testId} data-state={s}>
      <span class="row-main">
        <span class={`row-title${s === 'exclude' ? ' is-excluded' : ''}`}>{props.title}</span>
      </span>
      <span class={`xcheck is-${s}`}>{s !== 'none' && <Icon name={s === 'include' ? 'checkmark' : 'xmark'} size={15} />}</span>
    </button>
  );
}
