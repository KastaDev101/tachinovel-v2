/**
 * Manhwa › More › Import from Tachimanga (src/core/manga/tachimanga.ts, sqlite.ts, MangaService.importTachimanga):
 * a SYNTHETIC Tachimanga backup built here (a SQLite database with Tachimanga's tables and columns, inside
 * contents.zip inside a ZIP64-style .tmb, the way Tachimanga writes it) is read, matched to installed sources through
 * the packed map + the adapter's fromTachimanga, unmatched series are kept as "Source missing", and imported reads
 * move onto the source's own chapter keys once its chapter list loads. Fake titles and sites only.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { applyTachimanga, readTachimanga, type TachimangaDump, type TmImportState } from '../src/core/manga/tachimanga.ts';
import { SqliteFile } from '../src/core/manga/sqlite.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';

/** Tachimanga's source ids are 64-bit and don't fit a JS number. */
const SRC_KNOWN = 9_100_000_000_000_000_001n;
const SRC_OTHER = 7_200_000_000_000_000_002n;
const LONG_TITLE = `Very Long Fake Title ${'x'.repeat(5000)}`;

let dir: string;
let dbBytes: Uint8Array;

/** The tables and columns the importer reads, as Tachimanga creates them (plus a few it ignores). */
function buildDb(file: string): void {
  const db = new DatabaseSync(file);
  db.exec(`PRAGMA page_size = 4096;
    CREATE TABLE Manga (id INTEGER PRIMARY KEY AUTOINCREMENT, url VARCHAR(2048) NOT NULL, title VARCHAR(512) NOT NULL, initialized BOOLEAN DEFAULT 0,
      artist VARCHAR(64), author VARCHAR(64), description VARCHAR(4096), genre VARCHAR(1024), status INT DEFAULT 0, thumbnail_url VARCHAR(2048),
      in_library BOOLEAN DEFAULT 0, in_library_at BIGINT DEFAULT 0, source BIGINT NOT NULL, real_url VARCHAR(2048), memo VARCHAR(4096));
    CREATE TABLE Chapter (id INTEGER PRIMARY KEY AUTOINCREMENT, url VARCHAR(2048) NOT NULL, name VARCHAR(512) NOT NULL, date_upload BIGINT DEFAULT 0,
      chapter_number FLOAT DEFAULT -1, scanlator VARCHAR(128), read BOOLEAN DEFAULT 0, bookmark BOOLEAN DEFAULT 0, last_page_read INT DEFAULT 0,
      last_read_at BIGINT DEFAULT 0, manga INT NOT NULL);
    CREATE TABLE History (id INTEGER PRIMARY KEY AUTOINCREMENT, manga_id INT NOT NULL, last_chapter_id INT NOT NULL, last_read_at BIGINT DEFAULT 0,
      last_chapter_name VARCHAR(512), is_delete INT DEFAULT 0);
    CREATE TABLE Category (id INTEGER PRIMARY KEY AUTOINCREMENT, name VARCHAR(64) NOT NULL, "order" INT DEFAULT 0, is_default BOOLEAN DEFAULT 0, is_delete INT DEFAULT 0);
    CREATE TABLE CategoryManga (id INTEGER PRIMARY KEY AUTOINCREMENT, category INT NOT NULL, manga INT NOT NULL);`);
  const manga = db.prepare('INSERT INTO Manga (id, url, title, author, artist, status, thumbnail_url, in_library, in_library_at, source, real_url, memo) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)');
  // 1: known source, in the library, a category; 2: unknown source, in the library; 3: known source, not in the
  // library but read (and in history); 4: browsed only (left out); 5: known source, very long title (overflow pages)
  manga.run(1, '/series/alpha', 'Fake Alpha', 'Writer A', 'Artist B, Writer A', 1, 'https://img.example.test/a.jpg', 1, 1_700_000_000, SRC_KNOWN, 'https://site.example.test/series/alpha', '{"slug":"alpha"}');
  manga.run(2, '/m/beta', 'Fake Beta', null, null, 2, null, 1, 1_700_000_100, SRC_OTHER, null, '');
  manga.run(3, '/series/gamma', 'Fake Gamma', null, null, 0, null, 0, 0, SRC_KNOWN, null, null);
  manga.run(4, '/series/delta', 'Fake Delta', null, null, 0, null, 0, 0, SRC_KNOWN, null, null);
  manga.run(5, '/series/epsilon', LONG_TITLE, null, null, 6, null, 1, 1_700_000_200, SRC_KNOWN, null, null);
  const ch = db.prepare('INSERT INTO Chapter (id, url, name, chapter_number, read, last_page_read, last_read_at, manga) VALUES (?,?,?,?,?,?,?,?)');
  let id = 1;
  // enough rows for interior table pages
  for (let n = 1; n <= 400; n++) ch.run(id++, `/series/alpha/c${n}`, `Chapter ${n}`, n, n <= 3 ? 1 : 0, n === 4 ? 7 : 0, n <= 4 ? 1_700_001_000 + n : 0, 1);
  ch.run(id++, '/m/beta/1', 'Prologue', -1, 1, 0, 1_700_002_000, 2);
  ch.run(id++, '/m/beta/2', 'Episode 2', 2, 0, 3, 1_700_002_100, 2);
  ch.run(id++, '/series/gamma/c1', 'Chapter 1', 1, 1, 0, 1_700_003_000, 3);
  ch.run(id, '/series/delta/c1', 'Chapter 1', 1, 0, 0, 0, 4);
  const h = db.prepare('INSERT INTO History (manga_id, last_chapter_id, last_read_at, last_chapter_name, is_delete) VALUES (?,?,?,?,?)');
  h.run(1, 4, 1_700_001_004, 'Chapter 4', 0);
  h.run(2, 402, 1_700_002_100, 'Episode 2', 0);
  h.run(3, 403, 1_700_003_000, 'Chapter 1', 1);
  db.prepare('INSERT INTO Category (id, name, "order", is_default, is_delete) VALUES (?,?,?,?,?)').run(1, 'Default', 0, 1, 0);
  db.prepare('INSERT INTO Category (id, name, "order", is_default, is_delete) VALUES (?,?,?,?,?)').run(2, 'Weekly', 1, 0, 0);
  db.prepare('INSERT INTO Category (id, name, "order", is_default, is_delete) VALUES (?,?,?,?,?)').run(3, 'Gone', 2, 0, 1);
  db.prepare('INSERT INTO CategoryManga (category, manga) VALUES (?,?)').run(2, 1);
  db.prepare('INSERT INTO CategoryManga (category, manga) VALUES (?,?)').run(3, 2);
  db.close();
}

