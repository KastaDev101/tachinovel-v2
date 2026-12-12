/**
 * Galleries core under load (QA audit 2026-12-10): page caps, adapter call deadlines, the lookup time budget and lanes,
 * the mixed feed's source+id dedupe, the split state files (and the migration from the single state.json), batched
 * position writes, the slim Saved calls, the compact/unchanged genre answers and the size caps on stored values.
 * Every site here is invented (*.test hosts).
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { cleanPage, cleanPost, MAX_ADAPTER_KEYS, MAX_COVERS, MAX_PAGE_ITEMS, type MediaLimits, MediaService, type MediaServiceDeps, postKey, shortHash } from '../src/core/media/service.ts';

/** In-memory FileStore that counts what is written (bytes per file). */
function store(): FileStore & { files: Map<string, string>; writes: { path: string; chars: number }[]; failNext: Set<string> } {
  const files = new Map<string, string>();
  const writes: { path: string; chars: number }[] = [];
  const failNext = new Set<string>();
  return {
    files,
    writes,
    failNext,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      if (failNext.delete(p)) return Promise.reject(new Error(`disk full: ${p}`));
      writes.push({ path: p, chars: t.length });
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => {
      files.delete(p);
    },
    move: (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** A real cancellable timer (setTimeout) in the shape the core host gives the service. */
function timer(): NonNullable<MediaServiceDeps['timer']> {
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  return {
    set(ms, cb) {
      const id = next++;
      handles.set(
        id,
        setTimeout(() => {
          handles.delete(id);
          cb();
        }, ms),
      );
      return id;
    },
    clear(id) {
      clearTimeout(handles.get(id));
      handles.delete(id);
    },
  };
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A source over the mock site below. /list?page=N&n=K: K video posts p1..pK (same ids on every page and every source:
 * ids collide on purpose); /post/<id>: a post page after `postDelay` ms (2 photos); /hang: never answers.
 */
const SRC = (id: string, extra = '') => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const json = async (u) => JSON.parse((await ctx.http.get('https://${id}.test' + u)).text);
  return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'], ${extra}
    async latest(page) { return json('/list?page=' + page); },
    async search(q, page) { return json('/list?page=' + page + '&q=' + encodeURIComponent(q)); },
    async groups(kind, page) { return json('/groups?page=' + page); },
    async groupPosts(g, page) { return json('/list?page=' + page + '&g=' + g.id); },
    async post(id) { return json('/post/' + id); },
    async resolveVideo() { await ctx.http.get('https://${id}.test/hang'); return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; },
    extraProbe() { return 'still here'; },
  }; } };`;

interface Site {
  requests: string[];
  postDelay: number;
  listSize: number;
  groupCount: number;
  fail: Set<string>;
  /** Same page for every page number (an endless repeating list). */
  repeat: boolean;
}

function setup(opts: { local?: ReturnType<typeof store>; limits?: Partial<MediaLimits>; noTimer?: boolean } = {}): { svc: MediaService; site: Site; local: ReturnType<typeof store> } {
  const local = opts.local ?? store();
  const site: Site = { requests: [], postDelay: 0, listSize: 3, groupCount: 3, fail: new Set(), repeat: true };
  const lib = {
    createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
      createMediaAdapter(
        code,
        {
          ...deps,
          loadHtml: () => {
            throw new Error('unused');
          },
          wrapHtml: () => {
            throw new Error('unused');
          },
          aesCbcDecrypt: () => new Uint8Array(),
        },
        label,
      ),
  };
  const reply = (body: unknown) => ({ status: 200, url: '', text: JSON.stringify(body), headers: {} });
  const svc = new MediaService({
    local,
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: async (url) => {
      const u = new URL(url);
      const src = u.host.replace(/\.test$/, '');
      site.requests.push(`${src}${u.pathname}${u.search}`);
      if (site.fail.has(src)) throw new Error('offline');
      const pg = Number(u.searchParams.get('page') ?? '1');
      if (u.pathname === '/list') {
        const base = site.repeat ? 0 : (pg - 1) * site.listSize;
        return reply({ items: Array.from({ length: site.listSize }, (_, i) => ({ id: `p${base + i + 1}`, title: `${src} ${base + i + 1}`, hasVideo: true })), hasNext: true });
      }
      if (u.pathname === '/groups') return reply({ items: Array.from({ length: site.groupCount }, (_, i) => ({ kind: 'genre', id: `g${i}`, name: `Genre ${i}`, count: i })), hasNext: false });
      if (u.pathname.startsWith('/post/')) {
        if (site.postDelay) await wait(site.postDelay);
        return reply({ id: u.pathname.slice(6), title: 't', hasVideo: true, photos: [{ url: `https://${src}.test/a.jpg` }, { url: `https://${src}.test/b.jpg` }], videos: [{ ref: 'v' }], groups: [] });
      }
      if (u.pathname === '/hang') return new Promise<never>(() => undefined);
      return { status: 404, url, text: '', headers: {} };
    },
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.now(),
    ...(opts.noTimer ? {} : { timer: timer() }),
    limits: { callMs: 300, lookupMs: 150, progressMs: 10_000, batchMs: 20, ...opts.limits },
  });
  return { svc, site, local };
}

