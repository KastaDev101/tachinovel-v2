/**
 * Build-time patch, personal flavor only: Settings › Backup & Restore gets "Include ERO in Backups" (on by default)
 * under Create Backup / Restore, and "Import from Tachimanga…" (QA 2026-12-11: people switching from Tachimanga look here).
 * Both read `globalThis.__TN_BACKUP__` (src/ui/native/backup-ui.ts); the Manhwa, Anime
 * and ERO parts themselves are added by the core (src/core/backup/sections.ts). Must match exactly once (tools/v1.ts).
 */
import type { Patch } from './v1.ts';

const ANCHOR = `<Row title={busy === 'files' ? 'Reading Backup…' : 'Restore from Files…'} tint disabled={busy !== null} onClick={() => void restore()} testId="backup-restore-files" />
        </Section>`;

export function backupPatches(): Patch[] {
  const row = `{globalThis.__TN_BACKUP__ ? (
          <Section footer="Backups also hold Manhwa and Anime: library, categories, progress, history and settings. ERO adds saved posts, follows, hidden people and genres, view history and gallery settings. Downloaded files are never in backups.">
            <SwitchRow title="Include ERO in Backups" checked={globalThis.__TN_BACKUP__.ero.value} onChange={(v) => globalThis.__TN_BACKUP__?.setEro(v)} testId="backup-include-ero" />
          </Section>
        ) : null}
        {globalThis.__TN_BACKUP__ ? (
          <Section footer="Brings a Tachimanga backup (.tmb) into Manhwa: series, categories, read chapters and history. Also in Manhwa › More.">
            <Row title="Import from Tachimanga…" tint onClick={() => void globalThis.__TN_BACKUP__?.importTachimanga()} testId="backup-import-tachimanga" />
          </Section>
        ) : null}`;
  return [
    {
      file: 'ui/screens/settings.tsx',
      find: new RegExp(ANCHOR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      replace: `${ANCHOR}\n        ${row}`.replaceAll('$', '$$$$'),
      why: 'Backup & Restore: Include ERO in Backups (Manhwa / Anime / ERO in backups)',
    },
  ];
}
