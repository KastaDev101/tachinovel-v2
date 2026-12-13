/**
 * ERO › Home's DOM-free half (ero-home.ts draws; tests/ero-home.test.ts proves): labels and counts, the newest-first
 * merge of every source's pages, the genre picks, and the Rounds engine that asks every source for its next page
 * (FANOUT at a time) and hands the merged grid out one round at a time.
 */
import { formatDuration } from '../media/media-filters.ts';
import { homeTypeMatch, isCosPost, type HomeType } from '../../core/media/home.ts';
import type { MediaGroupRef, MediaPage, MediaPost } from '../../core/media/contract.ts';
import type { GenreEntry, MediaSourceInfo } from '../media/media-ui.ts';

// ---------------------------------------------------------------------------------------------------------------
// Data shapes (core media.home / homeFeed / followNew)

export interface HomePost {
  id: string;
  title: string;
  cover?: string;
  hasVideo: boolean;
  durationSec?: number;
  height?: number;
  photoCount?: number;
  groups?: MediaGroupRef[];
}
export interface HomeWatch {
  sourceId: string;
  post: HomePost;
  at: number;
  position?: number;
  duration?: number;
}
export interface HomeFollow {
  sourceId: string;
  group: MediaGroupRef;
  cover?: string;
  at: number;
  seenAt: number;
}
export interface HomeFeedPage extends MediaPage<MediaPost> {
  fresh?: { count: number; more: boolean };
}

/** A merged-grid post and the source it came from. */
export interface Item {
  post: MediaPost;
  source: MediaSourceInfo;
  key: string;
  at: number | undefined;
}

/** Sources asked at once (same cap as Search All). */
export const FANOUT = 4;
/** After the first source answers a round of the merged grid, the others get this long before the batch shows. */
export const ROUND_GRACE_MS = 900;

// ---------------------------------------------------------------------------------------------------------------
// Labels, counts, merging

/** "6 min left", "40 s left"; no length known: "Resume at 3:12". */
export function timeLeft(position: number | undefined, duration: number | undefined): string {
  if (!position) return '';
  if (!duration || duration <= position) return `Resume at ${formatDuration(position)}`;
  const left = duration - position;
  return left < 60 ? `${Math.max(1, Math.round(left))} s left` : `${Math.round(left / 60)} min left`;
}

/** A source is out of ERO › Home's merged grid entirely (Settings › ERO › Home Feed: Videos and Photos both off). */
export function homeFeedOff(s: Pick<MediaSourceInfo, 'homeFeed'>): boolean {
  return !!s.homeFeed && !s.homeFeed.videos && !s.homeFeed.photos;
}

/**
 * The sources ERO › Home's merged grid asks behind a pill (its Watch card art and "N new" come from it): not those
 * switched out, and under Photos not those whose photo sets are switched out (under Videos a source with only Photos
 * on still adds its posts that have photos too). Which of their posts show is the core's (media.homeFeed grid:
 * home.ts homeKindShown).
 */
export function homeGridSources(list: readonly MediaSourceInfo[], type: HomeType = 'all'): MediaSourceInfo[] {
  return list.filter((s) => !homeFeedOff(s) && !(type === 'photo' && s.homeFeed && !s.homeFeed.photos));
}

/** "32 new" / "36+ new" / "Up to date"; null when the source dates nothing. */
export function newLabel(fresh: { count: number; more: boolean } | undefined | null): string | null {
  if (!fresh) return null;
  return fresh.count > 0 ? `${fresh.count}${fresh.more ? '+' : ''} new` : 'Up to date';
}

/** The subtitle: "2 sources · 86 new" (the clause only once a source reported dates). */
export function subtitleText(sourceCount: number, counts: readonly ({ count: number; more: boolean } | null | undefined)[]): string {
  const base = `${sourceCount} source${sourceCount === 1 ? '' : 's'}`;
  const known = counts.filter((c): c is { count: number; more: boolean } => !!c);
  if (!known.length) return base;
  const n = known.reduce((s, c) => s + c.count, 0);
  const more = known.some((c) => c.more && c.count > 0);
  return `${base} · ${n.toLocaleString('en-US')}${more ? '+' : ''} new`;
}