/** A zip the way Tachimanga writes it: data descriptors, 0xFFFFFFFF sizes in the directory, real ones in the 0x0001 extra. */
function zip64(files: Record<string, Uint8Array>): Uint8Array {
  const parts: Buffer[] = [];
  const dirs: Buffer[] = [];
  let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const nm = Buffer.from(name, 'utf8');
    const comp = deflateRawSync(data);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(45, 4);
    local.writeUInt16LE(0x08, 6);
    local.writeUInt16LE(8, 8);
    const desc = Buffer.alloc(24);
    desc.writeUInt32LE(0x08074b50, 0);
    desc.writeUInt32LE(crc, 4);
    desc.writeBigUInt64LE(BigInt(comp.length), 8);
    desc.writeBigUInt64LE(BigInt(data.length), 16);
    local.writeUInt16LE(nm.length, 26);
    parts.push(local, nm, comp, desc);
    const extra = Buffer.alloc(20);
    extra.writeUInt16LE(0x0001, 0);
    extra.writeUInt16LE(16, 2);
    extra.writeBigUInt64LE(BigInt(data.length), 4);
    extra.writeBigUInt64LE(BigInt(comp.length), 12);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(45, 4);
    cd.writeUInt16LE(45, 6);
    cd.writeUInt16LE(0x08, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(0xffffffff, 20);
    cd.writeUInt32LE(0xffffffff, 24);
    cd.writeUInt16LE(nm.length, 28);
    cd.writeUInt16LE(extra.length, 30);
    cd.writeUInt32LE(at, 42);
    dirs.push(cd, nm, extra);
    at += local.length + nm.length + comp.length + desc.length;
  }
  const cdBuf = Buffer.concat(dirs);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, eocd]));
}

