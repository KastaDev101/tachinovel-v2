/**
 * Gallery list filters, UI side (pure helpers, unit-tested): the choices the filter sheet offers, their labels, the
 * per-source saved filters (localStorage) and the tile badges (length, quality).
 */
import type { MediaFilters, MediaFilterSupport, MediaSort, MediaWithin } from '../../core/media/contract.ts';

export const SORT_LABELS: Record<MediaSort, string> = {
  relevance: 'Best Match',
  newest: 'Newest',
  views: 'Most Viewed',
  rating: 'Top Rated',
  longest: 'Longest',
  shortest: 'Shortest',
  quality: 'Highest Quality',
  foryou: 'For You',
};

/** Length buckets: [label, minMinutes, maxMinutes]. */
export const LENGTHS: readonly (readonly [string, number | undefined, number | undefined])[] = [
  ['Any Length', undefined, undefined],
  ['Under 5 min', undefined, 5],
  ['5–20 min', 5, 20],
  ['20–40 min', 20, 40],
  ['40+ min', 40, undefined],
];

export const QUALITIES: readonly (readonly [string, number | undefined])[] = [
  ['Any Quality', undefined],
  ['HD', 720],
  ['Full HD', 1080],
  ['4K', 2160],
];

export const WITHIN_LABELS: readonly (readonly [string, MediaWithin | undefined])[] = [
  ['Any Time', undefined],
  ['Today', 'day'],
  ['This Week', 'week'],
  ['This Month', 'month'],
  ['This Year', 'year'],
];

/** Which sections the sheet shows: what the source filters on the site, plus length/quality when its posts carry them. */
export interface FilterSections {
  sorts: MediaSort[];
  length: boolean;
  quality: boolean;
  within: boolean;
  type: boolean;
}

/** `seen.taste`: 3+ likes, so the app's For You ranking (taste.ts) has something to rank by. */
export function sectionsFor(support: MediaFilterSupport | undefined, seen: { length: boolean; height: boolean; taste?: boolean }, searching: boolean): FilterSections {
  const sorts = (support?.sorts ?? []).filter((s) => searching || s !== 'relevance');
  return {
    // The app's own sorts work on any source whose lengths / qualities it knows; For You on any source once I liked a few.
    sorts: [
      ...sorts,
      ...(seen.length && !sorts.includes('longest') ? (['longest'] as MediaSort[]) : []),
      ...(seen.length ? (['shortest'] as MediaSort[]) : []),
      ...(support?.quality === true || seen.height ? (['quality'] as MediaSort[]) : []),
      ...(seen.taste === true ? (['foryou'] as MediaSort[]) : []),
    ],
    // Every source: the core learns lengths a list doesn't show from the post pages.
    length: true,
    quality: support?.quality === true || seen.height,
    within: support?.within === true,
    type: true,
  };
}

/** Number of filters that differ from "anything" (the button's badge). */
export function activeCount(f: MediaFilters): number {
  let n = 0;
  if (f.sort) n++;
  if (f.minMinutes !== undefined || f.maxMinutes !== undefined) n++;
  if (f.minHeight !== undefined) n++;
  if (f.within) n++;
  if (f.type && f.type !== 'all') n++;
  return n;
}

export function lengthLabel(f: MediaFilters): string | null {
  const hit = LENGTHS.find(([, lo, hi]) => lo === f.minMinutes && hi === f.maxMinutes);
  if (f.minMinutes === undefined && f.maxMinutes === undefined) return null;
  return hit ? hit[0] : `${f.minMinutes ?? 0}–${f.maxMinutes ?? '∞'} min`;
}

/** Short summary of the active filters ("HD · 20–40 min · Newest"), or '' when none. */
export function summary(f: MediaFilters): string {
  const parts: string[] = [];
  if (f.type === 'video') parts.push('Videos');
  if (f.type === 'photo') parts.push('Photos');
  if (f.type === 'both') parts.push('Videos + Photos');
  const q = QUALITIES.find(([, h]) => h !== undefined && h === f.minHeight);
  if (q) parts.push(q[0]);
  const len = lengthLabel(f);
  if (len) parts.push(len);
  const w = WITHIN_LABELS.find(([, v]) => v !== undefined && v === f.within);
  if (w) parts.push(w[0]);
  if (f.sort) parts.push(SORT_LABELS[f.sort]);
  return parts.join(' · ');
}

/** Drops filters the source can't apply and that its posts can't be checked against. */
export function fitTo(f: MediaFilters, s: FilterSections): MediaFilters {
  return {
    ...(f.sort && s.sorts.includes(f.sort) ? { sort: f.sort } : {}),
    ...(s.length && f.minMinutes !== undefined ? { minMinutes: f.minMinutes } : {}),
    ...(s.length && f.maxMinutes !== undefined ? { maxMinutes: f.maxMinutes } : {}),
    ...(s.quality && f.minHeight !== undefined ? { minHeight: f.minHeight } : {}),
    ...(s.within && f.within ? { within: f.within } : {}),
    ...(f.type && f.type !== 'all' ? { type: f.type } : {}),
  };
}

const KEY = 'tachinovel.v2.galleryFilters';

/** Saved filters per source ('*' = universal search). */
export function loadFilters(sourceId: string): MediaFilters {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, MediaFilters>;
    const f = all[sourceId];
    return f && typeof f === 'object' ? f : {};
  } catch {
    return {};
  }
}

export function saveFilters(sourceId: string, f: MediaFilters): void {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, MediaFilters>;
    if (activeCount(f) === 0) delete all[sourceId];
    else all[sourceId] = f;
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: filters still apply for this screen.
  }
}

/** "12:34" / "1:02:03". */
export function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/**
 * Tile badge for a video's resolution (owner 2026-12-11: every video tile shows it). `height` is the shorter side (a
 * 1080x1920 reel is "1080p"); MediaPost.height. 8K / 4K / 1440p / 1080p / 720p, below that the nearest common step.
 */
export function qualityLabel(height: number | undefined): string | null {
  if (height === undefined || !Number.isFinite(height) || height < 100) return null;
  if (height >= 4000) return '8K';
  if (height >= 2000) return '4K';
  if (height >= 1400) return '1440p';
  if (height >= 1000) return '1080p';
  if (height >= 700) return '720p';
  for (const step of [540, 480, 360, 240]) if (height >= step * 0.9) return `${step}p`;
  return '144p';
}

/**
 * The badge with the honesty check (core/media/truth.ts): "~720p" for a video proven to carry only that much detail
 * (`soft`: a "1440p" whose bitrate can't fill its pixels), else qualityLabel(height).
 */
export function qualityBadge(height: number | undefined, soft?: number): string | null {
  if (soft !== undefined && height !== undefined && soft < height) {
    const s = qualityLabel(soft);
    if (s && s !== qualityLabel(height)) return `~${s}`;
  }
  return qualityLabel(height);
}
