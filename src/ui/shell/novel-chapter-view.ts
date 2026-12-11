/**
 * Web Novels' novel page keeps its chapter list's order and filters per novel (like Manhwa's series page,
 * src/ui/manga/prefs.ts chapterView, and LNReader / Tachiyomi): reopening the novel, relaunching the app or restoring a
 * backup brings back Unread / Bookmarked / Downloaded and Oldest / Newest first. v1's novel page is patched to read and
 * write it through `globalThis.__TN_CHAPTER_VIEW__` (tools/v1-chapter-view.ts). Found by the whole-app crawler's
 * switch-persistence check (docs/qa/2026-12-11/BUTTONS.md). The key travels in backups (core/backup/ui-keys.ts, app).
 */

export interface NovelChapterView {
  /** Newest first; v1's default is oldest first. */
  desc: boolean;
  unread: boolean;
  bookmarked: boolean;
  downloaded: boolean;
}

export const NOVEL_CHAPTER_VIEW_KEY = 'tachinovel.v2.novels.chapterView';
const MAX = 500;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Stored text → views; junk entries dropped, flags coerced. */
export function parseNovelChapterViews(raw: string | null): Record<string, NovelChapterView> {
  let v: unknown;
  try {
    v = raw ? JSON.parse(raw) : {};
  } catch {
    v = {};
  }
  const out: Record<string, NovelChapterView> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, e] of Object.entries(v as Record<string, unknown>).slice(-MAX)) {
    if (!e || typeof e !== 'object' || k.length > 500) continue;
    const o = e as Partial<Record<keyof NovelChapterView, unknown>>;
    out[k] = { desc: o.desc === true, unread: o.unread === true, bookmarked: o.bookmarked === true, downloaded: o.downloaded === true };
  }
  return out;
}

/** The saved view of a novel ("pluginId:path"), or null when it was never changed. */
export function novelChapterView(store: Store, key: string): NovelChapterView | null {
  try {
    return parseNovelChapterViews(store.getItem(NOVEL_CHAPTER_VIEW_KEY))[key] ?? null;
  } catch {
    return null;
  }
}

/** Saves a novel's view (the default view removes the entry; the most recently changed novels are kept). */
export function setNovelChapterView(store: Store, key: string, view: NovelChapterView): void {
  try {
    const all = parseNovelChapterViews(store.getItem(NOVEL_CHAPTER_VIEW_KEY));
    const cur = all[key];
    const isDefault = !view.desc && !view.unread && !view.bookmarked && !view.downloaded;
    if (cur ? cur.desc === view.desc && cur.unread === view.unread && cur.bookmarked === view.bookmarked && cur.downloaded === view.downloaded : isDefault) return;
    delete all[key];
    if (!isDefault) all[key] = { desc: view.desc, unread: view.unread, bookmarked: view.bookmarked, downloaded: view.downloaded };
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) delete all[k];
    store.setItem(NOVEL_CHAPTER_VIEW_KEY, JSON.stringify(all));
  } catch {
    // storage full or unavailable: kept for this visit only
  }
}

/** A migration: the new entry starts with the old one's view (unless it already has its own). */
export function copyNovelChapterView(store: Store, from: string, to: string): void {
  if (from === to) return;
  const view = novelChapterView(store, from);
  if (view && !novelChapterView(store, to)) setNovelChapterView(store, to, view);
}

// Read by v1's novel page, patched in by tools/v1-chapter-view.ts.
declare global {
  var __TN_CHAPTER_VIEW__: { get(key: string): NovelChapterView | null; set(key: string, view: NovelChapterView): void; copy?(from: string, to: string): void } | undefined;
}

/** Once at shell start. */
export function installNovelChapterView(): void {
  globalThis.__TN_CHAPTER_VIEW__ ??= {
    get: (key) => novelChapterView(localStorage, key),
    set: (key, view) => setNovelChapterView(localStorage, key, view),
    copy: (from, to) => copyNovelChapterView(localStorage, from, to),
  };
}
