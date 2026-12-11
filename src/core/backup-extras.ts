/**
 * What v2 adds to v1's backup files (vendor/v1/src/script/services/backup.ts writes and reads them unchanged): a `v2`
 * block: the per-source on/off switches of the Anime and Manhwa sections (source-switches.ts), the Manhwa download
 * settings, and `data`: the Manhwa / Anime / ERO sections themselves (backup/sections.ts). v1's reader
 * ignores keys it doesn't know, so these files still restore on any build; a file without the block restores as
 * before. core.ts wraps backup.create (adds the block), backup.preview and backup.restore (applies it).
 *
 * Restore: `replace` makes the backup's lists the state; `merge` turns off what either side had off.
 */
import { cleanIds } from './source-switches.ts';
import type { MangaDownloadSettings } from './manga/contract.ts';
import { cleanSettings } from './manga/download-settings.ts';
import type { BackupData } from './backup/sections.ts';

export interface BackupExtras {
  schemaVersion: 1;
  sourcesOff: { anime: string[]; manga: string[] };
  /** Settings › Manhwa › Downloads (the saved chapters and the queue are never in backups). Older files: absent. */
  mangaDownloads?: MangaDownloadSettings;
  /**
   * The Manhwa, Anime and (unless left out) ERO sections' state files (backup/sections.ts, applied by the lazy
   * manga-host bundle). Older files: absent. Older builds ignore it.
   */
  data?: BackupData;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The backup file's text with the v2 block added (or replaced). Text that isn't a JSON object is returned as is. */
export function withExtras(text: string, extras: BackupExtras): string {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return text;
  }
  if (!isObj(raw)) return text;
  return JSON.stringify({ ...raw, v2: extras });
}

/** The v2 block of a backup file, or null (an older file, or not a backup). */
export function readExtras(text: string | null | undefined): BackupExtras | null {
  if (!text) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  const v2 = isObj(raw) ? raw['v2'] : undefined;
  if (!isObj(v2) || v2['schemaVersion'] !== 1) return null;
  const off = isObj(v2['sourcesOff']) ? v2['sourcesOff'] : {};
  const dl = v2['mangaDownloads'];
  const data = v2['data'];
  return {
    schemaVersion: 1,
    sourcesOff: { anime: cleanIds(off['anime']), manga: cleanIds(off['manga']) },
    ...(isObj(dl) ? { mangaDownloads: cleanSettings(dl) } : {}),
    ...(isObj(data) && data['schemaVersion'] === 1 ? { data: data as unknown as BackupData } : {}),
  };
}

/** The list after a restore. */
export function restoredList(current: readonly string[], backup: readonly string[], mode: 'merge' | 'replace'): string[] {
  return cleanIds(mode === 'replace' ? backup : [...current, ...backup]);
}
