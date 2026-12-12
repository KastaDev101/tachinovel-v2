/**
 * Manhwa's Sources, like ERO › Home's (owner, 2026-12-12): Browse has a "Sources" row of cards (the picked tab's
 * sources) whose header opens this list of every source that's on; a card or a row opens that source on its own
 * (source.tsx: its Popular / Latest lists, search and genre filters). The badge says which Browse tabs it feeds now
 * (Settings › Manhwa › Browse Tabs included). Shared pieces: src/ui/discover/sources.tsx.
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { Row } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { SourcesList, SourcesRow, type SourceItem } from '../discover/sources.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { mangaTabOverrides } from './browse-tabs.ts';
import { DemoNote, SourceBadge } from './common.tsx';
import { loadMangaSources, mangaEnabledSources, mangaSources } from './data.ts';
import { tabsBadge, type TabOverrides } from './source-groups.ts';
import type { MangaSource } from './types.ts';

type Item = SourceItem & { icon?: string | undefined };

/** A source as a Sources card / row: its Browse tabs as the badge ('mixed' ones only reach General search). */
export function sourceItem(s: MangaSource, o: TabOverrides): Item {
  const badge = tabsBadge(s, o) || 'Search only';
  return { id: s.id, name: s.name, icon: s.icon, badge };
}

const art = (s: Item, size: number): VNode => <SourceBadge name={s.name} icon={s.icon} size={size} />;
const open = (s: Item): void => pushV2({ name: 'mangaSource', sourceId: s.id });

/** The Sources row on Browse: the picked tab's sources, See All = every source that's on. */
export function MangaSourcesRow(props: { title: string; sources: readonly MangaSource[] }): VNode | null {
  const o = mangaTabOverrides.value;
  return <SourcesRow title={props.title} sources={props.sources.map((s) => sourceItem(s, o))} art={art} onOpen={open} onMore={() => pushV2({ name: 'mangaSources' })} testId="manga-row-sources" />;
}

/** Manhwa › Browse › Sources › See All. */
export function MangaSourcesScreen(): VNode {
  useEffect(() => {
    if (!mangaSources.peek()) void loadMangaSources().catch(() => undefined);
  }, []);
  const list = mangaEnabledSources.value;
  const o = mangaTabOverrides.value;
  return (
    <Screen title="Sources" back testId="screen-manga-sources">
      <DemoNote />
      {list === null ? null : (
        <SourcesList
          sources={list.map((s) => sourceItem(s, o))}
          art={art}
          onOpen={open}
          testId="manga-sources-list"
          empty={<EmptyState icon="book" title="No Sources On" message="Turn a source on, or add one, in Settings › Manhwa." action={{ label: 'Open Manhwa Settings', onClick: () => pushV2({ name: 'settingsManga' }) }} testId="manga-sources-empty" />}
          after={<Row title="Manage Sources…" tint onClick={() => pushV2({ name: 'settingsManga' })} testId="manga-sources-manage" />}
          footer="Tap a source to browse just that source. Sources that are off, adding and removing sources, and which sources feed which Browse tab are in Settings › Manhwa."
        />
      )}
    </Screen>
  );
}
