/**
 * Settings › Manhwa › Downloads: defaults and the clean-up of stored or restored values. Kept apart from the engine
 * (downloads.ts, in the lazy manga-host bundle) because backups (backup-extras.ts, in core.js) need it too.
 */
import type { MangaDownloadSettings } from './contract.ts';

export const DEFAULT_DOWNLOAD_SETTINGS: MangaDownloadSettings = { wifiOnly: true, autoNew: false, deleteAfterRead: 'off', keepLast: 3, badges: true };

/** The settings as stored (unknown or broken values fall back to `base`, the defaults unless given). */
export function cleanSettings(v: unknown, base: MangaDownloadSettings = DEFAULT_DOWNLOAD_SETTINGS): MangaDownloadSettings {
  const o: Record<string, unknown> = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const keep = typeof o.keepLast === 'number' && Number.isFinite(o.keepLast) ? o.keepLast : undefined;
  return {
    wifiOnly: typeof o.wifiOnly === 'boolean' ? o.wifiOnly : base.wifiOnly,
    autoNew: typeof o.autoNew === 'boolean' ? o.autoNew : base.autoNew,
    deleteAfterRead: o.deleteAfterRead === 'off' || o.deleteAfterRead === 'read' || o.deleteAfterRead === 'keep' ? o.deleteAfterRead : base.deleteAfterRead,
    keepLast: keep !== undefined ? Math.min(50, Math.max(1, Math.round(keep))) : base.keepLast,
    badges: typeof o.badges === 'boolean' ? o.badges : base.badges,
  };
}