function tmb(): Uint8Array {
  const contents = zip64({ 'tachimanga.db': dbBytes, 'prefs/settings.plist': new TextEncoder().encode('<plist/>') });
  return zip64({ 'meta.json': new TextEncoder().encode('{"version":1}'), 'contents.zip': contents });
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'tn2-tmb-'));
  buildDb(path.join(dir, 'tachimanga.db'));
  dbBytes = new Uint8Array(readFileSync(path.join(dir, 'tachimanga.db')));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const empty = (): TmImportState => ({ library: { categories: [], entries: {} }, progress: { series: {} }, history: { entries: [] } });

describe('Tachimanga backup reader', () => {
  it('reads the SQLite file: interior pages, overflow, 64-bit ids, REAL columns', () => {
    const db = new SqliteFile(dbBytes);
    expect([...db.tables().keys()].sort()).toEqual(expect.arrayContaining(['category', 'categorymanga', 'chapter', 'history', 'manga']));
    const rows = [...db.select('Manga', ['id', 'title', 'source', 'missing'])];
    expect(rows).toHaveLength(5);
    expect(rows[0]).toEqual({ id: 1, title: 'Fake Alpha', source: SRC_KNOWN.toString(), missing: null });
    expect(rows[4]!.title).toBe(LONG_TITLE);
    expect([...db.select('Chapter', ['id'])]).toHaveLength(404);
  });

  it('finds the database in a .tmb (zip64, nested contents.zip) and keeps only what was read or kept', () => {
    const dump = readTachimanga(tmb());
    expect(readTachimanga(dbBytes)).toEqual(dump);
    expect(dump.manga.map((m) => m.id)).toEqual([1, 2, 3, 5]);
    expect(dump.manga[0]).toMatchObject({ source: SRC_KNOWN.toString(), url: '/series/alpha', authors: ['Writer A', 'Artist B'], status: 'ongoing', inLibrary: true, addedAt: 1_700_000_000_000, memo: { slug: 'alpha' } });
    expect(dump.manga[3]!.title).toHaveLength(300);
    expect(dump.manga[3]!.status).toBe('hiatus');
    // read chapters, the in-progress one and the history ones; unread untouched chapters are skipped
    expect(dump.chapters.filter((c) => c.manga === 1).map((c) => [c.number, c.read, c.page])).toEqual([
      [1, true, 0],
      [2, true, 0],
      [3, true, 0],
      [4, false, 7],
    ]);
    expect(dump.chapters.find((c) => c.url === '/m/beta/1')?.number).toBe(-1);
    expect(dump.categories).toEqual([
      { id: 1, name: 'Default', order: 0 },
      { id: 2, name: 'Weekly', order: 1 },
    ]);
    expect(dump.history.map((h) => [h.manga, h.at])).toEqual([
      [1, 1_700_001_004_000],
      [2, 1_700_002_100_000],
    ]);
  });

  it('refuses files that are not Tachimanga backups', () => {
    expect(() => readTachimanga(new TextEncoder().encode('{"not":"a backup"}'))).toThrow(/not a Tachimanga backup/);
    expect(() => readTachimanga(zip64({ 'readme.txt': new TextEncoder().encode('hi') }))).toThrow(/no Tachimanga library/);
  });
});

