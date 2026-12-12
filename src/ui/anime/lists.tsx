/**
 * New Episodes (every new episode of library shows, by day: Library's "See All"; there is no Updates tab) and
 * Anime › History (episodes watched, with where you stopped).
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef } from 'preact/hooks';
import { BarButton } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { updateCheckText } from '../shell/update-result.ts';
import type { AnimeHistoryEntry, AnimeUpdateEntry } from '../../core/anime/contract.ts';
import { clock } from '../../core/anime/playback.ts';
import { pushV2 } from '../shell/routes.tsx';
import { animeImage, DemoNote, nameOf, Poster, ProgressBar, relSeconds, useAnimeReselect, useAsync } from './common.tsx';
import { animeCall, animeChanged, animeVersion, markAnimeUpdatesSeen } from './data.ts';
import { afterAnimeUpdateCheck } from './downloads.ts';
import { playEpisode } from './player.ts';

function dayLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const today = new Date(now);
  const diff = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  if (diff < 7) return d.toLocaleDateString('en', { weekday: 'long' });
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

function groupByDay<T>(list: readonly T[], at: (x: T) => number): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const x of list) {
    const day = dayLabel(at(x));
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(x);
    else out.push({ day, items: [x] });
  }
  return out;
}

/** Reloads `reload` when progress or the library changed while this screen was kept mounted. */
function useVersionReload(reload: () => Promise<void>): void {
  const version = animeVersion.value;
  const first = useRef(version);
  useEffect(() => {
    if (version !== first.current) void reload();
  }, [version]);
}

