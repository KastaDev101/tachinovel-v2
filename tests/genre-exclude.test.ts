// Genre tags the app never shows (leaked / hidden-camera / voyeur / teen-styled age tags, owner 2026-12-11), for every
// source: never a genre chip, a genre page, a Search All genre, a post tag, and posts carrying one leave every list.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { excludeRules, hasExcludedGenre, isExcludedGenre } from '../src/core/media/genre-exclude.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');

describe('isExcludedGenre', () => {
  it('matches every spelling of the excluded tags', () => {
    for (const n of ['leak', 'Leaked', 'LEAKS', 'leaked-onlyfans', 'OnlyFans Leaks', 'Revenge Porn', 'hidden-cam', 'Hidden Cam (fake)', 'hiddencam', 'Spy Cam', 'spycam', 'Voyeur', 'Voyeurism', 'Panty Voyeur', 'Upskirt Tease', 'massage-creep', 'teen', 'Teens (18+)', 'petite-teen', 'Schoolgirl', 'School Uniform', 'Loli', 'Shotacon', 'old-vs-young', 'Barely Legal', 'Spy x Family'])
      expect(isExcludedGenre(n), n).toBe(true);
  });
  it('keeps ordinary tags (whole words only)', () => {
    for (const n of ['Webcam', 'Creators', 'Amateur', 'Cosplay', 'Younger Man', 'Kidnapping roleplay', 'Teacher', 'MILF', 'Blowjob', 'Kissing', 'Lighthouse Rock', ''])
      expect(isExcludedGenre(n), n).toBe(false);
  });
  it('takes extra entries from the bundled map', () => {
    const extra = excludeRules(['made up tag', 42, 'x'.repeat(200)]);
    expect(extra).toEqual([['made', 'up', 'tag']]);
    expect(isExcludedGenre('Made-Up Tags', extra)).toBe(true);
    expect(isExcludedGenre('made tag', extra)).toBe(false);
  });
  it('checks a post by its genre tags (names and ids), not its people', () => {
    expect(hasExcludedGenre({ groups: [{ kind: 'genre', id: 'g1', name: 'Amateur' }, { kind: 'genre', id: 'leaked', name: 'Exclusive' }] })).toBe(true);
    expect(hasExcludedGenre({ groups: [{ kind: 'person', id: 'p', name: 'Leak' }] })).toBe(false);
    expect(hasExcludedGenre({})).toBe(false);
  });
});

describe('excluded genres in the core (demo sources)', () => {
  let core: CoreHarness;
  const SRC = (id: string, genres: string[]) => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
    const post = (i, tag) => ({ id: 'p' + i, title: 'Post ' + i, hasVideo: false, photoCount: 1, groups: [{ kind: 'genre', id: 'g' + i, name: tag }] });
    const items = [post(1, 'Cosplay'), post(2, 'Leaked'), post(3, 'Hidden Cam'), post(4, 'Amateur')];
    return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'],
      async latest() { return { items, hasNext: false }; },
      async search(q) { return { items, hasNext: false }; },
      async groups(kind) { return { items: kind === 'genre' ? ${JSON.stringify(genres)}.map((n, i) => ({ kind: 'genre', id: 'g' + i, name: n, count: 10 + i })) : [], hasNext: false }; },
      async groupPosts() { return { items, hasNext: false }; },
      async post(id) { return { id, title: 't', hasVideo: false, photos: [{ url: 'https://${id}.test/a.jpg' }], videos: [], groups: [{ kind: 'genre', id: 'g1', name: 'Leaks' }, { kind: 'genre', id: 'g2', name: 'Cosplay' }, { kind: 'genre', id: 'g3', name: 'Mapped Out' }] }; },
      async resolveVideo() { throw new Error('no'); },
    }; } };`;
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'test-www-personal-genre-exclude');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    const dir = path.join(www, 'media-sources');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'index.json'), JSON.stringify(['ea.js', 'eb.js']));
    writeFileSync(path.join(dir, 'ea.js'), SRC('ea', ['Cosplay', 'Leaked', 'leak', 'Hidden Cam (fake)', 'Teens (18+)', 'Amateur']));
    writeFileSync(path.join(dir, 'eb.js'), SRC('eb', ['Voyeur', 'Amateur', 'Mapped Out', 'Webcam']));
    // The bundled map: an extra excluded phrase, and "Webcam" filed under a category (the one the leak tags used to sit in).
    writeFileSync(path.join(dir, 'genre-map.json'), JSON.stringify({ v: 1, categories: [{ name: 'Webcam & Creators', description: '' }], map: { Webcam: 0, leaked: 0, 'mapped out': 0 }, exclude: ['mapped out'] }));
    core = startCoreInVm({ wwwDir: www, router: () => undefined });
  });
  afterAll(() => core?.dispose());

  it('never lists them as genres, categories or genre groups', async () => {
    const r = await core.call<{ genres: { name: string }[]; categories: { name: string; members?: { name: string }[] }[] }>('media.genres');
    expect(r.genres.map((g) => g.name).sort()).toEqual(['Amateur', 'Cosplay', 'Webcam']);
    // "leaked" mapped to a category in the map still stays out (the exclusion wins).
    expect(r.categories.map((c) => [c.name, c.members?.map((m) => m.name)])).toEqual([['Webcam & Creators', ['Webcam']]]);
    const groups = await core.call<{ items: { name: string }[] }>('media.groups', { sourceId: 'ea', kind: 'genre', page: 1 });
    expect(groups.items.map((g) => g.name).sort()).toEqual(['Amateur', 'Cosplay']);
  });

  it('drops posts carrying them from lists, has no page for them, and leaves them off post tags', async () => {
    const latest = await core.call<{ items: { id: string }[] }>('media.latest', { sourceId: 'ea', page: 1, filter: 'all' });
    expect(latest.items.map((x) => x.id)).toEqual(['p1', 'p4']);
    const genrePage = await core.call<{ items: unknown[] }>('media.groupPosts', { sourceId: 'ea', group: { kind: 'genre', id: 'g1', name: 'Leaked' }, page: 1, filter: 'all' });
    expect(genrePage.items).toEqual([]);
    const ok = await core.call<{ items: { id: string }[] }>('media.groupPosts', { sourceId: 'ea', group: { kind: 'genre', id: 'g0', name: 'Cosplay' }, page: 1, filter: 'all' });
    expect(ok.items.map((x) => x.id)).toEqual(['p1', 'p4']);
    const search = await core.call<{ items: unknown[] }>('media.search', { sourceId: 'ea', query: 'leaked', page: 1 });
    expect(search.items).toEqual([]);
    const post = await core.call<{ groups: { name: string }[] }>('media.post', { sourceId: 'ea', postId: 'x' });
    expect(post.groups.map((g) => g.name)).toEqual(['Cosplay']);
  });
});
