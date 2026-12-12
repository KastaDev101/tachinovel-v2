/**
 * A show's page, Crunchyroll style: key art across the top fading into the page, title and facts, a big Start /
 * Resume button, Add to Library (a sheet asks which list, the last one used checked, New List… inline; a long-press
 * adds straight to the last-used list; in the library: Change List, or Remove),
 * Sub / Dub for this show, the summary and genres (a chip opens the verified genre grid), a season picker, the episode list with stills, lengths, a
 * watched-progress bar, filler marks and a download button per episode (arrow, progress ring, check; long-press:
 * mark watched), and more like it. The nav bar's ⋯: Change List and Migrate (library shows), Skip Intros & Credits
 * for this show (show-skip.ts), Search All Sources.
 * No share button anywhere.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { BarButton, Button, Row, Section, Segmented } from '@v1/ui/components/controls.tsx';
import { ErrorState, SkeletonLine, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { Sheet } from '@v1/ui/components/sheet.tsx';
import { attachLongPress } from '@v1/ui/lib/gestures.ts';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { type AnimeDetailsResult, type AnimeEntry, type AnimeEpisodeWithState, type AnimeFranchise, type AnimeFranchiseItem, type AnimeQuality, type AnimeSeriesPrefs, type AnimeSettings } from '../../core/anime/contract.ts';
import { resumeEpisode } from '../../core/anime/playback.ts';
import { pushV2 } from '../shell/routes.tsx';
import { AnimeTile, entryLine, FORMAT_LABEL, isRemovedTitle, minutes, nameOf, Poster, ProgressBar, relSeconds, STATUS_LABEL, useAsync } from './common.tsx';
import { animeCall, animeChanged, animeLibrary, animeLibraryKeys, animeListName, animeLists, animeSources, animeVersion, currentAnimeLists, lastAnimeList, loadAnimeLibrary, markAnimeRemoved, rememberAnimeList } from './data.ts';
import { AnimeListPick, animeMoreScript } from './more.tsx';
import { editShowDownloadRules } from './download-rules.ts';
import { editShowAutoSkip, showSkipLabel } from './show-skip.ts';
import { ANIME_QUALITIES, animeDownloadProgress, animeDownloads, downloadEpisodes, downloadsOf, formatBytes, qualityLabel, removeDownloads, sweepWatchedDownloads } from './downloads.ts';
import { estimateDownloadBytes } from './download-size.ts';
import { playEpisode } from './player.ts';
import { addRange, invertKeys } from '../shell/select-range.ts';


/**
 * A season picker line: "Season 2", "Season 3 · Part 2", "Season 4 · The Final Season", "Movie · The Last Attack".
 * The label alone when the title says nothing more.
 */
export function seasonPickLabel(it: Pick<AnimeFranchiseItem, 'kind' | 'label' | 'detail'>): string {
  const norm = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  let detail = it.detail.trim();
  if (it.kind === 'season' && norm(detail).startsWith(norm(it.label))) detail = detail.slice(it.label.length).replace(/^[\s:\-–—,]+/, '');
  if (it.kind !== 'season') detail = detail.replace(/^(?:the\s+)?(?:movie|ova|oad|special|specials)\b[\s:\-–—]*/i, '');
  return detail && norm(detail) !== norm(it.label) ? `${it.label} · ${detail}` : it.label;
}

const PICK_GROUPS: { kind: AnimeFranchiseItem['kind']; name: string }[] = [
  { kind: 'season', name: 'Seasons' },
  { kind: 'movie', name: 'Movies' },
  { kind: 'ova', name: 'OVAs' },
  { kind: 'special', name: 'Specials' },
];

/** A download's progress ring (the manga rows' look). */
function DlRing(props: { fraction: number }): VNode {
  const len = 2 * Math.PI * 8;
  return (
    <svg class="an-dl-ring" width="22" height="22" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" class="an-dl-ring-track" />
      <circle cx="10" cy="10" r="8" class="an-dl-ring-fill" style={{ strokeDasharray: `${len}`, strokeDashoffset: `${len * (1 - props.fraction)}` }} />
    </svg>
  );
}

