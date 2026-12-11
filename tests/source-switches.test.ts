/**
 * Per-source on/off switches of Settings › Anime and Settings › Manhwa, kept by the core (src/core/source-switches.ts):
 * they survive a restart, travel in backups (backup-extras.ts, wrapped around v1's backup.create / preview / restore)
 * and the page's old device-only list moves into the core once (src/ui/shell/source-switches.ts).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { readExtras, restoredList, withExtras } from '../src/core/backup-extras.ts';
import { cleanIds, SourceSwitches } from '../src/core/source-switches.ts';
import { createSourceSwitches } from '../src/ui/shell/source-switches.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

function store(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: true,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

describe('source switches in the core', () => {
  it('turns sources off and on, keeps the list in the store, survives a new instance', async () => {
    const s = store();
    const a = new SourceSwitches(s, 'anime/sources-off.json');
    expect(await a.disabled()).toEqual([]);
    expect(await a.setEnabled('site-b', false)).toEqual(['site-b']);
    expect(await a.setEnabled('site-a', false)).toEqual(['site-a', 'site-b']);
    expect(await a.setEnabled('site-b', true)).toEqual(['site-a']);
    expect(JSON.parse(s.files.get('anime/sources-off.json') ?? '{}')).toEqual({ schemaVersion: 1, disabled: ['site-a'] });
    expect(await new SourceSwitches(s, 'anime/sources-off.json').disabled()).toEqual(['site-a']);
    await expect(a.setEnabled('', false)).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('a list that cannot be read right now is never written over by one switch (QA track 4)', async () => {
    const s = store();
    s.files.set('m.json', JSON.stringify({ schemaVersion: 1, disabled: ['site-a', 'site-b'] }));
    let offline = true;
    const flaky = { ...s, readText: (p: string) => (offline ? Promise.reject(new Error('iCloud download failed')) : s.readText(p)) };
    const sw = new SourceSwitches(flaky, 'm.json');
    expect(await sw.disabled()).toEqual([]); // shown as all on for now
    await expect(sw.setEnabled('site-c', false)).rejects.toMatchObject({ code: 'STORAGE', retryable: true });
    expect(JSON.parse(s.files.get('m.json') ?? '{}')).toEqual({ schemaVersion: 1, disabled: ['site-a', 'site-b'] });
    offline = false;
    expect(await sw.setEnabled('site-c', false)).toEqual(['site-a', 'site-b', 'site-c']);
  });

  it('reads a damaged or foreign file as everything on; ids are cleaned', async () => {
    const s = store();
    s.files.set('m.json', '{not json');
    expect(await new SourceSwitches(s, 'm.json').disabled()).toEqual([]);
    s.files.set('n.json', JSON.stringify({ schemaVersion: 2, disabled: ['x'] }));
    expect(await new SourceSwitches(s, 'n.json').disabled()).toEqual([]);
    expect(cleanIds(['b', 'a', 'a', '', 5, 'x\ny', 'c'.repeat(300)])).toEqual(['a', 'b']);
    expect(cleanIds('nope')).toEqual([]);
  });

  it('a switch keeps what another device changed in the file meanwhile (audit L3)', async () => {
    const s = store();
    const a = new SourceSwitches(s, 'manga/sources-off.json');
    await a.setEnabled('site-a', false);
    // iCloud brings the other phone's list: it turned site-z off.
    s.files.set('manga/sources-off.json', JSON.stringify({ schemaVersion: 1, disabled: ['site-a', 'site-z'] }));
    expect(await a.setEnabled('site-b', false)).toEqual(['site-a', 'site-b', 'site-z']);
    expect(await a.setEnabled('site-a', true)).toEqual(['site-b', 'site-z']);
    // Two quick switches in a row both land.
    await Promise.all([a.setEnabled('site-c', false), a.setEnabled('site-d', false)]);
    expect((JSON.parse(s.files.get('manga/sources-off.json') ?? '{}') as { disabled?: string[] }).disabled).toEqual(['site-b', 'site-c', 'site-d', 'site-z']);
    // A restore still replaces the whole list.
    expect(await a.replace(['site-q'])).toEqual(['site-q']);
    // A read sees a change from iCloud once the file's modification time moves (no restart needed).
    let at = 1;
    const t = { ...s, modifiedAt: () => at };
    const b = new SourceSwitches(t, 'manga/sources-off.json');
    expect(await b.disabled()).toEqual(['site-q']);
    s.files.set('manga/sources-off.json', JSON.stringify({ schemaVersion: 1, disabled: ['site-r'] }));
    expect(await b.disabled()).toEqual(['site-q']);
    at = 2;
    expect(await b.disabled()).toEqual(['site-r']);
  });
});

describe('backup extras', () => {
  const extras = { schemaVersion: 1 as const, sourcesOff: { anime: ['a1'], manga: ['m1', 'm2'] } };

  it('adds the v2 block to a backup file and reads it back; older files have none', () => {
    const file = JSON.stringify({ format: 'tachinovel-backup', version: 1, novels: [] });
    const next = withExtras(file, extras);
    expect(JSON.parse(next)).toMatchObject({ format: 'tachinovel-backup', novels: [], v2: extras });
    expect(readExtras(next)).toEqual(extras);
    expect(readExtras(file)).toBeNull();
    expect(readExtras('{bad')).toBeNull();
    expect(readExtras(JSON.stringify({ v2: { schemaVersion: 1, sourcesOff: { anime: [1, 'ok'] } } }))).toEqual({ schemaVersion: 1, sourcesOff: { anime: ['ok'], manga: [] } });
    expect(withExtras('[1]', extras)).toBe('[1]');
  });

  it('restore: replace takes the backup list, merge turns off what either had off', () => {
    expect(restoredList(['x'], ['a1'], 'replace')).toEqual(['a1']);
    expect(restoredList(['x'], ['a1'], 'merge')).toEqual(['a1', 'x']);
    expect(restoredList(['x'], [], 'replace')).toEqual([]);
  });
});

describe('the page: one list for the first paint, the core as the keeper', () => {
  const mem = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };

  function fakeCore(start: string[] = []) {
    const list = new Set(start);
    const calls: string[] = [];
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      calls.push(method);
      if (method === 'x.disabled') return Promise.resolve([...list].sort() as T);
      const a = args as { sourceId: string; on: boolean };
      if (a.on) list.delete(a.sourceId);
      else list.add(a.sourceId);
      return Promise.resolve([...list].sort() as T);
    };
    return { list, calls, call };
  }

  it('moves the old device-only list into the core once, then follows the core', async () => {
    mem.clear();
    mem.set('k', JSON.stringify(['old-1', 'old-2']));
    const core = fakeCore();
    const sw = createSourceSwitches({ storageKey: 'k', listMethod: 'x.disabled', setMethod: 'x.set', call: core.call, demo: () => false });
    expect([...sw.disabled.value]).toEqual(['old-1', 'old-2']); // first paint from the page's copy
    await sw.load();
    expect([...core.list].sort()).toEqual(['old-1', 'old-2']);
    expect(mem.get('k.inCore')).toBe('1');
    // Turned back on elsewhere (another device, a restore): the core's list wins from now on.
    core.list.clear();
    await sw.load();
    expect([...sw.disabled.value]).toEqual([]);
    expect(JSON.parse(mem.get('k') ?? '[]')).toEqual([]);
  });

  it('a switch goes to the core; demo mode stays on the page', async () => {
    mem.clear();
    const core = fakeCore(['a']);
    const sw = createSourceSwitches({ storageKey: 'k', listMethod: 'x.disabled', setMethod: 'x.set', call: core.call, demo: () => false });
    await sw.load();
    sw.set('b', false);
    expect([...sw.disabled.value].sort()).toEqual(['a', 'b']); // at once
    await Promise.resolve();
    await Promise.resolve();
    expect([...core.list].sort()).toEqual(['a', 'b']);
    const demo = fakeCore();
    const sd = createSourceSwitches({ storageKey: 'd', listMethod: 'x.disabled', setMethod: 'x.set', call: demo.call, demo: () => true });
    sd.set('z', false);
    await sd.load();
    expect(demo.calls).toEqual([]);
    expect([...sd.disabled.value]).toEqual(['z']);
  });

  it('an older core (no such method) keeps the page list', async () => {
    mem.clear();
    mem.set('k', JSON.stringify(['q']));
    const sw = createSourceSwitches({ storageKey: 'k', listMethod: 'x.disabled', setMethod: 'x.set', call: () => Promise.reject(Object.assign(new Error('Unknown method'), { code: 'UNKNOWN_METHOD' })), demo: () => false });
    await sw.load();
    sw.set('r', false);
    await Promise.resolve();
    expect([...sw.disabled.value].sort()).toEqual(['q', 'r']);
  });
});

describe('the core: switches survive restarts and travel in backups (personal build)', () => {
  const root = path.resolve(import.meta.dirname, '..');
  let www: string;
  let dataDir = '';

  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-switches');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-switches-'));
  });
  // beforeAll may time out before the folder exists: then there is nothing to remove (and no second error).
  afterAll(() => {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true });
  });

  it('keeps the lists across a restart, writes them into a backup and restores them (file and picked)', async () => {
    let backupFile: string;
    let fileName: string;
    const first: CoreHarness = startCoreInVm({ wwwDir: www, routes: {}, dataDir, answers: [0, 0] });
    try {
      expect(await first.call('anime.sources.setEnabled', { sourceId: 'anime-1', on: false })).toEqual(['anime-1']);
      expect(await first.call('manga.sources.setEnabled', { sourceId: 'manga-1', on: false })).toEqual(['manga-1']);
      const info = await first.call<{ fileName: string }>('backup.create');
      fileName = info.fileName;
      backupFile = path.join(dataDir, 'icloud', 'TachiNovel', 'backups', info.fileName);
      expect(JSON.parse(readFileSync(backupFile, 'utf8'))).toMatchObject({ v2: { schemaVersion: 1, sourcesOff: { anime: ['anime-1'], manga: ['manga-1'] } } });
    } finally {
      first.dispose();
    }

    const again = startCoreInVm({ wwwDir: www, routes: {}, dataDir, answers: [0, 0, 0] });
    try {
      expect(await again.call('anime.sources.disabled')).toEqual(['anime-1']);
      expect(await again.call('manga.sources.disabled')).toEqual(['manga-1']);
      // Turned back on, then a merge restore of the backup file turns it off again.
      await again.call('anime.sources.setEnabled', { sourceId: 'anime-1', on: true });
      await again.call('anime.sources.setEnabled', { sourceId: 'anime-2', on: false });
      await again.call('backup.restore', { fileName, mode: 'merge' });
      expect(await again.call('anime.sources.disabled')).toEqual(['anime-1', 'anime-2']);
    } finally {
      again.dispose();
    }

    // A fresh install restores the picked file (preview → importId → restore, replace).
    const fresh = startCoreInVm({ wwwDir: www, routes: {}, picks: [backupFile], answers: [0, 0, 0] });
    try {
      await fresh.call('manga.sources.setEnabled', { sourceId: 'other', on: false });
      const preview = await fresh.call<{ importId: string }>('backup.preview');
      await fresh.call('backup.restore', { importId: preview.importId, mode: 'replace' });
      expect(await fresh.call('anime.sources.disabled')).toEqual(['anime-1']);
      expect(await fresh.call('manga.sources.disabled')).toEqual(['manga-1']);
    } finally {
      fresh.dispose();
    }
  });
});
