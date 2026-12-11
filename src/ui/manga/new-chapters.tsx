/**
 * Manhwa › New Chapters: every chapter the update checks found for library series, newest first, grouped by day
 * (Today, Yesterday, the weekday, then the date), like Anime's New Episodes. Not a tab (there is no Updates tab since
 * 2026-12-10): it opens from Manhwa › More, the Library's ⋯ menu and its New Since Last Check filter.
 * Tap a row to read the chapter. Swipe right: mark it read / unread; swipe left: download it. Long-press: the same,
 * plus Open Series. Mark All Read (with Undo) in the nav bar; pull down to check for new chapters now.
 * In ui-manga-more.js (more-entry.ts): opened rarely.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { groupByDay, timeOfDay } from '@v1/ui/lib/format.ts';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import { attachSwipe } from '@v1/ui/lib/swipe.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { updateCheckText } from '../shell/update-result.ts';
import { DemoNote, useAsync } from './common.tsx';
import { mangaCall, mangaChanged, mangaVersion, markUpdatesSeen } from './data.ts';
import { queueChapters } from './downloads.ts';
import type { MangaUpdate } from './types.ts';

/** The most rows asked for (about a month of a big library). */
const LIMIT = 500;

const rowKey = (u: Pick<MangaUpdate, 'sourceId' | 'key' | 'chapterKey'>): string => `${u.sourceId}\u0001${u.key}\u0001${u.chapterKey}`;

/** "Queued 2 chapters" / "Already downloaded" / "Locked on the site": what a download tap did. */
export function queuedText(r: { added: number; locked: number; already: number }): string {
  if (r.added > 0) return `Downloading ${r.added === 1 ? '1 chapter' : `${r.added} chapters`}`;
  if (r.locked > 0) return 'This chapter is locked on the site';
  return 'Already downloaded or in the queue';
}

