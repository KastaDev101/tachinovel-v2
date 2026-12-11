/**
 * Manhwa search across the Browse group's sources and a genre's grid (moved out of discover.tsx into the Browse script,
 * ui-manga-browse.js, 2026-12-11, so ui-manga.js keeps its budget; routes reach them through more.tsx's lazy
 * screens). Both grids are one tile per series (discover.tsx useMergedGrid) and take the chapter-count filter
 * (count-controls.tsx: one range for search, one for genre grids, each kept).
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, Row, SearchField, Section, Spinner } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { queryMatches } from '../discover/series-match.ts';
import { rangeLabel, setCountFilter, type CountScreen } from '../discover/count-filter.ts';
import { setMangaBrowseGroup } from './browse-group.ts';
import { DemoNote } from './common.tsx';
import { COUNTING_PAGE_LIMIT, CountControls, useTileCounts } from './count-controls.tsx';
import { genreLookup, GridTile, type Grid, list, listingFor, useBrowseScope, useMergedGrid } from './discover.tsx';
import { genreRequest } from './genre-grid.ts';
import { GroupChips } from './group-chips.tsx';
import { loadMangaLibrary, loadMangaSources, mangaLibrary, mangaSources } from './data.ts';
import { mangaPrefs } from './prefs.ts';
import { readRecent, withRecent, writeRecent } from './recent-searches.ts';
import { GROUP_LABEL, type BrowseGroup } from './source-groups.ts';

/** The mode switcher (hidden while General is the only mode with sources). */
function BrowseModes(props: { groups: readonly BrowseGroup[]; group: BrowseGroup }): VNode | null {
  if (props.groups.length < 2) return null;
  return <GroupChips groups={props.groups} value={props.group} onChange={setMangaBrowseGroup} label="Browse" testId="manga-browse-groups" />;
}

/** A merged grid with the chapter-count filter of its screen type (`screen`). */
function MergedGrid(props: { grid: Grid; empty: VNode; testId: string; screen: CountScreen }): VNode {
  const { grid } = props;
  const view = useTileCounts(props.screen, grid.tiles);
  const sentinel = useRef<HTMLDivElement>(null);
  const cb = useRef(grid.more);
  cb.current = grid.more;
  // With a count filter on, more pages wait while many tiles are still being counted.
  const paging = grid.hasMore && !grid.loading && (!view.range || view.counting < COUNTING_PAGE_LIMIT);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !paging) return;
    const io = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && cb.current(), { rootMargin: '600px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [paging, grid.tiles?.length, view.items?.length]);
  const controls = <CountControls screen={props.screen} view={view} testId="manga-count" />;
  const tiles = view.items;
  if (!tiles && grid.error) return <ErrorState error={grid.error} onRetry={grid.reload} />;
  if (!tiles) return <SkeletonGrid count={9} columns={3} />;
  if (tiles.length === 0) {
    if (view.range && (grid.tiles?.length ?? 0) > 0) {
      // Everything so far failed the range: keep paging (the sentinel), or say nothing passed.
      const more = grid.loading || grid.hasMore;
      return (
        <>
          {controls}
          {more ? (
            <div ref={sentinel} class="mg-more" data-testid="manga-count-looking">
              <Spinner />
              <span class="list-footnote">Looking for series with {rangeLabel(view.range, 'ch', true).replace(/^E/, 'e')}…</span>
            </div>
          ) : (
            <EmptyState icon="number" title="No Series Match" message={`None of these have ${rangeLabel(view.range, 'ch', true).replace(/^E/, 'e')}.`} action={{ label: 'Clear Filter', onClick: () => setCountFilter(props.screen, null) }} testId="manga-count-empty" />
          )}
        </>
      );
    }
    if (grid.loading) return <SkeletonGrid count={9} columns={3} />;
    // Nothing kept yet but more pages (a genre grid drops series without the genre, genre-grid.ts): keep looking.
    if (grid.hasMore && !grid.error)
      return (
        <div ref={sentinel} class="mg-more" data-testid="manga-grid-looking">
          <Spinner />
        </div>
      );
    return grid.error ? <ErrorState error={grid.error} onRetry={grid.reload} /> : props.empty;
  }
  return (
    <>
      {controls}
      <div class="novel-grid is-comfortable" style={{ '--cols': '3' }} data-testid={props.testId} data-tiles={tiles.length}>
        {tiles.map((g) => (
          <GridTile key={g.key} g={g} {...(view.range ? { counting: true } : {})} />
        ))}
      </div>
      <div ref={sentinel} class="mg-more">
        {grid.loading ? <Spinner /> : grid.hasMore ? null : <span class="list-footnote">End of the list</span>}
      </div>
    </>
  );
}

