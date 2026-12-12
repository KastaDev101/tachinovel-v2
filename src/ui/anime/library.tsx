/**
 * Anime › Library: the user's lists as tabs (Watching · Plan to Watch · Completed · Paused · Dropped to start; Anime ›
 * More › Lists makes, renames, reorders and deletes them), a cover grid with
 * the next episode on each cover and how far into it. Select (or a long-press) enters select mode: check circles,
 * All / Invert, and a toolbar: Watched, Unwatched, List, Download (unwatched episodes), Migrate, Remove (with Undo).
 * On top: New Episodes of the shows in the library (there is no Updates tab; "See All" opens the full list by day)
 * and Continue Watching.
 * A show whose source is no longer installed (removed by hand, or parked out of the app file) stays with its progress,
 * labelled "Source removed": tapping it offers Migrate (to the same show on another source) or Remove from Library.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, SearchField } from '@v1/ui/components/controls.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { UnderlineTab } from '@v1/ui/screens/library.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { tabBarHidden } from '@v1/ui/state/ui.ts';
import type { AnimeLibraryEntry, AnimeList, AnimeUpdateEntry } from '../../core/anime/contract.ts';
import { DiscoverRow } from '../discover/home.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { selectAnimeTab } from '../shell/sections.ts';
import { goneItems, SOURCE_REMOVED } from '../shell/source-removed.ts';
import { AnimeGrid, animeImage, DemoNote, nameOf, Poster, ProgressBar, relSeconds, useAnimeReselect, useAsync, type TileItem } from './common.tsx';
import { animeCall, animeChanged, animeLibrary, animeListName, animeLists, animeNewEpisodes, animeSources, animeVersion, countNewAnime, currentAnimeLists, loadAnimeLibrary, loadAnimeSources } from './data.ts';
import { playEpisode } from './player.ts';
import { afterAnimeUpdateCheck } from './downloads.ts';
import { newFilterRequest } from '../shell/new-chapters.ts';
import { downloadUnwatched, markShowsWatched, selectionToast } from './library-select.ts';
import { invertKeys } from '../shell/select-range.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { CountBar } from '../discover/count-bar.tsx';
import { countFilters, countPasses, rangeLabel, setCountFilter } from '../discover/count-filter.ts';
import { CountFilterSheet } from '../discover/count-sheet.tsx';
import { maxAgeFor, useCountView } from '../discover/count-ui.tsx';
import { animeCountJob, animeCounts, libraryAnimeCount } from './counts.ts';
import { updateCheckText } from '../shell/update-result.ts';
import { AnimeLibraryOptionsLazy } from './more.tsx';
import { readAnimeView, saveAnimeView, showMatches, showPasses, sortShows, type AnimeView } from './library-view.ts';

const LIST_KEY = 'tachinovel.v2.anime.libraryList';

/** The last-open tab's list id (checked against the lists when shown: a deleted one falls back to the first tab). */
function savedList(): AnimeList {
  try {
    return localStorage.getItem(LIST_KEY) ?? 'watching';
  } catch {
    return 'watching';
  }
}

const ref = (e: Pick<AnimeLibraryEntry, 'sourceId' | 'key'>): string => `${e.sourceId}\u0001${e.key}`;

function tileOf(e: AnimeLibraryEntry, gone = false): TileItem & { lib: AnimeLibraryEntry; gone: boolean } {
  const left = e.episodes ? Math.max(0, e.episodes - e.watched) : undefined;
  const sub = gone
    ? SOURCE_REMOVED
    : e.list === 'completed' ? `${e.watched} watched` : e.nextEpisode !== undefined ? `Up next: Episode ${e.nextEpisode}` : left === 0 ? 'All watched' : e.watched ? `${e.watched} watched` : 'Not started';
  return {
    id: ref(e),
    sourceId: e.sourceId,
    entry: { key: e.key, title: e.title, ...(e.group ? { group: e.group } : {}), ...(e.cover ? { cover: e.cover } : {}), ...(e.format ? { format: e.format } : {}), ...(e.year ? { year: e.year } : {}), ...(e.episodes !== undefined ? { episodes: e.episodes } : {}) },
    sub,
    ...(e.nextEpisode !== undefined && e.list !== 'completed' && !gone ? { badge: `EP ${e.nextEpisode}` } : {}),
    ...(e.nextProgress !== undefined ? { progress: e.nextProgress } : {}),
    lib: e,
    gone,
  };
}

