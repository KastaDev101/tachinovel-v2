/**
 * Robustness through the BUILT core (personal flavor) in the JSC-like vm (QA track 4,
 * docs/qa/2026-12-11/ROBUSTNESS.md): offline at launch and mid-session for Manhwa, Anime and ERO, a slow network, and a
 * full iPhone while saving. Made-up adapters for made-up sites (*.test); nothing real is contacted.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
let www: string;

const MANGA = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'qa.manga', name: 'QA Manga', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
  async popular(page) { const r = await ctx.http.get('https://manga.test/list?page=' + page); return { items: JSON.parse(r.text).map((k) => ({ key: k, title: 'T ' + k })), hasNext: false }; },
  async latest(page) { return this.popular(page); },
  async search(q) { return this.popular(1); },
  async details(key) { await ctx.http.get('https://manga.test/s/' + key); return { key, title: 'T ' + key, genres: [], status: 'ongoing' }; },
  async chapters(key) { const r = await ctx.http.get('https://manga.test/s/' + key + '/ch'); return JSON.parse(r.text); },
  async pages(ch) { return [{ url: 'https://manga.test/p/' + ch + '.jpg' }]; },
}; } };`;

const MEDIA = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return {
  id: 'qa-media', name: 'QA Media', site: 'https://media.test', version: '1.0',
  async latest(page) { const { data } = await ctx.http.json('https://media.test/api/posts?page=' + page); return { items: data.map((p) => ({ id: String(p.id), title: p.title })), hasNext: false }; },
  async search(q) { return this.latest(1); },
  async groups() { return { items: [], hasNext: false }; },
  async groupPosts() { return { items: [], hasNext: false }; },
  async post(id) { return { id, title: 'x', photos: [], videos: [] }; },
  async resolveVideo() { return null; },
}; } };`;

const routes = {
  'https://manga.test/list?page=1': { body: JSON.stringify(['a', 'b']) },
  'https://manga.test/s/a': { body: 'ok' },
  'https://manga.test/s/a/ch': { body: JSON.stringify([{ key: 'c2', name: 'Two', number: 2 }, { key: 'c1', name: 'One', number: 1 }]) },
  'https://media.test/api/posts?page=1': { body: JSON.stringify([{ id: 1, title: 'P1' }]), headers: { 'content-type': 'application/json' } },
};

beforeAll(async () => {
  www = path.join(root, '.cache', 'test-www-robustness');
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
});

describe('offline (built core)', () => {
  let h: CoreHarness;
  let offline = false;
  beforeAll(async () => {
    h = startCoreInVm({ wwwDir: www, routes, network: { offline: () => offline } });
    await h.call('manga.add', { code: MANGA });
    await h.call('media.add', { code: MEDIA });
    await h.call('anime.add', { code: readFileSync(path.join(root, 'tests/fixtures/anime-demo/demo-site.js'), 'utf8') });
  });
  afterAll(() => h?.dispose());

  const SECTIONS: [string, unknown][] = [
    ['manga.list', { sourceId: 'qa.manga', page: 1 }],
    ['manga.details', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' } }],
    ['manga.chapters', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' } }],
    ['media.list', { list: 'latest', sourceId: 'qa-media', page: 1 }],
    ['anime.list', { sourceId: 'demo-site' }],
    ['anime.details', { sourceId: 'demo-site', key: 'show-1' }],
  ];

  it('every section answers offline with NETWORK, retryable, reason offline (the screens show "You\u2019re Offline" + Retry)', async () => {
    offline = true;
    for (const [m, a] of SECTIONS) {
      const r = await h.callRaw(m, a);
      expect(r.ok, m).toBe(false);
      expect(r.error, m).toMatchObject({ code: 'NETWORK', retryable: true, reason: 'offline' });
    }
  });

  it('back online, the same calls (Retry) answer', async () => {
    offline = false;
    expect((await h.call<{ entries: unknown[] }>('manga.list', { sourceId: 'qa.manga', page: 1 })).entries).toHaveLength(2);
    expect((await h.call<unknown[]>('manga.chapters', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' } })).length).toBe(2);
    const media = await h.callRaw('media.list', { list: 'latest', sourceId: 'qa-media', page: 1 });
    expect(media.ok).toBe(true);
  });
});

describe('slow network and a full iPhone (built core)', () => {
  it('2 s per request: the calls are slow but answer (no early timeout in the core)', async () => {
    const h = startCoreInVm({ wwwDir: www, routes, network: { latencyMs: 2000 } });
    try {
      await h.call('manga.add', { code: MANGA });
      const t0 = Date.now();
      expect((await h.call<{ entries: unknown[] }>('manga.list', { sourceId: 'qa.manga', page: 1 })).entries).toHaveLength(2);
      expect(Date.now() - t0).toBeGreaterThanOrEqual(1900);
    } finally {
      h.dispose();
    }
  });

  it('a library save on a full iPhone fails the call and tells the owner once (app.error), like the novels', async () => {
    const h = startCoreInVm({ wwwDir: www, routes, fsFault: (op, p) => op === 'writeText' && p.replace(/\\/g, '/').includes('manga/library.json') });
    try {
      const r = await h.callRaw('manga.library.add', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' } });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('STORAGE');
      await h.callRaw('manga.library.add', { sourceId: 'qa.manga', manga: { key: 'b', title: 'B' } });
      const notices = h.events.filter((e) => e.event === 'app.error');
      expect(notices).toHaveLength(1);
    } finally {
      h.dispose();
    }
  });
});

/** Every JSON state file under the app's two stores (relative "synced/…" | "local/…" → parsed JSON). */
function snapshot(dir: string): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [label, base] of [['synced', path.join(dir, 'icloud', 'TachiNovel')], ['local', path.join(dir, 'local', 'TachiNovel')]] as const) {
    const walk = (d: string): void => {
      if (!existsSync(d)) return;
      for (const name of readdirSync(d)) {
        const p = path.join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (name.endsWith('.json')) {
          try {
            out.set(`${label}/${path.relative(base, p).replace(/\\/g, '/')}`, JSON.parse(readFileSync(p, 'utf8')) as unknown);
          } catch {
            // not ours to compare
          }
        }
      }
    };
    walk(base);
  }
  return out;
}

