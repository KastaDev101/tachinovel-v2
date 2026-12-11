/**
 * Manhwa › More › Downloads: the queue (progress, Pause All / Resume All, drag to reorder, tap a chapter for Pause,
 * Resume, Retry, Move to Top, Cancel; Retry Failed) and the chapters on this phone per series (size, delete per
 * series, Delete All). Settings › Manhwa › Downloads is MangaDownloadSettings below.
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { BarButton, Row, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { ReorderList } from '@v1/ui/components/reorder-list.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { plural } from '@v1/ui/lib/format.ts';
import { actionSheet, confirmAlert } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { MangaDownload, MangaDownloadSeries, MangaDownloadSettings as DlSettings } from '../../core/manga/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { activeSection, mangaTab } from '../shell/sections.ts';
import { DemoNote } from './common.tsx';
import { chapterTitle } from './core-adapter.ts';
import { mangaLibrary } from './data.ts';
import {
  bytesLabel,
  cancelDownloads,
  deleteDownloads,
  mangaDlBlocked,
  mangaDlProgress,
  mangaDownloads,
  pauseDownloads,
  refreshDownloads,
  reorderDownloads,
  resumeDownloads,
  retryDownloads,
  setDownloadSettings,
  startMangaDownloads,
} from './downloads.ts';

const STATUS: Record<MangaDownload['status'], string> = { queued: 'Waiting', running: 'Downloading', paused: 'Paused', failed: 'Failed', done: 'Saved' };

function queueSub(x: MangaDownload, fraction: number | undefined, paused?: boolean): string {
  // Pause All: what waits reads Paused too (it won't start until Resume All).
  if (paused && x.status === 'queued') return STATUS.paused;
  if (x.status === 'running') {
    const pct = Math.round((fraction ?? (x.pages ? (x.saved ?? 0) / x.pages : 0)) * 100);
    return `${STATUS.running} · ${pct}%${x.pages ? ` of ${plural(x.pages, 'page')}` : ''}`;
  }
  if (x.status === 'failed') return `${STATUS.failed}${x.error ? ` · ${x.error}` : ''}`;
  if (x.status === 'queued' && x.retryAt && x.error) return `Trying again soon · ${x.error}`;
  return STATUS[x.status];
}

async function queueMenu(x: MangaDownload): Promise<void> {
  // The queue as it is now (the row's own index can be from before a reorder).
  const first = mangaDownloads.peek()?.queue[0]?.id === x.id;
  const acts: { title: string; destructive?: boolean; run: () => Promise<void> }[] = [];
  if (x.status === 'failed') acts.push({ title: 'Retry', run: () => retryDownloads([x.id]) });
  else if (x.status === 'paused') acts.push({ title: 'Resume', run: () => resumeDownloads([x.id]) });
  else acts.push({ title: 'Pause', run: () => pauseDownloads([x.id]) });
  if (!first) acts.push({ title: 'Move to Top', run: () => reorderDownloads([x.id]) });
  acts.push({ title: 'Cancel Download', destructive: true, run: () => cancelDownloads([x.id]) });
  const i = await actionSheet({ title: `${x.title} · ${chapterTitle(x.chapter)}`, actions: acts.map((a) => ({ title: a.title, ...(a.destructive ? { destructive: true } : {}) })) });
  await acts[i]?.run().catch(() => errorToast('Couldn’t change the download'));
}

async function seriesMenu(s: MangaDownloadSeries): Promise<void> {
  const i = await actionSheet({ title: s.title, message: `${plural(s.chapters, 'chapter')} · ${bytesLabel(s.bytes)}`, actions: [{ title: 'Open Series' }, { title: 'Delete Downloads', destructive: true }] });
  if (i === 0) pushV2({ name: 'mangaSeries', sourceId: s.sourceId, key: s.key, preview: { sourceId: s.sourceId, key: s.key, title: s.title, ...(s.cover ? { cover: s.cover } : {}) } });
  if (i === 1) {
    const n = await deleteDownloads({ sourceId: s.sourceId, key: s.key }).catch(() => 0);
    showToast(`Deleted ${plural(n, 'download')}`);
  }
}

/** Manhwa's Downloads tab (`tab`: a root screen, re-read each time the tab shows), and More › Downloads. */
export function MangaDownloadsScreen({ tab = false }: { tab?: boolean }): VNode {
  const shown = tab && activeSection.value === 'manhwa' && mangaTab.value === 'downloads';
  useEffect(() => {
    if (tab && !shown) return;
    startMangaDownloads();
    void refreshDownloads();
  }, [tab, shown]);
  const st = mangaDownloads.value;
  const progress = mangaDlProgress.value;
  const blocked = mangaDlBlocked.value;
  const queue = st?.queue ?? [];
  // A cover the queue couldn't keep (a data: picture) comes from the library entry.
  const cover = (x: { sourceId: string; key: string; cover?: string | undefined }): string | undefined => x.cover ?? mangaLibrary.value?.entries.find((e) => e.sourceId === x.sourceId && e.key === x.key)?.cover;
  const failed = queue.filter((x) => x.status === 'failed');
  const active = queue.some((x) => x.status === 'queued' || x.status === 'running');
  const right = queue.length ? (
    st?.paused ? (
      <BarButton icon="play.fill" label="Resume All" onClick={() => void resumeDownloads()} testId="manga-dl-resume-all" />
    ) : (
      <BarButton icon="pause.fill" label="Pause All" onClick={() => void pauseDownloads()} testId="manga-dl-pause-all" />
    )
  ) : undefined;

  return (
    <Screen title="Downloads" back={!tab} large={tab} class="is-grouped" right={right} testId="screen-manga-downloads">
      <DemoNote />
      <div class="grouped">
        {st && !queue.length && !st.series.length && (
          <EmptyState icon="arrow.down.circle" title="No Downloads" message="Download chapters from a series page (the ↓ button above its chapters) to read them offline." testId="manga-downloads-empty" />
        )}
        {queue.length > 0 && (
          <Section
            header={`Queue · ${queue.length}`}
            footer={st?.paused ? 'Paused. Resume All to carry on.' : blocked ?? (active ? 'Drag ≡ to change the order. Downloads keep going in the background while iOS allows.' : undefined)}
            headerAction={
              failed.length ? (
                <button type="button" class="btn btn-plain btn-small tap tap-dim" onClick={() => void retryDownloads()} data-testid="manga-dl-retry-all">
                  <span>Retry {failed.length} Failed</span>
                </button>
              ) : undefined
            }
          >
            <ReorderList
              items={queue}
              keyOf={(x) => x.id}
              gripLabel={(x) => `Reorder ${x.title} ${chapterTitle(x.chapter)}`}
              onReorder={(next) => void reorderDownloads(next.map((x) => x.id))}
              testId="manga-dl-queue"
              render={(x) => (
                <Row
                  title={`${x.title} · ${chapterTitle(x.chapter)}`}
                  subtitle={queueSub(x, progress.get(x.id), st?.paused)}
                  class={`mg-dl-row is-${x.status}`}
                  leading={<Cover src={cover(x)} title={x.title} class="mg-dl-cover" />}
                  onClick={() => void queueMenu(x)}
                  testId="manga-dl-item"
                />
              )}
            />
          </Section>
        )}
        {st && st.series.length > 0 && (
          <Section header={`On This Phone · ${bytesLabel(st.bytes)}`} footer="Saved inside the app only: not in Photos or Files, and not in iCloud backups.">
            {st.series.map((s) => (
              <Row
                key={`${s.sourceId}:${s.key}`}
                title={s.title}
                subtitle={`${plural(s.chapters, 'chapter')} · ${bytesLabel(s.bytes)}`}
                leading={<Cover src={cover(s)} title={s.title} class="mg-dl-cover" />}
                chevron
                onClick={() => void seriesMenu(s)}
                testId="manga-dl-series"
              />
            ))}
            <Row
              title="Delete All Downloads"
              destructive
              testId="manga-dl-delete-all"
              onClick={() =>
                void (async () => {
                  if (!(await confirmAlert('Delete All Downloads?', `Every saved chapter (${bytesLabel(st.bytes)}) will be deleted from this phone. Reading progress stays.`, 'Delete All'))) return;
                  const n = await deleteDownloads({ all: true }).catch(() => 0);
                  showToast(`Deleted ${plural(n, 'download')}`);
                })()
              }
            />
          </Section>
        )}
        <MangaDownloadSettings embedded />
      </div>
    </Screen>
  );
}

