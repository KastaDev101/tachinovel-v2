/**
 * The How Often choices of every section's background update check (Settings › Library › Updates for Web Novels,
 * Settings › Manhwa / Anime › Update Checks): the core's steps (UPDATE_INTERVALS_H in
 * src/core/updates/section-updates.ts); 4 h is the shortest iOS is asked for. Also Web Novels' footer wording
 * (novel-updates.tsx), here so unit tests load it without the page's components.
 */
export const UPDATE_INTERVAL_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '4', label: 'Every 4 Hours' },
  { value: '6', label: 'Every 6 Hours' },
  { value: '12', label: 'Every 12 Hours' },
  { value: '24', label: 'Daily' },
  { value: '48', label: 'Every 2 Days' },
  { value: '168', label: 'Weekly' },
];

/** "every 6 hours" / "daily" for a footer sentence. */
export function intervalPhrase(hours: number): string {
  const label = UPDATE_INTERVAL_OPTIONS.find((o) => o.value === String(hours))?.label ?? `Every ${hours} Hours`;
  return label.toLowerCase();
}

const LAUNCH = 'Checked on launch when that is on, a few novels at a time.';

/** Web Novels' Updates footer: what runs when, as the settings say (null: the core has none, so launch only). */
export function novelUpdatesFooter(s: { enabled: boolean; intervalHours: number; wifiOnly: boolean } | null): string {
  if (!s) return `${LAUNCH} Pull down in the Library to check now.`;
  if (!s.enabled) return `${LAUNCH} Background checks are off: nothing is checked while the app is closed. Pull down in the Library to check now.`;
  return `${LAUNCH} While the app is closed, library novels are also checked ${intervalPhrase(s.intervalHours)} at most${s.wifiOnly ? ', on Wi-Fi only' : ''} (iOS picks the exact times), with one notification when new chapters turn up. Pull down in the Library to check now.`;
}
