/**
 * Anime › Library: the lists (Watching · Plan to Watch · Completed · Paused · Dropped) as tabs, a cover grid with
 * the next episode on each cover and how far into it, long-press to move or remove. On top: New Episodes of the
 * shows in the library (there is no Updates tab; "See All" opens the full list by day) and Continue Watching.
 * A show whose source is no longer installed (removed by hand, or parked out of the app file) stays with its progress,
 * labelled "Source removed": tapping it offers Find in Other Sources (a search by its name) or Remove from Library.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { EmptyState, ErrorState, SkeletonGrid } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { UnderlineTab } from '@v1/ui/screens/library.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { ANIME_LISTS, type AnimeLibraryEntry, type AnimeList, type AnimeUpdateEntry } from '../../core/anime/contract.ts';
import { DiscoverRow } from '../discover/home.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { selectAnimeTab } from '../shell/sections.ts';
import { goneItems, SOURCE_REMOVED } from '../shell/source-removed.ts';
import { AnimeGrid, animeImage, DemoNote, nameOf, Poster, ProgressBar, relSeconds, useAnimeReselect, useAsync, type TileItem } from './common.tsx';
import { animeCall, animeChanged, animeLibrary, animeNewEpisodes, animeSources, animeVersion, loadAnimeLibrary, loadAnimeSources } from './data.ts';
import { playEpisode } from './player.ts';

export const LIST_LABEL: Record<AnimeList, string> = { watching: 'Watching', planning: 'Plan to Watch', completed: 'Completed', paused: 'Paused', dropped: 'Dropped' };
const LIST_KEY = 'tachinovel.v2.anime.libraryList';

function savedList(): AnimeList {
  try {
    const v = localStorage.getItem(LIST_KEY);
    return ANIME_LISTS.includes(v as AnimeList) ? (v as AnimeList) : 'watching';
  } catch {
    return 'watching';
  }
}

const ref = (e: Pick<AnimeLibraryEntry, 'sourceId' | 'key'>): string => `${e.sourceId}\u0001${e.key}`;

function tileOf(e: AnimeLibraryEntry, gone = false): TileItem & { lib: AnimeLibraryEntry; gone: boolean } {
  const left = e.episodes ? Math.max(0, e.episodes - e.watched) : undefined;
  const sub = gone
    ? SOURCE_REMOVED
    : e.list === 'completed' ? `${e.watched} watched` : e.nextEpisode !== undefined ? `Up next: Episode ${e.nextEpisode}` : left === 0 ? 'All watched' : e.watched ? `${e.watched} watched` : 'Not started';
  return {
    id: ref(e),
    sourceId: e.sourceId,
    entry: { key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}), ...(e.format ? { format: e.format } : {}), ...(e.year ? { year: e.year } : {}), ...(e.episodes !== undefined ? { episodes: e.episodes } : {}) },
    sub,
    ...(e.nextEpisode !== undefined && e.list !== 'completed' && !gone ? { badge: `EP ${e.nextEpisode}` } : {}),
    ...(e.nextProgress !== undefined ? { progress: e.nextProgress } : {}),
    lib: e,
    gone,
  };
}

export function AnimeLibraryScreen(): VNode {
  const lib = animeLibrary.value;
  const [error, setError] = useState<ReturnType<typeof toUiError> | null>(null);
  const [list, setListState] = useState<AnimeList>(savedList);
  const scroller = useRef<HTMLDivElement>(null);
  useAnimeReselect('library', scroller);

  useEffect(() => {
    if (!animeLibrary.peek())
      void loadAnimeLibrary()
        .then(() => setError(null))
        .catch((err: unknown) => setError(toUiError(err)));
  }, []);

  // New episodes of library shows (the last week, not watched yet): the row on top and the tab's badge.
  const version = animeVersion.value;
  const updates = useAsync(() => animeCall<AnimeUpdateEntry[]>('anime.updates.list'), [version]);
  const fresh = useMemo(() => (updates.data ?? []).filter((u) => !u.watched && u.at * 1000 > Date.now() - 7 * 86400_000), [updates.data]);
  useEffect(() => {
    if (updates.data) animeNewEpisodes.value = fresh.length;
  }, [fresh, updates.data]);

  const setList = (l: AnimeList): void => {
    setListState(l);
    try {
      localStorage.setItem(LIST_KEY, l);
    } catch {
      // kept for this run
    }
  };

  const counts = useMemo(() => {
    const c: Record<AnimeList, number> = { watching: 0, planning: 0, completed: 0, paused: 0, dropped: 0 };
    for (const e of lib ?? []) c[e.list]++;
    return c;
  }, [lib]);
  // Shows from a source that is gone ("Source removed"): kept with their progress, not playable.
  const srcList = animeSources.value;
  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
  }, []);
  const gone = useMemo(() => new Set(goneItems(lib ?? [], srcList ? new Set(srcList.map((s) => s.id)) : null).map(ref)), [lib, srcList]);
  const shown = useMemo(() => (lib ?? []).filter((e) => e.list === list).map((e) => tileOf(e, gone.has(ref(e)))), [lib, list, gone]);
  // Continue Watching: started episodes first, newest first (the Watching list only).
  const resume = useMemo(
    () =>
      (lib ?? [])
        .filter((e) => e.list === 'watching' && e.nextEpisode !== undefined && e.lastWatchedAt && !gone.has(ref(e)))
        .sort((a, b) => (b.lastWatchedAt ?? 0) - (a.lastWatchedAt ?? 0))
        .slice(0, 10),
    [lib, gone],
  );

  /** A show from a source that's gone: find it elsewhere (a search by its name), or remove it. Progress is kept. */
  async function sourceRemoved(item: TileItem): Promise<void> {
    const e = (item as ReturnType<typeof tileOf>).lib;
    const i = await actionSheet({ title: item.entry.title.english ?? e.name, message: 'Its source was removed. The show stays here with your progress.', actions: [{ title: 'Find in Other Sources' }, { title: 'Remove from Library', destructive: true }] });
    if (i === 0) pushV2({ name: 'anime', to: { screen: 'search', query: e.name || nameOf(e.title) } });
    else if (i === 1) await removeShow(e);
  }

  async function removeShow(e: AnimeLibraryEntry): Promise<void> {
    try {
      await animeCall('anime.library.remove', { sourceId: e.sourceId, key: e.key });
      showToast('Removed from library', {
        undo: () => void animeCall('anime.library.add', { sourceId: e.sourceId, entry: { key: e.key, title: e.title, ids: e.ids, ...(e.cover ? { cover: e.cover } : {}) }, list: e.list }).then(animeChanged),
      });
      animeChanged();
    } catch {
      errorToast('Couldn’t change the library');
    }
  }

  async function menu(item: TileItem): Promise<void> {
    const e = (item as ReturnType<typeof tileOf>).lib;
    const others = ANIME_LISTS.filter((l) => l !== e.list);
    const isGone = (item as ReturnType<typeof tileOf>).gone;
    const i = await actionSheet({
      title: item.entry.title.english ?? e.name,
      actions: [...(isGone ? [{ title: 'Find in Other Sources' }] : []), ...others.map((l) => ({ title: `Move to ${LIST_LABEL[l]}` })), { title: 'Remove from Library', destructive: true }],
    });
    if (i < 0) return;
    if (isGone && i === 0) {
      pushV2({ name: 'anime', to: { screen: 'search', query: e.name || nameOf(e.title) } });
      return;
    }
    try {
      const to = others[isGone ? i - 1 : i];
      if (to) {
        await animeCall('anime.library.setList', { sourceId: e.sourceId, key: e.key, list: to });
        showToast(`Moved to ${LIST_LABEL[to]}`);
      } else {
        await animeCall('anime.library.remove', { sourceId: e.sourceId, key: e.key });
        showToast('Removed from library', {
          undo: () =>
            void animeCall('anime.library.add', { sourceId: e.sourceId, entry: { key: e.key, title: e.title, ids: e.ids, ...(e.cover ? { cover: e.cover } : {}) }, list: e.list }).then(animeChanged),
        });
      }
      animeChanged();
    } catch {
      errorToast('Couldn’t change the library');
    }
  }

  let body: VNode;
  if (!lib && error) body = <ErrorState error={error} onRetry={() => void loadAnimeLibrary().then(() => setError(null), (e: unknown) => setError(toUiError(e)))} />;
  else if (!lib) body = <SkeletonGrid count={9} columns={3} />;
  else if (lib.length === 0)
    body = <EmptyState icon="tv" title="Your Anime Library" message="Add shows from Browse and they live here, with your next episode on each cover." action={{ label: 'Browse', onClick: () => selectAnimeTab('browse') }} testId="anime-library-empty" />;
  else
    body = (
      <>
        <DiscoverRow
          title="New Episodes"
          items={fresh.slice(0, 20)}
          testId="anime-new-episodes"
          onMore={() => pushV2({ name: 'anime', to: { screen: 'updates' } })}
          render={(u) => (
            <button
              type="button"
              class="an-tile tap tap-dim"
              key={`${u.sourceId}:${u.key}:${u.episode}:${u.audio ?? ''}`}
              onClick={() => void playEpisode({ sourceId: u.sourceId, key: u.key, episode: u.episode, name: u.name, cover: u.cover, mal: u.ids.mal })}
              data-testid="anime-new-episode"
            >
              <Poster src={animeImage(u.sourceId, u.cover)}>
                <span class="an-badge tabular">EP {u.episode}</span>
              </Poster>
              <span class="an-tile-title">{u.name || nameOf(u.title)}</span>
              <span class="an-tile-sub ellipsis">
                {u.audio === 'dub' ? 'Dub · ' : ''}
                {relSeconds(u.at)}
              </span>
            </button>
          )}
        />
        {list === 'watching' && resume.length > 0 && (
          <section class="an-shelf" data-testid="anime-continue">
            <h2 class="an-shelf-title">Continue Watching</h2>
            <div class="an-hrow hscroll">
              {resume.map((e) => (
                <button type="button" class="an-cw tap tap-dim" key={ref(e)} onClick={() => e.nextEpisode !== undefined && void playEpisode({ sourceId: e.sourceId, key: e.key, episode: e.nextEpisode, name: e.name, cover: e.cover, mal: e.ids.mal })} data-testid="anime-continue-item">
                  <Poster src={animeImage(e.sourceId, e.banner ?? e.cover)} class="is-wide">
                    <span class="an-cw-play">
                      <Icon name="play.fill" size={16} />
                    </span>
                    <ProgressBar value={e.nextProgress} class="is-cover" />
                  </Poster>
                  <span class="an-tile-title ellipsis">{e.name}</span>
                  <span class="an-tile-sub">Episode {e.nextEpisode}</span>
                </button>
              ))}
            </div>
          </section>
        )}
        {shown.length === 0 ? (
          <EmptyState icon="tv" title={`Nothing in ${LIST_LABEL[list]}`} message="Long-press a show to move it between lists." testId="anime-list-empty" />
        ) : (
          <AnimeGrid items={shown} testId="anime-library-grid" onOpen={(it) => ((it as ReturnType<typeof tileOf>).gone ? void sourceRemoved(it) : pushV2({ name: 'anime', to: { screen: 'series', sourceId: (it as ReturnType<typeof tileOf>).lib.sourceId, key: it.entry.key } }))} onLongPress={(it) => void menu(it)} />
        )}
      </>
    );

  return (
    <Screen
      title="Library"
      large
      scrollRef={scroller}
      testId="screen-anime-library"
      onRefresh={async () => {
        await loadAnimeLibrary().catch((e: unknown) => setError(toUiError(e)));
        animeChanged();
      }}
      accessory={
        lib && lib.length > 0 ? (
          <div class="tabs-underline hscroll" role="tablist" data-testid="anime-list-tabs">
            <div class="tabs-underline-inner">
              {ANIME_LISTS.map((l) => (
                <UnderlineTab key={l} label={LIST_LABEL[l]} count={counts[l]} active={l === list} onClick={() => setList(l)} testId={`anime-list-${l}`} />
              ))}
            </div>
          </div>
        ) : undefined
      }
    >
      <DemoNote />
      {body}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
