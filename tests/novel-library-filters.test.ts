/**
 * Web Novels › Library's "New Chapters" filter is kept on this device like Manhwa's Library filters (src/ui/shell/
 * new-chapters.ts reads it at start and writes every change; found by the whole-app crawler's persistence check,
 * docs/qa/2026-12-11/BUTTONS.md, whose Web Novels run checks the real relaunch), and travels in backups.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BACKUP_UI_KEYS } from '../src/core/backup/ui-keys.ts';
import { NOVEL_NEW_ONLY_KEY, readNewOnly, writeNewOnly } from '../src/ui/shell/new-chapters-rule.ts';

describe('Web Novels Library: New Chapters filter', () => {
  it('reads back what was written; off removes the key', () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    expect(readNewOnly(store)).toBe(false);
    writeNewOnly(store, true);
    expect(readNewOnly(store)).toBe(true);
    writeNewOnly(store, false);
    expect(m.has(NOVEL_NEW_ONLY_KEY)).toBe(false);
  });

  it('the shell starts from the stored value and writes every change', () => {
    const src = readFileSync(path.resolve(import.meta.dirname, '../src/ui/shell/new-chapters.ts'), 'utf8');
    expect(src).toContain('export const novelNewOnly = signal(readNewOnly(localStorage));');
    expect(src).toContain('effect(() => writeNewOnly(localStorage, novelNewOnly.value));');
  });

  it('travels in backups', () => {
    expect(BACKUP_UI_KEYS.app).toContain(NOVEL_NEW_ONLY_KEY);
  });
});
