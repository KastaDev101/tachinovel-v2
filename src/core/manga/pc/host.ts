/**
 * The 'pc' source kind: a Suwayomi server on Kasta's PC (MPL-2.0, runs his Tachiyomi extensions), reached over
 * LAN/Tailscale through its GraphQL API. Planned for P3 (docs/manhwa-plan.md §1); this is the slot in the engine so
 * the kind exists end to end. Every call says plainly that it isn't built yet.
 */
import type { MangaSource, MangaSourceInfo } from '../contract.ts';

export interface PcSourceConfig {
  /** e.g. http://192.168.1.20:4567 */
  server: string;
  /** Suwayomi's source id. */
  sourceId: string;
  name: string;
}

export function createPcMangaSource(cfg: PcSourceConfig): MangaSource {
  const info: Omit<MangaSourceInfo, 'addedAt'> = {
    id: `pc.${cfg.sourceId}`,
    name: cfg.name,
    kind: 'pc',
    version: '0',
    languages: [],
    site: cfg.server,
    contentRating: 0,
    listings: [],
  };
  const notYet = (): Promise<never> => Promise.reject(Object.assign(new Error('PC sources (Suwayomi on your PC) are not built yet'), { code: 'NOT_IMPLEMENTED' }));
  return {
    info,
    listings: notYet,
    filters: notYet,
    getMangaList: notYet,
    search: notYet,
    getMangaDetails: notYet,
    getChapterList: notYet,
    getPageList: notYet,
  };
}
