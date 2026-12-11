/**
 * The screen settings v2 keeps in localStorage that travel in backups (src/core/backup/ui-keys.ts): read for the core
 * and written back after a restore (backup-ui.ts). Kept free of UI imports so tests load it directly.
 */
import { ALL_BACKUP_UI_KEYS } from '../../core/backup/ui-keys.ts';

/** The mirrored settings: every listed key this phone has. */
export function readUiPrefs(storage: Pick<Storage, 'getItem'>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ALL_BACKUP_UI_KEYS) {
    const v = storage.getItem(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

/** A restore's settings written back: replace overwrites, merge only fills in what's missing. Returns the keys written. */
export function writeUiPrefs(storage: Pick<Storage, 'getItem' | 'setItem'>, ui: unknown, mode: unknown): string[] {
  const done: string[] = [];
  if (!ui || typeof ui !== 'object') return done;
  for (const [k, v] of Object.entries(ui as Record<string, unknown>)) {
    if (!ALL_BACKUP_UI_KEYS.includes(k) || typeof v !== 'string') continue;
    if (mode !== 'replace' && storage.getItem(k) !== null) continue;
    storage.setItem(k, v);
    done.push(k);
  }
  return done;
}
