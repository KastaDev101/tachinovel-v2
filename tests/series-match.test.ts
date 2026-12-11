/**
 * Series matching (src/ui/discover/series-match.ts): the same series under slightly different titles on several
 * sources merges; different series never do. Every title here is made up.
 */
import { describe, expect, it } from 'vitest';
import {
  bestMatch,
  dhashFromGray,
  editDistance,
  exactTitleHit,
  hamming,
  mergeSeriesInterleaved,
  parseTitle,
  queryMatches,
  rankMatches,
  sameAuthors,
  sameSeries,
  SeriesMerger,
  titleSimilarity,
  type SeriesView,
} from '../src/ui/discover/series-match.ts';

type Pair = [SeriesView | string, SeriesView | string, number?];
const v = (x: SeriesView | string): SeriesView => (typeof x === 'string' ? { title: x } : x);

/** Same series: must merge. */
const SAME: Pair[] = [
  ['Foo Bar', 'Foo Bar: Infinite Quest'],
  ['Foo Bar: Infinite Quest', 'Foo Bar - Infinite Quest'],
  ['Ashen Crown', 'ASHEN CROWN (Official)'],
  ['Ashen Crown', 'Ashen Crown [Remake]'],
  ['Ashen Crown', 'Official Ashen Crown'],
  ['Lantern Keeper', 'The Lantern Keeper'],
  ['Lantern Keeper Season 2', 'Lantern Keeper'],
  ['Lantern Keeper (Season 3)', 'Lantern Keeper'],
  ['Lantern Keeper 2nd Season', 'Lantern Keeper'],
  ['Lantern Keeper Part II', 'Lantern Keeper'],
  ['Ironveil Academy’s Hidden Mage', "Ironveil Academy's Hidden Mage"],
  ['Ironveil Academys Hidden Mage', "Ironveil Academy's Hidden Mage"],
  ['Star-Forged Regressor', 'Star Forged Regressor'],
  ['Starforged Regressor', 'Star-Forged Regressor'],
  ['Return of the Ember Sect', 'Return of Ember Sect'],
  ['Lord of the Glass Tower', 'Lord of Glass Tower'],
  ['Hoshikuzu no Ouji', 'Hoshikuzu no Oji'],
  ['Kyuukyoku no Kenshi', 'Kyūkyoku no Kenshi'],
  ['Kyuukyoku no Kenshi', 'Kyukyoku no Kenshi'],
  ['Shinsou no Tenshi', 'Shinso no Tenshi'],
  ['Tensei Shita Kaizoku wo Kaeru', 'Tensei Shita Kaizoku o Kaeru'],
  ['Max Level Lantern Hunter', 'Max-Level Lantern Hunter'],
  ['Midnight Alchemist | Official', 'Midnight Alchemist'],
  ['Midnight Alchemist - The Crimson Road', 'Midnight Alchemist'],
  ['Midnight Alchemist – Crimson Road', 'Midnight Alchemist'],
  ['Saintess Not Wanted ~The Exile Saga~', 'Saintess Not Wanted'],
  ["Duke Hollowmere's Daughter", 'Duke Hollowmeres Daughter [Uncensored]'],
  ['The Clockwork Tyrant (Manhwa)', 'Clockwork Tyrant'],
  ['Clockwork Tyrant Webtoon', 'Clockwork Tyrant'],
  ['Clockwork Tyrant (Full Color)', 'Clockwork Tyrant'],
  ['Thornwood Chronicles II', 'Thornwood Chronicles 2'],
  ['Grimvale Knight', 'Grimvale Kinght'],
  ['Grimvale Knight', 'Grimvale Knigt'],
  ['Hunter of Pale Stars (2023)', 'Hunter of Pale Stars'],
  ['The Z-Rankers I Trained', 'Z-Rankers I Trained'],
  ["Reborn as the Frost Duke's Butler", 'Reborn as the Frost Dukes Butler (Official)'],
  ['Légende du Corbeau', 'Legende du Corbeau'],
  ['Ｍｏｏｎ Ｇａｔｅ Ｓａｇａ', 'Moon Gate Saga'],
  ['Necromancer’s Debt', 'Necromancers Debt'],
  ['「Silver Fox Inn」', 'Silver Fox Inn'],
  ['Nano Forge', 'Nanoforge'],
  ['Velvet Dungeon’s Queen', 'Velvet Dungeon Queen'],
  ['Re:Monarch', 'Re: Monarch'],
  ['Sword & Lantern', 'Sword and Lantern'],
  ['Blade × Ember', 'Blade x Ember'],
  [{ title: 'Moonlit Blade Emperor', altTitles: ['Wolha Geomje'] }, 'Wolha Geomje'],
  [{ title: 'Ashen Rift Kaiser', altTitles: ['Kaiser of the Ashen Rift'] }, 'Kaiser of the Ashen Rift: Origins'],
  [{ title: 'Velvet Dungeon Queen', author: 'Han Sora' }, { title: 'Queen of the Velvet Dungeon', author: 'Han Sora', altTitles: ['Velvet Dungeon Queen (Official)'] }],
  // Borderline titles settled by the covers, the author or the chapter counts.
  ['Silent Archive Keeper', 'Silent Archive Keeper Returns', 4],
  [{ title: 'Omen Scribe', author: 'Yoon Dahl' }, { title: 'Omen Scribe Viewpoint', author: 'Yoon Dahl' }],
  [{ title: 'Hero', author: 'Kim Daol' }, { title: 'Hero', author: 'Kim Daol' }],
  [{ title: 'Boss', chapters: 120 }, { title: 'Boss', chapters: 118 }],
  ['Hero', 'Hero', 3],
  // Author in another script on one side is not a contradiction.
  [{ title: 'Pale Monarch', author: '한소라' }, { title: 'Pale Monarch', author: 'Han Sora' }],
  [{ title: 'Pale Monarch', author: 'Unknown' }, { title: 'Pale Monarch', author: 'Han Sora' }],
];

