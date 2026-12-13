/**
 * ERO › Home (Direction A): the type pills filter every block by each item's own data, the hide rules apply to every
 * block, and every "new" number is a real count of returned posts newer than the last visit. Core (service.ts
 * home / homeFeed / followNew / markSeen over core/media/home.ts) and the UI's DOM-free half (src/ui/ero-home/model.ts:
 * labels, the newest-first merge, the Rounds engine). Every site here is invented (*.test hosts).
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaPost } from '../src/core/media/contract.ts';
import { countNew, homeChoices, homeKindShown, homeKindsOf, homeTypeMatch, homeTypeOf, isCosPost, startOfDay } from '../src/core/media/home.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { MediaService } from '../src/core/media/service.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import { genreCount, homeFeedOff, homeGridSources, type HomeFeedPage, likeRedrawSig, mergeNewest, newLabel, pickGenres, Rounds, subtitleText, timeLeft } from '../src/ui/ero-home/model.ts';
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

function setup(): { svc: MediaService; clock: { t: number }; offline: Set<string>; asked: string[]; local: ReturnType<typeof store> } {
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
  const local = store();
  const svc = new MediaService({
    local,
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
  return { svc, clock, offline, asked, local };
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

  it('genres: the pick matches a full sort on a big list, is kept per list and pill, and a new list is picked again', () => {
    const g = (i: number): GenreEntry =>
      ({ key: `g${i}`, name: `G${String(i).padStart(5, '0')}`, sources: Array.from({ length: 1 + (i % 3) }, (_, k) => ({ sourceId: `s${k}`, group: { kind: 'genre', id: `g${i}`, name: `G${i}` }, count: (i * 7919) % 101 })) });
    const all = Array.from({ length: 15_000 }, (_, i) => g(i));
    const total = (x: GenreEntry): number => x.sources.reduce((s, y) => s + (y.count ?? 0), 0);
    const want = all.slice().sort((a, b) => b.sources.length - a.sources.length || total(b) - total(a) || a.name.localeCompare(b.name)).slice(0, 4).map((x) => x.key);
    const t0 = performance.now();
    expect(pickGenres(all, 'all').map((x) => x.key)).toEqual(want);
    const first = performance.now() - t0;
    const t1 = performance.now();
    const again = pickGenres(all, 'all');
    expect(performance.now() - t1).toBeLessThan(Math.max(1, first));
    expect(again.map((x) => x.key)).toEqual(want);
    again.pop(); // a caller's copy: the kept pick is not changed by it
    expect(pickGenres(all, 'all')).toHaveLength(4);
    expect(pickGenres(all, 'all', 0)).toEqual([]);
    // A new list (a merge, a hidden genre, a source change) is a new array: picked from scratch.
    expect(pickGenres(all.slice(1), 'all').map((x) => x.key)).toEqual(all.slice(1).sort((a, b) => b.sources.length - a.sources.length || total(b) - total(a) || a.name.localeCompare(b.name)).slice(0, 4).map((x) => x.key));
  });

  it('For You redraws only when the likes really changed (likeRedrawSig)', () => {
    // The app learning more of the likes (the Watch feed checking reels as it swipes): never.
    expect(likeRedrawSig('s|p1', true, true, true, '', 1)).toBeNull();
    // A toggle, then the core's count answer for the same post and state: once.
    const a = likeRedrawSig('s|p1', undefined, true, true, '', 1);
    expect(a).not.toBeNull();
    expect(likeRedrawSig('s|p1', undefined, true, true, a as string, 2)).toBeNull();
    // ... unless that answer crossed the 3-like line (For You turns on).
    expect(likeRedrawSig('s|p1', undefined, false, true, '', 1)).not.toBe(likeRedrawSig('s|p1', undefined, true, true, '', 1));
    const b = likeRedrawSig('s|p1', undefined, false, true, '', 1) as string;
    expect(likeRedrawSig('s|p1', undefined, true, true, b, 2)).not.toBeNull();
    // Unliked again: a change.
    expect(likeRedrawSig('s|p1', undefined, true, false, a as string, 3)).not.toBeNull();
    // Everything changed (a restore, Reset Taste): always.
    const c = likeRedrawSig(undefined, undefined, true, false, '', 5) as string;
    expect(likeRedrawSig(undefined, undefined, true, false, c, 6)).not.toBeNull();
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

/**
 * Settings › ERO › Home Feed (owner, 2026-12-11): per source, which kinds of its posts go into the Home's merged grid
 * (New Today / Earlier, its Watch card art, the "N new" it reads), as Videos / Photos switches; it stays everywhere
 * else. Default every post; an adapter may declare homeFeed: false (both off); the user's choice overrides it and is
 * kept by id through an update, a reinstall, a restart and a backup. The first stored format (homeOff / homeOn) migrates.
 */