/** Merges answered pages newest first (posts without a date keep their source's order after the dated ones), once each. */
export function mergeNewest(pages: { source: MediaSourceInfo; items: MediaPost[] }[], seen: Set<string>): Item[] {
  const out: Item[] = [];
  const undated: Item[][] = [];
  for (const { source, items } of pages) {
    const mine: Item[] = [];
    for (const post of items) {
      const key = `${source.id}|${post.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const t = post.date ? Date.parse(post.date) : Number.NaN;
      const it: Item = { post, source, key, at: Number.isFinite(t) ? t : undefined };
      if (it.at === undefined) mine.push(it);
      else out.push(it);
    }
    undated.push(mine);
  }
  out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  // Undated posts interleave by source after the dated ones.
  for (let k = 0; undated.some((l) => k < l.length); k++) for (const l of undated) if (l[k]) out.push(l[k] as Item);
  return out;
}

/** The genres for the 2×2: most sources first, then most posts; Cosplay keeps only cosplay genres. */
export function pickGenres(all: readonly GenreEntry[], type: HomeType, n = 4): GenreEntry[] {
  if (n <= 0) return [];
  // Kept per list and pill: the merged list can hold 15,000 genres, and the Home asks again on every redraw.
  let byType = picked.get(all);
  if (!byType) picked.set(all, (byType = new Map<string, GenreEntry[]>()));
  const memo = byType.get(`${type}:${n}`);
  if (memo) return memo.slice();
  // Each genre's total once (not per comparison), then the best n kept as the list is walked (no full sort).
  const rows: { g: GenreEntry; n: number; t: number }[] = [];
  const before = (a: { g: GenreEntry; n: number; t: number }, b: { g: GenreEntry; n: number; t: number }): number => b.n - a.n || b.t - a.t || a.g.name.localeCompare(b.g.name);
  for (const g of all) {
    if (g.key.startsWith('cat:') || (type === 'cos' && !isCosPost({ title: g.name }))) continue;
    const row = { g, n: g.sources.length, t: g.sources.reduce((s, x) => s + (x.count ?? 0), 0) };
    if (rows.length === n && before(row, rows[n - 1] as (typeof rows)[number]) >= 0) continue;
    rows.push(row);
    rows.sort(before);
    if (rows.length > n) rows.pop();
  }
  const out = rows.map((r) => r.g);
  byType.set(`${type}:${n}`, out);
  return out.slice();
}
const picked = new WeakMap<readonly GenreEntry[], Map<string, GenreEntry[]>>();

/**
 * For You redraws only on a real change of the likes (2026-12-12): what a like event means for it, or null = skip.
 * `learned` (the app only learned more of the likes: checkLiked as the Watch feed swipes, a post page) never redraws;
 * a post's event with the same liked state and the same side of the 3-like line as the last one (the core's count
 * answer after a toggle) neither; an event for anything (`key` undefined: a restore, Reset) always does.
 */
export function likeRedrawSig(key: string | undefined, learned: boolean | undefined, ready: boolean, liked: boolean, last: string, now: number): string | null {
  if (learned) return null;
  const sig = key === undefined ? `*${now}` : `${ready}|${key}|${liked}`;
  return sig === last ? null : sig;
}

/** A genre's post count, only when every source with it says (and only under All: counts aren't per type). */
export function genreCount(g: GenreEntry, type: HomeType): number | undefined {
  if (type !== 'all' || !g.sources.length || g.sources.some((x) => x.count === undefined)) return undefined;
  return g.sources.reduce((s, x) => s + (x.count ?? 0), 0);
}

export function compactCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n / 1000)}k`;
}

export function shuffle<T>(list: T[]): T[] {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

export function limiter(n: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const queue: (() => void)[] = [];
  return <T>(task: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const go = (): void => {
        active++;
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            queue.shift()?.();
          });
      };
      if (active < n) go();
      else queue.push(go);
    });
}

// ---------------------------------------------------------------------------------------------------------------
// The merged list over every source, one round of pages at a time

/**
 * Asks every source (FANOUT at a time) for its next page of the pill's newest list; a round is handed out once the
 * first source answered and the others had ROUND_GRACE_MS more (a slow source's page joins the next round). A failing
 * source drops out (reported through onPage once); the list ends when every source has.
 */
