/**
 * Downloads on a series page (Tachimanga's way): the Download sheet (Next Chapter, Next 5, Next 10, All Unread, All,
 * Select Chapters, Delete Downloaded), a download button on each chapter row (arrow, waiting, a progress ring while
 * it downloads, check once saved, failed; tap for Delete / Cancel / Retry), select mode (tap to pick, long-press picks the whole range up to the last pick) and the
 * long-press menu's Download / Delete Download / Cancel Download. Locked chapters are never queued.
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { Row, Section } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { addRange } from '../shell/select-range.ts';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { plural } from '@v1/ui/lib/format.ts';
import { actionSheet, confirmAlert } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { MangaDownload } from '../../core/manga/contract.ts';
import { mangaCall } from './data.ts';
import { cancelDownloads, deleteDownloads, mangaDlProgress, mangaDownloads, queueChapters, retryDownloads } from './downloads.ts';
import type { MangaChapter } from './types.ts';

export interface SeriesDownloads {
  /** Chapter keys saved on this phone. */
  saved: ReadonlySet<string>;
  /** Chapters in the queue, by chapter key. */
  queue: ReadonlyMap<string, MangaDownload>;
}

const EMPTY: SeriesDownloads = { saved: new Set(), queue: new Map() };

/** This series' saved and queued chapters; follows every change of the queue. */
export function useSeriesDownloads(sourceId: string, key: string, chapters: readonly MangaChapter[]): SeriesDownloads {
  const [v, setV] = useState<SeriesDownloads>(EMPTY);
  const state = mangaDownloads.value;
  const list = useRef(chapters);
  list.current = chapters;
  useEffect(() => {
    let live = true;
    void mangaCall<{ saved: Record<string, number>; queue: MangaDownload[] }>('manga.downloads.series', { sourceId, key })
      .then((r) => live && setV({ saved: new Set(Object.keys(r.saved)), queue: new Map(r.queue.map((x) => [x.chapter.key, x])) }))
      .catch(() => {
        // No engine: the chapter list's own marks (downloaded) stand in.
        if (live) setV({ saved: new Set(list.current.filter((c) => c.downloaded).map((c) => c.key)), queue: new Map() });
      });
    return () => {
      live = false;
    };
  }, [sourceId, key, state, chapters.length]);
  return v;
}

function Ring(props: { fraction: number }): VNode {
  const r = 8;
  const len = 2 * Math.PI * r;
  return (
    <svg class="mg-dl-ring" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r={r} class="mg-dl-ring-track" />
      <circle cx="10" cy="10" r={r} class="mg-dl-ring-fill" style={{ strokeDasharray: `${len}`, strokeDashoffset: `${len * (1 - props.fraction)}` }} />
    </svg>
  );
}

/**
 * The download button at the end of a chapter row (44 pt wide, the row's full height): a download arrow; a clock while
 * it waits; a progress ring while it downloads; a check once saved. Tapping the arrow queues the chapter; tapping
 * any other state offers what fits (Delete Download, Cancel, Retry). Locked chapters show a lock and no button.
 */
export function ChapterDlButton(props: { chapter: MangaChapter; dl: SeriesDownloads; series: { sourceId: string; key: string; title: string; cover?: string } }): VNode {
  const c = props.chapter;
  if (c.locked)
    return (
      <span class="mg-dl-btn is-locked" aria-label="Locked on the site" data-testid="manga-chapter-locked">
        <Icon name="lock.fill" size={15} />
      </span>
    );
  const q = props.dl.queue.get(c.key);
  const saved = props.dl.saved.has(c.key);
  const f = q?.status === 'running' ? (mangaDlProgress.value.get(q.id) ?? (q.pages ? (q.saved ?? 0) / q.pages : 0)) : 0;
  const [cls, icon, label, testId] = saved
    ? ['is-saved', 'checkmark.circle.fill', 'Downloaded', 'manga-chapter-downloaded']
    : !q
      ? ['is-none', 'arrow.down.circle', 'Download chapter', 'manga-chapter-download']
      : q.status === 'running'
        ? ['is-running', '', `Downloading, ${Math.round(f * 100)}%`, 'manga-chapter-downloading']
        : q.status === 'failed'
          ? ['is-failed', 'exclamationmark.triangle', `Download failed${q.error ? `: ${q.error}` : ''}`, 'manga-chapter-queued']
          : q.status === 'paused'
            ? ['is-paused', 'pause.fill', 'Download paused', 'manga-chapter-queued']
            : ['is-queued', 'clock.fill', 'Waiting to download', 'manga-chapter-queued'];
  const tap = async (): Promise<void> => {
    const acts = chapterDlActions(c, props.dl, props.series);
    if (!saved && !q) return void (await acts[0]?.run());
    const i = await actionSheet({ title: c.title, ...(saved ? { message: 'Saved on this iPhone' } : {}), actions: acts.map((a) => ({ title: a.title, ...(a.destructive ? { destructive: true } : {}) })) });
    await acts[i]?.run().catch(() => errorToast('Couldn’t change the download'));
  };
  return (
    <button type="button" class={`mg-dl-btn tap tap-dim ${cls}`} onClick={() => void tap()} aria-label={label} data-testid={testId}>
      {cls === 'is-running' ? <Ring fraction={f} /> : <Icon name={icon} size={cls === 'is-none' || cls === 'is-saved' ? 22 : 17} />}
    </button>
  );
}