/** Settings › Manhwa › Downloads (also at the bottom of the Downloads screen). */
export function MangaDownloadSettings(props: { embedded?: boolean }): VNode {
  useEffect(() => {
    if (!mangaDownloads.peek()) void refreshDownloads();
  }, []);
  const s: DlSettings | undefined = mangaDownloads.value?.settings;
  const set = (patch: Partial<DlSettings>): void => void setDownloadSettings(patch).catch(() => errorToast('Couldn’t save the setting'));
  if (!s) return <Section header="Downloads">{null}</Section>;
  const del = s.deleteAfterRead === 'keep' ? `keep${s.keepLast}` : s.deleteAfterRead;
  const keeps = [...new Set([1, 3, 5, 10, ...(s.deleteAfterRead === 'keep' ? [s.keepLast] : [])])].sort((a, b) => a - b);
  const options = [
    { value: 'off', label: 'Off' },
    { value: 'read', label: 'Once Read' },
    ...keeps.map((n) => ({ value: `keep${n}`, label: n === 1 ? 'Keep Last Read' : `Keep Last ${n} Read` })),
  ];
  return (
    <Section header="Downloads" footer="Delete After Reading never touches unread chapters. Download New Chapters queues what an update check finds in your library; chapters found while the app is closed download the next time you open it.">
      <SwitchRow title="Wi-Fi Only" subtitle="Waits for Wi-Fi; never uses cellular data" checked={s.wifiOnly} onChange={(v) => set({ wifiOnly: v })} testId="mangaset-dl-wifi" />
      <SwitchRow title="Download New Chapters" subtitle="Of series in your library" checked={s.autoNew} onChange={(v) => set({ autoNew: v })} testId="mangaset-dl-auto" />
      <SelectRow
        title="Delete After Reading"
        value={del}
        options={options}
        onChange={(v) => set(v === 'off' || v === 'read' ? { deleteAfterRead: v } : { deleteAfterRead: 'keep', keepLast: Number(v.slice(4)) })}
        testId="mangaset-dl-delete"
      />
      <SwitchRow title="Downloaded Count on Covers" subtitle="Library" checked={s.badges} onChange={(v) => set({ badges: v })} testId="mangaset-dl-badges" />
      {!props.embedded && <Row title="Manage Downloads" chevron onClick={() => pushV2({ name: 'mangaDownloads' })} testId="mangaset-dl-manage" />}
    </Section>
  );
}