describe('Home Feed (media.setHomeFeed, prefs home)', () => {
  /** SRC with "Both" posts: video post i with i % 4 = 1 also has 3 photos. */
  const BOTH = (id: string, extra = ''): string => SRC(id).replace('{ durationSec: 60 + i, height: 1080 }', '{ durationSec: 60 + i, height: 1080, ...(i % 4 === 1 ? { photoCount: 3 } : {}) }').replace("version: '1.0.0',", `version: '1.0.0',${extra}`);
  const kindOf = (p: MediaPost): 'video' | 'photo' | 'both' => (!p.hasVideo ? 'photo' : (p.photoCount ?? 0) > 0 ? 'both' : 'video');
  const flag = async (svc: MediaService, id: string): Promise<{ videos: boolean; photos: boolean } | undefined> => (await svc.sources()).find((s) => s.id === id)?.homeFeed;
  async function gridAll(svc: MediaService, id: string, type = 'all'): Promise<MediaPost[]> {
    const out: MediaPost[] = [];
    for (let n = 1; n < 20; n++) {
      const r = await svc.homeFeed(id, type, n, { grid: true });
      out.push(...r.items);
      if (!r.hasNext) break;
    }
    return out;
  }

  it('the rule on each post’s own data: all four combinations, a Both post shows when either is on', () => {
    const video = { hasVideo: true };
    const photo = { hasVideo: false, photoCount: 8 };
    const both = { hasVideo: true, photoCount: 3 };
    const table: [boolean, boolean, boolean, boolean, boolean][] = [
      // videos, photos → video, photo, both
      [true, true, true, true, true],
      [true, false, true, false, true],
      [false, true, false, true, true],
      [false, false, false, false, false],
    ];
    for (const [videos, photos, v, ph, b] of table) {
      const k = { videos, photos };
      expect([homeKindShown(video, k), homeKindShown(photo, k), homeKindShown(both, k)], JSON.stringify(k)).toEqual([v, ph, b]);
    }
    expect(homeKindsOf(false)).toEqual({ videos: false, photos: false });
    expect(homeKindsOf({ photos: false })).toEqual({ videos: true, photos: false });
    expect(homeKindsOf('x')).toBeUndefined();
    // The first format migrates; `home` wins for an id in both.
    expect(homeChoices({ homeOff: ['a', 'b'], homeOn: ['c'], home: { b: { videos: true, photos: false }, d: 'bad' } })).toEqual({
      a: { videos: false, photos: false },
      b: { videos: true, photos: false },
      c: { videos: true, photos: true },
    });
  });

  it('the grid gets only the kinds let in; the source’s own lists and the Watch feed keep everything', async () => {
    const { svc } = setup();
    await svc.add({ code: BOTH('s1') }, { silent: true });
    const every = await gridAll(svc, 's1');
    expect(new Set(every.map(kindOf))).toEqual(new Set(['video', 'photo', 'both']));
    for (const [videos, photos] of [[true, true], [true, false], [false, true], [false, false]] as const) {
      expect(await svc.setHomeFeed('s1', { videos, photos })).toEqual({ sourceId: 's1', homeFeed: { videos, photos } });
      const got = await gridAll(svc, 's1');
      const want = every.filter((p) => homeKindShown(p, { videos, photos }));
      expect(ids(got).sort(), `${videos}/${photos}`).toEqual(ids(want).sort());
      for (const p of got) expect(kindOf(p) === 'video' ? videos : kindOf(p) === 'photo' ? photos : videos || photos).toBe(true);
      // Untouched elsewhere: the Watch feed's pages (no grid flag) and the source's own list.
      expect(ids(await allPages(svc, 's1', 'all')).sort()).toEqual(ids(every).sort());
      expect((await svc.latest('s1', 1, 'all')).items.length).toBeGreaterThan(0);
    }
    // The other setter fields keep their value; `on` sets both (the first call format).
    await svc.setHomeFeed('s1', { videos: true });
    expect(await flag(svc, 's1')).toEqual({ videos: true, photos: false });
    await svc.setHomeFeed('s1', { on: true });
    expect(await flag(svc, 's1')).toBeUndefined();
    await expect(svc.setHomeFeed('nope', { videos: false })).rejects.toThrow();
  });

  it('"new" counts only the kinds let in', async () => {
    const { svc, clock } = setup();
    await svc.add({ code: BOTH('s1') }, { silent: true });
    clock.t = NOW - 9 * DAY;
    await svc.markSeen('s1');
    clock.t = NOW;
    const fresh = async (): Promise<number | undefined> => (await svc.homeFeed('s1', 'all', 1, { grid: true, refresh: true })).fresh?.count;
    const every = (await allPages(svc, 's1', 'all')).filter((p) => Date.parse(p.date ?? '') > NOW - 9 * DAY);
    expect(await fresh()).toBe(every.length);
    await svc.setHomeFeed('s1', { videos: false, photos: true });
    expect(await fresh()).toBe(every.filter((p) => homeKindShown(p, { videos: false, photos: true })).length);
    expect(await fresh()).toBeLessThan(every.length);
  });

  it('defaults to every post; stored by id; survives update, reinstall and a restart', async () => {
    const { svc, local } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    await svc.add({ code: SRC('s2') }, { silent: true });
    expect((await svc.prefs()).home).toEqual({});
    expect((await svc.sources()).map((s) => s.homeFeed)).toEqual([undefined, undefined]);
    await svc.setHomeFeed('s1', { videos: false });
    expect(await flag(svc, 's1')).toEqual({ videos: false, photos: true });
    expect(JSON.parse(local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ home: { s1: { videos: false, photos: true } } });
    await svc.setPrefs({ feedEnd: 'loop' }); // other settings leave it alone
    await svc.add({ code: SRC('s1').replace("version: '1.0.0'", "version: '1.1.0'") }, { silent: true });
    expect(await flag(svc, 's1')).toEqual({ videos: false, photos: true });
    await svc.remove('s1');
    await svc.add({ code: SRC('s1') }, { silent: true });
    await svc.reloadState();
    expect(await flag(svc, 's1')).toEqual({ videos: false, photos: true });
    expect(await flag(svc, 's2')).toBeUndefined();
  });

  it('an adapter may declare homeFeed: false (both off by default); the user’s switches override it both ways and hold through updates', async () => {
    const { svc } = setup();
    await svc.add({ code: BOTH('big', ' homeFeed: false,') }, { silent: true });
    expect(await flag(svc, 'big')).toEqual({ videos: false, photos: false });
    expect((await svc.prefs()).home).toEqual({}); // a default, not a stored choice
    await svc.setHomeFeed('big', { photos: true });
    expect(await flag(svc, 'big')).toEqual({ videos: false, photos: true });
    await svc.add({ code: BOTH('big', ' homeFeed: false,').replace("version: '1.0.0'", "version: '1.1.0'") }, { silent: true });
    await svc.reloadState();
    expect(await flag(svc, 'big')).toEqual({ videos: false, photos: true });
    // { videos, photos } declares one kind; with no user choice, dropping the default puts it back in.
    const { svc: other } = setup();
    await other.add({ code: BOTH('big', ' homeFeed: { photos: false },') }, { silent: true });
    expect(await flag(other, 'big')).toEqual({ videos: true, photos: false });
    await other.add({ code: BOTH('big').replace("version: '1.0.0'", "version: '1.2.0'") }, { silent: true });
    expect(await flag(other, 'big')).toBeUndefined();
  });

  it('migrates the first stored format and reads a bad file safely', async () => {
    const { svc, local } = setup();
    await svc.add({ code: SRC('a') }, { silent: true });
    await svc.add({ code: SRC('b') }, { silent: true });
    local.files.set('media/prefs.json', JSON.stringify({ hideAi: true, homeOff: ['a', 7, ''], homeOn: ['b'] }));
    await svc.reloadState();
    expect((await svc.prefs()).home).toEqual({ a: { videos: false, photos: false }, b: { videos: true, photos: true } });
    expect(await flag(svc, 'a')).toEqual({ videos: false, photos: false });
    await svc.setPrefs({ feedEnd: 'next' });
    const saved = JSON.parse(local.files.get('media/prefs.json') ?? '{}') as Record<string, unknown>;
    expect(saved).not.toHaveProperty('homeOff');
    expect(saved.home).toEqual({ a: { videos: false, photos: false }, b: { videos: true, photos: true } });
    local.files.set('media/prefs.json', JSON.stringify({ home: 'x', homeOff: 'a' }));
    await svc.reloadState();
    expect((await svc.prefs()).home).toEqual({});
  });

  it('travels in the ERO backup: round trip, and a merge where this phone’s choice per source wins (old backups migrate)', async () => {
    const { svc, local } = setup();
    await svc.add({ code: SRC('s1') }, { silent: true });
    await svc.setHomeFeed('s1', { photos: false });
    const data = await collectBackup({ local, synced: store() }, { ero: true });
    const fresh = { local: store(), synced: store() };
    await restoreBackup(fresh, data, 'replace');
    expect(JSON.parse(fresh.local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ home: { s1: { videos: true, photos: false } } });
    const other = { local: store(), synced: store() };
    other.local.files.set('media/prefs.json', JSON.stringify({ hideAi: false, hidden: [], home: { s9: { videos: false, photos: true } } }));
    await restoreBackup(other, data, 'merge');
    expect(JSON.parse(other.local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ home: { s1: { videos: true, photos: false }, s9: { videos: false, photos: true } } });
    const mine = { local: store(), synced: store() };
    mine.local.files.set('media/prefs.json', JSON.stringify({ hideAi: true, hidden: [], home: { s1: { videos: true, photos: true } } }));
    await restoreBackup(mine, data, 'merge');
    expect(JSON.parse(mine.local.files.get('media/prefs.json') ?? '{}')).toMatchObject({ home: { s1: { videos: true, photos: true } } });
    // A backup in the first format merges as both off / both on.
    const legacy = structuredClone(data);
    expect(legacy.ero?.['local/media/prefs.json']).toBeDefined();
    (legacy.ero as Record<string, unknown>)['local/media/prefs.json'] = { hideAi: true, hidden: [], homeOff: ['s7'] };
    const target = { local: store(), synced: store() };
    target.local.files.set('media/prefs.json', JSON.stringify({ hideAi: true, hidden: [] }));
    await restoreBackup(target, legacy, 'merge');
    const merged = JSON.parse(target.local.files.get('media/prefs.json') ?? '{}') as Record<string, unknown>;
    expect(merged.home).toEqual({ s7: { videos: false, photos: false } });
    expect(merged).not.toHaveProperty('homeOff');
    // Into a phone with no prefs file the backup's file is copied as it is: the core reads the first format the same.
    const blank = { local: store(), synced: store() };
    await restoreBackup(blank, legacy, 'merge');
    expect(homeChoices(JSON.parse(blank.local.files.get('media/prefs.json') ?? '{}') as Record<string, unknown>)).toEqual({ s7: { videos: false, photos: false } });
    expect(JSON.stringify(await collectBackup({ local, synced: store() }, { ero: false }))).not.toContain('"home"');
  });

  it('the Home asks only the sources in the grid behind each pill; the card note marks both-off', async () => {
    const S = (id: string, homeFeed?: { videos: boolean; photos: boolean }) => ({ id, name: id, ...(homeFeed ? { homeFeed } : {}) }) as MediaSourceInfo;
    const list = [S('off', { videos: false, photos: false }), S('vid', { videos: true, photos: false }), S('pho', { videos: false, photos: true }), S('all')];
    expect(homeGridSources(list).map((s) => s.id)).toEqual(['vid', 'pho', 'all']);
    expect(homeGridSources(list, 'video').map((s) => s.id)).toEqual(['vid', 'pho', 'all']); // pho still adds its Both posts
    expect(homeGridSources(list, 'photo').map((s) => s.id)).toEqual(['pho', 'all']);
    expect(list.map(homeFeedOff)).toEqual([true, false, false, false]);
    const asked: string[] = [];
    const fetchPage = ({ sourceId, page }: { sourceId: string; page: number }): Promise<HomeFeedPage> => {
      asked.push(sourceId);
      return Promise.resolve({ items: [{ id: `${sourceId}-${page}`, title: 'x', hasVideo: true, date: new Date(NOW - page * HOUR).toISOString() }], hasNext: false, fresh: { count: 3, more: false } });
    };
    const fresh = new Map<string, { count: number; more: boolean } | null>();
    const grid = homeGridSources(list);
    const r = new Rounds(fetchPage, grid, 'all', 'test', (id, _p, res) => fresh.set(id, res?.fresh ?? null), 10);
    const got = await r.next();
    expect(asked.sort()).toEqual(['all', 'pho', 'vid']);
    expect(got.items.some((x) => x.source.id === 'off')).toBe(false);
    expect(subtitleText(list.length, grid.map((s) => fresh.get(s.id)))).toBe('4 sources · 9 new');
  });
});
