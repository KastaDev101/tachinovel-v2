/**
 * Ranked title → the owner's sources (src/ui/recs/match.ts) and More Like This's choice of titles (recs.tsx
 * similarTo): only a listing that is surely the same series matches (format tags on novel titles ignored, sequels and
 * look-alikes kept apart), the tile's source line, and the Matcher: a few searches at a time, sources in order, stops
 * after two hits, asks the same search once, keeps answers a day, fails only when every search failed.
 */
import { describe, expect, it } from 'vitest';
import type { MetaMatch, MetaTitle } from '../src/core/meta/contract.ts';
import { findListing, findMeta, Matcher, matchTitle, scoreLabel, searchTerms, sourceLine, type KeptStore } from '../src/ui/recs/match.ts';
import { similarTo } from '../src/ui/recs/similar.ts';
import type { Listing } from '../src/ui/recs/types.ts';
import { parseLookup, parsePage } from '../src/core/meta/anilist.ts';
import { META_FIXTURE, metaFixture } from './helpers/meta-fixtures.ts';

const meta = (id: number, title: string, titles: string[] = [title]): MetaTitle => ({ id, title, titles, genres: [] });
const at = (sourceId: string, title: string, key = title.toLowerCase().replace(/\W+/g, '-')): Listing => ({ sourceId, key, title });

describe('title matching', () => {
  it('novel titles lose format tags; comics keep them', () => {
    expect(matchTitle('novel', 'Ashes of the Ninth Gate (Web Novel)')).toBe('Ashes of the Ninth Gate');
    expect(matchTitle('novel', 'Pale Harbor [LN]')).toBe('Pale Harbor');
    expect(matchTitle('novel', 'Starfall Academy - Light Novel')).toBe('Starfall Academy');
    expect(matchTitle('manga', 'Crimson Blacksmith (Novel)')).toBe('Crimson Blacksmith (Novel)');
  });

  it('finds the same series and nothing else', () => {
    const m = meta(1, 'The Clockwork Heir');
    expect(findListing('novel', m, [at('a', 'Clockwork Heirloom'), at('b', 'The Clockwork Heir (Web Novel)')])?.sourceId).toBe('b');
    expect(findListing('novel', m, [at('a', 'The Clockwork Heir 2')])).toBeNull();
    expect(findListing('novel', m, [])).toBeNull();
    // An alt title (synonym) matches.
    expect(findListing('novel', meta(3, 'Pale Harbor', ['Pale Harbor', 'Cangbai Gang']), [at('x', 'Cangbai Gang')])?.sourceId).toBe('x');
    // A comic of a novel is not the comic itself.
    expect(findListing('manga', meta(4, 'Crimson Blacksmith'), [at('x', 'Crimson Blacksmith (Novel)')])).toBeNull();
  });

  it('picks the lookup candidate that is the series, not a sequel listed first', () => {
    const c = parseLookup(metaFixture(META_FIXTURE.lookupManga), 'manga', 200);
    expect(c[0]?.title).toBe('Crimson Blacksmith: Second Forge');
    expect(findMeta('manga', { title: 'Crimson Blacksmith' }, c)?.id).toBe(920001);
    expect(findMeta('manga', { title: 'Nothing Like It' }, c)).toBeNull();
  });

  it('search terms: the shown title, then a romanized one; never a non-Latin title', () => {
    expect(searchTerms(meta(1, 'Signal From Europa', ['Signal From Europa', 'Yuropa-ui Sinho', '유로파의 신호']))).toEqual(['Signal From Europa', 'Yuropa-ui Sinho']);
    expect(searchTerms(meta(2, 'Iron Duke', ['Iron Duke', 'iron duke']))).toEqual(['Iron Duke']);
  });

  it('the source line and score badge', () => {
    const names = new Map([
      ['a', 'Lantern Library'],
      ['b', 'Willow Reads'],
    ]);
    const hit = at('a', 'X');
    expect(sourceLine({ inLibrary: null, state: undefined, names, read: false })).toBe('Looking in your sources…');
    expect(sourceLine({ inLibrary: null, state: { status: 'searching', hits: [hit] }, names, read: false })).toBe('Lantern Library');
    expect(sourceLine({ inLibrary: null, state: { status: 'done', hits: [hit, at('b', 'X')] }, names, read: false })).toBe('Lantern Library +1');
    expect(sourceLine({ inLibrary: null, state: { status: 'done', hits: [] }, names, read: false })).toBe('Not in your sources');
    expect(sourceLine({ inLibrary: null, state: { status: 'failed', hits: [] }, names, read: false })).toBe('Couldn’t check your sources');
    expect(sourceLine({ inLibrary: at('b', 'X'), state: undefined, names, read: true })).toBe('Read · Willow Reads');
    expect(scoreLabel(87)).toBe('8.7');
    expect(scoreLabel(undefined)).toBeNull();
  });
});

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function memoryStore(): KeptStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

