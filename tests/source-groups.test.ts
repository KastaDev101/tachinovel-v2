/**
 * Settings › Manhwa › Sources and Browse rules (src/ui/manga/source-groups.ts) and "Source removed" items
 * (src/ui/shell/source-removed.ts). Made-up sources only.
 */
import { describe, expect, it } from 'vitest';
import { sourceTags } from '../src/core/manga/js/host.ts';
import { parseBrowseGroup } from '../src/ui/manga/browse-group.ts';
import { browseGroups, effectiveGroup, inGroup, settingsGroups, sourcesForBrowse, sourcesInGroup, trialBadge, visibleSources } from '../src/ui/manga/source-groups.ts';
import { countNew } from '../src/ui/manga/updates-badge.ts';
import { goneItems, SOURCE_REMOVED } from '../src/ui/shell/source-removed.ts';
import type { MangaSource } from '../src/ui/manga/types.ts';

const src = (id: string, extra: Partial<MangaSource> = {}): MangaSource => ({ id, name: id.toUpperCase(), lang: 'en', kind: 'js', ...extra }) as MangaSource;

const LIST: MangaSource[] = [
  src('general-a'),
  src('adult-a', { nsfw: true }),
  src('cand-late', { trial: true, trialRank: 9 }),
  src('cand-first', { trial: true, trialRank: 1 }),
  src('cand-norank', { trial: true }),
  src('adult-b', { nsfw: true }),
];

