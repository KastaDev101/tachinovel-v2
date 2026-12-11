/**
 * ERO › Home (Direction A): the type pills filter every block by each item's own data, the hide rules apply to every
 * block, and every "new" number is a real count of returned posts newer than the last visit. Core (service.ts
 * home / homeFeed / followNew / markSeen over core/media/home.ts) and the UI's DOM-free half (src/ui/ero-home/model.ts:
 * labels, the newest-first merge, the Rounds engine). Every site here is invented (*.test hosts).
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaPost } from '../src/core/media/contract.ts';
import { countNew, homeTypeMatch, homeTypeOf, isCosPost, startOfDay } from '../src/core/media/home.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { MediaService } from '../src/core/media/service.ts';
import { genreCount, type HomeFeedPage, mergeNewest, newLabel, pickGenres, Rounds, subtitleText, timeLeft } from '../src/ui/ero-home/model.ts';
import type { GenreEntry, MediaSourceInfo } from '../src/ui/media/media-ui.ts';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 9, 6, 12);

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

/**
 * A source with `total` posts, newest first, 10 a page. Post i: dated NOW − i days − 1 h; a video unless i % 3 = 0;
 * person a(i % 4); cosplay by title when i % 5 = 0 and by genre tag when i % 7 = 3; post 4 is AI-made. Every list
 * first asks https://<id>.test/ping (the test makes that fail to take the source offline).
 */