const postsAsked = (site: Site, src: string): number => site.requests.filter((r) => r.startsWith(`${src}/post/`)).length;

describe('page caps', () => {
  it('keeps at most 500 posts a page and stops cleaning there (3,000-post page: 983 KB before)', () => {
    const items = Array.from({ length: 3000 }, (_, i) => ({ id: `p${i}`, title: 'x'.repeat(200), cover: `https://img.test/${i}.jpg`, hasVideo: true, durationSec: 600, height: 1080 }));
    const uncapped = cleanPage({ items, hasNext: true }, cleanPost, Number.POSITIVE_INFINITY);
    const page = cleanPage({ items, hasNext: true }, cleanPost);
    expect(page.items).toHaveLength(MAX_PAGE_ITEMS);
    expect(page.hasNext).toBe(true);
    const before = JSON.stringify(uncapped).length;
    const after = JSON.stringify(page).length;
    expect(after).toBeLessThan(before / 5);
    // Bad items don't count toward the cap.
    expect(cleanPage({ items: [null, { id: '' }, ...items.slice(0, 600)], hasNext: false }, cleanPost).items[0]?.id).toBe('p0');
  });

  it('caps a list call over the bridge, and group pages at 1,000; the genre index reads every genre', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('big') }, { silent: true });
    site.listSize = 3000;
    expect((await svc.latest('big', 1, 'all')).items).toHaveLength(500);
    site.groupCount = 2500;
    expect((await svc.groups('big', 'person', 1, undefined)).items).toHaveLength(1000);
    expect((await svc.genres(true)).genres).toHaveLength(2500);
  });

  it('treats a 0 s length as unknown (looked up), not "0:00"', () => {
    expect(cleanPost({ id: 'a', title: '', hasVideo: true, durationSec: 0 })).not.toHaveProperty('durationSec');
    expect(cleanPost({ id: 'a', title: '', hasVideo: true, durationSec: 36_000 })?.durationSec).toBe(36_000);
  });
});

describe('adapter call deadline', () => {
  it('fails a call that never answers with a retryable TIMEOUT; the adapter\'s other members still read through', async () => {
    const { svc } = setup({ limits: { callMs: 80 } });
    await svc.add({ code: SRC('slow') }, { silent: true });
    const t0 = Date.now();
    await expect(svc.video('slow', 'v')).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true, message: expect.stringMatching(/took too long/) as unknown });
    expect(Date.now() - t0).toBeLessThan(1000);
    const a = await (svc as unknown as { loadAdapter(id: string): Promise<{ id: string; extraProbe(): string }> }).loadAdapter('slow');
    expect(a.id).toBe('slow');
    expect(a.extraProbe()).toBe('still here');
    // Normal calls are untouched.
    expect((await svc.latest('slow', 1, 'all')).items).toHaveLength(3);
  });

  it('has no deadline without a host timer (older hosts)', async () => {
    const { svc } = setup({ noTimer: true });
    await svc.add({ code: SRC('free') }, { silent: true });
    const r = await Promise.race([svc.video('free', 'v').then(() => 'answered', () => 'failed'), wait(150).then(() => 'still waiting')]);
    expect(r).toBe('still waiting');
  });
});

