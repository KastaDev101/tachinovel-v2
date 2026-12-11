/**
 * The Manhwa section's tab panes: Library · Browse · Downloads · History · More (owner, 2026-12-10: no Updates tab; new
 * chapters show in the Library as unread badges, its New Chapters filter and the tab's dot). Each is mounted the first
 * time it shows, then kept with its scroll and state.
 */
import type { VNode } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { mangaTab, swipePeek, type MangaTab } from '../shell/sections.ts';
import { loadMangaLibrary, refreshMangaBadge } from './data.ts';
import { MangaLibraryScreen } from './library.tsx';
import { MangaHistoryScreen } from './lists.tsx';
import { MangaBrowseScreen, mangaBrowseScript, MangaDownloadsTab, MangaMoreScreen, mangaMoreScript } from './more.tsx';
import './manga.css';

const PANES: { name: MangaTab; render: () => VNode }[] = [
  { name: 'library', render: () => <MangaLibraryScreen /> },
  { name: 'browse', render: () => <MangaBrowseScreen /> },
  { name: 'downloads', render: () => <MangaDownloadsTab /> },
  { name: 'history', render: () => <MangaHistoryScreen /> },
  { name: 'more', render: () => <MangaMoreScreen /> },
];

export function MangaSection({ active }: { active: boolean }): VNode {
  const tab = mangaTab.value;
  const mounted = useRef(new Set<MangaTab>());
  if (active) mounted.current.add(tab);
  // A tab swipe's neighbour (shell/tab-swipe.ts) mounts when the swipe starts.
  if (active) for (const id of swipePeek.value) if (PANES.some((p) => p.name === id)) mounted.current.add(id as MangaTab);
  useEffect(() => {
    void loadMangaLibrary().catch(() => undefined);
    void refreshMangaBadge();
  }, []);
  // Browse (ui-manga-browse.js) right away, the screens behind More (ui-manga-more.js) when the page is idle, once
  // Manhwa is open.
  useEffect(() => {
    if (!active) return;
    mangaBrowseScript.prefetch();
    mangaMoreScript.prefetch(1500);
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
