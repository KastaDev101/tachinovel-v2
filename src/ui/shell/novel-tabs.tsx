/**
 * Web Novels' Downloads tab (owner, 2026-12-10: no Updates tab; every bar is Library · Browse · Downloads · History ·
 * More). It is v1's More › Downloads page, told it is a tab (tools/v1-tabs.ts reads these globals): a root screen with
 * no back button, its size re-read each time the tab shows.
 *
 * v1's tab names (nav.ts) still say 'updates' for this slot: v1 code typechecks against vendor/v1 unpatched, and no v1
 * screen other than the dropped Updates screen listens for it, so the shell shows Downloads there (NOVEL_DOWNLOADS_SLOT).
 */
import { createContext, type VNode } from 'preact';
import { useContext } from 'preact/hooks';
import { effect, signal } from '@preact/signals';
import { SettingsScreen } from '@v1/ui/screens/settings.tsx';
import { activeTab, type TabName } from '@v1/ui/state/nav.ts';
import { activeSection } from './sections.ts';
import { installNovelUpdates } from './novel-updates.tsx';

/** The v1 tab slot that shows Downloads. */
export const NOVEL_DOWNLOADS_SLOT: TabName = 'updates';

const InTab = createContext(false);
/** Counts the times the Downloads tab came on screen. */
const shown = signal(0);

// Globals read by v1 code patched in by tools/v1-tabs.ts.
declare global {
  var __TN_IN_TAB__: (() => boolean) | undefined;
  var __TN_NOVEL_DL_SHOWN__: (() => number) | undefined;
}

let installed = false;

export function installNovelTabs(): void {
  if (installed) return;
  installed = true;
  installNovelUpdates();
  // A hook: v1's page calls it on every render (always, so the hook order never changes).
  globalThis.__TN_IN_TAB__ = () => useContext(InTab);
  globalThis.__TN_NOVEL_DL_SHOWN__ = () => shown.value;
  effect(() => {
    if (activeSection.value === 'novels' && activeTab.value === NOVEL_DOWNLOADS_SLOT) shown.value = shown.peek() + 1;
  });
}

export function NovelDownloadsTab(): VNode {
  return (
    <InTab.Provider value={true}>
      <SettingsScreen page="downloads" />
    </InTab.Provider>
  );
}