describe('manga source groups', () => {
  it('Show 18+ Titles off hides adult sources from Browse, search and genres; off switches hide any source', () => {
    expect(visibleSources(LIST, new Set(), true).map((s) => s.id)).toEqual(LIST.map((s) => s.id));
    expect(visibleSources(LIST, new Set(), false).map((s) => s.id)).toEqual(['general-a', 'cand-late', 'cand-first', 'cand-norank']);
    // A dropped candidate is switched off: gone from Browse even with 18+ on; an undecided one shows normally.
    expect(visibleSources(LIST, new Set(['cand-late']), true).map((s) => s.id)).toEqual(['general-a', 'adult-a', 'cand-first', 'cand-norank', 'adult-b']);
  });

  it('segments: ERO = adult only, General = the rest, Candidates = trial sources by trialRank (no rank last)', () => {
    expect(sourcesInGroup(LIST, 'all')).toHaveLength(LIST.length);
    expect(sourcesInGroup(LIST, 'ero').map((s) => s.id)).toEqual(['adult-a', 'adult-b']);
    expect(sourcesInGroup(LIST, 'general').map((s) => s.id)).toEqual(['general-a', 'cand-late', 'cand-first', 'cand-norank']);
    expect(sourcesInGroup(LIST, 'candidates').map((s) => s.id)).toEqual(['cand-first', 'cand-late', 'cand-norank']);
  });

  it('dropped candidates sort after the rest outside Candidates (Kept stays in place)', () => {
    const v = { 'cand-late': 'drop', 'cand-first': 'keep' } as const;
    expect(sourcesInGroup(LIST, 'all', v).map((s) => s.id)).toEqual(['general-a', 'adult-a', 'cand-first', 'cand-norank', 'adult-b', 'cand-late']);
    expect(sourcesInGroup(LIST, 'general', v).map((s) => s.id)).toEqual(['general-a', 'cand-first', 'cand-norank', 'cand-late']);
    expect(sourcesInGroup(LIST, 'candidates', v).map((s) => s.id)).toEqual(['cand-first', 'cand-late', 'cand-norank']);
  });

  it('groups: Romance / Manga by tag (several allowed), General = untagged and not 18+, mixed only under All and in General search', () => {
    const G: MangaSource[] = [
      src('plain'),
      src('rom', { groups: ['romance'] }),
      src('man', { groups: ['manga'] }),
      src('both', { groups: ['romance', 'manga'] }),
      src('mixed', { groups: ['mixed'] }),
      src('adult-rom', { nsfw: true, groups: ['romance'] }),
    ];
    const ids = (l: readonly MangaSource[]): string[] => l.map((s) => s.id);
    expect(ids(sourcesInGroup(G, 'general'))).toEqual(['plain']);
    expect(ids(sourcesInGroup(G, 'romance'))).toEqual(['rom', 'both', 'adult-rom']);
    expect(ids(sourcesInGroup(G, 'manga'))).toEqual(['man', 'both']);
    expect(ids(sourcesInGroup(G, 'ero'))).toEqual(['adult-rom']);
    expect(ids(sourcesInGroup(G, 'all'))).toEqual(ids(G));
    // Browse: the General home skips mixed sources; General search takes them.
    expect(ids(sourcesForBrowse(G, 'general'))).toEqual(['plain']);
    expect(ids(sourcesForBrowse(G, 'general', true))).toEqual(['plain', 'mixed']);
    expect(ids(sourcesForBrowse(G, 'romance', true))).toEqual(['rom', 'both', 'adult-rom']);
    expect(inGroup({ groups: ['mixed', 'romance'] }, 'general', true)).toBe(false);
  });

  it('Browse modes: General always (the default), others while a shown source is in them; a saved mode with none falls back', () => {
    const shown = visibleSources([src('plain'), src('rom', { groups: ['romance'] }), src('adult', { nsfw: true })], new Set(), false);
    expect(browseGroups(shown)).toEqual(['general', 'romance']);
    expect(effectiveGroup('ero', shown)).toBe('general');
    expect(effectiveGroup('romance', shown)).toBe('romance');
    expect(browseGroups([])).toEqual(['general']);
    expect(parseBrowseGroup(null)).toBe('general');
    expect(parseBrowseGroup('manga')).toBe('manga');
    expect(parseBrowseGroup('all')).toBe('general');
  });

  it('Settings segments: All and General always, Romance / Manga / ERO while a source is in them, Candidates with a trial', () => {
    expect(settingsGroups([src('plain')])).toEqual(['all', 'general']);
    expect(settingsGroups(LIST)).toEqual(['all', 'general', 'ero', 'candidates']);
    expect(settingsGroups([src('m', { groups: ['manga'] }), src('r', { groups: ['romance'] })])).toEqual(['all', 'general', 'romance', 'manga']);
  });

  it('adapter groups: known names only, each once, in a fixed order', () => {
    expect(sourceTags(['manga', 'romance', 'manga', 'bogus', 3])).toEqual(['romance', 'manga']);
    expect(sourceTags(['mixed'])).toEqual(['mixed']);
    expect(sourceTags('romance')).toEqual([]);
    expect(sourceTags(undefined)).toEqual([]);
  });

  it('candidate mark: Candidate until decided; Keep clears it (Kept only in the Candidates list); Drop stays', () => {
    const c = { trial: true };
    expect(trialBadge(c, undefined, false)).toBe('Candidate');
    expect(trialBadge(c, 'keep', false)).toBe('');
    expect(trialBadge(c, 'keep', true)).toBe('Kept');
    expect(trialBadge(c, 'drop', false)).toBe('Dropped');
    expect(trialBadge({}, 'drop', true)).toBe('');
  });
});

describe('Source removed', () => {
  it('lists items whose source is not installed; none before the source list loads', () => {
    const items = [
      { sourceId: 'here', key: 'a' },
      { sourceId: 'parked', key: 'b' },
    ];
    expect(goneItems(items, new Set(['here'])).map((x) => x.key)).toEqual(['b']);
    expect(goneItems(items, null)).toEqual([]);
    expect(SOURCE_REMOVED).toBe('Source removed');
  });
});

describe('manhwa Updates badge', () => {
  it('counts only unread updates found after Updates was last opened', () => {
    const list = [
      { foundAt: 5, read: false },
      { foundAt: 10, read: false },
      { foundAt: 12, read: true },
      { foundAt: 20 },
    ];
    expect(countNew(list, 0)).toBe(3);
    // Opening Updates at 10 clears what was there; only the later unread one counts.
    expect(countNew(list, 10)).toBe(1);
    expect(countNew(list, 20)).toBe(0);
  });
});
