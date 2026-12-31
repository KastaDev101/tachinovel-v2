/**
 * A manga's page, in the novel page's look: blurred-cover header (cover, title, author, status, source), Add to
 * Library, reading mode, expandable summary, genre chips (open the verified genre grid over the source's Browse group), global search,
 * the chapter list with read chapters dimmed, locked ones locked, bookmarked ones marked and the current one marked,
 * newest/oldest order, Unread / Downloaded / Bookmarked filters, long-press for Mark Read / Unread, Mark Previous as
 * Read, Bookmark and Select (then a long-press on another chapter picks the range between; the select bar's ⋯ marks
 * the picked chapters read / unread or bookmarks them), a download button on every chapter row (arrow, progress ring,
 * check; locked chapters show a lock), and Start / Resume next to Add to Library (floating once scrolled past).
 * The page flows cover/title/info → Add to Library + Resume → summary → genres → chapters; the rest is in the nav
 * bar's ⋯ menu: Edit Categories and Migrate (library series: moves the progress), Reading Mode, and Also On / Open on
 * Other Sources (also-on-sheet.tsx: only opens the series elsewhere; it ends with Search All Sources). Add to Library asks which categories (the last ones used are checked; a long-press adds
 * straight to them; no categories yet = Default). Adding a series that is already in the library from another source
 * asks first (Open It / Add Anyway / Switch Source).
 */
