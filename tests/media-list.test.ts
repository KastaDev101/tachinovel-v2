/**
 * media.list (the one entry for filtered or sorted post lists): one stable order across pages instead of each page
 * filtered and sorted on its own (the owner saw Longest run 30 min → 5 min, then 25 min again on the next page).
 * Covers the app-side deep sort, filter-only gathering over sparse pages, filter + sort, type chips, the site doing
 * declared sorts itself, budget caps + media.more, cancel and dedupe. Every site here is invented (*.test hosts).
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaPost } from '../src/core/media/contract.ts';
import { RateGroup, retryAfterMs } from '../src/core/media/rate.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { cleanDetail, factsFrom, factsJson, type ListItem, type ListPage, type MediaLimits, MediaService, type MediaServiceDeps, sortPosts } from '../src/core/media/service.ts';

export function store(): FileStore {
  const files = new Map<string, string>();
  return {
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

/** A source whose lists pass the page, kind and the site filters on to the mock site as query parameters. */
export const SRC = (id: string, extra = '') => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const json = async (u) => JSON.parse((await ctx.http.get('https://${id}.test' + u)).text);
  const qs = (page, kind, f) => '?page=' + page + '&kind=' + (kind || '') + '&sort=' + ((f && f.sort) || '') + '&min=' + ((f && f.minMinutes) || '');
  return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person'], ${extra}
    async latest(page, kind, f) { return json('/list' + qs(page, kind, f)); },
    async search(q, page, f) { return json('/list' + qs(page, '', f) + '&q=' + encodeURIComponent(q)); },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts(g, page, kind, f) { return json('/list' + qs(page, kind, f) + '&g=' + g.id); },
    async post(id) { return json('/post/' + id); },
    async resolveVideo() { return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; },
  }; } };`;

interface Card {
  id: string;
  hasVideo?: boolean;
  durationSec?: number;
  photoCount?: number;
  height?: number;
}

interface Site {
  requests: string[];
  /** The list page a source serves (params: the query string the adapter sent). */
  page: (src: string, pg: number, params: URLSearchParams) => { items: Card[]; hasNext: boolean };
  /** Photos on a post page (for "Both" lookups). */
  photos: (src: string, id: string) => number;
  /** ms before a list page answers (a number, or per page). */
  listDelay: number | ((pg: number) => number);
  /** Answer a list request with this status instead (e.g. 429), with its headers. */
  status: (src: string, pg: number) => { status: number; headers?: Record<string, string> } | undefined;
  /** /list requests in flight right now, and the most at once. */
  open: number;
  peak: number;
  /** A post page's length (default 60 s) and how long it takes. */
  length: (src: string, id: string) => number;
  postDelay: number;
}

export function setup(limits: Partial<MediaLimits> = {}, local: FileStore = store()): { svc: MediaService; site: Site; local: FileStore } {
  const site: Site = { requests: [], page: () => ({ items: [], hasNext: false }), photos: () => 0, listDelay: 0, status: () => undefined, open: 0, peak: 0, length: () => 60, postDelay: 0 };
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
      if (u.pathname === '/list') {
        const pg = Number(u.searchParams.get('page') ?? '1');
        site.open++;
        site.peak = Math.max(site.peak, site.open);
        try {
          const ms = typeof site.listDelay === 'function' ? site.listDelay(pg) : site.listDelay;
          if (ms) await wait(ms);
          const st = site.status(src, pg);
          if (st) return { status: st.status, url, text: '', headers: st.headers ?? {} };
          const p = site.page(src, pg, u.searchParams);
          return reply({ items: p.items.map((c) => ({ title: c.id, hasVideo: true, ...c })), hasNext: p.hasNext });
        } finally {
          site.open--;
        }
      }
      if (u.pathname.startsWith('/post/')) {
        const id = u.pathname.slice(6);
        const n = site.photos(src, id);
        if (site.postDelay) await wait(site.postDelay);
        return reply({ id, title: id, hasVideo: true, durationSec: site.length(src, id), photos: Array.from({ length: n }, (_, i) => ({ url: `https://${src}.test/${i}.jpg` })), videos: [{ ref: 'v' }], groups: [] });
      }
      return { status: 404, url, text: '', headers: {} };
    },
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.now(),
    timer: timer(),
    limits: { callMs: 2000, lookupMs: 500, progressMs: 10_000, batchMs: 20, ...limits },
  });
  return { svc, site, local };
}

const listAsked = (site: Site, src: string): string[] => site.requests.filter((r) => r.startsWith(`${src}/list`));
const mins = (items: MediaPost[]): number[] => items.map((x) => Math.round((x.durationSec ?? 0) / 60));
const isDesc = (xs: number[]): boolean => xs.every((v, i) => i === 0 || (xs[i - 1] ?? 0) >= v);

