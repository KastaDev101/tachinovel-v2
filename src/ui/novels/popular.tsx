/**
 * Web Novels › Browse › Popular › See All: one endless grid of what's popular on every discovery source in your
 * languages (not only the 8 that fill the home row; machine-translation ones out while Hide Machine-Translated Sources
 * is on). Each source's own Popular pages, interleaved, one tile per novel ("Also on 2 more sources"; the tile opens the
 * copy shown), the next page of every source as you near the bottom (popular-pager.ts). A source that fails is recorded
 * in source health and skipped; one with no more pages stops being asked. Skeletons while the first pages load, an
 * empty state, the offline/error state with Retry, pull to refresh. The grid is virtualized (v1 VirtualList, rows of
 * three fixed 2:3 tiles with a fixed text box), so memory stays flat however far you scroll.
 */
import './novels.css';
import type { VNode } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BrowseItem } from '@v1/shared/contracts/protocol.ts';
import { bridge, toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Screen, useScroller } from '@v1/ui/components/screen.tsx';
import { VirtualList } from '@v1/ui/components/virtual-list.tsx';
import { recordSourceHealth } from '@v1/ui/screens/browse.tsx';
import { itemLabel } from '@v1/ui/screens/genre.tsx';
import { openNovel } from '@v1/ui/state/nav.ts';
import { libraryKeys, settings, sources } from '@v1/ui/state/store.ts';
import { alsoOnLabel, discoverySources, hidesMachineTranslated, type NovelTile } from './discovery.ts';
import { itemKey } from './home-data.ts';
import { createMultiSourcePager, type MultiSourcePager } from './popular-pager.ts';
import { orderedSources } from './sources.tsx';
import { healHidden } from '../heal/state.ts';

/** Tiles per row. */
export const POPULAR_COLS = 3;
const GRID_PAD = 20;
const GRID_GAP = 12;
const ROW_GAP = 18;
/** Title (2 lines), source, "Also on …" (2 lines): fixed, so every row is the same height. */
const TEXT_H = 90;

/** Height of one grid row (three 2:3 covers and the text box) at this scroller width. */
export function popularRowHeight(width: number): number {
  const tile = (width - 2 * GRID_PAD - (POPULAR_COLS - 1) * GRID_GAP) / POPULAR_COLS;
  return Math.max(1, Math.round((tile * 1.5 + TEXT_H + ROW_GAP) * 100) / 100);
}

/** One tile (`also` passed on its own: the tile object is updated in place when another source turns out to list it). */
function PopularTile({ it, also: others, inLibrary, source }: { it: BrowseItem; also: number; inLibrary: boolean; source: string | undefined }): VNode {
  const also = alsoOnLabel(others);
  const label = [itemLabel(it.name, { inLibrary }), source, also].filter(Boolean).join(', ');
  return (
    <div class={`grid-item${inLibrary ? ' is-in-library' : ''}`}>
      <button type="button" class="grid-hit tap tap-scale" onClick={() => openNovel(it)} aria-label={label} data-key={itemKey(it)} data-also={others} data-testid="novel-popular-tile">
        <span class="grid-cover-wrap">
          <Cover src={it.cover} pluginId={it.pluginId} title={it.name} />
          {inLibrary && (
            <span class="badges">
              <span class="badge badge-library">In library</span>
            </span>
          )}
        </span>
        <span class="grid-text">
          <span class="grid-title clamp-2">{it.name}</span>
          {source && <span class="grid-subtitle ellipsis">{source}</span>}
          {also && (
            <span class="grid-subtitle clamp-2 tn-nv-also" data-testid="novel-popular-also">
              {also}
            </span>
          )}
        </span>
      </button>
    </div>
  );
}

/**
 * The virtualized grid and its end (the next pages load as the end comes within about two screens). Gets the pager's
 * state as plain props: @preact/signals skips re-rendering a component whose props are unchanged, and the pager
 * object itself never changes.
 */
