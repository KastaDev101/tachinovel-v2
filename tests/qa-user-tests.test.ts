/**
 * Fixes from the 2026-12-11 outside-user tests (docs/qa/2026-12-11/USER_TESTS.md): the Listen player's sleep timer
 * (native had it, no screen offered it), what a Manhwa pull-to-refresh found, and the wording patches that point new
 * users at the sections and at Tachimanga import.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sleepChip, sleepLabel, SLEEP_PRESETS } from '../src/ui/native/listen-controls.ts';
import { updateCheckText } from '../src/ui/shell/update-result.ts';
import { wordingPatches } from '../tools/v1-wording.ts';
import { backupPatches } from '../tools/v1-backup.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

describe('sleep timer (Listen player)', () => {
  it('offers Off and four lengths, and counts down to the pause', () => {
    expect([...SLEEP_PRESETS]).toEqual([0, 15, 30, 45, 60]);
    expect(sleepChip(0)).toBe('Off');
    expect(sleepChip(30)).toBe('30 min');
    const now = 1_000_000;
    expect(sleepLabel(0, now)).toBe('Off');
    expect(sleepLabel(now - 1, now)).toBe('Off');
    expect(sleepLabel(now + 30 * 60_000, now)).toBe('Pauses in 30 min');
    expect(sleepLabel(now + 11.2 * 60_000, now)).toBe('Pauses in 12 min');
    expect(sleepLabel(now + 30_000, now)).toBe('Pauses in under a minute');
  });

  it('is wired: the player sends sleepMinutes, and native reads it and pauses', () => {
    const player = read('src/ui/native/car-mode.ts');
    expect(player).toMatch(/data-act="sleep"/);
    expect(player).toMatch(/Narration\.setOptions\(\{ sleepMinutes: m \}\)/);
    const plugin = read('ios/App/App/Native/Narration/NarrationPlugin.swift');
    expect(plugin).toMatch(/call\.getDouble\("sleepMinutes"\)/);
    expect(plugin).toMatch(/n\.setSleepTimer\(minutes: sleep\)/);
    expect(plugin).toMatch(/CAPPluginMethod\(name: "setOptions"/);
    expect(read('ios/App/App/Native/Narration/NarrationController.swift')).toMatch(/func setSleepTimer\(minutes: Double\)[\s\S]{0,200}self\?\.pause\(\)/);
  });
});

describe('pull to refresh says what it found', () => {
  it('counts new chapters and failures, or says the library is up to date', () => {
    expect(updateCheckText({ newChapters: 3, failed: 0 })).toBe('3 new chapters found');
    expect(updateCheckText({ newChapters: 1 })).toBe('1 new chapter found');
    expect(updateCheckText({ newChapters: 0, failed: 0 })).toBe('Your library is up to date');
    expect(updateCheckText({ newChapters: 0, failed: 2 })).toBe('No new chapters · 2 series couldn’t be checked');
    expect(updateCheckText({ newChapters: 4, failed: 1 })).toBe('4 new chapters found · 1 series couldn’t be checked');
    expect(updateCheckText({ newChapters: 2 }, 'episode')).toBe('2 new episodes found');
  });

  it('the Manhwa Library toasts the check result', () => {
    expect(read('src/ui/manga/library.tsx')).toMatch(/showToast\(updateCheckText\(r\)\)/);
  });
});

describe('wording patches from the user tests', () => {
  const v1 = (rel: string): string => read(path.join('vendor', 'v1', 'src', rel));
  const once = (p: { file: string; find: RegExp }, text: string): number => (text.match(new RegExp(p.find.source, `${p.find.flags.replace('g', '')}g`)) ?? []).length;

  it('each new patch matches its v1 file exactly once', () => {
    const mine = [...wordingPatches(), ...backupPatches()].filter((p) =>
      /section switcher|Backup & Restore is in Settings|Export Library List is in Settings|colon over nothing|Include ERO/.test(p.why),
    );
    expect(mine.length).toBe(5);
    for (const p of mine) expect(once(p, v1(p.file)), p.why).toBe(1);
  });

  it('the first-run cards name the sections (personal flavor only), and Backup & Restore offers Tachimanga import', () => {
    const intro = wordingPatches().find((p) => /section switcher/.test(p.why));
    expect(intro?.replace).toMatch(/__FLAVOR__ === 'personal'/);
    expect(intro?.replace).toMatch(/Web Novels, Manhwa, Anime, ERO and Settings/);
    const backup = backupPatches()[0];
    expect(backup?.replace).toMatch(/testId="backup-import-tachimanga"/);
    expect(backup?.replace).toMatch(/__TN_BACKUP__\?\.importTachimanga\(\)/);
  });
});