describe('applying a Tachimanga backup', () => {
  const dump = (): TachimangaDump => readTachimanga(tmb());

  it('matched series go under our source; unmatched ones are kept as Source missing with their reads', () => {
    const s = empty();
    const match = new Map([
      [1, { sourceId: 'js-demo', key: 'alpha' }],
      [3, { sourceId: 'js-demo', key: 'gamma' }],
      [5, null],
    ]);
    const sum = applyTachimanga(s, dump(), match, 1);
    expect(sum).toEqual({ imported: 4, matched: 2, unmatched: 2, unmatchedTitles: ['Fake Beta', expect.stringMatching(/^Very Long Fake Title/)], library: 3, chaptersRead: 5, history: 2, categories: 1 });
    expect(s.library.categories).toEqual(['Weekly']);
    const alpha = s.library.entries['js-demo\u0001alpha']!;
    expect(alpha).toMatchObject({ title: 'Fake Alpha', categories: ['Weekly'], addedAt: 1_700_000_000_000, lastReadAt: 1_700_001_004_000 });
    expect(alpha.origin).toBeUndefined();
    const beta = Object.values(s.library.entries).find((e) => e.title === 'Fake Beta')!;
    expect(beta).toMatchObject({ sourceId: `tm-${SRC_OTHER}`, key: '/m/beta', origin: { app: 'tachimanga', source: SRC_OTHER.toString(), url: '/m/beta' } });
    // not in Tachimanga's library: progress only, no library entry
    expect(s.library.entries['js-demo\u0001gamma']).toBeUndefined();
    expect(s.progress.series['js-demo\u0001gamma']?.chapters['/series/gamma/c1']).toMatchObject({ read: true, tm: true, number: 1 });
    const ap = s.progress.series['js-demo\u0001alpha']!;
    expect(ap.lastChapterKey).toBe('/series/alpha/c4');
    expect(ap.chapters['/series/alpha/c4']).toMatchObject({ read: false, page: 7, number: 4, tm: true });
    const bp = s.progress.series[`tm-${SRC_OTHER}\u0001/m/beta`]!;
    expect(bp.chapters['/m/beta/1']).toMatchObject({ read: true, name: 'Prologue', tm: true });
    expect(s.history.entries.map((h) => [h.title, h.chapterKey, h.page])).toEqual([
      ['Fake Beta', '/m/beta/2', 3],
      ['Fake Alpha', '/series/alpha/c4', 7],
    ]);
  });

  it('importing again never lowers progress or duplicates; existing library entries keep their details', () => {
    const s = empty();
    s.library.entries['js-demo\u0001alpha'] = { sourceId: 'js-demo', key: 'alpha', title: 'My Title', categories: ['Mine'], addedAt: 5 };
    s.library.categories = ['Mine'];
    s.progress.series['js-demo\u0001alpha'] = { chapters: { '/series/alpha/c4': { read: true, page: 0, at: 9 }, own: { read: true, page: 0, at: 2 } } };
    const match = new Map([[1, { sourceId: 'js-demo', key: 'alpha' }]]);
    applyTachimanga(s, dump(), match, 1);
    const again = applyTachimanga(s, dump(), match, 1);
    expect(again).toMatchObject({ library: 0, chaptersRead: 0, history: 0, categories: 0 });
    expect(s.library.entries['js-demo\u0001alpha']).toMatchObject({ title: 'My Title', categories: ['Mine', 'Weekly'], addedAt: 5 });
    const ch = s.progress.series['js-demo\u0001alpha']?.chapters ?? {};
    expect(ch['/series/alpha/c4']).toMatchObject({ read: true, page: 0 });
    expect(ch['/series/alpha/c4']!.tm).toBeUndefined();
    expect(ch.own).toEqual({ read: true, page: 0, at: 2 });
    expect(s.history.entries).toHaveLength(2);
  });
});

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
}

