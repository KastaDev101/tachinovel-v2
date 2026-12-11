/**
 * Source migration's pure part (manga.migrate; in the lazy manga-host bundle, and the demo provider's): which chapter
 * on the target source each old chapter is, and the target's reading state built from the old one.
 *
 * A chapter is matched by its key when both sources use the same one, else by its number (a number the source left
 * out is read from the title, "Ch. 12" / "Chapter 12.5"), else by its title without the number. Read marks, the page
 * of a started chapter, bookmarks and the last chapter read follow the match; anything without one is dropped (it would
 * point at a chapter the target doesn't list). The target's own state is kept: read marks are unioned, the newer
 * position wins.
 */
import type { MangaChapter, MangaChapterProgress, MangaHistoryEntry, MangaProgress } from './contract.ts';

/** An old chapter as far as it is known (the old list, else what its progress row kept). */
export interface OldChapter {
  key: string;
  number?: number;
  title?: string;
}

/** "Chapter 12.5", "Ch. 12", "Episode 3", "#40", "Vol. 2 Ch. 7" → 12.5, 12, 3, 40, 7. */
export function numberFromTitle(title: string | undefined): number | undefined {
  if (!title) return undefined;
  const m = /(?:\bch(?:apter|\.)?|\bep(?:isode|\.)?|#|第)\s*(\d+(?:\.\d+)?)/i.exec(title);
  if (!m) return undefined;
  const n = Number(m[1]);
  return Number.isFinite(n) ? n : undefined;
}

/** A title to compare: no volume/chapter prefix, accents, punctuation or case. '' when nothing is left. */
export function chapterTitleKey(title: string | undefined): string {
  if (!title) return '';
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^\s*(?:vol(?:ume|\.)?\s*\d+\s*)?(?:ch(?:apter|\.)?|ep(?:isode|\.)?|#)?\s*\d+(?:\.\d+)?\s*[:\-–—.]?\s*/, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const numKey = (n: number): string => String(Math.round(n * 1000) / 1000);

/** Old chapter key → target chapter key (only the old chapters that found one). */
export function chapterKeyMap(oldList: readonly OldChapter[], target: readonly MangaChapter[]): Map<string, string> {
  const byKey = new Set(target.map((c) => c.key));
  const byNumber = new Map<string, MangaChapter>();
  const byTitle = new Map<string, string>();
  for (const c of target) {
    const n = c.number ?? numberFromTitle(c.title);
    if (n !== undefined) {
      const k = numKey(n);
      const had = byNumber.get(k);
      // Two uploads of one number (two scanlators): the one that opens wins, else the first listed.
      if (!had || (had.locked && !c.locked)) byNumber.set(k, c);
    }
    const t = chapterTitleKey(c.title);
    if (t && !byTitle.has(t)) byTitle.set(t, c.key);
  }
  const out = new Map<string, string>();
  for (const o of oldList) {
    if (out.has(o.key)) continue;
    if (byKey.has(o.key)) {
      out.set(o.key, o.key);
      continue;
    }
    const n = o.number ?? numberFromTitle(o.title);
    const hit = n !== undefined ? byNumber.get(numKey(n))?.key : undefined;
    const t = hit === undefined ? chapterTitleKey(o.title) : '';
    const found = hit ?? (t ? byTitle.get(t) : undefined);
    if (found !== undefined) out.set(o.key, found);
  }
  return out;
}

export interface MigratePlan {
  /** The target's progress after the move. */
  progress: MangaProgress;
  map: Map<string, string>;
  read: number;
  carried: number;
  bookmarks: number;
  bookmarksCarried: number;
}

/**
 * The target series' progress after moving `old` onto it. `oldList`: the old source's chapter list when it still
 * loads (null: gone; the progress rows' own numbers and names stand in). `current`: the target's own progress.
 */
export function planMigration(old: MangaProgress | undefined, oldList: readonly MangaChapter[] | null, target: readonly MangaChapter[], current: MangaProgress | undefined): MigratePlan {
  const listed = new Map((oldList ?? []).map((c) => [c.key, c]));
  const known = new Map<string, OldChapter>();
  const note = (key: string, p?: MangaChapterProgress): void => {
    if (known.has(key)) return;
    const c = listed.get(key);
    const number = c?.number ?? p?.number;
    const title = c?.title ?? p?.name;
    known.set(key, { key, ...(number !== undefined ? { number } : {}), ...(title ? { title } : {}) });
  };
  for (const [k, p] of Object.entries(old?.chapters ?? {})) note(k, p);
  for (const k of old?.bookmarks ?? []) note(k, old?.chapters[k]);
  if (old?.lastChapterKey) note(old.lastChapterKey, old.chapters[old.lastChapterKey]);
  const map = chapterKeyMap([...known.values()], target);
  const numbers = new Map(target.map((c) => [c.key, c.number]));

  const chapters: Record<string, MangaChapterProgress> = { ...(current?.chapters ?? {}) };
  let read = 0;
  let carried = 0;
  for (const [k, p] of Object.entries(old?.chapters ?? {})) {
    if (p.read) read++;
    const to = map.get(k);
    if (to === undefined) continue;
    if (p.read) carried++;
    const had = chapters[to];
    const newer = !had || p.at >= had.at ? p : had;
    const number = numbers.get(to);
    chapters[to] = {
      read: p.read || had?.read === true,
      page: newer.page,
      at: Math.max(p.at, had?.at ?? 0),
      ...(newer.pages !== undefined ? { pages: newer.pages } : {}),
      ...(number !== undefined ? { number } : {}),
    };
  }
  const oldMarks = old?.bookmarks ?? [];
  const marks = new Set(current?.bookmarks ?? []);
  let bookmarksCarried = 0;
  for (const k of oldMarks) {
    const to = map.get(k);
    if (to === undefined) continue;
    bookmarksCarried++;
    marks.add(to);
  }
  const last = (old?.lastChapterKey !== undefined ? map.get(old.lastChapterKey) : undefined) ?? current?.lastChapterKey;
  const progress: MangaProgress = { chapters, ...(last !== undefined ? { lastChapterKey: last } : {}), ...(marks.size ? { bookmarks: [...marks] } : {}) };
  return { progress, map, read, carried, bookmarks: oldMarks.length, bookmarksCarried };
}

/**
 * History after the move: the old series' row points at the target (its chapter by the map, else by its own number
 * and title); a row whose chapter isn't on the target is dropped. One row per series stays (the newer).
 */
export function moveHistory(
  rows: readonly MangaHistoryEntry[],
  from: { sourceId: string; key: string },
  to: { sourceId: string; key: string; title: string; cover?: string },
  map: ReadonlyMap<string, string>,
  target: readonly MangaChapter[],
): MangaHistoryEntry[] {
  const isFrom = (h: MangaHistoryEntry): boolean => h.sourceId === from.sourceId && h.key === from.key;
  const isTo = (h: MangaHistoryEntry): boolean => h.sourceId === to.sourceId && h.key === to.key;
  const moved: MangaHistoryEntry[] = [];
  for (const h of rows.filter(isFrom)) {
    const key = map.get(h.chapterKey) ?? chapterKeyMap([{ key: h.chapterKey, ...(h.chapterNumber !== undefined ? { number: h.chapterNumber } : {}), ...(h.chapterTitle ? { title: h.chapterTitle } : {}) }], target).get(h.chapterKey);
    const c = key !== undefined ? target.find((x) => x.key === key) : undefined;
    if (!c) continue;
    const { chapterTitle: _t, chapterNumber: _n, cover: _c, ...rest } = h;
    moved.push({
      ...rest,
      sourceId: to.sourceId,
      key: to.key,
      title: to.title || h.title,
      ...(to.cover ? { cover: to.cover } : h.cover ? { cover: h.cover } : {}),
      chapterKey: c.key,
      ...(c.title ? { chapterTitle: c.title } : {}),
      ...(c.number !== undefined ? { chapterNumber: c.number } : {}),
    });
  }
  const candidates = [...moved, ...rows.filter(isTo)].sort((a, b) => b.at - a.at);
  const keep = candidates[0];
  const others = rows.filter((h) => !isFrom(h) && !isTo(h));
  return keep ? [...others, keep].sort((a, b) => b.at - a.at) : others;
}