const SRC = (id: string, total = 30, dated = true) => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const NOW = ${NOW}, DAY = ${DAY}, HOUR = ${HOUR};
  const mk = (i) => ({ id: 'p' + i, title: (i === 4 ? 'AI generated ' : '') + (i % 5 === 0 ? 'Cosplay set ' : 'Clip ') + i,
    cover: 'https://${id}.test/c/' + i + '.png', hasVideo: i % 3 !== 0, ${dated ? "date: new Date(NOW - i * DAY - HOUR).toISOString()," : ''}
    ...(i % 3 !== 0 ? { durationSec: 60 + i, height: 1080 } : { photoCount: 5 + i }),
    groups: [{ kind: 'person', id: 'a' + (i % 4), name: 'Person ' + (i % 4) }, i % 7 === 3 ? { kind: 'genre', id: 'gc', name: 'Cosplay' } : { kind: 'genre', id: 'gb', name: 'Beach' }] });
  const all = Array.from({ length: ${total} }, (_, i) => mk(i));
  const kind = (list, f) => f === 'video' ? list.filter((p) => p.hasVideo) : f === 'photo' ? list.filter((p) => !p.hasVideo) : list;
  const page = (list, n) => ({ items: list.slice((n - 1) * 10, n * 10), hasNext: n * 10 < list.length });
  const ping = () => ctx.http.get('https://${id}.test/ping');
  return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'],
    filters: { sorts: ['newest'], type: true },
    async latest(n, f) { await ping(); return page(kind(all, f), n); },
    async search(q, n) { await ping(); const t = String(q).toLowerCase(); return page(all.filter((p) => p.title.toLowerCase().includes(t) || p.groups.some((g) => g.name.toLowerCase().includes(t))), n); },
    async groups(k, n) { return { items: [], hasNext: false }; },
    async groupPosts(g, n, f) { await ping(); return page(kind(all.filter((p) => p.groups.some((x) => x.kind === g.kind && x.id === g.id)), f), n); },
    async post(pid) { const p = all.find((x) => x.id === pid); return { ...p, photos: [{ url: 'https://${id}.test/a.png' }], videos: p.hasVideo ? [{ ref: 'v' }] : [] }; },
    async resolveVideo() { return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; },
  }; } };`;

function setup(): { svc: MediaService; clock: { t: number }; offline: Set<string>; asked: string[] } {
  const clock = { t: NOW };
  const offline = new Set<string>();
  const asked: string[] = [];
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
    get: (url) => {
      const host = new URL(url).host.replace(/\.test$/, '');
      asked.push(url);
      if (offline.has(host)) return Promise.reject(new Error('The Internet connection appears to be offline.'));
      return Promise.resolve({ status: 200, url, text: '{}', headers: {} });
    },
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => clock.t,
    limits: { callMs: 2000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, clock, offline, asked };
}

const ids = (items: { id: string }[]): string[] => items.map((x) => x.id);
/** Every post of SRC(…, total) behind a pill, worked out here from the same rules (the expected answer). */
function expected(type: 'all' | 'video' | 'photo' | 'cos', total = 30, hideAi = true): number[] {
  const out: number[] = [];
  for (let i = 0; i < total; i++) {
    if (hideAi && i === 4) continue;
    const video = i % 3 !== 0;
    const cos = i % 5 === 0 || i % 7 === 3;
    if (type === 'video' ? video : type === 'photo' ? !video : type === 'cos' ? cos : true) out.push(i);
  }
  return out;
}

async function allPages(svc: MediaService, sourceId: string, type: string): Promise<MediaPost[]> {
  const out: MediaPost[] = [];
  for (let n = 1; n < 20; n++) {
    const r = await svc.homeFeed(sourceId, type, n);
    out.push(...r.items);
    if (!r.hasNext) break;
  }
  return out;
}

describe('pill rules (home.ts), on each post’s own data', () => {
  it('Videos = hasVideo, Photos = not, Cosplay = a whole cos/cosplay word in the title or a tag', () => {
    const v = { hasVideo: true, title: 'Clip' };
    const p = { hasVideo: false, title: 'Set' };
    expect([homeTypeMatch(v, 'video'), homeTypeMatch(v, 'photo'), homeTypeMatch(p, 'photo'), homeTypeMatch(p, 'video')]).toEqual([true, false, true, false]);
    expect(homeTypeMatch(v, 'all') && homeTypeMatch(p, 'all')).toBe(true);
    for (const t of ['Cosplay set', 'COS night', 'cosplayers at the con', 'a cos: shoot', 'Cosplays']) expect(isCosPost({ title: t }), t).toBe(true);
    for (const t of ['Cosmic dust', 'Costume party', 'Because', 'cosy cafe', 'Kosplay']) expect(isCosPost({ title: t }), t).toBe(false);
    expect(isCosPost({ title: 'Clip', groups: [{ name: 'Cosplay' }] })).toBe(true);
    expect(isCosPost({ title: 'Clip', groups: [{ name: 'Cosmetics' }] })).toBe(false);
    expect(homeTypeOf('photo')).toBe('photo');
    expect(homeTypeOf('nonsense')).toBe('all');
  });

  it('countNew counts only posts newer than the mark, says when it reached an older one and whether anything is dated', () => {
    const at = (d: number) => new Date(NOW - d * DAY).toISOString();
    expect(countNew([{ date: at(1) }, { date: at(2) }, { date: at(5) }, { date: at(6) }], NOW - 3 * DAY)).toEqual({ count: 2, reachedOld: true, dated: true });
    expect(countNew([{}, {}], NOW - DAY)).toEqual({ count: 0, reachedOld: false, dated: false });
    expect(startOfDay(NOW + 5 * HOUR)).toBeLessThanOrEqual(NOW + 5 * HOUR);
  });
});

describe('ERO Home core: every block behind every pill', () => {
  it('the merged list holds exactly the posts the pill names, checked against every post (hide rules on)', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    for (const type of ['all', 'video', 'photo', 'cos'] as const) {
      const got = await allPages(svc, 's1', type);
      expect(ids(got).sort(), type).toEqual(expected(type).map((i) => `p${i}`).sort());
      for (const x of got) expect(homeTypeMatch(x, type), `${type} ${x.id}`).toBe(true);
    }
    // Videos and Photos split All with nothing lost or doubled.
    const v = ids(await allPages(svc, 's1', 'video'));
    const p = ids(await allPages(svc, 's1', 'photo'));
    expect([...v, ...p].sort()).toEqual(ids(await allPages(svc, 's1', 'all')).sort());
  });

  it('Hide AI-made posts and hidden people apply to the list, the counts, Continue Watching and Following', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    // Default: the AI-made post 4 never shows.
    expect(ids(await allPages(svc, 's1', 'all'))).not.toContain('p4');
    await svc.setPrefs({ hideAi: false });
    expect(ids(await allPages(svc, 's1', 'all'))).toContain('p4');
    await svc.setPrefs({ hideAi: true });
    // A hidden person: none of their posts, in any pill; not in Following; not in Continue Watching.
    await svc.follow('s1', { kind: 'person', id: 'a1', name: 'Person 1' }, true);
    await svc.post('s1', 'p1');
    await svc.progress('s1', 'p1', 30, 600);
    expect((await svc.home('all')).watching.map((h) => h.post.id)).toEqual(['p1']);
    expect((await svc.home('all')).following.map((f) => f.group.id)).toEqual(['a1']);
    await svc.hide('s1', { kind: 'person', id: 'a1', name: 'Person 1' }, true);
    for (const type of ['all', 'video', 'photo', 'cos']) for (const x of await allPages(svc, 's1', type)) expect(x.groups?.some((g) => g.id === 'a1'), `${type} ${x.id}`).toBe(false);
    const home = await svc.home('all');
    expect(home.watching).toEqual([]);
    expect(home.following).toEqual([]);
    // The "new" count leaves them out too: mark 10 days back, count = shown posts newer than it.
    clock.t = NOW - 10 * DAY;
    await svc.markSeen('s1');
    clock.t = NOW;
    const r = await svc.homeFeed('s1', 'all', 1, { refresh: true });
    const want = expected('all').filter((i) => i < 10 && i % 4 !== 1).length; // posts 0..9 are newer than 10 days
    expect(r.fresh).toEqual({ count: want, more: false });
  });

  it('"new" counts are real: posts newer than the last visit, per pill, "at least" past three pages, 0 on first sight', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: SRC('s1', 60) }, { silent: true });
    // First sight: marked now, nothing pretends to be new.
    clock.t = NOW - 5 * DAY - 2 * HOUR;
    expect((await svc.homeFeed('s1', 'all', 1)).fresh).toEqual({ count: 0, more: false });
    // Later: posts 0..5 are newer than the mark (post i is dated i days + 1 h before NOW; the mark is 5 days + 2 h).
    clock.t = NOW;
    for (const type of ['all', 'video', 'photo', 'cos'] as const) {
      const r = await svc.homeFeed('s1', type, 1, { refresh: true });
      expect(r.fresh, type).toEqual({ count: expected(type, 60).filter((i) => i <= 5).length, more: false });
    }
    // Opening the source = visited: nothing new.
    expect((await svc.markSeen('s1')).at).toBe(NOW);
    expect((await svc.homeFeed('s1', 'all', 1)).fresh).toEqual({ count: 0, more: false });
    // A mark older than every post: counted over 3 pages (30 posts) and reported as "at least".
    clock.t = NOW - 100 * DAY;
    await svc.markSeen('s1');
    clock.t = NOW;
    const r = await svc.homeFeed('s1', 'all', 1, { refresh: true });
    expect(r.fresh).toEqual({ count: expected('all', 30).length, more: true });
  });

  it('a source that dates nothing gets no count (no made-up "new")', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC('s2', 30, false) }, { silent: true });
    expect((await svc.homeFeed('s2', 'all', 1)).fresh).toBeUndefined();
    await svc.markSeen('s2');
    expect((await svc.homeFeed('s2', 'all', 1, { refresh: true })).fresh).toBeUndefined();
  });

  it('Following: per-person counts newer than the follow (then the last visit), per pill; other people write no mark', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    const a2 = { kind: 'person' as const, id: 'a2', name: 'Person 2' };
    clock.t = NOW - 11 * DAY;
    await svc.follow('s1', a2, true);
    clock.t = NOW;
    // Person 2's posts: i % 4 = 2 → 2, 6, 10 (newer than 11 days) and older ones.
    const theirs = (type: 'all' | 'video' | 'photo' | 'cos') => expected(type).filter((i) => i % 4 === 2 && i <= 10).length;
    for (const type of ['all', 'video', 'photo', 'cos'] as const) expect((await svc.followNew('s1', a2, type)).count, type).toBe(theirs(type));
    const home = await svc.home('all');
    expect(home.following[0]?.seenAt).toBe(NOW - 11 * DAY);
    // Their page opened: up to date.
    expect((await svc.markSeen('s1', a2)).at).toBe(NOW);
    expect((await svc.followNew('s1', a2, 'all')).count).toBe(0);
    expect((await svc.home('all')).following[0]?.seenAt).toBe(NOW);
    // Someone not followed: no mark kept.
    expect((await svc.markSeen('s1', { kind: 'person', id: 'a3', name: 'Person 3' })).at).toBeNull();
    expect((await svc.followNew('s1', { kind: 'person', id: 'a3', name: 'Person 3' }, 'all')).count).toBeNull();
  });

  it('Following: the Home row shows the first 30; See All ({all}) lists every follow with the same filters', async () => {
    const { svc } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    for (let i = 0; i < 35; i++) await svc.follow('s1', { kind: 'person', id: `x${i}`, name: `Person ${i}` }, true);
    expect((await svc.home('all')).following).toHaveLength(30);
    const all = (await svc.home('all', true)).following;
    expect(all).toHaveLength(35);
    expect(all.slice(0, 30).map((f) => f.group.id)).toEqual((await svc.home('all')).following.map((f) => f.group.id));
    // Hidden people stay out of See All too.
    await svc.hide('s1', { kind: 'person', id: 'x3', name: 'Person 3' }, true);
    expect((await svc.home('all', true)).following.map((f) => f.group.id)).not.toContain('x3');
    expect((await svc.home('all', true)).following).toHaveLength(34);
  });

  it('Continue Watching: videos part-watched across sources, newest first, filtered by the pill', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    await svc.add({ code: SRC('s2') }, { silent: true });
    const watch = async (src: string, id: string, pos: number, dur: number) => {
      clock.t += 60_000;
      await svc.post(src, id);
      await svc.progress(src, id, pos, dur);
    };
    await watch('s1', 'p1', 100, 600); // video
    await watch('s2', 'p5', 50, 300); // cosplay video
    await watch('s1', 'p3', 20, 600); // photo set: never "watching"
    await watch('s2', 'p2', 595, 600); // finished: no
    await watch('s1', 'p7', 2, 600); // barely started: no
    expect((await svc.home('all')).watching.map((h) => `${h.sourceId}/${h.post.id}`)).toEqual(['s2/p5', 's1/p1']);
    expect((await svc.home('video')).watching.map((h) => h.post.id)).toEqual(['p5', 'p1']);
    expect((await svc.home('photo')).watching).toEqual([]);
    expect((await svc.home('cos')).watching.map((h) => h.post.id)).toEqual(['p5']);
  });

  it('a failing source throws (the Home marks its card); the others still answer; lists are cached', async () => {
    const { svc, offline, asked } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    await svc.add({ code: SRC('s2') }, { silent: true });
    offline.add('s2');
    await expect(svc.homeFeed('s2', 'all', 1)).rejects.toThrow();
    expect((await svc.homeFeed('s1', 'all', 1)).items.length).toBeGreaterThan(0);
    const before = asked.length;
    await svc.homeFeed('s1', 'all', 1);
    expect(asked.length).toBe(before); // second read comes from the cache
    await svc.homeFeed('s1', 'all', 1, { refresh: true });
    expect(asked.length).toBeGreaterThan(before);
  });
});

describe('ERO Home UI model', () => {
  const S1 = { id: 's1', name: 'One' } as MediaSourceInfo;
  const S2 = { id: 's2', name: 'Two' } as MediaSourceInfo;
  const post = (id: string, d?: number, video = true): MediaPost => ({ id, title: id, hasVideo: video, ...(d !== undefined ? { date: new Date(NOW - d * HOUR).toISOString() } : {}) });

  it('labels', () => {
    expect(timeLeft(140, 600)).toBe('8 min left');
    expect(timeLeft(580, 600)).toBe('20 s left');
    expect(timeLeft(192, undefined)).toBe('Resume at 3:12');
    expect(newLabel({ count: 32, more: false })).toBe('32 new');
    expect(newLabel({ count: 30, more: true })).toBe('30+ new');
    expect(newLabel({ count: 0, more: false })).toBe('Up to date');
    expect(newLabel(null)).toBeNull();
    expect(subtitleText(2, [{ count: 4, more: false }, { count: 0, more: false }])).toBe('2 sources · 4 new');
    expect(subtitleText(3, [{ count: 30, more: true }, null, undefined])).toBe('3 sources · 30+ new');
    expect(subtitleText(1, [null])).toBe('1 source');
  });

  it('merges every source newest first, once each, undated after dated', () => {
    const seen = new Set<string>();
    const m = mergeNewest(
      [
        { source: S1, items: [post('a', 1), post('b', 5), post('u1')] },
        { source: S2, items: [post('c', 3), post('a', 2), post('u2')] },
      ],
      seen,
    );
    expect(m.map((x) => x.key)).toEqual(['s1|a', 's2|a', 's2|c', 's1|b', 's1|u1', 's2|u2']);
    expect(mergeNewest([{ source: S1, items: [post('a', 1)] }], seen)).toEqual([]);
  });

  it('genres: Cosplay keeps only cosplay genres; counts only under All and only when every source says', () => {
    const g = (key: string, name: string, counts: (number | undefined)[]): GenreEntry =>
      ({ key, name, sources: counts.map((count, i) => ({ sourceId: `s${i}`, group: { kind: 'genre', id: key, name }, ...(count !== undefined ? { count } : {}) })) });
    const all = [g('beach', 'Beach', [10, 20]), g('cos', 'Cosplay', [5]), g('night', 'Night', [3, undefined]), g('cat:x', 'X', [99, 99, 99])];
    expect(pickGenres(all, 'all').map((x) => x.key)).toEqual(['beach', 'night', 'cos']);
    expect(pickGenres(all, 'cos').map((x) => x.key)).toEqual(['cos']);
    expect(genreCount(all[0] as GenreEntry, 'all')).toBe(30);
    expect(genreCount(all[0] as GenreEntry, 'video')).toBeUndefined();
    expect(genreCount(all[2] as GenreEntry, 'all')).toBeUndefined();
  });

  it('Rounds: at most 4 sources asked at once, partial results as they answer, a failing source drops out', async () => {
    const sources = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }) as MediaSourceInfo);
    let active = 0;
    let peak = 0;
    const pages: Record<string, number> = {};
    const fetchPage = async ({ sourceId, page }: { sourceId: string; page: number }): Promise<HomeFeedPage> => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5 + Number(sourceId.slice(1)) * 3));
      active--;
      pages[sourceId] = page;
      if (sourceId === 's3') throw new Error('offline');
      return { items: [post(`${sourceId}-${page}a`, page * 10 + Number(sourceId.slice(1))), post(`${sourceId}-${page}b`, page * 10 + 5, false)], hasNext: page < 2, ...(page === 1 ? { fresh: { count: 1, more: false } } : {}) };
    };
    const failed: string[] = [];
    const partials: number[] = [];
    const r = new Rounds(fetchPage, sources, 'video', 'test', (id, _p, _res, err) => err !== undefined && failed.push(id), 50);
    const first = await r.next((all) => partials.push(all.length));
    expect(peak).toBeLessThanOrEqual(4);
    expect(failed).toEqual(['s3']);
    // Only videos (the pill is checked again here), newest first, from the five sources that answered.
    expect(first.items.every((x) => x.post.hasVideo)).toBe(true);
    expect(first.items.map((x) => x.post.id)).toEqual(['s0-1a', 's1-1a', 's2-1a', 's4-1a', 's5-1a']);
    expect(partials.length).toBeGreaterThan(1);
    expect(first.hasNext).toBe(true);
    const second = await r.next();
    expect(second.items.map((x) => x.source.id).sort()).toEqual(['s0', 's1', 's2', 's4', 's5']);
    expect(second.hasNext).toBe(false);
    expect(pages.s3).toBe(1);
  });
});
