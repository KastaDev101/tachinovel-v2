/**
 * Manhwa › Downloads: the core's queue engine (src/core/manga/downloads.ts) on fakes (ordering, per-source caps,
 * pause/resume, retry, done only when every page is on disk, delete after reading, auto-download, rebuild from the
 * folders), the disk side (temp file renamed into place), offline chapter lists, backup of the settings, and the
 * Swift <-> TypeScript names the page runner relies on (read from the sources: Swift only compiles on CI).
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MangaChapter, MangaChapterProgress, MangaPage } from '../src/core/manga/contract.ts';
import { cleanSettings, DEFAULT_DOWNLOAD_SETTINGS, downloadId, extOf, MANGA_DL_PREFIX, MangaDownloads, pageName, type JsonSlot, type MangaDownloadFolder, type MangaDownloadsDeps } from '../src/core/manga/downloads.ts';
import { galleryFolder } from '../src/core/manga/download-folder.ts';
import { transportError } from '../src/core/manga/service.ts';
import { readExtras, withExtras } from '../src/core/backup-extras.ts';
import type { NativeFs } from '../src/core/native-api.ts';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string): string => readFileSync(path.join(root, rel), 'utf8');

function memSlot(init: string | null = null): JsonSlot & { text: string | null } {
  const s = {
    text: init,
    read: () => Promise.resolve(s.text),
    write: (t: string) => {
      s.text = t;
      return Promise.resolve();
    },
  };
  return s;
}

function memFolder(): MangaDownloadFolder & { files: Map<string, Map<string, string>> } {
  const files = new Map<string, Map<string, string>>();
  return {
    files,
    ids: () => [...files.keys()],
    size: (id, name) => {
      const f = files.get(id)?.get(name);
      return f ? f.length : 0;
    },
    read: (id, name) => files.get(id)?.get(name) ?? null,
    readBase64: (id, name) => files.get(id)?.get(name) ?? null,
    write: (id, name, data) => {
      let d = files.get(id);
      if (!d) files.set(id, (d = new Map<string, string>()));
      d.set(name, data);
    },
    remove: (id) => void files.delete(id),
  };
}

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk';
const manga = { key: 's1', title: 'Series One', cover: 'https://img.example/c.jpg' };
const ch = (n: number, extra: Partial<MangaChapter> = {}): MangaChapter => ({ key: `c${n}`, title: `Chapter ${n}`, number: n, ...extra });

interface Rig {
  dl: MangaDownloads;
  folder: ReturnType<typeof memFolder>;
  state: ReturnType<typeof memSlot>;
  settings: ReturnType<typeof memSlot>;
  clock: { t: number };
  fetched: string[];
  deps: MangaDownloadsDeps;
}

function rig(
  opts: {
    caps?: Record<string, number>;
    pages?: (sourceId: string, chapter: MangaChapter) => MangaPage[];
    image?: (url: string) => { base64: string; type: string };
    /** The chapter as the site lists it now (default: listed, free). */
    current?: (chapterKey: string) => MangaChapter | null;
  } = {},
): Rig {
  const folder = memFolder();
  const state = memSlot();
  const settings = memSlot();
  const clock = { t: 1_000_000 };
  const fetched: string[] = [];
  const deps: MangaDownloadsDeps = {
    state,
    settings,
    folder,
    now: () => clock.t,
    log: () => undefined,
    chapter: (_s, _m, key) => Promise.resolve(opts.current ? opts.current(key) : { key }),
    pages: (sourceId, _m, chapter) => {
      if (chapter.locked) return Promise.reject(Object.assign(new Error('locked'), { code: 'LOCKED' }));
      return Promise.resolve(opts.pages ? opts.pages(sourceId, chapter) : [0, 1, 2].map((i) => ({ index: i, url: `https://img.example/${chapter.key}/${i}.png` })));
    },
    image: (_s, url) => {
      fetched.push(url);
      return Promise.resolve(opts.image ? opts.image(url) : { base64: PNG, type: 'image/png' });
    },
    cap: (sourceId) => Promise.resolve(opts.caps?.[sourceId] ?? 2),
  };
  return { dl: new MangaDownloads(deps), folder, state, settings, clock, fetched, deps };
}

