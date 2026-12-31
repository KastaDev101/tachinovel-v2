/**
 * Home server (vault) sync, end to end against tools/vault-mock.ts with a fake app (demo series, generated pages):
 * library + progress both ways (newest wins) + inventory, ERO only with 18+ AND the switch AND the server's grant,
 * uploads of phone downloads the server lacks (Wi-Fi only unless allowed), the phone's pull queue into downloads with
 * ack, "keep next N" for favorites, and reading from the server first with the site as the fallback.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { VaultService, type VaultAnimeDeps, type VaultChapterProgress, type VaultMangaDeps, type VaultMangaEntry, type VaultNovelDeps } from '../src/core/vault/service.ts';
import type { NetState } from '../src/core/vault/settings.ts';
import { demoPage, startVaultMock, type VaultMock } from '../tools/vault-mock.ts';
import { memStore, nodeHttp } from './helpers/vault-rig.ts';

let mock: VaultMock | null = null;
afterEach(async () => {
  await mock?.close();
  mock = null;
});

interface FakeManga extends VaultMangaDeps {
  entries: VaultMangaEntry[];
  prog: Map<string, Record<string, VaultChapterProgress>>;
  saved: Map<string, { sourceId: string; key: string; chapterKey: string; files: Map<string, string> }>;
  adopted: string[];
  siteQueued: string[];
  adultIds: Set<string>;
}

function fakeManga(): FakeManga {
  const f: FakeManga = {
    entries: [],
    prog: new Map(),
    saved: new Map(),
    adopted: [],
    siteQueued: [],
    adultIds: new Set(['adult']),
    library: () => Promise.resolve({ entries: f.entries, categories: ['Fav'] }),
    adult: (id) => Promise.resolve(f.adultIds.has(id)),
    progress: () => Promise.resolve([...f.prog].map(([ref, chapters]) => ({ sourceId: ref.split(':')[0]!, key: ref.split(':')[1]!, chapters }))),
    applyProgress: (sourceId, key, chapterKey, p) => {
      const ref = `${sourceId}:${key}`;
      const m = f.prog.get(ref) ?? {};
      if ((m[chapterKey]?.at ?? 0) >= p.at) return Promise.resolve(false);
      m[chapterKey] = p;
      f.prog.set(ref, m);
      return Promise.resolve(true);
    },
    downloads: () => Promise.resolve([...f.saved.entries()].map(([id, x]) => ({ sourceId: x.sourceId, key: x.key, chapterKey: x.chapterKey, id, names: [...x.files.keys()], bytes: 10 }))),
    readFile: (id, name) => f.saved.get(id)?.files.get(name) ?? null,
    adopt: (a) => {
      const id = `mg-${a.sourceId}-${a.manga.key}-${a.chapter.key}`;
      if (f.saved.has(id)) return Promise.resolve(false);
      f.saved.set(id, { sourceId: a.sourceId, key: a.manga.key, chapterKey: a.chapter.key, files: new Map(a.files.map((x) => [x.name, x.base64])) });
      f.adopted.push(`${a.sourceId}:${a.manga.key}/${a.chapter.key}`);
      return Promise.resolve(true);
    },
    // like the real queue: a chapter already queued is not added twice
    queueSite: (sourceId, m, chapters) => {
      const add = chapters.map((c) => `${sourceId}:${m.key}/${c.key}`).filter((k) => !f.siteQueued.includes(k));
      f.siteQueued.push(...add);
      return Promise.resolve(add.length);
    },
    chapters: () => Promise.resolve([5, 4, 3, 2, 1].map((n) => ({ key: `c${n}`, number: n, read: n <= 1 }))),
  };
  return f;
}

function fakeNovels(): VaultNovelDeps & { stored: string[]; pos: Map<string, { chapterPath: string; position: { percent: number; paragraph: number }; read: boolean; at: number }> } {
  const pos = new Map<string, { chapterPath: string; position: { percent: number; paragraph: number }; read: boolean; at: number }>();
  const stored: string[] = [];
  return {
    pos,
    stored,
    library: () => Promise.resolve([{ key: 'nov:book-1', name: 'Demo Novel', categoryIds: [], addedAt: 1 }]),
    progress: (key) => Promise.resolve(pos.get(key) ?? null),
    applyProgress: (key, p) => {
      if ((pos.get(key)?.at ?? 0) >= p.at) return Promise.resolve(false);
      pos.set(key, p);
      return Promise.resolve(true);
    },
    downloaded: () => Promise.resolve(stored.length ? [...stored] : ['ch-1']),
    read: () => Promise.resolve('<p>demo text</p>'),
    store: (_key, items) => {
      stored.push(...items.map((x) => x.chapterPath));
      return Promise.resolve(items.map((x) => x.chapterPath));
    },
  };
}

function service(m: VaultMock, o: { manga?: FakeManga; novels?: ReturnType<typeof fakeNovels>; anime?: VaultAnimeDeps; net?: NetState; binary?: boolean; now?: () => number } = {}): { s: VaultService; store: ReturnType<typeof memStore>; logs: string[]; net: { v: NetState } } {
  const store = memStore();
  const logs: string[] = [];
  const net = { v: o.net ?? {} };
  const s = new VaultService({
    http: nodeHttp,
    store,
    now: o.now ?? (() => Date.now()),
    log: (_l, msg) => logs.push(msg),
    binaryBodies: o.binary ?? true,
    urlOptions: { allowLoopback: true },
    timers: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
    power: () => Promise.resolve(net.v),
    inForeground: () => false,
    manga: o.manga ?? null,
    novels: o.novels ?? null,
    ero: { saved: () => Promise.resolve([{ sourceId: 'g1', id: 'p1', title: 'demo post', at: 3 }]) },
    ...(o.anime ? { anime: o.anime } : {}),
    emit: () => undefined,
    deviceName: 'iPhone',
  });
  return { s, store, logs, net };
}

const pages = (n: number, seed: string): { name: string; data: Buffer }[] => Array.from({ length: n }, (_, i) => ({ name: `${String(i + 1).padStart(4, '0')}.jpg`, data: demoPage(`${seed}-${i}`) }));

describe('vault sync', () => {
  it('pushes the library, progress and inventory; ERO only with 18+, the switch and the server grant', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo A', categories: ['Fav'], addedAt: 1 }, { sourceId: 'adult', key: 'x1', title: 'Demo B', categories: [], addedAt: 2 });
    manga.prog.set('src:s1', { c1: { page: 4, pages: 10, read: false, at: 1000 } });
    manga.saved.set('id1', { sourceId: 'src', key: 's1', chapterKey: 'c1', files: new Map([['0001.jpg', Buffer.from(demoPage('a')).toString('base64')]]) });
    const novels = fakeNovels();
    novels.pos.set('nov:book-1', { chapterPath: 'ch-1', position: { percent: 0.5, paragraph: 7 }, read: false, at: 900 });
    const { s, logs } = service(mock, { manga, novels });
    await s.pair(mock.url, mock.code(['main']));
    await s.settings({ favorites: 'Fav', keepNext: 0 });
    await s.syncNow();
    const lib = mock.state.library.main as { ref: string; kind: string; favorite: boolean }[];
    expect(lib.map((x) => x.ref).sort()).toEqual(['nov:book-1', 'src:s1']);
    expect(lib.find((x) => x.ref === 'src:s1')?.favorite).toBe(true);
    expect(mock.state.library.ero).toEqual([]); // no grant, no switch
    expect([...mock.state.progress.values()].map((p) => `${p.ref}/${p.item}`).sort()).toEqual(['nov:book-1/ch-1', 'src:s1/c1']);
    expect(mock.state.inventory.main).toEqual(expect.arrayContaining([{ ref: 'src:s1', item: 'c1', bytes: 10 }]));
    expect((await s.status()).lastError).toBeNull();
    // ERO: 18+ and the switch on, but no grant: still nothing in scope ero
    await s.settings({ adult: true, ero: true });
    await s.syncNow();
    expect(mock.state.library.ero).toEqual([]);
    // the dashboard grants ero (health doesn't say; the ERO probe finds it): the next sync sends the adult series and
    // the saved list (a gallery ref is <source>:post:<id>)
    mock.grant(['main', 'ero']);
    await s.syncNow();
    expect((mock.state.library.ero as { ref: string }[]).map((x) => x.ref).sort()).toEqual(['adult:x1', 'g1:post:p1']);
    expect((mock.state.library.main as { ref: string }[]).some((x) => x.ref === 'adult:x1')).toBe(false);
    // 18+ turned off in the app: ERO stops
    await s.settings({ adult: false });
    mock.state.library.ero = [];
    await s.syncNow();
    expect(mock.state.library.ero).toEqual([]);
    // the token never shows up in the log lines
    const token = [...mock.state.tokens.keys()][0]!;
    expect(logs.join('\n')).not.toContain(token);
  });

  it('library push: waits for every store, marks liked novels, includes anime (adult anime only in ero)', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo A', categories: [], addedAt: 1 });
    const novels = fakeNovels();
    let ready = false;
    novels.ready = () => ready;
    novels.library = () => Promise.resolve([{ key: 'nov:book-1', name: 'Demo Novel', categoryIds: ['c9'], addedAt: 1 }]);
    novels.categoryNames = () => ({ c9: 'fav' });
    // One source with mixed titles (the source itself lists adult ones): the flag is per season key, never per source.
    const flags: Record<string, boolean | undefined> = { 'show-1': false, 'show-1b': false, 'show-2': true, 'show-3': undefined };
    const looked: string[] = [];
    const anime: VaultAnimeDeps = {
      library: () => Promise.resolve([
        { sourceId: 'as1', key: 'show-1', keys: ['show-1', 'show-1b'], title: 'Demo Show', list: 'Fav', addedAt: 4 },
        { sourceId: 'as1', key: 'show-2', title: 'Demo Adult Show', addedAt: 5 },
        { sourceId: 'as1', key: 'show-3', title: 'Demo Unknown Show', addedAt: 6 },
      ]),
      adult: (_id, key, lookup) => {
        if (lookup) looked.push(key);
        return Promise.resolve(lookup || key !== 'show-1b' ? flags[key] : undefined);
      },
    };
    const { s, logs } = service(mock, { manga, novels, anime });
    await s.pair(mock.url, mock.code(['main']));
    await s.settings({ favorites: 'Fav', keepNext: 0 });
    // The novel library still runs on empty defaults (iCloud not read yet): main is not replaced with a short list.
    await s.syncNow();
    expect(mock.state.library.main).toEqual([]); // still the mock's initial empty list: no PUT happened
    expect(logs.some((l) => l.includes('library push skipped'))).toBe(true);
    ready = true;
    await s.syncNow();
    const lib = mock.state.library.main as { ref: string; kind: string; favorite: boolean }[];
    // Merged season show-1b is its own row; the adult title and the unknown one are not in main.
    expect(lib.map((x) => `${x.kind}:${x.ref}`).sort()).toEqual(['anime:as1:show-1', 'anime:as1:show-1b', 'manga:src:s1', 'novel:nov:book-1']);
    expect(looked).toContain('show-1b'); // a season not saved yet is asked once from the source
    expect(logs.some((l) => l.includes('1 anime season(s) left out'))).toBe(true);
    expect(lib.find((x) => x.ref === 'nov:book-1')?.favorite).toBe(true); // category "fav" = the favorites category, any case
    expect(lib.find((x) => x.ref === 'as1:show-1')?.favorite).toBe(true);
    expect(lib.find((x) => x.ref === 'src:s1')?.favorite).toBe(false);
    expect(lib.find((x) => x.ref === 'as1:show-1b')?.favorite).toBe(true);
    expect(lib.some((x) => x.ref === 'as1:show-2' || x.ref === 'as1:show-3')).toBe(false); // adult never in main; unknown never guessed
    expect(mock.state.library.ero).toEqual([]); // no ero grant: the adult title waits, it is not moved to main
  });

  it('progress: newest wins both ways', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo', categories: [], addedAt: 1 });
    manga.prog.set('src:s1', { c1: { page: 2, read: false, at: 2000 }, c2: { page: 1, read: false, at: 2000 } });
    const novels = fakeNovels();
    novels.pos.set('nov:book-1', { chapterPath: 'ch-1', position: { percent: 0.1, paragraph: 1 }, read: false, at: 100 });
    const { s } = service(mock, { manga, novels });
    await s.pair(mock.url, mock.code());
    await s.settings({ keepNext: 0 });
    // the PC read further in c1 (newer), and older in c2
    mock.state.progress.set('main\u0001src:s1\u0001c1', { scope: 'main', ref: 'src:s1', item: 'c1', kind: 'manga', position: { page: 9, pages: 10, read: true }, updatedAt: new Date(3000).toISOString() });
    mock.state.progress.set('main\u0001src:s1\u0001c2', { scope: 'main', ref: 'src:s1', item: 'c2', kind: 'manga', position: { page: 0 }, updatedAt: new Date(1000).toISOString() });
    mock.state.progress.set('main\u0001nov:book-1\u0001ch-2', { scope: 'main', ref: 'nov:book-1', item: 'ch-2', kind: 'novel', position: { percent: 0.3, paragraph: 4 }, updatedAt: new Date(5000).toISOString() });
    await s.syncNow();
    expect(manga.prog.get('src:s1')?.c1).toMatchObject({ page: 9, read: true, at: 3000 });
    expect(manga.prog.get('src:s1')?.c2).toMatchObject({ page: 1, at: 2000 }); // the phone's was newer
    expect(novels.pos.get('nov:book-1')).toMatchObject({ chapterPath: 'ch-2', at: 5000 });
    // and the server keeps the phone's newer c2
    expect(mock.state.progress.get('main\u0001src:s1\u0001c2')?.updatedAt).toBe(new Date(2000).toISOString()); // ISO-8601 UTC, as the server compares text
  });

  it("progress: reads the PC reader's {ratio, done} and writes ratio back", async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo', categories: [], addedAt: 1 });
    manga.prog.set('src:s1', { c1: { page: 0, pages: 21, read: false, at: 1000 }, c3: { page: 5, pages: 11, read: false, at: 1500 } });
    const novels = fakeNovels();
    const { s } = service(mock, { manga, novels });
    await s.pair(mock.url, mock.code());
    await s.settings({ keepNext: 0 });
    mock.state.progress.set('main\u0001src:s1\u0001c1', { scope: 'main', ref: 'src:s1', item: 'c1', kind: 'manga', position: { ratio: 0.5, done: false, by: 'pc' }, updatedAt: new Date(3000).toISOString() });
    mock.state.progress.set('main\u0001nov:book-1\u0001ch-4', { scope: 'main', ref: 'nov:book-1', item: 'ch-4', kind: 'novel', position: { ratio: 0.75, done: true, by: 'pc' }, updatedAt: new Date(4000).toISOString() });
    await s.syncNow();
    expect(manga.prog.get('src:s1')?.c1).toMatchObject({ page: 10, read: false, at: 3000 }); // 0.5 of 21 pages
    expect(novels.pos.get('nov:book-1')).toMatchObject({ chapterPath: 'ch-4', position: { percent: 0.75 }, read: true, at: 4000 });
    expect(mock.state.progress.get('main\u0001src:s1\u0001c3')?.position).toMatchObject({ page: 5, pages: 11, ratio: 0.5, done: false });
  });
});

describe('vault uploads', () => {
  it('uploads only what the server lacks, waits for Wi-Fi, and honours the switch', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo', categories: [], addedAt: 1 });
    const b64 = (seed: string): string => Buffer.from(demoPage(seed)).toString('base64');
    manga.saved.set('id1', { sourceId: 'src', key: 's1', chapterKey: 'c1', files: new Map([['0001.jpg', b64('1a')], ['0002.jpg', b64('1b')]]) });
    manga.saved.set('id2', { sourceId: 'src', key: 's1', chapterKey: 'c2', files: new Map([['0001.jpg', b64('2a')]]) });
    mock.addSeries({ ref: 'src:s1', kind: 'manga', items: [{ item: 'c2', files: pages(1, 'srv') }] }); // c2 already there
    const { s, net } = service(mock, { manga, net: { cellular: true } });
    await s.pair(mock.url, mock.code());
    await s.settings({ keepNext: 0 });
    await s.syncNow();
    expect(mock.state.log.some((l) => l.startsWith('PUT /v1/upload'))).toBe(false); // cellular: waits
    expect((await s.status()).transferWait).toBe('waiting for Wi-Fi');
    await s.settings({ upload: false });
    net.v = {};
    await s.syncNow();
    expect(mock.state.log.some((l) => l.startsWith('PUT /v1/upload'))).toBe(false); // switch off
    await s.settings({ upload: true });
    await s.syncNow();
    const puts = mock.state.log.filter((l) => l.startsWith('PUT /v1/upload'));
    expect(puts.every((l) => l.includes('/c1/'))).toBe(true);
    expect(mock.state.series.get('src:s1')?.items.get('c1')?.files?.map((f) => f.name)).toEqual(['0001.jpg', '0002.jpg']);
    expect((await s.status()).counts.uploaded).toBe(1);
    // the next round asks nothing again
    const n = mock.state.log.length;
    await s.syncNow();
    expect(mock.state.log.slice(n).some((l) => l.startsWith('POST /v1/have') || l.startsWith('PUT /v1/upload'))).toBe(false);
  });

  it('on an app build without binary bodies, uploads wait and say why', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.saved.set('id1', { sourceId: 'src', key: 's1', chapterKey: 'c1', files: new Map([['0001.jpg', 'AAAA']]) });
    const { s } = service(mock, { manga, binary: false });
    await s.pair(mock.url, mock.code());
    await s.syncNow();
    const st = await s.status();
    expect(st.canUpload).toBe(false);
    expect(st.transferWait).toMatch(/next app build/);
    expect(mock.state.log.some((l) => l.startsWith('PUT /v1/upload'))).toBe(false);
  });
});

describe('vault pull queue', () => {
  it('stores queued chapters as downloads, then acks; damaged ones are not acked', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    const novels = fakeNovels();
    mock.addSeries({ ref: 'src:s1', kind: 'manga', items: [1, 2].map((n) => ({ item: `c${n}`, name: `Chapter ${n}`, number: n, files: pages(3, `c${n}`) })) });
    mock.addSeries({ ref: 'nov:book-1', kind: 'novel', items: [{ item: 'ch-9', files: [{ name: 'chapter.html', data: Buffer.from('<p>demo</p>') }] }] });
    const q1 = mock.queueForPhone('main', 'src:s1', 'manga', ['c1', 'c2']);
    const q2 = mock.queueForPhone('main', 'nov:book-1', 'novel', ['ch-9']);
    const { s } = service(mock, { manga, novels, net: { cellular: true } });
    await s.pair(mock.url, mock.code());
    await s.settings({ keepNext: 0 });
    await s.syncNow();
    expect(manga.adopted).toEqual([]); // cellular: waits
    await s.settings({ cellular: true });
    await s.syncNow();
    expect(manga.adopted).toEqual(['src:s1/c1', 'src:s1/c2']);
    expect(novels.stored).toEqual(['ch-9']);
    expect(mock.state.acked.sort()).toEqual([...q1, ...q2].sort());
    expect([...manga.saved.values()][0]!.files.size).toBe(3);
    // a chapter the server can't send whole stays in the queue
    mock.addSeries({ ref: 'src:s2', kind: 'manga', items: [{ item: 'c1', files: null }] });
    const q3 = mock.queueForPhone('main', 'src:s2', 'manga', ['c1']);
    await s.syncNow();
    expect(mock.state.acked).not.toContain(q3[0]);
    expect(mock.state.phoneQueue.map((q) => q.id)).toEqual(q3);
  });
});

describe('vault keep next N', () => {
  it('pulls the next unread chapters of favorites from the server, asks for the rest, site for what it can’t get', async () => {
    mock = await startVaultMock();
    const manga = fakeManga();
    manga.entries.push({ sourceId: 'src', key: 's1', title: 'Demo', categories: ['Fav'], addedAt: 1 }, { sourceId: 'src', key: 's2', title: 'Other', categories: ['Fav'], addedAt: 1 }, { sourceId: 'src', key: 's3', title: 'Not fav', categories: [], addedAt: 1 });
    manga.prog.set('src:s1', { c1: { page: 9, read: true, at: 10 } });
    mock.addSeries({
      ref: 'src:s1',
      kind: 'manga',
      items: [
        { item: 'c1', number: 1, files: pages(1, 'a') },
        { item: 'c2', number: 2, files: pages(2, 'b') },
        { item: 'c3', number: 3, files: null },
        { item: 'c4', number: 4, files: null, failed: true },
        { item: 'c5', number: 5, files: pages(1, 'e') },
      ],
    });
    const { s } = service(mock, { manga });
    await s.pair(mock.url, mock.code());
    await s.settings({ favorites: 'Fav', keepNext: 3 });
    await s.syncNow();
    expect(manga.adopted).toEqual(['src:s1/c2']); // c1 read; next 3 = c2 (pulled), c3 (asked), c4 (site)
    expect(mock.state.wants).toEqual([{ ref: 'src:s1', items: ['c3'] }]);
    // s2 isn't on the server: the site's next 3 unread (c2..c4; c1 read on the site list) go into normal downloads
    expect(manga.siteQueued.sort()).toEqual(['src:s1/c4', 'src:s2/c2', 'src:s2/c3', 'src:s2/c4']);
    // 0 = off
    manga.adopted.length = 0;
    manga.siteQueued.length = 0;
    await s.settings({ keepNext: 0 });
    await s.syncNow();
    expect(manga.adopted).toEqual([]);
    expect(manga.siteQueued).toEqual([]);
  });
});

describe('vault reading', () => {
  it('chapters the server holds open from it; anything wrong falls back within 2.5 s', async () => {
    mock = await startVaultMock();
    mock.addSeries({ ref: 'src:s1', kind: 'manga', items: [{ item: 'c1', files: pages(3, 'r') }, { item: 'c2', files: null }] });
    mock.addSeries({ ref: 'nov:book-1', kind: 'novel', items: [{ item: 'ch-1', files: [{ name: 'chapter.html', data: Buffer.from('<p>from server</p>') }] }] });
    const { s } = service(mock, { manga: fakeManga() });
    await s.pair(mock.url, mock.code());
    expect([...((await s.onServer('src:s1')) ?? [])]).toEqual(['c1']);
    const p = await s.pages('src', 's1', 'c1');
    expect(p).toHaveLength(3);
    expect(p![0]!.headers.Authorization).toMatch(/^Bearer /);
    expect(s.owns(p![0]!.url)).toBe(true);
    expect(s.pageSource(p![2]!.url)).toEqual({ sourceId: 'src', key: 's1', chapterKey: 'c1', index: 2 });
    const img = await s.image(p![0]!.url);
    expect(Buffer.from(img.base64, 'base64').equals(demoPage('r-0'))).toBe(true);
    expect(await s.pages('src', 's1', 'c2')).toBeNull(); // not on the server
    expect(await s.pages('src', 'zz', 'c1')).toBeNull(); // unknown series
    expect(await s.novelChapter('nov:book-1', 'ch-1', 'interactive')).toBe('<p>from server</p>');
    expect(await s.novelChapter('nov:book-1', 'ch-2', 'interactive')).toBeNull();
    // ERO series need the grant and the switches
    mock.addSeries({ ref: 'adult:x1', kind: 'manga', scope: 'ero', items: [{ item: 'c1', files: pages(1, 'x') }] });
    expect(await s.pages('adult', 'x1', 'c1')).toBeNull();
    // the server goes away: the reader gets null quickly (site fallback), and stays quick while it's down
    await mock.close();
    mock = null;
    const t0 = Date.now();
    expect(await s.pages('src', 's1', 'c9')).toBeNull();
    expect(await s.novelChapter('nov:book-1', 'ch-3', 'interactive')).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2600);
    await expect(s.image(p![1]!.url)).rejects.toBeTruthy();
  });

  it('unpair forgets the token and stops reading from the server', async () => {
    mock = await startVaultMock();
    mock.addSeries({ ref: 'src:s1', kind: 'manga', items: [{ item: 'c1', files: pages(1, 'u') }] });
    const { s, store } = service(mock, { manga: fakeManga() });
    await s.pair(mock.url, mock.code());
    expect(store.files.has('vault/state.json')).toBe(true);
    await s.unpair();
    expect(store.files.has('vault/state.json')).toBe(false);
    expect((await s.status()).paired).toBe(false);
    expect(await s.pages('src', 's1', 'c1')).toBeNull();
  });
});
