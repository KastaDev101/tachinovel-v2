/**
 * ERO › Home (personal flavor): the pure rules behind its numbers and its type pills, kept apart from the service so
 * they are unit-tested against item data (src/core/media/service.ts uses them; tests/ero-home.test.ts proves them).
 *
 *  - Type pills: All · Videos · Photos · Cosplay. Videos = posts with a video, Photos = posts without one (the same
 *    split as every gallery list's chips, postPasses), Cosplay = posts whose own title or tags say cos / cosplay.
 *  - "New": posts dated after a marker (the source's or person's last visit). Only dated posts count; a source that
 *    dates none of its posts has no count at all (the UI then leaves the clause out instead of showing a 0).
 */
import type { MediaGroupRef, MediaPost } from './contract.ts';

export type HomeType = 'all' | 'video' | 'photo' | 'cos';
export const HOME_TYPES: readonly HomeType[] = ['all', 'video', 'photo', 'cos'];

export function homeTypeOf(v: unknown): HomeType {
  return HOME_TYPES.includes(v as HomeType) ? (v as HomeType) : 'all';
}

/** "cos", "cosplay", "cosplayer(s)", "cosplays" as a word (never inside another word: "cosmos", "costume" don't count). */
const COS = /(^|[^\p{L}\p{N}])cos(?:play(?:ers?|s)?)?(?![\p{L}\p{N}])/iu;

/** A cosplay post by its own data: its title, or one of its tags (genre/series/person names). */
export function isCosPost(p: { title?: string; groups?: Pick<MediaGroupRef, 'name'>[] }): boolean {
  if (p.title && COS.test(p.title)) return true;
  return (p.groups ?? []).some((g) => COS.test(g.name));
}

/**
 * Does a post belong under a pill, by its own data? Cosplay lists come from each site's "cos" search (which already
 * keeps only posts whose title or tags start with cos), and are checked here once more: a whole cos/cosplay word.
 */
export function homeTypeMatch(p: Pick<MediaPost, 'hasVideo' | 'title' | 'groups'>, type: HomeType): boolean {
  switch (type) {
    case 'all':
      return true;
    case 'video':
      return p.hasVideo;
    case 'photo':
      return !p.hasVideo;
    case 'cos':
      return isCosPost(p);
  }
}

/** The post's date as ms, or undefined when it has none (or an unreadable one). */
export function postTime(p: Pick<MediaPost, 'date'>): number | undefined {
  if (!p.date) return undefined;
  const t = Date.parse(p.date);
  return Number.isFinite(t) ? t : undefined;
}

export interface NewCount {
  /** Posts dated after `since`. */
  count: number;
  /** A post at or before `since` was seen: the count is complete (newest-first lists can stop reading). */
  reachedOld: boolean;
  /** At least one post had a date (no dates at all = no count). */
  dated: boolean;
}

/** Counts posts newer than `since` (ms) in one list page. */
export function countNew(items: readonly Pick<MediaPost, 'date'>[], since: number): NewCount {
  let count = 0;
  let reachedOld = false;
  let dated = false;
  for (const p of items) {
    const t = postTime(p);
    if (t === undefined) continue;
    dated = true;
    if (t > since) count++;
    else reachedOld = true;
  }
  return { count, reachedOld, dated };
}

/** Keys of the visit markers (media/seen.json). */
export function seenSourceKey(sourceId: string): string {
  return `s|${sourceId}`;
}
export function seenGroupKey(sourceId: string, g: Pick<MediaGroupRef, 'kind' | 'id'>): string {
  return `g|${sourceId}|${g.kind}|${g.id}`;
}

/** Start of the local day of `now` (for "New Today": posts dated since then). */
export function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
