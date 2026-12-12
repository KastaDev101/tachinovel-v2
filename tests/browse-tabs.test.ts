/**
 * Settings › Manhwa › Browse Tabs: the core's per-tab changes (src/core/browse-tabs.ts: by source id, synced, in
 * backups) and the rules Browse, search and genres apply with them (src/ui/manga/source-groups.ts). Made-up sources only.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import { BrowseTabs, cleanTabs, mergeTabs } from '../src/core/browse-tabs.ts';
import { browseGroups, defaultBadge, effectiveGroup, inGroup, settingsGroups, sourcesForBrowse, sourcesInGroup, tabsBadge, type BrowseGroup, type TabOverrides } from '../src/ui/manga/source-groups.ts';
import { cleanOverrides } from '../src/ui/manga/browse-tabs.ts';
import type { MangaSource } from '../src/ui/manga/types.ts';

function store(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  let t = 0;
  const mtimes = new Map<string, number>();
  return {
    files,
    root: '/mem',
    isSynced: true,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, text) => {
      files.set(p, text);
      mtimes.set(p, ++t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: (p) => mtimes.get(p) ?? 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const src = (id: string, extra: Partial<MangaSource> = {}): MangaSource => ({ id, name: id.toUpperCase(), lang: 'en', kind: 'js', listings: [], ...extra });

/** One of each kind: untagged (General), romance, manga, both, mixed (General search only), 18+ romance, 18+ untagged. */
const LIST: MangaSource[] = [
  src('gen-a'),
  src('rom-a', { groups: ['romance'] }),
  src('man-a', { groups: ['manga'] }),
  src('both-a', { groups: ['romance', 'manga'] }),
  src('mix-a', { groups: ['mixed'] }),
  src('ero-rom', { nsfw: true, groups: ['romance'] }),
  src('ero-a', { nsfw: true }),
];
const ids = (l: readonly MangaSource[]): string[] => l.map((s) => s.id);