/** Long-press menu entries for one chapter (after Mark Read / Mark Previous). */
export function chapterDlActions(c: MangaChapter, dl: SeriesDownloads, series: { sourceId: string; key: string; title: string; cover?: string }): { title: string; destructive?: boolean; run: () => Promise<void> }[] {
  if (c.locked) return [];
  if (dl.saved.has(c.key)) return [{ title: 'Delete Download', destructive: true, run: async () => void (await deleteDownloads({ sourceId: series.sourceId, key: series.key, chapterKeys: [c.key] })) }];
  const q = dl.queue.get(c.key);
  if (q?.status === 'failed') return [{ title: 'Retry Download', run: () => retryDownloads([q.id]) }, { title: 'Cancel Download', destructive: true, run: () => cancelDownloads([q.id]) }];
  if (q) return [{ title: 'Cancel Download', destructive: true, run: () => cancelDownloads([q.id]) }];
  return [{ title: 'Download', run: async () => void (await queue(series, [c])) }];
}

async function queue(series: { sourceId: string; key: string; title: string; cover?: string }, list: readonly MangaChapter[]): Promise<void> {
  const open = list.filter((c) => !c.locked);
  const locked = list.length - open.length;
  if (!open.length) {
    showToast(locked ? 'Locked chapters can’t be downloaded' : 'Nothing new to download');
    return;
  }
  try {
    const r = await queueChapters(series, open.map((c) => c.key));
    const skipped = locked + r.locked;
    if (r.added) showToast(`Downloading ${plural(r.added, 'chapter')}${skipped ? ` · ${skipped} locked left out` : ''}`);
    else showToast(skipped ? 'Locked chapters can’t be downloaded' : 'Already downloaded or waiting');
  } catch {
    errorToast('Couldn’t start the downloads');
  }
}

/** Chapters in reading order (oldest first) from the list as the source gives it (newest first). */
function readingOrder(list: readonly MangaChapter[]): MangaChapter[] {
  const first = list[0]?.number;
  const last = list[list.length - 1]?.number;
  return first !== undefined && last !== undefined && first < last ? [...list] : [...list].reverse();
}