/** Hard cases a human would merge; not required (reported as the missed-merge rate). */
const SAME_HARD: Pair[] = [
  ['Sword Saint of the Ninth Moon', 'Sword Saint of the 9th Moon'],
  ['Second Life of the Cinder Mage', 'Cinder Mage’s Second Life'],
  ['Grand Duke Ashford', 'Ashford, the Grand Duke'],
];

/** Different series: must never merge. */
const DIFFERENT: Pair[] = [
  ['Lantern Keeper 2', 'Lantern Keeper 3'],
  ['Lantern Keeper', 'Lantern Keeper 2'],
  ['Lantern Keeper Season 2', 'Lantern Keeper Season 3'],
  ['Thornwood Chronicles II', 'Thornwood Chronicles III'],
  ['Level 99 Farmer', 'Level 1 Farmer'],
  ['Hero', 'Hero'],
  ['Boss', 'Bosses'],
  ['Devil King', 'Demon King'],
  ['Moon Gate Saga', 'Sun Gate Saga'],
  [{ title: 'Ashen Crown', author: 'Park Jiho' }, { title: 'Ashen Crown', author: 'Mira Stone' }],
  ['Ironveil Academy', 'Ironveil Academy’s Hidden Mage'],
  ['Clockwork Tyrant (Novel)', 'Clockwork Tyrant'],
  ['Clockwork Tyrant [Light Novel]', 'Clockwork Tyrant'],
  ['Star Forged Regressor', 'Star Forged Reincarnator'],
  ['Return of the Ember Sect', 'Return of the Frost Sect'],
  ['The Max Level Hunter', 'The Max Level Hunter Has Returned'],
  ['Sword Saint Reborn', 'Spear Saint Reborn'],
  ['Midnight Alchemist: The Crimson Road', 'Midnight Alchemist: The Iron Gate'],
  ["Duke's Daughter", "Duchess's Daughter"],
  ['My Wife Is a Dragon', 'My Wife Is a Demon'],
  ['Cinder Mage 1990', 'Cinder Mage 1991'],
  ['Grand Duke of the North', 'Grand Duke of the South'],
  ["Reborn as the Frost Duke's Butler", "Reborn as the Frost Duke's Maid"],
  [{ title: 'Pale Monarch', anilist: 1 }, { title: 'Pale Monarch', anilist: 2 }],
  ['Silent Archive Keeper', 'Silent Archive Keeper Returns', 40],
  ['Silent Archive Keeper', 'Silent Archive Keeper Returns'],
  ['Hero', 'Hero', 40],
  ['Love', 'Lover'],
  ['Hero: The Last Stand', 'Hero'],
  ['Gate', 'Gates'],
  ['Re:Monarch', 'Monarch'],
  ['Tower Climber', 'Tower Climber 2'],
  ['Tower Climber: Part 2', 'Tower Climber: Part 3'],
  ['Crimson Wolf Pack', 'Crimson Wolf Fang'],
  ['The Archmage Returns', 'The Archmage Retires'],
  ['Villain to Kill', 'Villain to Love'],
  [{ title: 'Ember Tide', chapters: 12 }, { title: 'Ember Tide Saga', chapters: 240 }],
];

