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

/**
 * Which kinds of a source's posts go into ERO › Home's merged grid (New Today / Earlier; Settings › ERO › Home Feed).
 * Both on = every post (the default), both off = the source is out of the grid. It stays everywhere else.
 */
export interface HomeKinds {
  videos: boolean;
  photos: boolean;
}
export const HOME_ALL: HomeKinds = { videos: true, photos: true };

/**
 * A stored or declared Home Feed value: { videos, photos } (a missing field = on), or a boolean (the first format, and
 * an adapter's homeFeed: false) for both. Anything else = undefined (not set).
 */
export function homeKindsOf(v: unknown): HomeKinds | undefined {
  if (typeof v === 'boolean') return { videos: v, photos: v };
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const o = v as { videos?: unknown; photos?: unknown };
  return { videos: o.videos !== false, photos: o.photos !== false };
}

/**
 * Is a post shown in the grid under these kinds, by its own data? The same split as the gallery chips (postPasses):
 * a video post = has a video and no photos, a photo set = no video, Both = a video and photos. A Both post shows when
 * either kind is on.
 */
export function homeKindShown(p: Pick<MediaPost, 'hasVideo' | 'photoCount'>, k: HomeKinds): boolean {
  if (!p.hasVideo) return k.photos;
  return k.videos || (k.photos && (p.photoCount ?? 0) > 0);
}

/**
 * The Home Feed choices of a prefs file (also backup merges): `home` { id: { videos, photos } }, or the first format's
 * homeOff / homeOn id lists (both off / both on; `home` wins for an id in both). At most 500 sources.
 */
export function homeChoices(raw: { home?: unknown; homeOff?: unknown; homeOn?: unknown } | null | undefined): Record<string, HomeKinds> {
  const out: Record<string, HomeKinds> = {};
  const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
  for (const id of ids(raw?.homeOn)) out[id] = { ...HOME_ALL };
  for (const id of ids(raw?.homeOff)) out[id] = { videos: false, photos: false };
  const h = raw?.home;
  if (h && typeof h === 'object' && !Array.isArray(h)) {
    for (const [id, v] of Object.entries(h as Record<string, unknown>)) {
      const k = homeKindsOf(v);
      if (id && k) out[id] = k;
    }
  }
  return Object.fromEntries(Object.entries(out).slice(0, 500));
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
