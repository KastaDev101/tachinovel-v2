/**
 * Browse's mode (General · Romance · Manga · ERO, owner 2026-12-10), kept on this device and in backups: which
 * sources fill the discovery home, genres and search. General by default; source-groups.ts has the rules.
 */
import { signal } from '@preact/signals';
import { onBackupRestored } from '../shell/backup-restored.ts';
import { BROWSE_GROUPS, type BrowseGroup } from './source-groups.ts';

export const BROWSE_GROUP_KEY = 'tachinovel.v2.manga.browseGroup';

export function parseBrowseGroup(raw: string | null): BrowseGroup {
  return BROWSE_GROUPS.find((g) => g === raw) ?? 'general';
}

function read(): BrowseGroup {
  try {
    return parseBrowseGroup(localStorage.getItem(BROWSE_GROUP_KEY));
  } catch {
    return 'general';
  }
}

export const mangaBrowseGroup = signal<BrowseGroup>(read());
onBackupRestored(() => (mangaBrowseGroup.value = read()));

export function setMangaBrowseGroup(g: BrowseGroup): void {
  mangaBrowseGroup.value = g;
  try {
    localStorage.setItem(BROWSE_GROUP_KEY, g);
  } catch {
    // storage full: kept for this run
  }
}
