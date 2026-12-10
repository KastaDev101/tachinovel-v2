/**
 * A show's page, Crunchyroll style: key art across the top fading into the page, title and facts, a big Start /
 * Resume button, Add to Library (with its list), Sub / Dub for this show, the summary and genres, a season picker,
 * the episode list with stills, lengths, a watched-progress bar and filler marks (long-press: mark watched), and
 * more like it. No share button anywhere.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Segmented } from '@v1/ui/components/controls.tsx';
import { ErrorState, SkeletonLine, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { ANIME_LISTS, type AnimeDetailsResult, type AnimeEntry, type AnimeEpisodeWithState, type AnimeSeriesPrefs } from '../../core/anime/contract.ts';
import { resumeEpisode } from '../../core/anime/playback.ts';
import { pushV2 } from '../shell/routes.tsx';
import { AnimeTile, entryLine, FORMAT_LABEL, minutes, nameOf, Poster, ProgressBar, relSeconds, STATUS_LABEL, useAsync } from './common.tsx';
import { animeCall, animeChanged, animeLibraryKeys, animeSources, animeVersion } from './data.ts';
import { LIST_LABEL } from './library.tsx';
import { playEpisode } from './player.ts';

export function AnimeSeriesScreen(props: { sourceId: string; animeKey: string; preview?: AnimeEntry }): VNode {
  // The season picker swaps the show in place (same screen, same back button).
  const [key, setKey] = useState(props.animeKey);
  const id = `${props.sourceId}\u0001${key}`;
  const details = useAsync(() => animeCall<AnimeDetailsResult>('anime.details', { sourceId: props.sourceId, key }), [id]);
  const episodes = useAsync(() => animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: props.sourceId, key }), [id]);
  const prefs = useAsync(() => animeCall<AnimeSeriesPrefs>('anime.prefs.get', { sourceId: props.sourceId, key }), [id]);
  const [expanded, setExpanded] = useState(false);
  const [desc, setDesc] = useState(false);
  const [busy, setBusy] = useState(false);
  const listWrap = useRef<HTMLDivElement>(null);

  const d: Partial<AnimeDetailsResult> & Pick<AnimeEntry, 'key' | 'title' | 'ids'> = details.data ?? (key === props.animeKey ? props.preview : undefined) ?? { key, title: {}, ids: {} };
  const name = nameOf(d.title);
  const inLib = animeLibraryKeys.value.has(id);
  const list = episodes.data ?? [];
  const resume = useMemo(() => resumeEpisode(list), [list]);
  const shown = desc ? [...list].reverse() : list;
  const source = animeSources.value?.find((s) => s.id === props.sourceId);
  const hasDub = (d.counts?.dub ?? 0) > 0;
  const audio = prefs.data?.audio;

  // Back from the player (this screen stays mounted under it): progress moved on.
  const version = animeVersion.value;
  const firstVersion = useRef(version);
  useEffect(() => {
    if (version !== firstVersion.current) void episodes.reload();
  }, [version]);

  const listRef = useRef(list);
  listRef.current = list;
  const menuRef = useRef(episodeMenu);
  menuRef.current = episodeMenu;
  useEffect(() => {
    const el = listWrap.current;
    if (!el) return;
    return attachLongPress(el, '[data-ep]', (t) => {
      const e = listRef.current.find((x) => String(x.number) === t.dataset['ep']);
      if (e) void menuRef.current(e);
    });
  }, []);

  const entry = (): AnimeEntry => ({
    key,
    title: d.title,
    ids: d.ids,
    ...(d.cover ? { cover: d.cover } : {}),
    ...(d.banner ? { banner: d.banner } : {}),
    ...(d.format ? { format: d.format } : {}),
    ...(d.status ? { status: d.status } : {}),
    ...(d.year ? { year: d.year } : {}),
    ...(d.episodes !== undefined ? { episodes: d.episodes } : {}),
    ...(d.nextAiring ? { nextAiring: d.nextAiring } : {}),
  });

  async function libraryTap(): Promise<void> {
    if (busy || !name) return;
    setBusy(true);
    try {
      if (!inLib) {
        await animeCall('anime.library.add', { sourceId: props.sourceId, entry: entry() });
        showToast('Added to library');
      } else {
        const lists = ANIME_LISTS;
        const i = await actionSheet({ title: name, actions: [...lists.map((l) => ({ title: `${LIST_LABEL[l]}${l === details.data?.list ? ' ✓' : ''}` })), { title: 'Remove from Library', destructive: true }] });
        if (i < 0) return;
        const to = lists[i];
        if (to) await animeCall('anime.library.setList', { sourceId: props.sourceId, key, list: to });
        else {
          await animeCall('anime.library.remove', { sourceId: props.sourceId, key });
          showToast('Removed from library', { undo: () => void animeCall('anime.library.add', { sourceId: props.sourceId, entry: entry() }).then(animeChanged) });
        }
      }
      animeChanged();
      void details.reload();
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
    }
  }

  async function setAudio(a: 'sub' | 'dub'): Promise<void> {
    try {
      await animeCall('anime.prefs.set', { sourceId: props.sourceId, key, prefs: { audio: a } });
      void prefs.reload();
    } catch {
      errorToast('Couldn’t save that');
    }
  }

  async function episodeMenu(e: AnimeEpisodeWithState): Promise<void> {
    const i = await actionSheet({ title: e.title ?? `Episode ${e.number}`, actions: [{ title: e.watched ? 'Mark as Unwatched' : 'Mark as Watched' }, { title: 'Mark Previous as Watched' }] });
    if (i < 0) return;
    const targets = i === 0 ? [e.number] : list.filter((x) => x.number < e.number).map((x) => x.number);
    try {
      await animeCall('anime.progress.mark', { sourceId: props.sourceId, key, episodes: targets, watched: i === 0 ? !e.watched : true });
      await episodes.reload();
      animeChanged();
    } catch {
      errorToast('Couldn’t change the watched marks');
    }
  }

  const play = (e: AnimeEpisodeWithState): void => void playEpisode({ sourceId: props.sourceId, key, episode: e.number, name, cover: d.cover, mal: d.ids.mal, episodes: list });

  const loading = !details.data && details.status === 'loading';
  const summary = (d.description ?? '').split(/\n+/).filter(Boolean);
  const facts = [d.format ? FORMAT_LABEL[d.format] : '', d.year ? String(d.year) : '', d.status ? STATUS_LABEL[d.status] : '', d.score ? `★ ${(d.score / 10).toFixed(1)}` : ''].filter(Boolean);
  const watchedCount = list.filter((e) => e.watched).length;

  let body: VNode;
  if (!episodes.data && episodes.status === 'error' && episodes.error) body = <ErrorState error={episodes.error} {...(episodes.error.retryable ? { onRetry: () => void episodes.reload() } : {})} compact />;
  else if (!episodes.data) body = <SkeletonRows count={6} height={84} thumb />;
  else if (list.length === 0) body = <p class="list-footnote">No episodes yet.</p>;
  else
    body = (
      <div class="an-eps" ref={listWrap} data-testid="anime-episode-list">
        {shown.map((e) => {
          const current = resume?.number === e.number && !!e.position;
          return (
            <button type="button" key={e.number} class={`an-ep tap tap-row${e.watched ? ' is-watched' : ''}${current ? ' is-current' : ''}`} data-ep={String(e.number)} onClick={() => play(e)} data-testid="anime-episode-row">
              <Poster src={e.image ?? d.banner ?? d.cover} class="is-still">
                <span class="an-ep-play">
                  <Icon name="play.fill" size={13} />
                </span>
                {e.duration ? <span class="an-ep-len tabular">{minutes(e.duration)}</span> : null}
                <ProgressBar value={e.watched ? 1 : e.progress} class="is-cover" />
              </Poster>
              <span class="an-ep-main">
                <span class="an-ep-num tabular">
                  E{e.number}
                  {e.filler && <span class="an-filler">Filler</span>}
                  {e.watched && <Icon name="checkmark.circle.fill" size={13} class="an-ep-done" />}
                </span>
                <span class="an-ep-title">{e.title ?? `Episode ${e.number}`}</span>
                {e.airDate && <span class="an-ep-sub">{e.airDate}</span>}
              </span>
            </button>
          );
        })}
      </div>
    );

  const playLabel = resume ? (resume.position ? `Continue E${resume.number}` : watchedCount ? `Watch E${resume.number}` : `Start Watching E${resume.number}`) : '';

  return (
    <Screen title={name} back transparentUntil={180} class="an-series" testId="screen-anime-series" onRefresh={async () => void (await Promise.all([details.reload(), episodes.reload()]))}>
      <div class="an-hero">
        <Poster src={d.banner ?? d.backdrop ?? d.cover} class="an-hero-art" eager />
        <div class="an-hero-fade" />
      </div>
      <div class="an-head">
        <Poster src={d.cover} class="an-head-cover" eager />
        <div class="an-head-info">
          <h1 class="an-title" data-testid="anime-title">
            {name || <SkeletonLine width="70%" height={22} />}
          </h1>
          {loading ? <SkeletonLine width="50%" height={13} /> : <p class="an-facts">{facts.join(' · ')}</p>}
          <p class="an-facts">
            {[source?.name ?? '', hasDub ? 'Sub | Dub' : 'Sub'].filter(Boolean).join(' · ')}
            {d.nextAiring && d.status === 'RELEASING' ? ` · E${d.nextAiring.episode} ${relSeconds(d.nextAiring.at)}` : ''}
          </p>
        </div>
      </div>
      {details.status === 'error' && details.error && !details.data && <ErrorState error={details.error} {...(details.error.retryable ? { onRetry: () => void details.reload() } : {})} compact />}
      {resume && (
        <div class="an-cta">
          <button type="button" class="an-play tap tap-fill" onClick={() => play(resume)} data-testid="anime-play">
            <Icon name="play.fill" size={16} />
            <span>{playLabel}</span>
          </button>
          <ProgressBar value={resume.progress} class="is-cta" />
        </div>
      )}
      <div class="an-actions">
        <button type="button" class={`an-action tap tap-dim${inLib ? ' is-on' : ''}`} onClick={() => void libraryTap()} disabled={!name} data-testid="anime-library-toggle" aria-pressed={inLib}>
          <Icon name={inLib ? 'bookmark.fill' : 'heart'} size={22} />
          <span>{inLib ? (details.data?.list ? LIST_LABEL[details.data.list] : 'In Library') : 'Add to Library'}</span>
        </button>
        {hasDub && (
          <div class="an-action is-seg" data-testid="anime-audio-pref">
            <Segmented label="Audio for this show" options={[{ value: 'sub', label: 'Sub' }, { value: 'dub', label: 'Dub' }]} value={audio ?? 'sub'} onChange={(a) => void setAudio(a)} />
          </div>
        )}
      </div>
      {summary.length > 0 && (
        <button type="button" class={`novel-summary${expanded ? ' is-expanded' : ''}`} onClick={() => setExpanded(!expanded)} aria-expanded={expanded} data-testid="anime-summary">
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
            <button type="button" class="chip pressable" key={g} onClick={() => pushV2({ name: 'anime', to: { screen: 'source', sourceId: props.sourceId, query: g } })}>
              {g}
            </button>
          ))}
        </div>
      )}
      <div class="an-eps-head">
        {d.seasons && d.seasons.length > 1 ? (
          <label class="an-season tap tap-dim" data-testid="anime-season-picker">
            <span class="ellipsis">{(() => {
              const cur = d.seasons.find((s) => s.key === key);
              return cur ? `${cur.number ? `S${cur.number}: ` : ''}${nameOf(cur.title)}` : 'Season';
            })()}</span>
            <Icon name="chevron.down" size={12} />
            <select
              class="row-select-native"
              value={key}
              aria-label="Season"
              onChange={(e) => {
                setKey(e.currentTarget.value);
                setExpanded(false);
              }}
            >
              {d.seasons.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.number ? `Season ${s.number}: ` : ''}
                  {nameOf(s.title)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <h2 class="an-eps-count" data-testid="anime-episode-count">
            {episodes.data ? `${list.length} ${list.length === 1 ? 'Episode' : 'Episodes'}` : 'Episodes'}
          </h2>
        )}
        <button type="button" class="an-sort tap tap-dim" onClick={() => setDesc(!desc)} data-testid="anime-episode-sort" aria-label={desc ? 'Oldest first' : 'Newest first'}>
          <Icon name="arrow.up.arrow.down" size={15} />
          {desc ? 'Newest' : 'Oldest'}
        </button>
      </div>
      {body}
      {d.recommendations && d.recommendations.length > 0 && (
        <section class="an-shelf">
          <h2 class="an-shelf-title">More Like This</h2>
          <div class="an-hrow hscroll">
            {d.recommendations.map((r) => (
              <AnimeTile key={r.key} item={{ id: r.key, entry: r, sub: entryLine(r) }} libraryKey={`${props.sourceId}\u0001${r.key}`} onOpen={() => pushV2({ name: 'anime', to: { screen: 'series', sourceId: props.sourceId, key: r.key, preview: r } })} />
            ))}
          </div>
        </section>
      )}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