/** A fake JS adapter: its chapter keys differ from Tachimanga's URLs; fromTachimanga turns the URL into its key. */
const JS_DEMO = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'js-demo', name: 'JS Demo', site: 'https://site.example.test', version: '1.0', lang: 'en', adult: false,
  async popular() { return { items: [], hasNext: false }; },
  async latest() { return { items: [], hasNext: false }; },
  async search() { return { items: [], hasNext: false }; },
  async details(key) { return { key, title: 'Fake ' + key, genres: [] }; },
  async chapters(key) { return [1, 2, 3, 4, 5].map((n) => ({ key: key + '-' + n, name: 'Chapter ' + n, number: n })); },
  async pages() { return []; },
  async fromTachimanga(ref) { const m = /^\\/series\\/([a-z]+)$/.exec(ref.url); if (!m) return null; return m[1] === 'epsilon' ? null : m[1]; },
}; } };`;

describe('MangaService.importTachimanga', () => {
  function setup(pick: string | null) {
    const local = store();
    const synced = store();
    const logs: string[] = [];
    const bundled: Record<string, string> = {
      'index.json': JSON.stringify(['js-demo.js']),
      'js-demo.js': JS_DEMO,
      'tachimanga-map.json': JSON.stringify({ version: 1, sources: { [SRC_KNOWN.toString()]: 'js-demo', [SRC_OTHER.toString()]: 'not-installed' } }),
    };
    const deps: MangaServiceDeps = {
      local,
      synced,
      loadLib: () => Promise.resolve(lib),
      get: () => Promise.reject(new Error('offline')),
      getBytes: () => Promise.reject(new Error('offline')),
      pickFile: () => Promise.resolve(pick),
      readAbsolute: () => null,
      readAbsoluteBase64: (p) => (p === '/picked/backup.tmb' ? Buffer.from(tmb()).toString('base64') : null),
      confirm: () => Promise.resolve(true),
      log: (_l, m) => void logs.push(m),
      now: () => Date.UTC(2026, 11, 10),
      cookie: () => '',
      warmBrowser: () => Promise.resolve(),
      solveChallenge: () => Promise.resolve(true),
      readBundled: (rel: string) => bundled[rel] ?? null,
    };
    return { svc: new MangaService(deps), logs };
  }

  it('imports offline, matches through the map + adapter, keeps the rest as Source missing; reads move onto real keys later', async () => {
    const { svc, logs } = setup('/picked/backup.tmb');
    const sum = await svc.importTachimanga();
    expect(sum).toMatchObject({ imported: 4, matched: 2, unmatched: 2, library: 3, history: 2 });
    expect(sum.unmatchedTitles[0]).toBe('Fake Beta');
    // titles stay on the screen only: the log line has counts
    expect(logs.join('\n')).not.toMatch(/Fake|Long/);
    const library = await svc.libraryGet();
    const byTitle = Object.fromEntries(library.entries.map((e) => [e.title.slice(0, 20), e]));
    expect(byTitle['Fake Alpha']).toMatchObject({ sourceId: 'js-demo', key: 'alpha', categories: ['Weekly'] });
    expect(byTitle['Fake Beta']?.sourceId).toBe(`tm-${SRC_OTHER}`);
    expect(byTitle['Very Long Fake Title']).toMatchObject({ sourceId: `tm-${SRC_KNOWN}`, origin: { url: '/series/epsilon' } });

    // first chapter list: Tachimanga's URLs become the adapter's keys (by chapter number)
    const list = await svc.chapters('js-demo', { key: 'alpha', title: 'Fake Alpha' });
    // (the adapter lists oldest first; the core turns it newest first)
    expect(list.filter((c) => c.read).map((c) => c.key)).toEqual(['alpha-3', 'alpha-2', 'alpha-1']);
    const p = await svc.progressGet('js-demo', 'alpha');
    expect(p.lastChapterKey).toBe('alpha-4');
    expect(p.chapters['alpha-4']).toMatchObject({ read: false, page: 7 });
    expect(Object.keys(p.chapters).some((k) => k.startsWith('/series/'))).toBe(false);
  });

  it('a cancelled pick is a NOT_FOUND error and changes nothing', async () => {
    const { svc } = setup(null);
    await expect(svc.importTachimanga()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await svc.libraryGet()).entries).toEqual([]);
  });
});
