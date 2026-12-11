/**
 * Web Novels › Downloads lists the novels with downloaded chapters by name (src/ui/shell/novel-downloads-list.tsx via
 * tools/v1-novel-downloads.ts). The shell flow (tests/shell/app-flows.shell.ts) proves it end to end: download a chapter,
 * see the novel with "1 chapter downloaded", tap it, the novel opens.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { chaptersLabel, downloadedNovels } from '../src/ui/shell/novel-downloads-rule.ts';
import { novelDownloadsPatches } from '../tools/v1-novel-downloads.ts';

describe('Web Novels Downloads: On This iPhone', () => {
  it('lists only novels with downloads, most first, then by name', () => {
    const list = [
      { name: 'Beta', downloadedCount: 2 },
      { name: 'None', downloadedCount: 0 },
      { name: 'Alpha', downloadedCount: 2 },
      { name: 'Gamma', downloadedCount: 5 },
    ];
    expect(downloadedNovels(list).map((e) => e.name)).toEqual(['Gamma', 'Alpha', 'Beta']);
    expect(chaptersLabel(1)).toBe('1 chapter downloaded');
    expect(chaptersLabel(3)).toBe('3 chapters downloaded');
  });

  it('the patch matches v1 once, inside the Downloads page', () => {
    const [p] = novelDownloadsPatches();
    const src = readFileSync(path.resolve(import.meta.dirname, '../vendor/v1/src', p!.file), 'utf8').replace(/\r\n/g, '\n');
    expect(src.match(new RegExp(p!.find.source, 'g'))).toHaveLength(1);
    const out = src.replace(p!.find, p!.replace);
    const page = out.slice(out.indexOf('function DownloadsPage()'), out.indexOf('function BackupPage()'));
    expect(page).toContain('{globalThis.__TN_NOVEL_DOWNLOADS__?.()}');
  });
});