/** Reads a whole media.list answer set by offset (as the UI scrolls). */
async function readAll(svc: MediaService, args: Record<string, unknown>, limit = 7): Promise<{ items: ListItem[]; last: ListPage }> {
  const items: ListItem[] = [];
  // A short page that isn't done (a site-order list answers what it has after LIST_PARTIAL_MS while it still reads,
  // e.g. on a busy test machine) is not the end: ask again from where it stopped, as the UI does (audit L6).
  for (let offset = 0, asks = 0; asks < 500; asks++) {
    const r = await svc.list({ ...args, offset, limit });
    items.push(...r.items);
    offset += r.items.length;
    if (r.items.length < limit && (r.done || !r.reading)) return { items, last: r };
  }
  throw new Error('readAll: the list never finished');
}

/** Pages whose lengths interleave: page 1 is 30, 5, …; page 2 has 25, …; page 3 has 40 (a page-by-page sort breaks). */
const INTERLEAVED: number[][] = [
  [30, 5, 12, 18, 2],
  [25, 1, 7, 22, 9],
  [40, 3, 15, 6, 11],
  [8, 27, 4, 19, 14],
];

describe('media.list: app-side deep sort', () => {
  it('gives one descending order across pages (no 30 → 5 → 25 jump), read to the end = exhaustive', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('aa') }, { silent: true });
    site.page = (_s, pg) => ({ items: (INTERLEAVED[pg - 1] ?? []).map((m, i) => ({ id: `p${pg}-${i}`, durationSec: m * 60 })), hasNext: pg < INTERLEAVED.length });
    // The old per-page path shows the bug this fixes: each page sorted on its own.
    const perPage = [...(await svc.latest('aa', 1, 'all', { sort: 'longest' })).items, ...(await svc.latest('aa', 2, 'all', { sort: 'longest' })).items];
    expect(isDesc(mins(perPage))).toBe(false);
    const { items, last } = await readAll(svc, { list: 'latest', sourceId: 'aa', filters: { sort: 'longest' }, lane: 'aa:latest' });
    expect(mins(items)).toEqual(INTERLEAVED.flat().sort((a, b) => b - a));
    expect(last).toMatchObject({ done: true, exhaustive: true, more: false, order: 'app', total: 20, scanned: { pages: 4, posts: 20 } });
    // The site was not asked to sort (it can't), and each page was read once for all those calls.
    expect(listAsked(site, 'aa').filter((r) => r.includes('sort=longest'))).toHaveLength(2); // only the 2 old per-page calls
    expect(listAsked(site, 'aa')).toHaveLength(2 + 4);
  });

  it('shortest and highest quality too; unknown values go last in gathered order', () => {
    const xs = [
      { id: 'a', title: '', hasVideo: true, durationSec: 300, height: 720 },
      { id: 'b', title: '', hasVideo: true },
      { id: 'c', title: '', hasVideo: true, durationSec: 60, height: 2160 },
      { id: 'd', title: '', hasVideo: true, durationSec: 60 },
    ];
    expect(sortPosts(xs, 'shortest').map((x) => x.id)).toEqual(['c', 'd', 'a', 'b']);
    expect(sortPosts(xs, 'quality').map((x) => x.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(sortPosts(xs, 'longest').map((x) => x.id)).toEqual(['a', 'c', 'd', 'b']);
  });

  it('answers done:false with progress while gathering, then the sorted list', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('slow') }, { silent: true });
    site.listDelay = 40;
    site.page = (_s, pg) => ({ items: (INTERLEAVED[pg - 1] ?? []).map((m, i) => ({ id: `p${pg}-${i}`, durationSec: m * 60 })), hasNext: pg < INTERLEAVED.length });
    const first = await svc.list({ list: 'latest', sourceId: 'slow', filters: { sort: 'longest' }, lane: 'slow', waitMs: 0 });
    expect(first).toMatchObject({ items: [], done: false, order: 'app' });
    const ready = await svc.list({ list: 'latest', sourceId: 'slow', filters: { sort: 'longest' }, lane: 'slow', limit: 3 });
    expect(mins(ready.items)).toEqual([40, 30, 27]);
    expect(ready.done).toBe(true);
  });

  it('first answer after the initial gather, then reads on in the background; shown positions never move', async () => {
    const { svc, site } = setup({ listPages: 3, listMaxPages: 8 });
    await svc.add({ code: SRC('inf', 'rate: { minGapMs: 0 },') }, { silent: true });
    // An endless list: page N has lengths N, N+10 … N+90 minutes, so later pages hold longer posts.
    site.page = (_s, pg) => ({ items: Array.from({ length: 10 }, (_, k) => ({ id: `p${pg}-${k}`, durationSec: (pg + 10 * k) * 60 })), hasNext: true });
    site.listDelay = 15;
    const args = { list: 'latest', sourceId: 'inf', filters: { sort: 'longest' }, lane: 'inf', limit: 4 };
    const r1 = await svc.list(args);
    expect(r1).toMatchObject({ done: true, exhaustive: false, order: 'app' });
    expect(r1.scanned.pages).toBeGreaterThanOrEqual(3);
    expect(r1.scanned.pages).toBeLessThan(8);
    const shown = r1.items.map((x) => x.id);
    expect(isDesc(mins(r1.items))).toBe(true);
    // Background reading goes on to the cap (8 pages) by itself, then idles (more:true: optional).
    await wait(400);
    const r2 = await svc.list({ ...args, limit: 50 });
    expect(r2).toMatchObject({ reading: false, more: true, scanned: { pages: 8 } });
    // The 4 positions already shown stay; the longer posts found later are sorted into the rest.
    expect(r2.items.slice(0, 4).map((x) => x.id)).toEqual(shown);
    expect(mins(r2.items.slice(4))[0]).toBe(98);
    expect(isDesc(mins(r2.items.slice(4)))).toBe(true);
    const r3 = await svc.more('inf', { limit: 50, waitMs: 5000 });
    expect(r3.scanned.pages).toBe(11);
    expect(r3.items.slice(0, 4).map((x) => x.id)).toEqual(shown);
    // Scrolling near the end of what was read reads on without media.more.
    const near = await svc.list({ ...args, offset: 90, limit: 20 });
    expect(near.items.length).toBeGreaterThan(0);
    await wait(300);
    expect((await svc.list({ ...args, limit: 1 })).scanned.pages).toBeGreaterThan(11);
    await expect(svc.more('nobody')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('media.list: the site sorts what it declares', () => {
  it('passes a declared sort (even an app sort like shortest) to the site and keeps its order', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('srv', "filters: { sorts: ['longest', 'shortest'] },") }, { silent: true });
    site.page = (_s, pg, q) => {
      const base = [50 - pg * 10, 49 - pg * 10, 48 - pg * 10];
      return { items: (q.get('sort') === 'shortest' ? base.reverse() : base).map((m) => ({ id: `m${m}`, durationSec: m * 60 })), hasNext: pg < 2 };
    };
    const r = await readAll(svc, { list: 'latest', sourceId: 'srv', filters: { sort: 'longest' }, lane: 'srv' });
    expect(r.last.order).toBe('site');
    expect(mins(r.items)).toEqual([40, 39, 38, 30, 29, 28]);
    expect(listAsked(site, 'srv').every((x) => x.includes('sort=longest'))).toBe(true);
    const s = await svc.list({ list: 'latest', sourceId: 'srv', filters: { sort: 'shortest' }, lane: 'srv' });
    expect(s.order).toBe('site');
    expect(listAsked(site, 'srv').some((x) => x.includes('sort=shortest'))).toBe(true);
    // The old per-page call also hands a declared app sort to the site now.
    site.requests.length = 0;
    await svc.latest('srv', 1, 'all', { sort: 'shortest' });
    expect(listAsked(site, 'srv')[0]).toContain('sort=shortest');
  });

  it('sortsOn decides per list: sorted by the site on Latest, gathered and sorted by the app in search', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('per', "filters: { sorts: ['longest', 'views'], sortsOn: { search: ['views'], groups: [] } },") }, { silent: true });
    site.page = (_s, pg) => ({ items: (INTERLEAVED[pg - 1] ?? []).map((m, i) => ({ id: `p${pg}-${i}`, durationSec: m * 60 })), hasNext: pg < INTERLEAVED.length });
    const latest = await svc.list({ list: 'latest', sourceId: 'per', filters: { sort: 'longest' }, lane: 'per:l', limit: 3 });
    expect(latest.order).toBe('site');
    expect(listAsked(site, 'per').every((x) => x.includes('sort=longest'))).toBe(true);
    const search = await svc.list({ list: 'search', sourceId: 'per', query: 'x', filters: { sort: 'longest' }, lane: 'per:s', limit: 3 });
    expect(search.order).toBe('app');
    expect(mins(search.items)).toEqual([40, 30, 27]);
    expect(listAsked(site, 'per').some((x) => x.includes('&q=') && x.includes('sort=longest'))).toBe(false);
    const views = await svc.list({ list: 'search', sourceId: 'per', query: 'x', filters: { sort: 'views' }, lane: 'per:v', limit: 3 });
    expect(views.order).toBe('site');
    const group = await svc.list({ list: 'group', sourceId: 'per', group: { kind: 'person', id: 'g1', name: 'G' }, filters: { sort: 'views' }, lane: 'per:g', limit: 3 });
    expect(group.order).toBe('app');
    // The source info the UI reads carries the declaration (empty lists kept: nothing sorted there by the site).
    expect((await svc.sources()).find((x) => x.id === 'per')?.filters).toMatchObject({ sortsOn: { search: ['views'], groups: [] } });
  });

  it('keeps an undeclared app sort in the app (the site never sees it)', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('own', "filters: { sorts: ['longest'] },") }, { silent: true });
    site.page = (_s, pg) => ({ items: (INTERLEAVED[pg - 1] ?? []).map((m, i) => ({ id: `p${pg}-${i}`, durationSec: m * 60 })), hasNext: pg < INTERLEAVED.length });
    const r = await svc.list({ list: 'latest', sourceId: 'own', filters: { sort: 'shortest' }, lane: 'own', limit: 4 });
    expect(r.order).toBe('app');
    expect(mins(r.items)).toEqual([1, 2, 3, 4]);
    expect(listAsked(site, 'own').every((x) => x.includes('sort=&'))).toBe(true);
  });

  it('skips post-page length reads when the site filters lengths itself (filters.duration)', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('dur', 'filters: { duration: true },') }, { silent: true });
    site.page = () => ({ items: [{ id: 'a' }, { id: 'b', durationSec: 1500 }], hasNext: false });
    const r = await svc.list({ list: 'latest', sourceId: 'dur', filters: { minMinutes: 20 }, lane: 'dur' });
    expect(r.items.map((x) => x.id)).toEqual(['a', 'b']);
    expect(listAsked(site, 'dur')[0]).toContain('min=20');
    expect(site.requests.filter((x) => x.startsWith('dur/post/'))).toHaveLength(0);
  });
});