describe('lookup time budget and lanes', () => {
  it('"Both" returns after the budget with what it knows; the rest comes back as pending and fills in later', async () => {
    const { svc, site } = setup({ limits: { lookupMs: 150 } });
    // No start gap (the default 150 ms pacing would itself use up this short budget).
    await svc.add({ code: SRC('both', 'rate: { minGapMs: 0 },') }, { silent: true });
    site.listSize = 12;
    site.postDelay = 100; // 12 lookups, 3 at a time = 400 ms without a budget
    const t0 = Date.now();
    const res = await svc.latest('both', 1, 'all', { type: 'both' });
    const took = Date.now() - t0;
    expect(took).toBeLessThan(330);
    const known = res.items.map((x) => x.id);
    const pending = (res.pending ?? []).map((x) => x.id);
    expect(known.length).toBeGreaterThan(0);
    expect(pending.length).toBeGreaterThan(0);
    expect(known.length + pending.length).toBe(12);
    expect(known.some((id) => pending.includes(id))).toBe(false);
    // The UI asks for the pending ones; reads that finished in the background are already remembered.
    const counts = await svc.photoCountsOf('both', pending);
    expect(Object.keys(counts).sort()).toEqual([...pending].sort());
    expect(Object.values(counts).every((n) => n === 2)).toBe(true);
    // Every post page was read once at most (no double reads for the fill-in).
    await wait(150);
    expect(postsAsked(site, 'both')).toBeLessThanOrEqual(12 + pending.length);
  });

  it('a newer request in the same lane (or media.cancel) stops the older one\'s lookups', async () => {
    const { svc, site } = setup({ limits: { lookupMs: 5000 } });
    await svc.add({ code: SRC('lane') }, { silent: true });
    site.listSize = 24;
    site.postDelay = 40;
    const first = svc.latest('lane', 1, 'all', { minMinutes: 1 }, 'lane:latest');
    await wait(60);
    expect(svc.cancel('lane:latest')).toEqual({ cancelled: true });
    const page = await first;
    await wait(100);
    expect(postsAsked(site, 'lane')).toBeLessThan(12); // 24 without the cancel
    expect(page.items.length + (page.pending?.length ?? 0)).toBeLessThanOrEqual(24);
    expect(svc.cancel('never-used')).toEqual({ cancelled: false });
  });
});

describe('mixed feed (media.mix)', () => {
  it('keeps posts with the same id from different sources, drops repeats, and stops repeating pages in a lane', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('aa') }, { silent: true });
    await svc.add({ code: SRC('bb') }, { silent: true });
    const parts = [
      { sourceId: 'aa', list: 'latest' },
      { sourceId: 'bb', list: 'latest' },
      { sourceId: 'aa', list: 'latest' }, // the same list twice: its posts once
    ];
    const p1 = await svc.mix(parts, 1, { lane: 'watch', videoOnly: true });
    expect(p1.items.map((x) => postKey(x.sourceId, x.id))).toEqual(['aa|p1', 'bb|p1', 'aa|p2', 'bb|p2', 'aa|p3', 'bb|p3']);
    expect(p1.hasNext).toBe(true);
    // The site repeats page 1 forever: page 2 brings nothing new.
    const p2 = await svc.mix(parts, 2, { lane: 'watch' });
    expect(p2.items).toEqual([]);
    // New pages bring new posts again.
    site.repeat = false;
    const p3 = await svc.mix(parts, 3, { lane: 'watch' });
    expect(p3.items.map((x) => postKey(x.sourceId, x.id))).toEqual(['aa|p7', 'bb|p7', 'aa|p8', 'bb|p8', 'aa|p9', 'bb|p9']);
    // Page 1 starts the lane afresh.
    site.repeat = true;
    expect((await svc.mix(parts, 1, { lane: 'watch' })).items).toHaveLength(6);
  });

  it('skips a failing source (reported, not asked again in the lane); fails only when every source fails', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('ok1') }, { silent: true });
    await svc.add({ code: SRC('down') }, { silent: true });
    site.fail.add('down');
    const parts = [
      { sourceId: 'ok1', list: 'latest' },
      { sourceId: 'down', list: 'search', query: 'cos' },
    ];
    const p1 = await svc.mix(parts, 1, { lane: 'cos' });
    expect(p1.failed).toEqual(['down']);
    expect(p1.done).toEqual(['down']);
    expect(p1.items.every((x) => x.sourceId === 'ok1')).toBe(true);
    const asked = site.requests.filter((r) => r.startsWith('down/')).length;
    await svc.mix(parts, 2, { lane: 'cos' });
    expect(site.requests.filter((r) => r.startsWith('down/')).length).toBe(asked);
    site.fail.add('ok1');
    await expect(svc.mix(parts, 1, {})).rejects.toMatchObject({ code: 'NETWORK', retryable: true });
    await expect(svc.mix([], 1, {})).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });
});

