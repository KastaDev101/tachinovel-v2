/**
 * MediaPost.sensitive (a site's own adult-content mark, e.g. site x's sensitive-media flag): posts marked false are
 * left out of every list, ERO Home and its "new" counts, unless their person is followed in ERO; posts without the
 * field (adult-only sites, the user's own bookmarks) always show. Synthetic sources only.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { cleanPost, type ListItem, MediaService, type MediaServiceDeps } from '../src/core/media/service.ts';

const NOW = Date.UTC(2026, 11, 12, 12);

function store(): FileStore {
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

/**
 * A social-feed-like source, endless, 10 posts a page, newest first. Post `p<page>-<i>`: marked sensitive only when
 * i = 0 on every 3rd page (sparse); i = 1 is by person "fav" and never marked; the rest by person "u<i>", marked false.
 * Dated NOW - (page*10 + i) hours. Its "bookmarks" feed carries no marks at all (never filtered).
 */
const SRC = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const card = (pg, i) => ({ id: 'p' + pg + '-' + i, title: 'Post', hasVideo: true, durationSec: 60, height: 1080,
    date: new Date(${NOW} - (pg * 10 + i) * 3600000).toISOString(),
    sensitive: i === 0 && pg % 3 === 0,
    groups: [{ kind: 'person', id: i === 1 ? 'fav' : 'u' + i, name: 'P' }] });
  const page = (pg) => ({ items: Array.from({ length: 10 }, (_, i) => card(pg, i)), hasNext: true });
  return { id: 'sx', name: 'sx', site: 'https://sx.test', version: '1.0.0', kinds: ['person'], rate: { minGapMs: 0, maxConcurrent: 8 },
    keepsOrder: true, lookupBudget: 0,
    feeds: [{ id: 'bookmarks', name: 'Bookmarks' }],
    async feed(id, pg) {
      return { items: Array.from({ length: 4 }, (_, i) => { const c = card(100 + pg, i); delete c.sensitive; return c; }), hasNext: pg < 2 };
    },
    async latest(pg) { return page(pg); },
    async search(q, pg) { return page(pg); },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts(g, pg) { return { items: page(pg).items.map((c) => ({ ...c, groups: [{ kind: 'person', id: g.id, name: 'P' }] })), hasNext: true }; },
    async post(id) { return { id, title: 'Post', hasVideo: true, photos: [], videos: [{ ref: 'v' }], groups: [] }; },
    async resolveVideo() { return { url: 'https://sx.test/v.mp4', type: 'mp4' }; },
  }; } };`;

function setup(): { svc: MediaService; clock: { t: number } } {
  const clock = { t: NOW };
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
  const svc = new MediaService({
    local: store(),
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: (url) => Promise.resolve({ status: 404, url, text: '', headers: {} }),
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => clock.t,
    timer: timer(),
    limits: { callMs: 2000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, clock };
}

const FAV = { kind: 'person' as const, id: 'fav', name: 'P' };
/** What the app may show: marked, or by a followed person (here: fav when `fav`). */
const allowed = (x: { id: string; sensitive?: boolean; groups?: { id: string }[] }, fav: boolean): boolean =>
  x.sensitive !== false || (fav && !!x.groups?.some((g) => g.id === 'fav'));

async function readList(svc: MediaService, args: Record<string, unknown>, want: number, limit = 5): Promise<ListItem[]> {
  const items: ListItem[] = [];
  for (let offset = 0, asks = 0; items.length < want && asks < 50; asks++) {
    const r = await svc.list({ ...args, offset, limit });
    items.push(...r.items);
    offset += r.items.length;
    if (r.items.length < limit && (r.done || !r.reading)) break;
  }
  return items;
}

describe('MediaPost.sensitive (site marks)', () => {
  it('cleanPost keeps a boolean mark and drops anything else', () => {
    expect(cleanPost({ id: 'a', title: '', hasVideo: true, sensitive: false })?.sensitive).toBe(false);
    expect(cleanPost({ id: 'a', title: '', hasVideo: true, sensitive: true })?.sensitive).toBe(true);
    expect(cleanPost({ id: 'a', title: '', hasVideo: true, sensitive: 'yes' })).not.toHaveProperty('sensitive');
    expect(cleanPost({ id: 'a', title: '', hasVideo: true })).not.toHaveProperty('sensitive');
  });

  it('a list page shows only marked posts (latest, search, a person, a feed tab)', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC }, { silent: true });
    const latest = await svc.latest('sx', 3, 'all');
    expect(latest.items.map((x) => x.id)).toEqual(['p3-0']);
    expect((await svc.latest('sx', 1, 'all')).items).toEqual([]);
    expect((await svc.search('sx', 'q', 3)).items.map((x) => x.id)).toEqual(['p3-0']);
    expect((await svc.groupPosts('sx', { kind: 'person', id: 'u5', name: 'P' }, 3, 'all')).items.map((x) => x.id)).toEqual(['p3-0']);
  });

  it('endless: media.list keeps paging until a screen of marked posts is in (one every 3rd page)', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC }, { silent: true });
    const items = await readList(svc, { list: 'latest', sourceId: 'sx', lane: 'sx' }, 15);
    expect(items.map((x) => x.id)).toEqual(Array.from({ length: 15 }, (_, k) => `p${(k + 1) * 3}-0`));
    expect(items.every((x) => x.sensitive === true)).toBe(true);
  });

  it('a person followed in ERO passes with unmarked posts; unfollowing hides them again', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC }, { silent: true });
    await svc.follow('sx', FAV, true);
    const on = await svc.latest('sx', 1, 'all');
    expect(on.items.map((x) => x.id)).toEqual(['p1-1']);
    const list = await readList(svc, { list: 'latest', sourceId: 'sx', lane: 'fav-on' }, 12);
    expect(list.every((x) => allowed(x, true))).toBe(true);
    expect(list.some((x) => x.id === 'p1-1')).toBe(true);
    await svc.follow('sx', FAV, false);
    expect((await svc.latest('sx', 1, 'all')).items).toEqual([]);
  });

  it('bookmarks (no mark on any post) are never filtered', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC }, { silent: true });
    const r = await svc.feed('sx', 'bookmarks', 1, 'all');
    expect(r.items).toHaveLength(4);
    expect(r.items.every((x) => !('sensitive' in x))).toBe(true);
  });

  it('ERO Home: list and "new" count hold only what is shown', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: SRC }, { silent: true });
    // Last visit 40 h ago. Posts are dated NOW - (page*10 + i) h, and the count reads the first HOME_COUNT_PAGES (3)
    // pages: of their 30 posts only page 3's marked post (30 h old) is shown, so the count is 1, not 30.
    clock.t = NOW - 40 * 3_600_000;
    await svc.markSeen('sx');
    clock.t = NOW;
    const r = await svc.homeFeed('sx', 'all', 3, { refresh: true });
    expect(r.items.map((x) => x.id)).toEqual(['p3-0']);
    const first = await svc.homeFeed('sx', 'all', 1, { refresh: true });
    expect(first.items).toEqual([]);
    expect(first.fresh?.count).toBe(1);
    await svc.follow('sx', FAV, true);
    const withFav = await svc.homeFeed('sx', 'all', 1, { refresh: true });
    expect(withFav.items.map((x) => x.id)).toEqual(['p1-1']);
    // fav posts p1-1, p2-1, p3-1 (11 h, 21 h, 31 h old) + the marked p3-0 are newer than the 40 h mark.
    expect(withFav.fresh?.count).toBe(4);
  });
});