/**
 * What never travels, by design (sections.ts / backup-extras.ts): installed source code and their indexes, device
 * caches (chapter keys seen, found updates, genre/duration/photo-count/cover caches, round-robin state), download
 * queues and files, the backups themselves, logs and v1's own files (v1's backup covers the novels).
 */
const NOT_IN_BACKUPS = /(^|\/)(sources|downloads|storage|backups|logs|cache|covers|meta)\/|\/(bundled|known|updates|found|downloads|update-state|genres|durations|photo-counts|covers|state\.v1\.bak)\.json$|\.damaged$|^local\/backup-v2\.json$/;
const SECTION_FILE = /^(synced|local)\/(manga|anime|media|novels)\//;

describe('backup → wipe → restore, every section (built core)', () => {
  it('a fresh install restored from the backup has every section file exactly as it was', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-rt-'));
    const a = startCoreInVm({ wwwDir: www, routes, dataDir, answers: [0, 0, 0, 0] });
    let backup: string;
    let before: Map<string, unknown>;
    try {
      await a.call('manga.add', { code: MANGA });
      await a.call('anime.add', { code: readFileSync(path.join(root, 'tests/fixtures/anime-demo/demo-site.js'), 'utf8') });
      // Manhwa: library + categories, progress, reads, bookmarks, history, source switch, verdict, update + download settings
      await a.call('manga.library.add', { sourceId: 'qa.manga', manga: { key: 'a', title: 'A' }, categories: ['Reading', 'Fav'] });
      await a.call('manga.library.add', { sourceId: 'qa.manga', manga: { key: 'b', title: 'B' } });
      await a.call('manga.library.setCategories', { categories: ['Fav', 'Reading', 'Later'] });
      await a.call('manga.progress.set', { sourceId: 'qa.manga', key: 'a', chapter: { key: 'c2', number: 2 }, page: 4, pages: 10 });
      await a.call('manga.progress.mark', { sourceId: 'qa.manga', key: 'a', chapters: [{ key: 'c1', number: 1 }], read: true });
      await a.call('manga.bookmarks.set', { sourceId: 'qa.manga', key: 'a', chapterKeys: ['c1'], on: true });
      await a.call('manga.sources.setEnabled', { sourceId: 'qa.other', on: false });
      // Settings › Manhwa › Browse Tabs: one source added to a tab, one taken out
      await a.call('manga.browseTabs.set', { tab: 'romance', sourceId: 'qa.manga', on: true });
      await a.call('manga.browseTabs.set', { tab: 'general', sourceId: 'qa.manga', on: false });
      await a.call('updates.sections.set', { section: 'manga', settings: { enabled: true, wifiOnly: false } });
      await a.call('manga.downloads.settings', { wifiOnly: false, deleteAfterRead: 'read' });
      // Anime: library on a list, progress, bookmarks, history, prefs, settings, update settings, source switch
      await a.call('anime.library.add', { sourceId: 'demo-site', entry: { key: 'show-1', name: 'Show 1' }, list: 'watching' });
      await a.call('anime.progress.set', { sourceId: 'demo-site', key: 'show-1', episode: 3, position: 600, duration: 1440, name: 'Show 1' });
      await a.call('anime.bookmarks.set', { sourceId: 'demo-site', key: 'show-1', episodes: [2], on: true });
      await a.call('anime.prefs.set', { sourceId: 'demo-site', key: 'show-1', prefs: { audio: 'dub' } });
      await a.call('anime.settings.set', { autoNext: false, seekStep: 30 });
      await a.call('anime.sources.setEnabled', { sourceId: 'an.other', on: false });
      await a.call('updates.sections.set', { section: 'anime', settings: { enabled: true } });
      // Web Novels' background check setting (Settings › Web Novels › Update Checks)
      await a.call('updates.sections.set', { section: 'novels', settings: { enabled: false } });
      // ERO: a follow, a saved post, a watch position, prefs with a hidden genre
      await a.call('media.follow', { sourceId: 'gal-1', group: { kind: 'person', id: 'p1', name: 'Person One' }, on: true });
      await a.call('media.save', { sourceId: 'gal-1', post: { id: 'x1', title: 'Post X1' }, on: true });
      await a.call('media.setPrefs', { feedEnd: 'next', hidden: [{ kind: 'genre', name: 'Tag One' }] });
      await a.call('media.flush');
      await a.call('app.background');
      before = snapshot(dataDir);
      const made = await a.call<{ fileName: string }>('backup.create');
      backup = path.join(dataDir, 'icloud', 'TachiNovel', 'backups', made.fileName);
    } finally {
      a.dispose();
    }

    const b = startCoreInVm({ wwwDir: www, routes, picks: [backup], answers: [0, 0, 0, 0] });
    try {
      const preview = await b.call<{ importId: string }>('backup.preview');
      await b.call('backup.restore', { importId: preview.importId, mode: 'replace' });
      await b.call('media.flush');
      const after = snapshot(b.dir);
      // the snapshot really holds every section (a guard against a test that compares nothing)
      for (const k of ['synced/manga/library.json', 'synced/manga/progress.json', 'synced/manga/history.json', 'synced/manga/sources-off.json', 'synced/manga/browse-tabs.json', 'synced/manga/update-settings.json', 'synced/manga/download-settings.json', 'synced/anime/library.json', 'synced/anime/progress.json', 'synced/anime/prefs.json', 'synced/anime/settings.json', 'synced/anime/sources-off.json', 'synced/novels/update-settings.json', 'local/media/state.json', 'local/media/saved.json', 'local/media/prefs.json'])
        expect([...before.keys()], k).toContain(k);
      const missing: string[] = [];
      for (const [k, v] of before) {
        if (!SECTION_FILE.test(k) || NOT_IN_BACKUPS.test(k)) continue;
        if (JSON.stringify(after.get(k)) !== JSON.stringify(v)) missing.push(`${k}: ${JSON.stringify(v).slice(0, 160)} → ${JSON.stringify(after.get(k) ?? null).slice(0, 160)}`);
      }
      expect(missing).toEqual([]);
      // and the screens read it back
      expect((await b.call<{ entries: { key: string }[]; categories: string[] }>('manga.library.get')).categories).toEqual(['Fav', 'Reading', 'Later']);
      expect(await b.call('manga.sources.disabled')).toContain('qa.other');
      expect(await b.call('manga.browseTabs.get')).toEqual({ romance: { 'qa.manga': true }, general: { 'qa.manga': false } });
    } finally {
      b.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/** Median wall time of `n` runs of `fn` (ms). */
async function median(n: number, fn: () => Promise<unknown>): Promise<number> {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    await fn();
    t.push(performance.now() - t0);
  }
  return t.sort((a, b) => a - b)[Math.floor(n / 2)] as number;
}

describe('scale (built core, PC timings; the phone core runs without JIT: several times slower)', () => {
  it('500-series library, 100 reads per series, a 3,000-chapter list, 300 history rows, 50 categories: call latency', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-scale-'));
    const synced = path.join(dataDir, 'icloud', 'TachiNovel');
    mkdirSync(path.join(synced, 'manga'), { recursive: true });
    mkdirSync(path.join(synced, 'anime'), { recursive: true });
    const cats = Array.from({ length: 50 }, (_, i) => `Cat ${i}`);
    const entries: Record<string, unknown> = {};
    const series: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++) {
      const key = `s${i}`;
      entries[`qa.manga\u0001${key}`] = { sourceId: 'qa.manga', key, title: `Series ${i}`, categories: [cats[i % 50]], addedAt: i, lastReadAt: i * 1000, chapterCount: 300, unread: 200 };
      series[`qa.manga\u0001${key}`] = { chapters: Object.fromEntries(Array.from({ length: 100 }, (_, c) => [`c${c + 1}`, { read: true, page: 0, at: i * 1000 + c, number: c + 1 }])), lastChapterKey: 'c100' };
    }
    writeFileSync(path.join(synced, 'manga', 'library.json'), JSON.stringify({ schemaVersion: 1, categories: cats, entries }));
    writeFileSync(path.join(synced, 'manga', 'progress.json'), JSON.stringify({ schemaVersion: 1, series }));
    writeFileSync(path.join(synced, 'manga', 'history.json'), JSON.stringify({ schemaVersion: 1, entries: Array.from({ length: 300 }, (_, i) => ({ sourceId: 'qa.manga', key: `s${i}`, title: `Series ${i}`, chapterKey: 'c1', page: 0, at: i })) }));
    const anime: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++) anime[`demo-site\u0001show-${i}`] = { sourceId: 'demo-site', key: `show-${i}`, name: `Show ${i}`, list: 'watching', addedAt: i };
    writeFileSync(path.join(synced, 'anime', 'library.json'), JSON.stringify({ schemaVersion: 1, entries: anime }));
    const sizes = { library: statSync(path.join(synced, 'manga', 'library.json')).size, progress: statSync(path.join(synced, 'manga', 'progress.json')).size };
    const big = Array.from({ length: 3000 }, (_, i) => ({ key: `c${3000 - i}`, name: `Chapter ${3000 - i}`, number: 3000 - i, date: 1_765_000_000_000 + i }));
    const h = startCoreInVm({ wwwDir: www, dataDir, routes: { ...routes, 'https://manga.test/s/s0/ch': { body: JSON.stringify(big) } } });
    try {
      await h.call('manga.add', { code: MANGA });
      const cold = await median(1, () => h.call('manga.library.get'));
      const r = {
        'manga.library.get (cold, reads 2 files)': cold,
        'manga.library.get': await median(5, () => h.call('manga.library.get')),
        'manga.chapters (3,000, in library)': await median(3, () => h.call('manga.chapters', { sourceId: 'qa.manga', manga: { key: 's0', title: 'Series 0' } })),
        'manga.progress.set (page turn)': await median(9, () => h.call('manga.progress.set', { sourceId: 'qa.manga', key: 's0', chapter: { key: 'c2999', number: 2999 }, page: 3, pages: 40 })),
        'manga.history.list': await median(5, () => h.call('manga.history.list', { limit: 300 })),
        'manga.updates.list': await median(5, () => h.call('manga.updates.list')),
        'anime.library.get (500)': await median(5, () => h.call('anime.library.get')),
      };
      console.log(`scale: library.json ${(sizes.library / 1024).toFixed(0)} KB, progress.json ${(sizes.progress / 1024 / 1024).toFixed(1)} MB\n${Object.entries(r).map(([k, v]) => `  ${k}: ${v.toFixed(1)} ms`).join('\n')}`);
      const lib = await h.call<{ entries: unknown[]; categories: string[] }>('manga.library.get');
      expect(lib.entries).toHaveLength(500);
      expect(lib.categories).toHaveLength(50);
      for (const [k, v] of Object.entries(r)) expect(v, k).toBeLessThan(400);
    } finally {
      h.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('background update run cost (battery): 200 Manhwa series behind 300 ms of latency', () => {
  it('stays inside the 25 s budget, makes at most one chapter-list request per series, and resumes where it stopped', { timeout: 120_000 }, async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-bg-'));
    const synced = path.join(dataDir, 'icloud', 'TachiNovel', 'manga');
    mkdirSync(synced, { recursive: true });
    const entries: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) entries[`qa.manga\u0001s${i}`] = { sourceId: 'qa.manga', key: `s${i}`, title: `Series ${i}`, categories: [], addedAt: i, chapterCount: 3, unread: 0 };
    writeFileSync(path.join(synced, 'library.json'), JSON.stringify({ schemaVersion: 1, categories: [], entries }));
    const hits = new Map<string, number>();
    const writes = new Map<string, number>();
    const h = startCoreInVm({
      wwwDir: www,
      dataDir,
      routes,
      network: { latencyMs: 300 },
      fsFault: (op, p) => {
        if (op === 'writeText') {
          const k = p.replace(/\\/g, '/').split('/').slice(-2).join('/');
          writes.set(k, (writes.get(k) ?? 0) + 1);
        }
        return false;
      },
      router: (req) => {
        const m = /^https:\/\/manga\.test\/s\/(s\d+)\/ch$/.exec(req.url);
        if (!m) return undefined;
        hits.set(m[1] as string, (hits.get(m[1] as string) ?? 0) + 1);
        return { body: JSON.stringify([1, 2, 3, 4].map((n) => ({ key: `c${n}`, name: `Chapter ${n}`, number: n }))) };
      },
    });
    try {
      await h.call('manga.add', { code: MANGA });
      const t0 = Date.now();
      await h.call('updates.backgroundCheck', { budgetMs: 10_000, network: 'wifi' });
      const first = { ms: Date.now() - t0, series: hits.size, requests: [...hits.values()].reduce((a, b) => a + b, 0) };
      const t1 = Date.now();
      await h.call('updates.backgroundCheck', { budgetMs: 10_000, network: 'wifi' });
      const second = { ms: Date.now() - t1, series: hits.size, requests: [...hits.values()].reduce((a, b) => a + b, 0) };
      const w = (k: string): number => [...writes.entries()].filter(([f]) => f.startsWith(k)).reduce((n, [, v]) => n + v, 0);
      console.log(`background writes: manga/library.json ${w('manga/library.json')}, known ${w('manga/known')}, total ${[...writes.values()].reduce((a, b) => a + b, 0)} (${JSON.stringify(Object.fromEntries([...writes].sort((a, b) => b[1] - a[1]).slice(0, 6)))})`);
      console.log(`background run (10 s budget, 300 ms per request, 200 series): run 1 ${first.ms} ms, ${first.series} series, ${first.requests} requests; run 2 ${second.ms} ms, ${second.series} series total, ${second.requests} requests total`);
      expect(first.ms).toBeLessThan(11_000);
      expect(first.requests).toBe(first.series); // one request per series checked
      expect(second.series).toBeGreaterThan(first.series); // the next run goes on from the cursor, not from the top
      expect(Math.max(...hits.values())).toBeLessThanOrEqual(2);
      // Saves are batched per 20 series + once at the end of each run (before: 2 whole-file writes per series = 110).
      expect(w('manga/library.json')).toBeLessThanOrEqual(2 * (Math.ceil(second.series / 20) + 2));
      // Nothing found was lost: every checked series' chapter list is on disk.
      const known = JSON.parse(readFileSync(path.join(dataDir, 'local', 'TachiNovel', 'manga', 'known.json'), 'utf8')) as { series: Record<string, string[]> };
      expect(Object.keys(known.series).length).toBe(second.series);
    } finally {
      h.dispose();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