export function MangaNewChaptersScreen(): VNode {
  const data = useAsync(() => mangaCall<MangaUpdate[]>('manga.updates.list', { limit: LIMIT }), []);
  // Read marks changed here before the list reloads (optimistic).
  const [marks, setMarks] = useState<ReadonlyMap<string, boolean>>(new Map());
  const version = mangaVersion.value;
  const first = useRef(version);
  useEffect(() => {
    if (version === first.current) return;
    first.current = version;
    void data.reload().then(() => setMarks(new Map()));
  }, [version]);
  // Opened: what was found so far counts as seen (the tab's dot and the notification's total start over).
  useEffect(() => {
    if (data.data) markUpdatesSeen();
  }, [data.data]);

  const rows = useMemo(() => (data.data ?? []).map((u) => (marks.has(rowKey(u)) ? { ...u, read: marks.get(rowKey(u)) === true } : u)), [data.data, marks]);
  const now = Date.now();
  const days = useMemo(() => groupByDay(rows, (u) => u.foundAt, now), [rows]);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  async function setRead(list: readonly MangaUpdate[], read: boolean): Promise<void> {
    if (!list.length) return;
    setMarks((m) => {
      const n = new Map(m);
      for (const u of list) n.set(rowKey(u), read);
      return n;
    });
    const bySeries = new Map<string, { sourceId: string; key: string; chapterKeys: string[] }>();
    for (const u of list) {
      const k = `${u.sourceId}\u0001${u.key}`;
      const g = bySeries.get(k) ?? { sourceId: u.sourceId, key: u.key, chapterKeys: [] };
      g.chapterKeys.push(u.chapterKey);
      bySeries.set(k, g);
    }
    try {
      for (const g of bySeries.values()) await mangaCall('manga.progress.mark', { ...g, read });
    } catch {
      errorToast('Couldn’t change the read marks');
      setMarks(new Map());
    }
    mangaChanged();
  }

  async function download(u: MangaUpdate): Promise<void> {
    try {
      showToast(queuedText(await queueChapters({ sourceId: u.sourceId, key: u.key, title: u.title, ...(u.cover ? { cover: u.cover } : {}) }, [u.chapterKey])));
    } catch {
      errorToast('Couldn’t queue the download');
    }
  }

  const read = (u: MangaUpdate): void => pushV2({ name: 'mangaReader', sourceId: u.sourceId, key: u.key, chapterKey: u.chapterKey, title: u.title });
  const openSeries = (u: MangaUpdate): void => pushV2({ name: 'mangaSeries', sourceId: u.sourceId, key: u.key, preview: u });

  async function rowMenu(u: MangaUpdate): Promise<void> {
    const acts: { title: string; run: () => void }[] = [
      { title: u.read ? 'Mark as Unread' : 'Mark as Read', run: () => void setRead([u], !u.read) },
      { title: 'Download', run: () => void download(u) },
      { title: 'Open Series', run: () => openSeries(u) },
    ];
    const i = await actionSheet({ title: u.chapterTitle, message: u.title, actions: acts.map((a) => ({ title: a.title })) });
    acts[i]?.run();
  }

  const listEl = useRef<HTMLDivElement>(null);
  const menuRef = useRef(rowMenu);
  menuRef.current = rowMenu;
  const actRef = useRef({ setRead, download });
  actRef.current = { setRead, download };
  const hasRows = rows.length > 0;
  useEffect(() => {
    const el = listEl.current;
    if (!el) return;
    const find = (t: HTMLElement): MangaUpdate | undefined => rowsRef.current.find((u) => rowKey(u) === t.dataset['key']);
    const offLong = attachLongPress(el, '[data-key]', (t) => {
      const u = find(t);
      if (u) void menuRef.current(u);
    });
    const offSwipe = attachSwipe(el, {
      onCommit: (row, side) => {
        const u = find(row);
        if (!u) return;
        if (side === 'leading') void actRef.current.setRead([u], !u.read);
        else void actRef.current.download(u);
      },
    });
    return () => {
      offLong();
      offSwipe();
    };
  }, [hasRows]);

  const unread = rows.filter((u) => !u.read);
  function markAllRead(): void {
    const list = unread;
    if (!list.length) return;
    void setRead(list, true);
    showToast(`Marked ${list.length === 1 ? '1 chapter' : `${list.length} chapters`} as read`, { undo: () => void setRead(list, false) });
  }

  const refresh = async (): Promise<void> => {
    const r = await mangaCall<{ newChapters?: number; failed?: number }>('manga.updates.check').catch(() => null);
    if (r) showToast(updateCheckText(r));
    else errorToast('Couldn’t check for new chapters');
    mangaChanged();
    await data.reload();
    setMarks(new Map());
  };

  let body: VNode;
  if (!data.data && data.status === 'error' && data.error) body = <ErrorState error={data.error} onRetry={() => void data.reload()} />;
  else if (!data.data) body = <SkeletonRows count={6} thumb />;
  else if (!hasRows)
    body = <EmptyState icon="bolt.fill" title="No New Chapters" message="When an update check finds new chapters of the series in your library, they show up here by day. Pull down to check now." testId="manga-new-empty" />;
  else
    body = (
      <div ref={listEl} data-testid="manga-new-list">
        {days.map((d) => (
          <section key={d.key} data-testid="manga-new-day">
            <h3 class="day-header">{d.label}</h3>
            {d.items.map((u) => (
              <div class="sw-row upd-row" key={rowKey(u)} data-swipe data-leading="read" data-trailing="download" data-key={rowKey(u)} data-read={u.read === true} data-testid="manga-new-row">
                <div class="sw-actions is-leading" aria-hidden="true">
                  <span class="sw-action">
                    <Icon name={u.read ? 'circle' : 'checkmark.circle'} size={22} />
                    {u.read ? 'Unread' : 'Read'}
                  </span>
                </div>
                <div class="sw-actions is-trailing mg-new-dl" aria-hidden="true">
                  <span class="sw-action">
                    <Icon name="arrow.down.circle" size={22} />
                    Download
                  </span>
                </div>
                <div class="sw-content upd-content">
                  <button type="button" class={`media-row upd-main tap tap-row${u.read ? ' is-read' : ''}`} onClick={() => read(u)} aria-label={`${u.title}, ${u.chapterTitle}, ${timeOfDay(u.foundAt)}${u.read ? ', read' : ''}`}>
                    <Cover src={u.cover} title={u.title} class="cover-thumb" />
                    <span class="media-main">
                      <span class="media-title ellipsis">{u.title}</span>
                      <span class="media-sub ellipsis">{u.chapterTitle}</span>
                    </span>
                    <span class="media-meta tabular">{timeOfDay(u.foundAt)}</span>
                  </button>
                  <button type="button" class="upd-download tap tap-dim" onClick={() => void download(u)} aria-label={`Download ${u.chapterTitle}`} data-testid="manga-new-download">
                    <Icon name="arrow.down.circle" size={22} />
                  </button>
                </div>
              </div>
            ))}
          </section>
        ))}
      </div>
    );

  return (
    <Screen
      title="New Chapters"
      back
      right={<BarButton text="Mark All Read" disabled={unread.length === 0} onClick={markAllRead} testId="manga-new-read-all" />}
      onRefresh={refresh}
      testId="screen-manga-new"
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
