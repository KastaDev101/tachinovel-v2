/**
 * Self-healing sources: when a moved series is surely the same one (pure, unit-tested in tests/heal.test.ts). The app
 * moves a series on its own only on a confident match; anything less becomes a "tap to choose" note.
 *
 * Confident = all of:
 *   - its chapter count is known on both sides and close (closeChapterCounts: a mirror lags a few, a reboot doesn't);
 *   - Migrate's own matcher (discover/series-match.ts sameSeries: titles, alt titles, sequel / season / generic-title
 *     guards, authors when both name one) says 'same';
 *   - no other series of the same source also passes (two candidates on one source = it can't tell which).
 * Of several sources that pass, the best title score wins, then the closer count.
 */
import { closeChapterCounts, sameSeries } from '../discover/series-match.ts';

export interface MatchFrom {
  title: string;
  author?: string | undefined;
  count?: number | undefined;
}

export interface MatchCandidate {
  sourceId: string;
  key: string;
  title: string;
  author?: string | undefined;
  cover?: string | undefined;
  count?: number | undefined;
}

export type MatchWhy = 'ok' | 'no-count' | 'none' | 'ambiguous';

export function confidentMatch<C extends MatchCandidate>(from: MatchFrom, candidates: readonly C[]): { match: C | null; why: MatchWhy } {
  if (!from.count || from.count <= 0) return { match: null, why: 'no-count' };
  const passing: { c: C; score: number }[] = [];
  for (const c of candidates) {
    if (!c.count || c.count <= 0 || !closeChapterCounts(from.count, c.count)) continue;
    const v = sameSeries({ title: from.title, author: from.author, chapters: from.count }, { title: c.title, author: c.author, chapters: c.count });
    if (v.verdict === 'same') passing.push({ c, score: v.score });
  }
  if (!passing.length) return { match: null, why: 'none' };
  const bySource = new Map<string, number>();
  for (const p of passing) bySource.set(p.c.sourceId, (bySource.get(p.c.sourceId) ?? 0) + 1);
  const clear = passing.filter((p) => bySource.get(p.c.sourceId) === 1);
  if (!clear.length) return { match: null, why: 'ambiguous' };
  const fromCount = from.count;
  clear.sort((a, b) => b.score - a.score || Math.abs((a.c.count ?? 0) - fromCount) - Math.abs((b.c.count ?? 0) - fromCount));
  return { match: (clear[0] as { c: C }).c, why: 'ok' };
}