function PopularGrid(props: { tiles: readonly NovelTile<BrowseItem>[]; count: number; loading: boolean; hasMore: boolean; rounds: number; onMore: () => void; names: ReadonlyMap<string, string> }): VNode {
  const scroller = useScroller();
  const keys = libraryKeys.value;
  const [width, setWidth] = useState(() => scroller.current?.clientWidth || 440);
  useLayoutEffect(() => {
    const sc = scroller.current;
    if (!sc) return;
    const set = (): void => {
      if (sc.clientWidth > 0) setWidth(sc.clientWidth);
    };
    set();
    const ro = new ResizeObserver(set);
    ro.observe(sc);
    return () => ro.disconnect();
  }, []);

  const { tiles, count } = props;
  const sentinel = useRef<HTMLDivElement>(null);
  const more = useRef(props.onMore);
  more.current = props.onMore;
  const paging = props.hasMore && !props.loading;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !paging) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && more.current(), { root: scroller.current, rootMargin: '0px 0px 1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [paging, count]);

  const rows = Math.ceil(count / POPULAR_COLS);
  const row = (i: number): VNode => (
    <div class="novel-grid is-comfortable tn-nv-vrow" style={{ '--cols': String(POPULAR_COLS) }}>
      {tiles.slice(i * POPULAR_COLS, i * POPULAR_COLS + POPULAR_COLS).map((t) => (
        <PopularTile key={itemKey(t.item)} it={t.item} also={t.also} inLibrary={keys.has(itemKey(t.item))} source={props.names.get(t.item.pluginId)} />
      ))}
    </div>
  );
  return (
    <>
      <div class="tn-nv-vgrid-wrap" data-testid="novel-popular-grid" data-tiles={count} data-pages={props.rounds}>
        <VirtualList count={rows} rowHeight={popularRowHeight(width)} overscan={4} renderRow={row} rowKey={(i) => i} />
      </div>
      <div ref={sentinel} class="tn-nv-more" data-testid="novel-popular-more">
        {props.loading ? <Spinner /> : props.hasMore ? null : <span class="list-footnote">End of the list</span>}
      </div>
    </>
  );
}

/** First error to explain an all-failed list: offline first. */
function explain(errors: readonly unknown[]): UiError {
  const all = errors.map(toUiError);
  return all.find((e) => e.offline) ?? all[0] ?? { code: 'NETWORK', message: 'Couldn’t load.', retryable: true, offline: false };
}

export function NovelPopularScreen(): VNode {
  const all = sources.value;
  const languages = settings.value.languages;
  const hideMtl = hidesMachineTranslated(settings.value);
  const inLanguages = useMemo(() => orderedSources(all, languages), [all, languages]);
  // Sources self-healing found broken (src/ui/heal) stay out until they work again.
  const broken = healHidden.value.novels;
  const list = useMemo(() => discoverySources(inLanguages, hideMtl).filter((s) => !broken.includes(s.id)), [inLanguages, hideMtl, broken]);
  const names = useMemo(() => new Map(all.map((s) => [s.id, s.name] as const)), [all]);
  const setKey = list.map((s) => s.id).join(',');
  const [round, setRound] = useState(0);
  const [, setTick] = useState(0);
  const [pager, setPager] = useState<MultiSourcePager<BrowseItem> | null>(null);
  /** Pull to refresh waits for the new first pages. */
  const refreshed = useRef<(() => void)[]>([]);

  useEffect(() => {
    let live = true;
    const p = createMultiSourcePager<BrowseItem>({
      sources: list.map((s) => s.id),
      fetch: async (pluginId, page) => {
        if (!live) return null;
        // quiet: listing isn't "using" the source (tools/v1-novel-browse.ts core patch), like the home's rows.
        const args = { pluginId, page, mode: 'popular' as const, quiet: true };
        return bridge().call('browse.list', args, { timeoutMs: 45_000 });
      },
      onResult: (id, err) => recordSourceHealth(id, err === undefined ? undefined : toUiError(err)),
      onChange: () => live && setTick((n) => n + 1),
    });
    setPager(p);
    void p.more().finally(() => {
      if (!live) return;
      for (const done of refreshed.current.splice(0)) done();
    });
    return () => {
      live = false;
      p.cancel();
    };
  }, [setKey, round]);

  const refresh = (): Promise<void> =>
    new Promise<void>((resolve) => {
      refreshed.current.push(resolve);
      setRound((n) => n + 1);
    });

  let body: VNode;
  if (list.length === 0)
    body = (
      <EmptyState
        icon="puzzlepiece.extension"
        title="No Sources"
        message={inLanguages.length > 0 ? 'Your sources are all machine-translated, and Hide Machine-Translated Sources is on (Settings › Web Novels).' : 'Add sources in Extensions to see what’s popular.'}
        testId="novel-popular-no-sources"
      />
    );
  else if (!pager || (pager.tiles.length === 0 && (pager.loading || pager.rounds === 0))) body = <SkeletonGrid count={9} columns={POPULAR_COLS} />;
  else if (pager.failedAll) body = <ErrorState error={explain(pager.errors)} onRetry={() => setRound((n) => n + 1)} />;
  else if (pager.tiles.length === 0) body = <EmptyState icon="flame" title="Nothing Popular Yet" message="Your sources have nothing to list right now. Pull down to try again." testId="novel-popular-empty" />;
  else body = <PopularGrid tiles={pager.tiles} count={pager.tiles.length} loading={pager.loading} hasMore={pager.hasMore} rounds={pager.rounds} onMore={() => void pager.more()} names={names} />;

  return (
    <Screen title="Popular" back testId="screen-novel-popular" onRefresh={refresh}>
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
