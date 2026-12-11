/**
 * Manhwa › Library: cover grid with unread badges, categories as tabs (Default + the user's), sort and filter in a
 * sheet, search, Continue on each cover. Select (or a long-press) enters select mode: check circles on the covers,
 * All / Invert, and a toolbar for the selection: Read, Unread, Category, Download (unread chapters), Migrate,
 * Remove (with Undo).
 * A series whose source is no longer installed (removed by hand, or parked out of the app file) stays with its progress,
 * labelled "Source removed": tapping it offers Migrate (to the same series on another source) or Remove from Library.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, CheckRow, Row, SearchField, Section, Segmented, Stepper } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import type { GridNovel } from '@v1/ui/components/novel-grid.tsx';
import { WindowedGrid } from './windowed-grid.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { UnderlineTab } from '@v1/ui/screens/library.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { tabBarHidden } from '@v1/ui/state/ui.ts';
import { pushV2 } from '../shell/routes.tsx';
import { selectMangaTab } from '../shell/sections.ts';
import { DemoNote, useMangaReselect } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, mangaCall, mangaChanged, mangaFreshSeries, mangaLibrary, mangaSources } from './data.ts';
import { newFilterRequest } from '../shell/new-chapters.ts';
import { DEFAULT_VIEW, FILTERS, MAX_COLUMNS, MIN_COLUMNS, SORT_LABEL, VIEW_KEY, goneEntries, passesFilters, pickSort, readView, sortArrow, sortEntries, type Filter, type Sort, type View } from './library-view.ts';
import type { MangaLibrary, MangaLibraryEntry } from './types.ts';
import { mangaDownloads } from './downloads.ts';
import { bulkToast, downloadUnread, markSeriesRead } from './library-select.ts';
import { invertSelection, selectAllOrNone } from '../shell/select-range.ts';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { SOURCE_REMOVED } from '../shell/source-removed.ts';
import { updateCheckText } from '../shell/update-result.ts';
import { countFilters, countPasses, rangeLabel, setCountFilter } from '../discover/count-filter.ts';
import { maxAgeFor, useCountView } from '../discover/count-ui.tsx';
import { countJob, mangaCounts } from './counts.ts';
import { mangaBrowseScript } from './more.tsx';
import type { MangaBrowseUi } from './browse-entry.ts';

/** The Filter rows: what each one keeps (the footer under them says how Unread and New Since Last Check differ). */
const FILTER_LABEL: Record<Filter, string> = { unread: 'Unread', new: 'New Since Last Check', completed: 'Completed', downloaded: 'Downloaded', gone: 'Source Missing' };

type Item = GridNovel & { entry: MangaLibraryEntry; gone: boolean };

/** A library series' chapter count: the last chapter list the app saw, else a background count (count filter). */
const entryCount = (e: MangaLibraryEntry, maxAge?: number): number | undefined => (e.chapterCount !== undefined && e.chapterCount > 0 ? e.chapterCount : mangaCounts.get(`${e.sourceId}:${e.key}`, maxAge));

export { SOURCE_REMOVED, goneEntries, sortEntries };

/** The last notification request the Library acted on (newFilterRequest counts up). */
let handledRequest = 0;

