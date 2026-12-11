/**
 * Robustness fixes on the screens' side (QA track 4, docs/qa/2026-12-11/ROBUSTNESS.md), without a web view.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_MANGA_CATEGORIES } from '../src/core/manga/contract.ts';
import { categoryCapMessage } from '../src/ui/manga/category-cap.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('Manhwa categories past the cap', () => {
  it('one more than the core keeps → a message (the newest no longer vanishes silently); at the cap → none', () => {
    expect(categoryCapMessage(MAX_MANGA_CATEGORIES)).toBeNull();
    expect(categoryCapMessage(MAX_MANGA_CATEGORIES + 1)).toBe(`You can have up to ${MAX_MANGA_CATEGORIES} categories. Delete one to add another.`);
  });

  it('the save path checks it before anything is sent', () => {
    const src = readFileSync(path.join(root, 'src/ui/manga/categories.tsx'), 'utf8');
    const save = src.slice(src.indexOf('async function saveCategories'), src.indexOf("mangaCall<MangaLibrary>('manga.library.setCategories'"));
    expect(save).toContain('categoryCapMessage(next.length)');
  });
});
