/** Manhwa › Updates (new chapters of library series, by day) and Manhwa › History (what was read, newest first). */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { BarButton } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState, ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { dayLabel, groupByDay, timeOfDay } from '@v1/ui/lib/format.ts';
import { confirmAlert } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { mangaTab, selectMangaTab } from '../shell/sections.ts';
import { DemoNote, useAsync, useMangaReselect } from './common.tsx';
import { countNew, mangaCall, mangaChanged, mangaUnreadUpdates, mangaVersion, markUpdatesSeen, updatesSeenAt } from './data.ts';
import type { MangaHistoryEntry, MangaUpdate } from './types.ts';

/** Reloads when the tab shows again after something changed (reading, library). */
function useReloadWhenShown(tab: 'updates' | 'history', reload: () => Promise<void>): void {
  const seen = useRef(mangaVersion.peek());
  const shown = mangaTab.value === tab;
  const version = mangaVersion.value;
  useEffect(() => {
    if (shown && seen.current !== version) {
      seen.current = version;
      void reload();
    }
  }, [shown, version]);
}

export function MangaUpdatesScreen(): VNode {
  const data = useAsync(() => mangaCall<MangaUpdate[]>('manga.updates.list', { limit: 200 }), []);
  useReloadWhenShown('updates', data.reload);
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('updates', scroller);
  // What was new when the tab opened stays marked until it is left; the badge clears.
  const shown = mangaTab.value === 'updates';
  const seenAt = useRef(updatesSeenAt());
  useEffect(() => {
    if (shown) {
      seenAt.current = updatesSeenAt();
      markUpdatesSeen();
    }
  }, [shown]);
  useEffect(() => {
    if (data.data && !shown) mangaUnreadUpdates.value = countNew(data.data);
  }, [data.data]);
  const refresh = async (): Promise<void> => {
    await mangaCall('manga.updates.check').catch(() => undefined);
    await data.reload();
    mangaChanged();
  };
  const now = Date.now();

  let body: VNode;
  if (!data.data && data.status === 'error' && data.error) body = <ErrorState error={data.error} onRetry={() => void data.reload()} />;
  else if (!data.data) body = <SkeletonRows count={6} thumb />;
  else if (data.data.length === 0) body = <EmptyState icon="bolt.fill" title="No Updates Yet" message="New chapters of series in your library show up here." action={{ label: 'Browse Sources', onClick: () => selectMangaTab('browse') }} testId="manga-updates-empty" />;
  else
    body = (
      <div class="mg-list" data-testid="manga-updates-list">
        {groupByDay(data.data, (u) => u.foundAt, now).map((g) => (
          <div key={g.key}>
            <div class="day-header upd-day-header">
              <h3 class="upd-day-label">{g.label}</h3>
            </div>
            {g.items.map((u) => (
              <button
                type="button"
                key={`${u.sourceId}:${u.key}:${u.chapterKey}`}
                class={`media-row upd-main mg-row tap tap-row${u.read === true ? ' is-read' : ''}${u.read === undefined && u.foundAt > seenAt.current ? ' is-new' : ''}`}
                onClick={() => pushV2({ name: 'mangaReader', sourceId: u.sourceId, key: u.key, chapterKey: u.chapterKey, title: u.title })}
                data-testid="manga-update-row"
              >
                <Cover src={u.cover} title={u.title} class="cover-thumb" />
                <span class="media-main">
                  <span class="media-title ellipsis">{u.title}</span>
                  <span class="media-sub ellipsis">{u.chapterTitle}</span>
                </span>
                <span class="media-meta tabular">{timeOfDay(u.foundAt)}</span>
              </button>
            ))}
          </div>
        ))}
      </div>
    );
  return (
    <Screen title="Updates" large scrollRef={scroller} onRefresh={refresh} testId="screen-manga-updates">
      <DemoNote />
      {body}
    </Screen>
  );
}

export function MangaHistoryScreen(): VNode {
  const data = useAsync(() => mangaCall<MangaHistoryEntry[]>('manga.history.list', { limit: 200 }), []);
  useReloadWhenShown('history', data.reload);
  const scroller = useRef<HTMLDivElement>(null);
  useMangaReselect('history', scroller);
  const now = Date.now();
  const resume = (h: MangaHistoryEntry): void => pushV2({ name: 'mangaReader', sourceId: h.sourceId, key: h.key, chapterKey: h.chapterKey, title: h.title });
  // Rows removed while the list reloads (optimistic).
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const idOf = (h: MangaHistoryEntry): string => `${h.sourceId}:${h.key}`;

  async function remove(h: MangaHistoryEntry): Promise<void> {
    setGone((g) => new Set(g).add(idOf(h)));
    try {
      await mangaCall('manga.history.remove', { sourceId: h.sourceId, key: h.key });
      showToast('Removed from History');
    } catch (err) {
      setGone((g) => {
        const n = new Set(g);
        n.delete(idOf(h));
        return n;
      });
      errorToast(toUiError(err).message);
    }
  }

  async function clearAll(): Promise<void> {
    if (!(await confirmAlert('Clear History?', 'This removes all reading history. Your progress in each series is kept.', 'Clear History'))) return;
    try {
      await mangaCall('manga.history.remove', { all: true });
      setGone(new Set());
      await data.reload();
    } catch (err) {
      errorToast(toUiError(err).message);
    }
  }
  const rows = (data.data ?? []).filter((h) => !gone.has(idOf(h)));

  let body: VNode;
  if (!data.data && data.status === 'error' && data.error) body = <ErrorState error={data.error} onRetry={() => void data.reload()} />;
  else if (!data.data) body = <SkeletonRows count={6} thumb height={141} />;
  else if (rows.length === 0) body = <EmptyState icon="clock.fill" title="Nothing Read Yet" message="Chapters you read show up here so you can jump right back in." testId="manga-history-empty" />;
  else
    body = (
      <div class="hist-list mg-hist" data-testid="manga-history-list">
        {rows.map((h) => {
          const pct = h.pageCount ? Math.min(1, (h.page + 1) / h.pageCount) : 0;
          return (
            <div class="sw-row" key={`${h.sourceId}:${h.key}`} data-testid="manga-history-row">
              <div class="sw-content hist-row">
                <button type="button" class="hist-main tap tap-row" onClick={() => resume(h)} aria-label={`Resume ${h.title}`}>
                  <Cover src={h.cover} title={h.title} class="hist-cover" />
                  <span class="hist-text">
                    <span class="hist-title clamp-2">{h.title}</span>
                    <span class="hist-chapter ellipsis">{h.chapterTitle}</span>
                    <span class="hist-meta tabular">
                      <Icon name="clock" size={16} />
                      {dayLabel(h.at, now)} {timeOfDay(h.at)}
                      <span class="hist-time">{pct >= 0.995 ? ' · Finished' : ` · Page ${h.page + 1}${h.pageCount ? ` of ${h.pageCount}` : ''}`}</span>
                    </span>
                  </span>
                </button>
                <button type="button" class="hist-remove tap tap-dim" aria-label={`Remove ${h.title} from history`} onClick={() => void remove(h)} data-testid="manga-history-remove">
                  <Icon name="trash" size={22} />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    );
  return (
    <Screen
      title="History"
      large
      right={<BarButton icon="xmark.bin" label="Clear history" disabled={rows.length === 0} onClick={() => void clearAll()} testId="manga-history-clear" />}
      scrollRef={scroller}
      onRefresh={data.reload}
      testId="screen-manga-history"
    >
      <DemoNote />
      {body}
    </Screen>
  );
}
