/**
 * The page's "a backup was restored" signal (src/ui/native/backup-ui.ts sends it after the core restored the Manhwa /
 * Anime / ERO block and the screen settings were written back to localStorage). Modules that keep a setting or a list
 * in memory re-read it here, so an open screen shows the restored state and never saves its old copy over it.
 * Stateless (a window event), so each lazy script can carry its own copy.
 */
export const BACKUP_RESTORED_EVENT = 'tn-backup-restored';

export function announceBackupRestored(keys: readonly string[]): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(BACKUP_RESTORED_EVENT, { detail: { keys: [...keys] } }));
}

/** Runs `fn` after each restore (no-op outside a page, e.g. unit tests in Node). Returns the unsubscribe. */
export function onBackupRestored(fn: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => undefined;
  const h = (): void => fn();
  window.addEventListener(BACKUP_RESTORED_EVENT, h);
  return () => window.removeEventListener(BACKUP_RESTORED_EVENT, h);
}
