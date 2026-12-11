/**
 * Backups beyond novels (src/core/backup/sections.ts, backup-extras.ts, src/ui/native/backup-ui.ts): the Manhwa,
 * Anime and ERO sections round-trip, merge and replace behave, ERO stays out when the switch is off, downloads never
 * travel, older files (no `data`) leave the sections alone. Then the same through the built core (personal flavor):
 * Create Backup writes the block, a fresh install restores it from Files and the services read the restored state.
 * Fake data only.
 */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { collectBackup, restoreBackup, type BackupData } from '../src/core/backup/sections.ts';
import { readExtras, withExtras } from '../src/core/backup-extras.ts';
import { readUiPrefs, writeUiPrefs } from '../src/ui/native/backup-prefs.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

function store(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: false,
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
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map((k) => k.slice(dir.length + 1)),
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const put = (s: ReturnType<typeof store>, p: string, v: unknown): void => void s.files.set(p, JSON.stringify(v));
const get = (s: ReturnType<typeof store>, p: string): Record<string, unknown> => JSON.parse(s.files.get(p) ?? 'null') as Record<string, unknown>;

const lib = (title: string, cats: string[] = [], at = 1) => ({ sourceId: 'src-a', key: title.toLowerCase(), title, categories: cats, addedAt: at });
const savedPost = (id: string, at: number) => ({ sourceId: 'gal-1', post: { id, title: `Post ${id}` }, at });

/** A phone with something in every section (and things that must never travel). */
function phone(): { synced: ReturnType<typeof store>; local: ReturnType<typeof store> } {
  const synced = store();
  const local = store();
  put(synced, 'manga/library.json', { schemaVersion: 1, categories: ['Reading'], entries: { 'src-a\u0001alpha': lib('Alpha', ['Reading']) } });
  put(synced, 'manga/progress.json', { schemaVersion: 1, series: { 'src-a\u0001alpha': { chapters: { c1: { read: true, page: 0, at: 5 }, c2: { read: false, page: 3, at: 6 } }, lastChapterKey: 'c2' } } });
  put(synced, 'manga/history.json', { schemaVersion: 1, entries: [{ sourceId: 'src-a', key: 'alpha', title: 'Alpha', chapterKey: 'c2', page: 3, at: 6 }] });
  put(synced, 'manga/trial-verdicts.json', { schemaVersion: 1, verdicts: { 'cand-1': 'keep' } });
  put(local, 'manga/settings/aidoku.one.json', { lang: { value: 'en' } });
  put(local, 'manga/downloads.json', { queue: ['never in backups'] });
  put(synced, 'anime/library.json', { schemaVersion: 1, entries: { 'an-1\u0001show': { sourceId: 'an-1', key: 'show', name: 'Show', list: 'watching', addedAt: 1 } } });
  put(synced, 'anime/progress.json', { schemaVersion: 1, series: { 'an-1\u0001show': { episodes: { '1': { position: 1400, duration: 1440, watched: true, at: 9 } }, last: 1 } } });
  put(synced, 'anime/history.json', { schemaVersion: 1, entries: [{ sourceId: 'an-1', key: 'show', name: 'Show', episode: 1, position: 1400, duration: 1440, at: 9 }] });
  put(synced, 'anime/prefs.json', { schemaVersion: 1, series: { 'an-1\u0001show': { audio: 'sub' } } });
  put(synced, 'anime/settings.json', { schemaVersion: 1, autoNext: true });
  put(local, 'media/state.json', { schemaVersion: 2, follows: [{ sourceId: 'gal-1', group: { kind: 'person', id: 'p1', name: 'Person One' }, at: 3 }] });
  put(local, 'media/saved.json', { schemaVersion: 1, items: [savedPost('a', 2)] });
  put(local, 'media/history.json', { schemaVersion: 1, items: [savedPost('b', 4)] });
  put(local, 'media/progress.json', { schemaVersion: 1, items: { 'gal-1|b': [30, 120, 4] } });
  put(local, 'media/account-synced.json', { schemaVersion: 1, items: { 'gal-1': ['x1'] } });
  put(local, 'media/seen.json', { schemaVersion: 1, items: { 's|gal-1': 40, 'g|gal-1|person|p1': 20 } });
  put(local, 'media/prefs.json', { hideAi: true, feedEnd: 'loop', hidden: [{ kind: 'genre', name: 'Tag One' }] });
  put(local, 'media/genre-aliases.json', { 'tag two': 'tag one' });
  put(local, 'media/downloads.json', { schemaVersion: 1, items: [{ id: 'd1', files: [] }] });
  return { synced, local };
}

const UI = { 'tachinovel.v2.manga.prefs': '{"mode":"webtoon"}', 'tachinovel.v2.anime.libraryList': 'watching', 'tachinovel.v2.galleryFilters': '{"*":{}}', 'tachinovel.v2.downloadQueue': '[1]' };

describe('backup sections', () => {
  it('collects every section, never downloads or queues; ERO only when included', async () => {
    const p = phone();
    const all = await collectBackup(p, { ero: true, ui: UI });
    expect(Object.keys(all.manga ?? {}).sort()).toEqual([
      'local/manga/settings/aidoku.one.json',
      'synced/manga/history.json',
      'synced/manga/library.json',
      'synced/manga/progress.json',
      'synced/manga/trial-verdicts.json',
      'ui/tachinovel.v2.manga.prefs',
    ]);
    expect(Object.keys(all.anime ?? {})).toHaveLength(6);
    expect(Object.keys(all.ero ?? {}).sort()).toEqual([
      'local/media/account-synced.json',
      'local/media/genre-aliases.json',
      'local/media/history.json',
      'local/media/prefs.json',
      'local/media/progress.json',
      'local/media/saved.json',
      'local/media/seen.json',
      'local/media/state.json',
      'ui/tachinovel.v2.galleryFilters',
    ]);
    expect(JSON.stringify(all)).not.toMatch(/downloads\.json|downloadQueue|never in backups/);
    const noEro = await collectBackup(p, { ero: false, ui: UI });
    expect(noEro.ero).toBeUndefined();
    expect(JSON.stringify(noEro)).not.toMatch(/gal-1|galleryFilters/);
  });

  it('round trip: a fresh phone gets every section back (replace), the UI settings come back for the screen', async () => {
    const data = await collectBackup(phone(), { ero: true, ui: UI });
    const fresh = { synced: store(), local: store() };
    const r = await restoreBackup(fresh, JSON.parse(JSON.stringify(data)), 'replace');
    expect(r.sections).toEqual(['manga', 'anime', 'ero']);
    expect(r.ui).toEqual({ 'tachinovel.v2.manga.prefs': UI['tachinovel.v2.manga.prefs'], 'tachinovel.v2.anime.libraryList': 'watching', 'tachinovel.v2.galleryFilters': '{"*":{}}' });
    const src = phone();
    for (const [p, s] of [
      ['manga/library.json', 'synced'],
      ['manga/progress.json', 'synced'],
      ['anime/progress.json', 'synced'],
      ['anime/settings.json', 'synced'],
      ['media/saved.json', 'local'],
      ['media/state.json', 'local'],
      ['media/prefs.json', 'local'],
      ['manga/settings/aidoku.one.json', 'local'],
    ] as const)
      expect(get(fresh[s], p)).toEqual(get(src[s], p));
    expect(fresh.local.files.has('media/downloads.json')).toBe(false);
  });

  it('merge keeps current data and folds the backup in (reads unioned, newer wins, current settings kept)', async () => {
    const data = await collectBackup(phone(), { ero: true });
    const p = { synced: store(), local: store() };
    put(p.synced, 'manga/library.json', { schemaVersion: 1, categories: ['Done'], entries: { 'src-a\u0001alpha': { ...lib('Alpha', ['Done']), lastReadAt: 50 }, 'src-a\u0001beta': lib('Beta') } });
    put(p.synced, 'manga/progress.json', { schemaVersion: 1, series: { 'src-a\u0001alpha': { chapters: { c1: { read: false, page: 2, at: 10 }, c3: { read: true, page: 0, at: 11 } } } } });
    put(p.synced, 'anime/settings.json', { schemaVersion: 1, autoNext: false });
    put(p.local, 'media/saved.json', { schemaVersion: 1, items: [savedPost('a', 1), savedPost('z', 7)] });
    put(p.local, 'media/prefs.json', { hideAi: false, hidden: [{ kind: 'genre', name: 'tag one' }, { kind: 'person', sourceId: 'gal-1', id: 'p9', name: 'P9' }] });
    put(p.local, 'media/seen.json', { schemaVersion: 1, items: { 's|gal-1': 10, 's|gal-2': 5, 'g|gal-1|person|p1': 90 } });
    await restoreBackup(p, data, 'merge');
    // ERO Home visit marks: the later visit wins per key, keys from both are kept.
    expect(get(p.local, 'media/seen.json')).toEqual({ schemaVersion: 1, items: { 's|gal-1': 40, 's|gal-2': 5, 'g|gal-1|person|p1': 90 } });
    const ml = get(p.synced, 'manga/library.json') as { categories: string[]; entries: Record<string, { categories: string[]; lastReadAt?: number }> };
    expect(ml.categories).toEqual(['Done', 'Reading']);
    expect(Object.keys(ml.entries).sort()).toEqual(['src-a\u0001alpha', 'src-a\u0001beta']);
    expect(ml.entries['src-a\u0001alpha']).toMatchObject({ categories: ['Done', 'Reading'], lastReadAt: 50 });
    const chapters = (get(p.synced, 'manga/progress.json') as { series: Record<string, { chapters: Record<string, { read: boolean; page: number }> }> }).series['src-a\u0001alpha']!.chapters;
    // c1 was read in the backup: stays read (reads are unioned) even though this phone's copy is newer
    expect(chapters.c1).toMatchObject({ read: true });
    expect(Object.keys(chapters).sort()).toEqual(['c1', 'c2', 'c3']);
    expect(get(p.synced, 'anime/settings.json')).toEqual({ schemaVersion: 1, autoNext: false });
    const saved = (get(p.local, 'media/saved.json') as { items: { post: { id: string }; at: number }[] }).items;
    expect(saved.map((x) => [x.post.id, x.at])).toEqual([
      ['z', 7],
      ['a', 2],
    ]);
    const prefs = get(p.local, 'media/prefs.json') as { hideAi: boolean; hidden: unknown[] };
    expect(prefs.hideAi).toBe(false);
    expect(prefs.hidden).toHaveLength(2);
  });

  it('replace removes section files the backup lacks; sections the backup lacks are left alone', async () => {
    const data: BackupData = { schemaVersion: 1, manga: { 'synced/manga/library.json': { schemaVersion: 1, categories: [], entries: {} } } };
    const p = phone();
    const r = await restoreBackup(p, data, 'replace');
    expect(r.sections).toEqual(['manga']);
    expect(p.synced.files.has('manga/progress.json')).toBe(false);
    expect(get(p.synced, 'manga/library.json')).toEqual({ schemaVersion: 1, categories: [], entries: {} });
    // anime and ERO untouched (e.g. a backup made with ERO left out)
    expect(get(p.synced, 'anime/library.json')).toEqual(get(phone().synced, 'anime/library.json'));
    expect(get(p.local, 'media/saved.json')).toEqual(get(phone().local, 'media/saved.json'));
  });

  it('older backups (no data block) and junk leave every section alone', async () => {
    const old = JSON.stringify({ schemaVersion: 1, app: 'tachinovel', library: [], v2: { schemaVersion: 1, sourcesOff: { anime: [], manga: ['m'] } } });
    const ex = readExtras(old);
    expect(ex?.data).toBeUndefined();
    expect(ex?.sourcesOff.manga).toEqual(['m']);
    const p = phone();
    const before = new Map(p.synced.files);
    for (const junk of [undefined, null, 'x', { schemaVersion: 2, manga: {} }]) expect((await restoreBackup(p, junk, 'replace')).sections).toEqual([]);
    expect(p.synced.files).toEqual(before);
  });

  it('the block rides in the v2 key of the backup file; v1 keys are untouched (older builds ignore it)', async () => {
    const data = await collectBackup(phone(), { ero: false });
    const file = JSON.stringify({ schemaVersion: 1, app: 'tachinovel', library: [{ key: 'n' }] });
    const next = withExtras(file, { schemaVersion: 1, sourcesOff: { anime: [], manga: [] }, data });
    const raw = JSON.parse(next) as Record<string, unknown>;
    expect(raw).toMatchObject({ schemaVersion: 1, app: 'tachinovel', library: [{ key: 'n' }] });
    expect(readExtras(next)?.data?.manga).toBeDefined();
    // a block from a future schema is ignored rather than misread
    expect(readExtras(JSON.stringify({ v2: { schemaVersion: 1, sourcesOff: {}, data: { schemaVersion: 9 } } }))?.data).toBeUndefined();
  });

  it('UI settings: mirrored from the allowlist only; a restore writes them back (merge fills only missing ones)', () => {
    const mem = new Map<string, string>(Object.entries(UI));
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    expect(Object.keys(readUiPrefs(storage)).sort()).toEqual(['tachinovel.v2.anime.libraryList', 'tachinovel.v2.galleryFilters', 'tachinovel.v2.manga.prefs']);
    const back = { 'tachinovel.v2.manga.prefs': '{"mode":"rtl"}', 'tachinovel.v2.feedMuted': '1', 'tachinovel.v2.downloadQueue': 'evil' };
    expect(writeUiPrefs(storage, back, 'merge')).toEqual(['tachinovel.v2.feedMuted']);
    // The series pages' last-used Add to Library choice travels too (Manhwa's inside its prefs, Anime's own key).
    mem.set('tachinovel.v2.anime.lastList', 'watching');
    expect(readUiPrefs(storage)['tachinovel.v2.anime.lastList']).toBe('watching');
    mem.delete('tachinovel.v2.anime.lastList');
    expect(mem.get('tachinovel.v2.manga.prefs')).toBe('{"mode":"webtoon"}');
    expect(writeUiPrefs(storage, back, 'replace')).toEqual(['tachinovel.v2.manga.prefs', 'tachinovel.v2.feedMuted']);
    expect(mem.get('tachinovel.v2.manga.prefs')).toBe('{"mode":"rtl"}');
    expect(mem.get('tachinovel.v2.downloadQueue')).toBe('[1]');
  });
});

describe('the core: Manhwa / Anime / ERO in backups (personal build)', () => {
  const root = path.resolve(import.meta.dirname, '..');
  let www: string;
  let dataDir: string;

  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-backup-sections');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-bsec-'));
  });
  afterAll(() => rmSync(dataDir, { recursive: true, force: true }));

  /** Seed the phone's state files the way the services write them. */
  function seed(): void {
    const p = phone();
    const syncedRoot = path.join(dataDir, 'icloud', 'TachiNovel');
    const localRoot = path.join(dataDir, 'local', 'TachiNovel');
    for (const [s, rootDir] of [
      [p.synced, syncedRoot],
      [p.local, localRoot],
    ] as const) {
      for (const [rel, text] of s.files) {
        mkdirSync(path.dirname(path.join(rootDir, rel)), { recursive: true });
        writeFileSync(path.join(rootDir, rel), text);
      }
    }
  }

  const follows = (h: CoreHarness): string[] =>
    (JSON.parse(readFileSync(path.join(h.localAppDir, 'media', 'state.json'), 'utf8')) as { follows: { group: { id: string } }[] }).follows.map((f) => f.group.id);

  it('Create Backup carries the sections (ERO by the switch); a fresh install restores them and the screens read them', async () => {
    const first: CoreHarness = startCoreInVm({ wwwDir: www, routes: {}, dataDir, answers: [0, 0] });
    expect(first.localAppDir).toBe(path.join(dataDir, 'local', 'TachiNovel'));
    seed();
    let withEro: string;
    let withoutEro: string;
    try {
      expect(await first.call('backup.v2Prefs', {})).toEqual({ ero: true });
      await first.call('backup.v2Prefs', { ui: UI });
      const a = await first.call<{ fileName: string; bytes: number }>('backup.create');
      withEro = path.join(dataDir, 'icloud', 'TachiNovel', 'backups', a.fileName);
      const fileA = readFileSync(withEro, 'utf8');
      expect(a.bytes).toBe(Buffer.byteLength(fileA));
      const blockA = (JSON.parse(fileA) as { v2: { data: BackupData } }).v2.data;
      expect(Object.keys(blockA).sort()).toEqual(['anime', 'ero', 'manga', 'schemaVersion']);
      expect(blockA.manga?.['ui/tachinovel.v2.manga.prefs']).toBe(UI['tachinovel.v2.manga.prefs']);
      expect(fileA).not.toMatch(/downloads\.json|never in backups|downloadQueue/);

      expect(await first.call('backup.v2Prefs', { ero: false })).toEqual({ ero: false });
      expect(await first.call('backup.v2Prefs', {})).toEqual({ ero: false });
      const b = await first.call<{ fileName: string }>('backup.create');
      withoutEro = path.join(dataDir, 'icloud', 'TachiNovel', 'backups', b.fileName);
      const fileB = readFileSync(withoutEro, 'utf8');
      expect((JSON.parse(fileB) as { v2: { data: BackupData } }).v2.data.ero).toBeUndefined();
      expect(fileB).not.toMatch(/gal-1|Person One/);
    } finally {
      first.dispose();
    }

    const fresh = startCoreInVm({ wwwDir: www, routes: {}, picks: [withEro], answers: [0, 0, 0] });
    try {
      // the services are loaded (and cache) before the restore, like on a phone that was used
      expect((await fresh.call<{ entries: unknown[] }>('manga.library.get')).entries).toEqual([]);
      expect(await fresh.call<unknown[]>('media.prefs')).toMatchObject({ hidden: [] });
      const preview = await fresh.call<{ importId: string }>('backup.preview');
      await fresh.call('backup.restore', { importId: preview.importId, mode: 'replace' });
      const ml = await fresh.call<{ entries: { title: string }[]; categories: string[] }>('manga.library.get');
      expect(ml.entries.map((e) => e.title)).toEqual(['Alpha']);
      expect(ml.categories).toEqual(['Reading']);
      expect(await fresh.call('manga.progress.get', { sourceId: 'src-a', key: 'alpha' })).toMatchObject({ lastChapterKey: 'c2', chapters: { c1: { read: true } } });
      expect(await fresh.call('manga.trial.verdicts')).toEqual({ 'cand-1': 'keep' });
      // Follows list only installed galleries, so read the file: a follow made after the restore keeps the restored one
      // (the service dropped its cached state; a stale cache would have written over it).
      await fresh.call('media.follow', { sourceId: 'gal-2', group: { kind: 'person', id: 'p2', name: 'Person Two' }, on: true });
      expect(follows(fresh)).toEqual(['p2', 'p1']);
      expect((await fresh.call<{ hidden: unknown[] }>('media.prefs')).hidden).toHaveLength(1);
      expect(fresh.events.find((e) => e.event === 'v2.backupRestored')?.payload).toEqual({ mode: 'replace', ui: { 'tachinovel.v2.manga.prefs': UI['tachinovel.v2.manga.prefs'], 'tachinovel.v2.anime.libraryList': 'watching', 'tachinovel.v2.galleryFilters': '{"*":{}}' } });
    } finally {
      fresh.dispose();
    }

    // A backup without ERO, restored with Replace, leaves this phone's ERO state alone; a file from before (no data
    // block) leaves Manhwa alone too.
    const third = startCoreInVm({ wwwDir: www, routes: {}, picks: [withoutEro, withEro.replace(/\.json$/, '-old.json')], answers: [0, 0, 0, 0, 0, 0] });
    const old = JSON.parse(readFileSync(withEro, 'utf8')) as { v2: Record<string, unknown> };
    delete old.v2.data;
    writeFileSync(withEro.replace(/\.json$/, '-old.json'), JSON.stringify(old));
    try {
      await third.call('media.follow', { sourceId: 'gal-9', group: { kind: 'person', id: 'mine', name: 'Mine' }, on: true });
      await third.call('manga.library.add', { sourceId: 'src-b', manga: { key: 'own', title: 'Own' } });
      const p1 = await third.call<{ importId: string }>('backup.preview');
      await third.call('backup.restore', { importId: p1.importId, mode: 'replace' });
      expect(follows(third)).toEqual(['mine']);
      expect((await third.call<{ entries: { title: string }[] }>('manga.library.get')).entries.map((e) => e.title)).toEqual(['Alpha']);
      await third.call('manga.library.add', { sourceId: 'src-b', manga: { key: 'own', title: 'Own' } });
      const p2 = await third.call<{ importId: string }>('backup.preview');
      await third.call('backup.restore', { importId: p2.importId, mode: 'replace' });
      expect((await third.call<{ entries: { title: string }[] }>('manga.library.get')).entries.map((e) => e.title).sort()).toEqual(['Alpha', 'Own']);
    } finally {
      third.dispose();
    }
  });
});
