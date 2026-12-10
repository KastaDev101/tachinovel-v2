/**
 * PC sync (tachinovel_pc_companion): where Kasta is in each library novel, so the PC knows which chapters to narrate
 * next. The core answers `pcsync.state`; PCVoiceSync.swift adds the PC audio the iPhone holds and writes it all to
 * Application Support/PCSync/state.json, which the companion reads over USB.
 *
 * Per novel: its key, source and path, name, when it was last read, the chapter being read (path, name, number,
 * index in the chapter list, how far in) and the next chapters to read (unlocked, in order; the current one first
 * while it isn't finished). Only the most recently read novels are listed (each one loads its chapter list).
 *
 * pcSyncNovel is pure (tests); pcSyncState reads the v1 services and never touches the network.
 */
import type { App } from '@v1/script/app.ts';
import type { ChapterMeta, ChapterPosition, LibraryEntry } from '@v1/shared/contracts/domain.ts';

export const PC_SYNC_SCHEMA = 1;
/** Novels listed (most recently read first). */
export const PC_SYNC_NOVELS = 25;
/** Chapters listed ahead per novel. */
export const PC_SYNC_AHEAD = 50;
/** A chapter counts as finished from this scroll/listen fraction on (core.ts FINISHED_AT). */
const FINISHED_AT = 0.98;

export interface PcSyncChapter {
  path: string;
  name: string;
  number?: number;
  /** Index in the stored chapter list (-1: not in it). */
  index: number;
}

export interface PcSyncNovel {
  novelKey: string;
  pluginId: string;
  novelPath: string;
  name: string;
  lastReadAt?: number;
  chapterCount: number;
  current?: PcSyncChapter & { percent: number; paragraph: number; finished: boolean };
  upcoming: PcSyncChapter[];
}

export interface PcSyncState {
  schemaVersion: number;
  generatedAt: number;
  libraryCount: number;
  novels: PcSyncNovel[];
}

/** What pcSyncNovel needs from the novel's reading progress. */
export interface PcProgress {
  lastChapterPath?: string;
  lastChapterName?: string;
  lastReadAt?: number;
  position?: ChapterPosition;
}

function chapterAt(list: readonly ChapterMeta[], i: number): PcSyncChapter | null {
  const c = list[i];
  if (!c) return null;
  return { path: c.path, name: c.name, ...(typeof c.number === 'number' ? { number: c.number } : {}), index: i };
}

/** One novel's line of the state. `chapters`: its stored chapter list (null: none stored). */
export function pcSyncNovel(entry: LibraryEntry, progress: PcProgress | null, chapters: readonly ChapterMeta[] | null, ahead = PC_SYNC_AHEAD): PcSyncNovel {
  const list = chapters ?? [];
  const out: PcSyncNovel = {
    novelKey: entry.key,
    pluginId: entry.pluginId,
    novelPath: entry.path,
    name: entry.name,
    chapterCount: list.length || entry.chapterCount,
    upcoming: [],
  };
  const lastReadAt = progress?.lastReadAt ?? entry.lastReadAt;
  if (typeof lastReadAt === 'number') out.lastReadAt = lastReadAt;
  const path = progress?.lastChapterPath ?? entry.lastChapterPath;
  let from = 0;
  if (path) {
    const index = list.findIndex((c) => c.path === path);
    const percent = Math.min(1, Math.max(0, progress?.position?.percent ?? 0));
    const finished = percent >= FINISHED_AT;
    const name = (index >= 0 ? list[index]?.name : undefined) ?? progress?.lastChapterName ?? entry.lastChapterName ?? path;
    const number = index >= 0 ? list[index]?.number : undefined;
    out.current = {
      path,
      name,
      ...(typeof number === 'number' ? { number } : {}),
      index,
      percent,
      paragraph: Math.max(0, Math.floor(progress?.position?.paragraph ?? 0)),
      finished,
    };
    from = index < 0 ? list.length : finished ? index + 1 : index;
  }
  for (let i = from; i < list.length && out.upcoming.length < ahead; i++) {
    if (list[i]?.locked) continue;
    const c = chapterAt(list, i);
    if (c) out.upcoming.push(c);
  }
  return out;
}

/** The novels most recently read, newest first (never-read ones last, by when they were added). */
export function recentNovels(entries: readonly LibraryEntry[], max = PC_SYNC_NOVELS): LibraryEntry[] {
  return [...entries].sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.addedAt - a.addedAt).slice(0, max);
}

/** The state from the app's own services (library, progress, stored chapter lists). */
export async function pcSyncState(app: App, now: number): Promise<PcSyncState> {
  const all = app.services.library.all();
  const novels: PcSyncNovel[] = [];
  for (const entry of recentNovels(all)) {
    const [prog, data] = await Promise.all([app.services.progress.get(entry.key).catch(() => null), app.services.store.known(entry.key).catch(() => null)]);
    const v = prog?.value;
    const path = v?.lastChapterPath ?? entry.lastChapterPath;
    const progress: PcProgress | null = v
      ? {
          ...(v.lastChapterPath ? { lastChapterPath: v.lastChapterPath } : {}),
          ...(v.lastChapterName ? { lastChapterName: v.lastChapterName } : {}),
          ...(typeof v.lastReadAt === 'number' ? { lastReadAt: v.lastReadAt } : {}),
          ...(path && prog?.position(path) ? { position: prog.position(path) } : {}),
        }
      : null;
    novels.push(pcSyncNovel(entry, progress, data?.chapters ?? null));
  }
  return { schemaVersion: PC_SYNC_SCHEMA, generatedAt: now, libraryCount: all.length, novels };
}