const verdictOf = ([a, b, cover]: Pair): string => sameSeries(v(a), v(b), cover).verdict;
const label = ([a, b, cover]: Pair): string => `${v(a).title} | ${v(b).title}${cover !== undefined ? ` (covers ${cover})` : ''}`;

describe('series matching corpus', () => {
  it('merges every listed same-series pair (both ways)', () => {
    const missed = SAME.filter((p) => verdictOf(p) !== 'same' || verdictOf([p[1], p[0], p[2]]) !== 'same').map(label);
    expect(missed).toEqual([]);
  });

  it('never merges different series (both ways)', () => {
    const wrong = DIFFERENT.filter((p) => verdictOf(p) === 'same' || verdictOf([p[1], p[0], p[2]]) === 'same').map(label);
    expect(wrong).toEqual([]);
  });

  it('reports the false-merge / missed-merge rates', () => {
    const all = [...SAME, ...SAME_HARD];
    const missed = all.filter((p) => verdictOf(p) !== 'same').length;
    const falseMerges = DIFFERENT.filter((p) => verdictOf(p) === 'same').length;
    const rates = { pairs: all.length + DIFFERENT.length, missedMerge: `${missed}/${all.length}`, falseMerge: `${falseMerges}/${DIFFERENT.length}` };
    console.log(`series-match corpus: ${JSON.stringify(rates)}`);
    expect(falseMerges).toBe(0);
    expect(missed / all.length).toBeLessThan(0.1);
  });
});

describe('parseTitle', () => {
  it('takes out edition tags, seasons, brackets and a leading "the"', () => {
    const p = parseTitle('The Lantern Keeper (Official) Season 2 [Remake]');
    expect(p.full).toBe('lantern keeper');
    expect(p.season).toBe(2);
    expect(parseTitle('Ember Gate: Infinite Quest')).toMatchObject({ full: 'ember gate infinite quest', main: 'ember gate' });
    expect(parseTitle('Re:Zeroth Gate').main).toBe('');
    expect(parseTitle('Clockwork Tyrant (Novel)').novel).toBe(true);
    expect(parseTitle('Thornwood Chronicles II').nums).toEqual(['2']);
    expect(parseTitle('Pale Stars 2023').nums).toEqual([]);
    expect(parseTitle('Hero').generic).toBe(true);
    expect(parseTitle('Demon King').generic).toBe(true);
    expect(parseTitle('Ironveil Academy').generic).toBe(false);
  });

  it('edit distance counts a swap as one edit and stops early past the limit', () => {
    expect(editDistance('knight', 'kinght', 1)).toBe(1);
    expect(editDistance('knight', 'knave', 1)).toBe(2);
    expect(editDistance('abc', 'abcdef', 1)).toBe(2);
  });

  it('authors: Latin names compare, other scripts and "Unknown" do not', () => {
    expect(sameAuthors('Han Sora', 'han sora')).toBe(true);
    expect(sameAuthors('Author: Han Sora, Artist: Lee Mun', 'Lee Mun')).toBe(true);
    expect(sameAuthors('Han Sora', 'Mira Stone')).toBe(false);
    expect(sameAuthors('한소라', 'Han Sora')).toBeNull();
    expect(sameAuthors('Updating', 'Han Sora')).toBeNull();
    expect(sameAuthors(undefined, 'Han Sora')).toBeNull();
  });
});

describe('migrate ranking (shared with src/ui/migrate)', () => {
  it('ranks the same series first and only calls strong matches a match', () => {
    const r = rankMatches('Lantern Keeper', [{ name: 'Lantern Keeper 2' }, { name: 'The Lantern Keeper (Official)' }, { name: 'Keeper of Lanterns' }]);
    expect(r[0]?.name).toBe('The Lantern Keeper (Official)');
    expect(r[0]?.score).toBe(1);
    expect(bestMatch('Lantern Keeper', [{ name: 'Lantern Keeper 2' }])).toBeNull();
    expect(bestMatch('Foo Bar', [{ name: 'Foo Bar: Infinite Quest' }])?.name).toBe('Foo Bar: Infinite Quest');
    expect(titleSimilarity('Ashen Crown', 'Ashen Crown')).toBe(1);
    expect(titleSimilarity('Ashen Crown', 'Frozen Lake')).toBeLessThan(0.5);
  });
});

interface L {
  sourceId: string;
  key: string;
  title: string;
  cover?: string;
  chapters?: number;
}
const id = (x: L): string => `${x.sourceId}:${x.key}`;

