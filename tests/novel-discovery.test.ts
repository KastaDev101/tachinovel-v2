/**
 * Web Novels › Browse discovery (src/ui/novels/discovery.ts, popular-pager.ts): one tile per novel across sources, the
 * multi-source pager behind Popular › See All, the genres you read most (the Popular in <genre> rows), and Hide
 * Machine-Translated Sources on and off. Pure: made-up listings, no core, no site.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@v1/shared/contracts/domain.ts';
import {
  alsoOnLabel,
  discoverySources,
  hidesMachineTranslated,
  interleaveNovels,
  isMachineTranslated,
  machineTranslatedPatch,
  MTL_SOURCE_IDS,
  novelTitleKey,
  TitleDedup,
  topGenres,
} from '../src/ui/novels/discovery.ts';
import { createMultiSourcePager, type PagerPage } from '../src/ui/novels/popular-pager.ts';

interface It {
  pluginId: string;
  path: string;
  name: string;
}
const it_ = (pluginId: string, name: string, path = name.toLowerCase().replace(/\W+/g, '-')): It => ({ pluginId, path, name });

describe('one tile per novel (title dedup)', () => {
  it('normalizes case, punctuation, spacing, accents and trailing format tags', () => {
    expect(novelTitleKey('The Clockwork Heir')).toBe('theclockworkheir');
    expect(novelTitleKey('the clockwork-heir')).toBe('theclockworkheir');
    expect(novelTitleKey('  The   Clockwork  Heir!! ')).toBe('theclockworkheir');
    expect(novelTitleKey('The Clockwork Heir (Web Novel)')).toBe('theclockworkheir');
    expect(novelTitleKey('The Clockwork Heir [WN]')).toBe('theclockworkheir');
    expect(novelTitleKey('The Clockwork Heir (wn) (LN)')).toBe('theclockworkheir');
    expect(novelTitleKey('The Clockwork Heir (Novel)')).toBe('theclockworkheir');
    expect(novelTitleKey('Café & Swords')).toBe(novelTitleKey('cafe and swords'));
    // Only a trailing tag goes; a sequel number or other words stay.
    expect(novelTitleKey('The Clockwork Heir 2')).not.toBe(novelTitleKey('The Clockwork Heir'));
    expect(novelTitleKey('Web Novel Club')).toBe('webnovelclub');
    expect(novelTitleKey('!!!')).toBe('');
  });

  it('keeps the first copy and counts the other sources once each', () => {
    const d = new TitleDedup<It>();
    const first = d.add(it_('a', 'The Clockwork Heir'));
    expect(first).not.toBeNull();
    expect(d.add(it_('b', 'the clockwork heir (Web Novel)', 'x/1'))).toBeNull();
    expect(d.add(it_('c', 'THE CLOCKWORK HEIR', 'y/2'))).toBeNull();
    // The same source listing it again (another path) doesn't count twice; the same listing is simply ignored.
    expect(d.add(it_('b', 'The Clockwork Heir', 'x/other'))).toBeNull();
    expect(d.add(it_('a', 'The Clockwork Heir'))).toBeNull();
    expect(d.tiles).toHaveLength(1);
    expect(d.tiles[0]?.item.pluginId).toBe('a');
    expect(d.tiles[0]?.also).toBe(2);
    expect(alsoOnLabel(2)).toBe('Also on 2 more sources');
    expect(alsoOnLabel(1)).toBe('Also on 1 more source');
    expect(alsoOnLabel(0)).toBeNull();
  });

  it('never merges titles with nothing left after normalizing', () => {
    const d = new TitleDedup<It>();
    d.add(it_('a', '???', 'p1'));
    d.add(it_('b', '!!!', 'p2'));
    expect(d.tiles).toHaveLength(2);
  });

  it('interleaves rows round-robin with one tile per novel, capped', () => {
    const a = [it_('a', 'A1'), it_('a', 'Shared'), it_('a', 'A3')];
    const b = [it_('b', 'shared (WN)'), it_('b', 'B2')];
    expect(interleaveNovels([a, b]).map((x) => `${x.pluginId}:${x.name}`)).toEqual(['a:A1', 'b:shared (WN)', 'b:B2', 'a:A3']);
    expect(interleaveNovels([a, b], 2)).toHaveLength(2);
  });
});

/** A made-up source: `pages` of listings; `fail` rejects that page; `ignorePage` returns page 1 forever. */
function source(id: string, pages: string[][], o: { fail?: number; ignorePage?: boolean; delay?: number } = {}) {
  const asked: number[] = [];
  const fetch = async (page: number): Promise<PagerPage<It>> => {
    asked.push(page);
    if (o.delay) await new Promise((r) => setTimeout(r, o.delay));
    if (o.fail === page) throw Object.assign(new Error('offline'), { offline: true });
    const p = o.ignorePage ? 1 : page;
    const names = pages[p - 1] ?? [];
    return { items: names.map((n) => it_(id, n, `${id}/${n}`)), hasMore: names.length > 0 };
  };
  return { id, asked, fetch };
}