describe('Browse Tabs in the core (manga/browse-tabs.json)', () => {
  it('sets, clears and resets per tab by source id; survives a new instance (restart, update, reinstall)', async () => {
    const s = store();
    const a = new BrowseTabs(s);
    expect(await a.get()).toEqual({});
    expect(await a.set({ tab: 'general', sourceId: 'rom-a', on: true })).toEqual({ general: { 'rom-a': true } });
    expect(await a.set({ tab: 'general', sourceId: 'gen-a', on: false })).toEqual({ general: { 'rom-a': true, 'gen-a': false } });
    expect(await a.set({ tab: 'romance', sourceId: 'rom-a', on: false })).toEqual({ general: { 'rom-a': true, 'gen-a': false }, romance: { 'rom-a': false } });
    // null = back to its default for that one source
    expect(await a.set({ tab: 'general', sourceId: 'gen-a', on: null })).toEqual({ general: { 'rom-a': true }, romance: { 'rom-a': false } });
    expect(JSON.parse(s.files.get('manga/browse-tabs.json') ?? '{}')).toEqual({ schemaVersion: 1, tabs: { general: { 'rom-a': true }, romance: { 'rom-a': false } } });
    // a new instance (next launch) reads the same
    expect(await new BrowseTabs(s).get()).toEqual({ general: { 'rom-a': true }, romance: { 'rom-a': false } });
    // reset: the whole tab back to its defaults, the others untouched
    expect(await a.set({ tab: 'romance', reset: true })).toEqual({ general: { 'rom-a': true } });
  });

  it('refuses bad arguments and never writes over a file it cannot read right now', async () => {
    const s = store();
    const a = new BrowseTabs(s);
    await expect(a.set({ tab: 'nope', sourceId: 'x', on: true })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(a.set({ tab: 'general', on: true })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    await expect(a.set({ tab: 'general', sourceId: 'x', on: 'yes' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    s.files.set('manga/browse-tabs.json', JSON.stringify({ schemaVersion: 1, tabs: { manga: { 'rom-a': true } } }));
    let offline = true;
    const flaky = { ...s, readText: (p: string) => (offline ? Promise.reject(new Error('iCloud download failed')) : s.readText(p)) };
    const b = new BrowseTabs(flaky);
    expect(await b.get()).toEqual({}); // defaults for now
    await expect(b.set({ tab: 'general', sourceId: 'x', on: false })).rejects.toMatchObject({ code: 'STORAGE', retryable: true });
    offline = false;
    expect(await b.set({ tab: 'general', sourceId: 'x', on: false })).toEqual({ manga: { 'rom-a': true }, general: { x: false } });
  });

  it('a change keeps what another device wrote meanwhile; damaged or foreign files read as all defaults', async () => {
    const s = store();
    const a = new BrowseTabs(s);
    await a.set({ tab: 'general', sourceId: 'rom-a', on: true });
    await s.writeText('manga/browse-tabs.json', JSON.stringify({ schemaVersion: 1, tabs: { general: { 'rom-a': true }, manga: { 'gen-a': true } } }));
    expect(await a.set({ tab: 'romance', sourceId: 'gen-a', on: true })).toEqual({ general: { 'rom-a': true }, manga: { 'gen-a': true }, romance: { 'gen-a': true } });
    s.files.set('x.json', '{broken');
    expect(await new BrowseTabs(s, 'x.json').get()).toEqual({});
    s.files.set('y.json', JSON.stringify({ schemaVersion: 2, tabs: { general: { a: true } } }));
    expect(await new BrowseTabs(s, 'y.json').get()).toEqual({});
    expect(cleanTabs({ general: { a: true, b: 'x', '': true }, other: { c: true }, ero: [] })).toEqual({ general: { a: true } });
    expect(cleanOverrides({ romance: { a: false, b: 1 }, bogus: { c: true } })).toEqual({ romance: { a: false } });
  });

  it('travels in backups: replace makes the backup the state, merge keeps this phone’s choice per source', async () => {
    const phone = { synced: store(), local: store() };
    await new BrowseTabs(phone.synced).set({ tab: 'general', sourceId: 'rom-a', on: true });
    await new BrowseTabs(phone.synced).set({ tab: 'manga', sourceId: 'man-a', on: false });
    const data = JSON.parse(JSON.stringify(await collectBackup(phone, { ero: false }))) as Awaited<ReturnType<typeof collectBackup>>;
    expect(data.manga?.['synced/manga/browse-tabs.json']).toEqual({ schemaVersion: 1, tabs: { general: { 'rom-a': true }, manga: { 'man-a': false } } });

    const fresh = { synced: store(), local: store() };
    await restoreBackup(fresh, data, 'replace');
    expect(await new BrowseTabs(fresh.synced).get()).toEqual({ general: { 'rom-a': true }, manga: { 'man-a': false } });

    const other = { synced: store(), local: store() };
    await new BrowseTabs(other.synced).set({ tab: 'general', sourceId: 'rom-a', on: false });
    await new BrowseTabs(other.synced).set({ tab: 'romance', sourceId: 'gen-a', on: true });
    await restoreBackup(other, data, 'merge');
    expect(await new BrowseTabs(other.synced).get()).toEqual({ general: { 'rom-a': false }, romance: { 'gen-a': true }, manga: { 'man-a': false } });
    expect(mergeTabs({ general: { a: true } }, { general: { a: false, b: true }, ero: { c: false } })).toEqual({ general: { a: true, b: true }, ero: { c: false } });
  });
});

describe('Browse Tabs rules (home, genres, search)', () => {
  it('no changes = today’s membership, checked per source against its own groups and 18+ flag', () => {
    const want: Record<BrowseGroup, string[]> = { general: ['gen-a'], romance: ['rom-a', 'both-a', 'ero-rom'], manga: ['man-a', 'both-a'], ero: ['ero-rom', 'ero-a'] };
    for (const tab of Object.keys(want) as BrowseGroup[]) {
      const got = sourcesForBrowse(LIST, tab, false, {});
      expect(ids(got), tab).toEqual(want[tab]);
      expect(ids(sourcesForBrowse(LIST, tab)), `${tab} without overrides`).toEqual(want[tab]);
    }
    // General search also asks the 'mixed' source
    expect(ids(sourcesForBrowse(LIST, 'general', true, {}))).toEqual(['gen-a', 'mix-a']);
  });

  it('a source added to a tab feeds its home, genres and search; one removed feeds none of them', () => {
    const o: TabOverrides = { general: { 'rom-a': true, 'gen-a': false, 'mix-a': false }, romance: { 'gen-a': true, 'both-a': false } };
    const home = sourcesForBrowse(LIST, 'general', false, o);
    const search = sourcesForBrowse(LIST, 'general', true, o);
    expect(ids(home)).toEqual(['rom-a']);
    expect(ids(search)).toEqual(['rom-a']); // mix-a taken out of General search too
    // every source the tab uses is one the owner put in, or one in it by default and not taken out
    for (const s of home) expect(o.general?.[s.id] ?? inGroup(s, 'general'), s.id).toBe(true);
    expect(ids(sourcesForBrowse(LIST, 'romance', false, o))).toEqual(['gen-a', 'rom-a', 'ero-rom']);
    // other tabs unchanged
    expect(ids(sourcesForBrowse(LIST, 'manga', false, o))).toEqual(['man-a', 'both-a']);
    // a series page's genre chip picks the first tab its source feeds now
    expect(['general', 'romance', 'manga', 'ero'].find((t) => inGroup(LIST[0] as MangaSource, t as BrowseGroup, false, o))).toBe('romance');
  });

  it('a tab with every source taken out stays offered (its empty state opens its settings); ERO only with an 18+ source shown', () => {
    const allOut: TabOverrides = { romance: { 'rom-a': false, 'both-a': false, 'ero-rom': false } };
    expect(browseGroups(LIST, allOut)).toEqual(['general', 'romance', 'manga', 'ero']);
    expect(sourcesForBrowse(LIST, 'romance', false, allOut)).toEqual([]);
    expect(effectiveGroup('romance', LIST, allOut)).toBe('romance');
    // Show 18+ Titles off: the shown list has no 18+ source, so no ERO tab even if a normal source was added to it
    const sfw = LIST.filter((s) => !s.nsfw);
    expect(browseGroups(sfw, { ero: { 'gen-a': true } })).toEqual(['general', 'romance', 'manga']);
    expect(effectiveGroup('ero', sfw, { ero: { 'gen-a': true } })).toBe('general');
    // a tab no source is in by default appears once one is added to it
    const genOnly = [src('gen-a'), src('gen-b')];
    expect(browseGroups(genOnly, {})).toEqual(['general']);
    expect(browseGroups(genOnly, { manga: { 'gen-b': true } })).toEqual(['general', 'manga']);
  });

  it('removed or unknown sources drop out; a new source follows its default', () => {
    const o: TabOverrides = { general: { 'gone-src': true, 'rom-a': true } };
    expect(ids(sourcesForBrowse(LIST, 'general', false, o))).toEqual(['gen-a', 'rom-a']);
    const withNew = [...LIST, src('new-rom', { groups: ['romance'] })];
    expect(ids(sourcesForBrowse(withNew, 'romance', false, o))).toEqual(['rom-a', 'both-a', 'ero-rom', 'new-rom']);
  });

  it('Settings › Manhwa › Sources segments and the badges follow the changes', () => {
    const o: TabOverrides = { manga: { 'gen-a': true } };
    expect(ids(sourcesInGroup(LIST, 'manga', {}, o))).toEqual(['gen-a', 'man-a', 'both-a']);
    expect(settingsGroups([src('gen-a')], o)).toEqual(['all', 'general', 'manga']);
    expect(defaultBadge(LIST[5] as MangaSource)).toBe('ERO 18+ · Romance');
    expect(defaultBadge(LIST[4] as MangaSource)).toBe('Mixed');
    expect(defaultBadge(LIST[0] as MangaSource)).toBe('General');
    expect(tabsBadge(LIST[0] as MangaSource, o)).toBe('General · Manga');
    expect(tabsBadge(LIST[4] as MangaSource, {})).toBe('');
  });
});
