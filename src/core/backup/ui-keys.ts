/**
 * Settings the v2 screens keep in the web view's localStorage that travel with backups (backup-ui.ts mirrors them to
 * the core; sections.ts files them under their section, so ERO's stay out when "Include ERO in Backups" is off).
 * Never queues, logs, positions, demo switches or search history.
 */
export const BACKUP_UI_KEYS = {
  manga: ['tachinovel.v2.manga.prefs', 'tachinovel.v2.manga.libraryView', 'tachinovel.v2.manga.reader', 'tachinovel.v2.manga.browseGroup'],
  anime: ['tachinovel.v2.anime.libraryList'],
  ero: ['tachinovel.v2.galleryFilters', 'tachinovel.v2.feedMuted', 'tachinovel.v2.downloadWifiOnly'],
} as const;

export const ALL_BACKUP_UI_KEYS: readonly string[] = [...BACKUP_UI_KEYS.manga, ...BACKUP_UI_KEYS.anime, ...BACKUP_UI_KEYS.ero];