export function AnimeUpdatesScreen(): VNode {
  const r = useAsync(() => animeCall<AnimeUpdateEntry[]>('anime.updates.list'), []);
  useVersionReload(r.reload);
  useEffect(() => {
    // Open: what was found so far counts as seen (the badge and the background notification's total start over).
    if (r.data) markAnimeUpdatesSeen();
  }, [r.data]);
  const groups = useMemo(() => groupByDay(r.data ?? [], (u) => u.at * 1000), [r.data]);

  let body: VNode;
  if (!r.data && r.error) body = <ErrorState error={r.error} onRetry={() => void r.reload()} />;
  else if (!r.data) body = <SkeletonRows count={6} thumb />;
  else if (r.data.length === 0)
    body = <EmptyState icon="bolt.fill" title="No New Episodes" message="New episodes of the shows in your library show up here." testId="anime-updates-empty" />;
  else
    body = (
      <div data-testid="anime-updates-list">
        {groups.map((g) => (
          <section key={g.day}>
            <h3 class="an-day">{g.day}</h3>
            {g.items.map((u) => (
              <button
                type="button"
                key={`${u.sourceId}:${u.key}:${u.episode}:${u.audio ?? ''}`}
                class={`an-lrow tap tap-row${u.watched ? ' is-watched' : ''}`}
                onClick={() => void playEpisode({ sourceId: u.sourceId, key: u.key, episode: u.episode, name: u.name, cover: u.cover, mal: u.ids.mal })}
                data-testid="anime-update-row"
              >
                <Poster src={animeImage(u.sourceId, u.cover)} class="is-thumb" />
                <span class="an-lrow-main">
                  <span class="an-lrow-title ellipsis">{u.name || nameOf(u.title)}</span>
                  <span class="an-lrow-sub">
                    Episode {u.episode}
                    {u.audio === 'dub' ? ' · Dub' : ''} · {relSeconds(u.at)}
                  </span>
                </span>
                {u.watched ? <Icon name="checkmark.circle.fill" size={18} class="an-lrow-done" /> : <Icon name="play.fill" size={15} class="an-lrow-play" />}
              </button>
            ))}
          </section>
        ))}
      </div>
    );

  return (
    <Screen
      title="New Episodes"
      back
      testId="screen-anime-updates"
      onRefresh={async () => {
        // The update check, then what it found (like the Library's pull).
        const found = await animeCall<{ newChapters?: number; failed?: number }>('anime.updates.check').catch(() => null);
        await Promise.all([r.reload(), afterAnimeUpdateCheck()]);
        if (found) showToast(updateCheckText(found, 'episode', 'show'));
        else errorToast('Couldn’t check for new episodes');
      }}
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}

export function AnimeHistoryScreen(): VNode {
  const scroller = useRef<HTMLDivElement>(null);
  useAnimeReselect('history', scroller);
  const r = useAsync(() => animeCall<AnimeHistoryEntry[]>('anime.history.list', { limit: 200 }), []);
  useVersionReload(r.reload);
  const groups = useMemo(() => groupByDay(r.data ?? [], (h) => h.at), [r.data]);

  async function remove(h: AnimeHistoryEntry): Promise<void> {
    try {
      // The row is one episode: only it goes (the show's other episodes stay in History).
      await animeCall('anime.history.remove', { sourceId: h.sourceId, key: h.key, episode: h.episode });
      await r.reload();
    } catch {
      errorToast('Couldn’t remove it');
    }
  }
  async function clearAll(): Promise<void> {
    const i = await actionSheet({ title: 'Clear watch history?', message: 'Where you stopped in each episode is kept.', actions: [{ title: 'Clear History', destructive: true }] });
    if (i !== 0) return;
    try {
      await animeCall('anime.history.remove', { all: true });
      await r.reload();
      animeChanged();
    } catch {
      errorToast('Couldn’t clear the history');
    }
  }

  let body: VNode;
  if (!r.data && r.error) body = <ErrorState error={r.error} onRetry={() => void r.reload()} />;
  else if (!r.data) body = <SkeletonRows count={6} thumb />;
  else if (r.data.length === 0) body = <EmptyState icon="clock.fill" title="Nothing Watched Yet" message="Episodes you watch show up here, with where you stopped." testId="anime-history-empty" />;
  else
    body = (
      <div data-testid="anime-history-list">
        {groups.map((g) => (
          <section key={g.day}>
            <h3 class="an-day">{g.day}</h3>
            {g.items.map((h) => {
              const done = h.duration > 0 && h.position / h.duration >= 0.9;
              return (
                <div class="an-lrow-wrap" key={`${h.sourceId}:${h.key}:${h.episode}`}>
                  <button type="button" class="an-lrow tap tap-row" onClick={() => void playEpisode({ sourceId: h.sourceId, key: h.key, episode: h.episode, name: h.name, cover: h.cover })} data-testid="anime-history-row">
                    <Poster src={animeImage(h.sourceId, h.image ?? h.cover)} class="is-still-sm">
                      <ProgressBar value={h.duration ? h.position / h.duration : undefined} class="is-cover" />
                    </Poster>
                    <span class="an-lrow-main">
                      <span class="an-lrow-title ellipsis">{h.group?.name || h.name}</span>
                      <span class="an-lrow-sub ellipsis">
                        {h.part ? `${h.part} · ` : ''}E{h.episode}
                        {h.episodeTitle && !/^Episode \d+$/.test(h.episodeTitle) ? ` · ${h.episodeTitle.replace(/^Episode \d+:\s*/, '')}` : ''}
                      </span>
                      <span class="an-lrow-sub tabular">{done ? 'Watched' : `${clock(Math.max(0, h.duration - h.position))} left`}</span>
                    </span>
                  </button>
                  <button type="button" class="an-lrow-side tap tap-dim" onClick={() => pushV2({ name: 'anime', to: { screen: 'series', sourceId: h.sourceId, key: h.key } })} aria-label="Open the show" data-testid="anime-history-open">
                    <Icon name="info.circle" size={20} />
                  </button>
                  <button type="button" class="an-lrow-side tap tap-dim" onClick={() => void remove(h)} aria-label="Remove from history" data-testid="anime-history-remove">
                    <Icon name="trash" size={18} />
                  </button>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    );

  return (
    <Screen title="History" large scrollRef={scroller} testId="screen-anime-history" right={r.data && r.data.length > 0 ? <BarButton icon="trash" label="Clear history" onClick={() => void clearAll()} testId="anime-history-clear" /> : undefined} onRefresh={r.reload}>
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