/** A single state.json as builds before the split wrote it. */
function legacyState(saved: number, downloads: number): Record<string, unknown> {
  const post = (i: number) => ({ id: `p${i}`, title: `A fairly long post title number ${i} with words`, cover: `https://img.legacy.test/covers/${i}/large.webp`, hasVideo: true, durationSec: 600 + i, height: 1080 });
  return {
    schemaVersion: 1,
    follows: [{ sourceId: 'old', group: { kind: 'person', id: 'g1', name: 'Ann' }, at: 1 }],
    history: Array.from({ length: 300 }, (_, i) => ({ sourceId: 'old', post: post(i), at: 1000 - i, ...(i < 50 ? { position: i * 10, duration: 900 } : {}) })),
    saved: Array.from({ length: saved }, (_, i) => ({ sourceId: 'old', post: post(i), at: 5000 - i })),
    downloads: Array.from({ length: downloads }, (_, i) => ({ sourceId: 'old', post: post(i), at: 2000 - i, id: `old_p${i}`, files: [{ name: 'v01.mp4', kind: 'video', bytes: 123456 }] })),
    accountSynced: { old: Array.from({ length: 2000 }, (_, i) => `p${i}`) },
    enhanceQueue: [{ id: 'old_p1', name: 'v01.mp4', target: '4k' }],
  };
}

