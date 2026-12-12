/**
 * Manhwa › More › For You, and Settings › Manhwa (reader defaults, library categories, downloads, the sources). In
 * ui-manga-more.js (tools/ui-chunk.ts): loaded the first time one of them opens, or when the page is idle after
 * Manhwa opens (more.tsx).
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { Row, Section, SelectRow, SwitchRow } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { popToRoot } from '@v1/ui/state/nav.ts';
import { openSection } from '../shell/sections.ts';
import { DemoNote } from './common.tsx';
import { demoChosen, loadMangaLibrary, loadMangaSources, mangaLibrary, setDemoSources } from './data.ts';
import { MangaSourcesSection } from './sources-settings.tsx';
import { BrowseTabsSection } from './browse-tabs-settings.tsx';
import { MODE_LABEL, mangaPrefs, setMangaPrefs } from './prefs.ts';
import { readerStore, resetSeriesSettings } from './reader-prefs.ts';
import { MangaDownloadSettings } from './downloads-screen.tsx';
import { UpdateChecksSection } from '../shell/update-checks.tsx';

/** Back to the shell, on Manhwa › Browse. */
function toBrowse(): void {
  popToRoot();
  openSection('manhwa', 'browse');
}

export function MangaForYouScreen(): VNode {
  return (
    <Screen title="For You" back testId="screen-manga-foryou">
      <EmptyState icon="star.fill" title="Picks Live in Browse" message="Recommended for You is at the top of Browse (General sources). It follows a set taste list: action fantasy, regression and leveling, academy and dark thrillers first; villainess and pure romance stories never show." action={{ label: 'Open Browse', onClick: toBrowse }} testId="manga-foryou-empty" />
    </Screen>
  );
}

/** Settings › Manhwa: reader defaults, library categories, and the sources (the only place they are managed). */
export function MangaSettingsScreen(): VNode {
  const p = mangaPrefs.value;
  useEffect(() => {
    void loadMangaSources().catch(() => undefined);
    // Library › Categories shows the real count even when the Library tab was never opened this run.
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
  }, [demoChosen.value]);
  return (
    <Screen title="Manhwa" back="Settings" testId="screen-settings-manga">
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
              { value: 'kindle', label: 'Kindle-ish' },
              { value: 'edge', label: 'Edge' },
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
        {Object.keys(readerStore.value.series).length > 0 && (
          <Section footer="Series with their own reader settings (scale, crop, background…) go back to All Series.">
            <Row title={`Reset ${Object.keys(readerStore.value.series).length} Series Reader Settings`} tint onClick={() => resetSeriesSettings()} testId="mangaset-reset-reader" />
          </Section>
        )}
        <Section header="Content">
          <SwitchRow title="Show 18+ Titles" subtitle="Off: 18+ sources and titles are left out of Browse, search, genres, Also On and Migrate" checked={p.adult} onChange={(v) => setMangaPrefs({ adult: v })} testId="mangaset-adult" />
        </Section>
        <Section header="Library">
          <Row title="Categories" value={String(mangaLibrary.value?.categories.length ?? 0)} chevron onClick={() => pushV2({ name: 'mangaCategories' })} testId="mangaset-categories" />
        </Section>
        <UpdateChecksSection section="manga" testPrefix="mangaset" categories={(mangaLibrary.value?.categories ?? []).map((c) => ({ id: c.id, name: c.name }))} />
        <MangaDownloadSettings />
        <BrowseTabsSection />
        <MangaSourcesSection />
        <Section header="Demo" footer="Demo Sources: three made-up sources with generated pages, for trying the reader. No site is contacted.">
          <SwitchRow title="Demo Sources" checked={demoChosen.value} onChange={setDemoSources} testId="mangaset-demo" />
        </Section>
      </div>
    </Screen>
  );
}
