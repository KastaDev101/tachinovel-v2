/**
 * No sharing anywhere in the app (owner's rule, 2026-12-09). v1 (vendor/v1, never edited) has share buttons on the
 * novel page, the reader's quote bar, Reading Insights, backups, cleanup rules and diagnostics, so:
 *  - the transport refuses every share method (sharedClient calls blockedShare first);
 *  - native action sheets lose their "Share…" entries (the picked index is mapped back to v1's list);
 *  - share controls are hidden as v1 draws them (hideShareControls, run from the v1 DOM hook).
 * The system text menu's Share item is removed natively (MainViewController.buildMenu).
 */

const BLOCKED = new Set(['native.share', 'native.shareImage', 'backup.share', 'diagnostics.shareReports']);
const SHARE_WORD = /^\s*share\b/i;

/** A rejected call for a share method, else null. */
export function blockedShare(method: string): Promise<never> | null {
  return shareBlocked(method) ? Promise.reject(new Error('Sharing is turned off in this app')) : null;
}

/** True for a share method the transport refuses (a control that would call it must stay hidden). */
export function shareBlocked(method: string): boolean {
  return BLOCKED.has(method);
}

interface SheetArgs {
  actions?: { title: string }[];
  [k: string]: unknown;
}

/**
 * native.actionSheet without Share entries: returns the args to send and a function mapping the native result
 * index back to the caller's list (null when nothing was removed).
 */
export function withoutShareActions(method: string, args: unknown): { args: unknown; mapIndex: (i: number) => number } | null {
  if (method !== 'native.actionSheet' || !args || typeof args !== 'object') return null;
  const a = args as SheetArgs;
  if (!Array.isArray(a.actions) || !a.actions.some((x) => SHARE_WORD.test(x.title))) return null;
  const keep: number[] = [];
  a.actions.forEach((x, i) => {
    if (!SHARE_WORD.test(x.title)) keep.push(i);
  });
  return { args: { ...a, actions: keep.map((i) => (a.actions as { title: string }[])[i]) }, mapIndex: (i) => (i >= 0 && i < keep.length ? (keep[i] as number) : -1) };
}

const HIDE = '[data-testid="share"],[data-testid="reader-quote-share"],[data-testid="diagnostics-share-crash-reports"]';

/** Hides every share control on screen (cheap: one query plus the buttons' own labels). */
export function hideShareControls(): void {
  for (const el of document.querySelectorAll<HTMLElement>(HIDE)) if (!el.hidden) el.hidden = true;
  for (const b of document.querySelectorAll<HTMLElement>('button:not([hidden]), [role="button"]:not([hidden])')) {
    const label = b.getAttribute('aria-label') ?? '';
    const text = b.textContent ?? '';
    if ((SHARE_WORD.test(label) || (text.length < 60 && SHARE_WORD.test(text))) && !/import/i.test(label)) b.hidden = true;
  }
}
