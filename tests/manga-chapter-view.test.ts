/**
 * A Manhwa series page keeps its chapter list's order and filters per series (src/ui/manga/prefs.ts chapterView), like
 * Tachimanga: reopening the series, relaunching the app or restoring a backup (the prefs key is in the backup
 * allowlist) brings them back. Found by the whole-app crawler's switch-persistence check (docs/qa/2026-12-11/BUTTONS.md):
 * the Unread / Downloaded / Bookmarked filters were back off after a relaunch. Web Novels' novel page (v1, patched by
 * tools/v1-chapter-view.ts) had the same gap.
 */
import { describe, expect, it } from 'vitest';
import { chapterViewOf, DEFAULT_CHAPTER_VIEW, mangaPrefs, moveChapterView, parsePrefs, setChapterView } from '../src/ui/manga/prefs.ts';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { BACKUP_UI_KEYS } from '../src/core/backup/ui-keys.ts';
import { copyNovelChapterView, NOVEL_CHAPTER_VIEW_KEY, novelChapterView, parseNovelChapterViews, setNovelChapterView } from '../src/ui/shell/novel-chapter-view.ts';
import { chapterViewPatches } from '../tools/v1-chapter-view.ts';

describe('Manhwa chapter list view per series', () => {
  it('defaults to newest first with no filter; a change is kept for that series only', () => {
    expect(chapterViewOf('demo-webtoon:s1')).toEqual(DEFAULT_CHAPTER_VIEW);
    setChapterView('demo-webtoon:s1', { desc: false, unread: true, saved: false, bookmarked: true });
    expect(chapterViewOf('demo-webtoon:s1')).toEqual({ desc: false, unread: true, saved: false, bookmarked: true });
    expect(chapterViewOf('demo-webtoon:s2')).toEqual(DEFAULT_CHAPTER_VIEW);
    // What a relaunch reads back (the prefs as stored).
    const stored = parsePrefs(JSON.stringify(mangaPrefs.peek()));
    expect(chapterViewOf('demo-webtoon:s1', stored)).toEqual({ desc: false, unread: true, saved: false, bookmarked: true });
  });

  it('back to the default drops the entry (nothing kept for untouched series)', () => {
    setChapterView('demo-webtoon:s1', { ...DEFAULT_CHAPTER_VIEW });
    expect(mangaPrefs.peek().chapterView?.['demo-webtoon:s1']).toBeUndefined();
    expect(chapterViewOf('demo-webtoon:s1')).toEqual(DEFAULT_CHAPTER_VIEW);
  });

  it('parsing keeps well-formed entries and coerces junk', () => {
    const p = parsePrefs(JSON.stringify({ chapterView: { a: { desc: false, unread: 'yes', saved: true }, b: 7, c: null } }));
    expect(p.chapterView).toEqual({ a: { desc: false, unread: false, saved: true, bookmarked: false } });
    expect(parsePrefs(JSON.stringify({ chapterView: [1, 2] })).chapterView).toBeUndefined();
    expect(parsePrefs(null).chapterView).toBeUndefined();
  });

  it('a migration moves it to the new series (src/ui/manga/data.ts afterMigrate)', () => {
    setChapterView('old-src:s9', { desc: false, unread: true, saved: false, bookmarked: false });
    moveChapterView('old-src:s9', 'new-src:s9');
    expect(chapterViewOf('new-src:s9')).toEqual({ desc: false, unread: true, saved: false, bookmarked: false });
    expect(mangaPrefs.peek().chapterView?.['old-src:s9']).toBeUndefined();
    const src = readFileSync(path.resolve(import.meta.dirname, '../src/ui/manga/data.ts'), 'utf8');
    expect(src).toContain('moveChapterView(from, to);');
  });

  it('travels in backups (the Manhwa prefs key is on the backup allowlist)', () => {
    expect(BACKUP_UI_KEYS.manga).toContain('tachinovel.v2.manga.prefs');
  });
});

describe('Web Novels chapter list view per novel (v1 novel page, patched)', () => {
  const mem = (): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };

  it('a changed view is kept per novel; the default stores nothing', () => {
    const s = mem();
    expect(novelChapterView(s, 'src:a')).toBeNull();
    setNovelChapterView(s, 'src:a', { desc: false, unread: false, bookmarked: false, downloaded: false });
    expect(s.data.size).toBe(0);
    setNovelChapterView(s, 'src:a', { desc: true, unread: true, bookmarked: false, downloaded: true });
    expect(novelChapterView(s, 'src:a')).toEqual({ desc: true, unread: true, bookmarked: false, downloaded: true });
    expect(novelChapterView(s, 'src:b')).toBeNull();
    setNovelChapterView(s, 'src:a', { desc: false, unread: false, bookmarked: false, downloaded: false });
    expect(novelChapterView(s, 'src:a')).toBeNull();
  });

  it('junk in storage is ignored, and the key travels in backups', () => {
    expect(parseNovelChapterViews('nope')).toEqual({});
    expect(parseNovelChapterViews(JSON.stringify({ a: { unread: 1, desc: true }, b: 'x' }))).toEqual({ a: { desc: true, unread: false, bookmarked: false, downloaded: false } });
    expect(BACKUP_UI_KEYS.app).toContain(NOVEL_CHAPTER_VIEW_KEY);
  });

  it('the build patch reads and writes it on the novel page', () => {
    const [p] = chapterViewPatches();
    const src = readFileSync(path.resolve(import.meta.dirname, '../vendor/v1/src', p!.file), 'utf8').replace(/\r\n/g, '\n');
    expect(src.match(new RegExp(p!.find.source, 'g'))).toHaveLength(1);
    const out = src.replace(p!.find, p!.replace);
    expect(out).toContain('__TN_CHAPTER_VIEW__?.get(key)');
    expect(out).toContain('__TN_CHAPTER_VIEW__?.set(key, { desc, ...filter })');
  });

  it('a migration (one novel, or Migrate All) copies it to the new entry', () => {
    const s = mem();
    setNovelChapterView(s, 'old:n', { desc: true, unread: false, bookmarked: true, downloaded: false });
    copyNovelChapterView(s, 'old:n', 'new:n');
    expect(novelChapterView(s, 'new:n')).toEqual({ desc: true, unread: false, bookmarked: true, downloaded: false });
    const [, one, batch] = chapterViewPatches();
    let src = readFileSync(path.resolve(import.meta.dirname, '../vendor/v1/src/ui/screens/migrate.tsx'), 'utf8').replace(/\r\n/g, '\n');
    for (const p of [one!, batch!]) {
      expect(src.match(new RegExp(p.find.source, 'g'))).toHaveLength(1);
      src = src.replace(p.find, p.replace);
    }
    expect(src).toContain('__TN_CHAPTER_VIEW__?.copy?.(`${from.pluginId}:${from.path}`, e.key);');
    expect(src).toContain('__TN_CHAPTER_VIEW__?.copy?.(it.entry.key, e.key);');
  });
});

