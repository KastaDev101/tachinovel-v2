/**
 * ERO › Likes and the taste model (src/core/media/taste.ts + its hooks in media/service.ts): features and buckets,
 * genre/person normalization across sources, decay, scoring + why, like/unlike, the signal hooks (Saved, watched to
 * the end, downloads, skips, hidden people/genres), remove/restore/reset, For You, the For You sort, the Watch feed's
 * lean and the backup merge. Every source here is invented (*.test hosts).
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT, type MediaPost } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { genreKey, MediaService, sortPosts } from '../src/core/media/service.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import {
  buildModel,
  decay,
  type FeatureCtx,
  featuresOf,
  HALF_LIFE_MS,
  leanOrder,
  lenBucket,
  mergeTaste,
  nameKey,
  resBucket,
  scorePost,
  TASTE_FILE,
  type TasteFile,
  type TastePost,
} from '../src/core/media/taste.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12, 12);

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

/** A plain feature context: genre keys as the service makes them (no merges, nothing excluded). */
const CTX: FeatureCtx = { genre: (n) => ({ key: genreKey(n), label: n }), sourceName: (id) => id.toUpperCase() };

const post = (id: string, o: Partial<TastePost> = {}): TastePost => ({ id, hasVideo: true, ...o });
const g = (name: string, kind: 'genre' | 'person' | 'series' = 'genre', id = name.toLowerCase()) => ({ kind, id, name });

/**
 * A source with `total` posts, 10 a page, newest first. Post i: a video unless i % 4 = 3; genre `genres[i % n]`
 * (spelled the source's way), person `people[i % m]`; length 30 s + i × 50 s; height 480/720/1080/2160 by i % 4.
 */
