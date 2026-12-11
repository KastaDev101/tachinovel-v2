/**
 * Settings › Anime: the player, subtitles, quality, content, downloads, and the sources (the only place they are
 * managed: list, turn on/off, add or update from Files, remove, open one's own catalogue). In ui-anime-more.js
 * (tools/ui-chunk.ts): loaded the first time it opens, or when the page is idle after Anime opens (more.tsx).
 */
import './settings.css';
import type { VNode } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { BarButton, Row, Section, SelectRow, Switch, SwitchRow } from '@v1/ui/components/controls.tsx';
import { ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { actionSheet } from '@v1/ui/state/actions.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { AnimeSettings, AnimeSourceInfo, AnimeSubBackground, AnimeSubSize } from '../../core/anime/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { UpdateChecksSection } from '../shell/update-checks.tsx';
import { SourceIcon } from './browse.tsx';
import { animeUiError } from './common.tsx';
import { ANIME_QUALITIES, sweepWatchedDownloads } from './downloads.ts';
import { animeCall, animeDemo, animeDemoChosen, animeDisabled, animeLists, animeSources, loadAnimeLibrary, loadAnimeSources, resetAnimeDemo, setAnimeDemo, setAnimeSourceEnabled } from './data.ts';

const QUALITY = ANIME_QUALITIES;
const SIZES: { value: AnimeSubSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'medium', label: 'Medium' },
  { value: 'large', label: 'Large' },
  { value: 'xlarge', label: 'Extra Large' },
];
const BACKS: { value: AnimeSubBackground; label: string }[] = [
  { value: 'shadow', label: 'Shadow' },
  { value: 'box', label: 'Dark Box' },
  { value: 'none', label: 'None' },
];
const COLORS = [
  { value: '#ffffff', label: 'White' },
  { value: '#ffe066', label: 'Yellow' },
  { value: '#9be7ff', label: 'Cyan' },
];
const STEPS = [5, 10, 15, 30].map((v) => ({ value: String(v), label: `${v} seconds` }));
const FONTS: { value: AnimeSettings['style']['font']; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'serif', label: 'Serif' },
];
const KEEP = [0, 1, 2, 3, 5, 10].map((v) => ({ value: String(v), label: v ? `Newest ${v}` : 'No Limit' }));
const DELAYS = [
  { value: '0', label: 'Right Away' },
  { value: '1', label: 'After 1 Hour' },
  { value: '6', label: 'After 6 Hours' },
  { value: '24', label: 'After 24 Hours' },
  { value: '72', label: 'After 3 Days' },
  { value: '168', label: 'After a Week' },
];
const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
];

async function addSource(): Promise<void> {
  try {
    const info = await animeCall<AnimeSourceInfo | null>('anime.add');
    if (info) {
      await loadAnimeSources();
      showToast(`${info.name} ${info.version ? `v${info.version} ` : ''}ready`);
    }
  } catch (err) {
    errorToast(animeUiError(err).message);
  }
}

async function removeSource(s: AnimeSourceInfo): Promise<void> {
  const i = await actionSheet({ title: `Remove ${s.name}?`, message: 'Shows from it stay in your library and history, but won’t play until it’s added again.', actions: [{ title: 'Remove Source', destructive: true }] });
  if (i !== 0) return;
  try {
    const r = await animeCall<{ removed: boolean }>('anime.remove', { sourceId: s.id });
    if (!r.removed) {
      errorToast(animeDemo.peek() ? 'Demo sources can’t be removed' : 'It was already gone');
      return;
    }
    setAnimeSourceEnabled(s.id, true);
    await loadAnimeSources();
    showToast(`Removed ${s.name}`);
  } catch (err) {
    errorToast(animeUiError(err).message || 'Couldn’t remove the source');
  }
}