describe('manga downloads: queue', () => {
  it('queues chapters, refuses locked ones, and keeps queued or saved ones as they are', async () => {
    const { dl } = rig();
    expect(await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2), ch(3, { locked: true })] })).toEqual({ added: 2, locked: 1, already: 0 });
    expect(await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] })).toEqual({ added: 0, locked: 0, already: 1 });
    const s = await dl.list();
    expect(s.queue.map((x) => x.chapter.key)).toEqual(['c1', 'c2']);
    expect(s.queue.every((x) => x.status === 'queued' && x.id.startsWith(MANGA_DL_PREFIX))).toBe(true);
    await expect(dl.add({ manga, chapters: [] })).rejects.toThrow();
  });

  it('checks the lock again right before fetching: a chapter locked since it was queued is never fetched (audit M3)', async () => {
    const lockedNow = new Set<string>();
    const asked: string[] = [];
    const r = rig({
      current: (key) => (key === 'c9' ? null : { key, ...(lockedNow.has(key) ? { locked: true } : {}) }),
      pages: (_s, c) => {
        asked.push(c.key);
        return [{ index: 0, url: `https://img.example/${c.key}/0.png` }];
      },
    });
    // Queued while free; the site's free window ends before the download starts.
    await r.dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2), ch(9)] });
    lockedNow.add('c1');
    const started = await r.dl.start();
    expect(started?.item.chapter.key).toBe('c2'); // c1 refused, the next one starts
    expect(asked).toEqual(['c2']); // c1's pages were never asked for
    const items = new Map((await r.dl.list()).queue.map((x) => [x.chapter.key, x]));
    expect(items.get('c1')).toMatchObject({ status: 'failed', code: 'LOCKED', error: 'This chapter is locked on the site', chapter: { key: 'c1', locked: true } });
    // No longer listed on the site: refused too, without fetching.
    expect(await r.dl.start()).toBeNull();
    expect((await r.dl.list()).queue.find((x) => x.chapter.key === 'c9')).toMatchObject({ status: 'failed', code: 'NOT_FOUND' });
    expect(asked).toEqual(['c2']);
    // A chapter queued by key alone (no lock flag from the caller) is checked the same way.
    lockedNow.add('c5');
    await r.dl.add({ sourceId: 'a', manga, chapters: [{ key: 'c5' }] });
    expect(await r.dl.start()).toBeNull();
    expect(asked).toEqual(['c2']);
  });

  it('starts in queue order, at most `max` at once and within each source’s own cap', async () => {
    const { dl } = rig({ caps: { a: 1, b: 2 } });
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    await dl.add({ sourceId: 'b', manga, chapters: [ch(1), ch(2), ch(3)] });
    const got: string[] = [];
    for (let r = await dl.start({ max: 3 }); r; r = await dl.start({ max: 3 })) got.push(`${r.item.sourceId}:${r.item.chapter.key}`);
    // a is capped at 1, b at 2, 3 in all.
    expect(got).toEqual(['a:c1', 'b:c1', 'b:c2']);
    const s = await dl.list();
    expect(s.queue.filter((x) => x.status === 'running')).toHaveLength(3);
  });

  it('a started chapter carries its page files: https ones for the native side, others for the core', async () => {
    const { dl } = rig({ pages: () => [{ index: 0, url: 'https://x/1.webp?w=1', headers: { Referer: 'https://x/' } }, { index: 1, url: 'http://x/2.jpg', fallback: 'https://y/2.jpg' }, { index: 2, text: 'Author note' }] });
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const r = await dl.start();
    expect(r?.plan.files).toEqual([
      { index: 0, name: '0001.webp', url: 'https://x/1.webp?w=1', headers: { Referer: 'https://x/' } },
      { index: 1, name: '0002.jpg', url: 'http://x/2.jpg', fallback: 'https://y/2.jpg', core: true },
    ]);
    expect(r?.item.exts).toBe('wjt');
    expect(r?.item.pages).toBe(3);
  });

  it('a chapter that reads only on the site fails at once (no retry)', async () => {
    const { dl } = rig({ pages: () => [{ index: 0, web: 'https://site/ch/1' }] });
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    expect(await dl.start()).toBeNull();
    const [x] = (await dl.list()).queue;
    expect(x?.status).toBe('failed');
    expect(x?.code).toBe('WEB_ONLY');
  });

  it('pause all stops new starts and returns the running ones; resume all carries on', async () => {
    const { dl } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    const r = await dl.start();
    const p = await dl.pause();
    expect(p.running).toEqual([r?.item.id]);
    expect(await dl.start()).toBeNull();
    expect((await dl.list()).paused).toBe(true);
    await dl.resume();
    expect((await dl.start())?.item.chapter.key).toBe('c1');
  });

  it('pause and resume by id; a paused chapter is skipped', async () => {
    const { dl } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    const first = downloadId('a', 's1', 'c1');
    await dl.pause([first]);
    expect((await dl.start())?.item.chapter.key).toBe('c2');
    await dl.resume([first]);
    expect((await dl.start())?.item.chapter.key).toBe('c1');
  });

  it('reorders the queue; ids not listed keep their place after the listed ones', async () => {
    const { dl } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2), ch(3)] });
    await dl.reorder([downloadId('a', 's1', 'c3')]);
    expect((await dl.list()).queue.map((x) => x.chapter.key)).toEqual(['c3', 'c1', 'c2']);
  });

  it('cancel takes it out of the queue and deletes its partial folder (a running one is also returned for the page)', async () => {
    const { dl, folder } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    const r = await dl.start();
    const other = downloadId('a', 's1', 'c2');
    folder.write(other, '0001.png', PNG, true);
    folder.write(r!.item.id, '0001.png', PNG, true);
    const c = await dl.cancel([r?.item.id, other]);
    expect(c.running).toEqual([r?.item.id]);
    expect(folder.files.has(other)).toBe(false);
    expect(folder.files.has(r!.item.id)).toBe(false);
    expect((await dl.list()).queue).toHaveLength(0);
  });

  it('a page that arrives after its chapter was cancelled is not written (no folder comes back)', async () => {
    let release: () => void = () => undefined;
    const r = rig();
    r.deps.image = () => new Promise((resolve) => (release = () => resolve({ base64: PNG, type: 'image/png' })));
    const dl = new MangaDownloads(r.deps);
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s = await dl.start();
    const filling = dl.fill(s!.item.id);
    await new Promise((x) => setTimeout(x, 0));
    await dl.cancel([s!.item.id]);
    release();
    await expect(filling).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(r.folder.files.has(s!.item.id)).toBe(false);
  });

  it('pages wanting more headers than Referer / Origin / User-Agent go through the core (the native side drops them)', async () => {
    const { dl } = rig({
      pages: (): MangaPage[] => [
        { index: 0, url: 'https://x/1.jpg', headers: { Referer: 'https://x/', 'User-Agent': 'UA', Origin: 'https://x' } },
        { index: 1, url: 'https://x/2.jpg', headers: { Referer: 'https://x/', Authorization: 'Bearer t' } },
        // GalleryVideo.safeHeaders matches names exactly and drops long values.
        { index: 2, url: 'https://x/3.jpg', headers: { referer: 'https://x/' } },
        { index: 3, url: 'https://x/4.jpg', headers: { Referer: `https://x/${'a'.repeat(600)}` } },
      ],
    });
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const r = await dl.start();
    expect(r?.plan.files.map((f) => f.core === true)).toEqual([false, true, true, true]);
    // Same list as the Swift side.
    expect(read('ios/App/App/Native/Shell/GalleryVideo.swift')).toContain('static let allowedHeaders: Set<String> = ["Referer", "Origin", "User-Agent"]');
  });
});

