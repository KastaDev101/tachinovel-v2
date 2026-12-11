/**
 * The Anime section (owner, 2026-12-10): its own bottom bar, Library · Browse · Downloads · History · More. No
 * Updates tab: new episodes of followed shows show as a row at the top of Library (and as the Library tab's badge).
 * Browse is a discovery home (no source lists); sources are managed in Settings › Anime. This file stays in the main
 * bundle (the bar and the panes); each pane's screen comes from the lazy Anime script (lazy.tsx → entry.ts), so the
 * main page stays in its budget.
 */
import type { VNode } from 'preact';
import { useRef } from 'preact/hooks';
import { animeTab, selectAnimeTab, type AnimeTab } from '../shell/sections.ts';
import { AnimeLazy, animeUpdatesBadge } from './lazy.tsx';

export const ANIME_TABS: { name: AnimeTab; label: string; icon: string }[] = [
  { name: 'library', label: 'Library', icon: 'books.vertical.fill' },
  { name: 'browse', label: 'Browse', icon: 'safari' },
  { name: 'downloads', label: 'Downloads', icon: 'arrow.down.circle' },
  { name: 'history', label: 'History', icon: 'clock.fill' },
  { name: 'more', label: 'More', icon: 'ellipsis.circle.fill' },
];

export function animeBarTabs(): { id: string; label: string; icon: string; active: boolean; testId: string; onClick: () => void; badge?: number }[] {
  const tab = animeTab.value;
  const badge = animeUpdatesBadge.value;
  return ANIME_TABS.map((t) => ({ id: t.name, label: t.label, icon: t.icon, active: t.name === tab, testId: `anime-tab-${t.name}`, onClick: () => selectAnimeTab(t.name), ...(t.name === 'library' && badge > 0 ? { badge } : {}) }));
}

const PANES: { name: AnimeTab; render: () => VNode }[] = [
  { name: 'library', render: () => <AnimeLazy name="AnimeLibraryScreen" props={{}} /> },
  { name: 'browse', render: () => <AnimeLazy name="AnimeBrowseScreen" props={{}} /> },
  { name: 'downloads', render: () => <AnimeLazy name="AnimeDownloadsScreen" props={{}} /> },
  { name: 'history', render: () => <AnimeLazy name="AnimeHistoryScreen" props={{}} /> },
  { name: 'more', render: () => <AnimeLazy name="AnimeMoreScreen" props={{}} /> },
];

export function AnimeSection({ active }: { active: boolean }): VNode {
  const tab = animeTab.value;
  const mounted = useRef(new Set<AnimeTab>());
  if (active) mounted.current.add(tab);
  return (
    <>
      {PANES.filter((p) => mounted.current.has(p.name)).map((p) => (
        <div class={`tab-pane${active && p.name === tab ? ' is-active' : ''}`} key={p.name} inert={!active || p.name !== tab} data-tab={`anime-${p.name}`}>
          {p.render()}
        </div>
      ))}
    </>
  );
}