/** "Results from 5 of 6 sources", and (tap) the sources that couldn't be searched, with why. */
function SourcesLine({ grid }: { grid: Grid }): VNode | null {
  const [open, setOpen] = useState(false);
  const all = grid.sources;
  if (all.length < 2) return null;
  const ok = all.filter((s) => s.state === 'ok').length;
  const waiting = all.filter((s) => s.state === 'loading').length;
  const failed = all.filter((s) => s.state === 'error');
  return (
    <div class="mg-gs-line" data-testid="manga-gs-sources">
      <span class="mg-gs-count tabular">
        Results from {ok} of {all.length} sources{waiting > 0 ? ` · ${waiting} still searching` : ''}
      </span>
      {failed.length > 0 && (
        <>
          <button type="button" class="mg-gs-fails tap tap-dim" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="manga-gs-failed">
            {failed.length} couldn’t be searched
            <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} />
          </button>
          {open && (
            <ul class="mg-gs-errors" data-testid="manga-gs-errors">
              {failed.map((s) => (
                <li key={s.id}>
                  <strong>{s.name}</strong>: {s.error?.offline ? 'No connection' : s.error?.message || 'Didn’t answer'}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

/**
 * Search every source of the Browse mode at once: one grid, one tile per series. Library matches first (typo-tolerant:
 * "lantren" finds "Lantern"), then exact titles, preferred sources and the rest, streaming in. Recent searches show
 * while the field is empty.
 */
export function MangaGlobalSearchScreen(props: { query?: string }): VNode {
  const [text, setText] = useState(props.query ?? '');
  const [query, setQuery] = useState(props.query ?? '');
  const [recent, setRecent] = useState<string[]>(readRecent);
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
    if (props.query?.trim()) setRecent(writeRecent(withRecent(readRecent(), props.query)));
  }, []);
  const entries = mangaLibrary.value?.entries;
  const lib = useMemo(() => (query ? (entries ?? []).filter((e) => queryMatches(query, e.title) || (e.altTitles ?? []).some((t) => queryMatches(query, t))) : []), [query, entries]);
  const grid = useMergedGrid(query, (s) => (query ? (page) => list(s.id, { query }, page) : null), 'search', { lead: lib, query });
  const { group, groups } = useBrowseScope(true);
  const submit = (v: string): void => {
    const q = v.trim();
    setText(q);
    setQuery(q);
    if (q) setRecent(writeRecent(withRecent(recent, q)));
  };
  let body: VNode;
  if (query)
    body = (
      <>
        <SourcesLine grid={grid} />
        <MergedGrid grid={grid} screen="manga.search" testId="manga-search-grid" empty={<EmptyState icon="magnifyingglass" title="No Results" message={`Nothing for “${query}”. Try fewer words, or another spelling.`} testId="manga-gs-empty" />} />
      </>
    );
  else if (recent.length > 0)
    body = (
      <div class="grouped" data-testid="manga-recent-searches">
        <Section header="Recent Searches" headerAction={<BarButton text="Clear" onClick={() => setRecent(writeRecent([]))} testId="manga-recent-clear" />}>
          {recent.map((r) => (
            <Row key={r} title={r} leading={<Icon name="clock" size={16} class="mg-recent-icon" />} onClick={() => submit(r)} testId="manga-recent-item" />
          ))}
        </Section>
      </div>
    );
  else body = <EmptyState icon="magnifyingglass" title="Search Manhwa" message={groups.length > 1 ? `Every ${GROUP_LABEL[group]} source is searched at once.` : 'Every source is searched at once.'} />;
  return (
    <Screen
      title="Search"
      back
      testId="screen-manga-search"
      accessory={
        <div class="mg-browse-acc">
          <SearchField value={text} onInput={setText} onSubmit={submit} placeholder="Search manhwa" autoFocus={!props.query} testId="manga-gs-field" />
          <BrowseModes groups={groups} group={group} />
        </div>
      }
    >
      <DemoNote />
      {body}
    </Screen>
  );
}

/**
 * A genre's grid: every source of the Browse mode (`group`: that group instead, from a series page's genre chip, so the
 * series' own source is asked) whose genre filter has it, merged. `adult` (the old ERO genre link, kept for saved
 * routes): the popular lists of the enabled 18+ sources only (none while Show 18+ Titles is off).
 */
export function MangaGenreScreen(props: { genre: string; adult?: boolean; group?: BrowseGroup }): VNode {
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
  }, []);
  const grid = useMergedGrid(
    props.adult ? `adult:${props.genre}` : `${props.group ?? ''}:${props.genre}`,
    (s, defs) => {
      if (props.adult) {
        const listing = listingFor(s, 'popular') ?? '';
        return s.nsfw && mangaPrefs.peek().adult ? (page) => list(s.id, { listing }, page) : null;
      }
      // Only sources whose genre filter has it exactly; every answer checked against each series' genres (genre-grid.ts).
      const listing = listingFor(s, 'popular') ?? '';
      return genreRequest(s.id, defs, props.genre, { list: (sid, filters, page) => list(sid, { listing, filters }, page), lookup: genreLookup });
    },
    props.adult ? 'all' : 'genre',
    props.group && !props.adult ? { group: props.group } : {},
  );
  return (
    <Screen title={props.genre} back testId="screen-manga-genre">
      <DemoNote />
      {!props.adult && <GenreCoverage grid={grid} genre={props.genre} />}
      <MergedGrid
        grid={grid}
        screen="manga.genre"
        testId="manga-genre-grid"
        empty={
          !props.adult && grid.sources.length === 0 && grid.skipped.length > 0 ? (
            <EmptyState icon="book" title="No Source Has This Genre" message={`None of the sources here can list ${props.genre} series.`} testId="manga-genre-none" />
          ) : (
            <EmptyState icon="book" title="Nothing Here Yet" message={`No ${props.genre} series right now.`} testId="manga-genre-empty" />
          )
        }
      />
    </Screen>
  );
}

/**
 * Which sources a genre grid used: "From 4 sources · Not on 2" and (tap) the ones left out because their genre filter
 * doesn't have this genre (genre-grid.ts: never asked, so they can't put other series here).
 */
function GenreCoverage({ grid, genre }: { grid: Grid; genre: string }): VNode | null {
  const [open, setOpen] = useState(false);
  const used = grid.sources.length;
  const left = grid.skipped;
  if (left.length === 0 || used + left.length < 2) return null;
  return (
    <div class="mg-gs-line" data-testid="manga-genre-coverage">
      <span class="mg-gs-count tabular">
        From {used} source{used === 1 ? '' : 's'}
      </span>
      <button type="button" class="mg-gs-fails tap tap-dim" aria-expanded={open} onClick={() => setOpen(!open)} data-testid="manga-genre-missing">
        Not on {left.length}
        <Icon name={open ? 'chevron.up' : 'chevron.down'} size={11} />
      </button>
      {open && (
        <ul class="mg-gs-errors" data-testid="manga-genre-missing-list">
          {left.map((s) => (
            <li key={s.id}>
              <strong>{s.name}</strong>: no {genre} genre to list
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
