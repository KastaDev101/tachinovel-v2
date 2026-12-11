/**
 * Manhwa › Library: cover grid with unread badges, categories as tabs (Default + the user's), sort and filter in a
 * sheet, search, Continue on each cover, long-press for Move to Category / Remove.
 * A series whose source is no longer installed (removed by hand, or parked out of the app file) stays with its progress,
 * labelled "Source removed": tapping it offers Find in Other Sources (a search by its title) or Remove from Library.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, CheckRow, Row, SearchField, Section } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { NovelGrid, type GridNovel } from '@v1/ui/components/novel-grid.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { UnderlineTab } from '@v1/ui/screens/library.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { selectMangaTab } from '../shell/sections.ts';
import { DemoNote, useMangaReselect } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, mangaCall, mangaChanged, mangaLibrary, mangaSources } from './data.ts';
import type { MangaLibrary, MangaLibraryEntry } from './types.ts';
import { mangaDownloads } from './downloads.ts';

type Sort = 'lastRead' | 'updated' | 'alpha' | 'unread' | 'added';
type Filter = 'unread' | 'completed' | 'downloaded';

const SORT_LABEL: Record<Sort, string> = { lastRead: 'Last Read', updated: 'Last Updated', alpha: 'Alphabetical', unread: 'Unread Count', added: 'Date Added' };
const VIEW_KEY = 'tachinovel.v2.manga.libraryView';

interface View {
  sort: Sort;
  filters: Filter[];
  category: string;
}

function readView(): View {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<View>;
    return {
      sort: v.sort && v.sort in SORT_LABEL ? v.sort : 'lastRead',
      filters: Array.isArray(v.filters) ? v.filters.filter((f): f is Filter => f === 'unread' || f === 'completed' || f === 'downloaded') : [],
      category: typeof v.category === 'string' ? v.category : '',
    };
  } catch {
    return { sort: 'lastRead', filters: [], category: '' };
  }
}

type Item = GridNovel & { entry: MangaLibraryEntry; gone: boolean };

export const SOURCE_REMOVED = 'Source removed';

/** Library series whose source is not installed (`installed` null = the source list has not loaded: none). */
export function goneEntries(list: readonly MangaLibraryEntry[], installed: ReadonlySet<string> | null): Set<string> {
  return new Set(installed ? list.filter((e) => !installed.has(e.sourceId)).map((e) => `${e.sourceId}:${e.key}`) : []);
}

