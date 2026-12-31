/**
 * Hide Machine-Translated Sources in the built core (tools/v1-novel-discovery.ts patches v1's settings store), both
 * flavors: on by default, settings.set accepts it (and only a boolean), and it travels with the other settings in a
 * backup: Create Backup writes it, a restore (Replace) on a fresh install brings it back, and a backup made before the
 * setting existed restores to the default. Fake data, no site.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');

interface Settings {
  hideMachineTranslated?: boolean;
  languages: string[];
}

const current = (core: CoreHarness): Promise<Settings> => core.call<Settings>('settings.set', { patch: {} });

describe.each(['personal', 'store'] as const)('Hide Machine-Translated Sources in the core (%s flavor)', (flavor) => {
  let www: string;
  let phone: CoreHarness;
  let backupFile: string;

  beforeAll(async () => {
    www = path.join(root, '.cache', `test-www-novel-discovery-${flavor}`);
    await buildAll({ flavor, ads: false, dev: false, outDir: www });
    phone = startCoreInVm({ wwwDir: www, routes: {} });
  }, 240_000);

  afterAll(() => phone?.dispose());

  it('is on by default, in the boot settings too', async () => {
    expect((await current(phone)).hideMachineTranslated).toBe(true);
    const boot = await phone.call<{ settings: Settings }>('app.boot');
    expect(boot.settings.hideMachineTranslated).toBe(true);
  });

  it('settings.set stores it and rejects anything but a boolean', async () => {
    expect((await phone.call<Settings>('settings.set', { patch: { hideMachineTranslated: false } })).hideMachineTranslated).toBe(false);
    expect((await current(phone)).hideMachineTranslated).toBe(false);
    const bad = await phone.callRaw('settings.set', { patch: { hideMachineTranslated: 'no' } });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe('INVALID_ARGS');
    expect((await current(phone)).hideMachineTranslated).toBe(false);
  });

  it('Create Backup writes it with the other settings', async () => {
    const info = await phone.call<{ fileName: string }>('backup.create');
    backupFile = path.join(phone.dir, 'icloud', 'TachiNovel', 'backups', info.fileName);
    const file = JSON.parse(readFileSync(backupFile, 'utf8')) as { settings: Settings };
    expect(file.settings.hideMachineTranslated).toBe(false);
    expect(file.settings.languages).toEqual(['English']);
  });

  it('a restore (Replace) on a fresh install brings it back', async () => {
    const fresh = startCoreInVm({ wwwDir: www, routes: {}, picks: [backupFile], answers: [0, 0, 0] });
    try {
      expect((await current(fresh)).hideMachineTranslated).toBe(true);
      await fresh.call('backup.restore', { mode: 'replace' });
      expect((await current(fresh)).hideMachineTranslated).toBe(false);
    } finally {
      fresh.dispose();
    }
  });

  it('a backup from before the setting restores to the default (on)', async () => {
    const file = JSON.parse(readFileSync(backupFile, 'utf8')) as { settings: Record<string, unknown> };
    delete file.settings.hideMachineTranslated;
    const older = backupFile.replace(/\.json$/, '-older.json');
    writeFileSync(older, JSON.stringify(file));
    const fresh = startCoreInVm({ wwwDir: www, routes: {}, picks: [older], answers: [0, 0, 0] });
    try {
      await fresh.call('settings.set', { patch: { hideMachineTranslated: false } });
      await fresh.call('backup.restore', { mode: 'replace' });
      expect((await current(fresh)).hideMachineTranslated).toBe(true);
    } finally {
      fresh.dispose();
    }
  });
});
