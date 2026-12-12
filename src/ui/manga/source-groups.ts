/**
 * The pure rules behind Settings › Manhwa › Sources and Browse (no DOM, unit-tested):
 * - which sources Browse, search and genres merge (on, and 18+ ones only with Show 18+ Titles on);
 * - the All · General · Romance · Manga · ERO · Candidates segments (ERO = 18+ sources; Romance / Manga = the source's
 *   `groups`; General = neither; 'mixed' sources only under All; Candidates = trial sources by `trialRank`);
 * - Browse's modes General · Romance · Manga · ERO (owner, 2026-12-10): which sources fill the discovery home and which
 *   ones search asks ('mixed' sources: General search only, never the General home or recommendations), with the
 *   owner's per-tab changes from Settings › Manhwa › Browse Tabs on top (2026-12-12);
 * - the candidate mark on a row;
 * - Migrate Series: one row per source the library has series from (removed and Tachimanga ones first).
 */
import type { MangaSource } from './types.ts';

/** Browse's modes (General by default). */
export type BrowseGroup = 'general' | 'romance' | 'manga' | 'ero';
export type SourceGroup = 'all' | BrowseGroup | 'candidates';
export const BROWSE_GROUPS: readonly BrowseGroup[] = ['general', 'romance', 'manga', 'ero'];
export const GROUP_LABEL: Record<SourceGroup, string> = { all: 'All', general: 'General', romance: 'Romance', manga: 'Manga', ero: 'ERO', candidates: 'Candidates' };
export type TrialVerdict = 'keep' | 'drop';

/** Installed, turned on, and 18+ sources only when `adult` (Show 18+ Titles) is on. */
export function visibleSources<T extends Pick<MangaSource, 'id' | 'nsfw'>>(list: readonly T[], disabled: ReadonlySet<string>, adult: boolean): T[] {
  return list.filter((s) => !disabled.has(s.id) && (adult || !s.nsfw));
}

/**
 * Settings › Manhwa › Browse Tabs (owner, 2026-12-12): the owner's changes to the default membership, per tab and by
 * source id (true = in the tab, false = out; a source not listed follows its default). Kept by the core
 * (src/core/browse-tabs.ts: synced, in backups); browse-tabs.ts holds the page's copy.
 */
export type TabOverrides = Partial<Record<BrowseGroup, Readonly<Record<string, boolean>>>>;
type Member = Pick<MangaSource, 'nsfw' | 'groups'> & { id?: string };

/**
 * A source's default membership, from the adapter: ERO = 18+; Romance / Manga = named in its `groups` (a source can be
 * in several); General = not 18+ and no group named. `search` (General search) also takes 'mixed' sources.
 */
export function inGroupByDefault(s: Pick<MangaSource, 'nsfw' | 'groups'>, group: BrowseGroup, search = false): boolean {
  const tags = s.groups ?? [];
  if (group === 'ero') return s.nsfw === true;
  if (group === 'general') return !s.nsfw && (tags.length === 0 || (search && tags.every((t) => t === 'mixed')));
  return tags.includes(group);
}

/**
 * Whether a source feeds a Browse tab: the owner's change for it in that tab (`overrides`, Settings › Manhwa › Browse
 * Tabs) when there is one, its default otherwise. A change applies to the tab's home, genres and search alike.
 */
export function inGroup(s: Member, group: BrowseGroup, search = false, overrides?: TabOverrides): boolean {
  const o = s.id === undefined ? undefined : overrides?.[group]?.[s.id];
  return o ?? inGroupByDefault(s, group, search);
}

/**
 * The Browse modes to offer (General always: it is the default and the empty-state home). ERO while an 18+ source is
 * shown (so only with Show 18+ Titles on); Romance / Manga while a shown source is in them by default or was added.
 * A tab whose sources were all turned off in Browse Tabs stays, so its empty state can say so and open its settings.
 */
export function browseGroups(shown: readonly Member[], overrides?: TabOverrides): BrowseGroup[] {
  return BROWSE_GROUPS.filter((g) => g === 'general' || (g === 'ero' ? shown.some((s) => s.nsfw === true) : shown.some((s) => inGroupByDefault(s, g) || inGroup(s, g, false, overrides))));
}