describe('gallery state files', () => {
  const CODE_OLD = SRC('old');

  it('splits an old single state.json into part files once, losing nothing, and keeps a copy', async () => {
    const local = store();
    const old = legacyState(5000, 1000);
    const oldText = JSON.stringify(old);
    local.files.set('media/state.json', oldText);
    const { svc } = setup({ local });
    await svc.add({ code: CODE_OLD }, { silent: true });
    expect((await svc.saved()).length).toBe(5000);
    expect(await svc.saved()).toEqual(old.saved);
    expect(await svc.downloads()).toEqual(old.downloads);
    expect(await svc.history()).toEqual(old.history);
    expect((await svc.follows()).map((f) => f.group.id)).toEqual(['g1']);
    // The removed Enhance feature's queue is not carried into the split head (clearEnhanceState reports it).
    expect(JSON.parse(local.files.get('media/state.json') ?? '{}')).not.toHaveProperty('enhanceQueue');
    expect(local.files.get('media/state.v1.bak.json')).toBe(oldText);
    const head = JSON.parse(local.files.get('media/state.json') ?? '{}') as Record<string, unknown>;
    expect(head.schemaVersion).toBe(2);
    expect(head).not.toHaveProperty('saved');
    for (const f of ['saved', 'downloads', 'history', 'progress', 'account-synced']) expect(local.files.has(`media/${f}.json`), f).toBe(true);
    // Relaunch over the same files: the same data, read from the parts.
    const again = setup({ local });
    expect(await again.svc.saved()).toEqual(old.saved);
    expect(await again.svc.history()).toEqual(old.history);
    expect(await again.svc.downloads()).toEqual(old.downloads);
    // Account sync marks survived: no first-run paging needed (checked by the sync tests in media.test.ts).
    expect((JSON.parse(local.files.get('media/account-synced.json') ?? '{}') as { items: Record<string, string[]> }).items.old).toHaveLength(2000);
  });

  it('clears what the removed offline Enhance left (queue, file marks, settings) once; downloads and files stay', async () => {
    const local = store();
    const old = legacyState(3, 2);
    const downloads = old.downloads as { id: string; files: Record<string, unknown>[] }[];
    const marked = { name: 'v01.mp4', kind: 'video', bytes: 999, width: 3840, height: 2160, fps: 60, enhanced: '4k', fpsKept: true };
    downloads[0] = { ...(downloads[0] as { id: string; files: Record<string, unknown>[] }), files: [marked, { name: 'p01.jpg', kind: 'photo', bytes: 10 }] };
    local.files.set('media/state.json', JSON.stringify(old));
    local.files.set('media/prefs.json', JSON.stringify({ hideAi: false, upscale: true, enhanceTarget: '4k', enhanceFps: 120 }));
    const { svc } = setup({ local });
    expect(await svc.clearEnhanceState()).toEqual({ jobs: 1, marks: 1, prefs: true });
    // Every download and every file is still there, with its size and measured quality; only the marks went.
    const after = await svc.downloads();
    expect(after.map((d) => d.id)).toEqual(downloads.map((d) => d.id));
    expect(after[0]?.files).toEqual([
      { name: 'v01.mp4', kind: 'video', bytes: 999, width: 3840, height: 2160, fps: 60 },
      { name: 'p01.jpg', kind: 'photo', bytes: 10 },
    ]);
    expect(local.files.get('media/downloads.json')).not.toMatch(/enhanced|fpsKept/);
    expect(JSON.parse(local.files.get('media/state.json') ?? '{}')).not.toHaveProperty('enhanceQueue');
    // Other settings are kept; the Enhance ones are gone from the file.
    const prefs = JSON.parse(local.files.get('media/prefs.json') ?? '{}') as Record<string, unknown>;
    expect(prefs).toMatchObject({ hideAi: false, upscale: true });
    expect(prefs).not.toHaveProperty('enhanceTarget');
    expect(prefs).not.toHaveProperty('enhanceFps');
    // Nothing left: a second run finds nothing (and a relaunch reads the same downloads).
    expect(await svc.clearEnhanceState()).toEqual({ jobs: 0, marks: 0, prefs: false });
    expect(await setup({ local }).svc.downloads()).toEqual(after);
  });

  it('a split stopped half-way (disk error on state.json) splits again from the old file, and later saves are kept', async () => {
    const local = store();
    const old = legacyState(20, 5);
    local.files.set('media/state.json', JSON.stringify(old));
    local.failNext.add('media/state.json');
    const first = setup({ local });
    await first.svc.add({ code: CODE_OLD }, { silent: true });
    expect((await first.svc.saved()).length).toBe(20);
    // state.json is still the old file; a save in this run also writes the v2 head (and the new Saved list).
    expect((JSON.parse(local.files.get('media/state.json') ?? '{}') as { schemaVersion: number }).schemaVersion).toBe(1);
    await first.svc.save('old', { id: 'new1', title: 'New', hasVideo: false }, true);
    expect((JSON.parse(local.files.get('media/state.json') ?? '{}') as { schemaVersion: number }).schemaVersion).toBe(2);
    const again = setup({ local });
    const saved = await again.svc.saved();
    expect(saved).toHaveLength(21);
    expect(saved[0]?.post.id).toBe('new1');
  });

  it('a part file that is not JSON is kept aside; the other parts load', async () => {
    const local = store();
    local.files.set('media/state.json', JSON.stringify({ schemaVersion: 2, follows: [{ sourceId: 'old', group: { kind: 'person', id: 'g1', name: 'Ann' }, at: 1 }] }));
    local.files.set('media/saved.json', '{ broken');
    local.files.set('media/history.json', JSON.stringify({ schemaVersion: 1, items: [{ sourceId: 'old', post: { id: 'h1', title: 't', hasVideo: true }, at: 5 }] }));
    const { svc } = setup({ local });
    await svc.add({ code: CODE_OLD }, { silent: true });
    expect(await svc.saved()).toEqual([]);
    expect((await svc.history()).map((h) => h.post.id)).toEqual(['h1']);
    expect([...local.files.keys()].some((k) => /^media\/saved\.bad-\d+\.json$/.test(k))).toBe(true);
  });

  it('a position tick writes only the small positions file, at most once per interval; flush writes the last one', async () => {
    const local = store();
    local.files.set('media/state.json', JSON.stringify(legacyState(5000, 1000)));
    const { svc } = setup({ local, limits: { progressMs: 300 } });
    await svc.add({ code: CODE_OLD }, { silent: true });
    await svc.history();
    const before = (local.files.get('media/state.v1.bak.json') ?? '').length; // what every tick rewrote before
    await wait(320); // the split just wrote the positions file too
    local.writes.length = 0;
    expect(await svc.progress('old', 'p3', 42.4, 900)).toEqual({ quiet: true });
    expect(local.writes.map((w) => w.path)).toEqual(['media/progress.json']);
    const tick = local.writes[0]?.chars ?? 0;
    expect(tick).toBeLessThan(before / 100);
    // Ticks inside the interval wait (in memory at once).
    await svc.progress('old', 'p3', 47, 900);
    await svc.progress('old', 'p3', 52, 900);
    expect(local.writes).toHaveLength(1);
    expect((await svc.history()).find((h) => h.post.id === 'p3')?.position).toBe(52);
    await svc.flush();
    expect(local.writes.map((w) => w.path)).toEqual(['media/progress.json', 'media/progress.json']);
    const again = setup({ local });
    expect((await again.svc.history()).find((h) => h.post.id === 'p3')).toMatchObject({ position: 52, duration: 900 });
    // Measured numbers for the report.
    console.info(`[measure] bytes written per position save: before ${before}, after ${tick}`);
  });

  it('the timer writes the last position after the interval; a save of something else takes it along', async () => {
    const local = store();
    local.files.set('media/state.json', JSON.stringify(legacyState(10, 0)));
    const { svc } = setup({ local, limits: { progressMs: 80 } });
    await svc.add({ code: CODE_OLD }, { silent: true });
    await svc.progress('old', 'p1', 5, 900);
    local.writes.length = 0;
    await svc.progress('old', 'p1', 9, 900);
    expect(local.writes).toHaveLength(0);
    await wait(150);
    expect(local.writes.map((w) => w.path)).toEqual(['media/progress.json']);
    await svc.progress('old', 'p1', 12, 900);
    await svc.save('old', { id: 'x', title: 'x', hasVideo: false }, true);
    // Both files are written; their order depends on timer timing under load. (A save also records its taste signal
    // in media/taste.json since Likes, 2026-12-12: not part of the state files measured here.)
    expect(local.writes.map((w) => w.path).filter((x) => x !== 'media/taste.json').slice(-2).sort()).toEqual(['media/progress.json', 'media/saved.json']);
  });
});