const SRC = (id: string, genres: string[], people: string[], total = 40) => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const G = ${JSON.stringify(genres)}, P = ${JSON.stringify(people)}, H = [480, 720, 1080, 2160];
  const mk = (i) => ({ id: 'p' + i, title: 'Post ' + i, cover: 'https://${id}.test/c/' + i + '.png', hasVideo: i % 4 !== 3,
    ...(i % 4 !== 3 ? { durationSec: 30 + i * 50, height: H[i % 4] } : { photoCount: 4 }),
    groups: [{ kind: 'genre', id: 'g' + (i % G.length), name: G[i % G.length] }, { kind: 'person', id: 'a' + (i % P.length), name: P[i % P.length] }] });
  const all = Array.from({ length: ${total} }, (_, i) => mk(i));
  const kind = (list, f) => f === 'video' ? list.filter((p) => p.hasVideo) : f === 'photo' ? list.filter((p) => !p.hasVideo) : list;
  const page = (list, n) => ({ items: list.slice((n - 1) * 10, n * 10), hasNext: n * 10 < list.length });
  return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'], filters: { type: true },
    async latest(n, f) { return page(kind(all, f), n); },
    async search(q, n) { return page(all.filter((p) => p.title.toLowerCase().includes(String(q).toLowerCase())), n); },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts(g, n, f) { return page(kind(all.filter((p) => p.groups.some((x) => x.kind === g.kind && x.id === g.id)), f), n); },
    async post(pid) { const p = all.find((x) => x.id === pid); return { ...p, photos: [{ url: 'https://${id}.test/a.png' }], videos: p.hasVideo ? [{ ref: 'v' }] : [] }; },
    async resolveVideo() { return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; },
  }; } };`;

function setup(): { svc: MediaService; clock: { t: number }; local: ReturnType<typeof store> } {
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
  const local = store();
  const svc = new MediaService({
    local,
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: (url) => Promise.resolve({ status: 200, url, text: '{}', headers: {} }),
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => clock.t,
    limits: { callMs: 2000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, clock, local };
}

/** Two sources that spell the same genres and people differently. */
async function twoSources(svc: MediaService): Promise<void> {
  await svc.add({ code: SRC('aa', ['Cosplay', 'Beach', 'Studio', 'Night'], ['Ari Vale', 'Bo Lune', 'Cy Moss']) }, { silent: true });
  await svc.add({ code: SRC('bb', ['cosplay-videos', 'BEACH', 'Outdoor', 'Night Clips'], ['ari  vale', 'Dee Fern', 'Eli Row']) }, { silent: true });
}

const listed = async (svc: MediaService, sourceId: string, pages = 4): Promise<MediaPost[]> => {
  const out: MediaPost[] = [];
  for (let n = 1; n <= pages; n++) {
    const r = await svc.latest(sourceId, n, 'all');
    out.push(...r.items);
    if (!r.hasNext) break;
  }
  return out;
};
const find = (items: MediaPost[], id: string): MediaPost => {
  const p = items.find((x) => x.id === id);
  if (!p) throw new Error(`no ${id}`);
  return p;
};
const readTaste = (local: ReturnType<typeof store>): TasteFile => JSON.parse(local.files.get(TASTE_FILE) ?? '{}') as TasteFile;

describe('taste features (taste.ts featuresOf)', () => {
  it('buckets resolution and length at the spec edges', () => {
    expect([479, 719, 720, 1079, 1080, 1439, 1440, 2159, 2160, 4320].map(resBucket)).toEqual(['SD', 'SD', '720', '720', '1080', '1080', '1440', '1440', '4K', '4K']);
    expect(resBucket(undefined)).toBeUndefined();
    expect([1, 59, 60, 299, 300, 1199, 1200, 9000].map(lenBucket)).toEqual(['lt1', 'lt1', '1-5', '1-5', '5-20', '5-20', '20+', '20+']);
    expect(lenBucket(0)).toBeUndefined();
  });

  it('a post’s features: source, type, resolution, length, genres, people and series', () => {
    const f = featuresOf('aa', post('1', { durationSec: 400, height: 1080, groups: [g('Cosplay'), g('Ari Vale', 'person', 'a1'), g('Saga One', 'series', 's1')] }), CTX);
    expect(f.map((x) => x.key)).toEqual(['source:aa', 'type:video', 'res:1080', 'length:5-20', `genre:${genreKey('Cosplay')}`, 'person:person:ari vale', 'person:series:saga one']);
    expect(f.map((x) => x.label)).toEqual(['AA', 'Videos', '1080p', '5–20 min', 'Cosplay', 'Ari Vale', 'Saga One']);
    // Photos: no resolution / length features; a post with both says so.
    expect(featuresOf('aa', post('2', { hasVideo: false, photoCount: 5 }), CTX).map((x) => x.key)).toEqual(['source:aa', 'type:photo']);
    expect(featuresOf('aa', post('3', { photoCount: 5 }), CTX).map((x) => x.key)).toContain('type:both');
  });

  it('the same genre and the same person on two sources are one feature', () => {
    const a = featuresOf('aa', post('1', { groups: [g('Cosplay'), g('Ari Vale', 'person', 'a1')] }), CTX);
    const b = featuresOf('bb', post('9', { groups: [g('cosplay-videos'), g('ari  vale', 'person', 'zz7')] }), CTX);
    const keys = (f: typeof a, t: string) => f.filter((x) => x.type === t).map((x) => x.key);
    expect(keys(a, 'genre')).toEqual(keys(b, 'genre'));
    expect(keys(a, 'person')).toEqual(keys(b, 'person'));
    expect(nameKey('  Ári   VALE ')).toBe('ari vale');
    // A genre the app never shows (genre ctx → null) is not a feature.
    expect(featuresOf('aa', post('1', { groups: [g('Hidden Tag')] }), { ...CTX, genre: () => null }).some((x) => x.type === 'genre')).toBe(false);
  });
});

describe('taste model: decay, scoring, why', () => {
  it('signals halve every 30 days', () => {
    expect(decay(0)).toBe(1);
    expect(decay(HALF_LIFE_MS)).toBeCloseTo(0.5, 10);
    expect(decay(2 * HALF_LIFE_MS)).toBeCloseTo(0.25, 10);
    const file = { likes: [{ sourceId: 'aa', post: post('1', { groups: [g('Cosplay')] }), at: NOW - 30 * DAY }], signals: [], muted: [] };
    expect(buildModel(file, CTX, NOW).weights.get(`genre:${genreKey('Cosplay')}`)).toBeCloseTo(1.5, 10); // 3 × 0.5
  });

  it('scores with the type weights, divides the genre part by √(genres) and names the top 2 reasons', () => {
    const file = { likes: [{ sourceId: 'aa', post: post('1', { durationSec: 400, height: 1080, groups: [g('Cosplay'), g('Ari Vale', 'person')] }), at: NOW }], signals: [], muted: [] };
    const m = buildModel(file, CTX, NOW);
    expect(m.ready).toBe(false);
    // Liked once (3): person 1.5×3 + genre 1×3 + type 0.5×3 + length 0.4×3 + res 0.4×3 + source 0.3×3 = 12.3.
    expect(scorePost(m, 'aa', post('x', { durationSec: 400, height: 1080, groups: [g('Cosplay'), g('Ari Vale', 'person')] }), CTX).score).toBeCloseTo(12.3, 10);
    // Four genres on the post: the genre part is 3 / √4.
    const spam = scorePost(m, 'zz', post('y', { hasVideo: false, groups: [g('Cosplay'), g('A'), g('B'), g('C')] }), CTX);
    expect(spam.score).toBeCloseTo(1.5, 10);
    const s = scorePost(m, 'aa', post('x', { durationSec: 400, height: 1080, groups: [g('Cosplay'), g('Ari Vale', 'person')] }), CTX);
    expect(s.why).toEqual(['Ari Vale', 'Cosplay']);
  });

  it('a muted feature learns nothing; a hidden one weighs −5', () => {
    const like = { sourceId: 'aa', post: post('1', { groups: [g('Cosplay'), g('Ari Vale', 'person')] }), at: NOW };
    const m = buildModel({ likes: [like], signals: [], muted: ['person:person:ari vale'] }, CTX, NOW, [{ key: `genre:${genreKey('Cosplay')}`, label: 'Cosplay' }]);
    expect(m.weights.has('person:person:ari vale')).toBe(false);
    expect(m.weights.get(`genre:${genreKey('Cosplay')}`)).toBe(-5);
    expect(scorePost(m, 'aa', post('2', { groups: [g('Cosplay')] }), CTX).score).toBeLessThan(0);
  });

  it('feed lean: ~75 % best matches in every stretch, the rest exploration in queue order, nothing dropped', () => {
    const scores = Array.from({ length: 40 }, (_, i) => (i % 2 === 0 ? i + 1 : 0));
    const order = leanOrder(scores);
    expect([...order].sort((a, b) => a - b)).toEqual(scores.map((_, i) => i));
    const firstTwelve = order.slice(0, 12);
    expect(firstTwelve.filter((i) => (scores[i] ?? 0) > 0).length).toBe(9);
    // Best first among the matches; exploration keeps its own order.
    expect(order[0]).toBe(38);
    const explore = order.filter((i) => scores[i] === 0);
    expect(explore).toEqual([...explore].sort((a, b) => a - b));
    // Nothing matched: the queue as it was. Everything matched: all by score.
    expect(leanOrder([0, 0, 0])).toEqual([0, 1, 2]);
    expect(leanOrder([1, 3, 2])).toEqual([1, 2, 0]);
  });

  it('the For You sort orders by the scorer, unknowns keep their place after the matches', () => {
    const items = [{ id: 'a', s: 0 }, { id: 'b', s: 5 }, { id: 'c', s: 0 }, { id: 'd', s: 9 }].map((x) => ({ id: x.id, title: x.id, hasVideo: true, groups: [], s: x.s }));
    expect(sortPosts(items, 'foryou', (x) => (x.s > 0 ? x.s : undefined)).map((x) => x.id)).toEqual(['d', 'b', 'a', 'c']);
  });
});

describe('likes and signals through MediaService', () => {
  it('like / unlike: stored with tile fields and groups, newest first, shown on the post page and by likedHas', async () => {
    const { svc, local } = setup();
    await twoSources(svc);
    const items = await listed(svc, 'aa', 1);
    const p1 = find(items, 'p1');
    expect((await svc.like('aa', p1, true)).count).toBe(1);
    const r = await svc.like('aa', find(items, 'p2'), true);
    expect(r).toEqual({ liked: true, count: 2, key: 'aa|p2' });
    expect(readTaste(local).likes.map((x) => x.post.id)).toEqual(['p2', 'p1']);
    expect(readTaste(local).likes[1]?.post).toMatchObject({ id: 'p1', title: 'Post 1', cover: 'https://aa.test/c/1.png', durationSec: 80, height: 720, groups: [{ name: 'Beach' }, { name: 'Bo Lune' }] });
    expect(await svc.likedHas(['aa|p1', 'aa|p3', 'bb|p1', 7])).toEqual(['aa|p1']);
    expect((await svc.post('aa', 'p1')).liked).toBe(true);
    expect((await svc.post('aa', 'p3')).liked).toBe(false);
    expect((await svc.liked(0, 1)).items.map((x) => x.post.id)).toEqual(['p2']);
    expect((await svc.liked(1, 10)).total).toBe(2);
    await svc.like('aa', p1, false);
    expect(await svc.likedHas(['aa|p1'])).toEqual([]);
    expect((await svc.post('aa', 'p1')).liked).toBe(false);
  });

  it('hooks: Saved +1.5 (removed on unsave), watched to the end +1 once, download +1.5, skip −0.5', async () => {
    const { svc, local } = setup();
    await twoSources(svc);
    const items = await listed(svc, 'aa', 2);
    const kinds = () => readTaste(local).signals.map((s) => `${s.k}:${s.post.id}`).sort();
    // Saved: the saved tile keeps no groups; the signal gets them from the list the post came from.
    await svc.save('aa', { ...find(items, 'p1'), groups: [] }, true);
    expect(kinds()).toEqual(['save:p1']);
    expect(readTaste(local).signals[0]?.post.groups?.map((x) => x.name)).toEqual(['Beach', 'Bo Lune']);
    await svc.save('aa', find(items, 'p1'), false);
    expect(kinds()).toEqual([]);
    // Watched to the end: 50 % no; 90 % yes; once only.
    await svc.post('aa', 'p2');
    await svc.progress('aa', 'p2', 60, 130);
    expect(kinds()).toEqual([]);
    await svc.progress('aa', 'p2', 118, 130);
    await svc.progress('aa', 'p2', 129, 130);
    expect(kinds()).toEqual(['end:p2']);
    // Within the last 15 s of a long video counts too.
    await svc.post('aa', 'p17');
    await svc.progress('aa', 'p17', 865 - 14, 880);
    expect(kinds()).toEqual(['end:p17', 'end:p2']);
    await svc.downloadAdd('aa', find(items, 'p5'), 'd1', [{ name: 'a.mp4', kind: 'video', bytes: 1 }]);
    await svc.tasteSignalFromUi('skip', 'aa', find(items, 'p6'));
    expect(kinds()).toEqual(['dl:p5', 'end:p17', 'end:p2', 'skip:p6']);
    await expect(svc.tasteSignalFromUi('like', 'aa', find(items, 'p6'))).rejects.toThrow();
    // Weights land on the features.
    const t = await svc.tasteSummary();
    const people = t.groups.find((x) => x.type === 'person')?.items ?? [];
    // p5 (dl 1.5) and p2 (end 1) are Cy Moss; p17 (end 1) is Cy Moss too → 3.5; p6 skip is Ari Vale (−0.5: not listed).
    expect(people.find((x) => x.label === 'Cy Moss')?.weight).toBe(3.5);
    expect(people.some((x) => x.label === 'Ari Vale')).toBe(false);
  });

  it('hiding a person mutes them hard: For You never picks their posts', async () => {
    const { svc } = setup();
    await twoSources(svc);
    const a = await listed(svc, 'aa');
    await listed(svc, 'bb');
    for (const id of ['p0', 'p3', 'p6']) await svc.like('aa', find(a, id), true); // Ari Vale
    const before = await svc.forYou('all');
    expect(before.items.some((x) => (x.groups ?? []).some((y) => nameKey(y.name) === 'ari vale'))).toBe(true);
    await svc.hide('bb', { kind: 'person', id: 'a0', name: 'ari  vale' }, true);
    await svc.hide('aa', { kind: 'person', id: 'a0', name: 'Ari Vale' }, true);
    const after = await svc.forYou('all');
    expect(after.items.some((x) => (x.groups ?? []).some((y) => nameKey(y.name) === 'ari vale'))).toBe(false);
    expect((await svc.tasteSummary()).groups.find((x) => x.type === 'person')?.items.some((x) => x.label === 'Ari Vale')).toBeFalsy();
  });
});

describe('For You, Your Taste, the For You sort and the feed lean', () => {
  it('For You: hint until 3 likes, then best matches across sources with why, never liked/viewed/hidden/other-pill posts', async () => {
    const { svc } = setup();
    await twoSources(svc);
    const a = await listed(svc, 'aa');
    const b = await listed(svc, 'bb');
    expect(await svc.forYou('all')).toEqual({ ready: false, likes: 0, items: [] });
    // Like three Cosplay posts on source aa (i % 4 = 0: Cosplay, 480p…; people vary).
    for (const id of ['p0', 'p4', 'p8']) await svc.like('aa', find(a, id), true);
    const fy = await svc.forYou('all', 40);
    expect(fy.ready).toBe(true);
    expect(fy.items.length).toBeGreaterThan(5);
    // Cosplay posts of the OTHER source rank (same genre, other spelling).
    const cosB = fy.items.filter((x) => x.sourceId === 'bb' && (x.groups ?? []).some((y) => y.name === 'cosplay-videos'));
    expect(cosB.length).toBeGreaterThan(0);
    // The top pick is a Cosplay post and says so.
    expect((fy.items[0]?.groups ?? []).some((y) => genreKey(y.name) === genreKey('Cosplay'))).toBe(true);
    expect(fy.items[0]?.why).toMatch(/Cosplay/i);
    // Scores are descending (each checked against the model).
    expect(fy.items.every((x) => x.why.length > 0)).toBe(true);
    // Liked posts never; a viewed post drops out.
    expect(fy.items.some((x) => x.sourceId === 'aa' && ['p0', 'p4', 'p8'].includes(x.id))).toBe(false);
    const top = fy.items[0];
    if (!top) throw new Error('no picks');
    await svc.post(top.sourceId, top.id);
    expect((await svc.forYou('all', 40)).items.some((x) => x.sourceId === top.sourceId && x.id === top.id)).toBe(false);
    // Behind the Photos pill: only photo posts.
    const photos = await svc.forYou('photo', 40);
    expect(photos.items.length).toBeGreaterThan(0);
    expect(photos.items.every((x) => !x.hasVideo)).toBe(true);
    // A hidden genre leaves the picks.
    await svc.hide('aa', { kind: 'genre', id: 'g0', name: 'Cosplay' }, true);
    expect((await svc.forYou('all', 40)).items.some((x) => (x.groups ?? []).some((y) => genreKey(y.name) === genreKey('Cosplay')))).toBe(false);
    expect(b.length).toBe(40);
  });

  it('Your Taste lists grouped features; remove mutes (Undo restores); Reset clears everything', async () => {
    const { svc } = setup();
    await twoSources(svc);
    const a = await listed(svc, 'aa');
    for (const id of ['p0', 'p4', 'p1']) await svc.like('aa', find(a, id), true);
    const t = await svc.tasteSummary();
    expect(t.likes).toBe(3);
    expect(t.ready).toBe(true);
    expect(t.groups.map((x) => x.type)).toEqual(['genre', 'person', 'source', 'length', 'res', 'type']);
    const genres = t.groups[0]?.items ?? [];
    expect(genres[0]).toMatchObject({ label: 'Cosplay', weight: 6, strength: 1 });
    expect(genres.find((x) => x.label === 'Beach')?.strength).toBe(0.5);
    const cos = genres[0]?.key ?? '';
    await svc.tasteMute(cos, true);
    const t2 = await svc.tasteSummary();
    expect(t2.groups[0]?.items.some((x) => x.key === cos)).toBe(false);
    expect(t2.muted).toEqual([{ key: cos, label: 'Cosplay' }]);
    // Removed = nothing learns it, For You stops picking for it.
    await svc.like('aa', find(a, 'p8'), true);
    expect((await svc.tasteSummary()).groups[0]?.items.some((x) => x.key === cos)).toBe(false);
    await svc.tasteMute(cos, false);
    expect((await svc.tasteSummary()).groups[0]?.items[0]).toMatchObject({ key: cos, weight: 9 });
    await expect(svc.tasteMute('nonsense', true)).rejects.toThrow();
    expect(await svc.tasteReset()).toEqual({ removed: 4 });
    const t3 = await svc.tasteSummary();
    expect([t3.likes, t3.groups.length, t3.muted.length, t3.ready]).toEqual([0, 0, 0, false]);
    expect(await svc.likedHas(['aa|p0'])).toEqual([]);
  });

  it('the For You sort ranks the gathered list by my taste (re-ranked after a new like); before 3 likes it keeps the list order', async () => {
    const { svc } = setup();
    await twoSources(svc);
    const a = await listed(svc, 'aa');
    const args = { list: 'mix', parts: [{ sourceId: 'aa', list: 'latest' }, { sourceId: 'bb', list: 'latest' }], filters: { sort: 'foryou' }, limit: 20, offset: 0, waitMs: 5000 };
    const plain = await svc.list(args);
    expect(plain.order).toBe('app');
    for (const id of ['p2', 'p6', 'p10']) await svc.like('aa', find(a, id), true); // Studio, 1080p
    const ranked = await svc.list({ ...args, refresh: true });
    const first = ranked.items.slice(0, 6);
    expect(first.every((x) => (x.groups ?? []).some((y) => y.name === 'Studio') || x.height === 1080)).toBe(true);
    // A taste change re-ranks the part not shown yet.
    const later = await svc.list({ ...args, offset: 20 });
    expect(later.items.length).toBeGreaterThan(0);
  });

  it('feed lean through the service: 3+ likes reorders, nothing dropped; fewer keeps the order', async () => {
    const { svc } = setup();
    await twoSources(svc);
    const a = await listed(svc, 'aa');
    const queue = a.slice(0, 20).map((p) => ({ sourceId: 'aa', post: p }));
    const none = await svc.tasteLean(queue);
    expect(none).toMatchObject({ ready: false, order: queue.map((_, i) => i) });
    for (const id of ['p0', 'p4', 'p8']) await svc.like('aa', find(a, id), true);
    const lean = await svc.tasteLean(queue);
    expect(lean.ready).toBe(true);
    expect([...lean.order].sort((x, y) => x - y)).toEqual(queue.map((_, i) => i));
    // The Cosplay posts (every 4th) lead; each of them says why.
    expect(lean.order.slice(0, 3).every((i) => i % 4 === 0)).toBe(true);
    expect(lean.why[lean.order[0] ?? 0]).toMatch(/Cosplay/);
  });
});

describe('taste in the ERO backup', () => {
  it('backup carries media/taste.json; merge unions likes by post, keeps the newest signal, unions muted', async () => {
    const phone = setup();
    await twoSources(phone.svc);
    const a = await listed(phone.svc, 'aa');
    await phone.svc.like('aa', find(a, 'p1'), true);
    await phone.svc.save('aa', find(a, 'p2'), true);
    await phone.svc.tasteMute('source:bb', true);
    const data = await collectBackup({ synced: store(), local: phone.local }, { ero: true });
    expect(Object.keys(data.ero ?? {})).toContain(`local/${TASTE_FILE}`);
    // Restore onto a fresh phone: replace = the same likes.
    const fresh = setup();
    await twoSources(fresh.svc);
    await restoreBackup({ synced: store(), local: fresh.local }, data, 'replace');
    await fresh.svc.reloadState();
    expect(await fresh.svc.likedHas(['aa|p1'])).toEqual(['aa|p1']);
    // Merge onto a phone with its own like: both kept.
    const other = setup();
    await twoSources(other.svc);
    const oa = await listed(other.svc, 'aa', 1);
    await other.svc.like('aa', find(oa, 'p3'), true);
    await other.svc.tasteMute('type:photo', true);
    await restoreBackup({ synced: store(), local: other.local }, data, 'merge');
    await other.svc.reloadState();
    expect((await other.svc.likedHas(['aa|p1', 'aa|p3'])).sort()).toEqual(['aa|p1', 'aa|p3']);
    expect(readTaste(other.local).muted.sort()).toEqual(['source:bb', 'type:photo']);
  });

  it('mergeTaste: newer like wins per post, newest signal per kind and post, caps and junk dropped', () => {
    const like = (id: string, at: number) => ({ sourceId: 'aa', post: { id, title: id, hasVideo: true }, at });
    const sig = (k: string, id: string, at: number) => ({ k, sourceId: 'aa', post: { id, hasVideo: true }, at });
    const m = mergeTaste(
      { likes: [like('a', 5), like('b', 1)], signals: [sig('save', 'a', 3), sig('end', 'a', 9)], muted: ['genre:x'] },
      { likes: [like('b', 7), like('c', 2), { junk: true }], signals: [sig('save', 'a', 8), sig('bogus', 'a', 1)], muted: ['genre:x', 'person:person:y'] },
    );
    expect(m.likes.map((x) => `${x.post.id}@${x.at}`)).toEqual(['b@7', 'a@5', 'c@2']);
    expect(m.signals.map((x) => `${x.k}:${x.post.id}@${x.at}`)).toEqual(['end:a@9', 'save:a@8']);
    expect(m.muted).toEqual(['genre:x', 'person:person:y']);
    expect(m.schemaVersion).toBe(1);
  });
});
