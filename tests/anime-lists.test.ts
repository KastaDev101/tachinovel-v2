/**
 * Anime library lists (src/core/anime/lists.ts + service.ts): the five fixed lists became user lists (make, rename,
 * reorder, delete with a move target), with a versioned migration of old library files (memberships 1:1, nothing
 * lost), and each wiring proved: Add to Library's default, the auto-moves (play → Watching, finished → Completed),
 * update checks and New Episodes ("Check for New Episodes" per list), auto-download (per-list flag), migrate to
 * another source, backups (merge unions lists; old backups restore), the demo dispatch. FAKE site, memory stores.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeEntry, AnimeLibraryEntry, AnimeListInfo } from '../src/core/anime/contract.ts';
import { ANIME_LISTS_VERSION, ANIME_STARTER_LISTS, applyListEdits, listFlag, upgradeAnimeLibrary, type AnimeLibraryFile } from '../src/core/anime/lists.ts';
import { restoreBackup } from '../src/core/backup/sections.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';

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

const ADAPTER = readFileSync(path.join(import.meta.dirname, 'fixtures', 'anime-demo', 'demo-site.js'), 'utf8');
const RECENT = `      async recent() {\n        return (await api('/recent')).items;\n      },\n`;
const NO_FEED = ADAPTER.replace("id: 'demo-site'", "id: 'no-feed'").replace(RECENT, '');

function setup(synced = store()) {
  let now = Date.UTC(2026, 11, 11, 12);
  const svc = createAnimeService({
    local: store(),
    synced,
    get: (url) => {
      const p = new URL(url).pathname;
      const json = (v: unknown) => Promise.resolve({ status: 200, url, text: JSON.stringify(v), headers: {} });
      if (p === '/recent') return json({ items: [] });
      const m = /^\/show\/([^/]+)\/episodes$/.exec(p);
      if (m) return json({ items: [1, 2, 3].map((n) => ({ number: n, title: `Ep ${n}` })) });
      if (/^\/show\/[^/]+$/.test(p)) return json({ key: p.split('/')[2], title: { english: 'Target' }, ids: {} });
      return Promise.resolve({ status: 404, url, text: '', headers: {} });
    },
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => now,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
  });
  return { svc, synced, tick: (ms: number) => (now += ms) };
}

const entry = (k: string, status: AnimeEntry['status'] = 'RELEASING', episodes?: number): AnimeEntry => ({ key: k, title: { english: `Show ${k}` }, ids: { mal: 5 }, status, ...(episodes ? { episodes } : {}) });
const row = (key: string, list: string): AnimeLibraryEntry => ({ sourceId: 'demo-site', key, name: key, title: { english: key }, ids: {}, list, addedAt: 1, watched: 0 });
/** An anime/library.json as every version before lists wrote it. */
const OLD_FILE = (): AnimeLibraryFile => ({
  schemaVersion: 1,
  entries: Object.fromEntries(['watching', 'planning', 'completed', 'paused', 'dropped'].map((l) => [`demo-site\u0001${l}-show`, row(`${l}-show`, l)])),
});
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const lists = async (svc: ReturnType<typeof setup>['svc']): Promise<AnimeListInfo[]> => (await svc.libraryGet()).lists;
const where = async (svc: ReturnType<typeof setup>['svc']): Promise<Record<string, string>> => Object.fromEntries((await svc.libraryGet()).entries.map((e) => [e.key, e.list]));