function pagerOf(srcs: ReturnType<typeof source>[], settleMs = Number.POSITIVE_INFINITY) {
  const results: [string, string][] = [];
  const pager = createMultiSourcePager<It>({
    sources: srcs.map((s) => s.id),
    fetch: (id, page) => (srcs.find((s) => s.id === id) as ReturnType<typeof source>).fetch(page),
    onResult: (id, err) => results.push([id, err ? 'fail' : 'ok']),
    settleMs,
  });
  return { pager, results, names: () => pager.tiles.map((t) => t.item.name) };
}

describe('multi-source pager (Popular › See All)', () => {
  afterEach(() => vi.useRealTimers());

  it('interleaves the first pages in source order, then appends the next pages after them', async () => {
    const a = source('a', [['A1', 'A2'], ['A3']]);
    const b = source('b', [['B1', 'B2', 'B3'], ['B4']]);
    const { pager, names } = pagerOf([a, b]);
    await pager.more();
    expect(names()).toEqual(['A1', 'B1', 'A2', 'B2', 'B3']);
    expect(pager.hasMore).toBe(true);
    await pager.more();
    expect(names()).toEqual(['A1', 'B1', 'A2', 'B2', 'B3', 'A3', 'B4']);
    expect(a.asked).toEqual([1, 2]);
    expect(b.asked).toEqual([1, 2]);
  });

  it('stops asking a source that has no more pages, returns an empty page or repeats itself', async () => {
    const done = source('done', [['D1']]);
    const repeat = source('repeat', [['R1', 'R2']], { ignorePage: true });
    const long = source('long', [['L1'], ['L2'], ['L3']]);
    const { pager, names } = pagerOf([done, repeat, long]);
    await pager.more(); // page 1 everywhere
    await pager.more(); // page 2: done is empty, repeat sends page 1 again
    await pager.more(); // page 3: only long is still asked
    await pager.more(); // page 4: long is empty → finished
    expect(done.asked).toEqual([1, 2]);
    expect(repeat.asked).toEqual([1, 2]);
    expect(long.asked).toEqual([1, 2, 3, 4]);
    expect(names()).toEqual(['D1', 'R1', 'L1', 'R2', 'L2', 'L3']);
    expect(pager.hasMore).toBe(false);
    await pager.more();
    expect(long.asked).toHaveLength(4);
  });

  it('dedupes across sources and pages: the first copy stays, later ones count as "also on"', async () => {
    const a = source('a', [['Clockwork Heir'], ['Pale Harbor']]);
    const b = source('b', [['Moonlit'], ['clockwork heir (Web Novel)']]);
    const c = source('c', [['PALE HARBOR', 'Clockwork Heir']]);
    const { pager, names } = pagerOf([a, b, c]);
    await pager.more();
    await pager.more();
    expect(names()).toEqual(['Clockwork Heir', 'Moonlit', 'PALE HARBOR']);
    expect(pager.tiles.find((t) => t.item.name === 'Clockwork Heir')?.also).toBe(2);
    expect(pager.tiles.find((t) => t.item.name === 'PALE HARBOR')?.also).toBe(1);
    expect(pager.tiles.find((t) => t.item.name === 'PALE HARBOR')?.item.pluginId).toBe('c');
  });

  it('records a failing source, skips it from then on, and keeps the others going', async () => {
    const bad = source('bad', [['X1'], ['X2']], { fail: 2 });
    const good = source('good', [['G1'], ['G2']]);
    const { pager, results, names } = pagerOf([bad, good]);
    await pager.more();
    await pager.more();
    await pager.more();
    expect(names()).toEqual(['X1', 'G1', 'G2']);
    expect(results).toContainEqual(['bad', 'fail']);
    expect(bad.asked).toEqual([1, 2]);
    expect(good.asked).toEqual([1, 2, 3]);
    expect(pager.errors).toHaveLength(1);
    expect(pager.failedAll).toBe(false);
  });

  it('says so when every source failed and nothing showed (the offline state)', async () => {
    const { pager } = pagerOf([source('a', [['A1']], { fail: 1 }), source('b', [['B1']], { fail: 1 })]);
    await pager.more();
    expect(pager.tiles).toHaveLength(0);
    expect(pager.failedAll).toBe(true);
    expect(pager.hasMore).toBe(false);
    expect((pager.errors[0] as { offline?: boolean }).offline).toBe(true);
  });

  it('runs one round at a time', async () => {
    const a = source('a', [['A1'], ['A2']], { delay: 5 });
    const { pager } = pagerOf([a]);
    const first = pager.more();
    const again = pager.more();
    expect(pager.loading).toBe(true);
    await Promise.all([first, again]);
    expect(a.asked).toEqual([1]);
    expect(pager.loading).toBe(false);
  });

  it('shows what arrived when a slow source holds the round up, and appends it when it lands', async () => {
    vi.useFakeTimers();
    const fast = source('fast', [['F1', 'F2']]);
    const slow = source('slow', [['S1']], { delay: 10_000 });
    const { pager, names } = pagerOf([slow, fast], 1500);
    const round = pager.more();
    await vi.advanceTimersByTimeAsync(1600);
    expect(names()).toEqual(['F1', 'F2']);
    expect(pager.loading).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    await round;
    expect(names()).toEqual(['F1', 'F2', 'S1']);
  });

  it('drops answers after cancel', async () => {
    const a = source('a', [['A1']], { delay: 5 });
    const { pager } = pagerOf([a]);
    const round = pager.more();
    pager.cancel();
    await round;
    expect(pager.tiles).toHaveLength(0);
  });
});

