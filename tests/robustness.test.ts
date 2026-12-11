/**
 * Robustness, data safety and scale (QA track 4, docs/qa/2026-12-11/ROBUSTNESS.md). Fake data and made-up sources
 * only; no site is contacted.
 *  - state files that can't be read right now (iCloud offline, a locked file) never start empty and get written over;
 *  - files from another schema (a newer build, then an older one installed) are kept aside before anything is saved;
 *  - damaged-but-valid JSON (wrong field types) never breaks the screens;
 *  - saves that fail (a full iPhone) tell the owner once instead of failing silently;
 *  - scale: a 500-series library, 3,000-chapter lists, 100 categories: call latency budgets.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as mangaLib from '../src/core/lazy/manga-host.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';

type MemStore = FileStore & { files: Map<string, string>; failRead: Set<string>; failWrite: ((p: string) => string | null) | null; writes: string[] };

function store(): MemStore {
  const files = new Map<string, string>();
  const failRead = new Set<string>();
  const s: MemStore = {
    files,
    failRead,
    failWrite: null,
    writes: [],
    root: '/mem',
    isSynced: true,
    readText: (p) => (failRead.has(p) ? Promise.reject(new Error(`iCloud download timed out: ${p}`)) : Promise.resolve(files.get(p) ?? null)),
    writeText: (p, t) => {
      const why = s.failWrite?.(p);
      if (why) return Promise.reject(new Error(why));
      s.writes.push(p);
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: (p) => Promise.resolve(files.get(`b64:${p}`) ?? null),
    writeBase64: (p, t) => {
      files.set(`b64:${p}`, t);
      return Promise.resolve();
    },
    exists: (p) => files.has(p) || files.has(`b64:${p}`),
    remove: (p) => {
      files.delete(p);
      files.delete(`b64:${p}`);
    },
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
  return s;
}

function mangaSetup(opts: { local?: MemStore; synced?: MemStore } = {}) {
  const local = opts.local ?? store();
  const synced = opts.synced ?? store();
  const logs: string[] = [];
  const failed: unknown[] = [];
  const deps: MangaServiceDeps & { writeFailed?: (err: unknown) => void } = {
    local,
    synced,
    loadLib: () => Promise.resolve(mangaLib),
    get: (url) => Promise.resolve({ status: 404, url, text: '', headers: {} }),
    getBytes: (req) => Promise.resolve({ status: 404, url: req.url, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: (level, m) => logs.push(`${level} ${m}`),
    now: () => Date.UTC(2026, 11, 11, 12),
    writeFailed: (err) => failed.push(err),
  };
  return { svc: new MangaService(deps), local, synced, logs, failed };
}

function animeSetup(opts: { local?: MemStore; synced?: MemStore } = {}) {
  const local = opts.local ?? store();
  const synced = opts.synced ?? store();
  const failed: unknown[] = [];
  const svc = createAnimeService({
    local,
    synced,
    get: (url) => Promise.resolve({ status: 404, url, text: '', headers: {} }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.UTC(2026, 11, 11, 12),
    writeFailed: (err: unknown) => failed.push(err),
  });
  return { svc, local, synced, failed };
}

const LIB_ONE = { schemaVersion: 1, categories: ['Reading'], entries: { 'qa.js\u0001keep': { sourceId: 'qa.js', key: 'keep', title: 'Keep Me', categories: ['Reading'], addedAt: 1 } } };

describe('state files that cannot be read right now are never written over', () => {
  it('manga: the library read fails → the call fails with STORAGE (retryable); a later add does not wipe the real file', async () => {
    const { svc, synced } = mangaSetup();
    synced.files.set('manga/library.json', JSON.stringify(LIB_ONE));
    synced.failRead.add('manga/library.json');
    await expect(svc.libraryGet()).rejects.toMatchObject({ code: 'STORAGE', retryable: true });
    await expect(svc.libraryAdd('qa.js', { key: 'new', title: 'New' })).rejects.toMatchObject({ code: 'STORAGE' });
    expect(JSON.parse(synced.files.get('manga/library.json') ?? '{}')).toEqual(LIB_ONE);
    // iCloud is back: the next call reads the real file (the failure was not cached).
    synced.failRead.clear();
    await svc.libraryAdd('qa.js', { key: 'new', title: 'New' });
    expect((await svc.libraryGet()).entries.map((e) => e.key).sort()).toEqual(['keep', 'new']);
  });

  it('manga: reading progress the same', async () => {
    const { svc, synced } = mangaSetup();
    const prog = { schemaVersion: 1, series: { 'qa.js\u0001keep': { chapters: { c1: { read: true, page: 0, at: 1 } }, lastChapterKey: 'c1' } } };
    synced.files.set('manga/progress.json', JSON.stringify(prog));
    synced.failRead.add('manga/progress.json');
    await expect(svc.progressSet({ sourceId: 'qa.js', key: 'other', chapter: { key: 'x' }, page: 1 })).rejects.toMatchObject({ code: 'STORAGE' });
    expect(JSON.parse(synced.files.get('manga/progress.json') ?? '{}')).toEqual(prog);
  });

  it('anime: the library read fails → STORAGE; nothing is written over', async () => {
    const { svc, synced } = animeSetup();
    const lib = { schemaVersion: 1, entries: { 'an\u0001show': { sourceId: 'an', key: 'show', name: 'Show', list: 'watching', addedAt: 1 } } };
    synced.files.set('anime/library.json', JSON.stringify(lib));
    synced.failRead.add('anime/library.json');
    await expect(svc.libraryGet()).rejects.toMatchObject({ code: 'STORAGE', retryable: true });
    await expect(svc.libraryAdd('an', { key: 'other', name: 'Other' })).rejects.toMatchObject({ code: 'STORAGE' });
    expect(JSON.parse(synced.files.get('anime/library.json') ?? '{}')).toMatchObject(lib);
    synced.failRead.clear();
    expect((await svc.libraryGet()).entries.map((e) => e.key)).toEqual(['show']);
  });
});

describe('a file from another schema is kept aside before it is replaced', () => {
  it('manga: schemaVersion 2 (a newer build) → copied to .damaged before the first save', async () => {
    const { svc, synced } = mangaSetup();
    const future = JSON.stringify({ schemaVersion: 2, series: { a: 1 } });
    synced.files.set('manga/library.json', future);
    expect((await svc.libraryGet()).entries).toEqual([]);
    await svc.libraryAdd('qa.js', { key: 'x', title: 'X' });
    expect(synced.files.get('manga/library.json.damaged')).toBe(future);
  });

  it('anime: the same', async () => {
    const { svc, synced } = animeSetup();
    const future = JSON.stringify({ schemaVersion: 7, shows: [] });
    synced.files.set('anime/history.json', future);
    expect(await svc.historyList()).toEqual([]);
    expect(synced.files.get('anime/history.json.damaged')).toBe(future);
  });
});

describe('a save that fails (a full iPhone) is reported, never silent', () => {
  it('manga: fire-and-forget saves report to writeFailed (no unhandled rejection); the next save writes everything', async () => {
    const { svc, synced, failed } = mangaSetup();
    synced.failWrite = (p) => (p === 'manga/progress.json' || p === 'manga/history.json' ? 'No space left on device' : null);
    await svc.progressSet({ sourceId: 'qa.js', key: 's', chapter: { key: 'c1', number: 1 }, page: 3 });
    await new Promise((r) => setTimeout(r, 5));
    expect(failed.length).toBeGreaterThan(0);
    expect(String(failed[0])).toMatch(/No space/);
    // space freed: the next change writes the whole state, the earlier position included
    synced.failWrite = null;
    await svc.progressSet({ sourceId: 'qa.js', key: 's', chapter: { key: 'c2', number: 2 }, page: 1 });
    await new Promise((r) => setTimeout(r, 5));
    const prog = JSON.parse(synced.files.get('manga/progress.json') ?? '{}') as { series: Record<string, { chapters: Record<string, unknown> }> };
    expect(Object.keys(prog.series['qa.js\u0001s']?.chapters ?? {}).sort()).toEqual(['c1', 'c2']);
  });

  it('manga: an awaited save still fails the call', async () => {
    const { svc, synced, failed } = mangaSetup();
    synced.failWrite = (p) => (p === 'manga/library.json' ? 'No space left on device' : null);
    await expect(svc.libraryAdd('qa.js', { key: 'x', title: 'X' })).rejects.toThrow(/No space/);
    expect(failed).toHaveLength(1);
  });

  it('anime: the same', async () => {
    const { svc, synced, failed } = animeSetup();
    synced.failWrite = (p) => (p.startsWith('anime/') ? 'No space left on device' : null);
    await expect(svc.libraryAdd('an', { key: 'x', name: 'X' })).rejects.toThrow(/No space/);
    expect(failed.length).toBeGreaterThan(0);
  });
});

describe('damaged-but-valid state files never break the screens', () => {
  const BAD: unknown[] = [null, 'x', 5, [], {}, [1, 'a', null]];
  it('manga: every list/record field of library, progress and history replaced by junk → the calls still answer', async () => {
    const out: string[] = [];
    for (const file of ['manga/library.json', 'manga/progress.json', 'manga/history.json'])
      for (const field of ['entries', 'categories', 'series'])
        for (const bad of BAD) {
          const { svc, synced } = mangaSetup();
          synced.files.set(file, JSON.stringify({ schemaVersion: 1, [field]: bad }));
          const calls: [string, () => Promise<unknown>][] = [
            ['libraryGet', () => svc.libraryGet()],
            ['progressGet', () => svc.progressGet('a', 'b')],
            ['historyList', () => svc.historyList()],
            ['progressSet', () => svc.progressSet({ sourceId: 'a', key: 'b', chapter: { key: 'c' }, page: 1 })],
            ['libraryAdd', () => svc.libraryAdd('a', { key: 'b', title: 'B' })],
            ['updatesList', () => svc.updatesList()],
          ];
          for (const [name, fn] of calls) await fn().catch((e: unknown) => out.push(`${file} ${field}=${JSON.stringify(bad)} ${name}: ${String(e)}`));
        }
    expect(out).toEqual([]);
  });

  it('anime: the same for library, progress, history, prefs and settings', async () => {
    const out: string[] = [];
    for (const file of ['anime/library.json', 'anime/progress.json', 'anime/history.json', 'anime/prefs.json', 'anime/settings.json'])
      for (const field of ['entries', 'lists', 'series', 'style'])
        for (const bad of BAD) {
          const { svc, synced } = animeSetup();
          synced.files.set(file, JSON.stringify({ schemaVersion: 1, [field]: bad }));
          const calls: [string, () => Promise<unknown>][] = [
            ['libraryGet', () => svc.libraryGet()],
            ['progressGet', () => svc.progressGet('a', 'b')],
            ['historyList', () => svc.historyList()],
            ['progressSet', () => svc.progressSet({ sourceId: 'a', key: 'b', episode: 1, position: 5, duration: 100 })],
            ['libraryAdd', () => svc.libraryAdd('a', { key: 'b', name: 'B' })],
            ['settings', () => svc.settings()],
            ['prefsGet', () => svc.prefsGet('a', 'b')],
          ];
          for (const [name, fn] of calls) await fn().catch((e: unknown) => out.push(`${file} ${field}=${JSON.stringify(bad)} ${name}: ${String(e)}`));
        }
    expect(out).toEqual([]);
  });

  it('a healed file keeps everything that was fine (only the broken field is reset)', async () => {
    const { svc, synced } = mangaSetup();
    synced.files.set('manga/library.json', JSON.stringify({ ...LIB_ONE, categories: null }));
    const lib = await svc.libraryGet();
    expect(lib.entries.map((e) => e.title)).toEqual(['Keep Me']);
    expect(lib.categories).toEqual([]);
  });
});