describe('SeriesMerger', () => {
  const base = { view: (x: L) => ({ title: x.title, chapters: x.chapters }), id, sourceId: (x: L) => x.sourceId };

  it('one group per series, stable key, shown = preferred source', () => {
    const m = new SeriesMerger<L>({ ...base, preferred: (s) => s === 'p' });
    m.add({ sourceId: 'a', key: '1', title: 'Foo Bar' });
    m.add({ sourceId: 'b', key: '9', title: 'Ashen Crown' });
    m.add({ sourceId: 'p', key: 'x', title: 'Foo Bar: Infinite Quest' });
    m.add({ sourceId: 'c', key: '7', title: 'FOO BAR (Official)' });
    const list = m.list();
    expect(list.map((g) => g.key)).toEqual(['a:1', 'b:9']);
    expect(list[0]?.items).toHaveLength(3);
    expect(list[0]?.shown.sourceId).toBe('p');
    expect(m.groupOf('c:7')?.key).toBe('a:1');
    expect(m.add({ sourceId: 'a', key: '1', title: 'Foo Bar' })).toBe('known');
  });

  it('without a preferred source: most chapters, then the first to answer', () => {
    const m = new SeriesMerger<L>(base);
    m.add({ sourceId: 'a', key: '1', title: 'Pale Monarch' });
    m.add({ sourceId: 'b', key: '2', title: 'Pale Monarch' });
    expect(m.list()[0]?.shown.sourceId).toBe('a');
    m.add({ sourceId: 'c', key: '3', title: 'Pale Monarch', chapters: 80 });
    expect(m.list()[0]?.shown.sourceId).toBe('c');
  });

  it('pinned (library) listings stay shown', () => {
    const m = new SeriesMerger<L>({ ...base, pin: (x) => x.sourceId === 'lib', preferred: () => true });
    m.add({ sourceId: 'lib', key: '1', title: 'Pale Monarch' });
    m.add({ sourceId: 'p', key: '2', title: 'Pale Monarch' });
    expect(m.list()[0]?.shown.sourceId).toBe('lib');
  });

  it('tiers order the first answers; after freeze new groups go to the end', () => {
    const m = new SeriesMerger<L>({ ...base, tier: (x) => (x.title.startsWith('Exact') ? 1 : 3) });
    m.add({ sourceId: 'a', key: '1', title: 'Other One Series' });
    m.add({ sourceId: 'a', key: '2', title: 'Exact Hit Series' });
    m.add({ sourceId: 'b', key: '3', title: 'Other Two Series' });
    expect(m.list().map((g) => g.key)).toEqual(['a:2', 'a:1', 'b:3']);
    m.freeze();
    m.add({ sourceId: 'c', key: '4', title: 'Exact Late Series' });
    expect(m.list().map((g) => g.key)).toEqual(['a:2', 'a:1', 'b:3', 'c:4']);
  });

  it('finds a typo’d title among many groups (word index)', () => {
    const m = new SeriesMerger<L>(base);
    for (let i = 0; i < 300; i++) m.add({ sourceId: 'a', key: String(i), title: `Filler Series Number ${i}` });
    m.add({ sourceId: 'a', key: 'g', title: 'Grimvale Knight' });
    expect(m.add({ sourceId: 'b', key: 'g', title: 'Grimvale Kinght' })).toBe('joined');
  });

  it('a borderline pair waits for the covers, then merges or stays apart', () => {
    const hashes = new Map<string, string | null>();
    const opts = { ...base, cover: (x: L) => x.cover, coverHash: (u: string) => hashes.get(u) };
    const m = new SeriesMerger<L>(opts);
    m.add({ sourceId: 'a', key: '1', title: 'Silent Archive Keeper', cover: 'c1' });
    expect(m.add({ sourceId: 'b', key: '2', title: 'Silent Archive Keeper Returns', cover: 'c2' })).toBe('pending');
    expect(m.pending().covers.sort()).toEqual(['c1', 'c2']);
    hashes.set('c1', 'ffff0000ffff0000');
    hashes.set('c2', 'ffff0000ffff0001');
    m.settle();
    expect(m.list()).toHaveLength(1);
    expect(m.list()[0]?.items).toHaveLength(2);

    const n = new SeriesMerger<L>(opts);
    n.add({ sourceId: 'a', key: '1', title: 'Silent Archive Keeper', cover: 'c1' });
    n.add({ sourceId: 'b', key: '2', title: 'Silent Archive Keeper Returns', cover: 'c3' });
    n.settle(true); // c3 unknown: decided now, apart
    expect(n.list()).toHaveLength(2);
    hashes.set('c4', null); // unreadable cover: no wait at all
    expect(n.add({ sourceId: 'c', key: '3', title: 'Silent Archive Keeper Returns', cover: 'c4' })).not.toBe('pending');
  });

  it('interleaves sources (preferred lists first) and dedupes across them', () => {
    const p: L[] = [{ sourceId: 'p', key: '1', title: 'Ashen Crown' }, { sourceId: 'p', key: '2', title: 'Pale Monarch' }];
    const o: L[] = [{ sourceId: 'o', key: '1', title: 'Ashen Crown (Official)' }, { sourceId: 'o', key: '2', title: 'Moon Gate Saga' }];
    const out = mergeSeriesInterleaved([p, o], base);
    expect(out.map((g) => g.shown.title)).toEqual(['Ashen Crown', 'Pale Monarch', 'Moon Gate Saga']);
    expect(out[0]?.items).toHaveLength(2);
    expect(mergeSeriesInterleaved([p, o], base, 2)).toHaveLength(2);
  });
});