/** Stand-in for genre search's canonicalGenre (vendor/v1 ui/lib/genre-match.ts, which the home passes): case and punctuation, one synonym. */
const key = (g: string): string => {
  const n = g.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return n === 'sciencefiction' ? 'scifi' : n;
};

describe('the genres you read most (Popular in <genre> rows)', () => {
  it('counts each genre once per novel read, synonyms folded, most read first, at most 3', () => {
    const reads = [
      ['Fantasy', 'Action'],
      ['Romance', 'fantasy', 'Fantasy'],
      ['Science Fiction', 'Romance'],
      ['Sci-fi', 'Mystery'],
    ];
    expect(topGenres(reads, { key })).toEqual(['Fantasy', 'Romance', 'Science Fiction']);
    expect(topGenres(reads, { key, max: 5 })).toEqual(['Fantasy', 'Romance', 'Science Fiction', 'Action', 'Mystery']);
  });

  it('breaks ties by your recent genre searches, then by the most recently read novel', () => {
    const reads = [['Horror'], ['Comedy'], ['Drama']];
    expect(topGenres(reads, { key })).toEqual(['Horror', 'Comedy', 'Drama']);
    expect(topGenres(reads, { key, searches: [['drama'], ['Comedy', 'Action']] })).toEqual(['Drama', 'Comedy', 'Horror']);
  });

  it('keeps only genres a source can search, spelled the way the source does', () => {
    const can: Record<string, string> = { fantasy: 'Fantasy', romance: 'Romance', mystery: 'Mystery' };
    const supported = (g: string): string | null => can[g.toLowerCase()] ?? null;
    expect(topGenres([['fantasy', 'Litrpg'], ['LitRPG', 'romance'], ['mystery']], { key, supported })).toEqual(['Fantasy', 'Romance', 'Mystery']);
  });

  it('never invents a genre: nothing read → no rows, searches alone add nothing', () => {
    expect(topGenres([], { key })).toEqual([]);
    expect(topGenres([[], []], { key })).toEqual([]);
    expect(topGenres([], { key, searches: [['Fantasy']] })).toEqual([]);
    expect(topGenres([['Romance']], { key, searches: [['Fantasy']] })).toEqual(['Romance']);
  });
});

describe('Hide Machine-Translated Sources', () => {
  const list = [{ id: 'royalroad' }, { id: 'lnmtl' }, { id: 'WTRLAB' }, { id: 'stonescape' }, { id: 'mtl-novel' }, { id: 'mylasted' }];

  it('lists the machine-translation plugin ids from the LNReader index', () => {
    expect([...MTL_SOURCE_IDS].sort()).toEqual(['WTRLAB', 'impatientmtlreader', 'lnmtl', 'machineslicedbread', 'mtl-novel', 'mtlnovel', 'mylasted', 'noblemtl', 'pandamtl', 'sonicmtl', 'wuxiamtl'].sort());
    for (const id of MTL_SOURCE_IDS) expect(isMachineTranslated(id)).toBe(true);
    expect(isMachineTranslated('wtrlab')).toBe(true);
    expect(isMachineTranslated('royalroad')).toBe(false);
    expect(isMachineTranslated('mtl')).toBe(false);
  });

  it('on: the discovery rows skip them (order kept); off: every source stays', () => {
    expect(discoverySources(list, true).map((s) => s.id)).toEqual(['royalroad', 'stonescape']);
    expect(discoverySources(list, false).map((s) => s.id)).toEqual(list.map((s) => s.id));
  });

  it('is on by default and reads the stored setting', () => {
    const base = { languages: ['English'] } as unknown as AppSettings & { hideMachineTranslated?: boolean };
    // vendor/v1's AppSettings doesn't have the field (the build patch adds it): missing means on.
    expect(hidesMachineTranslated({ ...base, hideMachineTranslated: undefined } as AppSettings)).toBe(true);
    expect(hidesMachineTranslated({ ...base, hideMachineTranslated: true } as AppSettings)).toBe(true);
    expect(hidesMachineTranslated({ ...base, hideMachineTranslated: false } as AppSettings)).toBe(false);
    expect(machineTranslatedPatch(false)).toEqual({ hideMachineTranslated: false });
  });
});