describe('manga downloads: speed (owner 2026-12-12)', () => {
  it('the plan carries the source’s allowance; fill fetches several pages at once, never more than it', async () => {
    let inFlight = 0;
    let peak = 0;
    const r = rig({ pages: (_s, c) => Array.from({ length: 12 }, (_, i) => ({ index: i, url: `https://img.example/${c.key}/${i}.png` })) });
    r.deps.pace = () => Promise.resolve({ connections: 4, gapMs: 250 });
    r.deps.image = async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((x) => setTimeout(x, 5));
      inFlight--;
      return { base64: PNG, type: 'image/png' };
    };
    const dl = new MangaDownloads(r.deps);
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s = await dl.start();
    expect(s?.plan).toMatchObject({ connections: 4, gapMs: 250 });
    expect(await dl.fill(s!.item.id)).toEqual({ saved: 12, missing: 0 });
    expect(peak).toBe(4);
  });

  it('a page that fails stops the rest; what was saved stays for the next try', async () => {
    const r = rig({ pages: (_s, c) => Array.from({ length: 6 }, (_, i) => ({ index: i, url: `https://img.example/${c.key}/${i}.png` })) });
    r.deps.pace = () => Promise.resolve({ connections: 2, gapMs: 0 });
    r.deps.image = (_s, url) => (url.endsWith('/3.png') ? Promise.reject(Object.assign(new Error('The image answered 503'), { code: 'NETWORK' })) : Promise.resolve({ base64: PNG, type: 'image/png' }));
    const dl = new MangaDownloads(r.deps);
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s = await dl.start();
    await expect(dl.fill(s!.item.id)).rejects.toMatchObject({ code: 'NETWORK' });
    const kept = [...(r.folder.files.get(s!.item.id)?.keys() ?? [])];
    expect(kept.length).toBeGreaterThanOrEqual(3);
    expect(kept.length).toBeLessThan(6);
  });

  it('download pages go to the site as background work (the owner’s own reading goes first); the runner names the site and its allowance', () => {
    const core = read('src/core/core.ts');
    expect(core).toContain('image: (sourceId, url, headers) => manga.downloadImage(sourceId, url, headers).then((r) => (downloadActivity.moved(), r)),');
    expect(core).toContain('pace: (sourceId) => manga.downloadPace(sourceId),');
    const svc = read('src/core/manga/service.ts');
    const body = svc.slice(svc.indexOf('async downloadImage('), svc.indexOf('async pages('));
    expect(body).toContain('g.background(() =>');
    expect(body).not.toContain('g.owner(');
    // The runner (in the core since screen-off downloads; the page runs the same code on older builds).
    const runner = read('src/core/manga/runner.ts');
    expect(runner).toContain("const site = { site: `manga:${item.sourceId}`, connections: plan.connections ?? 2, gapMs: plan.gapMs ?? 0 };");
    expect(runner).toContain('await t.files({ id, files: list, cellular: !s.wifiOnly, ...site }, (fraction, bytes, done) => {');
    expect(read('src/ui/manga/downloads.ts')).toContain('return await nx.downloadFiles(req);');
  });
});