/** The Download sheet behind the chapter list's download button. */
export function DownloadSheet(props: {
  open: boolean;
  onClose: () => void;
  series: { sourceId: string; key: string; title: string; cover?: string };
  chapters: readonly MangaChapter[];
  /** The chapter to read next (Start / Resume), where "Next" counts from. */
  resumeKey?: string;
  dl: SeriesDownloads;
  onSelect: () => void;
}): VNode {
  const ordered = readingOrder(props.chapters);
  const at = Math.max(0, ordered.findIndex((c) => c.key === props.resumeKey));
  const notSaved = (c: MangaChapter): boolean => !props.dl.saved.has(c.key) && !props.dl.queue.has(c.key);
  const next = (n: number): MangaChapter[] => ordered.slice(at).filter((c) => !c.read && notSaved(c)).slice(0, n);
  const unread = ordered.filter((c) => !c.read && notSaved(c));
  const all = ordered.filter(notSaved);
  const savedCount = props.dl.saved.size;
  const pick = (list: MangaChapter[]) => () => {
    props.onClose();
    void queue(props.series, list);
  };
  const count = (n: number): string => (n ? String(n) : '');
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Download" detents={['fit']} testId="manga-download-sheet">
      <Section>
        <Row title="Next Chapter" value={count(next(1).length)} onClick={pick(next(1))} disabled={!next(1).length} testId="manga-dl-next1" />
        <Row title="Next 5 Chapters" value={count(next(5).length)} onClick={pick(next(5))} disabled={!next(5).length} testId="manga-dl-next5" />
        <Row title="Next 10 Chapters" value={count(next(10).length)} onClick={pick(next(10))} disabled={!next(10).length} testId="manga-dl-next10" />
        <Row title="All Unread" value={count(unread.length)} onClick={pick(unread)} disabled={!unread.length} testId="manga-dl-unread" />
        <Row title="All Chapters" value={count(all.length)} onClick={pick(all)} disabled={!all.length} testId="manga-dl-all" />
      </Section>
      <Section footer="Locked chapters are left out. Downloads stay in the app only and are not in iCloud backups.">
        <Row
          title="Select Chapters…"
          onClick={() => {
            props.onClose();
            props.onSelect();
          }}
          testId="manga-dl-select"
        />
        {savedCount > 0 && (
          <Row
            title={`Delete Downloaded (${savedCount})`}
            destructive
            testId="manga-dl-delete"
            onClick={() => {
              props.onClose();
              void (async () => {
                if (!(await confirmAlert('Delete Downloads?', `${plural(savedCount, 'saved chapter')} of this series will be deleted from this phone.`, 'Delete'))) return;
                const n = await deleteDownloads({ sourceId: props.series.sourceId, key: props.series.key }).catch(() => 0);
                showToast(`Deleted ${plural(n, 'download')}`);
              })();
            }}
          />
        )}
      </Section>
    </Sheet>
  );
}

/** Select mode: picked chapter keys; a long-press picks everything between the last pick and that chapter. */
export function useChapterSelect(): {
  active: boolean;
  picked: ReadonlySet<string>;
  start: () => void;
  stop: () => void;
  toggle: (key: string) => void;
  range: (key: string, order: readonly MangaChapter[]) => void;
  setAll: (keys: string[]) => void;
  /** Start with this chapter picked (the long-press menu's Select). */
  startWith: (key: string) => void;
} {
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [last, setLast] = useState<string | null>(null);
  return {
    active: picked !== null,
    picked: picked ?? new Set(),
    start: () => setPicked(new Set()),
    stop: () => {
      setPicked(null);
      setLast(null);
    },
    toggle: (key) => {
      const next = new Set(picked ?? []);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      setPicked(next);
      setLast(key);
    },
    range: (key, order) => {
      setPicked(addRange(picked ?? new Set(), order.map((c) => c.key), last, key));
      setLast(key);
    },
    setAll: (keys) => setPicked(new Set(keys)),
    startWith: (key) => {
      setPicked(new Set([key]));
      setLast(key);
    },
  };
}

/** The bar shown instead of Start / Resume while selecting. */
export function SelectBar(props: { count: number; total: number; onAll: () => void; onDownload: () => void; onCancel: () => void; /** Read marks, bookmarks, invert (an action sheet). */ onMore?: () => void }): VNode {
  return (
    <div class="mg-select-bar" data-testid="manga-select-bar">
      <button type="button" class="btn btn-plain tap tap-dim" onClick={props.onCancel} data-testid="manga-select-cancel">
        <span>Cancel</span>
      </button>
      <button type="button" class="btn btn-plain tap tap-dim" onClick={props.onAll} data-testid="manga-select-all">
        <span>{props.count === props.total ? 'Select None' : 'Select All'}</span>
      </button>
      {props.onMore && (
        <button type="button" class="btn btn-plain tap tap-dim mg-select-more" onClick={props.onMore} disabled={props.count === 0} aria-label="More actions" data-testid="manga-select-more">
          <Icon name="ellipsis.circle" size={24} />
        </button>
      )}
      <button type="button" class="btn btn-filled btn-medium tap tap-fill" disabled={props.count === 0} onClick={props.onDownload} data-testid="manga-select-download">
        <Icon name="arrow.down.circle" size={16} />
        <span>Download{props.count ? ` ${props.count}` : ''}</span>
      </button>
    </div>
  );
}

export { queue as queueSeriesChapters };
