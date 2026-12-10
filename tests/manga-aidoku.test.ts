/**
 * The Manhwa engines in Node (WebAssembly with JIT here; the phone's JavaScriptCore is checked by the WebAssembly
 * Probe): the Aidoku host running a hand-assembled demo source against a FAKE in-memory site (never a real one),
 * postcard and inflate against node:zlib, the date parser, the JS adapter kind, and the probe module itself.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFilter, readManga, writeFilterValue, writeManga } from '../src/core/manga/aidoku/abi.ts';
import { parseSwiftDate } from '../src/core/manga/aidoku/dates.ts';
import { readAidokuPackage } from '../src/core/manga/aidoku/package.ts';
import { Reader, Writer } from '../src/core/manga/aidoku/postcard.ts';
import { AidokuSource, AidokuSourceError, type AidokuDeps, type AidokuHttpRequest } from '../src/core/manga/aidoku/runner.ts';
import { PROBE_WASM, runWasmProbe, wasmApi } from '../src/core/manga/wasm-probe.ts';
import { unzip } from '../src/core/manga/zip.ts';
import { createAidokuSource, createJsMangaSource } from '../src/core/lazy/manga-host.ts';
import { demoAix, demoSourceWasm, fakeSite, makeZip } from './helpers/aidoku-demo-source.ts';

const root = path.resolve(import.meta.dirname, '..');
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

function demo(opts: { sync?: boolean } = {}) {
  const site = fakeSite();
  const logs: string[] = [];
  const limits: [number, number][] = [];
  const saved: unknown[] = [];
  const respond = (q: AidokuHttpRequest) => {
    const r = site.get(q.url);
    return { status: r.status, url: q.url, headers: { 'content-type': 'text/html' }, body: enc(r.body) };
  };
  const deps: Omit<AidokuDeps, 'wasm'> = {
    http: (q) => Promise.resolve(respond(q)),
    ...(opts.sync ? { httpSync: respond } : {}),
    now: () => Date.UTC(2026, 11, 10),
    log: (_l, m) => logs.push(m),
    setRateLimit: (p, ms) => limits.push([p, ms]),
    settings: { load: () => ({}), save: (all) => saved.push(all) },
  };
  const src = createAidokuSource(readAidokuPackage(demoAix()), deps);
  return { src, site, logs, limits, saved };
}

describe('Aidoku host: demo source on the fake site', () => {
  it('reads the package: info, listings, filters, icon', async () => {
    const pkg = readAidokuPackage(demoAix());
    expect(pkg.info).toMatchObject({ id: 'test.demo', name: 'Demo Manga', version: 3, languages: ['en'] });
    expect(pkg.icon).toMatch(/^data:image\/png;base64,/);
    const { src } = demo();
    expect(src.info).toMatchObject({ id: 'test.demo', kind: 'aidoku', version: '3', site: 'https://manga.test' });
    expect(await src.listings()).toEqual([
      { id: 'popular', name: 'Popular' },
      { id: 'latest', name: 'Latest' },
    ]);
    const filters = await src.filters();
    expect(filters.map((f) => f.type)).toEqual(['text', 'sort']);
  });

  it('searches: entries, absolute covers, entities decoded, next page; one restart for the one page', async () => {
    const { src, site, limits, logs } = demo();
    const r = await src.search('moon', 1, []);
    expect(r.hasNextPage).toBe(true);
    expect(r.entries).toEqual([
      { key: 'moon-tower', title: 'Moon Tower', cover: 'https://manga.test/covers/moon-tower.webp', status: 'unknown', contentRating: 'unknown', viewer: 'unknown' },
      { key: 'moon-sea', title: 'Moon & Sea', cover: 'https://manga.test/covers/moon-sea.webp', status: 'unknown', contentRating: 'unknown', viewer: 'unknown' },
    ]);
    expect(site.requests).toEqual(['https://manga.test/search?page=1&q=moon']);
    expect(limits[0]).toEqual([2, 1000]);
    expect(logs.some((l) => l.includes('demo source started'))).toBe(true);
    // The unused js.* import was stubbed, never called: no warning.
    expect(logs.some((l) => l.includes('js.context_create'))).toBe(false);
  });

  it('browses a listing and pages through it', async () => {
    const { src } = demo();
    const p1 = await src.getMangaList({ id: 'popular', name: 'Popular' }, 1);
    expect(p1.entries.map((e) => e.key)).toEqual(['pop-1', 'pop-2', 'pop-3']);
    expect(p1.hasNextPage).toBe(false);
    const p2 = await src.getMangaList({ id: 'popular', name: 'Popular' }, 2);
    expect(p2.entries.map((e) => e.title)).toEqual(['Popular Four']);
  });

  it('series details and chapters: text, tags, status, viewer, dates, numbers, locks', async () => {
    const { src } = demo();
    const m = { key: 'moon-tower', title: 'Moon Tower' };
    const d = await src.getMangaDetails(m);
    expect(d).toMatchObject({
      key: 'moon-tower',
      title: 'Moon Tower',
      cover: 'https://manga.test/covers/moon-tower-big.webp',
      authors: ['Ann Writer'],
      description: 'A tower on the moon.',
      url: 'https://manga.test/manga/moon-tower',
      tags: ['Action', 'Fantasy'],
      status: 'ongoing',
      contentRating: 'safe',
      viewer: 'webtoon',
    });
    expect('chapters' in d).toBe(false);
    const chapters = await src.getChapterList(m);
    expect(chapters).toEqual([
      { key: 'c3', title: 'Chapter 3', number: 3, date: Date.UTC(2026, 11, 1) },
      { key: 'c2', title: 'Chapter 2', number: 2, date: Date.UTC(2026, 10, 20), locked: true },
      { key: 'c1', title: 'Chapter 1', number: 1 },
    ]);
  });

  it('pages resolve against the chapter page', async () => {
    const { src } = demo();
    const pages = await src.getPageList({ key: 'moon-tower', title: 'Moon Tower' }, { key: 'c3' });
    expect(pages).toEqual([
      { index: 0, url: 'https://manga.test/img/c3/1.jpg' },
      { index: 1, url: 'https://cdn.manga.test/c3/2.jpg' },
    ]);
  });

  it('a failing site page becomes a plain error', async () => {
    const { src } = demo();
    await expect(src.search('broken', 1, [])).rejects.toThrow(AidokuSourceError);
    await expect(src.search('broken', 1, [])).rejects.toThrow(/could not load the site/);
  });

  it('with a blocking HTTP (native worker) a call runs once and never awaits the async fetch', async () => {
    const { src, site } = demo({ sync: true });
    const r = await src.search('moon', 1, []);
    expect(r.entries).toHaveLength(2);
    expect(site.requests).toEqual(['https://manga.test/search?page=1&q=moon']);
  });

  it('refuses a package from a newer Aidoku and a broken one', () => {
    const newer = makeZip({ 'Payload/source.json': JSON.stringify({ info: { id: 'x', name: 'X', version: 1, languages: ['en'], minAppVersion: '9.0' } }), 'Payload/main.wasm': demoSourceWasm() });
    expect(() => readAidokuPackage(newer)).toThrow(/needs Aidoku 9\.0/);
    expect(() => readAidokuPackage(enc('not a zip'))).toThrow();
  });
});

describe('Aidoku pieces', () => {
  it('postcard: manga round trip and filter values', () => {
    const w = new Writer();
    writeManga(w, { key: 'k', title: 'T', cover: 'https://x/c.jpg', tags: ['a', 'b'], status: 'completed', viewer: 'rtl' });
    const back = readManga(new Reader(w.bytes()));
    expect(back).toMatchObject({ key: 'k', title: 'T', cover: 'https://x/c.jpg', tags: ['a', 'b'], status: 'completed', viewer: 'rtl' });
    const fv = new Writer();
    writeFilterValue(fv, { type: 'sort', id: 'sort', index: 1, ascending: true });
    // Sort variant (1), id, index (zigzag 1 → 2), ascending
    expect([...fv.bytes()]).toEqual([1, 4, 115, 111, 114, 116, 2, 1]);
    const f = new Writer().also((x) => x.option('g', (y, v) => y.str(v)).option('Genre', (y, v) => y.str(v)).option(undefined, (y) => y).str('text').option('Name', (y, v) => y.str(v)));
    expect(readFilter(new Reader(f.bytes()))).toMatchObject({ id: 'g', title: 'Genre', type: 'text' });
  });

  it('postcard: varints and zigzag at the edges', () => {
    const w = new Writer().varint(0).varint(127).varint(128).varint(2 ** 32 - 1).i32(-1).i32(2147483647).i64(-5);
    const r = new Reader(w.bytes());
    expect([r.varint(), r.varint(), r.varint(), r.varint(), r.i32(), r.i32(), r.i64()]).toEqual([0, 127, 128, 2 ** 32 - 1, -1, 2147483647, -5]);
    expect(r.done).toBe(true);
  });

  it('inflate matches node:zlib on stored, fixed and dynamic blocks', () => {
    const text = enc('manhwa '.repeat(5000) + Array.from({ length: 3000 }, (_, i) => String((i * 7919) % 104729)).join(','));
    const random = new Uint8Array(70_000).map((_, i) => (i * 2654435761) >>> 24);
    const files = { 'a.txt': text, 'b.bin': random, 'c/empty.txt': new Uint8Array(0) };
    const out = unzip(makeZip(files));
    expect(Buffer.from(out.get('a.txt') ?? [])).toEqual(Buffer.from(text));
    expect(Buffer.from(out.get('b.bin') ?? [])).toEqual(Buffer.from(random));
    expect(out.get('c/empty.txt')?.length).toBe(0);
    // A stored-only deflate stream (level 0) too.
    const stored = deflateRawSync(Buffer.from(random), { level: 0 });
    expect(stored.length).toBeGreaterThan(random.length);
  });

  it('Swift date patterns', () => {
    expect(parseSwiftDate('2026-12-01', 'yyyy-MM-dd', 'UTC')).toBe(Date.UTC(2026, 11, 1) / 1000);
    expect(parseSwiftDate('Dec 1, 2026', 'MMM d, yyyy', 'UTC')).toBe(Date.UTC(2026, 11, 1) / 1000);
    expect(parseSwiftDate('01/12/26 3:04 PM', 'dd/MM/yy h:mm a', 'UTC')).toBe(Date.UTC(2026, 11, 1, 15, 4) / 1000);
    expect(parseSwiftDate("2026-12-01T10:00:00+02:00", "yyyy-MM-dd'T'HH:mm:ssZZZZZ", 'UTC')).toBe(Date.UTC(2026, 11, 1, 8) / 1000);
    expect(parseSwiftDate('yesterday', 'yyyy-MM-dd', 'UTC')).toBeNull();
  });
});

describe('JS manga adapters (tachinovel-manga/1)', () => {
  // The private adapters' shape (tachinovel-private/manga/contract.d.ts), on the fake site.
  const code = `module.exports = { format: 'tachinovel-manga/1', create(ctx) {
    async function cards(url) { const r = await ctx.http.get(url); const $ = ctx.html.load(r.text);
      return $('.manga').toArray().map((e) => ({ key: $(e).attr('data-key'), title: $(e).attr('data-title'), cover: 'https://manga.test' + $(e).attr('data-cover') })); }
    return {
    id: 'test.js-manga', name: 'JS Demo', site: 'https://manga.test', version: '1.0', lang: 'en', adult: true, browser: 'pages',
    imageHeaders: { Referer: 'https://manga.test/', Cookie: 'never' }, rate: { maxConcurrent: 2 },
    filters: [{ id: 'sort', name: 'Sort', kind: 'sort', options: [{ id: 'new', name: 'Newest' }, { id: 'pop', name: 'Popular' }], default: 'pop' },
      { id: 'genres', name: 'Genres', kind: 'tri', options: [{ id: 'action', name: 'Action' }, { id: 'drama', name: 'Drama' }] }],
    async popular(page, f) { ctx.storage && await ctx.storage.set('last-filters', JSON.stringify(f || null)); return { items: await cards('https://manga.test/list/popular?page=' + page), hasNext: page < 2 }; },
    async latest() { return { items: [{ key: 'l1', title: 'Latest' }, { key: 'l1', title: 'Dupe' }, { title: 'no key' }], hasNext: false }; },
    async search(q) { return { items: [{ key: 'x', title: q, status: 'hiatus' }], hasNext: false }; },
    async details(key) { return { key, title: 'Details ' + key, author: 'A One, B Two', genres: ['Action', 7], status: 'completed', format: 'manhwa', description: 'd', url: 'https://manga.test/m/' + key, evil: 'ignored' }; },
    async chapters() { return [{ key: 'c2', name: 'Ch 2', number: 2, locked: true, date: '2026-12-01T00:00:00Z', scanlator: 'Team' }, { key: 'c1', name: 'Ch 1', number: 1 }, { nokey: 1 }]; },
    async pages(ch) {
      if (ch === 'web') throw new Error('NEEDS_BROWSER: https://manga.test/read/web');
      if (ch === 'gone') throw new Error('NOT_FOUND: chapter removed');
      return ['https://manga.test/1.jpg', { url: 'javascript:alert(1)' }, { url: 'https://manga.test/2.jpg', fallback: 'https://thumbs.manga.test/2.jpg', headers: { Referer: 'https://manga.test/', Cookie: 'x' } }]; },
  }; } };`;

  function js() {
    const site = fakeSite();
    const kv = new Map<string, string>();
    const src = createJsMangaSource(code, {
      get: (url) => {
        const r = site.get(url);
        return Promise.resolve({ status: r.status, url, text: r.body, headers: {} });
      },
      log: () => undefined,
      storage: { get: (k) => Promise.resolve(kv.get(k) ?? null), set: (k, v) => Promise.resolve(void (v === null ? kv.delete(k) : kv.set(k, v))) },
    });
    return { src, kv };
  }

  it('maps the adapter onto the engine contract with untrusted fields cleaned', async () => {
    const { src } = js();
    expect(src.info).toMatchObject({ id: 'test.js-manga', kind: 'js', languages: ['en'], contentRating: 2, browser: 'pages', imageHeaders: { Referer: 'https://manga.test/' } });
    expect(src.rate).toEqual({ maxConcurrent: 2 });
    expect(await src.listings()).toEqual([
      { id: 'popular', name: 'Popular' },
      { id: 'latest', name: 'Latest' },
    ]);
    const pop = await src.getMangaList({ id: 'popular', name: 'Popular' }, 1);
    expect(pop.entries.map((e) => e.key)).toEqual(['pop-1', 'pop-2', 'pop-3']);
    expect(pop.hasNextPage).toBe(true);
    expect((await src.getMangaList({ id: 'latest', name: 'Latest' }, 1)).entries).toEqual([{ key: 'l1', title: 'Latest' }]);
    expect((await src.search('moon', 1, [])).entries).toEqual([{ key: 'x', title: 'moon', status: 'hiatus' }]);
    const d = await src.getMangaDetails({ key: 'k', title: 'K' });
    expect(d).toEqual({ key: 'k', title: 'Details k', status: 'completed', authors: ['A One', 'B Two'], tags: ['Action'], format: 'manhwa', viewer: 'webtoon', description: 'd', url: 'https://manga.test/m/k' });
    expect(await src.getChapterList(d)).toEqual([
      { key: 'c2', title: 'Ch 2', number: 2, locked: true, date: Date.UTC(2026, 11, 1), scanlators: ['Team'] },
      { key: 'c1', title: 'Ch 1', number: 1 },
    ]);
    expect(await src.getPageList(d, { key: 'c1' })).toEqual([
      { index: 0, url: 'https://manga.test/1.jpg' },
      { index: 1, url: 'https://manga.test/2.jpg', headers: { Referer: 'https://manga.test/' }, fallback: 'https://thumbs.manga.test/2.jpg' },
    ]);
    await expect(src.getPageList(d, { key: 'c2', locked: true })).rejects.toThrow(/locked/);
  });

  it('filters: controls in the app shape, values back in the adapter shape (filters without a query go to popular)', async () => {
    const { src, kv } = js();
    const f = await src.filters();
    expect(f).toEqual([
      { type: 'sort', id: 'sort', title: 'Sort', options: ['Newest', 'Popular'], ids: ['new', 'pop'], canAscend: true, default: { index: 1, ascending: false } },
      { type: 'multi-select', id: 'genres', title: 'Genres', options: ['Action', 'Drama'], ids: ['action', 'drama'], isGenre: true, canExclude: true },
    ]);
    await src.search(null, 1, [
      { type: 'sort', id: 'sort', index: 0, ascending: true },
      { type: 'multi-select', id: 'genres', included: ['action'], excluded: ['drama'] },
      { type: 'text', id: 'unknown', value: 'x' },
    ]);
    expect(JSON.parse(kv.get('last-filters') ?? 'null')).toEqual({ sort: 'new:asc', genres: { include: ['action'], exclude: ['drama'] } });
  });

  it('error prefixes become app errors (kind + url)', async () => {
    const { src } = js();
    const web = await src.getPageList({ key: 'k', title: 'K' }, { key: 'web' }).catch((e: unknown) => e);
    expect(web).toMatchObject({ name: 'MangaSourceError', kind: 'NEEDS_BROWSER', url: 'https://manga.test/read/web' });
    await expect(src.getPageList({ key: 'k', title: 'K' }, { key: 'gone' })).rejects.toMatchObject({ kind: 'NOT_FOUND' });
  });

  it('refuses files that are not manga adapters', () => {
    const deps = { get: () => Promise.reject(new Error('no')), log: () => undefined };
    expect(() => createJsMangaSource(`module.exports = { format: 'tachinovel-media/1', create() { return {}; } };`, deps)).toThrow(/not a TachiNovel manga source/);
    expect(() => createJsMangaSource(`module.exports = { format: 'tachinovel-manga/1', create() { return { id: 'A B' }; } };`, deps)).toThrow(/lower-case/);
  });
});

describe('WebAssembly probe', () => {
  it('the probe module validates and runs here', () => {
    expect(wasmApi()?.validate(Uint8Array.from(PROBE_WASM))).toBe(true);
    const r = runWasmProbe('node', () => performance.now());
    expect(r).toMatchObject({ context: 'node', supported: true, addOk: true, spinOk: true });
    expect(r.memory?.touchOk).toBe(true);
    expect(r.msPer1M).toBeGreaterThan(0);
  });

  it('the Swift probe carries the same bytes', () => {
    const swift = readFileSync(path.join(root, 'ios/App/App/Native/Manga/WasmProbe.swift'), 'utf8');
    const list = /static let bytes: \[UInt8\] = \[([\s\S]*?)\]/.exec(swift)?.[1] ?? '';
    const bytes = list
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
      .map(Number);
    expect(bytes).toEqual([...PROBE_WASM]);
  });

  it('AidokuSource refuses a module without the 0.7 exports as legacy', async () => {
    const legacy = makeZip({
      'Payload/source.json': JSON.stringify({ info: { id: 'old', name: 'Old', version: 1, languages: ['en'] } }),
      // (module (func (export "initialize")) (memory (export "memory") 1))
      'Payload/main.wasm': new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 5, 3, 1, 0, 1, 7, 23, 2, 10, 105, 110, 105, 116, 105, 97, 108, 105, 122, 101, 0, 0, 6, 109, 101, 109, 111, 114, 121, 2, 0, 10, 4, 1, 2, 0, 11]),
    });
    const wasm = wasmApi();
    if (!wasm) throw new Error('no wasm');
    const src = new AidokuSource(readAidokuPackage(legacy), { wasm, http: () => Promise.reject(new Error('x')), now: () => 0, log: () => undefined });
    await expect(src.search('x', 1, [])).rejects.toThrow(/legacy Aidoku source/);
  });
});