export function MangaLibraryScreen(): VNode {
  const lib = mangaLibrary.value;
  const [error, setError] = useState<ReturnType<typeof toUiError> | null>(null);
  const [view, setViewState] = useState<View>(readView);
  // A restore brought the backup's sort, filters and category back.
  useEffect(() => onBackupRestored(() => setViewState(readView())), []);
  // Settings › Manhwa › Downloads › Downloaded Count on Covers (on by default).
  const dlBadges = mangaDownloads.value?.settings.badges ?? true;
  const [optionsOpen, setOptionsOpen] = useState(false);
  // The chapter-count filter (count-filter.ts): its range, and its bar and sheet from the Browse script.
  const range = countFilters.value['manga.library'] ?? null;
  const countAge = maxAgeFor(range);
  const countVersion = mangaCounts.version.value;
  const [countOpen, setCountOpen] = useState(false);
  const countUi = useBrowseUi(range !== null || countOpen);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  /** Select mode: the selected "sourceId:key"s (null = not selecting). */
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
  useMangaReselect('library', scroller);

  const load = async (): Promise<void> => {
    try {
      await loadMangaLibrary();
      setError(null);
      // Pull to refresh also looks for new chapters (the engine's update check), then shows the new counts and says
      // what it found (a pull never ends in silence).
      if (mangaLibrary.peek()?.entries.length) await checkUpdates();
    } catch (err) {
      setError(toUiError(err));
    }
  };
  /** The update check (pull to refresh, ⋯ › Update Library): the new counts, then a toast with what it found. */
  async function checkUpdates(): Promise<void> {
    const r = await mangaCall<{ newChapters?: number; failed?: number }>('manga.updates.check').catch(() => null);
    mangaChanged();
    if (r) showToast(updateCheckText(r));
    else errorToast('Couldn’t check for new chapters');
  }
  const [updating, setUpdating] = useState(false);
  /** ⋯ (the same set as Web Novels' and Anime's): Update Library, Select, New Chapters by date, Search All Sources. */
  async function moreMenu(): Promise<void> {
    const has = (lib?.entries.length ?? 0) > 0;
    const acts: { title: string; run: () => void }[] = [
      ...(has
        ? [
            {
              title: 'Update Library',
              run: () => {
                if (updating) return;
                setUpdating(true);
                showToast('Checking for new chapters…');
                void checkUpdates().finally(() => setUpdating(false));
              },
            },
            { title: 'Select Series', run: () => setSelected(new Set()) },
          ]
        : []),
      { title: 'New Chapters by Date', run: () => pushV2({ name: 'mangaUpdates' }) },
      { title: 'Search All Sources', run: () => pushV2({ name: 'mangaSearch', ...(search.trim() ? { query: search.trim() } : {}) }) },
    ];
    const i = await actionSheet({ actions: acts.map((a) => ({ title: a.title })) });
    acts[i]?.run();
  }
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
    if (!mangaLibrary.peek())
      void loadMangaLibrary()
        .then(() => setError(null))
        .catch((err: unknown) => setError(toUiError(err)));
  }, []);

  const setView = (patch: Partial<View>): void => {
    const next = { ...view, ...patch };
    setViewState(next);
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify(next));
    } catch {
      // kept for this run
    }
  };
  // A tapped update notification: New Chapters on (only), search closed. Each request once, also on a cold start.
  const request = newFilterRequest.value;
  useEffect(() => {
    if (request?.section !== 'manga' || request.n <= handledRequest) return;
    handledRequest = request.n;
    setSearch('');
    setSearchOpen(false);
    setView({ filters: ['new'] });
  }, [request]);

  const cats = lib?.categories ?? [];
  const category = cats.some((c) => c.id === view.category) ? view.category : '';
  // Sort and filter's Filter rows; the category counts follow them (what each tab would show).
  const f = view.filters;
  const fresh = mangaFreshSeries.value;
  // New Since Last Check and Source Missing look through the whole library, whatever category is open.
  const newOnly = f.includes('new') || f.includes('gone');
  const srcList = mangaSources.value;
  const gone = useMemo(() => goneEntries(lib?.entries ?? [], srcList ? new Set(srcList.map((s) => s.id)) : null), [lib, srcList]);
  const passes = (e: MangaLibraryEntry): boolean => passesFilters(e, f, { fresh, gone });
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of lib?.entries ?? []) {
      // A series counted out of the range isn't counted in its tab (one still being counted is).
      if (!passes(e) || (range && countPasses(range, entryCount(e, countAge)) === false)) continue;
      if (e.categoryIds.length === 0) m.set('', (m.get('') ?? 0) + 1);
      for (const c of e.categoryIds) m.set(c, (m.get(c) ?? 0) + 1);
    }
    return m;
  }, [lib, f, fresh, gone, range, countVersion]);

  const q = search.trim().toLowerCase();
  const items: Item[] = useMemo(() => {
    // Searching and New Chapters look through the whole library, whatever category is open.
    let list = (lib?.entries ?? []).filter((e) => (q || newOnly ? true : cats.length === 0 || (category === '' ? e.categoryIds.length === 0 : e.categoryIds.includes(category))));
    if (q) list = list.filter((e) => e.title.toLowerCase().includes(q) || (e.author ?? '').toLowerCase().includes(q));
    list = list.filter(passes);
    return sortEntries(list, view.sort, view.reverse).map((e) => {
      const k = `${e.sourceId}:${e.key}`;
      const g = gone.has(k);
      // tm-…: brought in from a Tachimanga backup with no source here (manga.import.tachimanga)
      let subtitle = g ? (e.sourceId.startsWith('tm-') ? 'Source missing' : SOURCE_REMOVED) : e.lastChapterTitle;
      // A chapter-count filter or sort: each series' count (or "Counting…" until it's known).
      if (!g && (range || view.sort === 'chapters')) {
        const c = entryCount(e, countAge);
        subtitle = c !== undefined ? `${c} chapter${c === 1 ? '' : 's'}` : range ? 'Counting…' : subtitle;
      }
      return { key: k, name: e.title, cover: e.cover, ...(subtitle ? { subtitle } : {}), entry: e, gone: g };
    });
  }, [lib, category, view, q, cats.length, gone, fresh, range, countVersion]);
  // Under a range: the series whose count passes, and those still being counted (a gone source can't be counted).
  const countView = useCountView(mangaCounts, 'manga.library', items, (it, age) => ({ count: entryCount(it.entry, age), job: it.gone ? null : countJob(it.entry) }));
  const visible = countView.items ?? items;

  const toggleSel = (k: string): void =>
    setSelected((cur) => {
      const n = new Set(cur ?? []);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });
  const open = (it: Item): void => {
    if (selecting) toggleSel(it.key);
    else if (it.gone) void sourceRemoved(it);
    else pushV2({ name: 'mangaSeries', sourceId: it.entry.sourceId, key: it.entry.key, preview: it.entry });
  };

  /** A series from a source that's gone: migrate it (read chapters, bookmarks, categories and history follow), or remove it. */
  async function sourceRemoved(it: Item): Promise<void> {
    const e = it.entry;
    const i = await actionSheet({ title: e.title, message: `${e.sourceId.startsWith('tm-') ? 'Its Tachimanga source isn’t here' : 'Its source was removed'}. The series stays here with your progress.`, actions: [{ title: 'Migrate to Another Source' }, { title: 'Remove from Library', destructive: true }] });
    if (i === 0) pushV2({ name: 'mangaMigrate', sourceId: e.sourceId, key: e.key, title: e.title });
    else if (i === 1) await removeEntries([e]);
  }

  /** Remove at once (optimistic), with Undo putting each back in its categories. */
  async function removeEntries(list: readonly MangaLibraryEntry[]): Promise<void> {
    if (!list.length) return;
    const before = mangaLibrary.peek();
    const out = new Set(list.map((e) => `${e.sourceId}:${e.key}`));
    if (before) mangaLibrary.value = { ...before, entries: before.entries.filter((e) => !out.has(`${e.sourceId}:${e.key}`)) };
    try {
      for (const e of list) mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.remove', { sourceId: e.sourceId, key: e.key });
      showToast(list.length === 1 ? 'Removed from library' : `Removed ${list.length} series`, {
        undo: () =>
          void (async () => {
            for (const e of list) mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.add', { sourceId: e.sourceId, key: e.key, title: e.title, cover: e.cover, categoryIds: e.categoryIds });
            mangaChanged();
          })().catch(() => errorToast('Couldn’t put them back')),
      });
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the library');
      void loadMangaLibrary().catch(() => undefined);
    }
  }
  /** Continue: the chapter last read (asked when tapped: the library rows don't carry it). */
  const cont = async (it: Item): Promise<void> => {
    const e = it.entry;
    if (it.gone) {
      void sourceRemoved(it);
      return;
    }
    let chapterKey = e.lastChapterKey;
    if (!chapterKey) chapterKey = (await mangaCall<{ chapterKey?: string }>('manga.progress.last', { sourceId: e.sourceId, key: e.key }).catch(() => ({ chapterKey: undefined }))).chapterKey;
    if (chapterKey) pushV2({ name: 'mangaReader', sourceId: e.sourceId, key: e.key, chapterKey, title: e.title });
    else open(it);
  };

  /** Long-press: select mode with this series picked (in select mode: toggles it). */
  const longPress = (it: Item): void => (selecting ? toggleSel(it.key) : setSelected(new Set([it.key])));

  const picked = (): MangaLibraryEntry[] => items.filter((it) => selected?.has(it.key)).map((it) => it.entry);
  /** A bulk action: select mode ends, the action runs, a toast says what it did. */
  async function bulk(run: (list: MangaLibraryEntry[]) => Promise<string | null>): Promise<void> {
    const list = picked();
    if (!list.length || busy) return;
    setBusy(true);
    setSelected(null);
    try {
      const msg = await run(list);
      if (msg) showToast(msg);
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
      mangaChanged();
    }
  }
  const markRead = (read: boolean): Promise<void> => bulk(async (list) => bulkToast(read ? 'Marked read' : 'Marked unread', await markSeriesRead(list, gone, read)));
  const download = (): Promise<void> => bulk(async (list) => bulkToast('Queued', await downloadUnread(list, gone)));
  const moveTo = (): Promise<void> =>
    bulk(async (list) => {
      const j = await actionSheet({ title: list.length === 1 ? `Move ${list[0]?.title ?? ''} to` : `Move ${list.length} series to`, actions: [{ title: 'Default' }, ...cats.map((c) => ({ title: c.name }))] });
      if (j < 0) return null;
      const cat = cats[j - 1];
      for (const e of list) mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.setCategory', { sourceId: e.sourceId, key: e.key, categoryIds: cat ? [cat.id] : [] });
      return `Moved to ${cat?.name ?? 'Default'}`;
    });
  const migrate = (): void => {
    const list = picked();
    const one = list[0];
    if (!one) return;
    setSelected(null);
    if (list.length === 1) pushV2({ name: 'mangaMigrate', sourceId: one.sourceId, key: one.key, title: one.title });
    else pushV2({ name: 'mangaMigrateAll', sourceId: '', keys: list.map((e) => `${e.sourceId}:${e.key}`) });
  };

  const filtered = view.filters.length > 0 || view.sort !== DEFAULT_VIEW.sort || view.reverse || range !== null;
  const shown = visible.map((it) => it.key);
  const allPicked = selected !== null && shown.length > 0 && shown.every((k) => selected.has(k));
  const right = selecting ? (
    <BarButton text="Done" bold onClick={() => setSelected(null)} testId="manga-select-done" />
  ) : (
    <>
      {(lib?.entries.length ?? 0) > 0 && <BarButton icon="magnifyingglass" label="Search library" active={searchOpen} onClick={() => setSearchOpen(true)} testId="manga-library-search-btn" />}
      {(lib?.entries.length ?? 0) > 0 && <BarButton icon="line.3.horizontal.decrease" label="Sort and filter" active={view.filters.length > 0 || range !== null} onClick={() => setOptionsOpen(true)} testId="manga-library-options" />}
      <BarButton icon="ellipsis" iconClass="is-vertical" label="More" onClick={() => void moreMenu()} testId="manga-library-more" />
    </>
  );
  const left = selected ? (
    <>
      <BarButton text={allPicked ? 'None' : 'All'} label={allPicked ? 'Select none' : 'Select all'} onClick={() => setSelected(selectAllOrNone(shown, selected))} testId="manga-select-all" />
      <BarButton text="Invert" label="Invert selection" onClick={() => setSelected(invertSelection(shown, selected))} testId="manga-select-invert" />
    </>
  ) : undefined;
  const n = selected?.size ?? 0;
  const off = n === 0 || busy;
  const toolbar = selecting ? (
    <div class="toolbar" role="toolbar" data-testid="manga-select-toolbar">
      <ToolbarButton icon="checkmark.circle" label="Read" disabled={off} onClick={() => void markRead(true)} testId="manga-sel-read" />
      <ToolbarButton icon="circle" label="Unread" disabled={off} onClick={() => void markRead(false)} testId="manga-sel-unread" />
      <ToolbarButton icon="folder" label="Category" disabled={off} onClick={() => void moveTo()} testId="manga-sel-category" />
      <ToolbarButton icon="arrow.down.circle" label="Download" disabled={off} onClick={() => void download()} testId="manga-sel-download" />
      <ToolbarButton icon="arrow.triangle.2.circlepath" label="Migrate" disabled={off} onClick={migrate} testId="manga-sel-migrate" />
      <ToolbarButton icon="trash" label="Remove" destructive disabled={off} onClick={() => void bulk(async (list) => (await removeEntries(list), null))} testId="manga-sel-remove" />
    </div>
  ) : undefined;

  const accessory =
    searchOpen || cats.length > 0 ? (
      <div>
        {searchOpen && (
          <SearchField
            value={search}
            onInput={setSearch}
            onSubmit={(v) => v.trim() && pushV2({ name: 'mangaSearch', query: v.trim() })}
            onCancel={() => {
              setSearch('');
              setSearchOpen(false);
            }}
            placeholder="Search library"
            autoFocus
            testId="manga-library-search"
          />
        )}
        {cats.length > 0 && !q && (
          <div class="tabs-underline hscroll" role="tablist" data-testid="manga-category-tabs">
            <div class="tabs-underline-inner">
              <UnderlineTab label="Default" count={counts.get('') ?? 0} active={category === ''} onClick={() => setView({ category: '' })} testId="manga-category-default" />
              {cats.map((c) => (
                <UnderlineTab key={c.id} label={c.name} count={counts.get(c.id) ?? 0} active={category === c.id} onClick={() => setView({ category: c.id })} testId={`manga-category-${c.id}`} />
              ))}
            </div>
          </div>
        )}
      </div>
    ) : undefined;

  let body: VNode;
  if (!lib && error) body = <ErrorState error={error} onRetry={() => void load()} />;
  else if (!lib) body = <SkeletonGrid count={9} columns={3} />;
  else if (lib.entries.length === 0)
    body = <EmptyState icon="books.vertical.fill" title="Your Library Is Empty" message="Add series from Browse and they show up here, with new chapters counted." action={{ label: 'Browse Sources', onClick: () => selectMangaTab('browse') }} testId="manga-library-empty" />;
  else if (visible.length === 0)
    body = q ? (
      <EmptyState icon="magnifyingglass" title="No Results" message={`Nothing in your library matches “${search}”.`} />
    ) : range && items.length > 0 ? (
      <EmptyState icon="number" title="No Series Match" message={`Nothing here has ${rangeLabel(range, 'ch', true).replace(/^E/, 'e')}.`} action={{ label: 'Clear Filter', onClick: () => setCountFilter('manga.library', null) }} testId="manga-library-count-empty" />
    ) : (
      <EmptyState icon="line.3.horizontal.decrease" title="Nothing Here" message={filtered ? 'No series match these filters.' : 'This category is empty.'} />
    );
  else
    body = (
      <WindowedGrid
        scroller={scroller}
        items={visible}
        display={view.display}
        columns={view.columns}
        onOpen={open}
        onContinue={(it) => void cont(it)}
        canContinue={(it) => it.entry.lastChapterKey !== undefined || it.entry.lastReadAt !== undefined}
        onLongPress={longPress}
        selecting={selecting}
        {...(selected ? { selected } : {})}
        badges={(it) => ({ unread: it.entry.unread, ...(dlBadges && it.entry.downloaded ? { downloaded: it.entry.downloaded } : {}) })}
        testId="manga-library-grid"
      />
    );

  // Design A: one line under the large title, from the library itself (every series, and their unread chapters).
  const allEntries = lib?.entries ?? [];
  const unreadTotal = allEntries.reduce((n, e) => n + (e.unread ?? 0), 0);
  const subtitle = !selecting && allEntries.length > 0 ? `Manhwa · ${allEntries.length} series${unreadTotal > 0 ? ` · ${unreadTotal} unread` : ''}` : undefined;
  return (
    <Screen
      title={selecting ? (n > 0 ? `${n} Selected` : 'Select Series') : 'Library'}
      large={!selecting}
      {...(subtitle ? { subtitle } : {})}
      right={right}
      {...(left ? { left } : {})}
      {...(accessory ? { accessory } : {})}
      {...(toolbar ? { overlay: toolbar } : {})}
      scrollRef={scroller}
      onRefresh={load}
      testId="screen-manga-library"
    >
      <DemoNote />
      {range && lib && lib.entries.length > 0 && countUi && <countUi.CountBar view={countView} unit="ch" onEdit={() => setCountOpen(true)} onClear={() => setCountFilter('manga.library', null)} testId="manga-library-count" />}
      {body}
      {countUi && <countUi.CountFilterSheet open={countOpen} unit="ch" value={range} onApply={(r) => setCountFilter('manga.library', r)} onClose={() => setCountOpen(false)} testId="manga-library-count-sheet" />}
      <Sheet open={optionsOpen} onClose={() => setOptionsOpen(false)} title="Library" detents={['fit']} testId="manga-library-sheet">
        <div class="grouped">
          <Section
            header="Filter"
            footer="Unread: any chapter you haven’t read yet. New Since Last Check: unread chapters an update check found in the last week. Source Missing: series whose source isn’t installed (select them all, then Migrate)."
          >
            {FILTERS.map((x) => (
              <CheckRow key={x} variant="checkbox" title={FILTER_LABEL[x]} checked={view.filters.includes(x)} onClick={() => setView({ filters: toggle(view.filters, x) })} testId={`manga-filter-${x}`} />
            ))}
          </Section>
          {f.includes('new') && (
            <Section>
              <Row
                title="New Chapters by Date"
                chevron
                onClick={() => {
                  setOptionsOpen(false);
                  pushV2({ name: 'mangaUpdates' });
                }}
                testId="manga-filter-new-list"
              />
            </Section>
          )}
          <Section header="Chapters">
            <Row
              title="Chapter Count"
              value={range ? rangeLabel(range, 'ch') : 'Any'}
              chevron
              onClick={() => {
                setOptionsOpen(false);
                setCountOpen(true);
              }}
              testId="manga-filter-chapters"
            />
          </Section>
          <Section header="Sort" footer="Tap the selected option again to reverse the order.">
            {(Object.keys(SORT_LABEL) as Sort[]).map((x) => (
              <CheckRow
                key={x}
                title={SORT_LABEL[x]}
                checked={view.sort === x}
                trailing={view.sort === x ? <Icon name={sortArrow(view)} size={15} class="sort-dir" /> : null}
                onClick={() => setView(pickSort(view, x))}
                testId={`manga-sort-${x}`}
              />
            ))}
          </Section>
          <Section header="Display">
            <div class="sheet-pad">
              <Segmented
                options={[
                  { value: 'comfortable', label: 'Comfortable' },
                  { value: 'compact', label: 'Compact' },
                  { value: 'list', label: 'List' },
                ]}
                value={view.display}
                onChange={(display) => setView({ display })}
                label="Display"
              />
            </div>
            {view.display !== 'list' && (
              <div class="row" data-testid="manga-library-columns">
                <span class="row-main">
                  <span class="row-title">Columns</span>
                </span>
                <Stepper label="Columns" value={view.columns} min={MIN_COLUMNS} max={MAX_COLUMNS} step={1} onChange={(columns) => setView({ columns })} />
              </div>
            )}
          </Section>
          <Section>
            <Row
              title="Edit Categories"
              chevron
              onClick={() => {
                setOptionsOpen(false);
                pushV2({ name: 'mangaCategories' });
              }}
              testId="manga-edit-categories"
            />
          </Section>
        </div>
      </Sheet>
    </Screen>
  );
}

function ToolbarButton(props: { icon: string; label: string; onClick: () => void; disabled?: boolean; destructive?: boolean; testId: string }): VNode {
  return (
    <button type="button" class={`toolbar-btn tap tap-dim${props.destructive ? ' is-destructive' : ''}`} onClick={props.onClick} disabled={props.disabled} data-testid={props.testId}>
      <Icon name={props.icon} size={22} />
      <span>{props.label}</span>
    </button>
  );
}

/** The Browse script's count bar and sheet once `want` (a range is set or the sheet asked for): it's fetched as Manhwa opens. */
function useBrowseUi(want: boolean): MangaBrowseUi | undefined {
  const [ui, setUi] = useState<MangaBrowseUi | undefined>(mangaBrowseScript.loaded());
  useEffect(() => {
    if (want && !ui) void mangaBrowseScript.load().then(setUi, () => showToast('Couldn’t open the chapter filter.'));
  }, [want, ui]);
  return ui;
}

function toggle<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}
