/**
 * Efficiency pass 2026-12-12 (docs/perf/2026-12-12/EFFICIENCY.md), core side: the remembered answers give the same
 * results as working them out again, the taste model scaled to a later time equals one built then, and taste-file
 * writes are batched (one write per burst, flushed by media.flush) without losing a change. Invented data only.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { excludeRules, isExcludedGenre } from '../src/core/media/genre-exclude.ts';
import { isAiTag } from '../src/core/media/ai-filter.ts';
import { genreKey, tidyGenreName } from '../src/core/media/service.ts';
import { buildBase, buildModel, type FeatureCtx, featuresOf, featuresOfCached, HALF_LIFE_MS, modelAt, nameKey, TASTE_FILE, TASTE_WRITE_MS, TasteStore, type TasteFile } from '../src/core/media/taste.ts';

const NOW = Date.UTC(2026, 11, 12, 12);
const DAY = 86_400_000;

function memStore(): FileStore & { files: Map<string, string>; writes: string[] } {
  const files = new Map<string, string>();
  const writes: string[] = [];
  return {
    files,
    writes,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      writes.push(p);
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

describe('remembered answers match the plain functions', () => {
  it('isExcludedGenre: same answer twice, per extra list, and an extra list does not leak into the built-in answers', () => {
    const extra = excludeRules(['made up tag']);
    for (const n of ['Leaked', 'leaks', 'Hidden Cam (fake)', 'SpyCam', 'Younger Man', 'Kidnapping', 'Made-Up Tags', 'Beach']) {
      expect(isExcludedGenre(n)).toBe(isExcludedGenre(n));
      expect(isExcludedGenre(n, extra)).toBe(isExcludedGenre(n, extra));
    }
    expect(isExcludedGenre('Made-Up Tags', extra)).toBe(true);
    expect(isExcludedGenre('Made-Up Tags')).toBe(false);
    expect(isExcludedGenre('Made-Up Tags', excludeRules(['other']))).toBe(false);
    // Multi-word rules still need their words next to each other.
    expect(isExcludedGenre('hidden camera angles')).toBe(true);
    expect(isExcludedGenre('camera hidden')).toBe(false);
    expect(isExcludedGenre('barely legal')).toBe(true);
    expect(isExcludedGenre('legal barely')).toBe(false);
  });

  it('genreKey, tidyGenreName, isAiTag, nameKey: the second answer equals the first', () => {
    for (const n of ['Asian-Videos', 'video asian', 'BIG BOOBS', 'pov_joi', 'AI generated', 'Hoshino Ai', '  Ári   VALE ']) {
      expect(genreKey(n)).toBe(genreKey(n));
      expect(tidyGenreName(n)).toBe(tidyGenreName(n));
      expect(isAiTag(n)).toBe(isAiTag(n));
      expect(nameKey(n)).toBe(nameKey(n));
    }
    expect(genreKey('Asian-Videos')).toBe(genreKey('Video Asian'));
    expect(tidyGenreName('pov_joi')).toBe('POV JOI');
    expect(isAiTag('AI generated')).toBe(true);
    expect(isAiTag('Hoshino Ai')).toBe(false);
  });

  it('featuresOfCached: same features as featuresOf; another context or source is worked out again', () => {
    const ctxA: FeatureCtx = { genre: (n) => ({ key: genreKey(n), label: n }), sourceName: (id) => id.toUpperCase() };
    const ctxB: FeatureCtx = { genre: () => null, sourceName: (id) => id };
    const p = { id: '1', hasVideo: true, height: 1080, durationSec: 400, groups: [{ kind: 'genre' as const, id: 'c', name: 'Cosplay' }, { kind: 'person' as const, id: 'a', name: 'Ari Vale' }] };
    expect(featuresOfCached('aa', p, ctxA)).toEqual(featuresOf('aa', p, ctxA));
    expect(featuresOfCached('aa', p, ctxA)).toBe(featuresOfCached('aa', p, ctxA));
    expect(featuresOfCached('aa', p, ctxB)).toEqual(featuresOf('aa', p, ctxB));
    expect(featuresOfCached('bb', p, ctxA).map((f) => f.key)).toContain('source:bb');
  });
});

describe('taste model scaled to now', () => {
  const ctx: FeatureCtx = { genre: (n) => ({ key: genreKey(n), label: n }), sourceName: (id) => id };
  const file: Pick<TasteFile, 'likes' | 'signals' | 'muted'> = {
    likes: Array.from({ length: 40 }, (_, i) => ({ sourceId: i % 2 ? 'aa' : 'bb', post: { id: `p${i}`, hasVideo: true, height: 720 + (i % 3) * 360, groups: [{ kind: 'genre' as const, id: `g${i % 5}`, name: `Genre ${i % 5}` }] }, at: NOW - i * DAY })),
    signals: [{ k: 'skip' as const, sourceId: 'aa', post: { id: 'x', hasVideo: true, groups: [{ kind: 'genre' as const, id: 'g1', name: 'Genre 1' }] }, at: NOW - 3 * DAY }],
    muted: ['genre:genre4'],
  };

  it('a base built earlier and scaled equals a model built at the later time (hidden overlay included)', () => {
    const later = NOW + 17 * DAY + 12345;
    const hidden = [{ key: 'genre:genre2', label: 'Genre 2', type: 'genre' as const }];
    const scaled = modelAt(buildBase(file, ctx, NOW), later, hidden);
    const fresh = buildModel(file, ctx, later, hidden);
    expect([...scaled.weights.keys()].sort()).toEqual([...fresh.weights.keys()].sort());
    for (const [k, w] of fresh.weights) expect(scaled.weights.get(k)).toBeCloseTo(w, 12);
    expect(scaled.weights.get('genre:genre2')).toBe(-5);
    expect(scaled.weights.has('genre:genre4')).toBe(false);
    expect(scaled.ready).toBe(fresh.ready);
    // One half-life later every learned weight is half.
    const base = buildBase(file, ctx, NOW);
    const half = modelAt(base, NOW + HALF_LIFE_MS);
    for (const [k, w] of base.weights) expect(half.weights.get(k)).toBeCloseTo(w / 2, 12);
  });
});

describe('taste file writes are batched', () => {
  it('a burst of likes and signals writes once after TASTE_WRITE_MS; flush writes at once; nothing is lost', async () => {
    const store = memStore();
    const timers = new Map<number, { ms: number; cb: () => void }>();
    let id = 0;
    const timer = { set: (ms: number, cb: () => void) => (timers.set(++id, { ms, cb }), id), clear: (n: number) => void timers.delete(n) };
    const t = new TasteStore({ store, now: () => NOW, log: () => undefined, timer });
    const v0 = t.version;
    for (let i = 0; i < 20; i++) await t.like('aa', { id: `p${i}`, hasVideo: true }, true);
    for (let i = 0; i < 20; i++) await t.signal('skip', 'aa', { id: `s${i}`, hasVideo: true });
    expect(store.writes.filter((p) => p === TASTE_FILE)).toHaveLength(0);
    // The model sees every change at once (version bumped per change).
    expect(t.version).toBe(v0 + 40);
    expect([...timers.values()].map((x) => x.ms)).toEqual([TASTE_WRITE_MS]);
    for (const [k, x] of [...timers]) {
      timers.delete(k);
      x.cb();
    }
    await Promise.resolve();
    expect(store.writes.filter((p) => p === TASTE_FILE)).toHaveLength(1);
    const saved = JSON.parse(store.files.get(TASTE_FILE) ?? '{}') as TasteFile;
    expect(saved.likes).toHaveLength(20);
    expect(saved.signals).toHaveLength(20);
    // The next change waits again; flush (app to background, backups) writes it now and cancels the timer.
    await t.like('aa', { id: 'late', hasVideo: true }, true);
    expect(timers.size).toBe(1);
    await t.flush();
    expect(timers.size).toBe(0);
    expect((JSON.parse(store.files.get(TASTE_FILE) ?? '{}') as TasteFile).likes[0]?.post.id).toBe('late');
    // Nothing waiting: flush writes nothing.
    const n = store.writes.length;
    await t.flush();
    expect(store.writes.length).toBe(n);
  });

  it('a restore (reload) drops a waiting write of the old copy', async () => {
    const store = memStore();
    const timers = new Map<number, () => void>();
    let id = 0;
    const t = new TasteStore({ store, now: () => NOW, log: () => undefined, timer: { set: (_ms, cb) => (timers.set(++id, cb), id), clear: (n) => void timers.delete(n) } });
    await t.like('aa', { id: 'old', hasVideo: true }, true);
    store.files.set(TASTE_FILE, JSON.stringify({ schemaVersion: 1, likes: [{ sourceId: 'bb', post: { id: 'restored', hasVideo: true }, at: NOW }], signals: [], muted: [] }));
    t.reload();
    expect(timers.size).toBe(0);
    await t.flush();
    expect((await t.load()).likes.map((x) => x.post.id)).toEqual(['restored']);
  });
});

// ---- Manhwa state writes ------------------------------------------------------------------------------------------
import * as mangaLib from '../src/core/lazy/manga-host.ts';
import { MangaService, PROGRESS_WRITE_MS } from '../src/core/manga/service.ts';

const MANGA_SRC = `module.exports = { format: 'tachinovel-manga/1', create(ctx) { return {
  id: 'eff.js', name: 'Eff', site: 'https://manga.test', version: '1.0', lang: 'en', adult: false,
  async popular() { return { items: [], hasNext: false }; }, async latest() { return { items: [], hasNext: false }; },
  async search() { return { items: [], hasNext: false }; }, async details(key) { return { key, title: 'Series ' + key, genres: [], status: 'ongoing' }; },
  async chapters(key) { return Array.from({ length: 30 }, (_, i) => ({ key: key + '/c' + (30 - i), name: 'Chapter ' + (30 - i), number: 30 - i, date: ${NOW} - i * 86400000 })); },
  async pages() { return []; } }; } };`;

interface MangaState {
  series: Record<string, { chapters: Record<string, { page: number; read: boolean }> } & string[]>;
  entries: { chapterKey: string }[];
}
const stateOf = (st: { files: Map<string, string> }, path: string): MangaState => JSON.parse(st.files.get(path) ?? '{}') as MangaState;

async function mangaSetup() {
  const local = memStore();
  const synced = memStore();
  const timers = new Map<number, () => void>();
  let id = 0;
  const timer = { set: (_ms: number, cb: () => void) => (timers.set(++id, cb), id), clear: (n: number) => void timers.delete(n) };
  const svc = new MangaService({
    local,
    synced,
    loadLib: () => Promise.resolve(mangaLib as never),
    get: (url) => Promise.reject(new Error(`no network: ${url}`)),
    getBytes: (req) => Promise.reject(new Error(`no network: ${req.url}`)),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => NOW,
    timer,
  });
  await svc.add({ code: MANGA_SRC }, { silent: true });
  await svc.libraryAdd('eff.js', { key: 's1', title: 'Series s1' });
  const fire = (): void => {
    for (const [k, cb] of [...timers]) {
      timers.delete(k);
      cb();
    }
  };
  return { svc, local, synced, timers, fire };
}

describe('Manhwa state writes', () => {
  it('reopening a library series whose chapter list did not change writes nothing', async () => {
    const { svc, local, synced } = await mangaSetup();
    await svc.chapters('eff.js', { key: 's1', title: 'Series s1' });
    await new Promise((r) => setTimeout(r, 0));
    const n = local.writes.length + synced.writes.length;
    expect(stateOf(local, 'manga/known.json').series['eff.js\u0001s1']).toHaveLength(30);
    for (let i = 0; i < 3; i++) await svc.chapters('eff.js', { key: 's1', title: 'Series s1' });
    await new Promise((r) => setTimeout(r, 0));
    expect(local.writes.length + synced.writes.length).toBe(n);
    const lib = await svc.libraryGet();
    expect(lib.entries.find((e) => e.key === 's1')?.chapterCount).toBe(30);
  });

  it('reader progress is written once per burst, at once when a chapter turns read, and by flush', async () => {
    const { svc, synced, timers, fire } = await mangaSetup();
    await svc.chapters('eff.js', { key: 's1', title: 'Series s1' });
    const writes = (): string[] => synced.writes.filter((p) => p === 'manga/progress.json');
    const n0 = writes().length;
    for (let page = 1; page <= 5; page++) await svc.progressSet({ sourceId: 'eff.js', key: 's1', chapter: { key: 's1/c1', number: 1 }, page, pages: 40 });
    expect(writes().length).toBe(n0);
    expect(timers.size).toBeGreaterThan(0);
    // The screens read the new place at once (memory), before the file is written.
    expect((await svc.progressGet('eff.js', 's1')).chapters['s1/c1']?.page).toBe(5);
    fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(writes().length).toBe(n0 + 1);
    expect(stateOf(synced, 'manga/progress.json').series['eff.js\u0001s1']?.chapters['s1/c1']?.page).toBe(5);
    // Last page = read: written at once.
    await svc.progressSet({ sourceId: 'eff.js', key: 's1', chapter: { key: 's1/c1', number: 1 }, page: 39, pages: 40 });
    await new Promise((r) => setTimeout(r, 0));
    expect(writes().length).toBe(n0 + 2);
    expect(stateOf(synced, 'manga/progress.json').series['eff.js\u0001s1']?.chapters['s1/c1']?.read).toBe(true);
    // A waiting write goes out with flush (app to the background, backups), and the timer is gone.
    await svc.progressSet({ sourceId: 'eff.js', key: 's1', chapter: { key: 's1/c2', number: 2 }, page: 7, pages: 40 });
    await svc.flush();
    expect(timers.size).toBe(0);
    expect(stateOf(synced, 'manga/progress.json').series['eff.js\u0001s1']?.chapters['s1/c2']?.page).toBe(7);
    expect(stateOf(synced, 'manga/history.json').entries[0]?.chapterKey).toBe('s1/c2');
    expect(PROGRESS_WRITE_MS).toBeGreaterThan(0);
  });

  it('a restore (reloadState) drops a waiting write instead of writing the old copy over the restored file', async () => {
    const { svc, synced, timers, fire } = await mangaSetup();
    await svc.progressSet({ sourceId: 'eff.js', key: 's1', chapter: { key: 's1/c3', number: 3 }, page: 2, pages: 40 });
    synced.files.set('manga/progress.json', JSON.stringify({ schemaVersion: 1, series: {} }));
    await svc.reloadState();
    expect(timers.size).toBe(0);
    fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(stateOf(synced, 'manga/progress.json').series).toEqual({});
  });
});

// ---- Manhwa UI memory caps (src/ui/manga/core-adapter.ts) ---------------------------------------------------------
import { coreAnswer } from '../src/ui/manga/core-adapter.ts';

describe('Manhwa UI chapter-list cap', () => {
  it('keeps the 40 most recent series lists; an older one is sent as its key and asked for again when needed', async () => {
    const asked: string[] = [];
    const sent: unknown[] = [];
    const call = <T,>(method: string, args?: unknown): Promise<T> => {
      const a = (args ?? {}) as { manga?: { key: string }; chapter?: unknown };
      if (method === 'manga.chapters') {
        asked.push(a.manga?.key ?? '');
        return Promise.resolve([{ key: `${a.manga?.key}/c1`, number: 1, locked: true }] as T);
      }
      if (method === 'manga.progress.set') sent.push(a.chapter);
      return Promise.resolve({} as T);
    };
    for (let i = 0; i < 41; i++) await coreAnswer(call, 'manga.chapters', { sourceId: 'cap.js', key: `s${i}`, title: `S${i}` });
    // s1 is still known: its chapter goes back exactly as the core gave it (lock state, number).
    await coreAnswer(call, 'manga.progress.set', { sourceId: 'cap.js', key: 's1', chapterKey: 's1/c1', page: 1 });
    expect(sent.at(-1)).toEqual({ key: 's1/c1', number: 1, locked: true });
    // s0 fell out (41 lists opened): the progress save sends the key alone, like after an app restart.
    await coreAnswer(call, 'manga.progress.set', { sourceId: 'cap.js', key: 's0', chapterKey: 's0/c1', page: 1 });
    expect(sent.at(-1)).toEqual({ key: 's0/c1' });
    // A call that needs the chapter's own data (open a chapter) asks the core for the list again.
    asked.length = 0;
    await coreAnswer(call, 'manga.pages', { sourceId: 'cap.js', key: 's0', chapterKey: 's0/c1' }).catch(() => undefined);
    expect(asked).toEqual(['s0']);
  });
});
