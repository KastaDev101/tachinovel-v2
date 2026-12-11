/**
 * New chapters in the Libraries (owner, 2026-12-10: no Updates tab in any section). Found chapters show as the covers'
 * unread badges, a "New Chapters" library filter, and a dot on the Library tab while chapters were found since the
 * Library was last on screen (the QA fix's "found since last open" rule: src/ui/manga/updates-badge.ts and
 * src/ui/anime/updates-badge.ts for Manhwa and Anime, `newSince` here for Web Novels).
 *
 * Web Novels' Library is v1's screen: tools/v1.ts patches in the filter (`globalThis.__TN_NOVEL_NEW__`, set up by
 * `installNovelNewChapters`). Manhwa and Anime keep their own state in their lazy scripts (manga/data.ts, anime/data.ts).
 * A tapped update notification asks a Library for its filter through `requestNewFilter` (src/ui/native/launch-actions.ts).
 */
import { effect, signal, untracked } from '@preact/signals';
import { novelKeyString, type UpdateEntry } from '@v1/shared/contracts/domain.ts';
import { bridge } from '@v1/ui/bridge/client.ts';
import { activeTab, stack } from '@v1/ui/state/nav.ts';
import { booted, updatesBadge } from '@v1/ui/state/store.ts';
import { freshKeys, newSince, readNewOnly, writeNewOnly, type NewSection } from './new-chapters-rule.ts';
import { activeSection } from './sections.ts';
import { onBackupRestored } from './backup-restored.ts';

export { freshKeys, NEW_WINDOW_MS, newSince, type NewSection } from './new-chapters-rule.ts';

/** A notification tap: that section's Library turns its New Chapters filter on (each request once, by `n`). */
export const newFilterRequest = signal<{ section: NewSection; n: number } | null>(null);

export function requestNewFilter(section: NewSection): void {
  newFilterRequest.value = { section, n: (newFilterRequest.peek()?.n ?? 0) + 1 };
}

/** Only the tabs root is on screen (nothing pushed over the Library). */
export function rootShowing(): boolean {
  return stack.value.length <= 1;
}

// ---- Web Novels ----

const NOVEL_SEEN_KEY = 'tachinovel.v2.novels.librarySeen';

/** The Library tab's dot. */
export const novelLibraryDot = signal(false);
/** Library keys ("pluginId:path") with new chapters, for the filter. */
const novelFresh = signal<ReadonlySet<string>>(new Set());
/**
 * The filter is on. Kept on this device like Manhwa's Library filters (its libraryView keeps "new"), so a relaunch shows
 * the Library as it was left (found by the whole-app crawler's persistence check, docs/qa/2026-12-11/BUTTONS.md).
 */
export const novelNewOnly = signal(readNewOnly(localStorage));

function seenAt(key: string): number {
  try {
    return Number(localStorage.getItem(key)) || 0;
  } catch {
    return 0;
  }
}

function markSeen(key: string): void {
  try {
    localStorage.setItem(key, String(Date.now()));
  } catch {
    // kept for this run
  }
}

let loading: Promise<void> | null = null;

export function refreshNovelNew(): Promise<void> {
  loading ??= (async () => {
    try {
      const list = await bridge().call('updates.list', { limit: 200 });
      const unread = (u: UpdateEntry): boolean => !u.read;
      novelFresh.value = freshKeys(list, { key: novelKeyString, foundAt: (u) => u.foundAt, unread, now: Date.now() });
      novelLibraryDot.value = newSince(list, seenAt(NOVEL_SEEN_KEY), { foundAt: (u) => u.foundAt, unread });
    } catch {
      // keep the last state
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// Globals read by v1 code patched in by tools/v1-tabs.ts.
declare global {
  var __TN_NOVEL_NEW__: { filter(): ReadonlySet<string> | null; on(): boolean; toggle(): void } | undefined;
}

let installed = false;

/** Once at shell start: the filter hook for v1's Library, the dot, and the notification request. */
export function installNovelNewChapters(): void {
  if (installed) return;
  installed = true;
  globalThis.__TN_NOVEL_NEW__ = {
    // Read during the Library's render: the signals subscribe it.
    filter: () => (novelNewOnly.value ? novelFresh.value : null),
    on: () => novelNewOnly.value,
    toggle: () => {
      novelNewOnly.value = !novelNewOnly.peek();
    },
  };
  // v1 refreshes its updates count after every check (pull to refresh, on open, background): follow it.
  effect(() => {
    void updatesBadge.value;
    if (booted.value) void refreshNovelNew();
  });
  // The Library on screen: its filter's list is fresh, and what was found so far is seen (the dot goes until the next find).
  let wasShowing = false;
  effect(() => {
    const showing = booted.value && activeSection.value === 'novels' && activeTab.value === 'library' && rootShowing();
    if (showing && !wasShowing) void untracked(refreshNovelNew);
    wasShowing = showing;
    if (showing && novelLibraryDot.value) {
      markSeen(NOVEL_SEEN_KEY);
      novelLibraryDot.value = false;
    }
  });
  effect(() => {
    const r = newFilterRequest.value;
    if (r?.section === 'novels') novelNewOnly.value = true;
  });
  // A restore wrote the backup's copy back: show it.
  onBackupRestored(() => (novelNewOnly.value = readNewOnly(localStorage)));
  effect(() => writeNewOnly(localStorage, novelNewOnly.value));
}