import type { VNode } from 'preact';
import { resumeChapter } from './reader-logic.ts';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, CheckRow, Section } from '@v1/ui/components/controls.tsx';
import { Cover, CoverBackdrop } from '@v1/ui/components/cover.tsx';
import { ErrorState, SkeletonLine, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { VirtualList } from '@v1/ui/components/virtual-list.tsx';
import { formatCount, relativeTime } from '@v1/ui/lib/format.ts';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { findSameSeries } from '../discover/series-match.ts';
import { GenreCards } from '../genre-cards/lazy.tsx';
import { otherListings } from './also-on.ts';
import { NsfwMark, useAsync } from './common.tsx';
import { loadMangaLibrary, mangaCall, mangaChanged, mangaLibrary, mangaLibraryKeys, mangaSources, mangaVersion, prefetchChapter } from './data.ts';
import { onNetRefreshed } from '../net-refreshed.ts';
import { prefetchLevel } from '../net-policy.ts';
import { MangaAlsoOnList, MangaCategoryPick, mangaMoreScript } from './more.tsx';
import { MangaMoreLikeThis } from './recs-provider.tsx';
import { chapterViewOf, MODE_LABEL, mangaPrefs, modeFor, setChapterView, setMangaPrefs, setSeriesMode, type ReaderMode } from './prefs.ts';
import type { MangaChapter, MangaDetails, MangaLibrary, MangaLibraryEntry, MangaMigrateSummary, MangaStatus, MangaSummary } from './types.ts';
import { verifyThen } from './verify.ts';
import { BROWSE_GROUPS, inGroup } from './source-groups.ts';
import { mangaTabOverrides } from './browse-tabs.ts';
import { invertKeys } from '../shell/select-range.ts';
import { ChapterDlButton, chapterDlActions, DownloadSheet, queueSeriesChapters, SelectBar, useChapterSelect, useSeriesDownloads } from './chapter-downloads.tsx';

const ROW_H = 60;
/** The long-press menu's note: how to pick a range. */
const SELECT_HINT = 'Select, then long-press another chapter to pick every chapter between.';
const STATUS_LABEL: Record<MangaStatus, string> = { ongoing: 'Ongoing', completed: 'Completed', hiatus: 'On Hiatus', cancelled: 'Cancelled', unknown: 'Unknown status' };

export function MangaSeriesScreen(props: { sourceId: string; mangaKey: string; preview?: MangaSummary }): VNode {
  const id = `${props.sourceId}:${props.mangaKey}`;
  const known = { sourceId: props.sourceId, key: props.mangaKey, title: props.preview?.title ?? '' };
  const details = useAsync(() => mangaCall<MangaDetails>('manga.details', known), [id]);
  const chapters = useAsync(() => mangaCall<MangaChapter[]>('manga.chapters', known), [id]);
  const [expanded, setExpanded] = useState(false);
  // The chapter list's order and filters, as this series was left (prefs.ts chapterView).
  const [view0] = useState(() => chapterViewOf(id));
  const [desc, setDesc] = useState(view0.desc);
  const [unreadOnly, setUnreadOnly] = useState(view0.unread);
  const [savedOnly, setSavedOnly] = useState(view0.saved);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(view0.bookmarked);
  useEffect(() => setChapterView(id, { desc, unread: unreadOnly, saved: savedOnly, bookmarked: bookmarkedOnly }), [id, desc, unreadOnly, savedOnly, bookmarkedOnly]);
  const [dlOpen, setDlOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alsoOpen, setAlsoOpen] = useState(false);
  /** The category sheet: picking for Add to Library, or Edit Categories of a library series. */
  const [catSheet, setCatSheet] = useState<'add' | 'edit' | null>(null);
  const [catSel, setCatSel] = useState<string[]>([]);
  /** Scrolled past Add to Library + Resume: Resume floats. */
  const [pastTop, setPastTop] = useState(false);
  const listWrap = useRef<HTMLDivElement>(null);
  const actionsRow = useRef<HTMLDivElement>(null);

  const d: Partial<MangaDetails> & MangaSummary = details.data ?? props.preview ?? { sourceId: props.sourceId, key: props.mangaKey, title: '' };
  const source = mangaSources.value?.find((s) => s.id === props.sourceId);
  const inLib = mangaLibraryKeys.value.has(id);
  /** A genre chip: the verified genre grid (search.tsx MangaGenreScreen, genre-grid.ts), over this source's Browse group. */
  const openGenre = (g: string): void => {
    const group = source ? BROWSE_GROUPS.find((x) => inGroup(source, x, false, mangaTabOverrides.peek())) : undefined;
    pushV2({ name: 'mangaGenre', genre: g, ...(group ? { group } : {}) });
  };
  const list = chapters.data ?? [];
  // The chapter last opened (what the Library's Continue opens): Resume goes there, not back to chapter 1.
  const version = mangaVersion.value;
  const last = useAsync(() => mangaCall<{ chapterKey?: string }>('manga.progress.last', known).catch((): { chapterKey?: string } => ({})), [id, version]);
  const lastReady = last.data !== null;
  const resume = useMemo(() => resumeChapter(list, last.data?.chapterKey), [list, last.data]);
  const dl = useSeriesDownloads(props.sourceId, props.mangaKey, list);
  const sel = useChapterSelect();
  const order = useMemo(() => {
    const l = list.filter((c) => (!unreadOnly || !c.read) && (!savedOnly || dl.saved.has(c.key)) && (!bookmarkedOnly || c.bookmarked));
    return desc ? l : [...l].reverse();
  }, [list, desc, unreadOnly, savedOnly, bookmarkedOnly, dl]);
  const filtering = unreadOnly || savedOnly || bookmarkedOnly;
  const readCount = list.filter((c) => c.read).length;
  const mode = modeFor(id, d.viewer);
  const now = Date.now();

  // Back from the reader (this screen stays mounted under it): the read marks moved on.
  const firstVersion = useRef(version);
  useEffect(() => {
    if (version !== firstVersion.current) void chapters.reload();
  }, [version]);

  // Long-press a chapter: Mark Read / Unread, Mark Previous as Read.
  const listRef = useRef(list);
  listRef.current = list;
  const menuRef = useRef(chapterMenu);
  menuRef.current = chapterMenu;
  const selRef = useRef({ sel, order });
  selRef.current = { sel, order };
  useEffect(() => {
    const el = listWrap.current;
    if (!el) return;
    return attachLongPress(el, '[data-key]', (t) => {
      const c = listRef.current.find((x) => x.key === t.dataset['key']);
      // Selecting: a long-press picks every chapter from the last pick to this one.
      if (c && selRef.current.sel.active) selRef.current.sel.range(c.key, selRef.current.order);
      else if (c) void menuRef.current(c);
    });
  }, []);

  // The category picker lives in ui-manga-more.js: fetch it now, so Add to Library opens without a spinner.
  useEffect(() => mangaMoreScript.prefetch(), []);
  // The chapter Resume / Start opens: its page list is read at the lowest priority once the screen has settled
  // (core net/prefetch.ts: only while the source is idle; this screen's scope drops the listing's leftover jobs).
  const resumeKey = resume.chapter && !resume.chapter.locked && !resume.chapter.downloaded ? resume.chapter.key : '';
  useEffect(() => {
    if (!resumeKey || !lastReady || prefetchLevel() === 'none') return;
    const t = setTimeout(() => void prefetchChapter(props.sourceId, props.mangaKey, resumeKey), 800);
    return () => clearTimeout(t);
  }, [resumeKey, lastReady]);

  // Opened from a saved copy and the site has changed since: the fresh details / chapter list are shown.
  useEffect(
    () =>
      onNetRefreshed((e) => {
        if (e.section === 'manga' && e.sourceId === props.sourceId && e.args === props.mangaKey) void (e.call === 'details' ? details : e.call === 'chapters' ? chapters : null)?.reload();
      }),
    [props.sourceId, props.mangaKey],
  );

  // Long-press Add to Library: straight into the last-used categories (In Library: Edit Categories).
  const pressLib = useRef((): void => undefined);
  pressLib.current = () => void (inLib ? openCategories('edit') : toggleLibrary(true));
  useEffect(() => {
    const el = actionsRow.current;
    if (!el) return;
    return attachLongPress(el, '[data-testid="manga-library-toggle"]', () => pressLib.current());
  }, []);

  /** The user's categories that still exist, in the library's order. */
  const existing = (ids: readonly string[] | undefined): string[] => {
    const known = mangaLibrary.peek()?.categories ?? [];
    return known.filter((c) => ids?.includes(c.id)).map((c) => c.id);
  };
  const catNames = (ids: readonly string[]): string => {
    const known = mangaLibrary.peek()?.categories ?? [];
    return ids.map((id) => known.find((c) => c.id === id)?.name ?? '').filter(Boolean).join(', ') || 'Default';
  };

  /** Tap: remove (with Undo), or add: asks for categories when there are any. `quick`: the last-used ones, no sheet. */
  async function toggleLibrary(quick = false): Promise<void> {
    if (busy) return;
    if (inLib) {
      if (quick) return;
      setBusy(true);
      try {
        const had = mangaLibrary.peek()?.entries.find((e) => e.sourceId === props.sourceId && e.key === props.mangaKey)?.categoryIds ?? [];
        mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.remove', { sourceId: props.sourceId, key: props.mangaKey });
        showToast('Removed from library', { undo: () => void toggleLibraryAdd(had) });
        mangaChanged();
      } catch {
        errorToast('Couldn’t change the library');
      } finally {
        setBusy(false);
      }
      return;
    }
    // The categories (and the twin check) need the library: opened before the Library tab ever loaded it.
    if (!mangaLibrary.peek()) await loadMangaLibrary().catch(() => undefined);
    const twin = libraryTwin();
    if (twin && (await twinChoice(twin))) return;
    if (!quick && (mangaLibrary.peek()?.categories.length ?? 0) > 0) return openCategories('add');
    await addTo(existing(mangaPrefs.peek().lastCategories));
  }

  async function openCategories(kind: 'add' | 'edit'): Promise<void> {
    if (!mangaLibrary.peek()) await loadMangaLibrary().catch(() => undefined);
    const mine = mangaLibrary.peek()?.entries.find((e) => e.sourceId === props.sourceId && e.key === props.mangaKey)?.categoryIds;
    setCatSel(existing(kind === 'edit' ? mine : mangaPrefs.peek().lastCategories));
    setCatSheet(kind);
  }

  /** Adds the series to these categories ([] = Default) and remembers them for next time. */
  async function addTo(ids: string[]): Promise<void> {
    setBusy(true);
    try {
      await toggleLibraryAdd(ids);
      setMangaPrefs({ lastCategories: ids });
      showToast(ids.length ? `Added to ${catNames(ids)}` : 'Added to library');
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
    }
  }

  /** The category sheet's Add / Save. */
  async function confirmCategories(): Promise<void> {
    const kind = catSheet;
    const ids = existing(catSel);
    setCatSheet(null);
    if (kind === 'add') return addTo(ids);
    try {
      mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.setCategory', { sourceId: props.sourceId, key: props.mangaKey, categoryIds: ids });
      setMangaPrefs({ lastCategories: ids });
      mangaChanged();
      showToast(`Moved to ${catNames(ids)}`);
    } catch {
      errorToast('Couldn’t change the categories');
    }
  }

  /** The nav bar's ⋯: what used to sit between the genres and the chapters, plus Reading Mode and Edit Categories. */
  async function moreMenu(): Promise<void> {
    const items: { title: string; run: () => void }[] = [
      ...(inLib ? [{ title: 'Edit Categories…', run: () => void openCategories('edit') }] : []),
      { title: `Reading Mode: ${MODE_LABEL[mode]}…`, run: () => void pickMode() },
      ...(inLib ? [{ title: 'Migrate to Another Source…', run: () => pushV2({ name: 'mangaMigrate', sourceId: props.sourceId, key: props.mangaKey, title: d.title }) }] : []),
      // One entry for "the same series elsewhere": the sheet lists the matches and ends with Search All Sources.
      ...(d.title ? [{ title: also.length ? (also.length > 2 ? `Also On ${also.length} Sources…` : `Also On ${alsoNames}…`) : 'Open on Other Sources…', run: () => setAlsoOpen(true) }] : []),
    ];
    const i = await actionSheet({
      title: d.title || undefined,
      ...(inLib && d.title ? { message: 'Migrate moves your progress, bookmarks and categories to the other source. Other Sources only opens the series there.' } : {}),
      actions: items.map((x) => ({ title: x.title })),
    });
    items[i]?.run();
  }
  /** The same series already in the library from another source (series-match.ts), if any. */
  function libraryTwin(): MangaLibraryEntry | null {
    const others = (mangaLibrary.value?.entries ?? []).filter((e) => !(e.sourceId === props.sourceId && e.key === props.mangaKey));
    const view = (m: MangaSummary & { chapterCount?: number }): { title: string; altTitles?: string[] | undefined; author?: string | undefined; chapters?: number | undefined } => ({ title: m.title, altTitles: m.altTitles, author: m.author, chapters: m.chapterCount });
    return d.title ? findSameSeries({ ...view(d), ...(chapters.data ? { chapters: chapters.data.length } : {}) }, others, view) : null;
  }

  /** "Already in your library": true when handled here (opened it, switched source, or cancelled); false = add anyway. */
  async function twinChoice(t: MangaLibraryEntry): Promise<boolean> {
    const where = mangaSources.value?.find((s) => s.id === t.sourceId)?.name ?? t.sourceId;
    const i = await actionSheet({
      title: `Already in your library (${where})`,
      message: `${t.title}${t.chapterCount ? ` · ${formatCount(t.chapterCount)} chapters` : ''}. Switch Source moves it here with its read chapters, bookmarks and categories.`,
      actions: [{ title: 'Open It' }, { title: 'Add Anyway' }, { title: 'Switch Source' }],
    });
    if (i === 1) return false;
    if (i === 0) pushV2({ name: 'mangaSeries', sourceId: t.sourceId, key: t.key, preview: t });
    if (i === 2) {
      const r = await mangaCall<MangaMigrateSummary>('manga.migrate', {
        from: { sourceId: t.sourceId, key: t.key, title: t.title },
        to: { sourceId: props.sourceId, key: props.mangaKey, title: d.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.author ? { author: d.author } : {}) },
      });
      await loadMangaLibrary().catch(() => undefined);
      mangaChanged();
      void chapters.reload();
      showToast(`Switched to ${source?.name ?? 'this source'}${r.carried ? ` · ${formatCount(r.carried)} read chapters kept` : ''}`);
    }
    return true;
  }

  async function toggleLibraryAdd(categoryIds: string[] = []): Promise<void> {
    mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.add', { sourceId: props.sourceId, key: props.mangaKey, title: d.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.author ? { author: d.author } : {}), categoryIds });
    mangaChanged();
  }

  async function pickMode(): Promise<void> {
    const modes: ReaderMode[] = ['webtoon', 'rtl', 'ltr', 'double'];
    const i = await actionSheet({ title: 'Reading Mode', message: 'For this series', actions: modes.map((m) => ({ title: `${MODE_LABEL[m]}${m === mode ? ' ✓' : ''}` })) });
    const m = modes[i];
    if (m) setSeriesMode(id, m);
  }

  const open = (c: MangaChapter): void => {
    if (sel.active) {
      sel.toggle(c.key);
      return;
    }
    if (c.locked) {
      showToast('This chapter is locked on the site');
      return;
    }
    pushV2({ name: 'mangaReader', sourceId: props.sourceId, key: props.mangaKey, chapterKey: c.key, title: d.title });
  };

  async function chapterMenu(c: MangaChapter): Promise<void> {
    const extra = chapterDlActions(c, dl, series);
    const actions = [
      { title: c.read ? 'Mark as Unread' : 'Mark as Read' },
      { title: 'Mark Previous as Read' },
      { title: c.bookmarked ? 'Remove Bookmark' : 'Bookmark' },
      { title: 'Select' },
      ...extra.map((x) => ({ title: x.title, ...(x.destructive ? { destructive: true } : {}) })),
    ];
    const i = await actionSheet({ title: c.title, message: SELECT_HINT, actions });
    if (i < 0) return;
    const more = extra[i - 4];
    if (more) {
      await more.run().catch(() => errorToast('Couldn’t change the download'));
      return;
    }
    if (i === 2) return setBookmarks([c.key], !c.bookmarked);
    if (i === 3) return sel.startWith(c.key);
    const idx = list.indexOf(c);
    await markRead(i === 0 ? [c.key] : list.slice(idx + 1).map((t) => t.key), i === 0 ? !c.read : true);
  }

  async function markRead(keys: string[], read: boolean): Promise<void> {
    if (!keys.length) return;
    try {
      await mangaCall('manga.progress.mark', { sourceId: props.sourceId, key: props.mangaKey, chapterKeys: keys, read });
      await chapters.reload();
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the read marks');
    }
  }

  async function setBookmarks(keys: string[], on: boolean): Promise<void> {
    if (!keys.length) return;
    try {
      await mangaCall('manga.bookmarks.set', { sourceId: props.sourceId, key: props.mangaKey, chapterKeys: keys, bookmarked: on });
      await chapters.reload();
      showToast(on ? (keys.length === 1 ? 'Bookmarked' : `Bookmarked ${keys.length} chapters`) : keys.length === 1 ? 'Bookmark removed' : `Removed ${keys.length} bookmarks`, { undo: () => void setBookmarks(keys, !on) });
    } catch {
      errorToast('Couldn’t change the bookmarks');
    }
  }

  /** The select bar's ⋯: what to do with the picked chapters. */
  async function selectedMenu(): Promise<void> {
    const keys = order.filter((c) => sel.picked.has(c.key)).map((c) => c.key);
    if (!keys.length) return;
    const acts = ['Mark as Read', 'Mark as Unread', 'Bookmark', 'Remove Bookmark', 'Invert Selection'];
    const i = await actionSheet({ title: `${keys.length} ${keys.length === 1 ? 'Chapter' : 'Chapters'}`, actions: acts.map((title) => ({ title })) });
    if (i < 0) return;
    if (i === 4) return sel.setAll(invertKeys(order.map((c) => c.key), sel.picked));
    sel.stop();
    if (i < 2) await markRead(keys, i === 0);
    else await setBookmarks(keys, i === 2);
  }

  const series = { sourceId: props.sourceId, key: props.mangaKey, title: d.title || props.mangaKey, ...(d.cover ? { cover: d.cover } : {}) };
  const also = otherListings(id);
  const alsoNames = [...new Set(also.map((m) => mangaSources.value?.find((s) => s.id === m.sourceId)?.name ?? m.sourceId))].join(', ');
  const loading = !details.data && details.status === 'loading';
  const summary = (d.description ?? '').split(/\n+/).filter(Boolean);
  const stats = [...(list.length ? [`${formatCount(list.length)} ${list.length === 1 ? 'chapter' : 'chapters'}`] : []), ...(readCount > 0 ? [readCount === list.length ? 'All read' : `${Math.min(99, Math.floor((readCount / list.length) * 100))}% read`] : [])];

  let chapterBody: VNode;
  if (!chapters.data && chapters.status === 'error' && chapters.error) chapterBody = <ErrorState error={chapters.error} onRetry={() => void chapters.reload()} onSolve={verifyThen(props.sourceId, () => void chapters.reload())} compact />;
  else if (!chapters.data) chapterBody = <SkeletonRows count={10} height={ROW_H} />;
  else if (order.length === 0) chapterBody = <p class="list-footnote">{list.length === 0 ? 'No chapters yet.' : bookmarkedOnly ? 'No bookmarked chapters. Long-press a chapter to bookmark it.' : savedOnly ? 'No downloaded chapters.' : 'No unread chapters.'}</p>;
  else
    chapterBody = (
      <div class="chapter-list">
        <VirtualList
          count={order.length}
          rowHeight={ROW_H}
          testId="manga-chapter-list"
          rowKey={(i) => order[i]?.key ?? i}
          renderRow={(i) => {
            const c = order[i];
            if (!c) return null;
            const current = resume.started && resume.chapter?.key === c.key;
            const sub = [c.date ? relativeTime(c.date, now) : '', c.scanlator ?? '', !c.read && c.lastPage ? `Page ${c.lastPage + 1}${c.pageCount ? ` of ${c.pageCount}` : ''}` : ''].filter(Boolean).join(' · ');
            const picked = sel.picked.has(c.key);
            return (
              <div class={`mg-ch-wrap${picked ? ' is-selected' : ''}`} data-testid="manga-chapter-row" data-key={c.key}>
                <button
                  type="button"
                  class={`chapter-row tap tap-row${c.read ? ' is-read' : ''}${c.locked ? ' is-locked' : ''}${current ? ' is-current' : ''}${picked ? ' is-selected' : ''}`}
                  aria-pressed={sel.active ? picked : undefined}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => open(c)}
                >
                  <span class="chapter-main">
                    <span class="chapter-title ellipsis">{c.title}</span>
                    {sub && <span class="chapter-sub ellipsis">{sub}</span>}
                  </span>
                  {c.onServer && !dl.saved.has(c.key) && (
                    <span class="chapter-onserver" role="img" aria-label="On your home server" data-testid="manga-chapter-onserver">
                      <Icon name="arrow.triangle.2.circlepath" size={13} />
                    </span>
                  )}
                  {c.bookmarked && <Icon name="bookmark.fill" size={14} class="chapter-bookmark" />}
                </button>
                <ChapterDlButton chapter={c} dl={dl} series={series} />
              </div>
            );
          }}
        />
      </div>
    );

  const fab = sel.active ? (
    <SelectBar
      count={sel.picked.size}
      total={order.length}
      onCancel={sel.stop}
      onAll={() => sel.setAll(sel.picked.size === order.length ? [] : order.map((c) => c.key))}
      onMore={() => void selectedMenu()}
      onDownload={() => {
        const picked = list.filter((c) => sel.picked.has(c.key) && !c.locked);
        if (!picked.length) {
          showToast('Locked chapters can’t be downloaded');
          return;
        }
        sel.stop();
        void queueSeriesChapters(series, picked);
      }}
    />
  ) : resume.chapter && chapters.data && lastReady && pastTop ? (
      <button type="button" class="fab tap tap-fill" onClick={() => resume.chapter && open(resume.chapter)} data-testid="manga-resume-fab">
        <Icon name="play.fill" size={15} />
        <span class="fab-text">
          <span class="fab-label">{resume.started ? 'Resume' : 'Start Reading'}</span>
          <span class="fab-sub ellipsis">{resume.chapter.title}</span>
        </span>
      </button>
    ) : null;

  return (
    <Screen
      title={d.title}
      back
      transparentUntil={150}
      class="novel-screen"
      testId="screen-manga-series"
      right={sel.active ? undefined : <BarButton icon="ellipsis.circle" label="More actions" onClick={() => void moreMenu()} testId="manga-series-more" />}
      onScroll={(el) => {
        const past = el.scrollTop > (actionsRow.current ? actionsRow.current.offsetTop + actionsRow.current.offsetHeight : 320);
        if (past !== pastTop) setPastTop(past);
      }}
      onRefresh={async () => void (await Promise.all([details.reload(), chapters.reload()]))}
      overlay={fab}
    >
      <div class="novel-hero">
        <CoverBackdrop src={d.cover} class="hero-bg" />
        <div class="hero-content">
          <Cover src={d.cover} title={d.title} class="hero-cover" eager />
          <div class="hero-info">
            <h1 class="hero-title" data-testid="manga-title">
              {d.title || <SkeletonLine width="80%" height={20} />}
            </h1>
            {loading ? (
              <>
                <SkeletonLine width="50%" height={13} />
                <SkeletonLine width="40%" height={13} />
              </>
            ) : (
              <>
                {(d.author || d.artist) && <p class="hero-author ellipsis">{[d.author, d.artist && d.artist !== d.author ? d.artist : ''].filter(Boolean).join(' · ')}</p>}
                <p class="hero-meta" data-testid="manga-status">
                  <Icon name="clock" size={12} class={`hero-meta-icon is-${d.status ?? 'unknown'}`} />
                  {STATUS_LABEL[d.status ?? 'unknown']}
                  {source ? ` • ${source.name}` : ''}
                  {d.nsfw && <NsfwMark />}
                </p>
                {stats.length > 0 && <p class="hero-meta tabular">{stats.join(' • ')}</p>}
              </>
            )}
          </div>
        </div>
      </div>
      {details.status === 'error' && details.error && !details.data && <ErrorState error={details.error} onRetry={() => void details.reload()} onSolve={verifyThen(props.sourceId, () => void details.reload())} compact />}
      <div class="novel-actions mg-actions" ref={actionsRow}>
        <button type="button" class={`novel-action tap tap-dim${inLib ? ' is-on' : ''}`} onClick={() => void toggleLibrary()} disabled={!d.title || busy} data-testid="manga-library-toggle" aria-pressed={inLib}>
          <Icon name={inLib ? 'heart.fill' : 'heart'} size={24} />
          <span>{inLib ? 'In Library' : 'Add to Library'}</span>
        </button>
        {resume.chapter && chapters.data && lastReady ? (
          <button type="button" class="novel-action mg-resume-action tap tap-fill" onClick={() => resume.chapter && open(resume.chapter)} data-testid="manga-resume">
            <Icon name="play.fill" size={18} />
            <span class="fab-text">
              <span class="fab-label">{resume.started ? 'Resume' : 'Start Reading'}</span>
              <span class="fab-sub ellipsis">{resume.chapter.title}</span>
            </span>
          </button>
        ) : !chapters.data || !lastReady ? (
          <span class="novel-action mg-resume-action is-empty" aria-hidden="true" />
        ) : null}
      </div>
      {summary.length > 0 && (
        <button type="button" class={`novel-summary${expanded ? ' is-expanded' : ''}`} onClick={() => setExpanded(!expanded)} aria-expanded={expanded} data-testid="manga-summary">
          <span class="summary-text selectable">
            {summary.map((p, i) => (
              <span class="summary-p" key={i}>
                {p}
              </span>
            ))}
          </span>
          <span class="summary-more">
            <Icon name={expanded ? 'chevron.up' : 'chevron.down'} size={14} />
          </span>
        </button>
      )}
      {d.genres && <GenreCards view="SeriesGenres" props={{ genres: d.genres, section: 'manga', id: `${props.sourceId}:${props.mangaKey}`, cover: d.cover, onPick: openGenre, cardTestId: 'manga-series-genre' }} />}
      <div class="chapters-header">
        <h2 class="chapters-count" data-testid="manga-chapter-count">
          {chapters.data ? `${formatCount(list.length)} ${list.length === 1 ? 'Chapter' : 'Chapters'}` : 'Chapters'}
          {filtering && <span class="chapters-filtered"> · {formatCount(order.length)} shown</span>}
        </h2>
        <div class="chapter-tools">
          {chapters.data && list.length > 0 && <BarButton icon="arrow.down.circle" label="Download chapters" onClick={() => setDlOpen(true)} testId="manga-download" />}
          <BarButton icon="line.3.horizontal.decrease" label="Filter and sort chapters" active={filtering} onClick={() => setSheetOpen(true)} testId="manga-chapter-filter" />
        </div>
      </div>
      <div ref={listWrap}>{chapterBody}</div>
      {details.data?.title && <MangaMoreLikeThis title={details.data.title} genres={details.data.genres ?? []} />}
      <div class="list-bottom-pad" />
      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Chapters" detents={['fit']} testId="manga-chapter-sheet">
        <Section header="Filter">
          <CheckRow variant="checkbox" title="Unread" checked={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)} testId="manga-cf-unread" />
          <CheckRow variant="checkbox" title="Downloaded" checked={savedOnly} onClick={() => setSavedOnly(!savedOnly)} testId="manga-cf-downloaded" />
          <CheckRow variant="checkbox" title="Bookmarked" checked={bookmarkedOnly} onClick={() => setBookmarkedOnly(!bookmarkedOnly)} testId="manga-cf-bookmarked" />
        </Section>
        <Section header="Sort">
          <CheckRow title="Newest first" checked={desc} onClick={() => setDesc(true)} testId="manga-sort-desc" />
          <CheckRow title="Oldest first" checked={!desc} onClick={() => setDesc(false)} testId="manga-sort-asc" />
        </Section>
      </Sheet>
      <Sheet open={alsoOpen} onClose={() => setAlsoOpen(false)} title="Other Sources" detents={['fit']} testId="manga-also-sheet">
        {alsoOpen && <MangaAlsoOnList series={{ ...d, title: d.title || props.mangaKey }} {...(chapters.data ? { chapterCount: list.length } : {})} onClose={() => setAlsoOpen(false)} />}
      </Sheet>
      <Sheet
        open={catSheet !== null}
        onClose={() => setCatSheet(null)}
        title={catSheet === 'edit' ? 'Edit Categories' : 'Add to Library'}
        detents={['fit']}
        testId="manga-category-sheet"
        left={<BarButton text="Cancel" onClick={() => setCatSheet(null)} testId="manga-category-cancel" />}
        right={<BarButton text={catSheet === 'edit' ? 'Save' : 'Add'} bold onClick={() => void confirmCategories()} testId="manga-category-save" />}
      >
        {catSheet && <MangaCategoryPick selected={catSel} onChange={setCatSel} />}
      </Sheet>
      <DownloadSheet open={dlOpen} onClose={() => setDlOpen(false)} series={series} chapters={list} {...(resume.chapter ? { resumeKey: resume.chapter.key } : {})} dl={dl} onSelect={sel.start} />
    </Screen>
  );
}
