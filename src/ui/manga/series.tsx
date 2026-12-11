/**
 * A manga's page, in the novel page's look: blurred-cover header (cover, title, author, status, source), Add to
 * Library, reading mode, expandable summary, genre chips (open the source filtered by that genre), global search,
 * the chapter list with read chapters dimmed, locked ones locked, bookmarked ones marked and the current one marked,
 * newest/oldest order, Unread / Downloaded / Bookmarked filters, long-press for Mark Read / Unread, Mark Previous as
 * Read, Bookmark and Select (then a long-press on another chapter picks the range between; the select bar's ⋯ marks
 * the picked chapters read / unread or bookmarks them), Migrate (library series), and a floating Start / Resume button.
 * "Also On" lists the same series on other sources (chapter counts, open or read there: also-on-sheet.tsx); adding a
 * series that is already in the library from another source asks first (Open It / Add Anyway / Switch Source).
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
import { otherListings } from './also-on.ts';
import { NsfwMark, SourceBadge, useAsync } from './common.tsx';
import { loadMangaLibrary, mangaCall, mangaChanged, mangaLibrary, mangaLibraryKeys, mangaSources, mangaVersion } from './data.ts';
import { MangaAlsoOnList } from './more.tsx';
import { MODE_LABEL, modeFor, setSeriesMode, type ReaderMode } from './prefs.ts';
import type { MangaChapter, MangaDetails, MangaLibrary, MangaLibraryEntry, MangaMigrateSummary, MangaStatus, MangaSummary } from './types.ts';
import { verifyThen } from './verify.ts';
import { invertKeys } from '../shell/select-range.ts';
import { ChapterDlMark, chapterDlActions, DownloadSheet, queueSeriesChapters, SelectBar, useChapterSelect, useSeriesDownloads } from './chapter-downloads.tsx';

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
  const [desc, setDesc] = useState(true);
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [savedOnly, setSavedOnly] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [dlOpen, setDlOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [alsoOpen, setAlsoOpen] = useState(false);
  const listWrap = useRef<HTMLDivElement>(null);

  const d: Partial<MangaDetails> & MangaSummary = details.data ?? props.preview ?? { sourceId: props.sourceId, key: props.mangaKey, title: '' };
  const source = mangaSources.value?.find((s) => s.id === props.sourceId);
  const inLib = mangaLibraryKeys.value.has(id);
  const list = chapters.data ?? [];
  const resume = useMemo(() => resumeChapter(list), [list]);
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
  const version = mangaVersion.value;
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

  async function toggleLibrary(): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      if (inLib) {
        mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.remove', { sourceId: props.sourceId, key: props.mangaKey });
        showToast('Removed from library', { undo: () => void toggleLibraryAdd() });
      } else {
        const twin = libraryTwin();
        if (twin && (await twinChoice(twin))) return;
        await toggleLibraryAdd();
        showToast('Added to library');
      }
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
    }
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

  async function toggleLibraryAdd(): Promise<void> {
    mangaLibrary.value = await mangaCall<MangaLibrary>('manga.library.add', { sourceId: props.sourceId, key: props.mangaKey, title: d.title, ...(d.cover ? { cover: d.cover } : {}), ...(d.author ? { author: d.author } : {}) });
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
            return (
              <button
                type="button"
                class={`chapter-row tap tap-row${c.read ? ' is-read' : ''}${c.locked ? ' is-locked' : ''}${current ? ' is-current' : ''}${sel.picked.has(c.key) ? ' is-selected' : ''}`}
                aria-pressed={sel.active ? sel.picked.has(c.key) : undefined}
                aria-current={current ? 'step' : undefined}
                data-testid="manga-chapter-row"
                data-key={c.key}
                onClick={() => open(c)}
              >
                <span class="chapter-main">
                  <span class="chapter-title ellipsis">{c.title}</span>
                  {sub && <span class="chapter-sub ellipsis">{sub}</span>}
                </span>
                {c.bookmarked && <Icon name="bookmark.fill" size={14} class="chapter-bookmark" />}
                {c.locked && <Icon name="lock.fill" size={15} class="chapter-lock" />}
                <ChapterDlMark chapterKey={c.key} dl={dl} />
              </button>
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
  ) : resume.chapter && chapters.data ? (
      <button type="button" class="fab tap tap-fill" onClick={() => resume.chapter && open(resume.chapter)} data-testid="manga-resume">
        <Icon name="play.fill" size={15} />
        <span class="fab-text">
          <span class="fab-label">{resume.started ? 'Resume' : 'Start Reading'}</span>
          <span class="fab-sub ellipsis">{resume.chapter.title}</span>
        </span>
      </button>
    ) : null;

  return (
    <Screen title={d.title} back transparentUntil={150} class="novel-screen" testId="screen-manga-series" onRefresh={async () => void (await Promise.all([details.reload(), chapters.reload()]))} overlay={fab}>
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
      <div class="novel-actions">
        <button type="button" class={`novel-action tap tap-dim${inLib ? ' is-on' : ''}`} onClick={() => void toggleLibrary()} disabled={!d.title} data-testid="manga-library-toggle" aria-pressed={inLib}>
          <Icon name={inLib ? 'heart.fill' : 'heart'} size={24} />
          <span>{inLib ? 'In Library' : 'Add to Library'}</span>
        </button>
        <button type="button" class="novel-action tap tap-dim" onClick={() => void pickMode()} data-testid="manga-mode">
          <Icon name={mode === 'webtoon' ? 'rectangle.portrait' : mode === 'double' ? 'rectangle.split.2x1' : 'square.stack'} size={24} />
          <span>{MODE_LABEL[mode]}</span>
        </button>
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
      {d.genres && d.genres.length > 0 && (
        <div class={`genre-row${expanded ? ' is-wrapped' : ' hscroll'}`}>
          {d.genres.map((g) => (
            <button type="button" class="chip pressable" key={g} onClick={() => pushV2({ name: 'mangaSearch', query: g })}>
              {g}
            </button>
          ))}
        </div>
      )}
      {inLib && (
        <button type="button" class="novel-row tap tap-row" onClick={() => pushV2({ name: 'mangaMigrate', sourceId: props.sourceId, key: props.mangaKey, title: d.title })} data-testid="manga-migrate">
          <Icon name="arrow.triangle.2.circlepath" size={17} class="novel-row-icon" />
          <span class="novel-row-title">Migrate</span>
          <span class="novel-row-sub ellipsis">Move it to another source, progress kept</span>
          <Icon name="chevron.right" size={13} class="row-chevron" />
        </button>
      )}
      {d.title && (
        <button type="button" class="novel-row tap tap-row" onClick={() => setAlsoOpen(true)} data-testid="manga-also-on">
          <Icon name="square.stack" size={17} class="novel-row-icon" />
          <span class="novel-row-title">{also.length ? 'Also On' : 'Other Sources'}</span>
          <span class="novel-row-sub ellipsis">{also.length ? alsoNames : 'Find this series on your other sources'}</span>
          {also.length > 0 && (
            <span class="mg-also-badges" aria-hidden="true">
              {also.slice(0, 3).map((m) => {
                const s = mangaSources.value?.find((x) => x.id === m.sourceId);
                return <SourceBadge key={m.sourceId} name={s?.name ?? m.sourceId} icon={s?.icon} size={18} />;
              })}
            </span>
          )}
          <Icon name="chevron.right" size={13} class="row-chevron" />
        </button>
      )}
      {d.title && (
        <button type="button" class="novel-row tap tap-row" onClick={() => pushV2({ name: 'mangaSearch', query: d.title })} data-testid="manga-global-search">
          <Icon name="magnifyingglass" size={17} class="novel-row-icon" />
          <span class="novel-row-title">Global Search</span>
          <span class="novel-row-sub ellipsis">Find “{d.title}” in all sources</span>
          <Icon name="chevron.right" size={13} class="row-chevron" />
        </button>
      )}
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
      <Sheet open={alsoOpen} onClose={() => setAlsoOpen(false)} title="Sources" detents={['fit']} testId="manga-also-sheet">
        {alsoOpen && <MangaAlsoOnList series={{ ...d, title: d.title || props.mangaKey }} {...(chapters.data ? { chapterCount: list.length } : {})} onClose={() => setAlsoOpen(false)} />}
      </Sheet>
      <DownloadSheet open={dlOpen} onClose={() => setDlOpen(false)} series={series} chapters={list} {...(resume.chapter ? { resumeKey: resume.chapter.key } : {})} dl={dl} onSelect={sel.start} />
    </Screen>
  );
}
