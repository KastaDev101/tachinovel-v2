/**
 * The two pieces of v1's Browse that Web Novels › Browse (browse.tsx) still uses but v1 doesn't export: the first-run
 * "Get Started" card and the Languages sheet. tools/v1-novel-browse.ts sets this global when v1's browse.tsx runs
 * (browse.tsx imports from that module, so it always has). Without it (a v1 build) they are simply left out.
 */
import type { ComponentType } from 'preact';

export interface NovelBrowseV1 {
  GetStartedCard: ComponentType<{ onOpenExtensions: () => void; onDismiss: () => void }>;
  LanguageSheet: ComponentType<{ open: boolean; onClose: () => void }>;
}

declare global {
  var __TN_NOVEL_BROWSE__: NovelBrowseV1 | undefined;
}

export function v1Browse(): NovelBrowseV1 | undefined {
  return globalThis.__TN_NOVEL_BROWSE__;
}

/** v1's key, so a card dismissed before the redesign stays dismissed. */
const GET_STARTED_KEY = 'tachinovel.browse.getStarted.dismissed';

export function getStartedDismissed(): boolean {
  try {
    return localStorage.getItem(GET_STARTED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissGetStarted(): void {
  try {
    localStorage.setItem(GET_STARTED_KEY, '1');
  } catch {
    // Not persisted: the card comes back next launch, nothing else changes.
  }
}