describe('Saved without the whole list', () => {
  it('pages, keys, membership and the count after a save', async () => {
    const local = store();
    local.files.set('media/state.json', JSON.stringify(legacyState(5000, 0)));
    const { svc } = setup({ local });
    await svc.add({ code: SRC('old') }, { silent: true });
    const all = await svc.saved();
    expect(await svc.saved({ offset: 60, limit: 60 })).toEqual(all.slice(60, 120));
    const keys = await svc.savedKeys();
    expect(keys.count).toBe(5000);
    expect(keys.keys[0]).toBe('old|p0');
    expect(await svc.savedHas(['old|p1', 'old|nope', 'other|p1', 7])).toEqual(['old|p1']);
    expect(await svc.save('old', { id: 'fresh', title: 'f', hasVideo: true }, true)).toEqual({ saved: true, count: 5000, key: 'old|fresh' });
    expect(await svc.save('old', { id: 'fresh', title: 'f', hasVideo: true }, false)).toEqual({ saved: false, count: 4999, key: 'old|fresh' });
    const full = JSON.stringify(all).length;
    const slim = JSON.stringify(keys).length;
    expect(slim).toBeLessThan(full / 4);
    console.info(`[measure] media.saved ${full} chars vs media.savedKeys ${slim} chars vs savedHas(60 keys) ${JSON.stringify(await svc.savedHas(keys.keys.slice(0, 60))).length} chars`);
  });
});

