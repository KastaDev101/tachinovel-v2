/**
 * Manhwa › More (For You, Downloads, Manhwa Settings) and the screens behind it. For You (the finder: picks from what
 * you read) and Downloads (chapters saved on the phone) arrive with the manga engine; their screens say so.
 */
import type { VNode } from 'preact';
import { Row, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { popToRoot } from '@v1/ui/state/nav.ts';
import { openSection } from '../shell/sections.ts';
import { DemoNote } from './common.tsx';
import { demoChosen, mangaLibrary, setDemoSources } from './data.ts';
import { MODE_LABEL, mangaPrefs, setMangaPrefs } from './prefs.ts';

/** Back to the shell, on Manhwa › Browse. */
function toBrowse(): void {
  popToRoot();
  openSection('manhwa', 'browse');
}

function MRow(props: { id: string; title: string; icon: string; run: () => void }): VNode {
  return (
    <button type="button" class="mrow tap tap-row" onClick={props.run} data-testid={props.id}>
      <Icon name={props.icon} size={24} class="mrow-icon" />
      <span class="mrow-title">{props.title}</span>
      <Icon name="chevron.right" size={14} class="mrow-chevron" />
    </button>
  );
}

export function MangaMoreScreen(): VNode {
  return (
    <Screen title="More" large testId="screen-manga-more">
      <div class="mlist">
        <div class="mgroup">
          <MRow id="manga-more-foryou" title="For You" icon="star.fill" run={() => pushV2({ name: 'mangaForYou' })} />
          <MRow id="manga-more-downloads" title="Downloads" icon="arrow.down.circle" run={() => pushV2({ name: 'mangaDownloads' })} />
        </div>
        <div class="mgroup">
          <MRow id="manga-more-settings" title="Manhwa Settings" icon="gearshape" run={() => pushV2({ name: 'settingsManga' })} />
        </div>
      </div>
    </Screen>
  );
}

export function MangaForYouScreen(): VNode {
  return (
    <Screen title="For You" back testId="screen-manga-foryou">
      <EmptyState icon="star.fill" title="Picks Are Coming" message="For You will suggest series like the ones you read, from all your sources. It arrives with the manga engine." action={{ label: 'Browse Sources', onClick: toBrowse }} testId="manga-foryou-empty" />
    </Screen>
  );
}

export function MangaDownloadsScreen(): VNode {
  return (
    <Screen title="Downloads" back testId="screen-manga-downloads">
      <EmptyState icon="arrow.down.circle" title="No Downloads" message="Chapters saved for reading offline show up here. Downloading arrives with the manga engine." testId="manga-downloads-empty" />
    </Screen>
  );
}

/** Settings › Manhwa: reader defaults. */
export function MangaSettingsScreen(): VNode {
  const p = mangaPrefs.value;
  return (
    <Screen title="Manhwa" back testId="screen-settings-manga">
      <DemoNote />
      <div class="grouped">
        <Section header="Reader" footer="Each series' own way: a vertical strip for webtoons, right to left for manga. Changing the mode in the reader sets it for that series only.">
          <SelectRow
            title="Default Mode"
            value={p.mode}
            options={[{ value: 'auto', label: 'Series’ Own Way' }, ...(['webtoon', 'rtl', 'ltr', 'double'] as const).map((m) => ({ value: m, label: MODE_LABEL[m] }))]}
            onChange={(v) => setMangaPrefs({ mode: v })}
            testId="mangaset-mode"
          />
          <SwitchRow title="Gap Between Pages" subtitle="Webtoon mode" checked={p.gap} onChange={(v) => setMangaPrefs({ gap: v })} testId="mangaset-gap" />
          <SelectRow
            title="Tap Zones"
            value={p.tapZones}
            options={[
              { value: 'edges', label: 'Left & Right' },
              { value: 'lr', label: 'L-Shaped' },
              { value: 'off', label: 'Off (bars only)' },
            ]}
            onChange={(v) => setMangaPrefs({ tapZones: v })}
            testId="mangaset-tapzones"
          />
          <SelectRow
            title="Preload"
            value={String(p.preload) as '1' | '2' | '3' | '5' | '8'}
            options={(['1', '2', '3', '5', '8'] as const).map((n) => ({ value: n, label: `${n} ${n === '1' ? 'page' : 'pages'}` }))}
            onChange={(v) => setMangaPrefs({ preload: Number(v) })}
            testId="mangaset-preload"
          />
          <SwitchRow title="Keep Screen On" subtitle="While reading" checked={p.keepAwake} onChange={(v) => setMangaPrefs({ keepAwake: v })} testId="mangaset-keepawake" />
        </Section>
        {Object.keys(p.perSeries).length > 0 && (
          <Section footer="Series you set a mode for in the reader go back to the default above.">
            <Row title={`Reset ${Object.keys(p.perSeries).length} Series Modes`} tint onClick={() => setMangaPrefs({ perSeries: {} })} testId="mangaset-reset-modes" />
          </Section>
        )}
        <Section header="Library">
          <Row title="Categories" value={String(mangaLibrary.value?.categories.length ?? 0)} chevron onClick={() => pushV2({ name: 'mangaCategories' })} testId="mangaset-categories" />
        </Section>
        <Section header="Sources" footer="Demo Sources: three made-up sources with generated pages, for trying the reader. No site is contacted.">
          <Row title="Extensions" chevron onClick={toBrowse} testId="mangaset-extensions" />
          <SwitchRow title="Demo Sources" checked={demoChosen.value} onChange={setDemoSources} testId="mangaset-demo" />
        </Section>
      </div>
    </Screen>
  );
}
