/** The Manhwa section's tab panes (each mounted the first time it shows, then kept with its scroll and state). */
import type { VNode } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { mangaTab, type MangaTab } from '../shell/sections.ts';
import { loadMangaLibrary, refreshMangaBadge } from './data.ts';
import { MangaBrowseScreen } from './discover.tsx';
import { MangaLibraryScreen } from './library.tsx';
import { MangaHistoryScreen, MangaUpdatesScreen } from './lists.tsx';
import { MangaMoreScreen, mangaMoreScript } from './more.tsx';
import './manga.css';

const PANES: { name: MangaTab; render: () => VNode }[] = [
  { name: 'library', render: () => <MangaLibraryScreen /> },
  { name: 'updates', render: () => <MangaUpdatesScreen /> },
  { name: 'browse', render: () => <MangaBrowseScreen /> },
  { name: 'history', render: () => <MangaHistoryScreen /> },
  { name: 'more', render: () => <MangaMoreScreen /> },
];

export function MangaSection({ active }: { active: boolean }): VNode {
  const tab = mangaTab.value;
  const mounted = useRef(new Set<MangaTab>());
  if (active) mounted.current.add(tab);
  useEffect(() => {
    void loadMangaLibrary().catch(() => undefined);
    void refreshMangaBadge();
  }, []);
  // The screens behind More (ui-manga-more.js): fetched when the page is idle once Manhwa is open.
  useEffect(() => {
    if (active) mangaMoreScript.prefetch(1500);
  }, [active]);
  return (
    <>
      {PANES.filter((p) => mounted.current.has(p.name)).map((p) => (
        <div class={`tab-pane${active && p.name === tab ? ' is-active' : ''}`} key={p.name} inert={!active || p.name !== tab} data-tab={`manga-${p.name}`}>
          {p.render()}
        </div>
      ))}
    </>
  );
}