export function sortEntries(list: readonly MangaLibraryEntry[], sort: Sort): MangaLibraryEntry[] {
  const out = [...list];
  const by: Record<Sort, (a: MangaLibraryEntry, b: MangaLibraryEntry) => number> = {
    lastRead: (a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.addedAt - a.addedAt,
    updated: (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
    alpha: (a, b) => a.title.localeCompare(b.title),
    unread: (a, b) => b.unread - a.unread,
    added: (a, b) => b.addedAt - a.addedAt,
  };
  return out.sort(by[sort]);
}

export function MangaLibraryScreen(): VNode {
  const lib = mangaLibrary.value;
  const [error, setError] = useState<ReturnType<typeof toUiError> | null>(null);
  const [view, setViewState] = useState<View>(readView);
  // Settings › Manhwa › Downloads › Downloaded Count on Covers (on by default).
  const dlBadges = mangaDownloads.value?.settings.badges ?? true;
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('library', scroller);

  const load = async (): Promise<void> => {
    try {
      await loadMangaLibrary();
      setError(null);
      // Pull to refresh also looks for new chapters (the engine's update check), then shows the new counts.
      if (mangaLibrary.peek()?.entries.length) {
        await mangaCall('manga.updates.check').catch(() => undefined);
        mangaChanged();
      }
    } catch (err) {
      setError(toUiError(err));
    }
  };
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

  const cats = lib?.categories ?? [];
  const category = cats.some((c) => c.id === view.category) ? view.category : '';
  // Sort and filter's Filter rows; the category counts follow them (what each tab would show).
  const f = view.filters;
  const passes = (e: MangaLibraryEntry): boolean => (!f.includes('unread') || e.unread > 0) && (!f.includes('completed') || e.status === 'completed') && (!f.includes('downloaded') || (e.downloaded ?? 0) > 0);
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of lib?.entries ?? []) {
      if (!passes(e)) continue;
      if (e.categoryIds.length === 0) m.set('', (m.get('') ?? 0) + 1);
      for (const c of e.categoryIds) m.set(c, (m.get(c) ?? 0) + 1);
    }
    return m;
  }, [lib, f]);

  const srcList = mangaSources.value;
  const gone = useMemo(() => goneEntries(lib?.entries ?? [], srcList ? new Set(srcList.map((s) => s.id)) : null), [lib, srcList]);
  const q = search.trim().toLowerCase();
  const items: Item[] = useMemo(() => {
    let list = (lib?.entries ?? []).filter((e) => (q ? true : cats.length === 0 || (category === '' ? e.categoryIds.length === 0 : e.categoryIds.includes(category))));
    if (q) list = list.filter((e) => e.title.toLowerCase().includes(q) || (e.author ?? '').toLowerCase().includes(q));
    list = list.filter(passes);
    return sortEntries(list, view.sort).map((e) => {
      const k = `${e.sourceId}:${e.key}`;
      const g = gone.has(k);
      // tm-…: brought in from a Tachimanga backup with no source here (manga.import.tachimanga)
      const subtitle = g ? (e.sourceId.startsWith('tm-') ? 'Source missing' : SOURCE_REMOVED) : e.lastChapterTitle;
      return { key: k, name: e.title, cover: e.cover, ...(subtitle ? { subtitle } : {}), entry: e, gone: g };
    });
  }, [lib, category, view, q, cats.length, gone]);

  const open = (it: Item): void => {
    if (it.gone) void sourceRemoved(it);
    else pushV2({ name: 'mangaSeries', sourceId: it.entry.sourceId, key: it.entry.key, preview: it.entry });
  };

  /** A series from a source that's gone: find it elsewhere (a search by title), or remove it. Progress is kept. */
  async function sourceRemoved(it: Item): Promise<void> {
    const e = it.entry;
    const i = await actionSheet({ title: e.title, message: `${e.sourceId.startsWith('tm-') ? 'Its Tachimanga source isn’t here' : 'Its source was removed'}. The series stays here with your progress.`, actions: [{ title: 'Find in Other Sources' }, { title: 'Remove from Library', destructive: true }] });
    if (i === 0) pushV2({ name: 'mangaSearch', query: e.title });
    else if (i === 1) await removeEntry(e);
  }

  async function removeEntry(e: MangaLibraryEntry): Promise<void> {
    try {
      mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.remove', { sourceId: e.sourceId, key: e.key });
      showToast('Removed from library', {
        undo: () => {
          void mangaCall<MangaLibrary>('manga.library.add', { sourceId: e.sourceId, key: e.key, title: e.title, cover: e.cover, categoryIds: e.categoryIds }).then((l) => {
            mangaLibrary.value = l;
            mangaChanged();
          });
        },
      });
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the library');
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

  async function longPress(it: Item): Promise<void> {
    const e = it.entry;
    const actions = [...(it.gone ? [{ title: 'Find in Other Sources' }] : []), ...(cats.length ? [{ title: 'Move to Category' }] : []), { title: 'Remove from Library', destructive: true }];
    const i = await actionSheet({ title: e.title, actions });
    if (i < 0) return;
    const picked = actions[i]?.title;
    if (picked === 'Find in Other Sources') {
      pushV2({ name: 'mangaSearch', query: e.title });
      return;
    }
    if (picked === 'Remove from Library') {
      await removeEntry(e);
      return;
    }
    try {
      if (picked === 'Move to Category') {
        const j = await actionSheet({ title: 'Move to', actions: [{ title: 'Default' }, ...cats.map((c) => ({ title: c.name }))] });
        if (j < 0) return;
        const cat = cats[j - 1];
        mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.setCategory', { sourceId: e.sourceId, key: e.key, categoryIds: cat ? [cat.id] : [] });
      }
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the library');
    }
  }

  const filtered = view.filters.length > 0 || view.sort !== 'lastRead';
  const right = (
    <>
      <BarButton icon="magnifyingglass" label="Search library" onClick={() => setSearchOpen(true)} testId="manga-library-search-btn" />
      <BarButton icon="line.3.horizontal.decrease" label="Sort and filter" active={view.filters.length > 0} onClick={() => setOptionsOpen(true)} testId="manga-library-options" />
    </>
  );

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
  else if (items.length === 0)
    body = q ? <EmptyState icon="magnifyingglass" title="No Results" message={`Nothing in your library matches “${search}”.`} /> : <EmptyState icon="line.3.horizontal.decrease" title="Nothing Here" message={filtered ? 'No series match these filters.' : 'This category is empty.'} />;
  else
    body = (
      <NovelGrid
        items={items}
        display="comfortable"
        columns={3}
        onOpen={open}
        onContinue={(it) => void cont(it)}
        canContinue={(it) => it.entry.lastChapterKey !== undefined || it.entry.lastReadAt !== undefined}
        onLongPress={(it) => void longPress(it)}
        badges={(it) => ({ unread: it.entry.unread, ...(dlBadges && it.entry.downloaded ? { downloaded: it.entry.downloaded } : {}) })}
        testId="manga-library-grid"
      />
    );

  return (
    <Screen title="Library" large right={right} {...(accessory ? { accessory } : {})} scrollRef={scroller} onRefresh={load} testId="screen-manga-library">
      <DemoNote />
      {body}
      <Sheet open={optionsOpen} onClose={() => setOptionsOpen(false)} title="Library" detents={['fit']} testId="manga-library-sheet">
        <div class="grouped">
          <Section header="Filter">
            <CheckRow variant="checkbox" title="Unread" checked={view.filters.includes('unread')} onClick={() => setView({ filters: toggle(view.filters, 'unread') })} testId="manga-filter-unread" />
            <CheckRow variant="checkbox" title="Completed" checked={view.filters.includes('completed')} onClick={() => setView({ filters: toggle(view.filters, 'completed') })} testId="manga-filter-completed" />
            <CheckRow variant="checkbox" title="Downloaded" checked={view.filters.includes('downloaded')} onClick={() => setView({ filters: toggle(view.filters, 'downloaded') })} testId="manga-filter-downloaded" />
          </Section>
          <Section header="Sort">
            {(Object.keys(SORT_LABEL) as Sort[]).map((s) => (
              <CheckRow key={s} title={SORT_LABEL[s]} checked={view.sort === s} onClick={() => setView({ sort: s })} testId={`manga-sort-${s}`} />
            ))}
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

function toggle<T>(list: readonly T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}