describe('media.list: filters without a sort', () => {
  it('length > 20 min across sparse pages: matches in the site order, never reordered between calls', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('sp') }, { silent: true });
    // 8 pages of 10; only posts 3 and 7 of every other page are longer than 20 min.
    site.page = (_s, pg) => ({
      items: Array.from({ length: 10 }, (_, i) => ({ id: `p${pg}-${i}`, durationSec: (pg % 2 === 0 && (i === 3 || i === 7) ? 21 + i + pg : 5 + i) * 60 })),
      hasNext: pg < 8,
    });
    const expected = [2, 4, 6, 8].flatMap((pg) => [`p${pg}-3`, `p${pg}-7`]);
    const first = await svc.list({ list: 'latest', sourceId: 'sp', filters: { minMinutes: 20 }, lane: 'sp', offset: 0, limit: 3 });
    expect(first.order).toBe('site');
    expect(first.items.map((x) => x.id)).toEqual(expected.slice(0, 3));
    const { items, last } = await readAll(svc, { list: 'latest', sourceId: 'sp', filters: { minMinutes: 20 }, lane: 'sp' }, 3);
    expect(items.map((x) => x.id)).toEqual(expected);
    expect(items.every((x) => (x.durationSec ?? 0) > 20 * 60)).toBe(true);
    expect(last).toMatchObject({ exhaustive: true, done: true, total: 8, scanned: { pages: 8, posts: 80 } });
  });

  it('answers once about a screen (24) of matches is in, keeps 3 screens ahead, and reads on as the UI asks', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('lazy', 'rate: { minGapMs: 0 },') }, { silent: true });
    site.page = (_s, pg) => ({ items: Array.from({ length: 10 }, (_, i) => ({ id: `p${pg}-${i}`, durationSec: 600 })), hasNext: true });
    const r = await svc.list({ list: 'latest', sourceId: 'lazy', lane: 'lazy', limit: 20 });
    expect(r.items).toHaveLength(20);
    expect(r).toMatchObject({ done: true, exhaustive: false, more: false });
    expect(r.ended).toBeUndefined();
    await wait(100);
    // 3 screens ahead of the 20 asked for (92 posts = 10 pages), then 10 pages of lookahead while idle (plus at most
    // the pages that were in flight).
    const n = listAsked(site, 'lazy').length;
    expect(n).toBeGreaterThanOrEqual(20);
    expect(n).toBeLessThanOrEqual(26);
    await wait(60);
    expect(listAsked(site, 'lazy')).toHaveLength(n);
    const r2 = await svc.list({ list: 'latest', sourceId: 'lazy', lane: 'lazy', offset: 400, limit: 20 });
    expect(r2.items.map((x) => x.id)[0]).toBe('p41-0');
    expect(r2.items).toHaveLength(20);
  });

  it('a sparse filter over an endless source keeps producing matches as offsets grow (no media.more)', async () => {
    const { svc, site } = setup({ listPages: 2 });
    await svc.add({ code: SRC('rare', 'rate: { minGapMs: 0, maxConcurrent: 8 },') }, { silent: true });
    // One 20-40 min video every 3rd page, endless.
    site.page = (_s, pg) => ({ items: [{ id: `p${pg}`, durationSec: (pg % 3 === 0 ? 30 : 5) * 60 }, { id: `q${pg}`, durationSec: 300 }], hasNext: true });
    const args = { list: 'latest', sourceId: 'rare', filters: { minMinutes: 20, maxMinutes: 40 }, lane: 'rare', limit: 10 };
    const got: string[] = [];
    for (let offset = 0; offset < 60; offset += 10) {
      const r = await svc.list({ ...args, offset });
      expect(r.items).toHaveLength(10);
      expect(r).toMatchObject({ more: false, exhaustive: false });
      expect(r.ended).toBeUndefined();
      got.push(...r.items.map((x) => x.id));
    }
    expect(got).toEqual(Array.from({ length: 60 }, (_, k) => `p${(k + 1) * 3}`));
  });

  it('pages that land out of order still give the site order', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('ooo', 'rate: { minGapMs: 0 },') }, { silent: true });
    site.page = (_s, pg) => ({ items: [0, 1].map((i) => ({ id: `p${pg}-${i}`, durationSec: 600 })), hasNext: pg < 6 });
    // Page 1 is the slowest, page 2 the fastest.
    site.listDelay = (pg) => [0, 120, 5, 60, 10, 40, 1][pg] ?? 0;
    const { items, last } = await readAll(svc, { list: 'latest', sourceId: 'ooo', lane: 'ooo' }, 5);
    expect(items.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6].flatMap((pg) => [`p${pg}-0`, `p${pg}-1`]));
    expect(last.ended).toEqual({ reason: 'end' });
    expect(site.peak).toBeGreaterThan(1);
  });

  it('never has more pages in flight than the source allows', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('cap', 'rate: { minGapMs: 0, maxConcurrent: 2 },') }, { silent: true });
    site.listDelay = 20;
    site.page = (_s, pg) => ({ items: [{ id: `p${pg}`, durationSec: 600 }], hasNext: pg < 30 });
    const { items } = await readAll(svc, { list: 'latest', sourceId: 'cap', lane: 'cap' }, 10);
    expect(items).toHaveLength(30);
    expect(site.peak).toBe(2);
  });

  it('a 429 backs off (Retry-After) and recovers without losing a page', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('lim', 'rate: { minGapMs: 0 },') }, { silent: true });
    site.page = (_s, pg) => ({ items: [{ id: `p${pg}`, durationSec: 600 }], hasNext: pg < 8 });
    let hits = 0;
    const times: number[] = [];
    site.status = (_s, pg) => {
      if (pg !== 3) return undefined;
      times.push(Date.now());
      return ++hits <= 2 ? { status: 429, headers: { 'retry-after': '0.2' } } : undefined;
    };
    const first = await svc.list({ list: 'latest', sourceId: 'lim', lane: 'lim', limit: 2, waitMs: 0 });
    expect(first).toMatchObject({ reading: true, rate: { inFlight: expect.any(Number) as unknown } });
    const { items, last } = await readAll(svc, { list: 'latest', sourceId: 'lim', lane: 'lim' }, 4);
    expect(items.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((pg) => `p${pg}`));
    expect(last).toMatchObject({ exhaustive: true, ended: { reason: 'end' } });
    expect(times).toHaveLength(3);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThanOrEqual(180);
  });

  it('stops when the site repeats itself (300 posts in a row already read) and says so', async () => {
    const { svc, site } = setup({ listRepeat: 300 });
    await svc.add({ code: SRC('rep', 'rate: { minGapMs: 0, maxConcurrent: 8 },') }, { silent: true });
    // Page 3 onward serves pages 1-2 again, forever (hasNext stays true).
    site.page = (_s, pg) => ({ items: Array.from({ length: 50 }, (_, i) => ({ id: `p${pg > 2 ? ((pg - 1) % 2) + 1 : pg}-${i}`, durationSec: 600 })), hasNext: true });
    // Asking past the 100 real posts waits until reading stops.
    const past = await svc.list({ list: 'latest', sourceId: 'rep', lane: 'rep', offset: 100, limit: 10, waitMs: 10_000 });
    expect(past).toMatchObject({ items: [], ended: { reason: 'repeat' }, exhaustive: true, done: true, reading: false, scanned: { pages: 8 } });
    expect((await svc.list({ list: 'latest', sourceId: 'rep', lane: 'rep', limit: 200 })).items).toHaveLength(100);
  });
});