/** The mode in effect: a saved one with nothing to show (e.g. ERO with Show 18+ Titles off) falls back to General. */
export function effectiveGroup(saved: BrowseGroup, shown: readonly Member[], overrides?: TabOverrides): BrowseGroup {
  return browseGroups(shown, overrides).includes(saved) ? saved : 'general';
}

/** The sources a Browse mode uses: its discovery home and genres, or (`search`) its search. */
export function sourcesForBrowse<T extends Member>(shown: readonly T[], group: BrowseGroup, search = false, overrides?: TabOverrides): T[] {
  return shown.filter((s) => inGroup(s, group, search, overrides));
}

/** The source's default place, as a short label: "Romance", "ERO 18+ · Romance", "General", "Mixed" (search only). */
export function defaultBadge(s: Pick<MangaSource, 'nsfw' | 'groups'>): string {
  const tags = s.groups ?? [];
  const parts = [...(s.nsfw ? ['ERO 18+'] : []), ...(['romance', 'manga'] as const).filter((g) => tags.includes(g)).map((g) => GROUP_LABEL[g])];
  if (parts.length) return parts.join(' · ');
  return tags.length && tags.every((t) => t === 'mixed') ? 'Mixed' : 'General';
}

/** The Browse tabs a source feeds now (with the owner's changes), as a short label; '' when none. */
export function tabsBadge(s: Member, overrides?: TabOverrides): string {
  return BROWSE_GROUPS.filter((g) => inGroup(s, g, false, overrides))
    .map((g) => (g === 'ero' ? 'ERO 18+' : GROUP_LABEL[g]))
    .join(' · ');
}

/**
 * The sources a segment shows: ERO = 18+ sources, Romance / Manga = their groups, General = the rest ('mixed' ones
 * only under All), Candidates = trial sources by trialRank. Outside Candidates, dropped candidates (`verdicts`) go to
 * the end: they are off.
 */
export function sourcesInGroup(list: readonly MangaSource[], group: SourceGroup, verdicts: Readonly<Record<string, TrialVerdict>> = {}, overrides?: TabOverrides): MangaSource[] {
  if (group === 'candidates') return list.filter((s) => s.trial === true).sort((a, b) => (a.trialRank ?? Infinity) - (b.trialRank ?? Infinity) || a.name.localeCompare(b.name));
  const dropped = (s: MangaSource): number => (s.trial && verdicts[s.id] === 'drop' ? 1 : 0);
  return list.filter((s) => group === 'all' || inGroup(s, group, false, overrides)).sort((a, b) => dropped(a) - dropped(b));
}

/** The segments Settings › Manhwa › Sources offers: All and General always, the rest while a source is in them. */
export function settingsGroups(list: readonly MangaSource[], overrides?: TabOverrides): SourceGroup[] {
  const out: SourceGroup[] = ['all', 'general'];
  for (const g of ['romance', 'manga', 'ero'] as const) if (list.some((s) => inGroup(s, g, false, overrides))) out.push(g);
  if (list.some((s) => s.trial === true)) out.push('candidates');
  return out;
}

/**
 * The candidate mark on a source row: "Candidate" until decided; Keep clears it (the source is a normal one now; the
 * Candidates list still says "Kept"); "Dropped" stays.
 */
export function trialBadge(s: Pick<MangaSource, 'trial'>, v: TrialVerdict | undefined, inCandidates: boolean): string {
  if (!s.trial) return '';
  if (v === 'drop') return 'Dropped';
  if (v === 'keep') return inCandidates ? 'Kept' : '';
  return 'Candidate';
}

/** One row per source the library has series from, most series first: each opens Migrate All for it. */
export function migrateGroups(entries: readonly { sourceId: string }[], names: ReadonlyMap<string, string>): { id: string; name: string; count: number; gone: boolean }[] {
  const counts = new Map<string, number>();
  for (const e of entries) counts.set(e.sourceId, (counts.get(e.sourceId) ?? 0) + 1);
  return [...counts]
    .map(([id, count]) => ({ id, count, gone: !names.has(id), name: names.get(id) ?? (id.startsWith('tm-') ? `Tachimanga source (${id.slice(3)})` : `Removed source (${id})`) }))
    .sort((a, b) => Number(b.gone) - Number(a.gone) || b.count - a.count || a.name.localeCompare(b.name));
}
