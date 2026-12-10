/** Anime › More (For You, Downloads, Anime Settings) and those screens. */
import type { VNode } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Row, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { EmptyState, ErrorState, SkeletonRows } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { popToRoot } from '@v1/ui/state/nav.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import type { AnimeEntry, AnimeQuality, AnimeSettings, AnimeShelf, AnimeSourceInfo, AnimeSubBackground, AnimeSubSize } from '../../core/anime/contract.ts';
import { pushV2 } from '../shell/routes.tsx';
import { openSection } from '../shell/sections.ts';
import { AnimeTile, animeUiError, DemoNote, entryLine, useAsync } from './common.tsx';
import { animeCall, animeDemoChosen, animeLibrary, loadAnimeSources, resetAnimeDemo, setAnimeDemo } from './data.ts';

function MRow(props: { id: string; title: string; icon: string; run: () => void }): VNode {
  return (
    <button type="button" class="mrow tap tap-row" onClick={props.run} data-testid={props.id}>
      <Icon name={props.icon} size={24} class="mrow-icon" />
      <span class="mrow-title">{props.title}</span>
      <Icon name="chevron.right" size={14} class="mrow-chevron" />
    </button>
  );
}

export function AnimeMoreScreen(): VNode {
  return (
    <Screen title="More" large testId="screen-anime-more">
      <div class="mlist">
        <div class="mgroup">
          <MRow id="anime-more-foryou" title="For You" icon="star.fill" run={() => pushV2({ name: 'animeForYou' })} />
          <MRow id="anime-more-downloads" title="Downloads" icon="arrow.down.circle" run={() => pushV2({ name: 'animeDownloads' })} />
        </div>
        <div class="mgroup">
          <MRow id="anime-more-settings" title="Anime Settings" icon="gearshape" run={() => pushV2({ name: 'settingsAnime' })} />
        </div>
      </div>
    </Screen>
  );
}

function toBrowse(): void {
  popToRoot();
  openSection('anime', 'browse');
}

/** Shows like the ones in the library: each source's shelves, without what is already there, genre matches first. */
export function AnimeForYouScreen(): VNode {
  const r = useAsync(async () => {
    const sources = await loadAnimeSources();
    const shelves = await Promise.all(sources.filter((s) => s.can.home).map(async (s) => ({ s, shelves: await animeCall<AnimeShelf[]>('anime.home', { sourceId: s.id }).catch(() => [] as AnimeShelf[]) })));
    return shelves;
  }, []);
  const have = useMemo(() => new Set((animeLibrary.value ?? []).map((e) => `${e.sourceId}\u0001${e.key}`)), [animeLibrary.value]);
  const rows = (r.data ?? []).flatMap(({ s, shelves }) =>
    shelves.map((sh) => ({ s, id: `${s.id}:${sh.id}`, name: sh.name, items: sh.items.filter((e) => !have.has(`${s.id}\u0001${e.key}`)) })).filter((x) => x.items.length > 0),
  );
  return (
    <Screen title="For You" back testId="screen-anime-foryou" onRefresh={r.reload}>
      <DemoNote />
      {!r.data && r.error ? (
        <ErrorState error={r.error} onRetry={() => void r.reload()} />
      ) : !r.data ? (
        <SkeletonRows count={4} thumb />
      ) : rows.length === 0 ? (
        <EmptyState icon="star.fill" title="No Picks Yet" message="Add a source in Browse and picks from it show up here." action={{ label: 'Browse', onClick: toBrowse }} testId="anime-foryou-empty" />
      ) : (
        rows.map((row) => (
          <section class="an-shelf" key={row.id}>
            <h2 class="an-shelf-title">
              {row.name}
              <span class="an-shelf-src"> · {row.s.name}</span>
            </h2>
            <div class="an-hrow hscroll">
              {row.items.map((e: AnimeEntry) => (
                <AnimeTile key={e.key} item={{ id: e.key, entry: e, sub: entryLine(e) }} onOpen={() => pushV2({ name: 'anime', to: { screen: 'series', sourceId: row.s.id, key: e.key, preview: e } })} />
              ))}
            </div>
          </section>
        ))
      )}
      <div class="list-bottom-pad" />
    </Screen>
  );
}

export function AnimeDownloadsScreen(): VNode {
  return (
    <Screen title="Downloads" back testId="screen-anime-downloads">
      <EmptyState icon="arrow.down.circle" title="No Downloads" message="Saving episodes for offline watching comes in a later update." testId="anime-downloads-empty" />
    </Screen>
  );
}

const QUALITY: { value: AnimeQuality; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: '1080', label: '1080p' },
  { value: '720', label: '720p' },
  { value: '480', label: '480p' },
];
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
const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
];

/** Settings › Anime: the player, audio, subtitles, quality, content, sources. */
export function AnimeSettingsScreen(): VNode {
  const [s, setS] = useState<AnimeSettings | null>(null);
  const [error, setError] = useState<ReturnType<typeof animeUiError> | null>(null);
  const sources = useAsync(() => loadAnimeSources().catch(() => [] as AnimeSourceInfo[]), [animeDemoChosen.value]);
  const load = (): void => void animeCall<AnimeSettings>('anime.settings.get').then(setS, (e: unknown) => setError(animeUiError(e)));
  useEffect(load, [animeDemoChosen.value]);

  async function patch(p: Partial<AnimeSettings> | { style: Partial<AnimeSettings['style']> }): Promise<void> {
    try {
      setS(await animeCall<AnimeSettings>('anime.settings.set', p));
    } catch {
      errorToast('Couldn’t save that');
    }
  }

  return (
    <Screen title="Anime" back testId="screen-settings-anime">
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
          <Section header="Audio" footer="Each show remembers Sub or Dub once you pick it there.">
            <SelectRow title="Start Shows On" value={s.audio} options={[{ value: 'sub', label: 'Sub' }, { value: 'dub', label: 'Dub' }]} onChange={(v) => void patch({ audio: v })} testId="anime-set-audio" />
          </Section>
          <Section header="Subtitles">
            <SwitchRow title="Subtitles" checked={s.subtitles} onChange={(v) => void patch({ subtitles: v })} testId="anime-set-subtitles" />
            <SelectRow title="Language" value={s.subLang} options={LANGS.some((l) => l.value === s.subLang) ? LANGS : [...LANGS, { value: s.subLang, label: s.subLang }]} onChange={(v) => void patch({ subLang: v })} testId="anime-set-sublang" />
            <SelectRow title="Size" value={s.style.size} options={SIZES} onChange={(v) => void patch({ style: { size: v } })} testId="anime-set-subsize" />
            <SelectRow title="Background" value={s.style.background} options={BACKS} onChange={(v) => void patch({ style: { background: v } })} testId="anime-set-subback" />
            <SelectRow title="Colour" value={s.style.color} options={COLORS.some((c) => c.value === s.style.color) ? COLORS : [...COLORS, { value: s.style.color, label: s.style.color }]} onChange={(v) => void patch({ style: { color: v } })} testId="anime-set-subcolor" />
            <div class="an-sub-sample" data-testid="anime-sub-sample">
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
            <SwitchRow title="Show 18+ Titles" subtitle="In Browse, from sources that list them" checked={s.adult} onChange={(v) => void patch({ adult: v })} testId="anime-set-adult" />
          </Section>
          <Section header="Sources" footer="Demo Sources: made-up shows and a pretend player, so the section can be tried without any site.">
            <Row title="Installed" value={String(sources.data?.length ?? '–')} />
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