describe('media.list: filter + sort and type chips', () => {
  it('length ≥ 10 min, longest first: every match, one descending order', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('fs') }, { silent: true });
    site.page = (_s, pg) => ({ items: (INTERLEAVED[pg - 1] ?? []).map((m, i) => ({ id: `p${pg}-${i}`, durationSec: m * 60 })), hasNext: pg < INTERLEAVED.length });
    const { items, last } = await readAll(svc, { list: 'search', sourceId: 'fs', query: 'x', filters: { sort: 'longest', minMinutes: 10 }, lane: 'fs' });
    expect(mins(items)).toEqual(
      INTERLEAVED.flat()
        .filter((m) => m >= 10)
        .sort((a, b) => b - a),
    );
    expect(last.exhaustive).toBe(true);
  });

  it('Videos / Photos / Both: the right posts in the site order; Both reads post pages for photo counts', async () => {
    // A lookup budget no busy machine runs out of: an unfinished photo check would hand the post back as pending
    // (another order), which is the timing this test is not about (audit L6: it failed now and then under load).
    const { svc, site } = setup({ lookupMs: 30_000 });
    await svc.add({ code: SRC('ty') }, { silent: true });
    // Per page: a photo set, a video with photos on its card, a video without, a video whose photos only its page shows.
    site.page = (_s, pg) => ({
      items: [
        { id: `ph${pg}`, hasVideo: false, photoCount: 12 },
        { id: `vb${pg}`, hasVideo: true, photoCount: 3, durationSec: 600 },
        { id: `v${pg}`, hasVideo: true, photoCount: 0 },
        { id: `vu${pg}`, hasVideo: true },
      ],
      hasNext: pg < 3,
    });
    site.photos = (_s, id) => (id.startsWith('vu') ? 5 : 0);
    const ids = async (type: string): Promise<string[]> => (await readAll(svc, { list: 'latest', sourceId: 'ty', filters: { type }, lane: `ty:${type}` })).items.map((x) => x.id);
    expect(await ids('photo')).toEqual(['ph1', 'ph2', 'ph3']);
    expect(await ids('video')).toEqual(['vb1', 'v1', 'vu1', 'vb2', 'v2', 'vu2', 'vb3', 'v3', 'vu3']);
    expect(await ids('both')).toEqual(['vb1', 'vu1', 'vb2', 'vu2', 'vb3', 'vu3']);
    // Sites know videos and photos only: Both asks the site for videos.
    expect(listAsked(site, 'ty').filter((r) => r.includes('kind=both'))).toHaveLength(0);
    // Both + shortest: the lookups' lengths (60 s from the post pages) sort with the cards' (10 min).
    const both = await svc.list({ list: 'latest', sourceId: 'ty', filters: { type: 'both', sort: 'shortest' }, lane: 'ty:b2' });
    expect(both.items.map((x) => x.id).slice(0, 3)).toEqual(['vu1', 'vu2', 'vu3']);
  });
});