describe('search helpers', () => {
  it('typo-tolerant library matches', () => {
    expect(queryMatches('lantern', 'The Lantern Keeper')).toBe(true);
    expect(queryMatches('lantren keeper', 'The Lantern Keeper')).toBe(true);
    expect(queryMatches('lant keep', 'The Lantern Keeper')).toBe(true);
    expect(queryMatches('ironvel', 'Ironveil Academy’s Hidden Mage')).toBe(true);
    expect(queryMatches('ironveil mage', 'Ironveil Academy’s Hidden Mage')).toBe(true);
    expect(queryMatches('frost', 'The Lantern Keeper')).toBe(false);
    expect(queryMatches('lantern 2', 'The Lantern Keeper 3')).toBe(false);
  });

  it('exact title hits: whole, main or alt title', () => {
    expect(exactTitleHit('foo bar', { title: 'Foo Bar: Infinite Quest' })).toBe(true);
    expect(exactTitleHit('wolha geomje', { title: 'Moonlit Blade Emperor', altTitles: ['Wolha Geomje'] })).toBe(true);
    expect(exactTitleHit('foo', { title: 'Foo Bar' })).toBe(false);
  });
});

describe('cover hash', () => {
  it('dHash bits and distance', () => {
    const grad = Array.from({ length: 72 }, (_, i) => 255 - (i % 9) * 20); // brighter on the left: all ones
    expect(dhashFromGray(grad)).toBe('ffffffffffffffff');
    const flat = new Array<number>(72).fill(100);
    expect(dhashFromGray(flat)).toBe('0000000000000000');
    expect(hamming('ffff', '0000')).toBe(16);
    expect(hamming('f0f0', 'f0f1')).toBe(1);
  });
});

describe('Preferred sources and recent searches', () => {
  it('default six, toggled by base id, kept in the Manhwa prefs', async () => {
    const { DEFAULT_PREFERRED, preferredSet, togglePreferred, baseSourceId } = await import('../src/ui/manga/preferred.ts');
    const { parsePrefs } = await import('../src/ui/manga/prefs.ts');
    expect(DEFAULT_PREFERRED).toEqual(['msite1', 'msite5', 'msite11', 'msite16', 'msite22', 'msite47']);
    expect(baseSourceId('msite5-manga')).toBe('msite5');
    expect(preferredSet(undefined).has('msite22')).toBe(true);
    const off = togglePreferred(undefined, 'msite5-manga', false);
    expect(off).not.toContain('msite5');
    expect(off).toHaveLength(5);
    expect(togglePreferred(off, 'msite30-manga', true)).toContain('msite30');
    expect(togglePreferred(['msite1'], 'msite1', true)).toEqual(['msite1']);
    expect(parsePrefs(null).preferred).toBeUndefined();
    expect(parsePrefs(JSON.stringify({ preferred: ['msite2', 3, ''] })).preferred).toEqual(['msite2']);
    expect(parsePrefs(JSON.stringify({ preferred: [] })).preferred).toEqual([]);
  });

  it('recent searches: newest first, repeats move up, capped', async () => {
    const { withRecent, RECENT_MAX } = await import('../src/ui/manga/recent-searches.ts');
    expect(withRecent(['lantern', 'ashen'], 'Ashen')).toEqual(['Ashen', 'lantern']);
    expect(withRecent([], '  two   words ')).toEqual(['two words']);
    expect(withRecent(['a'], '   ')).toEqual(['a']);
    expect(withRecent(Array.from({ length: 20 }, (_, i) => `q${i}`), 'new')).toHaveLength(RECENT_MAX);
  });
});