/** One installed source: tap to browse its own catalogue, the switch turns it on or off; in Edit, a minus removes it. */
function SourceRow(props: { s: AnimeSourceInfo; editing: boolean }): VNode {
  const { s } = props;
  const on = !animeDisabled.value.has(s.id);
  return (
    <div class={`row an-src-row${on ? '' : ' is-off'}`} data-testid={`anime-source-${s.id}`}>
      {props.editing && (
        <button type="button" class="an-src-del tap tap-dim" onClick={() => void removeSource(s)} aria-label={`Remove ${s.name}`} data-testid={`anime-source-remove-${s.id}`}>
          <Icon name="minus.circle.fill" size={22} />
        </button>
      )}
      <button type="button" class="an-src-main tap tap-dim" onClick={() => pushV2({ name: 'anime', to: { screen: 'source', sourceId: s.id } })} data-testid={`anime-source-open-${s.id}`}>
        <SourceIcon s={s} />
        <span class="row-main">
          <span class="row-title">{s.name}</span>
          <span class="row-subtitle">{[s.lang.toUpperCase(), s.version ? `v${s.version}` : '', s.adult ? '18+' : '', on ? '' : 'Off'].filter(Boolean).join(' · ')}</span>
        </span>
        {props.editing ? null : <Icon name="chevron.right" size={14} class="row-chevron" />}
      </button>
      {!props.editing && <Switch checked={on} onChange={(v) => setAnimeSourceEnabled(s.id, v)} label={`Use ${s.name}`} />}
    </div>
  );
}