export function AnimeLibraryScreen(): VNode {
  const lib = animeLibrary.value;
  const [error, setError] = useState<ReturnType<typeof toUiError> | null>(null);
  const lists = animeLists.value ?? currentAnimeLists();
  const [wanted, setListState] = useState<AnimeList>(savedList);
  const list = lists.some((l) => l.id === wanted) ? wanted : (lists[0]?.id ?? 'watching');
  const listName = animeListName(list, lists);
  // Continue Watching sits on Watching's tab (on the first tab once Watching is deleted).
  const continueList = lists.some((l) => l.id === 'watching') ? 'watching' : (lists[0]?.id ?? 'watching');
  // Sort & Filter (library-view.ts), search, and the sheet.
  const [view, setViewState] = useState<AnimeView>(readAnimeView);
  const setView = (patch: Partial<AnimeView>): void => {
    const next = { ...view, ...patch };
    setViewState(next);
    saveAnimeView(next);
  };
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const q = search.trim().toLowerCase();
  // A restore brought the backup's last-open list (and sort and filters) back.
  useEffect(
    () =>
      onBackupRestored(() => {
        setListState(savedList());
        setViewState(readAnimeView());
      }),
    [],
  );
  /** Select mode: the picked tile ids (null = not selecting). */
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const selecting = selected !== null;
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabBarHidden.value = selecting;
  }, [selecting]);
  useEffect(
    () => () => {
      tabBarHidden.value = false;
    },
    [],
  );
  useAnimeReselect('library', scroller);
  // A tapped update notification: back to the top, where the New Episodes row is.
  const request = newFilterRequest.value;
  useEffect(() => {
    if (request?.section === 'anime') scroller.current?.scrollTo({ top: 0 });
  }, [request]);

  useEffect(() => {
    if (!animeLibrary.peek())
      void loadAnimeLibrary()
        .then(() => setError(null))
        .catch((err: unknown) => setError(toUiError(err)));
  }, []);

  // New episodes of library shows (the last week, not watched yet): the row on top and the tab's badge.
  const version = animeVersion.value;
  const updates = useAsync(() => animeCall<AnimeUpdateEntry[]>('anime.updates.list'), [version]);
  const fresh = useMemo(() => (updates.data ?? []).filter((u) => !u.watched && u.at * 1000 > Date.now() - 7 * 86400_000), [updates.data]);
  useEffect(() => {
    // The badge: found since New Episodes was last opened, not watched (the row shows the whole last week).
    if (updates.data) animeNewEpisodes.value = countNewAnime(updates.data);
  }, [fresh, updates.data]);

  const setList = (l: AnimeList): void => {
    setListState(l);
    try {
      localStorage.setItem(LIST_KEY, l);
    } catch {
      // kept for this run
    }
  };

  // The episode-count filter (count-filter.ts): a show counted out of the range isn't counted in its tab either.
  const range = countFilters.value['anime.library'] ?? null;
  const countAge = maxAgeFor(range);
  const countVersion = animeCounts.version.value;
  const [countOpen, setCountOpen] = useState(false);
  const freshRefs = useMemo(() => new Set(fresh.map(ref)), [fresh]);
  // Shows from a source that is gone ("Source removed"): kept with their progress, not playable.
  const srcList = animeSources.value;
  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
  }, []);
  const gone = useMemo(() => new Set(goneItems(lib ?? [], srcList ? new Set(srcList.map((s) => s.id)) : null).map(ref)), [lib, srcList]);
  const passes = (e: AnimeLibraryEntry): boolean => showPasses(e, view.filters, { ref: ref(e), fresh: freshRefs, gone });
  // What each tab would show under the filters (and the episode-count range).
  const counts = useMemo(() => {
    const c: Record<AnimeList, number> = {};
    for (const e of lib ?? []) if (passes(e) && (!range || countPasses(range, libraryAnimeCount(e, countAge)) !== false)) c[e.list] = (c[e.list] ?? 0) + 1;
    return c;
  }, [lib, range, countVersion, view.filters, freshRefs, gone]);
  // Searching, New Since Last Check and Source Missing look through every list.
  const everyList = q !== '' || view.filters.includes('new') || view.filters.includes('gone');
  const all = useMemo(
    () => sortShows((lib ?? []).filter((e) => (everyList || e.list === list) && showMatches(e, q) && passes(e)), view.sort, view.reverse).map((e) => tileOf(e, gone.has(ref(e)))),
    [lib, list, gone, everyList, q, view, freshRefs],
  );
  // Under a range: shows whose count passes and those still being counted ("Counting…"; a gone source can't be).
  const countView = useCountView(animeCounts, 'anime.library', all, (t, age) => ({ count: libraryAnimeCount(t.lib, age), job: t.gone ? null : animeCountJob(t.lib.sourceId, t.lib.key) }));
  const shown = range
    ? (countView.items ?? all).map((t) => {
        const c = libraryAnimeCount(t.lib, countAge);
        return { ...t, sub: c !== undefined ? `${c} ep${c === 1 ? '' : 's'} · ${t.sub ?? ''}` : `Counting… · ${t.sub ?? ''}` };
      })
    : all;
  // Continue Watching: started episodes first, newest first (the Watching list only, else the first list).
  const resume = useMemo(
    () =>
      (lib ?? [])
        .filter((e) => e.list === continueList && e.nextEpisode !== undefined && e.lastWatchedAt && !gone.has(ref(e)))
        .sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0))
        .slice(0, 10),
    [lib, gone, continueList],
  );

  /** A show from a source that's gone: migrate it (watched marks, bookmarks, list and history follow), or remove it. */
  async function sourceRemoved(item: TileItem): Promise<void> {
    const e = (item as ReturnType<typeof tileOf>).lib;
    const i = await actionSheet({ title: item.entry.title.english ?? e.name, message: 'Its source was removed. The show stays here with your progress.', actions: [{ title: 'Migrate to Another Source' }, { title: 'Remove from Library', destructive: true }] });
    if (i === 0) pushV2({ name: 'anime', to: { screen: 'migrate', sourceId: e.sourceId, key: e.key, title: e.name || nameOf(e.title) } });
    else if (i === 1) await removeShows([e]);
  }

  /** Remove at once (optimistic), with Undo putting each back on its list. */
  async function removeShows(list: readonly AnimeLibraryEntry[]): Promise<void> {
    if (!list.length) return;
    const out = new Set(list.map(ref));
    const before = animeLibrary.peek();
    if (before) animeLibrary.value = before.filter((e) => !out.has(ref(e)));
    try {
      for (const e of list) await animeCall('anime.library.remove', { sourceId: e.sourceId, key: e.key });
      showToast(list.length === 1 ? 'Removed from library' : `Removed ${list.length} shows`, {
        undo: () =>
          void (async () => {
            for (const e of list) await animeCall('anime.library.add', { sourceId: e.sourceId, entry: { key: e.key, title: e.title, ids: e.ids, ...(e.cover ? { cover: e.cover } : {}) }, list: e.list });
            animeChanged();
          })().catch(() => errorToast('Couldn’t put them back')),
      });
      animeChanged();
    } catch {
      errorToast('Couldn’t change the library');
      void loadAnimeLibrary().catch(() => undefined);
    }
  }

  const toggleSel = (id: string): void =>
    setSelected((cur) => {
      const n = new Set(cur ?? []);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const picked = (): AnimeLibraryEntry[] => shown.filter((it) => selected?.has(it.id)).map((it) => it.lib);
  /** A bulk action: select mode ends, the action runs, a toast says what it did. */
  async function bulk(run: (list: AnimeLibraryEntry[]) => Promise<string | null>): Promise<void> {
    const sel = picked();
    if (!sel.length || busy) return;
    setBusy(true);
    setSelected(null);
    try {
      const msg = await run(sel);
      if (msg) showToast(msg);
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
      animeChanged();
    }
  }
  const moveTo = (): Promise<void> =>
    bulk(async (sel) => {
      const others = lists.filter((l) => l.id !== list);
      const j = await actionSheet({ title: sel.length === 1 ? `Move ${sel[0]?.name ?? ''} to` : `Move ${sel.length} shows to`, actions: others.map((l) => ({ title: l.name })) });
      const to = others[j];
      if (!to) return null;
      for (const e of sel) await animeCall('anime.library.setList', { sourceId: e.sourceId, key: e.key, list: to.id });
      return `Moved to ${to.name}`;
    });
  const migrate = (): void => {
    const sel = picked();
    const one = sel[0];
    if (!one) return;
    setSelected(null);
    pushV2({ name: 'anime', to: { screen: 'migrate', sourceId: one.sourceId, key: one.key, title: one.name, ...(sel.length > 1 ? { keys: sel.map(ref) } : {}) } });
  };

  /** The update check (pull to refresh, ⋯ › Update Library: the background run's code path), then what it found. */
  async function checkUpdates(): Promise<void> {
    const r = await animeCall<{ newChapters?: number; failed?: number }>('anime.updates.check').catch(() => null);
    await loadAnimeLibrary().catch((e: unknown) => setError(toUiError(e)));
    animeChanged();
    void afterAnimeUpdateCheck();
    if (r) showToast(updateCheckText(r, 'episode', 'show'));
    else errorToast('Couldn’t check for new episodes');
  }
  const [updating, setUpdating] = useState(false);
  /** ⋯ (the same set as Web Novels' and Manhwa's): Update Library, Select, New Episodes by date, Search All Sources. */
  async function moreMenu(): Promise<void> {
    const has = shown.length > 0;
    const acts: { title: string; run: () => void }[] = [
      ...((lib?.length ?? 0) > 0
        ? [
            {
              title: 'Update Library',
              run: () => {
                if (updating) return;
                setUpdating(true);
                showToast('Checking for new episodes…');
                void checkUpdates().finally(() => setUpdating(false));
              },
            },
          ]
        : []),
      ...(has ? [{ title: 'Select Shows', run: () => setSelected(new Set()) }] : []),
      { title: 'New Episodes by Date', run: () => pushV2({ name: 'anime', to: { screen: 'updates' } }) },
      { title: 'Search All Sources', run: () => pushV2({ name: 'anime', to: { screen: 'search', ...(search.trim() ? { query: search.trim() } : {}) } }) },
    ];
    const i = await actionSheet({ actions: acts.map((a) => ({ title: a.title })) });
    acts[i]?.run();
  }

  let body: VNode;
  if (!lib && error) body = <ErrorState error={error} onRetry={() => void loadAnimeLibrary().then(() => setError(null), (e: unknown) => setError(toUiError(e)))} />;
  else if (!lib) body = <SkeletonGrid count={9} columns={3} />;
  else if (lib.length === 0)
    body = <EmptyState icon="tv" title="Your Anime Library" message="Add shows from Browse and they live here, with your next episode on each cover." action={{ label: 'Browse', onClick: () => selectAnimeTab('browse') }} testId="anime-library-empty" />;
  else
    body = (
      <>
        <DiscoverRow
          title="New Episodes"
          items={fresh.slice(0, 20)}
          testId="anime-new-episodes"
          onMore={() => pushV2({ name: 'anime', to: { screen: 'updates' } })}
          render={(u) => (
            <button
              type="button"
              class="an-tile tap tap-dim"
              key={`${u.sourceId}:${u.key}:${u.episode}:${u.audio ?? ''}`}
              onClick={() => void playEpisode({ sourceId: u.sourceId, key: u.key, episode: u.episode, name: u.name, cover: u.cover, mal: u.ids.mal })}
              data-testid="anime-new-episode"
            >
              <Poster src={animeImage(u.sourceId, u.cover)}>
                <span class="an-badge tabular">EP {u.episode}</span>
              </Poster>
              <span class="an-tile-title">{u.name || nameOf(u.title)}</span>
              <span class="an-tile-sub ellipsis">
                {u.audio === 'dub' ? 'Dub · ' : ''}
                {relSeconds(u.at)}
              </span>
            </button>
          )}
        />
        {list === continueList && resume.length > 0 && (
          <section class="an-shelf" data-testid="anime-continue">
            <h2 class="an-shelf-title">Continue Watching</h2>
            <div class="an-hrow hscroll">
              {resume.map((e) => (
                <button type="button" class="an-cw tap tap-dim" key={ref(e)} onClick={() => e.nextEpisode !== undefined && void playEpisode({ sourceId: e.sourceId, key: e.key, episode: e.nextEpisode, name: e.name, cover: e.cover, mal: e.ids.mal })} data-testid="anime-continue-item">
                  <Poster src={animeImage(e.sourceId, e.banner ?? e.cover)} class="is-wide">
                    <span class="an-cw-play">
                      <Icon name="play.fill" size={16} />
                    </span>
                    <ProgressBar value={e.nextProgress} class="is-cover" />
                  </Poster>
                  <span class="an-tile-title ellipsis">{e.group?.name || e.name}</span>
                  <span class="an-tile-sub">Episode {e.nextEpisode}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {all.length > 0 && !selecting && <CountBar view={countView} unit="ep" onEdit={() => setCountOpen(true)} onClear={() => setCountFilter('anime.library', null)} testId="anime-library-count" />}
        {range && all.length > 0 && shown.length === 0 ? (
          <EmptyState icon="number" title="No Shows Match" message={`Nothing in ${listName} has ${rangeLabel(range, 'ep', true).replace(/^E/, 'e')}.`} action={{ label: 'Clear Filter', onClick: () => setCountFilter('anime.library', null) }} testId="anime-library-count-empty" />
        ) : shown.length === 0 && q ? (
          <EmptyState icon="magnifyingglass" title="No Results" message={`Nothing in your library matches “${search.trim()}”.`} testId="anime-library-search-empty" />
        ) : shown.length === 0 && view.filters.length > 0 ? (
          <EmptyState icon="line.3.horizontal.decrease" title="Nothing Here" message="No shows match these filters." action={{ label: 'Clear Filters', onClick: () => setView({ filters: [] }) }} testId="anime-library-filter-empty" />
        ) : shown.length === 0 ? (
          <EmptyState icon="tv" title={`Nothing in ${listName}`} message="Select shows (or long-press one), then List moves them here." testId="anime-list-empty" />
        ) : (
          <AnimeGrid
            items={shown}
            testId="anime-library-grid"
            {...(selected ? { selected } : {})}
            onOpen={(it) => (selecting ? toggleSel(it.id) : (it as ReturnType<typeof tileOf>).gone ? void sourceRemoved(it) : pushV2({ name: 'anime', to: { screen: 'series', sourceId: (it as ReturnType<typeof tileOf>).lib.sourceId, key: it.entry.key } }))}
            onLongPress={(it) => (selecting ? toggleSel(it.id) : setSelected(new Set([it.id])))}
          />
        )}
      </>
    );

  const ids = shown.map((it) => it.id);
  const allPicked = selected !== null && ids.length > 0 && ids.every((k) => selected.has(k));
  const n = selected?.size ?? 0;
  const off = n === 0 || busy;
  return (
    <Screen
      title={selecting ? (n > 0 ? `${n} Selected` : 'Select Shows') : 'Library'}
      large={!selecting}
      right={
        selecting ? (
          <BarButton text="Done" bold onClick={() => setSelected(null)} testId="anime-select-done" />
        ) : (
          <>
            {(lib?.length ?? 0) > 0 && <BarButton icon="magnifyingglass" label="Search library" active={searchOpen} onClick={() => setSearchOpen(true)} testId="anime-library-search-btn" />}
            {(lib?.length ?? 0) > 0 && <BarButton icon="line.3.horizontal.decrease" label="Sort and filter" active={view.filters.length > 0 || range !== null} onClick={() => setOptionsOpen(true)} testId="anime-library-options" />}
            <BarButton icon="ellipsis" iconClass="is-vertical" label="More" onClick={() => void moreMenu()} testId="anime-library-more" />
          </>
        )
      }
      {...(selected
        ? {
            left: (
              <>
                <BarButton text={allPicked ? 'None' : 'All'} label={allPicked ? 'Select none' : 'Select all'} onClick={() => setSelected(allPicked ? new Set() : new Set(ids))} testId="anime-select-all" />
                <BarButton text="Invert" label="Invert selection" onClick={() => setSelected(new Set(invertKeys(ids, selected)))} testId="anime-select-invert" />
              </>
            ),
            overlay: (
              <div class="toolbar" role="toolbar" data-testid="anime-select-toolbar">
                <SelButton icon="checkmark.circle" label="Watched" disabled={off} onClick={() => void bulk(async (sel) => selectionToast('Marked watched', await markShowsWatched(sel, gone, true)))} testId="anime-sel-watched" />
                <SelButton icon="circle" label="Unwatched" disabled={off} onClick={() => void bulk(async (sel) => selectionToast('Marked unwatched', await markShowsWatched(sel, gone, false)))} testId="anime-sel-unwatched" />
                <SelButton icon="list.bullet" label="List" disabled={off} onClick={() => void moveTo()} testId="anime-sel-list" />
                <SelButton icon="arrow.down.circle" label="Download" disabled={off} onClick={() => void bulk(async (sel) => selectionToast('Queued', await downloadUnwatched(sel, gone)))} testId="anime-sel-download" />
                <SelButton icon="arrow.triangle.2.circlepath" label="Migrate" disabled={off} onClick={migrate} testId="anime-sel-migrate" />
                <SelButton icon="trash" label="Remove" destructive disabled={off} onClick={() => void bulk(async (sel) => (await removeShows(sel), null))} testId="anime-sel-remove" />
              </div>
            ),
          }
        : {})}
      scrollRef={scroller}
      testId="screen-anime-library"
      onRefresh={checkUpdates}
      accessory={
        lib && lib.length > 0 && !selecting ? (
          <div>
            {searchOpen && (
              <SearchField
                value={search}
                onInput={setSearch}
                onSubmit={(v) => v.trim() && pushV2({ name: 'anime', to: { screen: 'search', query: v.trim() } })}
                onCancel={() => {
                  setSearch('');
                  setSearchOpen(false);
                }}
                placeholder="Search library"
                autoFocus
                testId="anime-library-search"
              />
            )}
            {!q && (
              <div class="tabs-underline hscroll" role="tablist" data-testid="anime-list-tabs">
                <div class="tabs-underline-inner">
                  {lists.map((l) => (
                    <UnderlineTab key={l.id} label={l.name} count={counts[l.id] ?? 0} active={l.id === list} onClick={() => setList(l.id)} testId={`anime-list-${l.id}`} />
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : undefined
      }
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
      <CountFilterSheet open={countOpen} unit="ep" value={range} onApply={(r) => setCountFilter('anime.library', r)} onClose={() => setCountOpen(false)} testId="anime-library-count-sheet" />
      <Sheet open={optionsOpen} onClose={() => setOptionsOpen(false)} title="Library" detents={['fit']} testId="anime-library-sheet">
        {optionsOpen && (
          <AnimeLibraryOptionsLazy
            view={view}
            onChange={setView}
            countLabel={range ? rangeLabel(range, 'ep') : 'Any'}
            onCount={() => {
              setOptionsOpen(false);
              setCountOpen(true);
            }}
            onNewEpisodes={() => {
              setOptionsOpen(false);
              pushV2({ name: 'anime', to: { screen: 'updates' } });
            }}
          />
        )}
      </Sheet>
    </Screen>
  );
}

function SelButton(props: { icon: string; label: string; onClick: () => void; disabled?: boolean; destructive?: boolean; testId: string }): VNode {
  return (
    <button type="button" class={`toolbar-btn tap tap-dim${props.destructive ? ' is-destructive' : ''}`} onClick={props.onClick} disabled={props.disabled} data-testid={props.testId}>
      <Icon name={props.icon} size={22} />
      <span>{props.label}</span>
    </button>
  );
}
