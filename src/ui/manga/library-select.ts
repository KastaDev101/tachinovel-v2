/**
 * Manhwa › Library select mode's bulk actions (library.tsx): mark whole series read / unread, download their unread
 * chapters, and the selection helpers (select all, invert). Each series' chapter list comes from its source, a few at
 * a time; series whose source is gone are skipped (and counted) for the actions that need the list.
 */
import { mangaCall } from './data.ts';
import { queueChapters } from './downloads.ts';
import type { MangaChapter, MangaLibraryEntry } from './types.ts';

const IN_FLIGHT = 3;

/** Run `fn` over `items`, at most `limit` at once; resolves when all have finished (errors counted, not thrown). */
export async function eachLimited<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<number> {
  let next = 0;
  let failed = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next++] as T;
      await fn(item).catch(() => {
        failed++;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return failed;
}

export interface BulkResult {
  done: number;
  failed: number;
  skipped: number;
  /** Chapters marked or queued. */
  chapters: number;
}

const chaptersOf = (e: MangaLibraryEntry): Promise<MangaChapter[]> => mangaCall<MangaChapter[]>('manga.chapters', { sourceId: e.sourceId, key: e.key, title: e.title });

/** Mark every chapter of each series read (or unread). */
export async function markSeriesRead(entries: readonly MangaLibraryEntry[], gone: ReadonlySet<string>, read: boolean): Promise<BulkResult> {
  const live = entries.filter((e) => !gone.has(`${e.sourceId}:${e.key}`));
  let done = 0;
  let chapters = 0;
  const failed = await eachLimited(live, IN_FLIGHT, async (e) => {
    const keys = (await chaptersOf(e)).filter((c) => (c.read === true) !== read && (read ? !c.locked : true)).map((c) => c.key);
    if (keys.length) await mangaCall('manga.progress.mark', { sourceId: e.sourceId, key: e.key, chapterKeys: keys, read });
    chapters += keys.length;
    done++;
  });
  return { done, failed, skipped: entries.length - live.length, chapters };
}

/** Queue each series' unread chapters that are free and not saved yet. */
export async function downloadUnread(entries: readonly MangaLibraryEntry[], gone: ReadonlySet<string>): Promise<BulkResult> {
  const live = entries.filter((e) => !gone.has(`${e.sourceId}:${e.key}`));
  let done = 0;
  let chapters = 0;
  const failed = await eachLimited(live, IN_FLIGHT, async (e) => {
    const keys = (await chaptersOf(e)).filter((c) => !c.read && !c.locked && !c.downloaded).map((c) => c.key);
    if (keys.length) chapters += (await queueChapters({ sourceId: e.sourceId, key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}) }, keys)).added;
    done++;
  });
  return { done, failed, skipped: entries.length - live.length, chapters };
}

/** "3 series · 2 skipped (source removed)" style toast text. */
export function bulkToast(verb: string, r: BulkResult, unit = 'chapter'): string {
  const parts = [`${verb} ${r.chapters} ${unit}${r.chapters === 1 ? '' : 's'} in ${r.done} series`];
  if (r.skipped) parts.push(`${r.skipped} skipped (source removed)`);
  if (r.failed) parts.push(`${r.failed} failed`);
  return parts.join(' · ');
}