/** One page of a source's list behind a pill (core media.homeFeed). */
export type FetchPage = (args: { sourceId: string; type: HomeType; page: number; lane: string }) => Promise<HomeFeedPage>;

export class Rounds {
  private pageOf = new Map<string, number>();
  private done = new Set<string>();
  private inflight = new Map<string, Promise<void>>();
  private arrived: { source: MediaSourceInfo; items: MediaPost[] }[] = [];
  private seen = new Set<string>();
  private run = limiter(FANOUT);
  private stopped = false;
  private all: Item[] = [];

  private readonly sources: MediaSourceInfo[];
  private readonly type: HomeType;
  private readonly lane: string;
  private readonly onPage: ((sourceId: string, page: number, res: HomeFeedPage | null, err?: unknown) => void) | undefined;
  private readonly fetchPage: FetchPage;
  private readonly graceMs: number;

  constructor(
    fetchPage: FetchPage,
    sources: MediaSourceInfo[],
    type: HomeType,
    lane: string,
    onPage?: (sourceId: string, page: number, res: HomeFeedPage | null, err?: unknown) => void,
    graceMs = ROUND_GRACE_MS,
  ) {
    this.fetchPage = fetchPage;
    this.sources = sources;
    this.type = type;
    this.lane = lane;
    this.onPage = onPage;
    this.graceMs = graceMs;
  }

  stop(): void {
    this.stopped = true;
  }

  private ask(s: MediaSourceInfo): void {
    if (this.done.has(s.id) || this.inflight.has(s.id) || this.stopped) return;
    const n = this.pageOf.get(s.id) ?? 1;
    const req = this.run(() => this.fetchPage({ sourceId: s.id, type: this.type, page: n, lane: `${this.lane}:${s.id}` }))
      .then((r) => {
        this.pageOf.set(s.id, n + 1);
        if (!r.hasNext) this.done.add(s.id);
        // The pill is checked again on this side against each post's own data (the core already did).
        this.arrived.push({ source: s, items: r.items.filter((x) => homeTypeMatch(x, this.type)) });
        this.onPage?.(s.id, n, r);
      })
      .catch((err: unknown) => {
        this.done.add(s.id);
        this.onPage?.(s.id, n, null, err);
      })
      .finally(() => {
        this.inflight.delete(s.id);
        this.notify?.();
      });
    this.inflight.set(s.id, req);
  }

  /** The round being gathered: an answer (even one asked for by an earlier round) lands here. */
  private notify: (() => void) | null = null;

  /**
   * The next round, merged newest first. `partial`: called with everything merged so far each time a source answers
   * (the first round draws as sources come in, and waits for all of them). `all`: every post handed out so far.
   */
  async next(partial?: (all: Item[]) => void): Promise<{ items: Item[]; all: Item[]; hasNext: boolean }> {
    const merged: Item[] = [];
    const take = (): void => {
      const got = this.arrived.splice(0);
      if (!got.length) return;
      merged.push(...mergeNewest(got, this.seen));
      // Dated posts newest first, undated ones after them in the order they came.
      merged.sort((a, b) => Number(a.at === undefined) - Number(b.at === undefined) || (b.at ?? 0) - (a.at ?? 0));
      if (partial) partial([...this.all, ...merged]);
    };
    this.notify = take;
    try {
      for (const s of this.sources) this.ask(s);
      take(); // answers that came in after the last round was handed out
      if (this.inflight.size && !merged.length) await Promise.race(this.inflight.values());
      const graceEnd = Date.now() + this.graceMs;
      while (this.inflight.size && !this.stopped) {
        const left = graceEnd - Date.now();
        if (!partial && left <= 0) break;
        await Promise.race([Promise.all(this.inflight.values()), ...(partial ? [] : [new Promise((r) => setTimeout(r, left))])]);
      }
      take();
    } finally {
      this.notify = null;
    }
    this.all.push(...merged);
    const hasNext = this.done.size < this.sources.length || this.inflight.size > 0 || this.arrived.length > 0;
    return { items: merged, all: [...this.all], hasNext };
  }
}
