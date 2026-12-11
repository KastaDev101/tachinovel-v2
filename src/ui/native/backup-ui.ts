/**
 * Backups beyond novels (personal flavor): the "Include ERO in Backups" switch on v1's Backup & Restore page (patched
 * in by tools/v1-backup.ts, reading `globalThis.__TN_BACKUP__`), and the screen settings v2 keeps in localStorage
 * (src/core/backup/ui-keys.ts), which the core can't read: they are mirrored to it at launch and right before each
 * Create Backup (and whenever the app goes to the background, so the daily automatic backup carries current values),
 * and written back when a restore brings them (event `v2.backupRestored`; merge keeps the ones this phone already has).
 * After a restore the page announces it (shell/backup-restored.ts): the Manhwa / Anime modules re-read their settings and
 * reload their library, so open screens show the restored state (and never save their old copy over it).
 */
import { signal } from '@preact/signals';
import { readUiPrefs, writeUiPrefs } from './backup-prefs.ts';
import { announceBackupRestored } from '../shell/backup-restored.ts';
import { applyRestoredSmoothMotion, smoothMotion } from './smooth-motion.ts';
import { VIDEO_FIT_CHANGED, VIDEO_FIT_KEY } from './video-fit.ts';
import type { TachimangaSummary } from '../../core/manga/contract.ts';
import { errorText, toUiError } from '@v1/ui/bridge/client.ts';
import { plural } from '@v1/ui/lib/format.ts';
import { errorToast, showToast } from '@v1/ui/state/toast.ts';
import { observeCalls, sharedClient } from '../capacitor-client.ts';

interface BackupGlobal {
  ero: ReturnType<typeof signal<boolean>>;
  setEro(on: boolean): void;
  /** Manhwa › More › Import from Tachimanga (kept here, in the main script: ui-manga.js is at its size budget). True = imported. */
  importTachimanga(): Promise<boolean>;
}

declare global {
  /** Read by v1's Backup & Restore page, patched at build time (tools/v1-backup.ts). */
  var __TN_BACKUP__: BackupGlobal | undefined;
}

type Call = (method: string, args?: unknown, opts?: { timeoutMs?: number }) => Promise<unknown>;

/** The import summary: counts, then the series kept as "Source missing" (titles on the screen only, never logged). */
export function importSummary(r: TachimangaSummary): string {
  const missing = r.unmatchedTitles.slice(0, 40).join('\n') + (r.unmatched > 40 ? `\n…and ${r.unmatched - 40} more` : '');
  return (
    `${plural(r.imported, 'series', 'series')}: ${r.matched} matched to a source, ${r.unmatched} not matched. ${plural(r.chaptersRead, 'read chapter')}, ${plural(r.history, 'history entry', 'history entries')}.` +
    (r.unmatched ? `\n\nKept as “Source missing” (in the Manhwa Library, tap one to find it in another source):\n${missing}` : '')
  );
}

let importing = false;

async function importTachimanga(call: Call): Promise<boolean> {
  if (importing) return false;
  importing = true;
  showToast('Pick your Tachimanga backup (.tmb)');
  try {
    // no time limit: reading a big backup in the core (no JIT) takes several seconds
    const r = (await call('manga.import.tachimanga', undefined, { timeoutMs: 600_000 })) as TachimangaSummary;
    void call('native.alert', { title: 'Imported from Tachimanga', message: importSummary(r), actions: [{ title: 'OK' }] }).catch(() => undefined);
    // Started from Settings › Backup & Restore too: an open Manhwa Library reloads (data.ts listens) without a pull.
    announceBackupRestored([]);
    return true;
  } catch (err) {
    const ui = toUiError(err);
    // a cancelled pick says nothing
    if (ui.code !== 'NOT_FOUND' || !/No file/.test(ui.message ?? '')) errorToast(`Couldn’t import: ${errorText(ui)}`);
    return false;
  } finally {
    importing = false;
  }
}

export function installBackupUi(): void {
  const client = sharedClient() as unknown as { call: Call; on: (event: string, fn: (p: unknown) => void) => () => void };
  const ero = signal(true);
  const mirror = (): void => {
    // Smooth Motion lives natively: its page copy is refreshed once (smooth-motion.ts keeps it current after that).
    void smoothMotion();
    try {
      void client.call('backup.v2Prefs', { ui: readUiPrefs(localStorage) }).catch(() => undefined);
    } catch {
      // no storage: nothing to mirror
    }
  };
  void client
    .call('backup.v2Prefs', {})
    .then((r) => {
      ero.value = (r as { ero?: boolean } | null)?.ero !== false;
    })
    .catch(() => undefined);
  mirror();
  observeCalls((method) => {
    if (method === 'backup.create') mirror();
  });
  // The automatic backup is written by the core without the page: keep its copy current when the app leaves the screen.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') mirror();
  });
  client.on('v2.backupRestored', (p) => {
    const r = (typeof p === 'string' ? JSON.parse(p) : p) as { mode?: unknown; ui?: unknown } | null;
    let keys: string[] = [];
    try {
      keys = writeUiPrefs(localStorage, r?.ui, r?.mode);
    } catch {
      // storage unavailable
    }
    // Open screens re-read their settings and data (manga/prefs.ts, reader-prefs.ts, browse-group.ts, data.ts, ...).
    if (keys.includes('tachinovel.v2.smoothMotion')) void applyRestoredSmoothMotion();
    if (keys.includes(VIDEO_FIT_KEY)) window.dispatchEvent(new Event(VIDEO_FIT_CHANGED));
    announceBackupRestored(keys);
  });
  globalThis.__TN_BACKUP__ = {
    ero,
    importTachimanga: () => importTachimanga(client.call.bind(client)),
    setEro(on) {
      ero.value = on;
      void client.call('backup.v2Prefs', { ero: on }).catch(() => (ero.value = !on));
    },
  };
}
