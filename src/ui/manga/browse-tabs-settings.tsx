/**
 * Settings › Manhwa › Browse Tabs (owner, 2026-12-12; the Manhwa side of Settings › ERO › Home Feed): one row per Browse
 * tab (General, Romance, Manga, and ERO while Show 18+ Titles is on) with the number of sources feeding it now; each
 * opens a screen listing every installed source with an iOS switch = "this source feeds this tab". A switch starts at
 * the source's default (its adapter's groups and 18+ flag), so nothing changes until one is flipped; a source can be
 * added to a tab it isn't in by default or taken out of one. Reset to Default puts the whole tab back.
 *
 * Kept by the core (manga.browseTabs.*, src/core/browse-tabs.ts: by source id, synced, in backups); browse-tabs.ts holds
 * the page's copy. Browse's home, genres and search for that tab use the result (source-groups.ts sourcesForBrowse).
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { toUiError } from '@v1/ui/bridge/client.ts';
import { Row, Section, Switch } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { errorToast } from '@v1/ui/state/toast.ts';
import { pushV2 } from '../shell/routes.tsx';
import { changedIn, mangaTabOverrides, resetBrowseTab, setBrowseTab } from './browse-tabs.ts';
import { DemoNote, NsfwMark, SourceBadge } from './common.tsx';
import { loadMangaSources, mangaDisabled, mangaEnabledSources, mangaSources } from './data.ts';
import { mangaPrefs } from './prefs.ts';
import { browseGroups, defaultBadge, GROUP_LABEL, inGroup, inGroupByDefault, sourcesForBrowse, visibleSources, type BrowseGroup } from './source-groups.ts';
import type { MangaSource } from './types.ts';

const TAB_LABEL: Record<BrowseGroup, string> = { general: 'General', romance: 'Romance', manga: 'Manga', ero: 'ERO 18+' };

/** "12 sources", "1 source", "None". */
export function sourceCount(n: number): string {
  return n === 0 ? 'None' : `${n} ${n === 1 ? 'source' : 'sources'}`;
}

/** The tabs to list: the ones Browse can offer with every installed source the owner can see (on or off in Sources). */
function tabsToList(all: readonly MangaSource[], adult: boolean): BrowseGroup[] {
  return browseGroups(visibleSources(all, new Set(), adult), mangaTabOverrides.value);
}

/** Settings › Manhwa › Browse Tabs: a row per tab, with how many sources that are on feed it. */
export function BrowseTabsSection(): VNode | null {
  const all = mangaSources.value;
  if (!all || all.length === 0) return null;
  const on = mangaEnabledSources.value ?? [];
  const o = mangaTabOverrides.value;
  return (
    <Section header="Browse Tabs" footer="Which sources fill each Browse tab: its home, genres and search. Each source starts where its adapter puts it.">
      {tabsToList(all, mangaPrefs.value.adult).map((tab) => (
        <Row key={tab} title={TAB_LABEL[tab]} value={sourceCount(sourcesForBrowse(on, tab, false, o).length)} chevron onClick={() => pushV2({ name: 'mangaBrowseTab', tab })} testId={`mangaset-tab-${tab}`} />
      ))}
    </Section>
  );
}

function TabSourceRow(props: { s: MangaSource; tab: BrowseGroup }): VNode {
  const { s, tab } = props;
  const o = mangaTabOverrides.value;
  const inTab = inGroup(s, tab, false, o);
  const byDefault = inGroupByDefault(s, tab);
  const searchOnly = !byDefault && inGroupByDefault(s, tab, true);
  const sub = [
    inTab === byDefault ? (searchOnly ? 'Default: searched only' : defaultBadge(s)) : inTab ? `${defaultBadge(s)} · Added` : `${defaultBadge(s)} · Removed`,
    mangaDisabled.value.has(s.id) ? 'Off in Sources' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const label = `${s.name} in ${GROUP_LABEL[tab]}`;
  const flip = (v: boolean): void => {
    setBrowseTab(tab, s.id, v).catch((err: unknown) => errorToast(toUiError(err).message || 'Couldn’t change the tab'));
  };
  return (
    <label class={`row row-switch mg-tab-src${inTab ? '' : ' is-off'}`} data-testid={`manga-tab-src-${s.id}`} data-on={inTab}>
      <SourceBadge name={s.name} icon={s.icon} size={32} />
      <span class="row-main">
        <span class="row-title">
          {s.name}
          {s.nsfw && <NsfwMark />}
        </span>
        <span class="row-subtitle">{sub}</span>
      </span>
      <Switch checked={inTab} onChange={flip} label={label} />
    </label>
  );
}

/** Settings › Manhwa › Browse Tabs › one tab. */
export function MangaBrowseTabScreen(props: { tab: BrowseGroup }): VNode {
  const { tab } = props;
  useEffect(() => {
    void loadMangaSources().catch(() => undefined);
  }, []);
  const all = mangaSources.value;
  const adult = mangaPrefs.value.adult;
  const o = mangaTabOverrides.value;
  const list = all ? visibleSources(all, new Set(), adult) : null;
  const feeding = sourcesForBrowse(mangaEnabledSources.value ?? [], tab, false, o).length;
  const changed = list ? changedIn(tab, list, o) : 0;
  const title = `${TAB_LABEL[tab]} Tab`;
  let body: VNode;
  if (tab === 'ero' && !adult)
    body = <EmptyState icon="lock.fill" title="18+ Titles Are Hidden" message="Turn on Show 18+ Titles in Settings › Manhwa to use the ERO tab." testId="manga-tab-adult-off" />;
  else if (!list) body = <div class="grouped" />;
  else if (list.length === 0) body = <EmptyState icon="book" title="No Sources Yet" message="Add a source in Settings › Manhwa › Sources." testId="manga-tab-none" />;
  else
    body = (
      <div class="grouped">
        <Section
          header={`${sourceCount(feeding)} in ${GROUP_LABEL[tab]}`}
          footer={`Switched on = the source fills the ${GROUP_LABEL[tab]} tab: its home, genres and search. A source that’s off in Settings › Manhwa › Sources stays out until it’s turned back on.`}
        >
          <div data-testid="manga-tab-sources" data-tab={tab}>
            {list.map((s) => (
              <TabSourceRow key={s.id} s={s} tab={tab} />
            ))}
          </div>
        </Section>
        {changed > 0 && (
          <Section footer={`${changed} ${changed === 1 ? 'source differs' : 'sources differ'} from where ${changed === 1 ? 'its adapter puts it' : 'their adapters put them'}.`}>
            <Row title="Reset to Default" tint onClick={() => void resetBrowseTab(tab).catch((err: unknown) => errorToast(toUiError(err).message || 'Couldn’t reset the tab'))} testId="manga-tab-reset" />
          </Section>
        )}
      </div>
    );
  return (
    <Screen title={title} back="Manhwa" testId="screen-manga-browse-tab">
      <DemoNote />
      {body}
    </Screen>
  );
}
