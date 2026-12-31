/**
 * Every localStorage key the v2 screens use (`tachinovel.v2.*` in src/) is either carried by backups
 * (src/core/backup/ui-keys.ts) or deliberately left out here, with the reason. A new setting fails this test until
 * someone decides (wiring audit 2026-12-11: Swipe Between Tabs, Full-Screen Videos, the count filters and Smooth
 * Motion had slipped through).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALL_BACKUP_UI_KEYS, BACKUP_UI_KEYS } from '../src/core/backup/ui-keys.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';

const root = path.resolve(import.meta.dirname, '..');

/** Left out on purpose: positions, seen-markers, queues, logs, caches, demo data, history, the page's copy of a core list. */
const NOT_IN_BACKUP: Record<string, string> = {
  'tachinovel.v2.anime.demo.fs': 'demo data',
  'tachinovel.v2.anime.demoOn': 'demo switch',
  'tachinovel.v2.manga.demo': 'demo data',
  'tachinovel.v2.manga.demo.downloadFiles': 'demo data',
  'tachinovel.v2.manga.demo.downloadSettings': 'demo data',
  'tachinovel.v2.manga.demo.downloads': 'demo data',
  'tachinovel.v2.manga.demoCandidates': 'demo data',
  'tachinovel.v2.manga.demoHealth': 'demo data (self-healing tests: down sources, gone series)',
  'tachinovel.v2.manga.demoOn': 'demo switch',
  'tachinovel.v2.anime.disabledSources': "page copy of the core's list (backed up as sourcesOff)",
  'tachinovel.v2.manga.disabledSources': "page copy of the core's list (backed up as sourcesOff)",
  'tachinovel.v2.manga.browseTabs': "page copy of the core's Browse Tabs (backed up as manga/browse-tabs.json)",
  'tachinovel.v2.anime.removedTitles': 'site takedowns seen on this phone (a cache)',
  'tachinovel.v2.anime.updatesSeen': 'seen-marker',
  'tachinovel.v2.manga.updatesSeen': 'seen-marker',
  'tachinovel.v2.novels.librarySeen': 'seen-marker',
  'tachinovel.v2.manga.counts': 'chapter-count cache',
  'tachinovel.v2.anime.counts': 'episode-count cache',
  'tachinovel.v2.genreArt': 'genre-card cover cache (refills as titles are seen)',
  'tachinovel.v2.recs.matches': 'Top Rated / More Like This title-to-source match cache (a day; searched again)',
  'tachinovel.v2.manga.recentSearches': 'search history',
  'tachinovel.v2.gallerySearches': 'search history',
  'tachinovel.v2.downloadQueue': 'queue',
  'tachinovel.v2.queueLog': 'log',
  'tachinovel.v2.videoDiag': 'log',
  'tachinovel.v2.downloadProblems': 'log (ERO › Download Problems)',
  'tachinovel.v2.downloadProblems.legacyRead': 'one-time marker (older queue-log lines taken in)',
  'tachinovel.v2.dlWatchdogMs': 'test-only watchdog override (download-queue.ts)',
  'tachinovel.v2.trail': 'log',
  'tachinovel.v2.screen': 'position (crash recovery)',
  'tachinovel.v2.sections': 'position (last open section and tabs)',
  'tachinovel.v2.eroTab': 'old position key (migrated)',
  'tachinovel.v2.galleries': 'position (gallery stack)',
  'tachinovel.v2.feedPlaces': 'positions in feeds',
  'tachinovel.v2.feedPlace': 'positions in feeds (prefix)',
  'tachinovel.v2.videoShapes': 'a cache of video shapes seen on this phone (relearned as videos play)',
  'tachinovel.v2.novels.addToAsk': 'one-time switch (Add to Library asks)',
  'tachinovel.v2.enhanceDefaults2': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceDefaults3': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceFailed': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceFailedWhy': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceJobFlags': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceMarks': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceRemoved': 'removed feature: one-time cleanup',
  'tachinovel.v2.enhanceWhen': 'removed feature: one-time cleanup',
};

function files(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...files(p));
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

describe('backup inventory', () => {
  it('every tachinovel.v2.* key in src is backed up or deliberately left out', () => {
    const found = new Set<string>();
    for (const f of files(path.join(root, 'src'))) {
      for (const m of readFileSync(f, 'utf8').matchAll(/['"`](tachinovel\.v2\.[A-Za-z0-9_.-]*[A-Za-z0-9_-])/g)) if (m[1]) found.add(m[1]);
    }
    expect(found.size).toBeGreaterThan(20);
    const undecided = [...found].filter((k) => !ALL_BACKUP_UI_KEYS.includes(k) && !(k in NOT_IN_BACKUP)).sort();
    expect(undecided).toEqual([]);
    // Nothing is both.
    expect(ALL_BACKUP_UI_KEYS.filter((k) => k in NOT_IN_BACKUP)).toEqual([]);
  });

  it('app-wide settings travel even with ERO left out, and come back on restore', async () => {
    const mem = new Map<string, string>();
    const store = {
      root: '/m',
      isSynced: false,
      readText: (p: string) => Promise.resolve(mem.get(p) ?? null),
      writeText: (p: string, t: string) => Promise.resolve(void mem.set(p, t)),
      readBase64: () => Promise.resolve(null),
      writeBase64: () => Promise.resolve(),
      exists: (p: string) => mem.has(p),
      remove: (p: string) => void mem.delete(p),
      move: () => undefined,
      list: () => [],
      size: () => 0,
      modifiedAt: () => 0,
      mkdirp: () => undefined,
      absolute: (p: string) => p,
    };
    const ui = { 'tachinovel.v2.tabSwipe': '0', 'tachinovel.v2.videoFit': 'fit', 'tachinovel.v2.smoothMotion': '0', 'tachinovel.v2.feedMuted': '1' };
    const data = await collectBackup({ synced: store, local: store }, { ero: false, ui });
    expect(Object.keys(data.app ?? {}).sort()).toEqual(['ui/tachinovel.v2.smoothMotion', 'ui/tachinovel.v2.tabSwipe', 'ui/tachinovel.v2.videoFit']);
    expect(data.ero).toBeUndefined();
    const r = await restoreBackup({ synced: store, local: store }, JSON.parse(JSON.stringify(data)) as unknown, 'merge');
    expect(r.sections).toContain('app');
    expect(r.ui).toEqual({ 'tachinovel.v2.tabSwipe': '0', 'tachinovel.v2.videoFit': 'fit', 'tachinovel.v2.smoothMotion': '0' });
    expect(BACKUP_UI_KEYS.app).toContain('tachinovel.v2.countFilters');
  });
});