describe('media.list: dedupe, mix and cancel', () => {
  it('keeps each post once by source + id (pages repeat posts; two sources may share an id)', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('d1') }, { silent: true });
    await svc.add({ code: SRC('d2') }, { silent: true });
    // Page 2 repeats two posts of page 1 (sites shift while you page).
    site.page = (_s, pg) => ({ items: (pg === 1 ? ['a', 'b', 'c'] : ['b', 'c', 'd']).map((id, i) => ({ id, durationSec: (10 + i + pg) * 60 })), hasNext: pg < 2 });
    const one = await readAll(svc, { list: 'latest', sourceId: 'd1', lane: 'd1' });
    expect(one.items.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
    const mix = await readAll(svc, {
      list: 'mix',
      parts: [
        { sourceId: 'd1', list: 'latest' },
        { sourceId: 'd2', list: 'latest' },
      ],
      filters: { sort: 'longest' },
      lane: 'mix',
    });
    expect(mix.items).toHaveLength(8);
    expect(new Set(mix.items.map((x) => `${x.sourceId}|${x.id}`)).size).toBe(8);
    expect(isDesc(mins(mix.items))).toBe(true);
    expect(mix.last.order).toBe('app');
  });

  it('media.cancel stops the gather after its current page; asking again resumes where it stopped', async () => {
    const { svc, site } = setup({ listPages: 100 });
    await svc.add({ code: SRC('cx') }, { silent: true });
    site.listDelay = 30;
    site.page = (_s, pg) => ({ items: [{ id: `p${pg}`, durationSec: pg * 60 }], hasNext: pg < 40 });
    const args = { list: 'latest', sourceId: 'cx', filters: { sort: 'longest' }, lane: 'cx', waitMs: 0 };
    expect((await svc.list(args)).done).toBe(false);
    await wait(100);
    expect(svc.cancel('cx')).toEqual({ cancelled: true });
    expect((await svc.list({ ...args, waitMs: 0 })).ended === undefined).toBe(true); // asking again resumes…
    expect(svc.cancel('cx')).toEqual({ cancelled: true }); // …so cancel again
    await wait(400);
    const stopped = listAsked(site, 'cx').length;
    expect(stopped).toBeLessThan(15);
    await wait(200);
    expect(listAsked(site, 'cx').length).toBe(stopped);
    // Asked again: it continues from the next page (no page read twice) and finishes.
    const r = await svc.list({ ...args, waitMs: 10_000, limit: 3 });
    expect(mins(r.items)).toEqual([40, 39, 38]);
    expect(r.exhaustive).toBe(true);
    const pages = listAsked(site, 'cx').map((x) => new URLSearchParams(x.slice(x.indexOf('?'))).get('page'));
    expect(new Set(pages).size).toBe(pages.length);
  });

  it('a cancel right before a new ask never hands back the half-read list as finished', async () => {
    const { svc, site } = setup({ listPages: 100 });
    await svc.add({ code: SRC('rc') }, { silent: true });
    site.listDelay = 20;
    site.page = (_s, pg) => ({ items: [{ id: `p${pg}`, durationSec: pg * 60 }], hasNext: pg < 15 });
    const args = { list: 'latest', sourceId: 'rc', filters: { sort: 'longest' }, lane: 'rc', limit: 2 };
    void svc.list({ ...args, waitMs: 0 });
    await wait(50);
    svc.cancel('rc');
    const r = await svc.list({ ...args, waitMs: 10_000 });
    expect(r).toMatchObject({ done: true, exhaustive: true, total: 15 });
    expect(mins(r.items)).toEqual([15, 14]);
  });

  it('rejects a list without its source or parts; a failing source with nothing gathered fails the call', async () => {
    const { svc, site } = setup();
    await expect(svc.list({ list: 'latest' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(svc.list({ list: 'mix', parts: [] })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await svc.add({ code: SRC('bad') }, { silent: true });
    site.page = () => {
      throw new Error('offline');
    };
    await expect(svc.list({ list: 'latest', sourceId: 'bad', lane: 'bad' })).rejects.toBeTruthy();
    // Back online: the next ask retries the failed list.
    site.page = () => ({ items: [{ id: 'ok' }], hasNext: false });
    expect((await svc.list({ list: 'latest', sourceId: 'bad', lane: 'bad' })).items.map((x) => x.id)).toEqual(['ok']);
  });
});

describe('post detail photos', () => {
  it('keeps the thumb of a photo (checked like its url; dropped when bad or the same as the url)', () => {
    const d = cleanDetail({
      id: 'x',
      title: '',
      photos: [
        { url: 'https://img.test/1.jpg', thumb: 'https://img.test/1s.jpg', width: 800 },
        { url: 'https://img.test/2.jpg', thumb: 'javascript:alert(1)' },
        { url: 'https://img.test/3.jpg', thumb: 'https://img.test/3.jpg' },
      ],
      videos: [],
    });
    expect(d.photos).toEqual([{ url: 'https://img.test/1.jpg', thumb: 'https://img.test/1s.jpg', width: 800 }, { url: 'https://img.test/2.jpg' }, { url: 'https://img.test/3.jpg' }]);
  });
});

describe('request pacing (rate.ts)', () => {
  const t = (): NonNullable<MediaServiceDeps['timer']> => ({ set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) });
  const ok = (status = 200, headers: Record<string, string> = {}) => ({ status, url: '', text: '', headers });

  it('never runs more than the allowance at once, starts at 4 and climbs to the declared max after fast successes', async () => {
    const g = new RateGroup(() => Date.now(), t());
    g.setHint({ maxConcurrent: 5, minGapMs: 0 });
    let open = 0;
    let peak = 0;
    const call = async () => {
      open++;
      peak = Math.max(peak, open);
      await wait(5);
      open--;
      return ok();
    };
    await Promise.all(Array.from({ length: 6 }, () => g.fetch('https://a.test/x', call)));
    expect(peak).toBe(4);
    await Promise.all(Array.from({ length: 40 }, () => g.fetch('https://a.test/x', call)));
    expect(peak).toBe(5);
    expect(g.window()).toBe(5);
  });

  it('halves on 429, waits out Retry-After, retries, and keeps hosts apart', async () => {
    const g = new RateGroup(() => Date.now(), t());
    g.setHint({ maxConcurrent: 4, minGapMs: 0 });
    // Starts at 4: one 429 halves it to 2.
    let n = 0;
    const at: number[] = [];
    const t0 = Date.now();
    const res = await g.fetch('https://b.test/x', () => {
      at.push(Date.now() - t0);
      return Promise.resolve(++n === 1 ? ok(429, { 'retry-after': '0.15' }) : ok());
    });
    expect(res.status).toBe(200);
    expect(at).toHaveLength(2);
    expect((at[1] ?? 0) - (at[0] ?? 0)).toBeGreaterThanOrEqual(140);
    expect(g.window()).toBe(2);
    // A 503 without Retry-After is handed back at once (never retried in place; the host backs off).
    const bad = await g.fetch('https://c.test/x', () => Promise.resolve(ok(503)));
    expect(bad.status).toBe(503);
    expect(retryAfterMs({ 'retry-after': '2' }, 0)).toBe(2000);
    expect(retryAfterMs({ 'retry-after': new Date(10_000).toUTCString() }, 4000)).toBe(6000);
    expect(retryAfterMs({}, 0)).toBeUndefined();
  });

  it('spaces request starts by the minimum gap', async () => {
    const g = new RateGroup(() => Date.now(), t());
    g.setHint({ maxConcurrent: 4, minGapMs: 40 });
    const at: number[] = [];
    const t0 = Date.now();
    await Promise.all(Array.from({ length: 4 }, () => g.fetch('https://d.test/x', () => (at.push(Date.now() - t0), Promise.resolve(ok())))));
    for (let k = 1; k < at.length; k++) expect((at[k] ?? 0) - (at[k - 1] ?? 0)).toBeGreaterThanOrEqual(35);
  });
});

describe('learned lengths and photo counts', () => {
  it('are kept across sessions (no post read twice), compact on disk, and the old format still reads', async () => {
    const first = setup();
    await first.svc.add({ code: SRC('mem', 'rate: { minGapMs: 0 },') }, { silent: true });
    first.site.page = () => ({ items: Array.from({ length: 10 }, (_, i) => ({ id: `p${i}` })), hasNext: false });
    const r1 = await first.svc.list({ list: 'latest', sourceId: 'mem', filters: { minMinutes: 0, maxMinutes: 5 }, lane: 'm' });
    expect(r1.items).toHaveLength(10);
    expect(first.site.requests.filter((x) => x.startsWith('mem/post/'))).toHaveLength(10);
    await first.svc.flush();
    const disk = JSON.parse((await first.local.readText('media/durations.json')) ?? '{}') as { v: number; s: string[]; e: unknown[] };
    expect(disk).toMatchObject({ v: 2, s: ['mem'] });
    expect(disk.e).toHaveLength(10);
    // A new session on the same device: every length is known, no post page is read.
    const second = setup({}, first.local);
    await second.svc.add({ code: SRC('mem', 'rate: { minGapMs: 0 },') }, { silent: true });
    second.site.page = first.site.page;
    const r2 = await second.svc.list({ list: 'latest', sourceId: 'mem', filters: { minMinutes: 0, maxMinutes: 5 }, lane: 'm' });
    expect(r2.items).toHaveLength(10);
    expect(second.site.requests.filter((x) => x.startsWith('mem/post/'))).toHaveLength(0);
    expect(factsFrom({ 'a|x': 60, 'b|y': 'bad' })).toEqual(new Map([['a|x', 60]]));
    expect(factsFrom(JSON.parse(factsJson(new Map([['a|x', 60], ['b|y|z', 7]]))))).toEqual(new Map([['a|x', 60], ['b|y|z', 7]]));
  });
});

/**
 * Throughput: a fake endless source, 30 posts a page, 1 in 10 a 20-40 min video, 40 ms per request (list and post
 * pages), the default pacing (4 → 6 at once, 50 ms apart). A scroll step = the UI asking for the next 24 tiles, then
 * 300 ms of reading. Before = the old per-page path (one media.latest page per step); after = media.list.
 * BENCH=1 also runs the no-card-length cases (every post needs a lookup) and prints a table.
 */
describe('throughput: pages and matches per scroll step', () => {
  const STEP_PAUSE = 300;
  const f = { minMinutes: 20, maxMinutes: 40 };
  async function bench(opts: { cards: boolean; steps: number; extra?: string; path: 'old' | 'new' }) {
    const { svc, site } = setup();
    await svc.add({ code: SRC('bench', opts.extra ?? '') }, { silent: true });
    site.listDelay = 40;
    site.postDelay = 40;
    const len = (id: string) => (Number(id.split('-')[1]) % 10 === 3 ? 25 : 5) * 60;
    site.length = (_s, id) => len(id);
    site.page = (_s, pg) => ({ items: Array.from({ length: 30 }, (_, i) => ({ id: `p${pg}-${i}`, ...(opts.cards ? { durationSec: len(`p${pg}-${i}`) } : {}) })), hasNext: pg < 2000 });
    const pages = () => listAsked(site, 'bench').length;
    const t0 = Date.now();
    const perStep: { pages: number; matches: number; ms: number }[] = [];
    let before = 0;
    let shown = 0;
    for (let k = 0; k < opts.steps; k++) {
      const s0 = Date.now();
      const got = opts.path === 'old' ? (await svc.latest('bench', k + 1, 'all', f, 'old')).items.length : (await svc.list({ list: 'latest', sourceId: 'bench', filters: f, lane: 'new', offset: shown, limit: 24, waitMs: 25_000 })).items.length;
      shown += got;
      const ms = Date.now() - s0;
      await wait(STEP_PAUSE);
      perStep.push({ pages: pages() - before, matches: got, ms });
      before = pages();
    }
    const secs = (Date.now() - t0) / 1000;
    svc.cancel('new');
    const avg = (pick: (x: { pages: number; matches: number; ms: number }) => number) => perStep.reduce((n, x) => n + pick(x), 0) / perStep.length;
    return { pagesPerStep: avg((x) => x.pages), matchesPerStep: avg((x) => x.matches), stepMs: Math.round(avg((x) => x.ms)), pagesPerSec: pages() / secs, lookups: site.requests.filter((r) => r.startsWith('bench/post/')).length };
  }

  it('cards with lengths: 8x the matches and ~9x the pages per scroll step of the old per-page path', async () => {
    const old = await bench({ cards: true, steps: 4, path: 'old' });
    const now = await bench({ cards: true, steps: 4, path: 'new' });
    console.log('[bench] cards with lengths', JSON.stringify({ old, new: now }));
    // Measured 9.25 vs 1 pages and 16.2 vs 2.8 pages/s (the 50 ms default gap is the cap); margins left for slow CI.
    expect(now.pagesPerStep).toBeGreaterThanOrEqual(6 * old.pagesPerStep);
    expect(now.pagesPerSec).toBeGreaterThanOrEqual(3 * old.pagesPerSec);
    expect(now.matchesPerStep).toBe(24);
    expect(old.matchesPerStep).toBeLessThanOrEqual(3);
  }, 30_000);

  it.runIf(process.env.BENCH === '1')('no card lengths (every video needs a lookup), default and permissive pacing', async () => {
    const rows = {
      oldCards: await bench({ cards: true, steps: 4, path: 'old' }),
      oldNoCards: await bench({ cards: false, steps: 3, path: 'old' }),
      newNoCards: await bench({ cards: false, steps: 2, path: 'new' }),
      newNoCardsFastSite: await bench({ cards: false, steps: 2, path: 'new', extra: 'rate: { minGapMs: 0, maxConcurrent: 8 },' }),
      newCardsFastSite: await bench({ cards: true, steps: 4, path: 'new', extra: 'rate: { minGapMs: 0, maxConcurrent: 8 },' }),
    };
    console.log('[bench] no card lengths', JSON.stringify(rows));
    expect(rows.newNoCards.matchesPerStep).toBeGreaterThan(rows.oldNoCards.matchesPerStep);
    // A site that allows it (no start gap, 8 at once): 10x+ the old path's pages per second (measured ~19x).
    expect(rows.newCardsFastSite.pagesPerSec).toBeGreaterThanOrEqual(10 * rows.oldCards.pagesPerSec);
  }, 120_000);
});