describe('the Matcher', () => {
  const SOURCES = ['s1', 's2', 's3', 's4'].map((id) => ({ id, name: id.toUpperCase() }));
  const CATALOG: Record<string, string[]> = { s1: ['Iron Duke'], s2: ['Other'], s3: ['Iron Duke', 'Silent Healer'], s4: ['Iron Duke'] };

  function setup(o: { fail?: Set<string>; store?: KeptStore; now?: () => number } = {}) {
    let running = 0;
    let peak = 0;
    const asked: string[] = [];
    const m = new Matcher({
      kind: 'manga',
      sources: SOURCES,
      now: o.now ?? (() => 1000),
      ...(o.store ? { store: o.store } : {}),
      search: async (id, q) => {
        asked.push(`${id}|${q}`);
        running++;
        peak = Math.max(peak, running);
        await tick(5);
        running--;
        if (o.fail?.has(id)) throw new Error('offline');
        return (CATALOG[id] ?? []).filter((t) => t.toLowerCase().includes(q.toLowerCase())).map((t) => at(id, t));
      },
    });
    return { m, asked, peak: () => peak };
  }

  it('asks sources in order and stops after two hits', async () => {
    const { m, asked } = setup();
    const t = meta(1, 'Iron Duke');
    m.want(t);
    // A free slot: it starts at once.
    expect(m.get(t)?.status).toBe('searching');
    await tick(60);
    expect(m.get(t)).toMatchObject({ status: 'done', hits: [{ sourceId: 's1' }, { sourceId: 's3' }] });
    expect(asked).toEqual(['s1|Iron Duke', 's2|Iron Duke', 's3|Iron Duke']);
  });

  it('runs at most 3 searches at once and tells listeners as hits arrive', async () => {
    const { m, peak } = setup();
    let calls = 0;
    m.subscribe(() => calls++);
    for (let i = 0; i < 6; i++) m.want(meta(10 + i, `Title ${i}`));
    await tick(200);
    expect(peak()).toBeLessThanOrEqual(3);
    expect(peak()).toBeGreaterThan(1);
    expect(calls).toBeGreaterThan(6);
    for (let i = 0; i < 6; i++) expect(m.get(meta(10 + i, ''))?.status).toBe('done');
  });

  it('asks the same search on the same source once', async () => {
    const { m, asked } = setup();
    m.want(meta(1, 'Iron Duke'));
    m.want(meta(2, 'Iron Duke'));
    await tick(80);
    expect(asked.filter((a) => a === 's1|Iron Duke').length).toBe(1);
  });

  it('a title found nowhere is done with no hits; failed only when every search failed', async () => {
    const one = setup({ fail: new Set(['s2']) });
    one.m.want(meta(5, 'Nobody Has This'));
    await tick(80);
    expect(one.m.get(meta(5, ''))).toEqual({ status: 'done', hits: [] });
    const all = setup({ fail: new Set(['s1', 's2', 's3', 's4']) });
    all.m.want(meta(5, 'Iron Duke'));
    await tick(80);
    expect(all.m.get(meta(5, ''))?.status).toBe('failed');
    all.m.retryFailed();
    expect(all.m.get(meta(5, ''))).toBeUndefined();
  });

  it('keeps answers a day on the device, per set of sources', async () => {
    const store = memoryStore();
    let now = 1000;
    const a = setup({ store, now: () => now });
    a.m.want(meta(1, 'Iron Duke'));
    await tick(60);
    const b = setup({ store, now: () => now });
    expect(b.m.get(meta(1, ''))?.hits.map((h) => h.sourceId)).toEqual(['s1', 's3']);
    b.m.want(meta(1, 'Iron Duke'));
    await tick(20);
    expect(b.asked).toEqual([]);
    now += 25 * 3600_000;
    const c = setup({ store, now: () => now });
    expect(c.m.get(meta(1, ''))).toBeUndefined();
  });
});

describe('More Like This: which titles', () => {
  const lookup = parseLookup(metaFixture(META_FIXTURE.lookupManga), 'manga', 200);
  const tagged = parsePage(metaFixture(META_FIXTURE.topMangaTags), 1, 200);
  const asks: string[] = [];
  const ask = {
    lookup: (t: string): Promise<MetaMatch[]> => {
      asks.push(`lookup ${t}`);
      return Promise.resolve(t === 'Crimson Blacksmith' ? lookup : []);
    },
    top: (a: { tags?: string[]; genres?: string[] }) => {
      asks.push(`top ${JSON.stringify(a.tags ?? a.genres)}`);
      return Promise.resolve(tagged);
    },
    genres: () => Promise.resolve(['Action', 'Fantasy', 'Romance']),
  };

  it('readers’ recommendations of the same series first, then top rated with its tags; never the series itself', async () => {
    const s = await similarTo('manga', { title: 'Crimson Blacksmith', genres: ['Action'] }, ask);
    expect(s.items.map((m) => m.title)).toEqual(['The Last Necromancer', 'Heavenly Duke', 'A Recommendation No Source Lists', 'Silent Tower Climber']);
    expect(asks).toContain('top ["Regression","Swordplay"]');
    expect(s.note).toBe('What its readers also liked, then more like it.');
  });

  it('a series AniList doesn’t know: top rated in its genres AniList has', async () => {
    asks.length = 0;
    const s = await similarTo('manga', { title: 'Unknown Thing', genres: ['action', 'Isekai', 'Romance'] }, ask);
    expect(asks).toContain('top ["Action","Romance"]');
    expect(s.note).toBe('Top rated in Action and Romance.');
    expect(s.items.length).toBe(3);
  });

  it('no genres AniList knows: nothing to suggest', async () => {
    const s = await similarTo('manga', { title: 'Unknown Thing', genres: ['Isekai'] }, ask);
    expect(s).toEqual({ items: [], note: '' });
  });
});