export function AnimeSeriesScreen(props: { sourceId: string; animeKey: string; preview?: AnimeEntry }): VNode {
  // The season picker swaps the show in place (same screen, same back button).
  const [key, setKey] = useState(props.animeKey);
  const id = `${props.sourceId}\u0001${key}`;
  const details = useAsync(() => animeCall<AnimeDetailsResult>('anime.details', { sourceId: props.sourceId, key }), [id]);
  const episodes = useAsync(() => animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: props.sourceId, key }), [id]);
  const prefs = useAsync(() => animeCall<AnimeSeriesPrefs>('anime.prefs.get', { sourceId: props.sourceId, key }), [id]);
  // One show, not seven: its seasons, movies and specials (anime/franchise.ts), in order, for the picker. The page
  // opens on the season being watched (the one watched last, else the library's), once.
  const franchiseVersion = animeVersion.value;
  const franchise = useAsync(() => animeCall<AnimeFranchise>('anime.franchise', { sourceId: props.sourceId, key: props.animeKey }), [props.sourceId, props.animeKey, franchiseVersion]);
  const jumped = useRef(false);
  useEffect(() => {
    const f = franchise.data;
    if (jumped.current || !f) return;
    jumped.current = true;
    if (f.current !== key && f.items.some((i) => i.key === f.current)) setKey(f.current);
  }, [franchise.data]);
  const parts = franchise.data && franchise.data.items.length > 1 ? franchise.data : null;
  const [expanded, setExpanded] = useState(false);
  const [desc, setDesc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  // The episode order and the Bookmarked filter are kept per show in its prefs (core anime/prefs.json: in backups,
  // moved by Migrate), like Manhwa's and Web Novels' chapter lists; the season picker swaps the show in place.
  const viewFor = useRef<string | null>(null);
  useEffect(() => {
    if (prefs.status !== 'ready' || !prefs.data || viewFor.current === id) return;
    viewFor.current = id;
    setDesc(prefs.data.episodesDesc === true);
    setBookmarkedOnly(prefs.data.bookmarkedOnly === true);
  }, [id, prefs.status, prefs.data]);
  const keepView = (p: Pick<AnimeSeriesPrefs, 'episodesDesc' | 'bookmarkedOnly'>): void => void animeCall('anime.prefs.set', { sourceId: props.sourceId, key, prefs: p }).catch(() => undefined);
  /** Select mode: the picked episode numbers (null = not selecting) and the last pick (a long-press picks the range). */
  const [picked, setPicked] = useState<Set<number> | null>(null);
  const lastPick = useRef<number | null>(null);
  /** The episode list element (state, not a ref: it remounts when a filter empties it, and the long-press must follow). */
  const [listEl, setListEl] = useState<HTMLDivElement | null>(null);

  const d: Partial<AnimeDetailsResult> & Pick<AnimeEntry, 'key' | 'title' | 'ids'> = details.data ?? (key === props.animeKey ? props.preview : undefined) ?? { key, title: {}, ids: {} };
  // The show's name when this is one part of it (the picker says which part).
  const name = parts?.name || nameOf(d.title);
  const inLib = animeLibraryKeys.value.has(id);
  const list = episodes.data ?? [];
  const resume = useMemo(() => resumeEpisode(list), [list]);
  const shown = useMemo(() => {
    const l = bookmarkedOnly ? list.filter((e) => e.bookmarked) : list;
    return desc ? [...l].reverse() : l;
  }, [list, desc, bookmarkedOnly]);
  const source = animeSources.value?.find((s) => s.id === props.sourceId);
  const hasDub = (d.counts?.dub ?? 0) > 0;
  const audio = prefs.data?.audio;
  const saved = downloadsOf(props.sourceId, key);
  const live = animeDownloadProgress.value;
  // Taken down by the site: one Removed state (find it elsewhere / remove it), no library or download actions.
  const removed = isRemovedTitle(details.error) || isRemovedTitle(episodes.error);
  useEffect(() => {
    if (removed) markAnimeRemoved(id);
  }, [removed, id]);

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
  const pressRef = useRef((e: AnimeEpisodeWithState): void => void episodeMenu(e));
  // Selecting: a long-press picks every episode from the last pick to this one (in the order shown).
  pressRef.current = (e) => {
    if (!picked) return void menuRef.current(e);
    setPicked(addRange(picked, shown.map((x) => x.number), lastPick.current, e.number));
    lastPick.current = e.number;
  };
  useEffect(() => {
    if (!listEl) return;
    return attachLongPress(listEl, '[data-ep]', (t) => {
      const e = listRef.current.find((x) => String(x.number) === t.dataset['ep']);
      if (e) pressRef.current(e);
    });
  }, [listEl]);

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

  /** The list sheet: picking for Add to Library, or Change List of a library show; the checked list. */
  const [listSheet, setListSheet] = useState<'add' | 'change' | null>(null);
  const [listSel, setListSel] = useState('');
  /** The sheet's kind, kept while it slides away (title and button don't flip). */
  const [listKind, setListKind] = useState<'add' | 'change'>('add');
  /** The show's list now (the library's copy is the freshest; the details answer as it loaded). */
  const curList = animeLibrary.value?.find((e) => e.sourceId === props.sourceId && (e.key === key || e.members?.includes(key) || e.group?.keys.includes(key)))?.list ?? details.data?.list;
  // The list picker lives in ui-anime-more.js: fetch it now, so Add to Library opens without a spinner.
  useEffect(() => animeMoreScript.prefetch(), []);

  // Long-press Add to Library: straight into the last-used list (In Library: Change List, as a tap).
  const actionsRef = useRef<HTMLDivElement>(null);
  const pressLib = useRef((): void => undefined);
  pressLib.current = () => void libraryTap(true);
  useEffect(() => {
    const el = actionsRef.current;
    if (!el) return;
    return attachLongPress(el, '[data-testid="anime-library-toggle"]', () => pressLib.current());
  }, [removed]);

  /** Not in the library: the list sheet (`quick`: straight into the last-used list). In it: Change List (or Remove). */
  async function libraryTap(quick = false): Promise<void> {
    if (busy || !name) return;
    if (inLib) return openLists('change');
    if (!quick) return openLists('add');
    await addTo(lastAnimeList());
  }

  async function openLists(kind: 'add' | 'change'): Promise<void> {
    if (!animeLists.peek()) await loadAnimeLibrary().catch(() => undefined);
    const lists = currentAnimeLists();
    setListSel(kind === 'change' && curList && lists.some((l) => l.id === curList) ? curList : lastAnimeList(lists));
    setListKind(kind);
    setListSheet(kind);
  }

  /** Adds the show to this list and remembers it for next time (the long-press and the sheet's Add). */
  async function addTo(list: string): Promise<void> {
    setBusy(true);
    try {
      await animeCall('anime.library.add', { sourceId: props.sourceId, entry: entry(), list });
      rememberAnimeList(list);
      showToast(`Added to ${animeListName(list)}`);
      animeChanged();
      void details.reload();
    } catch {
      errorToast('Couldn’t change the library');
    } finally {
      setBusy(false);
    }
  }

  /** The list sheet's Add / Save. */
  async function confirmList(): Promise<void> {
    const kind = listSheet;
    const to = listSel;
    setListSheet(null);
    if (!currentAnimeLists().some((l) => l.id === to)) return;
    if (kind === 'add') return addTo(to);
    if (to === curList) return;
    try {
      await animeCall('anime.library.setList', { sourceId: props.sourceId, key, list: to });
      rememberAnimeList(to);
      showToast(`Moved to ${animeListName(to)}`);
      animeChanged();
      void details.reload();
    } catch {
      errorToast('Couldn’t change the library');
    }
  }

  /** The nav bar's ⋯ (Skip Intros & Credits: this show's own auto-skip, show-skip.ts). */
  async function moreMenu(): Promise<void> {
    const settings = await animeCall<AnimeSettings>('anime.settings.get').catch(() => null);
    const items: { title: string; run: () => void }[] = [
      ...(inLib && !removed ? [{ title: 'Change List…', run: () => void openLists('change') }] : []),
      ...(!removed ? [{ title: `Skip Intros & Credits: ${showSkipLabel(prefs.data, settings)}…`, run: () => void editShowAutoSkip(props.sourceId, key).then((changed) => changed && void prefs.reload()) }] : []),
      ...(inLib ? [{ title: 'Migrate to Another Source', run: () => pushV2({ name: 'anime', to: { screen: 'migrate', sourceId: props.sourceId, key, title: name } }) }] : []),
      { title: 'Search All Sources', run: () => pushV2({ name: 'anime', to: { screen: 'search', query: name } }) },
    ];
    const i = await actionSheet({ title: name, actions: items.map((x) => ({ title: x.title })) });
    items[i]?.run();
  }

  async function removeFromLibrary(): Promise<void> {
    try {
      await animeCall('anime.library.remove', { sourceId: props.sourceId, key });
      showToast('Removed from library', { undo: () => void animeCall('anime.library.add', { sourceId: props.sourceId, entry: entry() }).then(animeChanged) });
      animeChanged();
    } catch {
      errorToast('Couldn’t change the library');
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

  /** Queues episodes in this show's audio, at `quality` (default: Settings › Anime › Downloads › Quality). */
  async function download(list: readonly AnimeEpisodeWithState[], quality?: AnimeQuality): Promise<void> {
    if (!list.length) return;
    try {
      const added = await downloadEpisodes({
        sourceId: props.sourceId,
        key,
        name,
        cover: d.cover,
        mal: d.ids.mal,
        audio,
        quality,
        episodes: list.map((e) => ({ number: e.number, title: e.title, image: e.image, duration: e.duration })),
      });
      showToast(added ? (added === 1 ? 'Downloading 1 episode' : `Downloading ${added} episodes`) : 'Already downloaded or in the queue');
    } catch {
      errorToast('Couldn’t start the download');
    }
  }

  async function downloadTap(e: AnimeEpisodeWithState): Promise<void> {
    const dl = saved.get(e.number);
    if (!dl) return download([e]);
    const label = dl.status === 'done' ? 'Delete Download' : 'Cancel Download';
    const i = await actionSheet({ title: `E${e.number}${dl.status === 'done' ? ' · Saved on this iPhone' : ''}`, actions: [{ title: label, destructive: true }] });
    if (i === 0) await removeDownloads([dl]).catch(() => errorToast('Couldn’t remove the download'));
  }

  async function downloadMenu(): Promise<void> {
    const unwatched = list.filter((e) => !e.watched && !saved.has(e.number));
    const fromNext = resume ? list.filter((e) => e.number >= resume.number && !saved.has(e.number)).slice(0, 5) : [];
    const options = [
      ...(fromNext.length ? [{ title: `Next ${fromNext.length} from E${resume?.number ?? ''}`, run: fromNext }] : []),
      ...(unwatched.length ? [{ title: `All Unwatched (${unwatched.length})`, run: unwatched }] : []),
      { title: `All Episodes (${list.length})`, run: list.filter((e) => !saved.has(e.number)) },
    ];
    // The quality starts at Settings › Anime › Downloads › Quality; the last row changes it for this download.
    let quality: AnimeQuality = (await animeCall<AnimeSettings>('anime.settings.get').catch(() => null))?.downloadQuality ?? 'auto';
    for (;;) {
      const message = `${hasDub ? `${audio === 'dub' ? 'Dub' : 'Sub'} (this show’s audio) · ` : ''}${qualityLabel(quality)}`;
      // "≈ 1.1 GB" when episodes saved at this quality give a measured size (download-size.ts); no guess otherwise.
      const sized = (o: { title: string; run: AnimeEpisodeWithState[] }): string => {
        const n = estimateDownloadBytes(o.run, animeDownloads.peek()?.items ?? [], { sourceId: props.sourceId, key }, quality);
        return n ? `${o.title} · ≈ ${formatBytes(n)}` : o.title;
      };
      const i = await actionSheet({ title: 'Download Episodes', message, actions: [...options.map((o) => ({ title: sized(o) })), { title: `Quality: ${qualityLabel(quality)}…` }, { title: 'Auto-Download & Delete After Watched…' }] });
      if (i === options.length + 1) {
        await editShowDownloadRules(props.sourceId, key);
        continue;
      }
      if (i === options.length) {
        const q = await actionSheet({ title: 'Download Quality', actions: ANIME_QUALITIES.map((x) => ({ title: `${x.label}${x.value === quality ? ' ✓' : ''}` })) });
        quality = ANIME_QUALITIES[q]?.value ?? quality;
        continue;
      }
      const pick = options[i];
      if (pick) await download(pick.run, quality);
      return;
    }
  }

  async function episodeMenu(e: AnimeEpisodeWithState): Promise<void> {
    const dl = saved.get(e.number);
    const i = await actionSheet({
      title: e.title ?? `Episode ${e.number}`,
      actions: [
        { title: e.watched ? 'Mark as Unwatched' : 'Mark as Watched' },
        { title: 'Mark Previous as Watched' },
        dl ? { title: dl.status === 'done' ? 'Delete Download' : 'Cancel Download', destructive: true } : { title: 'Download Episode' },
        { title: e.bookmarked ? 'Remove Bookmark' : 'Bookmark' },
        { title: 'Select' },
      ],
    });
    if (i < 0) return;
    if (i === 3) return setBookmarks([e.number], !e.bookmarked);
    if (i === 4) {
      setPicked(new Set([e.number]));
      lastPick.current = e.number;
      return;
    }
    if (i === 2) {
      if (dl) await removeDownloads([dl]).catch(() => errorToast('Couldn’t remove the download'));
      else await download([e]);
      return;
    }
    const targets = i === 0 ? [e.number] : list.filter((x) => x.number < e.number).map((x) => x.number);
    try {
      await animeCall('anime.progress.mark', { sourceId: props.sourceId, key, episodes: targets, watched: i === 0 ? !e.watched : true });
      await episodes.reload();
      animeChanged();
      // Delete after watched: a saved episode just marked watched may go now.
      void sweepWatchedDownloads();
    } catch {
      errorToast('Couldn’t change the watched marks');
    }
  }

  async function setBookmarks(nums: number[], on: boolean): Promise<void> {
    if (!nums.length) return;
    try {
      await animeCall('anime.bookmarks.set', { sourceId: props.sourceId, key, episodes: nums, bookmarked: on });
      await episodes.reload();
      showToast(on ? (nums.length === 1 ? 'Bookmarked' : `Bookmarked ${nums.length} episodes`) : nums.length === 1 ? 'Bookmark removed' : `Removed ${nums.length} bookmarks`, { undo: () => void setBookmarks(nums, !on) });
    } catch {
      errorToast('Couldn’t change the bookmarks');
    }
  }

  async function markWatched(nums: number[], watched: boolean): Promise<void> {
    if (!nums.length) return;
    try {
      await animeCall('anime.progress.mark', { sourceId: props.sourceId, key, episodes: nums, watched });
      await episodes.reload();
      animeChanged();
      void sweepWatchedDownloads();
    } catch {
      errorToast('Couldn’t change the watched marks');
    }
  }

  /** The select bar's ⋯: what to do with the picked episodes. */
  async function pickedMenu(): Promise<void> {
    const nums = shown.filter((e) => picked?.has(e.number)).map((e) => e.number);
    if (!nums.length) return;
    const acts = ['Mark as Watched', 'Mark as Unwatched', 'Bookmark', 'Remove Bookmark', 'Download', 'Invert Selection'];
    const i = await actionSheet({ title: `${nums.length} ${nums.length === 1 ? 'Episode' : 'Episodes'}`, actions: acts.map((title) => ({ title })) });
    if (i < 0) return;
    if (i === 5) return setPicked(new Set(invertKeys(shown.map((e) => e.number), picked ?? new Set())));
    setPicked(null);
    if (i < 2) await markWatched(nums, i === 0);
    else if (i < 4) await setBookmarks(nums, i === 2);
    else await download(list.filter((e) => nums.includes(e.number)));
  }

  const togglePick = (n: number): void => {
    const next = new Set(picked ?? []);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    setPicked(next);
    lastPick.current = n;
  };

  const play = (e: AnimeEpisodeWithState): void => void playEpisode({ sourceId: props.sourceId, key, episode: e.number, name, cover: d.cover, mal: d.ids.mal, episodes: list });

  const loading = !details.data && details.status === 'loading';
  const summary = (d.description ?? '').split(/\n+/).filter(Boolean);
  const facts = [d.format ? FORMAT_LABEL[d.format] : '', d.year ? String(d.year) : '', d.status ? STATUS_LABEL[d.status] : '', d.score ? `★ ${(d.score / 10).toFixed(1)}` : ''].filter(Boolean);
  const watchedCount = list.filter((e) => e.watched).length;

  let body: VNode;
  if (removed)
    body = (
      <div class="state" data-testid="anime-removed">
        <span class="state-icon">
          <Icon name="exclamationmark.triangle" size={44} />
        </span>
        <h2 class="state-title">Removed by the Site</h2>
        <p class="state-message">{inLib ? 'It stays in your library with your progress, but can’t be played from here.' : 'It can’t be played from here.'}</p>
        <Button variant="tinted" class="state-action" onClick={() => pushV2({ name: 'anime', to: inLib ? { screen: 'migrate', sourceId: props.sourceId, key, title: name } : { screen: 'search', query: name } })}>
          {inLib ? 'Migrate to Another Source' : 'Find in Other Sources'}
        </Button>
        {inLib && (
          <Button variant="plain" class="state-action" onClick={() => void removeFromLibrary()}>
            Remove from Library
          </Button>
        )}
      </div>
    );
  else if (!episodes.data && episodes.status === 'error' && episodes.error) body = <ErrorState error={episodes.error} {...(episodes.error.retryable ? { onRetry: () => void episodes.reload() } : {})} compact />;
  else if (!episodes.data) body = <SkeletonRows count={6} height={84} thumb />;
  else if (list.length === 0) body = <p class="list-footnote">No episodes yet.</p>;
  else if (shown.length === 0) body = <p class="list-footnote">No bookmarked episodes. Long-press an episode to bookmark it.</p>;
  else
    body = (
      <div class="an-eps" ref={setListEl} data-testid="anime-episode-list">
        {shown.map((e) => {
          const current = resume?.number === e.number && !!e.position;
          const dl = saved.get(e.number);
          const pct = dl?.status === 'running' ? Math.round((live[dl.id] ?? dl.progress) * 100) : null;
          return (
            <div class={`an-ep-wrap${picked?.has(e.number) ? ' is-selected' : ''}`} key={e.number}>
              <button
                type="button"
                class={`an-ep tap tap-row${e.watched ? ' is-watched' : ''}${current ? ' is-current' : ''}${picked?.has(e.number) ? ' is-selected' : ''}`}
                data-ep={String(e.number)}
                onClick={() => (picked ? togglePick(e.number) : play(e))}
                aria-pressed={picked ? picked.has(e.number) : undefined}
                data-testid="anime-episode-row"
              >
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
                    {e.bookmarked && <Icon name="bookmark.fill" size={12} class="an-ep-bookmark" />}
                    {dl?.status === 'done' && (
                      <span class="an-ep-saved" data-testid="anime-episode-saved">
                        <Icon name="arrow.down.circle.fill" size={13} />
                        Saved
                      </span>
                    )}
                  </span>
                  <span class="an-ep-title">{e.title ?? `Episode ${e.number}`}</span>
                  {e.airDate && <span class="an-ep-sub">{airDateLabel(e.airDate)}</span>}
                </span>
              </button>
              <button
                type="button"
                class={`an-ep-dl tap tap-dim${dl ? ` is-${dl.status}` : ''}`}
                onClick={() => void downloadTap(e)}
                aria-label={dl ? (dl.status === 'done' ? 'Downloaded' : pct !== null ? `Downloading, ${pct}%` : dl.status === 'failed' ? 'Download failed' : 'Waiting to download') : 'Download episode'}
                data-testid="anime-episode-download"
                data-status={dl?.status ?? 'none'}
              >
                {pct !== null ? (
                  <DlRing fraction={pct / 100} />
                ) : (
                  <Icon name={!dl ? 'arrow.down.circle' : dl.status === 'done' ? 'checkmark.circle.fill' : dl.status === 'failed' ? 'exclamationmark.triangle' : dl.status === 'paused' ? 'pause.fill' : 'clock.fill'} size={20} />
                )}
              </button>
            </div>
          );
        })}
      </div>
    );

  const playLabel = resume ? (resume.position ? `Continue E${resume.number}` : watchedCount ? `Watch E${resume.number}` : `Start Watching E${resume.number}`) : '';

  return (
    <Screen
      title={name}
      back
      transparentUntil={180}
      class="an-series"
      testId="screen-anime-series"
      {...(name && !picked ? { right: <BarButton icon="ellipsis.circle" label="More actions" onClick={() => void moreMenu()} testId="anime-series-more" /> } : {})}
      onRefresh={async () => void (await Promise.all([details.reload(), episodes.reload()]))}
      {...(picked
        ? {
            overlay: (
              <div class="an-select-bar" data-testid="anime-select-bar">
                <button type="button" class="btn btn-plain tap tap-dim" onClick={() => setPicked(null)} data-testid="anime-select-cancel">
                  <span>Cancel</span>
                </button>
                <button type="button" class="btn btn-plain tap tap-dim" onClick={() => setPicked(picked.size === shown.length ? new Set() : new Set(shown.map((e) => e.number)))} data-testid="anime-ep-select-all">
                  <span>{picked.size === shown.length ? 'Select None' : 'Select All'}</span>
                </button>
                <button type="button" class="btn btn-filled btn-medium tap tap-fill" disabled={picked.size === 0} onClick={() => void pickedMenu()} data-testid="anime-select-actions">
                  <Icon name="ellipsis.circle" size={16} />
                  <span>{picked.size ? `${picked.size} Selected` : 'Select'}</span>
                </button>
              </div>
            ),
          }
        : {})}
    >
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
      {!removed && details.status === 'error' && details.error && !details.data && <ErrorState error={details.error} {...(details.error.retryable ? { onRetry: () => void details.reload() } : {})} compact />}
      {resume && !removed && (
        <div class="an-cta">
          <button type="button" class="an-play tap tap-fill" onClick={() => play(resume)} data-testid="anime-play">
            <Icon name="play.fill" size={16} />
            <span>{playLabel}</span>
          </button>
          <ProgressBar value={resume.progress} class="is-cta" />
        </div>
      )}
      {!removed && (
      <div class="an-actions" ref={actionsRef}>
        <button type="button" class={`an-action tap tap-dim${inLib ? ' is-on' : ''}`} onClick={() => void libraryTap()} disabled={!name} data-testid="anime-library-toggle" aria-pressed={inLib}>
          <Icon name={inLib ? 'bookmark.fill' : 'heart'} size={22} />
          <span>{inLib ? (curList ? animeListName(curList) : 'In Library') : 'Add to Library'}</span>
        </button>
        {hasDub && (
          <div class="an-action is-seg" data-testid="anime-audio-pref">
            <Segmented label="Audio for this show" options={[{ value: 'sub', label: 'Sub' }, { value: 'dub', label: 'Dub' }]} value={audio ?? 'sub'} onChange={(a) => void setAudio(a)} />
          </div>
        )}
      </div>
      )}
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
            <button type="button" class="chip pressable" key={g} onClick={() => pushV2({ name: 'anime', to: { screen: 'genre', genre: g } })} data-testid="anime-series-genre">
              {g}
            </button>
          ))}
        </div>
      )}
      <div class="an-eps-head">
        {parts ? (
          <label class="an-season tap tap-dim" data-testid="anime-season-picker">
            <span class="ellipsis" data-testid="anime-season-current">{(() => {
              const cur = parts.items.find((s) => s.key === key);
              return cur ? seasonPickLabel(cur) : 'Season';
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
              {PICK_GROUPS.map((g) => {
                const items = parts.items.filter((i) => i.kind === g.kind);
                if (items.length === 0) return null;
                const options = items.map((s) => (
                  <option key={s.key} value={s.key}>
                    {seasonPickLabel(s)}
                    {s.watched ? ` (${s.episodes && s.watched >= s.episodes ? 'watched' : `${s.watched} watched`})` : ''}
                  </option>
                ));
                // Only seasons: a plain list; seasons and movies/specials: one heading each.
                return parts.items.every((i) => i.kind === 'season') ? options : (
                  <optgroup key={g.kind} label={g.name}>
                    {options}
                  </optgroup>
                );
              })}
            </select>
          </label>
        ) : d.seasons && d.seasons.length > 1 ? (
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
        <span class="an-eps-tools">
          {list.length > 0 && !removed && (
            <button type="button" class="an-sort tap tap-dim" onClick={() => void downloadMenu()} data-testid="anime-episode-download-menu" aria-label="Download episodes">
              <Icon name="arrow.down.circle" size={22} />
            </button>
          )}
          {list.some((e) => e.bookmarked) || bookmarkedOnly ? (
            <button type="button" class={`an-sort tap tap-dim${bookmarkedOnly ? ' is-on' : ''}`} onClick={() => {
              setBookmarkedOnly(!bookmarkedOnly);
              keepView({ bookmarkedOnly: !bookmarkedOnly });
            }} aria-pressed={bookmarkedOnly} aria-label="Bookmarked only" data-testid="anime-episode-bookmarked">
              <Icon name={bookmarkedOnly ? 'bookmark.fill' : 'bookmark'} size={17} />
            </button>
          ) : null}
          {/* Shows the order the list is in (tap flips it); VoiceOver hears the same. */}
          <button type="button" class="an-sort tap tap-dim" onClick={() => {
            setDesc(!desc);
            keepView({ episodesDesc: !desc });
          }} data-testid="anime-episode-sort" aria-label={`Order: ${desc ? 'newest' : 'oldest'} first`}>
            <Icon name="arrow.up.arrow.down" size={15} />
            {desc ? 'Newest First' : 'Oldest First'}
          </button>
        </span>
      </div>
      {body}
      {d.recommendations && d.recommendations.length > 0 && (
        <section class="an-shelf">
          <h2 class="an-shelf-title">More Like This</h2>
          <div class="an-hrow hscroll">
            {d.recommendations.filter((r, i, all) => {
              // One tile per show: not this show's own seasons, not two seasons of the same other show.
              if (parts?.items.some((p) => p.key === r.key)) return false;
              return !r.group || all.findIndex((x) => x.group?.id === r.group?.id) === i;
            }).map((r) => (
              <AnimeTile key={r.key} item={{ id: r.key, entry: r, sub: entryLine(r) }} libraryKey={`${props.sourceId}\u0001${r.key}`} onOpen={() => pushV2({ name: 'anime', to: { screen: 'series', sourceId: props.sourceId, key: r.key, preview: r } })} />
            ))}
          </div>
        </section>
      )}
      <div class="list-bottom-pad" />
      <Sheet
        open={listSheet !== null}
        onClose={() => setListSheet(null)}
        title={listKind === 'change' ? 'Change List' : 'Add to Library'}
        detents={['fit']}
        testId="anime-list-sheet"
        left={<BarButton text="Cancel" onClick={() => setListSheet(null)} testId="anime-list-cancel" />}
        right={<BarButton text={listKind === 'change' ? 'Save' : 'Add'} bold onClick={() => void confirmList()} testId="anime-list-save" />}
      >
        <AnimeListPick selected={listSel} onChange={setListSel} />
        {listKind === 'change' && (
          <div class="filters">
            <Section>
              <Row
                title="Remove from Library"
                destructive
                onClick={() => {
                  setListSheet(null);
                  void removeFromLibrary();
                }}
                testId="anime-list-remove"
              />
            </Section>
          </div>
        )}
      </Sheet>
    </Screen>
  );
}

/** "2022-04-05" → "Apr 5, 2022" (no year when it is this year), like the chapter dates in the other sections. Anything else is shown as given. */
function airDateLabel(raw: string, now = new Date()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  if (!m) return raw;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC', ...(d.getUTCFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}