/** Settings › Anime: the player, audio, subtitles, quality, content, sources. */
export function AnimeSettingsScreen(): VNode {
  const [s, setS] = useState<AnimeSettings | null>(null);
  const [error, setError] = useState<ReturnType<typeof animeUiError> | null>(null);
  const [editing, setEditing] = useState(false);
  const sources = animeSources.value;
  useEffect(() => {
    void loadAnimeSources().catch(() => undefined);
    // Library › Lists shows the real count even when the Library tab was never opened this run.
    if (!animeLists.peek()) void loadAnimeLibrary().catch(() => undefined);
  }, [animeDemoChosen.value]);
  const load = (): void => void animeCall<AnimeSettings>('anime.settings.get').then(setS, (e: unknown) => setError(animeUiError(e)));
  useEffect(load, [animeDemoChosen.value]);

  async function patch(p: Partial<AnimeSettings> | { style: Partial<AnimeSettings['style']> }): Promise<void> {
    try {
      setS(await animeCall<AnimeSettings>('anime.settings.set', p));
      // Delete after watched turned on (or a shorter wait): episodes already due go now.
      if ('deleteAfterWatched' in p || 'deleteDelayHours' in p) void sweepWatchedDownloads();
    } catch {
      errorToast('Couldn’t save that');
    }
  }

  return (
    <Screen title="Anime" back="Settings" testId="screen-settings-anime">
      {!s && error ? (
        <ErrorState error={error} onRetry={load} />
      ) : !s ? (
        <SkeletonRows count={6} />
      ) : (
        <>
          <Section header="Player" footer="Skip times come from the site, or from AniSkip when the site has none.">
            <SwitchRow title="Skip Intros Automatically" checked={s.autoSkipIntro} onChange={(v) => void patch({ autoSkipIntro: v })} testId="anime-set-autoskip-intro" />
            <SwitchRow title="Skip Credits Automatically" checked={s.autoSkipOutro} onChange={(v) => void patch({ autoSkipOutro: v })} testId="anime-set-autoskip-outro" />
            <SwitchRow title="Play Next Episode" subtitle={`After a ${s.countdown}-second countdown`} checked={s.autoNext} onChange={(v) => void patch({ autoNext: v })} testId="anime-set-autonext" />
            <SelectRow title="Countdown" value={String(s.countdown)} options={['3', '5', '8', '10', '15'].map((v) => ({ value: v, label: `${v} seconds` }))} onChange={(v) => void patch({ countdown: Number(v) })} testId="anime-set-countdown" />
          </Section>
          <Section header="Gestures" footer="Swipe up or down on the left for brightness, on the right for volume; drag sideways to seek. The lock button stops every touch until you press and hold.">
            <SelectRow title="Double-Tap Skips" value={String(s.seekStep)} options={STEPS} onChange={(v) => void patch({ seekStep: Number(v) })} testId="anime-set-seekstep" />
            <SwitchRow title="Picture in Picture Automatically" subtitle="When you leave the app while an episode plays" checked={s.autoPip} onChange={(v) => void patch({ autoPip: v })} testId="anime-set-autopip" />
          </Section>
          <Section header="Audio" footer="Each show remembers Sub or Dub once you pick it there.">
            <SelectRow title="Start Shows On" value={s.audio} options={[{ value: 'sub', label: 'Sub' }, { value: 'dub', label: 'Dub' }]} onChange={(v) => void patch({ audio: v })} testId="anime-set-audio" />
          </Section>
          <Section header="Subtitles">
            <SwitchRow title="Subtitles" checked={s.subtitles} onChange={(v) => void patch({ subtitles: v })} testId="anime-set-subtitles" />
            <SelectRow title="Language" value={s.subLang} options={LANGS.some((l) => l.value === s.subLang) ? LANGS : [...LANGS, { value: s.subLang, label: s.subLang }]} onChange={(v) => void patch({ subLang: v })} testId="anime-set-sublang" />
            <SelectRow title="Size" value={s.style.size} options={SIZES} onChange={(v) => void patch({ style: { size: v } })} testId="anime-set-subsize" />
            <SelectRow title="Background" value={s.style.background} options={BACKS} onChange={(v) => void patch({ style: { background: v } })} testId="anime-set-subback" />
            <SelectRow title="Color" value={s.style.color} options={COLORS.some((c) => c.value === s.style.color) ? COLORS : [...COLORS, { value: s.style.color, label: s.style.color }]} onChange={(v) => void patch({ style: { color: v } })} testId="anime-set-subcolor" />
            <SelectRow title="Font" value={s.style.font} options={FONTS} onChange={(v) => void patch({ style: { font: v === 'rounded' || v === 'serif' ? v : 'system' } })} testId="anime-set-subfont" />
            <SwitchRow title="Outline" subtitle="A thin dark edge around each letter" checked={s.style.outline} onChange={(v) => void patch({ style: { outline: v } })} testId="anime-set-suboutline" />
            <div class={`an-sub-sample font-${s.style.font}${s.style.outline ? ' is-outline' : ''}`} data-testid="anime-sub-sample">
              <span class={`an-cue-line is-${s.style.background}`} style={{ color: s.style.color, fontSize: `${{ small: 14, medium: 17, large: 21, xlarge: 26 }[s.style.size]}px` }}>
                Subtitles look like this
              </span>
            </div>
          </Section>
          <Section header="Quality">
            <SelectRow title="On Wi-Fi" value={s.qualityWifi} options={QUALITY} onChange={(v) => void patch({ qualityWifi: v })} testId="anime-set-quality-wifi" />
            <SelectRow title="On Cellular" value={s.qualityCellular} options={QUALITY} onChange={(v) => void patch({ qualityCellular: v })} testId="anime-set-quality-cell" />
          </Section>
          <Section header="Content">
            <SwitchRow title="Show 18+ Titles" subtitle="In Browse and the recommendations, from sources that list them" checked={s.adult} onChange={(v) => void patch({ adult: v })} testId="anime-set-adult" />
          </Section>
          <Section header="Library">
            <Row title="Lists" value={String(animeLists.value?.length ?? 5)} chevron onClick={() => pushV2({ name: 'anime', to: { screen: 'lists' } })} testId="anime-set-lists" />
          </Section>
          <UpdateChecksSection section="anime" testPrefix="anime-set" />
          <Section header="Downloads" footer="Episodes are saved in the show’s Sub or Dub, with their subtitles and skip times, in the app only (not in iCloud backups).">
            <SelectRow title="Quality" value={s.downloadQuality} options={QUALITY} onChange={(v) => void patch({ downloadQuality: v })} testId="anime-set-download-quality" />
            <SwitchRow title="Wi-Fi Only" subtitle="Downloads wait for Wi-Fi" checked={s.downloadWifiOnly} onChange={(v) => void patch({ downloadWifiOnly: v })} testId="anime-set-download-wifi" />
          </Section>
          <Section
            header="Automatic Downloads"
            footer="New episodes of shows on lists with Auto-Download on (Watching to start; Library › Lists) are queued when an update check finds them (ones found while the app is closed download the next time you open it); a show can turn it on or off for itself in its Download Episodes menu. The limit keeps only the newest auto-downloaded episodes of each show (older ones are deleted); episodes you save yourself never count. Delete After Watched deletes while the app is open or when it next opens, never mid-episode."
          >
            <SwitchRow title="Auto-Download New Episodes" checked={s.autoDownload} onChange={(v) => void patch({ autoDownload: v })} testId="anime-set-autodownload" />
            <SelectRow title="Keep per Show" value={String(s.autoDownloadKeep)} options={KEEP.some((k) => k.value === String(s.autoDownloadKeep)) ? KEEP : [...KEEP, { value: String(s.autoDownloadKeep), label: `Newest ${s.autoDownloadKeep}` }]} onChange={(v) => void patch({ autoDownloadKeep: Number(v) })} testId="anime-set-autodownload-keep" />
            <SwitchRow title="Delete After Watched" subtitle="When marked watched or 90% played" checked={s.deleteAfterWatched} onChange={(v) => void patch({ deleteAfterWatched: v })} testId="anime-set-delete-watched" />
            {s.deleteAfterWatched && <SelectRow title="Delete" value={String(s.deleteDelayHours)} options={DELAYS} onChange={(v) => void patch({ deleteDelayHours: Number(v) })} testId="anime-set-delete-delay" />}
          </Section>
          <Section
            header="Sources"
            headerAction={sources && sources.length > 0 ? <BarButton text={editing ? 'Done' : 'Edit'} bold={editing} onClick={() => setEditing((v) => !v)} testId="anime-sources-edit" /> : undefined}
            footer="Browse, search and genres mix every source that is on. A source that’s off stays installed. Tap a source to browse its own catalogue with filters. Adding one that’s already installed updates it; Edit removes one."
          >
            <div data-testid="anime-source-list">
              {!sources ? <SkeletonRows count={2} thumb /> : sources.length === 0 ? <Row title="No sources yet" subtitle="Add a source file from Files." /> : sources.map((src) => <SourceRow key={src.id} s={src} editing={editing} />)}
            </div>
            <Row title="Add Source from Files…" tint onClick={() => void addSource()} testId="anime-add-source" />
          </Section>
          <Section header="Demo" footer="Demo Sources: made-up shows and a pretend player, so the section can be tried without any site.">
            <SwitchRow
              title="Demo Sources"
              checked={animeDemoChosen.value}
              onChange={(v) => {
                setAnimeDemo(v);
                showToast(v ? 'Demo sources on' : 'Demo sources off');
              }}
              testId="anime-set-demo"
            />
            {animeDemoChosen.value && (
              <Row
                title="Reset Demo"
                destructive
                onClick={() => {
                  resetAnimeDemo();
                  load();
                  showToast('Demo library and history cleared');
                }}
                testId="anime-set-demo-reset"
              />
            )}
          </Section>
          <Section footer="Skip-time backup by AniSkip (api.aniskip.com), a free community database.">
            <Row title="About Skip Times" value="AniSkip" />
          </Section>
        </>
      )}
      <div class="list-bottom-pad" />
    </Screen>
  );
}
