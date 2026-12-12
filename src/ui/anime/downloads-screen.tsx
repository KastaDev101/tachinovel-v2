/**
 * Anime › Downloads (a tab): what is downloading (progress, pause / resume, try again, cancel) and the episodes saved
 * on the phone, by show (tap to watch offline, with the subtitles and skip times saved alongside; delete one or a
 * whole show). The top line says how much space they take and when downloads wait for Wi-Fi.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { EmptyState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast } from '@v1/ui/state/toast.ts';
import type { AnimeDownload, AnimeGroupTag } from '../../core/anime/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { animeImage, DemoNote, Poster, ProgressBar, useAnimeReselect } from './common.tsx';
import {
  animeDownloadProgress,
  animeDownloads,
  downloadsUsage,
  formatBytes,
  nativeDownloadsAvailable,
  pauseDownload,
  refreshAnimeDownloads,
  removeDownloads,
  resumeDownload,
  startAnimeDownloads,
} from './downloads.ts';
import { animeCall, animeDemo } from './data.ts';
import { playEpisode, readNetwork } from './player.ts';

const epLine = (d: AnimeDownload): string => {
  const t = d.episodeTitle && !/^Episode \d+$/.test(d.episodeTitle) ? ` · ${d.episodeTitle.replace(/^Episode \d+:\s*/, '')}` : '';
  return `E${d.episode}${t}`;
};

const qualityLabel = (d: AnimeDownload): string => `${d.audio === 'dub' ? 'Dub' : 'Sub'}${d.quality === 'auto' ? '' : ` · ${d.quality}p`}`;

function statusLine(d: AnimeDownload, live: number | undefined, waitingForWifi: boolean): string {
  if (d.status === 'running') {
    const p = Math.round((live ?? d.progress) * 100);
    if (waitingForWifi && !p) return 'Waiting for Wi-Fi';
    return p > 0 ? `Downloading · ${p}%` : 'Starting…';
  }
  if (d.status === 'paused') return 'Paused';
  if (d.status === 'failed') return d.error ? `Failed · ${d.error}` : 'Failed';
  if (d.retryAt && d.retryAt > Date.now()) return `Trying again soon${d.error ? ` · ${d.error}` : ''}`;
  return waitingForWifi ? 'Waiting for Wi-Fi' : 'Waiting';
}

function ActiveRow(props: { d: AnimeDownload; live: number | undefined; waitingForWifi: boolean }): VNode {
  const { d } = props;
  const act = (run: () => Promise<void>): void => void run().catch(() => errorToast('Couldn’t change that download'));
  return (
    <div class={`an-lrow-wrap an-dl is-${d.status}`} data-testid="anime-download-active" data-status={d.status}>
      <div class="an-lrow">
        <Poster src={animeImage(d.sourceId, d.image ?? d.cover)} class="is-still-sm">
          <ProgressBar value={props.live ?? d.progress} class="is-cover" />
        </Poster>
        <span class="an-lrow-main">
          <span class="an-lrow-title ellipsis">{d.name}</span>
          <span class="an-lrow-sub ellipsis">
            {epLine(d)} · {qualityLabel(d)}
          </span>
          <span class={`an-lrow-sub ellipsis${d.status === 'failed' ? ' an-dl-error' : ''}`} data-testid="anime-download-status">
            {statusLine(d, props.live, props.waitingForWifi)}
          </span>
        </span>
      </div>
      {d.status === 'running' || d.status === 'queued' ? (
        <button type="button" class="an-lrow-side tap tap-dim" onClick={() => act(() => pauseDownload(d))} aria-label="Pause" data-testid="anime-download-pause">
          <Icon name="pause.fill" size={18} />
        </button>
      ) : (
        <button type="button" class="an-lrow-side tap tap-dim" onClick={() => act(() => resumeDownload(d))} aria-label={d.status === 'failed' ? 'Try again' : 'Resume'} data-testid="anime-download-resume">
          <Icon name={d.status === 'failed' ? 'arrow.clockwise' : 'play.fill'} size={18} />
        </button>
      )}
      <button type="button" class="an-lrow-side tap tap-dim" onClick={() => act(() => removeDownloads([d]))} aria-label="Cancel download" data-testid="anime-download-cancel">
        <Icon name="xmark.circle.fill" size={20} />
      </button>
    </div>
  );
}

interface ShowGroup {
  id: string;
  name: string;
  items: AnimeDownload[];
  bytes: number;
  /** Which part each title is ("Season 2") when the section holds several parts of one show. */
  parts: Record<string, string>;
}

export function AnimeDownloadsScreen(): VNode {
  const scroller = useRef<HTMLDivElement>(null);
  useAnimeReselect('downloads', scroller);
  const [usage, setUsage] = useState<number | null>(null);
  const [cellular, setCellular] = useState<boolean | null>(null);
  const state = animeDownloads.value;
  const live = animeDownloadProgress.value;

  useEffect(() => {
    startAnimeDownloads();
    void refreshAnimeDownloads();
    void readNetwork().then(setCellular);
  }, []);
  // Space used follows what is saved.
  const doneCount = state?.items.filter((d) => d.status === 'done').length ?? 0;
  useEffect(() => {
    void downloadsUsage().then(setUsage);
  }, [doneCount, state?.bytes]);

  const active = useMemo(() => (state?.items ?? []).filter((d) => d.status !== 'done').sort((a, b) => a.addedAt - b.addedAt), [state]);
  // The show each saved title is part of (anime/franchise.ts): seasons of one show are one section, by part.
  const refs = useMemo(() => [...new Set((state?.items ?? []).map((d) => `${d.sourceId}\u0001${d.key}`))].sort().join('\n'), [state]);
  const [tags, setTags] = useState<Record<string, { group?: AnimeGroupTag; part?: string }>>({});
  useEffect(() => {
    if (!refs) return;
    let live = true;
    void animeCall<Record<string, { group?: AnimeGroupTag; part?: string }>>('anime.groupsOf', { refs: refs.split('\n') })
      .then((t) => live && setTags(t))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [refs]);
  const shows = useMemo(() => {
    const out: ShowGroup[] = [];
    for (const d of state?.items ?? []) {
      if (d.status !== 'done') continue;
      const t = tags[`${d.sourceId}\u0001${d.key}`];
      const id = t?.group ? `${d.sourceId}\u0002${t.group.id}` : `${d.sourceId}\u0001${d.key}`;
      let g = out.find((x) => x.id === id);
      if (!g) out.push((g = { id, name: t?.group?.name || d.name, items: [], bytes: 0, parts: {} }));
      if (t?.part) g.parts[d.key] = t.part;
      g.items.push(d);
      g.bytes += d.bytes || 0;
    }
    // In a show of several parts: by part (season order), then episode.
    for (const g of out) {
      const order = (d: AnimeDownload): number => {
        const p = g.parts[d.key];
        const m = p ? /^Season (\d+)/.exec(p) : null;
        return m ? Number(m[1]) : p ? 1000 : 0;
      };
      g.items.sort((a, b) => order(a) - order(b) || a.key.localeCompare(b.key) || a.episode - b.episode);
    }
    return out;
  }, [state, tags]);

  const waitingForWifi = !!state?.wifiOnly && cellular === true;
  const appCanSave = nativeDownloadsAvailable() || animeDemo.value;

  async function showMenu(g: ShowGroup): Promise<void> {
    const first = g.items[0];
    const i = await actionSheet({ title: g.name, actions: [{ title: 'Open the Show' }, { title: `Delete ${g.items.length === 1 ? 'Episode' : `All ${g.items.length} Episodes`}`, destructive: true }] });
    if (i === 0 && first) pushV2({ name: 'anime', to: { screen: 'series', sourceId: first.sourceId, key: first.key } });
    if (i === 1) await removeDownloads(g.items).catch(() => errorToast('Couldn’t delete them'));
  }

  const play = (d: AnimeDownload): void => void playEpisode({ sourceId: d.sourceId, key: d.key, episode: d.episode, name: d.name, cover: d.cover, mal: d.mal });

  let body: VNode;
  if (!state) body = <SkeletonRows count={4} thumb />;
  else if (state.items.length === 0)
    body = (
      <EmptyState
        icon="arrow.down.circle"
        title="No Downloads Yet"
        message="Save episodes to watch offline: tap the download button next to an episode on a show’s page."
        testId="anime-downloads-empty"
      />
    );
  else
    body = (
      <div data-testid="anime-downloads-list">
        {active.length > 0 && (
          <section>
            <h3 class="an-day">Downloading</h3>
            {active.map((d) => (
              <ActiveRow key={d.id} d={d} live={live[d.id]} waitingForWifi={waitingForWifi} />
            ))}
          </section>
        )}
        {shows.map((g) => (
          <section key={g.id} data-testid="anime-download-show">
            <button type="button" class="an-dl-show tap tap-dim" onClick={() => void showMenu(g)} data-testid="anime-download-show-menu">
              <span class="an-day ellipsis">{g.name || 'Saved'}</span>
              <span class="an-dl-show-size tabular">
                {g.items.length} · {formatBytes(g.bytes)}
              </span>
              <Icon name="ellipsis.circle" size={18} />
            </button>
            {g.items.map((d) => (
              <div class="an-lrow-wrap" key={d.id}>
                <button type="button" class="an-lrow tap tap-row" onClick={() => play(d)} data-testid="anime-download-row">
                  <Poster src={animeImage(d.sourceId, d.image ?? d.cover)} class="is-still-sm">
                    <span class="an-ep-play">
                      <Icon name="play.fill" size={13} />
                    </span>
                  </Poster>
                  <span class="an-lrow-main">
                    <span class="an-lrow-title ellipsis">
                      {g.parts[d.key] && new Set(g.items.map((x) => x.key)).size > 1 ? `${g.parts[d.key]} · ` : ''}
                      {epLine(d)}
                    </span>
                    <span class="an-lrow-sub ellipsis">
                      {qualityLabel(d)}
                      {d.sub ? ` · ${d.sub.forced ? 'Signs' : 'Subtitles'}` : ''} · {formatBytes(d.bytes)}
                    </span>
                  </span>
                </button>
                <button type="button" class="an-lrow-side tap tap-dim" onClick={() => void removeDownloads([d]).catch(() => errorToast('Couldn’t delete it'))} aria-label="Delete download" data-testid="anime-download-delete">
                  <Icon name="trash" size={18} />
                </button>
              </div>
            ))}
          </section>
        ))}
      </div>
    );

  return (
    <Screen title="Downloads" large scrollRef={scroller} testId="screen-anime-downloads" onRefresh={async () => void (await refreshAnimeDownloads())}>
      <DemoNote />
      {state && state.items.length > 0 && (
        <p class="an-dl-summary" data-testid="anime-downloads-summary">
          <Icon name={waitingForWifi ? 'wifi.slash' : 'arrow.down.circle'} size={15} />
          <span>
            {usage !== null ? `${formatBytes(usage)} on this iPhone` : 'Saved on this iPhone'}
            {state.wifiOnly ? (waitingForWifi ? ' · Waiting for Wi-Fi' : ' · Wi-Fi only') : ''}
          </span>
        </p>
      )}
      {!appCanSave && active.length > 0 && <p class="list-footnote">Downloads run in the app on the iPhone.</p>}
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