describe('size caps on stored values', () => {
  it('ctx.storage keeps at most 200 keys, dropping the least recently used', async () => {
    const { svc, local } = setup();
    const STORE = SRC('st', "async put(k, v) { await ctx.storage.set(k, v); }, async read(k) { return ctx.storage.get(k); },");
    await svc.add({ code: STORE }, { silent: true });
    const a = await (svc as unknown as { loadAdapter(id: string): Promise<{ put(k: string, v: string): Promise<void>; read(k: string): Promise<string | null> }> }).loadAdapter('st');
    await a.put('st.keep', 'k');
    for (let i = 0; i < MAX_ADAPTER_KEYS + 20; i++) {
      await a.put(`st.k${i}`, 'v');
      if (i % 50 === 0) await a.read('st.keep'); // used now and then: stays
    }
    const files = [...local.files.keys()].filter((k) => k.startsWith('media/adapter-store/'));
    expect(files).toHaveLength(MAX_ADAPTER_KEYS);
    expect(await a.read('st.keep')).toBe('k');
    expect(await a.read('st.k0')).toBeNull();
  });

  it('group covers keep the most recently seen 3,000 and are written batched', async () => {
    const { svc, local } = setup({ limits: { batchMs: 60_000 } });
    const remember = (svc as unknown as { rememberCover(s: string, g: { kind: string; id: string; name: string }, c: string): Promise<void> }).rememberCover.bind(svc);
    for (let i = 0; i <= MAX_COVERS; i++) await remember('src', { kind: 'person', id: `g${i}`, name: '' }, `https://img.test/${i}.jpg`);
    expect(local.files.has('media/covers.json')).toBe(false); // waiting for the batch
    await remember('src', { kind: 'person', id: 'g1', name: '' }, 'https://img.test/1.jpg'); // seen again: kept
    await remember('src', { kind: 'person', id: 'new', name: '' }, 'https://img.test/new.jpg');
    await svc.flush();
    const covers = JSON.parse(local.files.get('media/covers.json') ?? '{}') as Record<string, string>;
    expect(Object.keys(covers)).toHaveLength(MAX_COVERS);
    expect(covers['src|person|g1']).toBeDefined();
    expect(covers['src|person|g0']).toBeUndefined();
    expect(local.writes.filter((w) => w.path === 'media/covers.json')).toHaveLength(1);
  });
});

describe('genre answers', () => {
  it('a stable short version of the merged list', () => {
    expect(shortHash('abc')).toBe(shortHash('abc'));
    expect(shortHash('abc')).not.toBe(shortHash('abd'));
  });

  it('answers unchanged for the version the UI holds; a hidden genre or a merge changes it', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('gx') }, { silent: true });
    site.groupCount = 2000;
    const first = await svc.genres();
    expect(first.genres).toHaveLength(2000);
    expect(first.unchanged).toBeUndefined();
    const again = await svc.genres(false, { since: first.version });
    expect(again).toMatchObject({ unchanged: true, genres: [], categories: [], version: first.version });
    expect(JSON.stringify(again).length).toBeLessThan(200);
    // Computed once: the same objects come back while nothing changed.
    expect((await svc.genres()).genres).toBe(first.genres);
    await svc.hide('gx', { kind: 'genre', id: 'g5', name: 'Genre 5' }, true);
    const hidden = await svc.genres(false, { since: first.version });
    expect(hidden.unchanged).toBeUndefined();
    expect(hidden.genres).toHaveLength(1999);
    await svc.genreMerge(hidden.genres[0]?.key, hidden.genres[1]?.key);
    expect((await svc.genres(false, { since: hidden.version })).genres).toHaveLength(1998);
    console.info(`[measure] media.genres 2,000 genres: full ${JSON.stringify(first).length} chars, unchanged ${JSON.stringify(again).length} chars`);
  });
});