describe('manga downloads: saving', () => {
  it('fill fetches only the missing pages; finish marks it saved only when every file is on disk', async () => {
    const { dl, folder, fetched } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const r = await dl.start();
    const id = r!.item.id;
    folder.write(id, '0001.png', PNG, true); // the native side saved page 1
    expect(await dl.fill(id)).toEqual({ saved: 2, missing: 0 });
    expect(fetched).toEqual(['https://img.example/c1/1.png', 'https://img.example/c1/2.png']);
    const done = await dl.finish({ id, ok: true });
    expect(done?.status).toBe('done');
    expect(done?.bytes).toBe(PNG.length * 3);
    // The chapter note for rebuilding after a lost state file.
    expect(JSON.parse(folder.read(id, '.chapter.json') ?? '{}')).toMatchObject({ schemaVersion: 1, sourceId: 'a', key: 's1', exts: 'ppp' });
    const s = await dl.list();
    expect(s.queue).toHaveLength(0);
    expect(s.series).toEqual([expect.objectContaining({ sourceId: 'a', key: 's1', chapters: 1, bytes: PNG.length * 3 })]);
  });

  it('a page missing at finish fails the chapter (retried later, 3 tries at most)', async () => {
    const { dl, clock } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    for (let t = 1; t <= 3; t++) {
      clock.t += 120_000;
      const r = await dl.start();
      expect(r).not.toBeNull();
      const after = await dl.finish({ id: r!.item.id, ok: true });
      expect(after?.code).toBe('INCOMPLETE');
      expect(after?.status).toBe(t < 3 ? 'queued' : 'failed');
      if (t < 3) {
        expect(after?.retryAt).toBeGreaterThan(clock.t);
        expect(await dl.start()).toBeNull(); // waits for retryAt
      }
    }
    await dl.retry();
    const again = (await dl.list()).queue[0];
    expect(again?.status).toBe('queued');
    expect(again?.tries).toBe(0);
  });

  it('a full iPhone (NO_SPACE from the native downloader) waits for free space without using up a try (QA track 4)', async () => {
    const { dl, clock } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    for (let t = 1; t <= 5; t++) {
      clock.t += 11 * 60_000;
      const r = await dl.start();
      expect(r).not.toBeNull();
      const after = await dl.finish({ id: r!.item.id, ok: false, error: 'Page 1: could not be saved', code: 'NO_SPACE' });
      expect(after).toMatchObject({ status: 'queued', code: 'NO_SPACE', error: 'Waiting for free space on the iPhone' });
      expect(after?.tries ?? 0).toBe(0);
      expect(after?.retryAt).toBe(clock.t + 10 * 60_000);
      expect(await dl.start()).toBeNull(); // waits for space
    }
  });

  it('a non-retryable failure goes straight to failed; re-adding it starts over', async () => {
    const { dl } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const r = await dl.start();
    expect((await dl.finish({ id: r!.item.id, ok: false, error: 'Gone', code: 'HTTP_404' }))?.status).toBe('failed');
    expect(await dl.add({ sourceId: 'a', manga, chapters: [ch(1)] })).toEqual({ added: 1, locked: 0, already: 0 });
  });

  it('fill uses the fallback copy, refuses a web page instead of an image, and stops when cancelled', async () => {
    const r1 = rig({
      pages: () => [{ index: 0, url: 'https://bad/1.jpg', fallback: 'https://good/1.jpg' }],
      image: (url) => (url.startsWith('https://bad') ? { base64: 'PCFET0NUWVBFIGh0bWw+', type: 'text/html' } : { base64: PNG, type: 'image/jpeg' }),
    });
    await r1.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s = await r1.dl.start();
    expect(await r1.dl.fill(s!.item.id)).toEqual({ saved: 1, missing: 0 });
    expect(r1.fetched).toEqual(['https://bad/1.jpg', 'https://good/1.jpg']);

    const r2 = rig({ image: () => ({ base64: 'PGh0bWw+', type: 'text/html' }) });
    await r2.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s2 = await r2.dl.start();
    await expect(r2.dl.fill(s2!.item.id)).rejects.toMatchObject({ code: 'HTML' });

    const r3 = rig();
    await r3.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s3 = await r3.dl.start();
    await r3.dl.cancel([s3!.item.id]);
    await expect(r3.dl.fill(s3!.item.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a data: URL page is saved from its own bytes (no request), plain or base64', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg">é</svg>';
    const r = rig({ pages: () => [{ index: 0, url: `data:image/svg+xml,${encodeURIComponent(svg)}` }, { index: 1, url: `data:image/png;base64,${PNG}` }] });
    await r.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const s = await r.dl.start();
    expect(s?.plan.files.every((f) => f.core)).toBe(true);
    expect(await r.dl.fill(s!.item.id)).toEqual({ saved: 2, missing: 0 });
    expect(r.fetched).toEqual([]);
    const id = s!.item.id;
    expect(Buffer.from(r.folder.read(id, '0001.svg') ?? '', 'base64').toString('utf8')).toBe(svg);
    expect(r.folder.read(id, '0002.png')).toBe(PNG);
    expect((await r.dl.finish({ id, ok: true }))?.status).toBe('done');
  });

  it('a gallery-bridge post (one post = one chapter) downloads like any chapter', async () => {
    const post = { key: 'post-123', title: 'A post' };
    const r = rig({ pages: () => [0, 1, 2, 3].map((i) => ({ index: i, url: `https://cdn.example/p/123/${i}.jpg?sig=x`, headers: { Referer: 'https://site/' } })) });
    expect(await r.dl.add({ sourceId: 'gal', manga: { key: 'creator-9', title: 'Creator' }, chapters: [post] })).toMatchObject({ added: 1 });
    const s = await r.dl.start();
    expect(s?.plan.files.map((f) => f.name)).toEqual(['0001.jpg', '0002.jpg', '0003.jpg', '0004.jpg']);
    await r.dl.fill(s!.item.id);
    expect((await r.dl.finish({ id: s!.item.id, ok: true }))?.status).toBe('done');
    expect((await r.dl.local('gal', 'creator-9', 'post-123'))?.pages).toHaveLength(4);
  });

  it('recover puts chapters marked running back in line unless the native side still runs them', async () => {
    const { dl } = rig();
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    const a = await dl.start();
    const b = await dl.start();
    const r = await dl.recover([b!.item.id]);
    expect(r).toEqual({ requeued: 1, running: [b!.item.id] });
    expect((await dl.list()).queue.find((x) => x.id === a!.item.id)?.status).toBe('queued');
  });
});

describe('manga downloads: reading, rebuild, deleting', () => {
  async function saved(r: Rig, keys: number[]): Promise<void> {
    await r.dl.add({ sourceId: 'a', manga, chapters: keys.map((n) => ch(n)) });
    for (let s = await r.dl.start({ max: 8 }); s; s = await r.dl.start({ max: 8 })) {
      await r.dl.fill(s.item.id);
      await r.dl.finish({ id: s.item.id, ok: true });
    }
  }

  it('local gives the saved pages; a deleted page file makes it stream again and marks it failed', async () => {
    const r = rig({ pages: (_s, c) => [{ index: 0, url: `https://x/${c.key}/a.webp` }, { index: 1, text: 'note' }] });
    await saved(r, [1]);
    const id = downloadId('a', 's1', 'c1');
    expect(await r.dl.local('a', 's1', 'c1')).toEqual({ id, pages: [{ index: 0, name: '0001.webp', bytes: PNG.length }, { index: 1, text: 'note' }] });
    expect(await r.dl.image(id, '0001.webp')).toEqual({ dataUrl: `data:image/webp;base64,${PNG}` });
    await expect(r.dl.image(id, '../x')).rejects.toThrow();
    r.folder.files.get(id)?.delete('0001.webp');
    expect(await r.dl.local('a', 's1', 'c1')).toBeNull();
    expect((await r.dl.list()).queue[0]).toMatchObject({ id, status: 'failed', code: 'MISSING' });
  });

  it('the folders rebuild the saved list when the state file is lost; a record without its folder goes', async () => {
    const r = rig();
    await saved(r, [1, 2]);
    r.folder.remove(downloadId('a', 's1', 'c2'));
    const fresh = new MangaDownloads({ ...r.deps, state: memSlot('not json') });
    const s = await fresh.list();
    expect(s.series).toEqual([expect.objectContaining({ chapters: 1 })]);
    expect(await fresh.local('a', 's1', 'c1')).not.toBeNull();
    const kept = new MangaDownloads({ ...r.deps });
    expect((await kept.list()).series[0]?.chapters).toBe(1);
  });

  it('a partial folder nothing waits for (no record, never finished) is deleted on load; a queued one is kept', async () => {
    const r = rig();
    await r.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const queued = downloadId('a', 's1', 'c1');
    r.folder.write(queued, '0001.png', PNG, true);
    r.folder.write('mg-orphan', '0001.png', PNG, true);
    r.folder.write('gallery-post', 'a.jpg', PNG, true);
    await new MangaDownloads({ ...r.deps }).list();
    expect(r.folder.files.has('mg-orphan')).toBe(false);
    expect(r.folder.files.has(queued)).toBe(true);
    expect(r.folder.files.has('gallery-post')).toBe(true);
  });

  it('delete: chosen chapters, a whole series, everything', async () => {
    const r = rig();
    await saved(r, [1, 2, 3]);
    expect(await r.dl.remove({ sourceId: 'a', key: 's1', chapterKeys: ['c1'] })).toEqual({ removed: 1 });
    expect(r.folder.files.has(downloadId('a', 's1', 'c1'))).toBe(false);
    expect(await r.dl.remove({ sourceId: 'a', key: 's1' })).toEqual({ removed: 2 });
    await saved(r, [4]);
    expect(await r.dl.remove({ all: true })).toEqual({ removed: 1 });
    expect(r.folder.files.size).toBe(0);
    await expect(r.dl.remove({})).rejects.toThrow();
  });

  it('delete after reading: off keeps all; "read" deletes read ones; "keep" keeps the last N read; unread never go', async () => {
    const r = rig();
    await saved(r, [1, 2, 3, 4, 5]);
    const prog = (read: Record<string, number>): Record<string, MangaChapterProgress> => Object.fromEntries(Object.entries(read).map(([k, at]) => [k, { read: true, page: 0, at }]));
    const hooks = r.dl.hooks();
    await hooks.chaptersRead('a', 's1', prog({ c1: 1, c2: 2 }));
    expect([...(await hooks.savedKeys('a', 's1'))].sort()).toEqual(['c1', 'c2', 'c3', 'c4', 'c5']);
    await r.dl.settings({ deleteAfterRead: 'keep', keepLast: 2 });
    await hooks.chaptersRead('a', 's1', prog({ c1: 1, c2: 2, c3: 3 }));
    expect([...(await hooks.savedKeys('a', 's1'))].sort()).toEqual(['c2', 'c3', 'c4', 'c5']);
    await r.dl.settings({ deleteAfterRead: 'read' });
    // c4 is open in the reader: it stays until the next chapter is read.
    await hooks.chaptersRead('a', 's1', prog({ c2: 2, c3: 3, c4: 4 }), 'c4');
    expect([...(await hooks.savedKeys('a', 's1'))].sort()).toEqual(['c4', 'c5']);
    await hooks.chaptersRead('a', 's1', prog({ c2: 2, c3: 3, c4: 4, c5: 5 }), 'c5');
    expect([...(await hooks.savedKeys('a', 's1'))]).toEqual(['c5']);
  });

  it('auto-download of new chapters only when turned on; library counts and offline chapter lists', async () => {
    const r = rig();
    const hooks = r.dl.hooks();
    await hooks.newChapters({ sourceId: 'a', key: 's1', title: 'Series One' }, [ch(9)]);
    expect((await r.dl.list()).queue).toHaveLength(0);
    await r.dl.settings({ autoNew: true });
    await hooks.newChapters({ sourceId: 'a', key: 's1', title: 'Series One' }, [ch(9), ch(10, { locked: true })]);
    const q = (await r.dl.list()).queue;
    expect(q.map((x) => [x.chapter.key, x.auto])).toEqual([['c9', true]]);
    await saved(r, [1, 2]);
    expect((await hooks.counts()).get('a\u0001s1')).toBe(3);
    expect((await hooks.offlineChapters('a', 's1')).map((c) => c.key)).toEqual(['c9', 'c2', 'c1']);
  });
});

describe('manga downloads: settings, names, disk', () => {
  it('settings default, clamp and keep only known values', async () => {
    expect(cleanSettings(null)).toEqual(DEFAULT_DOWNLOAD_SETTINGS);
    expect(DEFAULT_DOWNLOAD_SETTINGS).toMatchObject({ wifiOnly: true, autoNew: false, deleteAfterRead: 'off' });
    expect(cleanSettings({ keepLast: 999, deleteAfterRead: 'bogus', wifiOnly: false })).toMatchObject({ keepLast: 50, deleteAfterRead: 'off', wifiOnly: false });
    const r = rig();
    await r.dl.settings({ autoNew: true });
    expect(JSON.parse(r.settings.text ?? '{}')).toMatchObject({ schemaVersion: 1, autoNew: true });
    const again = new MangaDownloads({ ...r.deps });
    expect((await again.settings()).autoNew).toBe(true);
  });

  it('folder ids are stable and plain; page names sort in reading order; types from the address', () => {
    const id = downloadId('site-1', 'some/series?id=1', 'ch 1');
    expect(id).toBe(downloadId('site-1', 'some/series?id=1', 'ch 1'));
    expect(id).not.toBe(downloadId('site-1', 'some/series?id=1', 'ch 2'));
    expect(id).toMatch(/^mg-[a-z0-9]+$/);
    expect(id.length).toBeLessThanOrEqual(100);
    expect(pageName(0, 'jpg')).toBe('0001.jpg');
    expect(extOf('https://x/a.PNG?x=1')).toBe('png');
    expect(extOf('https://x/a')).toBe('jpg');
    expect(extOf('data:image/svg+xml,%3Csvg')).toBe('svg');
  });

  it('a page file is written under a .part name and renamed into place (never a half file under its own name)', () => {
    const ops: string[] = [];
    const disk = new Map<string, string>();
    const fs: Partial<NativeFs> = {
      isDirectory: (p) => p.endsWith('/GalleryDownloads') || [...disk.keys()].some((k) => k.startsWith(`${p}/`)),
      mkdirp: (p) => void ops.push(`mkdir ${p}`),
      writeBase64: (p, d) => {
        ops.push(`write ${p}`);
        disk.set(p, d);
      },
      writeText: (p, d) => void disk.set(p, d),
      exists: (p) => disk.has(p),
      remove: (p) => void disk.delete(p),
      move: (a, b) => {
        ops.push(`move ${a} -> ${b}`);
        disk.set(b, disk.get(a) ?? '');
        disk.delete(a);
      },
      size: (p) => disk.get(p)?.length ?? 0,
      list: () => ['mg-1', 'site3_99'],
    };
    const f = galleryFolder(fs as NativeFs, '/App/Library/Application Support/');
    f.write('mg-1', '0001.jpg', PNG, true);
    expect(ops).toEqual(['mkdir /App/Library/Application Support/GalleryDownloads/mg-1', 'write /App/Library/Application Support/GalleryDownloads/mg-1/0001.jpg.part', 'move /App/Library/Application Support/GalleryDownloads/mg-1/0001.jpg.part -> /App/Library/Application Support/GalleryDownloads/mg-1/0001.jpg']);
    expect(f.size('mg-1', '0001.jpg')).toBe(PNG.length);
    expect(() => f.write('mg-1', '../x', '', false)).toThrow();
    expect(() => f.remove('../etc')).toThrow();
  });

  it('offline: a failed connection (not a site error) lets the saved chapter list stand in', () => {
    expect(transportError(Object.assign(new Error('x'), { code: 'NETWORK' }))).toBe(true);
    expect(transportError(new Error('The Internet connection appears to be offline.'))).toBe(true);
    expect(transportError(Object.assign(new Error('x'), { code: 'NOT_FOUND' }))).toBe(false);
  });

  it('backups carry the download settings (never the saved chapters); older files restore as before', () => {
    const text = withExtras(JSON.stringify({ schemaVersion: 1 }), { schemaVersion: 1, sourcesOff: { anime: [], manga: [] }, mangaDownloads: { ...DEFAULT_DOWNLOAD_SETTINGS, autoNew: true } });
    expect(readExtras(text)?.mangaDownloads).toMatchObject({ autoNew: true, wifiOnly: true });
    const old = withExtras(JSON.stringify({ schemaVersion: 1 }), { schemaVersion: 1, sourcesOff: { anime: [], manga: ['x'] } });
    expect(readExtras(old)?.mangaDownloads).toBeUndefined();
    expect(text).not.toContain('downloads.json');
  });
});

describe('manga downloads: Swift <-> TypeScript', () => {
  const contract = read('src/core/manga/contract.ts');
  const methods = [...contract.matchAll(/'(manga\.downloads\.[a-z]+)':/g)].map((m) => m[1]!);

  it('every manga.downloads.* method has a core handler and a demo answer', () => {
    expect(methods.length).toBeGreaterThanOrEqual(17);
    const core = read('src/core/core.ts');
    const demo = read('src/ui/manga/demo.ts');
    for (const m of methods) {
      expect(core, m).toContain(`'${m}': (`);
      expect(demo, m).toContain(`case '${m}':`);
    }
  });

  it('the native calls and event the page runner uses exist in CorePlugin.swift', () => {
    const plugin = read('ios/App/App/Native/Shell/CorePlugin.swift');
    const runner = read('src/ui/manga/downloads.ts');
    const dir = path.join(root, 'ios/App/App/Native/Shell');
    const shellSwift = readdirSync(dir).filter((n) => n.endsWith('.swift')).map((n) => readFileSync(path.join(dir, n), 'utf8')).join('\n');
    for (const name of ['downloadFiles', 'cancelDownload', 'activeDownloads', 'downloadsDir', 'powerState']) {
      expect(plugin, name).toContain(`CAPPluginMethod(name: "${name}"`);
      expect(runner, name).toMatch(new RegExp(`\\b${name}(\\?\\.)?\\(`));
    }
    for (const ev of ['galleryDownloadProgress', 'galleryPowerState']) {
      expect(runner).toContain(`'${ev}'`);
      expect(shellSwift).toMatch(new RegExp(`send\\("${ev}"`));
    }
    // downloadFiles takes `cellular` (Wi-Fi only) and keeps files on cancel with `keep`.
    expect(plugin).toMatch(/"cellular"/);
    expect(plugin).toMatch(/"keep"/);
  });

  it('ERO’s storage total leaves Manhwa chapter folders out (same prefix on both sides)', () => {
    const swift = read('ios/App/App/Native/Shell/GalleryDownloads.swift');
    expect(swift).toContain(`static let mangaPrefix = "${MANGA_DL_PREFIX}"`);
    expect(swift).toMatch(/hasPrefix\(mangaPrefix\)[\s\S]{0,80}skipDescendants\(\)/);
    // The core writes into the same folder the native store uses.
    expect(read('src/core/manga/download-folder.ts')).toContain('/GalleryDownloads');
    expect(swift).toContain('"GalleryDownloads"');
  });
});

describe('manga downloads: screen-off reports (deps.busy)', () => {
  it('active while chapters wait or download; idle when paused, finished or removed', async () => {
    const r = rig();
    const seen: boolean[] = [];
    const dl = new MangaDownloads({ ...r.deps, busy: (on) => void seen.push(on) });
    await dl.list();
    expect(seen).toEqual([]); // an empty queue stays quiet
    await dl.add({ sourceId: 'a', manga, chapters: [ch(1), ch(2)] });
    expect(seen).toEqual([true]);
    await dl.pause();
    expect(seen).toEqual([true, false]); // Pause All
    await dl.resume();
    expect(seen).toEqual([true, false, true]);
    const first = await dl.start();
    await dl.finish({ id: first!.item.id, ok: false, error: 'Gone', code: 'HTTP_404' });
    expect(seen.at(-1)).toBe(true); // chapter 2 still waits
    const second = await dl.start();
    await dl.finish({ id: second!.item.id, ok: false, error: 'Gone', code: 'HTTP_404' });
    expect(seen).toEqual([true, false, true, false]); // nothing left to do
    await dl.add({ sourceId: 'a', manga, chapters: [ch(3)] });
    expect(seen.at(-1)).toBe(true);
    const id = (await dl.list()).queue.find((x) => x.chapter.key === 'c3')!.id;
    await dl.cancel([id]);
    expect(seen.at(-1)).toBe(false);
  });

  it('a queue left over from the last launch is reported when the engine first loads it', async () => {
    const r = rig();
    await r.dl.add({ sourceId: 'a', manga, chapters: [ch(1)] });
    const seen: boolean[] = [];
    const again = new MangaDownloads({ ...r.deps, busy: (on) => void seen.push(on) });
    await again.list();
    expect(seen).toEqual([true]);
  });
});
