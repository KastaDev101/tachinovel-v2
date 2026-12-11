/**
 * A manga's page, in the novel page's look: blurred-cover header (cover, title, author, status, source), Add to
 * Library, reading mode, expandable summary, genre chips (open the source filtered by that genre), global search,
 * the chapter list with read chapters dimmed, locked ones locked and the current one marked, newest/oldest order,
 * long-press for Mark Read / Unread, and a floating Start / Resume button.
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
import { NsfwMark, useAsync } from './common.tsx';
import { mangaCall, mangaChanged, mangaLibrary, mangaLibraryKeys, mangaSources, mangaVersion } from './data.ts';
import { MODE_LABEL, modeFor, setSeriesMode, type ReaderMode } from './prefs.ts';
import type { MangaChapter, MangaDetails, MangaLibrary, MangaStatus, MangaSummary } from './types.ts';
import { verifyThen } from './verify.ts';
import { ChapterDlMark, chapterDlActions, DownloadSheet, queueSeriesChapters, SelectBar, useChapterSelect, useSeriesDownloads } from './chapter-downloads.tsx';

const ROW_H = 60;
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
  const [dlOpen, setDlOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const listWrap = useRef<HTMLDivElement>(null);

  const d: Partial<MangaDetails> & MangaSummary = details.data ?? props.preview ?? { sourceId: props.sourceId, key: props.mangaKey, title: '' };
  const source = mangaSources.value?.find((s) => s.id === props.sourceId);
  const inLib = mangaLibraryKeys.value.has(id);
  const list = chapters.data ?? [];
  const resume = useMemo(() => resumeChapter(list), [list]);
  const dl = useSeriesDownloads(props.sourceId, props.mangaKey, list);
  const sel = useChapterSelect();
  const order = useMemo(() => {
    const l = list.filter((c) => (!unreadOnly || !c.read) && (!savedOnly || dl.saved.has(c.key)));
    return desc ? l : [...l].reverse();
  }, [list, desc, unreadOnly, savedOnly, dl]);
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
      if (c.locked) showToast('Locked chapters can’t be downloaded');
      else sel.toggle(c.key);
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
    const actions = [{ title: c.read ? 'Mark as Unread' : 'Mark as Read' }, { title: 'Mark Previous as Read' }, ...extra.map((x) => ({ title: x.title, ...(x.destructive ? { destructive: true } : {}) }))];
    const i = await actionSheet({ title: c.title, actions });
    if (i < 0) return;
    const more = extra[i - 2];
    if (more) {
      await more.run().catch(() => errorToast('Couldn’t change the download'));
      return;
    }
    const idx = list.indexOf(c);
    const targets = i === 0 ? [c] : list.slice(idx + 1);
    try {
      await mangaCall('manga.progress.mark', { sourceId: props.sourceId, key: props.mangaKey, chapterKeys: targets.map((t) => t.key), read: i === 0 ? !c.read : true });
      await chapters.reload();
      mangaChanged();
    } catch {
      errorToast('Couldn’t change the read marks');
    }
  }

  const series = { sourceId: props.sourceId, key: props.mangaKey, title: d.title || props.mangaKey, ...(d.cover ? { cover: d.cover } : {}) };
  const loading = !details.data && details.status === 'loading';
  const summary = (d.description ?? '').split(/\n+/).filter(Boolean);
  const stats = [...(list.length ? [`${formatCount(list.length)} ${list.length === 1 ? 'chapter' : 'chapters'}`] : []), ...(readCount > 0 ? [readCount === list.length ? 'All read' : `${Math.min(99, Math.floor((readCount / list.length) * 100))}% read`] : [])];

  let chapterBody: VNode;
  if (!chapters.data && chapters.status === 'error' && chapters.error) chapterBody = <ErrorState error={chapters.error} onRetry={() => void chapters.reload()} onSolve={verifyThen(props.sourceId, () => void chapters.reload())} compact />;
  else if (!chapters.data) chapterBody = <SkeletonRows count={10} height={ROW_H} />;
  else if (order.length === 0) chapterBody = <p class="list-footnote">{list.length === 0 ? 'No chapters yet.' : savedOnly ? 'No downloaded chapters.' : 'No unread chapters.'}</p>;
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
      total={list.filter((c) => !c.locked).length}
      onCancel={sel.stop}
      onAll={() => sel.setAll(sel.picked.size === list.filter((c) => !c.locked).length ? [] : list.filter((c) => !c.locked).map((c) => c.key))}
      onDownload={() => {
        const picked = list.filter((c) => sel.picked.has(c.key));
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
          {(unreadOnly || savedOnly) && <span class="chapters-filtered"> · {formatCount(order.length)} shown</span>}
        </h2>
        <div class="chapter-tools">
          {chapters.data && list.length > 0 && <BarButton icon="arrow.down.circle" label="Download chapters" onClick={() => setDlOpen(true)} testId="manga-download" />}
          <BarButton icon="line.3.horizontal.decrease" label="Filter and sort chapters" active={unreadOnly || savedOnly} onClick={() => setSheetOpen(true)} testId="manga-chapter-filter" />
        </div>
      </div>
      <div ref={listWrap}>{chapterBody}</div>
      <div class="list-bottom-pad" />
      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title="Chapters" detents={['fit']} testId="manga-chapter-sheet">
        <Section header="Filter">
          <CheckRow variant="checkbox" title="Unread" checked={unreadOnly} onClick={() => setUnreadOnly(!unreadOnly)} testId="manga-cf-unread" />
          <CheckRow variant="checkbox" title="Downloaded" checked={savedOnly} onClick={() => setSavedOnly(!savedOnly)} testId="manga-cf-downloaded" />
        </Section>
        <Section header="Sort">
          <CheckRow title="Newest first" checked={desc} onClick={() => setDesc(true)} testId="manga-sort-desc" />
          <CheckRow title="Oldest first" checked={!desc} onClick={() => setDesc(false)} testId="manga-sort-asc" />
        </Section>
      </Sheet>
      <DownloadSheet open={dlOpen} onClose={() => setDlOpen(false)} series={series} chapters={list} {...(resume.chapter ? { resumeKey: resume.chapter.key } : {})} dl={dl} onSelect={sel.start} />
    </Screen>
  );
}
