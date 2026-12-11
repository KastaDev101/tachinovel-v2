/**
 * The pure rules behind Settings › Manhwa › Sources and Browse (no DOM, unit-tested):
 * - which sources Browse, search and genres merge (on, and 18+ ones only with Show 18+ Titles on);
 * - the All · General · ERO · Candidates segments (ERO = 18+ sources; Candidates = trial sources by `trialRank`);
 * - the candidate mark on a row.
 */
import type { MangaSource } from './types.ts';

export type SourceGroup = 'all' | 'general' | 'ero' | 'candidates';
export type TrialVerdict = 'keep' | 'drop';

/** Installed, turned on, and 18+ sources only when `adult` (Show 18+ Titles) is on. */
export function visibleSources<T extends Pick<MangaSource, 'id' | 'nsfw'>>(list: readonly T[], disabled: ReadonlySet<string>, adult: boolean): T[] {
  return list.filter((s) => !disabled.has(s.id) && (adult || !s.nsfw));
}

/**
 * The sources a segment shows: ERO = 18+ sources, General = the rest, Candidates = trial sources by trialRank. Outside
 * Candidates, dropped candidates (`verdicts`) go to the end: they are off.
 */
export function sourcesInGroup(list: readonly MangaSource[], group: SourceGroup, verdicts: Readonly<Record<string, TrialVerdict>> = {}): MangaSource[] {
  if (group === 'candidates') return list.filter((s) => s.trial === true).sort((a, b) => (a.trialRank ?? Infinity) - (b.trialRank ?? Infinity) || a.name.localeCompare(b.name));
  const dropped = (s: MangaSource): number => (verdicts[s.id] === 'drop' ? 1 : 0);
  return list.filter((s) => group === 'all' || (group === 'ero' ? s.nsfw === true : !s.nsfw)).sort((a, b) => dropped(a) - dropped(b));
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