describe('lists migration (lists version 0 → 1)', () => {
  it('an old library gets the five starting lists, every show keeps its list 1:1, and it is idempotent', () => {
    const f = OLD_FILE();
    expect(upgradeAnimeLibrary(f)).toBe(true);
    expect(f.listsVersion).toBe(ANIME_LISTS_VERSION);
    expect(f.lists?.map((l) => [l.id, l.name, l.updates, l.autoDownload])).toEqual([
      ['watching', 'Watching', true, true],
      ['planning', 'Plan to Watch', true, false],
      ['completed', 'Completed', true, false],
      ['paused', 'Paused', true, false],
      ['dropped', 'Dropped', false, false],
    ]);
    expect(Object.values(f.entries).map((e) => `${e.key}:${e.list}`)).toEqual(['watching-show:watching', 'planning-show:planning', 'completed-show:completed', 'paused-show:paused', 'dropped-show:dropped']);
    expect(upgradeAnimeLibrary(f)).toBe(false);
    expect(Object.keys(f.entries)).toHaveLength(5);
  });

  it('a show on a list the file lacks gets it back (a starting list by its id, else "Restored"); a broken one goes to Plan to Watch', () => {
    const f: AnimeLibraryFile = {
      schemaVersion: 1,
      listsVersion: 1,
      lists: [{ id: 'mine', name: 'Mine', updates: true, autoDownload: false }],
      entries: { a: row('a', 'paused'), b: row('b', 'lgone'), c: { ...row('c', ''), list: 7 as unknown as string } },
    };
    upgradeAnimeLibrary(f);
    expect(f.lists?.map((l) => `${l.id}:${l.name}`)).toEqual(['mine:Mine', 'paused:Paused', 'lgone:Restored']);
    // No Plan to Watch in this file: a show with no usable list goes to the first list.
    expect(f.entries['c']?.list).toBe('mine');
  });

  it('a damaged lists field: duplicates, bad ids and names cleaned, never empty', () => {
    const f = { schemaVersion: 1, listsVersion: 1, lists: [{ id: 'x', name: 'A' }, { id: 'x', name: 'B' }, { id: 'y', name: 'a' }, { id: 'bad id!', name: 'C' }, 'junk'], entries: {} } as unknown as AnimeLibraryFile;
    upgradeAnimeLibrary(f);
    expect(f.lists?.map((l) => `${l.id}:${l.name}:${l.updates}:${l.autoDownload}`)).toEqual(['x:A:true:false', 'y:a 2:true:false']);
    const empty = { schemaVersion: 1, listsVersion: 1, lists: [], entries: {} } as AnimeLibraryFile;
    upgradeAnimeLibrary(empty);
    expect(empty.lists?.map((l) => l.id)).toEqual(['watching', 'planning', 'completed', 'paused', 'dropped']);
  });

  it('the engine reads an old file, answers the lists, and writes them with its next change (older apps still read it: schemaVersion 1)', async () => {
    const synced = store();
    synced.files.set('anime/library.json', JSON.stringify(OLD_FILE()));
    const { svc } = setup(synced);
    expect((await lists(svc)).map((l) => l.id)).toEqual(['watching', 'planning', 'completed', 'paused', 'dropped']);
    expect(await where(svc)).toEqual({ 'watching-show': 'watching', 'planning-show': 'planning', 'completed-show': 'completed', 'paused-show': 'paused', 'dropped-show': 'dropped' });
    await svc.setList('demo-site', 'paused-show', 'watching');
    await flush();
    const disk = JSON.parse(synced.files.get('anime/library.json') ?? '{}') as AnimeLibraryFile;
    expect(disk.schemaVersion).toBe(1);
    expect(disk.listsVersion).toBe(1);
    expect(disk.lists).toHaveLength(5);
    expect(Object.keys(disk.entries)).toHaveLength(5);
  });
});

describe('making, renaming, reordering and deleting lists', () => {
  it('rename keeps the id (and the shows); reorder; a new list keeps the screen’s id; delete moves the shows to the picked list', async () => {
    const synced = store();
    synced.files.set('anime/library.json', JSON.stringify(OLD_FILE()));
    const { svc } = setup(synced);
    const start = await lists(svc);
    const renamed = start.map((l) => (l.id === 'planning' ? { ...l, name: 'Backlog' } : l));
    const next = [renamed[1], renamed[0], ...renamed.slice(2), { id: 'lrewatch', name: 'Rewatch', updates: true, autoDownload: true }] as AnimeListInfo[];
    let lib = await svc.setLists(next);
    expect(lib.lists.map((l) => `${l.id}:${l.name}`)).toEqual(['planning:Backlog', 'watching:Watching', 'completed:Completed', 'paused:Paused', 'dropped:Dropped', 'lrewatch:Rewatch']);
    expect((await where(svc))['planning-show']).toBe('planning');
    await svc.setList('demo-site', 'completed-show', 'lrewatch');
    // Delete Paused and Rewatch: Paused's show goes to Watching, Rewatch's to Backlog. Nothing leaves the library.
    lib = await svc.setLists(lib.lists.filter((l) => l.id !== 'paused' && l.id !== 'lrewatch'), { paused: 'watching', lrewatch: 'planning' });
    expect(lib.entries).toHaveLength(5);
    expect(await where(svc)).toMatchObject({ 'paused-show': 'watching', 'completed-show': 'planning' });
    // A move target that no longer exists: the first list.
    await svc.setLists(lib.lists.filter((l) => l.id !== 'dropped'), { dropped: 'paused' });
    expect((await where(svc))['dropped-show']).toBe('planning');
  });

  it('refuses no lists, empty or duplicate names, and an unknown list for a show', async () => {
    const { svc } = setup();
    await expect(svc.setLists([])).rejects.toThrow('at least one');
    await expect(svc.setLists([{ name: '  ' }])).rejects.toThrow('needs a name');
    await expect(svc.setLists([{ name: 'A' }, { name: 'a' }])).rejects.toThrow('same name');
    await svc.add({ code: ADAPTER });
    await svc.libraryAdd('demo-site', entry('s'));
    await expect(svc.setList('demo-site', 's', 'nope')).rejects.toThrow('lists');
    // A new list without an id gets one of its own (never a starting list's id).
    const lib = await svc.setLists([{ name: 'Only' }]);
    expect(lib.lists).toHaveLength(1);
    expect(lib.lists[0]?.id).toMatch(/^l/);
    expect(lib.entries[0]?.list).toBe(lib.lists[0]?.id);
  });

  it('applyListEdits: an edit naming a starting id that was deleted gets a fresh id', () => {
    const f: AnimeLibraryFile = { schemaVersion: 1, listsVersion: 1, lists: [{ id: 'mine', name: 'Mine', updates: true, autoDownload: false }], entries: {} };
    applyListEdits(f, [{ id: 'mine', name: 'Mine' }, { id: 'watching', name: 'Watching again' }], undefined, 5);
    expect(f.lists?.[1]?.id).not.toBe('watching');
  });
});

