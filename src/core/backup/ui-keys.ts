/**
 * Settings the v2 screens keep in the web view's localStorage that travel with backups (backup-ui.ts mirrors them to
 * the core; sections.ts files them under their section, so ERO's stay out when "Include ERO in Backups" is off).
 * `app`: app-wide settings (always in backups): Settings › General › Swipe Between Tabs, Full-Screen Videos (every
 * player), the chapter / episode count filters, Smooth Motion (native; smooth-motion.ts keeps this copy), and Web Novels'
 * chapter list order and filters per novel (shell/novel-chapter-view.ts) and its Library's New Chapters filter.
 * Also self-healing's state (src/ui/heal): sources it hid, its Fixed for You notes with their Undo, and the series
 * the owner moved back (never moved again on their own), so a restored phone doesn't redo or lose any of it.
 * Never queues, logs, positions, demo switches or search history (tests/backup-sections.test.ts checks every key).
 */
export const BACKUP_UI_KEYS = {
  manga: ['tachinovel.v2.manga.prefs', 'tachinovel.v2.manga.libraryView', 'tachinovel.v2.manga.reader', 'tachinovel.v2.manga.browseGroup'],
  anime: ['tachinovel.v2.anime.libraryList', 'tachinovel.v2.anime.lastList', 'tachinovel.v2.anime.libraryView'],
  ero: ['tachinovel.v2.galleryFilters', 'tachinovel.v2.feedMuted', 'tachinovel.v2.downloadWifiOnly'],
  app: ['tachinovel.v2.tabSwipe', 'tachinovel.v2.videoFit', 'tachinovel.v2.countFilters', 'tachinovel.v2.smoothMotion', 'tachinovel.v2.novels.chapterView', 'tachinovel.v2.novels.newOnly', 'tachinovel.v2.heal'],
} as const;

export const ALL_BACKUP_UI_KEYS: readonly string[] = [...BACKUP_UI_KEYS.manga, ...BACKUP_UI_KEYS.anime, ...BACKUP_UI_KEYS.ero, ...BACKUP_UI_KEYS.app];