describe('the lists drive the library rules', () => {
  it('Add to Library: the given list, else Plan to Watch, else the first list; already watched → Watching while it exists', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER });
    expect((await svc.libraryAdd('demo-site', entry('a'))).list).toBe('planning');
    const l = await svc.setLists([...(await lists(svc)), { id: 'lfav', name: 'Favourites' }]);
    expect((await svc.libraryAdd('demo-site', entry('b'), 'lfav')).list).toBe('lfav');
    expect((await svc.libraryAdd('demo-site', entry('c'), 'missing')).list).toBe('planning');
    await svc.setLists(l.lists.filter((x) => x.id !== 'planning' && x.id !== 'watching'), { planning: 'lfav', watching: 'lfav' });
    expect((await svc.libraryAdd('demo-site', entry('d'))).list).toBe('completed');
    // Played before it was added, but there's no Watching any more: the default list.
    await svc.progressSet({ sourceId: 'demo-site', key: 'e', episode: 1, position: 10, duration: 1440 });
    expect((await svc.libraryAdd('demo-site', entry('e'))).list).toBe('completed');
  });

  it('play moves Plan to Watch → Watching and a finished show → Completed, also after a rename; not once those lists are gone', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER });
    await svc.setLists((await lists(svc)).map((l) => (l.id === 'watching' ? { ...l, name: 'Now' } : l)));
    await svc.libraryAdd('demo-site', entry('a', 'FINISHED', 3), 'planning');
    await svc.progressSet({ sourceId: 'demo-site', key: 'a', episode: 1, position: 10, duration: 1440 });
    expect((await where(svc))['a']).toBe('watching');
    await svc.progressMark('demo-site', 'a', [1, 2, 3], true);
    expect((await where(svc))['a']).toBe('completed');

    const cur = await lists(svc);
    await svc.setLists([...cur.filter((l) => l.id !== 'watching' && l.id !== 'completed'), { id: 'lmine', name: 'Mine' }]);
    await svc.libraryAdd('demo-site', entry('b', 'FINISHED', 3), 'planning');
    await svc.progressSet({ sourceId: 'demo-site', key: 'b', episode: 1, position: 10, duration: 1440 });
    expect((await where(svc))['b']).toBe('planning');
  });

  it('update checks and New Episodes skip lists with Check for New Episodes off (Dropped at the start), whatever their name', async () => {
    const { svc } = setup();
    await svc.add({ code: NO_FEED });
    await svc.libraryAdd('no-feed', entry('w'), 'watching');
    await svc.libraryAdd('no-feed', entry('d'), 'dropped');
    expect((await svc.updateUnits()).map((u) => u.id)).toEqual(['no-feed\u0001w']);
    const l = await lists(svc);
    await svc.setLists([...l.map((x) => (x.id === 'dropped' ? { ...x, updates: true } : x.id === 'watching' ? { ...x, updates: false } : x)), { id: 'lquiet', name: 'Quiet', updates: false }]);
    await svc.libraryAdd('no-feed', entry('q'), 'lquiet');
    expect((await svc.updateUnits()).map((u) => u.id)).toEqual(['no-feed\u0001d']);
    expect(listFlag(undefined, 'dropped', 'updates')).toBe(false);
    expect(listFlag(undefined, 'watching', 'autoDownload')).toBe(true);
  });

  it('auto-download: the setting covers lists with Auto-Download on (Watching at the start); a show’s own choice still wins', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER });
    await svc.setSettings({ autoDownload: true });
    await svc.libraryAdd('demo-site', entry('w'), 'watching');
    await svc.libraryAdd('demo-site', entry('p'), 'planning');
    const ref = (k: string): string => `demo-site\u0001${k}`;
    expect((await svc.animeAutoDownloadNew(ref('w'), [4])).queued).toEqual([4]);
    expect((await svc.animeAutoDownloadNew(ref('p'), [4])).reason).toBe('off');
    // Turn it off for Watching, on for a list of the user's own.
    const l = await lists(svc);
    await svc.setLists([...l.map((x) => (x.id === 'watching' ? { ...x, autoDownload: false } : x)), { id: 'lsave', name: 'Save', updates: true, autoDownload: true }]);
    await svc.libraryAdd('demo-site', entry('s'), 'lsave');
    expect((await svc.animeAutoDownloadNew(ref('w'), [5])).reason).toBe('off');
    expect((await svc.animeAutoDownloadNew(ref('s'), [5])).queued).toEqual([5]);
    await svc.prefsSet('demo-site', 'p', { autoDownload: true });
    expect((await svc.animeAutoDownloadNew(ref('p'), [6])).queued).toEqual([6]);
  });

  it('migrate to another source keeps the show on its own list', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER });
    await svc.add({ code: NO_FEED });
    await svc.setLists([...(await lists(svc)), { id: 'lmine', name: 'Mine' }]);
    await svc.libraryAdd('demo-site', entry('m'), 'lmine');
    await svc.migrate({ from: { sourceId: 'demo-site', key: 'm' }, to: { sourceId: 'no-feed', entry: entry('m2') } });
    const e = (await svc.libraryGet()).entries.find((x) => x.key === 'm2');
    expect(e).toMatchObject({ sourceId: 'no-feed', list: 'lmine' });
  });
});

describe('backups', () => {
  const stores = () => ({ synced: store(), local: store() });

  it('a merge unions the lists by id (this phone’s order first); a show whose list neither side has gets it back on load', async () => {
    const phone = stores();
    phone.synced.files.set(
      'anime/library.json',
      JSON.stringify({ schemaVersion: 1, listsVersion: 1, lists: [{ id: 'watching', name: 'Now', updates: true, autoDownload: true }, { id: 'lphone', name: 'Phone', updates: true, autoDownload: false }], entries: { 'demo-site\u0001a': row('a', 'watching') } }),
    );
    const backup = { schemaVersion: 1, anime: { 'synced/anime/library.json': { schemaVersion: 1, listsVersion: 1, lists: [{ id: 'lold', name: 'Old', updates: false, autoDownload: false }, { id: 'watching', name: 'Watching', updates: true, autoDownload: true }], entries: { 'demo-site\u0001b': row('b', 'lold'), 'demo-site\u0001c': row('c', 'paused') } } } };
    await restoreBackup(phone, backup, 'merge');
    const merged = JSON.parse(phone.synced.files.get('anime/library.json') ?? '{}') as AnimeLibraryFile;
    expect(merged.lists?.map((l) => `${l.id}:${l.name}`)).toEqual(['watching:Now', 'lphone:Phone', 'lold:Old']);
    const { svc } = setup(phone.synced);
    expect(await where(svc)).toEqual({ a: 'watching', b: 'lold', c: 'paused' });
    expect((await lists(svc)).map((l) => l.id)).toEqual(['watching', 'lphone', 'lold', 'paused']);
  });

  it('an old backup (no lists) restores with Replace and Merge: every show on its old list', async () => {
    const oldBackup = { schemaVersion: 1, anime: { 'synced/anime/library.json': OLD_FILE() } };
    for (const mode of ['replace', 'merge'] as const) {
      const phone = stores();
      phone.synced.files.set('anime/library.json', JSON.stringify({ schemaVersion: 1, listsVersion: 1, lists: [{ id: 'lnew', name: 'New', updates: true, autoDownload: false }], entries: { 'demo-site\u0001z': row('z', 'lnew') } }));
      await restoreBackup(phone, oldBackup, mode);
      const { svc } = setup(phone.synced);
      const w = await where(svc);
      expect(w).toMatchObject({ 'watching-show': 'watching', 'planning-show': 'planning', 'completed-show': 'completed', 'paused-show': 'paused', 'dropped-show': 'dropped' });
      expect(Object.keys(w)).toHaveLength(mode === 'merge' ? 6 : 5);
      const ids = (await lists(svc)).map((l) => l.id);
      for (const s of ANIME_STARTER_LISTS) expect(ids).toContain(s.id);
    }
  });
});

describe('demo dispatch', () => {
  it('the demo answers anime.library.setLists with the same engine (no network)', () => {
    const demo = readFileSync(path.join(import.meta.dirname, '..', 'src', 'ui', 'anime', 'demo.ts'), 'utf8');
    const core = readFileSync(path.join(import.meta.dirname, '..', 'src', 'core', 'core.ts'), 'utf8');
    expect(demo).toContain("'anime.library.setLists': () => s.setLists(");
    expect(core).toContain("'anime.library.setLists': (args) => aw((a) => a.setLists(");
  });
});
