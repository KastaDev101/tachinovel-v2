/**
 * Browse › Galleries, core side (personal flavor only): installed media sources, their adapters (lazy media-host bundle),
 * follows, recently viewed and video resume points, and the `media.*` bridge methods (core.ts V2Methods).
 *
 * Files:
 *   local  media/sources/index.json   [{ id, name, site, version, icon, groupLabels, file, addedAt }]
 *   local  media/sources/<id>.js      the adapter file as added (device only, never synced or bundled)
 *   local  media/state.json           v2: follows (device only: never synced to iCloud; an older
 *                                     synced copy is moved here once and removed from iCloud). A v1 file (everything
 *                                     in one) is split once into the files below; the original is kept as
 *                                     media/state.v1.bak.json.
 *   local  media/saved.json, downloads.json, history.json, progress.json (video positions, written batched),
 *          account-synced.json        the other parts of the state, one file each (a change writes only its part)
 *   local  media/covers.json          group → cover URL cache (the newest post's cover; LRU, MAX_COVERS; batched)
 *   local  media/seen.json            ERO Home's visit marks: when each source / followed person was last opened (posts
 *                                     dated after it count as "new"; home.ts)
 *   local  media/adapter-store/<key>  an adapter's own small values (ctx.storage: rate budgets, response caches;
 *                                     LRU-capped at MAX_ADAPTER_KEYS keys / MAX_ADAPTER_STORE_CHARS)
 */
import type { FileStore, LogLevel } from '@v1/shared/contracts/platform.ts';
import type { GroupKind, MediaAdapter, MediaFilterSupport, MediaFilters, MediaGroupRef, MediaPage, MediaPost, MediaPostDetail, MediaSort, MediaStream, MediaWithin, PostFilter } from './contract.ts';
import { probeFacts, probeLength } from './probe.ts';
import { applyTruth, fileBitrate, MAX_TRUTHS, mergeTruth, readVariants, TRUTH_FILE, TRUTH_HOWS, type Truth, type TruthHow, truthOf, truthsFrom, truthsJson } from './truth.ts';
import { mediaUrl } from './blocklist.ts';
import { type ChallengeGate, RATE_DEFAULTS, RateGroup, type RateMemory } from './rate.ts';
import { siteBudget } from '../download-plan.ts';
import type { HttpCache } from '../net/http-cache.ts';
import { background, memoize, unmemo, type Memoized, type MemoNet, type MemoSpec } from '../net/memo.ts';
import { ResultCache } from '../net/result-cache.ts';
import { keepUntil, STREAM_KEEP_MAX_MS } from './stream-life.ts';
import { bundledIdMatches, installBundled, readRetired } from '../bundled-install.ts';
import { iconsReply, markBundledIcon, readBundledIcons, type BundledIconMap } from '../bundled-icons.ts';
import { APP_ONLY_SORTS, APP_SORTS, DEFAULT_KINDS, GROUP_KINDS, MEDIA_SORTS, MEDIA_WITHIN, type MediaSortEntry } from './contract.ts';
import type { MediaHttpResponse } from './contract.ts';
import { isAiMade, isAiTag } from './ai-filter.ts';
import { EXCLUDE_RULES_VERSION, excludeRules, hasExcludedGenre, isExcludedGenre } from './genre-exclude.ts';
import { countNew, HOME_ALL, homeChoices, type HomeKinds, homeKindShown, homeKindsOf, type HomeType, homeTypeMatch, homeTypeOf, seenGroupKey, seenSourceKey } from './home.ts';
import { buildBase, type FeatureCtx, featuresOfCached, hiddenKeyOf, keepPost, type LikeEntry, leanOrder, modelAt, postKeyOf, scoreFeatures, type SignalKind, type TasteBase, type TasteModel, TasteStore, type TastePost, whyText } from './taste.ts';

export interface MediaSourceInfo {
  id: string;
  name: string;
  site: string;
  version: string;
  /** The source's own https icon URL (a packed picture comes once from media.icons, see bundledIcon). */
  icon?: string;
  /** A picture is packed into the app file: the page gets it once from media.icons (bundled-icons.ts). */
  bundledIcon?: true;
  groupLabels: Record<GroupKind, string>;
  /** The group kinds it lists, in tab order. */
  kinds: GroupKind[];
  /** Set when its images only load with these headers: the UI loads them through media.image. */
  imageHeaders?: Record<string, string>;
  /** Filters it applies on the site (the filter sheet shows these). */
  filters?: MediaFilterSupport;
  /** The site needs the user's own account (Sign In in the source menu). */
  signIn?: { url: string; cookie: string };
  /** The latest tab's name when it isn't Latest (e.g. Following). */
  latestLabel?: string;
  /** More post tabs (media.feed), in order. */
  feeds?: { id: string; name: string }[];
  /** Posts can be bookmarked on the user's own site account too (media.accountBookmark). */
  accountSave?: boolean;
  /** Live: the sign-in cookie is present (sources() only). */
  signedIn?: boolean;
  /**
   * The kinds of its posts in ERO › Home's merged grid when not every post (sources() only: the user's choice, else
   * the adapter's default). Absent = videos and photos.
   */
  homeFeed?: HomeKinds;
  addedAt: number;
}

/** One genre across every source that has it (matched by genreKey). */
export interface GenreEntry {
  key: string;
  /** The name most of its sources use (by post count). */
  name: string;
  /** Other names merged into it (spellings, plurals, the user's own merges). */
  aka?: string[];
  sources: { sourceId: string; group: MediaGroupRef; count?: number }[];
  /** A category (umbrella tag): one line about it, and the genres it holds. */
  description?: string;
  /** Full copies of the category's genres (left out when media.genres is asked `compact`). */
  members?: GenreEntry[];
  /** The category's genres by key (always on categories): resolve them against `genres`. */
  memberKeys?: string[];
}

export interface GenresResult {
  genres: GenreEntry[];
  categories: GenreEntry[];
  sources: string[];
  failed: string[];
  /** Changes whenever the merged list would; hand it back as `since` to skip an unchanged list. */
  version: string;
  /** `since` matched: nothing changed, the lists are empty (keep the copy you have). */
  unchanged?: true;
}

/** A short, stable fingerprint of a string (FNV-1a, 32 bit, plus its length). */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}-${s.length.toString(36)}`;
}

/** Site filler words that don't change what a genre is ("Asian Videos" = "Asian"). */
const GENRE_FILLER = new Set(['and', 'the', 'of', 'porn', 'xxx', 'video', 'videos', 'vids', 'clips', 'movies', 'tube', 'gallery', 'galleries', 'pics', 'photos', 'images', 'free']);

function singular(w: string): string {
  if (w.length <= 3 || /(ss|us|is|ous)$/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/** genreKey answers (the same tag names come back on every list page, genre list and For You pass; slow without a JIT). */
const genreKeys = new Map<string, string>();

/**
 * Genre names that mean the same thing compare equal: case, accents, punctuation, "&"/"and", filler words
 * ("videos", "porn"), plurals and word order are ignored ("Asian-Videos" = "asian video" = "Video Asian").
 */
export function genreKey(name: string): string {
  let k = genreKeys.get(name);
  if (k === undefined) {
    k = genreKeyOf(name);
    if (genreKeys.size >= 50_000) genreKeys.clear();
    genreKeys.set(name, k);
  }
  return k;
}

function genreKeyOf(name: string): string {
  const words = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const kept = words.filter((w) => !GENRE_FILLER.has(w));
  const use = (kept.length > 0 ? kept : words).map(singular);
  return [...new Set(use)].sort().join('');
}

/** A genre key after the user's merges (followed up to a few hops; a loop stops where it started). */
export function mergedKey(key: string, aliases: Record<string, string>): string {
  let k = key;
  for (let i = 0; i < 5; i++) {
    const next = aliases[k];
    if (!next || next === key) break;
    k = next;
  }
  return k;
}

const GENRE_TTL_MS = 24 * 3600_000;
const GENRE_MAX_PAGES = 15;
const GENRES = 'media/genres.json';
/** The user's genre merges: { fromKey: intoKey }. */
const GENRE_ALIASES = 'media/genre-aliases.json';
/** Fingerprint of the sources baked into the app file, last installed. */
const BUNDLED = 'media/bundled.json';
/** Video lengths learned from post pages (sources whose lists don't show them), for the length filter. */
const DURATIONS = 'media/durations.json';
/** Video resolutions (shorter side) learned from post pages or read from the video, for the tile badge. */
const HEIGHTS = 'media/heights2.json';
/**
 * The first cut (12-11) kept some adapters' raw heights (a vertical 1080x1920 clip as 1920, labels above what plays):
 * dropped once, with the saved posts' copies; they fill in again as tiles come on screen.
 */
const OLD_HEIGHTS = 'media/heights.json';
/** Photo counts of video posts, read from their post pages (decides Videos vs Both). */
const PHOTO_COUNTS = 'media/photo-counts.json';
/** Gallery settings (media/prefs.json). */
const PREFS = 'media/prefs.json';
export interface MediaPrefs {
  /** Hide posts made by AI (ai-filter.ts). On by default. */
  hideAi: boolean;
  /** Sharpen 720p-and-below videos in the full-screen player (iOS 26+). On by default. */
  upscale: boolean;
  /** When a video in the swipe feed ends: play it again, or move on to the next one. */
  /** When a reel ends: replay it, go to the next one, or jump to a random one not watched yet. */
  feedEnd: 'loop' | 'next' | 'shuffle';
  /** Lists and searches with no sort picked: most viewed first (default), or the site's own order. */
  searchOrder: 'popular' | 'match';
  /**
   * Which version of a streamed (HLS) video the players start on: 'wifi' = the top one on Wi-Fi, the player's own pick
   * on cellular / Low Data Mode (default); 'always' = the top one everywhere; 'auto' = the player's own pick (it starts
   * low and climbs, and sizes to the box on screen). A top version that keeps stalling falls back to auto by itself.
   */
  videoQuality: 'wifi' | 'always' | 'auto';
  /**
   * Settings › ERO › Save Videos at 60 fps (fps60.ts): a downloaded video measured at 31 fps or less gets a 60 fps
   * version: the site's own higher-frame-rate copy when it has one (downloaded again, swapped in only once it measures
   * right), else a copy made on this iPhone while it charges. On by default.
   */
  saveAt60: boolean;
  /**
   * Settings › ERO › Upgrade Saved Videos to 60 fps Automatically (fps60-auto.ts): while the app is open and idle on
   * Wi-Fi, saved videos under 60 fps are rechecked one at a time and replaced by the site's own 60 fps copy when it
   * has one. On by default.
   */
  autoUpgrade60: boolean;
  /** People/series I never want to see (by source + id) and genres (by name, every source). */
  hidden: HiddenEntry[];
  /**
   * Settings › ERO › Home Feed, by source id: which kinds of its posts go into ERO › Home's merged grid (New Today /
   * Earlier, its Watch card art and "N new"). A source without an entry follows its adapter (every post unless it
   * declares homeFeed). Kept by id, so an update or a reinstall keeps it; a source left out stays everywhere else.
   * The first format (homeOff / homeOn id lists, 2026-12-11) reads as both off / both on.
   */
  home: Record<string, HomeKinds>;
}

/** What clearEnhanceState found and cleared (the offline Enhance feature was removed, owner decision 2026-12-10). */
export interface EnhanceCleanup {
  /** Jobs that were still waiting in the old enhance queue. */
  jobs: number;
  /** Downloaded files that carried an "enhanced" / "fps kept" mark. */
  marks: number;
  /** The old Enhance To / Smoothness settings were stored. */
  prefs: boolean;
}

export interface HiddenEntry {
  kind: GroupKind;
  name: string;
  /** People and series are per source; a genre is hidden everywhere by its name. */
  sourceId?: string;
  id?: string;
}

const hideKey = (name: string): string => name.trim().toLowerCase();
/** Learned lengths and photo counts kept (each), least recently used dropped first. */
const MAX_DURATIONS = 50_000;
/** Post pages read per list page to learn lengths (3 at a time) while a length filter is on. */
const DURATION_LOOKUPS = 24;
const LENGTHS_PER_CALL = 12;
/** ctx.storage files (one per key) and the key format (host.ts checks it too). */
const ADAPTER_STORE = 'media/adapter-store';
const ADAPTER_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Account bookmark sync: pages read on the first run / later runs, and pages in a row with nothing new before it stops. */
const SYNC_FIRST_PAGES = 25;
const SYNC_PAGES = 8;
const SYNC_FIRST_EMPTY_STOP = 2;

/** How many post pages the app may open per list page for this adapter (its lookupBudget, else the default). */
/**
 * Learned per-post numbers (lengths, photo counts) on disk, compact and in recency order:
 * { v: 2, s: [sourceId…], e: [[sourceIndex, postId, n]…] }. The first format ({ "source|post": n }) still reads.
 */
export function factsFrom(raw: unknown): Map<string, number> {
  const m = new Map<string, number>();
  if (!raw || typeof raw !== 'object') return m;
  const o = raw as { v?: unknown; s?: unknown; e?: unknown };
  if (o.v === 2 && Array.isArray(o.s) && Array.isArray(o.e)) {
    const src = o.s as unknown[];
    for (const row of o.e as unknown[]) {
      if (!Array.isArray(row)) continue;
      const [si, id, n] = row as [unknown, unknown, unknown];
      const sid = typeof si === 'number' ? src[si] : undefined;
      if (typeof sid === 'string' && typeof id === 'string' && typeof n === 'number' && Number.isFinite(n)) m.set(`${sid}|${id}`, n);
    }
    return m;
  }
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) m.set(k, v);
  return m;
}

export function factsJson(m: Map<string, number>): string {
  const src: string[] = [];
  const at = new Map<string, number>();
  const e: [number, string, number][] = [];
  for (const [k, n] of m) {
    const cut = k.indexOf('|');
    if (cut < 0) continue;
    const sid = k.slice(0, cut);
    let si = at.get(sid);
    if (si === undefined) {
      si = src.length;
      src.push(sid);
      at.set(sid, si);
    }
    e.push([si, k.slice(cut + 1), n]);
  }
  return JSON.stringify({ v: 2, s: src, e });
}

export function lookupBudgetOf(a: Pick<MediaAdapter, 'lookupBudget'>, fallback: number): number {
  const b = a.lookupBudget;
  return typeof b === 'number' && Number.isFinite(b) && b >= 0 ? Math.min(fallback, Math.floor(b)) : fallback;
}
/** ~15 MB images at most (base64). */
const MAX_IMAGE_BASE64 = 20_000_000;

interface IndexEntry extends MediaSourceInfo {
  file: string;
  /** The adapter's homeFeed when not every post (homeFeed: false = out of ERO › Home's grid until the user turns it on). */
  homeFeedDefault?: HomeKinds;
}

export interface FollowEntry {
  sourceId: string;
  group: MediaGroupRef;
  cover?: string;
  at: number;
}

export interface HistoryEntry {
  sourceId: string;
  /** groups: the post's people/genres (ERO Home's hide rules and Cosplay pill apply to Continue Watching too). */
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo' | 'durationSec' | 'height' | 'photoCount' | 'groups'>;
  at: number;
  /** Seconds into the post's first video (resume), and its length. */
  position?: number;
  duration?: number;
}

export interface MediaState {
  schemaVersion: 1 | 2;
  follows: FollowEntry[];
  history: HistoryEntry[];
  /** My Saved list (newest first), across every source; on this device only, like follows and history. */
  saved?: SavedEntry[];
  /** Posts downloaded into the app (files in the app's own storage, never Photos/Files; native side). */
  downloads?: DownloadEntry[];
  /** Per source: post ids already copied from the user's account bookmarks into Saved (never copied twice, so a
   *  post removed from Saved stays removed). */
  accountSynced?: Record<string, string[]>;
  /** ERO Home's visit marks (home.ts seenSourceKey / seenGroupKey → ms): "new" = dated after the mark. */
  seen?: Record<string, number>;
}

/** ERO Home: Continue Watching across every source (a history entry with its resume point). */
export type HomeWatch = HistoryEntry;
/** ERO Home: a followed person/series/genre and when it was last opened ("new" counts posts dated after seenAt). */
export type HomeFollow = FollowEntry & { seenAt: number };
/** One page of a source's newest list for ERO Home, with its "new since the last visit" count on page 1. */
export interface HomeFeedPage extends MediaListPage {
  /** Page 1 only, and only when the source dates its posts: posts newer than the mark (more = at least that many). */
  fresh?: { count: number; more: boolean };
}
/** Pages read for a "new" count at most (a source whose 3 pages are all new shows "36+ new"). */
export const HOME_COUNT_PAGES = 3;
/** ERO Home's list pages are kept this long (a tab switch or a pill change back doesn't ask the site again). */
export const HOME_TTL_MS = 3 * 60_000;
/**
 * ...and kept on the device (net/result-cache.ts, Settings › Storage › Cache): a launch shows the last copy at once,
 * up to this old, while the site is read again underneath (net.refreshed tells Home when it changed). Raw pages only:
 * hide rules, Hide AI-made, genre excludes and the pill are applied to each answer as it is given.
 */
export const HOME_STALE_MS = 2 * 86_400_000;
const HOME_MEMO = { freshMs: HOME_TTL_MS, staleMs: HOME_STALE_MS };
const HOME_CACHE_MAX = 160;
/** Resume rule (ui media-time.ts resumeAt): at least 5 s in, not in the last 15 s or 98 %. */
function resumable(position: number | undefined, duration: number | undefined): boolean {
  if (!position || position < 5) return false;
  return !(duration && (position > duration - 15 || position / duration > 0.98));
}

/** A downloaded file. width/height/fps: the video as saved (read from the file, for the Downloads quality pill). */
export interface DownloadFile {
  name: string;
  kind: 'photo' | 'video';
  bytes: number;
  width?: number;
  height?: number;
  fps?: number;
  /** Its 60 fps was made on this iPhone (fps60.ts convert), not the site's own: the stream's facts never learn it. */
  made60?: boolean;
}

export interface DownloadEntry {
  sourceId: string;
  post: SavedEntry['post'];
  at: number;
  /** Folder id under the app's downloads folder and its files (names only: the app's folder path can change). */
  id: string;
  files: DownloadFile[];
}

export interface SavedEntry {
  sourceId: string;
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo' | 'durationSec' | 'height' | 'photoCount'>;
  at: number;
}

export const MAX_SAVED = 5000;
/** Marker: downloads made before "a download is also in Saved" were copied into Saved (once). */
export const DL_SAVED_MARK = 'media/dl-saved.json';

export const MAX_HISTORY = 300;
const INDEX = 'media/sources/index.json';
const STATE = 'media/state.json';
const COVERS = 'media/covers.json';
const MAX_ADAPTER_BYTES = 512 * 1024;

export interface MediaHostLib {
  createMediaAdapter(
    code: string,
    deps: {
      get(url: string, headers: Record<string, string>, body?: string): Promise<MediaHttpResponse>;
      log(level: LogLevel, message: string): void;
      sha256Hex?(text: string): string;
      cookie?(url: string, name: string): string;
      storage?: { get(key: string): Promise<string | null>; set(key: string, value: string | null): Promise<void> };
      sleep?(ms: number): Promise<void>;
      maxConcurrent?: number;
    },
    label?: string,
  ): MediaAdapter;
}

export interface MediaServiceDeps {
  /** The shared response cache and the per-host learned pacing (net/): every adapter GET goes through them. */
  net?: { cache?: HttpCache; memory?: RateMemory; gate?: ChallengeGate } & MemoNet;
  local: FileStore;
  synced: FileStore;
  loadLib(): Promise<MediaHostLib>;
  get(url: string, headers: Record<string, string>, body?: string): Promise<MediaHttpResponse>;
  /** Binary GET (images for sources with imageHeaders). */
  getBytes(url: string, headers: Record<string, string>): Promise<{ status: number; headers: Record<string, string>; base64: string }>;
  /** Native file picker → absolute path of the picked copy, or null. */
  pickFile(types: string[]): Promise<string | null>;
  readAbsolute(abs: string): string | null;
  confirm(title: string, message: string, action: string): Promise<boolean>;
  log(level: LogLevel, message: string): void;
  now(): number;
  /** SHA-256 hex of UTF-8 text (native CryptoKit). */
  sha256Hex?(text: string): string;
  /** A cookie of an https URL's site ('' when none). */
  cookie?(url: string, name: string): string;
  /** A file baked into this app file under public/media-sources/ (relative to it), or null. */
  readBundled?(rel: string): string | null;
  /** A timer for adapters (ctx.sleep: waiting out a site's rate-limit window). */
  sleep?(ms: number): Promise<void>;
  /**
   * A cancellable timer for the service itself (adapter call timeouts, the lookup time budget, batched state writes).
   * Missing (old hosts, some tests): no timeouts, no lookup time budget, and batched writes wait for flush().
   */
  timer?: { set(ms: number, cb: () => void): number; clear(id: number): void };
  /** Overrides for tests: adapter call timeout, lookup time budget per page, progress write interval (ms). */
  limits?: Partial<MediaLimits>;
}

export interface MediaLimits {
  /** Every adapter call (lists, posts, videos, bookmarks) fails with a retryable TIMEOUT after this. */
  callMs: number;
  /** Post-page lookups for "Both" and length filters stop starting new reads after this, per list page. */
  lookupMs: number;
  /** Video positions are written at most this often (and on flush / background). */
  progressMs: number;
  /** Other batched writes (group covers, learned lengths) wait this long. */
  batchMs: number;
  /** App sort: the initial gather before the first answer (and each media.more) is at most this many pages, posts, ms. */
  listPages: number;
  listPosts: number;
  listMs: number;
  /** App sort: pages read in the background after the first answer (more when the reader nears the end). */
  listMaxPages: number;
  /** Reading ends after this many posts in a row that were already read (the site repeating itself). */
  listRepeat: number;
}

/**
 * A post list page as the core answers it. `pending`: posts whose check (photos for "Both", length for a length filter)
 * didn't finish within the page's time budget; they are not in `items`. The UI may ask media.photoCounts /
 * media.lengths for them and add those that pass (older UIs ignore the field: those posts simply don't show).
 */
export interface MediaListPage extends MediaPage<MediaPost> {
  pending?: MediaPost[];
}

interface LookupCtl {
  /** Out of time, or a newer request in the same lane. */
  over(): boolean;
  /** Waits for `p`, or until the time budget ends. */
  wait(p: Promise<unknown>): Promise<void>;
  end(): void;
  ended: boolean;
}

export const DEFAULT_LIMITS: MediaLimits = { callMs: 20_000, lookupMs: 1200, progressMs: 10_000, batchMs: 3000, listPages: 25, listPosts: 1000, listMs: 20_000, listMaxPages: 200, listRepeat: 300 };
/** A list page carries at most this many posts (a broken or hostile adapter can't push megabyte pages over the bridge). */
export const MAX_PAGE_ITEMS = 500;
/** Group pages (people, series, genres) at most this many (a group is ~10x smaller than a post). */
export const MAX_GROUP_ITEMS = 1000;
/** ctx.storage: at most this many keys and this many characters in all; the least recently used go first. */
export const MAX_ADAPTER_KEYS = 200;
export const MAX_ADAPTER_STORE_CHARS = 16_000_000;
/** Group cover cache size (least recently used dropped). */
export const MAX_COVERS = 3000;

/** Adapter methods that call the site (each gets the call deadline). flush() is capped by its caller. */
const GUARDED = ['latest', 'search', 'groups', 'groupPosts', 'post', 'resolveVideo', 'feed', 'bookmark'] as const;

/** The key a post is known by across sources (ids collide between sites: "p1" on two sources are two posts). */
export function postKey(sourceId: string, postId: string): string {
  return `${sourceId}|${postId}`;
}

/**
 * Gallery site calls kept parsed (net/memo.ts): list pages fresh 2 min, shown up to 15 min old while the fresh one
 * loads (a gallery list moves fast; 15 min old is not noticeable); the next page read ahead on Wi-Fi. Post pages
 * fresh 5 min and never shown stale (their video addresses can carry expiring tokens).
 */
const LIST_MEMO: MemoSpec['opts'] = { freshMs: 120_000, staleMs: 15 * 60_000 };
const nextAt = (i: number) => (args: unknown[], r: unknown): unknown[] | null => {
  const p = args[i];
  return typeof p === 'number' && (r as MediaPage<unknown> | null)?.hasNext === true ? args.map((x, j) => (j === i ? p + 1 : x)) : null;
};
export const MEDIA_MEMO: Record<string, MemoSpec> = {
  latest: { opts: LIST_MEMO, next: nextAt(0) },
  search: { opts: LIST_MEMO, next: nextAt(1) },
  feed: { opts: LIST_MEMO, next: nextAt(1) },
  groupPosts: { opts: LIST_MEMO, next: nextAt(1) },
  post: { opts: { freshMs: 300_000, staleMs: 0 } },
};

function timeoutError(what: string): Error {
  return Object.assign(new Error(`${what} took too long to answer. Try again.`), { code: 'TIMEOUT', retryable: true });
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'INVALID_ARGS' });
}

function str(v: unknown, name: string): string {
  if (typeof v !== 'string' || v === '') throw invalid(`${name} is required`);
  return v;
}

function page(v: unknown): number {
  const n = typeof v === 'number' ? Math.floor(v) : 1;
  return n >= 1 && n <= 10_000 ? n : 1;
}

function filterOf(v: unknown): PostFilter {
  return v === 'video' || v === 'photo' || v === 'both' ? v : 'all';
}

/** What the adapter says it filters on the site, cleaned (unknown values dropped). */
export function filterSupportOf(v: unknown): MediaFilterSupport | undefined {
  const o = v as Partial<Record<keyof MediaFilterSupport, unknown>> | null;
  if (!o || typeof o !== 'object') return undefined;
  const sortsOf = (v: unknown): MediaSort[] => (Array.isArray(v) ? MEDIA_SORTS.filter((s) => !APP_ONLY_SORTS.includes(s) && (v as unknown[]).includes(s)) : []);
  const sorts = sortsOf(o.sorts);
  // Per list: an empty array is kept (the site sorts nothing on that list).
  const on = o.sortsOn && typeof o.sortsOn === 'object' ? (o.sortsOn as Record<string, unknown>) : null;
  const sortsOn: Partial<Record<MediaSortEntry, MediaSort[]>> = {};
  if (on) for (const e of SORT_ENTRIES) if (Array.isArray(on[e])) sortsOn[e] = sortsOf(on[e]);
  const out: MediaFilterSupport = {
    ...(sorts.length > 0 ? { sorts } : {}),
    ...(Object.keys(sortsOn).length > 0 ? { sortsOn } : {}),
    ...(o.duration === true ? { duration: true } : {}),
    ...(o.quality === true ? { quality: true } : {}),
    ...(o.within === true ? { within: true } : {}),
    ...(o.type === true ? { type: true } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function minutes(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 24 * 60 ? Math.round(v) : undefined;
}

/** The UI's filters, cleaned: unknown values dropped, numbers in range. */
/** Most viewed first, then highest rated; posts showing neither keep their place after them (stable). */
export function byPopularity(items: MediaPost[]): MediaPost[] {
  const score = (p: MediaPost): [number, number] => [p.views ?? -1, p.rating ?? -1];
  if (!items.some((p) => p.views !== undefined || p.rating !== undefined)) return items;
  return items
    .map((p, i) => ({ p, i }))
    .sort((x, y) => {
      const [va, ra] = score(x.p);
      const [vb, rb] = score(y.p);
      return vb - va || rb - ra || x.i - y.i;
    })
    .map((x) => x.p);
}

/**
 * The filters a source sees: the app's own sorts (shortest, highest quality) stay in the app unless the adapter
 * declares it sorts that way itself (filters.sorts).
 */
function forSite(f: MediaFilters, a?: Pick<MediaAdapter, 'filters'>, entry?: MediaSortEntry): MediaFilters {
  // Sites know videos and photos only: "both" asks for videos, and the app keeps those that also have photos.
  const g: MediaFilters = f.type === 'both' ? { ...f, type: 'video' } : f;
  if (!g.sort || !APP_SORTS.includes(g.sort) || siteSorts(a, g.sort, entry)) return g;
  const { sort: _s, ...rest } = g;
  return rest;
}

const SORT_ENTRIES: MediaSortEntry[] = ['latest', 'search', 'groups', 'feed'];

/** The sorts an adapter does on the site for one list (sortsOn for that list, else sorts). */
export function siteSortsOf(a: Pick<MediaAdapter, 'filters'> | undefined, entry?: MediaSortEntry): MediaSort[] {
  const sup = a ? filterSupportOf(a.filters) : undefined;
  return (entry ? sup?.sortsOn?.[entry] : undefined) ?? sup?.sorts ?? [];
}

/** Does the adapter sort this way on the site itself for this list (taken as one order across pages)? */
export function siteSorts(a: Pick<MediaAdapter, 'filters'> | undefined, sort: MediaSort | undefined, entry?: MediaSortEntry): boolean {
  return !!sort && siteSortsOf(a, entry).includes(sort);
}

/** The sortsOn list a MixPart reads from. */
function entryOf(list: MixPart['list']): MediaSortEntry {
  return list === 'groupPosts' ? 'groups' : list;
}

/** The kind an adapter is asked for (sites know videos and photos only). */
/** Short forms people type and the full word sites tag with; a search for one also searches the other. */
const SHORT_FORMS: [string, string][] = [['cos', 'cosplay']];

/** The query with its short forms written out ("cos girl" → "cosplay girl"), or null when it has none. */
export function longForm(q: string): string | null {
  let out = q;
  for (const [s, l] of SHORT_FORMS) out = out.replace(new RegExp(String.raw`(^|[^\p{L}\p{N}])${s}(?![\p{L}\p{N}])`, 'giu'), `$1${l}`);
  return out === q ? null : out;
}

function siteKind(k: PostFilter): PostFilter {
  return k === 'both' ? 'video' : k;
}

export function filtersOf(v: unknown): MediaFilters {
  const o = v as Partial<Record<keyof MediaFilters, unknown>> | null;
  if (!o || typeof o !== 'object') return {};
  const minM = minutes(o.minMinutes);
  const maxM = minutes(o.maxMinutes);
  const h = typeof o.minHeight === 'number' && o.minHeight >= 240 && o.minHeight <= 4320 ? Math.round(o.minHeight) : undefined;
  return {
    ...(MEDIA_SORTS.includes(o.sort as MediaSort) ? { sort: o.sort as MediaSort } : {}),
    ...(minM !== undefined ? { minMinutes: minM } : {}),
    ...(maxM !== undefined && (minM === undefined || maxM >= minM) ? { maxMinutes: maxM } : {}),
    ...(h !== undefined ? { minHeight: h } : {}),
    ...(MEDIA_WITHIN.includes(o.within as MediaWithin) ? { within: o.within as MediaWithin } : {}),
    ...(o.type === 'video' || o.type === 'photo' || o.type === 'both' ? { type: o.type } : {}),
  };
}

const WITHIN_MS: Record<MediaWithin, number> = { day: 86_400_000, week: 7 * 86_400_000, month: 31 * 86_400_000, year: 366 * 86_400_000 };

/** Does a post fit the filters, as far as its known fields tell? (Unknown fields pass: the adapter filtered on the site.) */
export function postPasses(p: MediaPost, f: MediaFilters, now: number): boolean {
  // Videos = every post with a video (Both is the part of it that also has photos); Photos = posts without one.
  // Videos used to leave out posts with photos too, which emptied it on sites whose videos all come with a photo
  // set (the owner saw "No matches" on Latest > Videos).
  const both = p.hasVideo && (p.photoCount ?? 0) > 0;
  if (f.type === 'video' && !p.hasVideo) return false;
  if (f.type === 'photo' && p.hasVideo) return false;
  if (f.type === 'both' && !both) return false;
  if (p.durationSec !== undefined && (f.minMinutes !== undefined || f.maxMinutes !== undefined)) {
    if (f.minMinutes !== undefined && p.durationSec < f.minMinutes * 60) return false;
    if (f.maxMinutes !== undefined && p.durationSec > f.maxMinutes * 60 + 59) return false;
  }
  // A "1440p" proven to carry 720p detail (soft, truth.ts) counts as what it shows.
  if (f.minHeight !== undefined && p.height !== undefined && (p.soft ?? p.height) < f.minHeight) return false;
  if (f.within && p.date) {
    const t = Date.parse(p.date);
    if (Number.isFinite(t) && now - t > WITHIN_MS[f.within]) return false;
  }
  return true;
}

/** Applies the filters to a page; sort 'longest' is also enforced within the page when lengths are known. */
export function applyFilters(res: MediaPage<MediaPost>, f: MediaFilters, now: number): MediaPage<MediaPost> {
  if (Object.keys(f).length === 0) return res;
  let items = res.items.filter((p) => postPasses(p, f, now));
  if (f.sort === 'longest' && items.every((p) => p.durationSec !== undefined)) items = [...items].sort((a, b) => (b.durationSec ?? 0) - (a.durationSec ?? 0));
  if (f.sort === 'shortest') items = [...items].sort((a, b) => (a.durationSec ?? Infinity) - (b.durationSec ?? Infinity));
  if (f.sort === 'quality') items = [...items].sort((a, b) => (b.soft ?? b.height ?? 0) - (a.soft ?? a.height ?? 0));
  return { ...res, items };
}

function groupRef(v: unknown): MediaGroupRef {
  const g = v as Partial<MediaGroupRef> | null;
  if (!g || typeof g !== 'object' || !GROUP_KINDS.includes(g.kind as GroupKind)) throw invalid('group is required');
  return { kind: g.kind as GroupKind, id: str(g.id, 'group.id'), name: typeof g.name === 'string' ? g.name : '' };
}

/** Images and videos only: no ad/tracker hosts, no pages, scripts, apps or archives (blocklist.ts). */
const safeUrl = mediaUrl;

/** Adapter output is untrusted: keep only well-formed fields (the UI escapes text and only loads http(s) URLs). */
export function cleanPost(p: unknown): MediaPost | null {
  const o = p as Partial<MediaPost> | null;
  if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !o.id) return null;
  const cover = safeUrl(o.cover);
  const height = shortSide(o.width, o.height);
  return {
    id: o.id,
    title: typeof o.title === 'string' ? o.title.slice(0, 300) : '',
    ...(cover ? { cover } : {}),
    ...(typeof o.date === 'string' ? { date: o.date } : {}),
    hasVideo: o.hasVideo === true,
    ...(typeof o.photoCount === 'number' && o.photoCount >= 0 ? { photoCount: Math.floor(o.photoCount) } : {}),
    // 0 s is a site's "unknown", not a length: left out so the length lookups fill it in.
    ...(num(o.durationSec, 1, 100_000) !== undefined ? { durationSec: Math.round(num(o.durationSec, 1, 100_000) ?? 0) } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(num(o.views, 0, 1e13) !== undefined ? { views: Math.round(num(o.views, 0, 1e13) ?? 0) } : {}),
    ...(num(o.rating, 0, 100) !== undefined ? { rating: Math.round(num(o.rating, 0, 100) ?? 0) } : {}),
    groups: Array.isArray(o.groups) ? o.groups.flatMap((g) => cleanGroup(g) ?? []) : [],
    ...(typeof o.accountSaved === 'boolean' ? { accountSaved: o.accountSaved } : {}),
    ...(typeof o.sensitive === 'boolean' ? { sensitive: o.sensitive } : {}),
  };
}

/**
 * A post's resolution as its shorter side (MediaPost.height): min(width, height) when the adapter gave both, else its
 * height. 100-10,000 px, rounded.
 */
export function shortSide(width: unknown, height: unknown): number | undefined {
  const h = num(height, 100, 10_000);
  if (h === undefined) return undefined;
  const w = num(width, 16, 20_000);
  return Math.round(w !== undefined ? Math.max(Math.min(w, h), 100) : h);
}

function num(v: unknown, min: number, max: number): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > min - 1e-9 && v <= max ? v : undefined;
}

function cleanGroup(g: unknown): (MediaGroupRef & { count?: number; cover?: string }) | null {
  const o = g as Partial<MediaGroupRef & { count: number; cover: string }> | null;
  if (!o || typeof o !== 'object' || !GROUP_KINDS.includes(o.kind as GroupKind) || typeof o.id !== 'string' || !o.id) return null;
  const cover = safeUrl(o.cover);
  return {
    kind: o.kind as GroupKind,
    id: o.id,
    name: typeof o.name === 'string' ? o.name.slice(0, 200) : o.id,
    ...(typeof o.count === 'number' ? { count: o.count } : {}),
    ...(cover ? { cover } : {}),
  };
}

/** An adapter's page, cleaned; at most `max` items are kept (cleaning stops there, so a huge page costs little). */
export function cleanPage<T>(p: unknown, clean: (x: unknown) => T | null, max = MAX_PAGE_ITEMS): MediaPage<T> {
  const o = p as Partial<MediaPage<unknown>> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.items)) throw new Error('The source returned no list');
  const items: T[] = [];
  for (const x of o.items) {
    const c = clean(x);
    if (c === null) continue;
    items.push(c);
    if (items.length >= max) break;
  }
  return {
    items,
    hasNext: o.hasNext === true,
    ...(typeof o.total === 'number' ? { total: o.total } : {}),
  };
}

export function cleanDetail(p: unknown): MediaPostDetail {
  const base = cleanPost(p);
  if (!base) throw new Error('The source returned no post');
  const o = p as Partial<MediaPostDetail>;
  const photos = (Array.isArray(o.photos) ? o.photos : []).flatMap((ph) => {
    const url = safeUrl(ph?.url);
    if (!url) return [];
    // A small version for the photo grid; same URL checks as the full photo (dropped when bad or the same).
    const thumb = safeUrl(ph.thumb);
    return [{ url, ...(thumb && thumb !== url ? { thumb } : {}), ...(typeof ph.width === 'number' && ph.width > 0 ? { width: ph.width } : {}), ...(typeof ph.height === 'number' && ph.height > 0 ? { height: ph.height } : {}) }];
  });
  const videos = (Array.isArray(o.videos) ? o.videos : []).flatMap((v) => {
    if (!v || typeof v.ref !== 'string' || !v.ref) return [];
    const poster = safeUrl(v.poster);
    const sec = typeof v.durationSec === 'number' && Number.isFinite(v.durationSec) && v.durationSec > 0 && v.durationSec < 86400 ? Math.round(v.durationSec) : undefined;
    return [{ ref: v.ref, ...(typeof v.title === 'string' ? { title: v.title } : {}), ...(poster ? { poster } : {}), ...(sec !== undefined ? { durationSec: sec } : {}) }];
  });
  const url = safeUrl(o.url);
  return { ...base, groups: base.groups ?? [], photos, videos, photoCount: photos.length, hasVideo: videos.length > 0, ...(url ? { url } : {}) };
}

export function cleanStream(s: unknown): MediaStream {
  const o = s as Partial<MediaStream> | null;
  const url = safeUrl(o?.url);
  // The page's CSP allows https video only (media-src https: blob:).
  if (!url || !/^https:\/\//i.test(url)) throw new Error('The source found no playable video');
  const poster = safeUrl(o?.poster);
  const headers = streamHeaders(o?.headers);
  return { url, type: o?.type === 'mp4' ? 'mp4' : /\.mp4(\?|$)/i.test(url) ? 'mp4' : 'hls', ...(poster ? { poster } : {}), ...(headers ? { headers } : {}), ...(o?.retag === true ? { retag: true } : {}) };
}

/** Headers a stream may need (played natively then): Referer/Origin (http(s)) and User-Agent only, no cookies. */
export function streamHeaders(h: unknown): Record<string, string> | undefined {
  if (!h || typeof h !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
    if (typeof v !== 'string' || v.length > 512 || v.includes('\r') || v.includes('\n')) continue;
    const key = k.toLowerCase() === 'referer' ? 'Referer' : k.toLowerCase() === 'origin' ? 'Origin' : k.toLowerCase() === 'user-agent' ? 'User-Agent' : null;
    if (!key || ((key === 'Referer' || key === 'Origin') && !/^https?:\/\//i.test(v))) continue;
    out[key] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** "big-tits" / "BIG TITS" / "big tits" → "Big Tits" (sites' slugs and shouting made readable). */
/** The same order as a.localeCompare(b) (the default collator), without making one per call (~3x faster, no JIT). */
const byName = new Intl.Collator().compare;

/** tidyGenreName answers (a merged genre list tidies tens of thousands of names; pure, so remembered). */
const tidyNames = new Map<string, string>();

export function tidyGenreName(name: string): string {
  let v = tidyNames.get(name);
  if (v === undefined) {
    v = tidyGenreNameOf(name);
    if (tidyNames.size >= 50_000) tidyNames.clear();
    tidyNames.set(name, v);
  }
  return v;
}

function tidyGenreNameOf(name: string): string {
  const s = name.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return name;
  const shouting = s === s.toUpperCase() && s.length > 4;
  const lower = s === s.toLowerCase();
  if (!shouting && !lower) return s;
  return s
    .toLowerCase()
    .split(' ')
    .map((w) => (/^(hd|vr|4k|pov|joi|asmr|bbw|milf|bdsm|cfnm|jav|3d|2d)$/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** An adapter's signIn, if usable: an https page and a cookie name. */
export function signInOf(v: unknown): { url: string; cookie: string } | undefined {
  const o = v as { url?: unknown; cookie?: unknown } | null;
  if (!o || typeof o !== 'object' || typeof o.url !== 'string' || typeof o.cookie !== 'string') return undefined;
  if (!/^https:\/\/[^/\s]+/i.test(o.url) || !/^[A-Za-z0-9_.-]{1,64}$/.test(o.cookie)) return undefined;
  return { url: o.url.slice(0, 500), cookie: o.cookie };
}

/** Declared feeds: ids [A-Za-z0-9_-]{1,30}, names up to 30 characters, at most 4, no duplicates. */
export function feedsOf(v: unknown): { id: string; name: string }[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: { id: string; name: string }[] = [];
  for (const x of v as unknown[]) {
    const o = x as { id?: unknown; name?: unknown } | null;
    if (!o || typeof o.id !== 'string' || typeof o.name !== 'string' || !/^[A-Za-z0-9_-]{1,30}$/.test(o.id) || !o.name.trim()) continue;
    if (out.some((f) => f.id === o.id)) continue;
    out.push({ id: o.id, name: o.name.trim().slice(0, 30) });
    if (out.length === 4) break;
  }
  return out.length ? out : undefined;
}

/** One list in a mixed feed (media.mix). */
export interface MixPart {
  sourceId: string;
  list: 'latest' | 'search' | 'feed' | 'groupPosts';
  query?: string;
  feedId?: string;
  group?: MediaGroupRef;
  filter?: PostFilter;
  filters?: MediaFilters;
}

/** A mixed feed page: posts carry their sourceId; `done`: sources whose list ended (or failed); `failed`: failed now. */
export interface MixPage extends MediaPage<MediaPost & { sourceId: string }> {
  done: string[];
  failed: string[];
}

function mixPartOf(v: unknown): MixPart | null {
  const o = v as Partial<Record<keyof MixPart, unknown>> | null;
  if (!o || typeof o !== 'object' || typeof o.sourceId !== 'string' || !o.sourceId) return null;
  const list = o.list === 'search' || o.list === 'feed' || o.list === 'groupPosts' ? o.list : 'latest';
  if (list === 'search' && (typeof o.query !== 'string' || !o.query)) return null;
  if (list === 'feed' && (typeof o.feedId !== 'string' || !o.feedId)) return null;
  if (list === 'groupPosts' && (!o.group || typeof o.group !== 'object')) return null;
  return {
    sourceId: o.sourceId,
    list,
    ...(typeof o.query === 'string' ? { query: o.query } : {}),
    ...(typeof o.feedId === 'string' ? { feedId: o.feedId } : {}),
    ...(o.group && typeof o.group === 'object' ? { group: o.group as MediaGroupRef } : {}),
    filter: filterOf(o.filter),
    ...(o.filters && typeof o.filters === 'object' ? { filters: o.filters } : {}),
  };
}

/** media.list: what to list (one source's list, or several mixed) and the filters; `key` names its buffer. */
interface ListSpec {
  key: string;
  lane: string | null;
  parts: MixPart[];
  filters: MediaFilters;
}

/** A post in a media.list answer (its source is on it: lists can mix sources). */
export type ListItem = MediaPost & { sourceId: string };

/**
 * A media.list answer. `items`: the slice [offset, offset+limit) of the list (site order: may be short while reading,
 * never reordered; app sort: empty until the initial gather is done, and positions handed out never move).
 * `done`: this slice won't change. `exhaustive`: the whole list was read. `more`: an app sort is idle past its
 * background cap (media.more reads on; scrolling near the end also does). `order`: who ordered it.
 */
export interface ListPage {
  items: ListItem[];
  total: number;
  done: boolean;
  exhaustive: boolean;
  more: boolean;
  scanned: { pages: number; posts: number };
  order: 'site' | 'app';
  failed: string[];
  /** Pages are being read right now. */
  reading: boolean;
  /** The sources' requests in flight, and until when they wait after a 429/503 (ms since epoch). */
  rate: { inFlight: number; backoffUntil?: number };
  /** Reading stopped for good: the list's end, the site repeating itself, an error; or paused by media.cancel. */
  ended?: { reason: 'end' | 'repeat' | 'cancel' | 'error' };
}

/** A page read by a media.list gather, waiting for its round to commit. */
type Landed = { kind: 'ok'; items: ListItem[]; rawKeys: string[]; hasNext: boolean; raw: number } | { kind: 'retry' } | { kind: 'error'; err: unknown };

/**
 * A media.list buffer. Pages are fetched in parallel and committed in rounds (round r = page r of every list, page =
 * round - shift); a list that failed and is retried later gets a shift so its pages join the current round.
 */
interface Gather {
  key: string;
  spec: ListSpec;
  /** The sort the app does over the whole buffer (null: the site's order / the site sorts). */
  appSort: MediaSort | null;
  /** The For You sort: the taste scorer and the taste version it was built from (a new like re-sorts the unseen part). */
  tasteScore?: (x: ListItem) => number | undefined;
  tasteVer?: number;
  /** Per list: the filters the site is asked for. */
  plans: MediaFilters[];
  /** Per list: its source's request pacing. */
  rates: (RateGroup | undefined)[];
  buf: ListItem[];
  /** Keys of the posts in buf. */
  seen: Set<string>;
  /** Keys of every post read (matching or not), for the repeat stop. */
  seenRaw: Set<string>;
  /** Posts in a row that were already read before (the site repeating itself). */
  dry: number;
  /** App sort: the order shown (frozen prefix + sorted rest); null or short = re-sort on the next answer. */
  order: ListItem[] | null;
  /** App sort: positions handed out (they never move). */
  frozen: number;
  /** Next round to commit. */
  round: number;
  nextRound: number[];
  /** Last round of each list (Infinity until its end is known; below `round` once ended or failed). */
  endRound: number[];
  shift: number[];
  /** Bumped when a list fails or is retried: answers from before are dropped. */
  epoch: number[];
  failPage: number[];
  landed: Map<number, Landed>[];
  /** Per list and round: does the list go on past that page (lookups of the next page wait for it). */
  cont: Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>[];
  /** Per list and round: that page's checks are done (the next page's start then: checks go in page order). */
  checked: Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>[];
  inFlight: number[];
  /** Rounds to fetch again (posts left unchecked). */
  reissue: number[][];
  attempts: Map<string, number>;
  /** Lists (part indexes) that failed: retried on media.more or the next ask after an error. */
  failed: Set<number>;
  pages: number;
  posts: number;
  startedAt: number;
  /** App sort: the initial gather is done and answers can page the sorted buffer. */
  firstReady: boolean;
  /** Read at least this many pages (app sort: the background cap; media.more raises it). */
  minPages: number;
  /** How far the UI has asked (offset + limit). */
  demand: number;
  /** Site order: the demand whose 3 screens were covered, and the pages read by then (lookahead base). */
  coveredFor: number;
  coveredAt: number;
  /** media.cancel: no new pages until asked again. */
  paused: boolean;
  /** Evicted or refreshed. */
  dead: boolean;
  ended: { reason: 'end' | 'repeat' | 'error' } | null;
  error: unknown;
  waiters: Set<() => void>;
  readyTimer?: number;
}

/** About a screen of tiles: a site-order call answers once this much of its slice is in. */
export const LIST_SCREEN = 24;
/** Gathered lists kept per session. */
const LIST_BUFFERS = 4;
/** Site order: a call waiting for its screen answers with the matches it has after this long. */
export const LIST_PARTIAL_MS = 1500;
/** Site order: pages read ahead of what covers the reader's 3 screens, while idle. */
export const LIST_LOOKAHEAD = 10;
/** A list's page numbers stop here (endless lists). */
const MAX_LIST_PAGE = 2000;

/** media.list arguments → what to list. `list`: latest | search | group | feed | mix (with parts). */
function listSpecOf(v: unknown): ListSpec {
  const o = (v ?? {}) as Record<string, unknown>;
  const filters = filtersOf(o.filters);
  const filter = filterOf(o.filter);
  let parts: MixPart[];
  if (o.list === 'mix') {
    parts = (Array.isArray(o.parts) ? o.parts : []).map(mixPartOf).filter((x): x is MixPart => x !== null).slice(0, 30);
    if (!parts.length) throw invalid('parts are required');
  } else {
    const list = o.list === 'search' ? 'search' : o.list === 'group' || o.list === 'groupPosts' ? 'groupPosts' : o.list === 'feed' ? 'feed' : 'latest';
    const part = mixPartOf({ sourceId: o.sourceId, list, query: o.query, feedId: o.feedId, group: o.group, filter });
    if (!part) throw invalid(typeof o.sourceId !== 'string' || !o.sourceId ? 'sourceId is required' : 'query, group or feedId is required');
    if (part.list === 'groupPosts') part.group = groupRef(part.group);
    parts = [part];
  }
  if (filter !== 'all' && !filters.type) filters.type = filter;
  const lane = typeof o.lane === 'string' && o.lane ? o.lane.slice(0, 200) : null;
  const key = JSON.stringify([parts.map((p) => [p.sourceId, p.list, p.query ?? '', p.feedId ?? '', p.group ? `${p.group.kind}|${p.group.id}` : '', p.filter ?? 'all']), filters]);
  return { key, lane, parts, filters };
}

/** Sort value of a post (undefined = unknown: those go last, in the order they came). */
function sortValue(x: MediaPost, sort: MediaSort): number | undefined {
  switch (sort) {
    case 'longest':
      return x.durationSec;
    case 'shortest':
      return x.durationSec === undefined ? undefined : -x.durationSec;
    case 'quality':
      return x.soft ?? x.height;
    case 'views':
      return x.views;
    case 'rating':
      return x.rating;
    case 'newest': {
      const t = x.date ? Date.parse(x.date) : Number.NaN;
      return Number.isFinite(t) ? t : undefined;
    }
    case 'relevance':
    case 'foryou':
      return undefined;
  }
}

/**
 * A stable sort of the whole buffer: biggest value first, unknowns last, ties (and unknowns) in gathered order.
 * `score`: the For You sort's taste score (taste.ts; posts nothing matched keep their gathered order after the matches).
 */
export function sortPosts<T extends MediaPost>(items: T[], sort: MediaSort, score?: (x: T) => number | undefined): T[] {
  return items
    .map((x, i) => ({ x, i, v: sort === 'foryou' && score ? score(x) : sortValue(x, sort) }))
    .sort((a, b) => (a.v === undefined ? (b.v === undefined ? a.i - b.i : 1) : b.v === undefined ? -1 : b.v - a.v || a.i - b.i))
    .map((e) => e.x);
}

function kindsOf(k: unknown): GroupKind[] {
  const list = Array.isArray(k) ? k.filter((x): x is GroupKind => GROUP_KINDS.includes(x as GroupKind)) : [];
  return list.length ? [...new Set(list)] : [...DEFAULT_KINDS];
}

/** People and series are numbered separately on many sites: the kind is part of every group key. */
function coverKey(sourceId: string, g: Pick<MediaGroupRef, 'kind' | 'id'>): string {
  return `${sourceId}|${g.kind}|${g.id}`;
}

function emptyState(): MediaState {
  return { schemaVersion: 2, follows: [], history: [] };
}

export class MediaService {
  private adapters = new Map<string, Promise<MediaAdapter>>();
  private lib: Promise<MediaHostLib> | null = null;
  private bundledSync: Promise<number> | null = null;
  /** Packed source icons (public/media-sources/icons.json), read once. */
  private bundledIcons: BundledIconMap | null = null;
  private durations: Map<string, number> | null = null;
  private durationsDirty = false;
  private photoCounts: Map<string, number> | null = null;
  private photoCountsDirty = false;
  private heightsMap: Map<string, number> | null = null;
  /** Proven resolutions (truth.ts): they replace a site's claim everywhere. */
  private truthMap: Map<string, Truth> | null = null;
  private truthDirty = false;
  private heightsDirty = false;
  private noHeights = new Map<string, number>();
  private state: MediaState | null = null;
  private covers: Record<string, string> | null = null;
  private genreCache: Record<string, { at: number; version: string; items: { group: MediaGroupRef; count?: number }[] }> | null = null;

  private readonly d: MediaServiceDeps;

  /** Likes, the smaller taste signals and the For You pool (taste.ts). */
  private readonly taste: TasteStore;

  constructor(deps: MediaServiceDeps) {
    this.d = deps;
    this.taste = new TasteStore({ store: deps.local, now: () => deps.now(), log: (level, message) => deps.log(level, message), ...(deps.timer ? { timer: deps.timer } : {}) });
  }

  private readJson<T>(store: FileStore, path: string, fallback: T): Promise<T> {
    return store
      .readText(path)
      .then((t) => (t ? (JSON.parse(t) as T) : fallback))
      .catch(() => fallback);
  }

  private async index(): Promise<IndexEntry[]> {
    const list = await this.readJson<IndexEntry[]>(this.d.local, INDEX, []);
    return Array.isArray(list) ? list.filter((e) => e && typeof e.id === 'string' && typeof e.file === 'string') : [];
  }

  private library(): Promise<MediaHostLib> {
    this.lib ??= this.d.loadLib().catch((err: unknown) => {
      this.lib = null;
      throw err;
    });
    return this.lib;
  }

  private build(lib: MediaHostLib, code: string, label: string): MediaAdapter {
    const rate = new RateGroup(() => this.d.now(), this.d.timer, this.d.net);
    const g = this.guard(this.create(lib, code, label, rate));
    rate.setHint((g as { rate?: unknown }).rate);
    // Site calls through the parsed-result cache + read-ahead (net/memo.ts): list pages and post pages.
    // The owner's calls jump each host's queue; read-ahead and list lookups (background(a)) wait while one runs (rate.ts).
    const a = memoize(g, `media:${g.id}`, String(g.version), MEDIA_MEMO, this.d.net, () => rate.calm(), {
      owner: (f) => rate.owner(f),
      background: (f, h) => rate.background(f, h),
      wrap: GUARDED,
    });
    this.rates.set(a, rate);
    return a;
  }

  /**
   * Idle prefetch asked by the screens (net/prefetch.ts: lowest priority, only while the source is idle, dropped when
   * `scope` changes): 'posts' = the post pages of the tiles on screen (at most 4), so opening one is instant.
   */
  async prefetch(args: { sourceId: string; scope?: string; kind: 'posts'; ids?: unknown[] }): Promise<{ queued: number }> {
    const a = (await this.adapter(str(args?.sourceId, 'sourceId'))) as MediaAdapter & Partial<Memoized>;
    if (!a.ahead || !a.fresh) return { queued: 0 };
    let queued = 0;
    for (const id of (Array.isArray(args.ids) ? args.ids : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 400).slice(0, 4)) {
      if (a.fresh('post', [id])) continue;
      queued++;
      void a.ahead(typeof args.scope === 'string' ? args.scope : `media:${args.sourceId}`, 'post', [id]);
    }
    return { queued };
  }

  /** Each adapter's request pacing (rate.ts). */
  private rates = new WeakMap<MediaAdapter, RateGroup>();

  /**
   * The adapter with a deadline on every site call (limits.callMs, 20 s): a call that hangs fails with a retryable
   * TIMEOUT instead of holding a spinner and one of the source's request slots forever. Everything else on the adapter
   * (ids, labels, its own extra methods) reads through unchanged.
   */
  private guard(a: MediaAdapter): MediaAdapter {
    if (!this.d.timer) return a;
    const g = Object.create(a) as MediaAdapter;
    const slots = g as unknown as Record<string, unknown>;
    for (const m of GUARDED) {
      const fn = (a as unknown as Record<string, unknown>)[m];
      if (typeof fn !== 'function') continue;
      slots[m] = (...args: unknown[]): Promise<unknown> => this.deadline(Promise.resolve().then(() => (fn as (...x: unknown[]) => unknown).apply(a, args)), this.limit('callMs'), a.name);
    }
    return g;
  }

  private limit(k: keyof MediaLimits): number {
    const v = this.d.limits?.[k];
    return typeof v === 'number' && v >= 0 ? v : DEFAULT_LIMITS[k];
  }

  /** `p`, or a TIMEOUT error after `ms` (no timer: `p` as it is). */
  private deadline<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
    const t = this.d.timer;
    if (!t) return p;
    return new Promise<T>((resolve, reject) => {
      const id = t.set(ms, () => reject(timeoutError(what)));
      p.then(
        (v) => {
          t.clear(id);
          resolve(v);
        },
        (err: unknown) => {
          t.clear(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        },
      );
    });
  }

  private create(lib: MediaHostLib, code: string, label: string, rate?: RateGroup): MediaAdapter {
    return lib.createMediaAdapter(
      code,
      {
        get: (u, h, b) => (rate ? rate.fetch(u, (x) => this.d.get(u, x ? { ...h, ...x } : h, b), { headers: h, ...(b !== undefined ? { body: b } : {}) }) : this.d.get(u, h, b)),
        // The pacing above decides how many run at once (up to 8); the host's own cap stays out of its way.
        maxConcurrent: 16,
        log: (l, m) => this.d.log(l, m),
        ...(this.d.sha256Hex ? { sha256Hex: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        ...(this.d.cookie ? { cookie: (u: string, n: string) => this.d.cookie?.(u, n) ?? '' } : {}),
        storage: this.adapterStore,
        ...(this.d.sleep ? { sleep: (ms: number) => this.d.sleep?.(ms) ?? Promise.resolve() } : {}),
      },
      label,
    );
  }

  /**
   * ctx.storage: one local file per key under media/adapter-store/ (device only), at most MAX_ADAPTER_KEYS keys and
   * MAX_ADAPTER_STORE_CHARS in all: past that the least recently used keys are deleted (adapters treat a missing key
   * as "start fresh"). Recency starts from the files' modified times, then follows gets and sets.
   */
  private storeUse: Map<string, number> | null = null;
  private storeChars = 0;

  private storeIndex(): Map<string, number> {
    if (this.storeUse) return this.storeUse;
    const files = this.d.local
      .list(ADAPTER_STORE)
      .filter((n) => n.endsWith('.txt'))
      .map((n) => ({ key: n.slice(0, -4), at: this.d.local.modifiedAt(`${ADAPTER_STORE}/${n}`) ?? 0, size: this.d.local.size(`${ADAPTER_STORE}/${n}`) }))
      .sort((x, y) => x.at - y.at);
    this.storeUse = new Map(files.map((f) => [f.key, f.size]));
    this.storeChars = files.reduce((n, f) => n + f.size, 0);
    return this.storeUse;
  }

  private storeTouch(key: string, size: number | null): void {
    const m = this.storeIndex();
    this.storeChars -= m.get(key) ?? 0;
    m.delete(key);
    if (size === null) return;
    m.set(key, size);
    this.storeChars += size;
    for (const old of m.keys()) {
      if (m.size <= MAX_ADAPTER_KEYS && this.storeChars <= MAX_ADAPTER_STORE_CHARS) break;
      if (old === key) continue;
      this.storeChars -= m.get(old) ?? 0;
      m.delete(old);
      try {
        this.d.local.remove(`${ADAPTER_STORE}/${old}.txt`);
      } catch {
        // already gone
      }
    }
  }

  private readonly adapterStore = {
    get: async (key: string): Promise<string | null> => {
      if (!ADAPTER_KEY_RE.test(key)) return null;
      const v = await this.d.local.readText(`${ADAPTER_STORE}/${key}.txt`).catch(() => null);
      if (v !== null) this.storeTouch(key, v.length);
      return v;
    },
    set: async (key: string, value: string | null): Promise<void> => {
      if (!ADAPTER_KEY_RE.test(key)) throw invalid('bad storage key');
      const file = `${ADAPTER_STORE}/${key}.txt`;
      if (value === null) {
        this.storeTouch(key, null);
        try {
          this.d.local.remove(file);
        } catch {
          // already gone
        }
        return;
      }
      this.d.local.mkdirp(ADAPTER_STORE);
      await this.d.local.writeText(file, value);
      this.storeTouch(key, value.length);
    },
  };

  /** The source's adapter; a source that needs an account and has no session throws reason needs-account (the UI offers Sign In). */
  private async adapter(sourceId: string): Promise<MediaAdapter> {
    const a = await this.loadAdapter(sourceId);
    const s = signInOf(a.signIn);
    if (s && !this.signedIn(s)) throw Object.assign(new Error(`Sign in to ${a.name} to see it here`), { code: 'PLUGIN', reason: 'needs-account', retryable: false });
    return a;
  }

  private loadAdapter(sourceId: string): Promise<MediaAdapter> {
    let a = this.adapters.get(sourceId);
    if (!a) {
      a = (async () => {
        const entry = (await this.index()).find((e) => e.id === sourceId);
        if (!entry) throw Object.assign(new Error('This gallery source is not installed'), { code: 'NOT_FOUND' });
        const code = await this.d.local.readText(entry.file);
        if (!code) throw Object.assign(new Error('This gallery source file is missing; add it again'), { code: 'NOT_FOUND' });
        return this.build(await this.library(), code, entry.name);
      })();
      a.catch(() => this.adapters.delete(sourceId));
      this.adapters.set(sourceId, a);
    }
    return a;
  }

  /**
   * Sources baked into the app file (Kasta's PC packer adds public/media-sources/index.json + the adapter files to the
   * IPA): installed or updated without asking, once per app file (a fingerprint of the files is kept in
   * media/bundled.json). A source removed by hand comes back only with a new app file.
   */
  syncBundled(): Promise<number> {
    this.bundledSync ??= (async () => {
      const read = this.d.readBundled ? (rel: string): string | null => this.d.readBundled?.(rel) ?? null : null;
      const indexText = read?.('index.json') ?? null;
      if (!read || !indexText) return 0;
      let names: unknown;
      try {
        names = JSON.parse(indexText);
      } catch {
        this.d.log('warn', 'media: bundled sources index is not JSON');
        return 0;
      }
      const files = (Array.isArray(names) ? names : []).filter((n): n is string => typeof n === 'string' && /^[A-Za-z0-9._-]{1,80}\.js$/.test(n)).slice(0, 100);
      const codes = files.map((f) => [f, read(f)] as const).filter((x): x is readonly [string, string] => typeof x[1] === 'string');
      const stored = await this.d.local.readText(BUNDLED).catch(() => null);
      const { installed, failed, removed, marker } = await installBundled({
        items: codes,
        listed: files,
        retired: readRetired(read),
        stored,
        ...(this.d.sha256Hex ? { hash: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        install: async (_f, code) => (await this.add({ code }, { silent: true }))?.id ?? false,
        // A source parked out of the app file is uninstalled (a copy the user replaced by hand stays). Unlike
        // remove(), follows, history and saved posts are kept.
        uninstall: async (f, info) => {
          const list = await this.index();
          const gone = new Set<string>();
          for (const e of list.filter((r) => (info.sourceId ? r.id === info.sourceId : info.legacy && bundledIdMatches(f, r.id)))) {
            const stored = await this.d.local.readText(e.file).catch(() => null);
            if (stored !== null && info.matches(stored) === false) continue;
            gone.add(e.id);
            try {
              this.d.local.remove(e.file);
            } catch {
              // already gone
            }
            this.adapters.delete(e.id);
            this.d.log('info', `media: ${e.id} left the app file: uninstalled`);
          }
          if (gone.size) await this.d.local.writeText(INDEX, JSON.stringify(list.filter((e) => !gone.has(e.id)), null, 1));
          return true;
        },
        onError: (f, err) => this.d.log('warn', `media: bundled source ${f} not installed: ${String(err)}`),
        now: this.d.now(),
      });
      if (!marker) return 0;
      this.d.local.mkdirp('media');
      await this.d.local.writeText(BUNDLED, JSON.stringify(marker));
      this.d.log('info', `media: ${installed} bundled gallery source(s) installed or updated${removed ? `, ${removed} removed` : ''}${failed ? `, ${failed} failed (tried again next launch)` : ''}`);
      return installed;
    })().catch((err: unknown) => {
      this.d.log('warn', `media: bundled sources failed: ${String(err)}`);
      return 0;
    });
    return this.bundledSync;
  }

  async sources(): Promise<MediaSourceInfo[]> {
    await this.syncBundled();
    const icons = this.packedIcons();
    const { home } = await this.prefs();
    return (await this.index()).map(({ file: _file, homeFeed: _home, homeFeedDefault, ...info }) => {
      const k = home[info.id] ?? homeKindsOf(homeFeedDefault) ?? HOME_ALL;
      return {
      ...markBundledIcon(info, icons),
      kinds: kindsOf(info.kinds),
      groupLabels: { ...info.groupLabels, genre: (info.groupLabels as Partial<Record<GroupKind, string>>).genre ?? 'Genres' },
      ...(info.signIn ? { signedIn: this.signedIn(info.signIn) } : {}),
      ...(k.videos && k.photos ? {} : { homeFeed: { videos: k.videos, photos: k.photos } }),
      };
    });
  }

  private packedIcons(): BundledIconMap {
    return (this.bundledIcons ??= readBundledIcons(this.d.readBundled?.bind(this.d)));
  }

  /** The packed source pictures (media.icons): asked once per page load; the source list only marks who has one. */
  icons(): { icons: Record<string, string> } {
    return iconsReply(this.packedIcons());
  }

  private signedIn(s: { url: string; cookie: string }): boolean {
    return !!this.d.cookie && this.d.cookie(s.url, s.cookie) !== '';
  }

  /**
   * The app is going to the background: adapters that batch their stored state (ctx.storage) write it now. Only
   * adapters already loaded this session; one that fails or hangs is skipped (the caller caps the wait).
   */
  async background(): Promise<void> {
    // The app's own batched writes first (positions, learned lengths, covers): they are small and must not be lost.
    await this.flush().catch((err: unknown) => this.d.log('warn', `media: state not saved: ${String(err)}`));
    const loaded =await Promise.all([...this.adapters.values()].map((p) => p.catch(() => null)));
    await Promise.all(
      loaded.map(async (a) => {
        if (!a || typeof a.flush !== 'function') return;
        try {
          await a.flush();
        } catch (err) {
          this.d.log('warn', `media: ${a.id} could not save its state: ${String(err)}`);
        }
      }),
    );
  }

  /** Adds (or updates) a source from adapter code: from the file picker, or `code` directly (tests, paste). */
  async add(args: { code?: string } | undefined, opts?: { silent?: boolean }): Promise<MediaSourceInfo | null> {
    let code = typeof args?.code === 'string' ? args.code : null;
    if (code === null) {
      const abs = await this.d.pickFile(['public.javascript', 'public.plain-text', 'public.data']);
      if (!abs) return null;
      code = this.d.readAbsolute(abs);
      if (code === null) throw new Error('That file could not be read');
    }
    if (code.length > MAX_ADAPTER_BYTES) throw invalid('That file is too big to be a gallery source');
    const adapter = this.build(await this.library(), code, 'new gallery source');
    const list = await this.index();
    const existing = list.find((e) => e.id === adapter.id);
    if (existing && !opts?.silent && !(await this.d.confirm(`Replace ${existing.name}?`, `Version ${existing.version} is installed. The file you picked is version ${adapter.version}.`, 'Replace'))) {
      return null;
    }
    const icon = safeUrl(adapter.icon);
    const info: MediaSourceInfo = {
      id: adapter.id,
      name: adapter.name.slice(0, 80),
      site: adapter.site,
      version: adapter.version.slice(0, 40),
      ...(icon ? { icon } : {}),
      groupLabels: {
        person: typeof adapter.groupLabels?.person === 'string' ? adapter.groupLabels.person.slice(0, 30) : 'People',
        series: typeof adapter.groupLabels?.series === 'string' ? adapter.groupLabels.series.slice(0, 30) : 'Series',
        genre: typeof adapter.groupLabels?.genre === 'string' ? adapter.groupLabels.genre.slice(0, 30) : 'Genres',
      },
      kinds: kindsOf(adapter.kinds),
      ...(streamHeaders(adapter.imageHeaders) ? { imageHeaders: streamHeaders(adapter.imageHeaders) } : {}),
      ...(filterSupportOf(adapter.filters) ? { filters: filterSupportOf(adapter.filters) } : {}),
      ...(signInOf(adapter.signIn) ? { signIn: signInOf(adapter.signIn) } : {}),
      ...(typeof adapter.latestLabel === 'string' && adapter.latestLabel.trim() ? { latestLabel: adapter.latestLabel.trim().slice(0, 30) } : {}),
      ...(typeof adapter.feed === 'function' && feedsOf(adapter.feeds) ? { feeds: feedsOf(adapter.feeds) } : {}),
      ...(typeof adapter.bookmark === 'function' ? { accountSave: true } : {}),
      addedAt: existing?.addedAt ?? this.d.now(),
    };
    const declared = homeKindsOf(adapter.homeFeed);
    const homeDefault = declared && !(declared.videos && declared.photos) ? { homeFeedDefault: declared } : {};
    const file = `media/sources/${adapter.id}.js`;
    this.d.local.mkdirp('media/sources');
    await this.d.local.writeText(file, code);
    const next = [...list.filter((e) => e.id !== adapter.id), { ...info, ...homeDefault, file }];
    await this.d.local.writeText(INDEX, JSON.stringify(next, null, 1));
    this.adapters.set(adapter.id, Promise.resolve(adapter));
    this.d.log('info', `Gallery source added: ${adapter.id} ${adapter.version}`);
    return info;
  }

  /**
   * Every genre of every source that lists genres, merged by name (genreKey). Each source's list is fetched
   * once a day (all pages, up to GENRE_MAX_PAGES) and kept in local media/genres.json; a source that fails
   * keeps its last list, or is skipped (its id is in `failed`).
   */
  private taxonomyCache: { cats: { name: string; description: string }[]; of: Map<string, number>; exclude: string[][] } | null | undefined;
  /**
   * The bundled genre categories (media-sources/genre-map.json from the PC packer): ~30 umbrella tags over every
   * source's genres, keyed by genreKey. -1 = a tag the app never shows. null when the app file has none.
   */
  private taxonomy(): { cats: { name: string; description: string }[]; of: Map<string, number>; exclude: string[][] } | null {
    if (this.taxonomyCache !== undefined) return this.taxonomyCache;
    this.taxonomyCache = null;
    const text = this.d.readBundled?.('genre-map.json') ?? null;
    if (!text) return null;
    try {
      const j = JSON.parse(text) as { categories?: { name?: unknown; description?: unknown }[]; map?: Record<string, unknown>; exclude?: unknown };
      const cats = (Array.isArray(j.categories) ? j.categories : []).slice(0, 60).map((c) => ({ name: typeof c.name === 'string' ? c.name.slice(0, 40) : '?', description: typeof c.description === 'string' ? c.description.slice(0, 120) : '' }));
      const of = new Map<string, number>();
      for (const [tag, v] of Object.entries(j.map ?? {})) {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < -1 || v >= cats.length) continue;
        const k = genreKey(tag);
        if (!k) continue;
        // An excluded spelling wins over a categorised one with the same key.
        if (v === -1 || !of.has(k)) of.set(k, v);
      }
      // Words / phrases excluded in every spelling (genre-exclude.ts adds them to its built-in list).
      const exclude = excludeRules(Array.isArray(j.exclude) ? j.exclude.slice(0, 500) : []);
      this.taxonomyCache = { cats, of, exclude };
    } catch {
      this.d.log('warn', 'media: bundled genre map is not JSON');
    }
    return this.taxonomyCache;
  }

  /** The bundled map's extra excluded words / phrases (genre-exclude.ts). */
  private excludeExtra(): string[][] {
    return this.taxonomy()?.exclude ?? [];
  }

  /** The category index of a genre name (-1 = never shown: genre-exclude.ts or the bundled map), or undefined. */
  private categoryOf(names: string[]): number | undefined {
    const t = this.taxonomy();
    if (names.some((n) => isExcludedGenre(n, t?.exclude))) return -1;
    if (!t) return undefined;
    let found: number | undefined;
    for (const n of names) {
      const v = t.of.get(genreKey(n));
      if (v === -1) return -1;
      if (v !== undefined && found === undefined) found = v;
    }
    return found;
  }

  /**
   * The merged genre list. `opts.compact`: categories carry `memberKeys` (their genres' keys, resolved against
   * `genres` by the UI) instead of full copies of every member (which doubled a ~3 MB answer). `opts.since`: the
   * `version` the UI already holds; when nothing changed the answer is `{ unchanged: true }` with empty lists (a
   * reopen costs ~100 bytes instead of megabytes). The merged index is computed once and kept until a source's list,
   * a merge, a hidden genre or the AI filter changes.
   */
  async genres(refresh = false, opts?: { compact?: unknown; since?: unknown }): Promise<GenresResult> {
    const list = (await this.sources()).filter((s) => s.kinds.includes('genre'));
    this.genreCache ??= await this.readJson<NonNullable<MediaService['genreCache']>>(this.d.local, GENRES, {});
    const cache = this.genreCache;
    const failed: string[] = [];
    let changed = false;
    await Promise.all(
      list.map(async (s) => {
        const c = cache[s.id];
        if (!refresh && c && c.version === s.version && this.d.now() - c.at < GENRE_TTL_MS) return;
        try {
          const items: { group: MediaGroupRef; count?: number }[] = [];
          const adapter = await this.adapter(s.id);
          for (let p = 1; p <= GENRE_MAX_PAGES; p++) {
            const res = cleanPage(await adapter.groups('genre', p), cleanGroup, Number.POSITIVE_INFINITY);
            for (const g of res.items) items.push({ group: { kind: 'genre', id: g.id, name: g.name }, ...(g.count !== undefined ? { count: g.count } : {}) });
            if (!res.hasNext) break;
          }
          cache[s.id] = { at: this.d.now(), version: s.version, items };
          changed = true;
        } catch (err) {
          this.d.log('warn', `media: genres of ${s.id} failed: ${String(err)}`);
          if (!c) failed.push(s.id);
        }
      }),
    );
    for (const id of Object.keys(cache)) {
      if (list.some((s) => s.id === id)) continue;
      delete cache[id];
      changed = true;
    }
    if (changed) {
      this.d.local.mkdirp('media');
      await this.d.local.writeText(GENRES, JSON.stringify(cache));
    }
    const aliases = await this.genreAliases();
    const prefsNow = await this.prefs();
    const { hideAi } = prefsNow;
    const hiddenGenres = new Set(prefsNow.hidden.filter((h) => h.kind === 'genre').map((h) => hideKey(h.name)));
    // The genre map and the excluded tags are part of it: a new app file with a changed map is a new list for a UI
    // that kept the old one (`since`).
    const tax = this.taxonomy();
    const taxSig = `${EXCLUDE_RULES_VERSION}:${tax ? `${tax.cats.length}/${tax.of.size}/${[...tax.of.values()].filter((v) => v === -1).length}/${tax.exclude.length}` : '-'}`;
    const sig = [JSON.stringify(aliases), hideAi ? 1 : 0, [...hiddenGenres].sort().join(''), list.map((s) => `${s.id}@${s.version}@${cache[s.id]?.at ?? 0}`).join(','), taxSig].join('');
    if (this.genreIndex?.sig !== sig) this.genreIndex = { sig, version: shortHash(sig), ...this.mergeGenres(list, cache, aliases, hideAi, hiddenGenres) };
    const ix = this.genreIndex;
    const sources = list.map((s) => s.id);
    if (!refresh && typeof opts?.since === 'string' && opts.since === ix.version) return { genres: [], categories: [], sources, failed, version: ix.version, unchanged: true };
    const compact = opts?.compact === true;
    const categories = ix.categories.map((c) => (compact ? c.entry : { ...c.entry, members: c.members }));
    return { genres: ix.genres, categories, sources, failed, version: ix.version };
  }

  private genreIndex: { sig: string; version: string; genres: GenreEntry[]; categories: { entry: GenreEntry & { memberKeys: string[] }; members: GenreEntry[] }[] } | null = null;

  /** Every source's genres merged by key (the user's merges applied), tidied, filtered and grouped into categories. */
  private mergeGenres(
    list: MediaSourceInfo[],
    cache: NonNullable<MediaService['genreCache']>,
    aliases: Record<string, string>,
    hideAi: boolean,
    hiddenGenres: Set<string>,
  ): { genres: GenreEntry[]; categories: { entry: GenreEntry & { memberKeys: string[] }; members: GenreEntry[] }[] } {
    const merged = new Map<string, GenreEntry & { total: number; names: Map<string, number> }>();
    for (const s of list) {
      for (const it of cache[s.id]?.items ?? []) {
        const key = mergedKey(genreKey(it.group.name), aliases);
        if (!key) continue;
        let e = merged.get(key);
        if (!e) merged.set(key, (e = { key, name: it.group.name, sources: [], total: 0, names: new Map() }));
        const name = it.group.name.trim();
        e.names.set(name, (e.names.get(name) ?? 0) + (it.count ?? 1));
        // A source with two spellings of one genre: keep the bigger one (it has the posts).
        const have = e.sources.findIndex((x) => x.sourceId === s.id);
        if (have >= 0) {
          const old = e.sources[have];
          if (old && (it.count ?? 0) > (old.count ?? 0)) {
            e.total += (it.count ?? 0) - (old.count ?? 0);
            e.sources[have] = { sourceId: s.id, group: it.group, ...(it.count !== undefined ? { count: it.count } : {}) };
          }
          continue;
        }
        e.sources.push({ sourceId: s.id, group: it.group, ...(it.count !== undefined ? { count: it.count } : {}) });
        e.total += it.count ?? 0;
      }
    }
    // Each genre's category is looked up once (it used to be twice, every name and alias re-keyed each time).
    const catOf = new Map<string, number | undefined>();
    const genres = [...merged.values()]
      .sort((a, b) => b.sources.length - a.sources.length || b.total - a.total || byName(a.name, b.name))
      .map(({ total: _t, names, ...g }) => {
        const byUse = [...names.entries()].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).map(([n]) => n);
        const name = tidyGenreName(byUse[0] ?? g.name);
        const aka = [...new Set(byUse.slice(1).map(tidyGenreName))].filter((n) => n.toLowerCase() !== name.toLowerCase());
        const out: GenreEntry = { ...g, name, ...(aka.length ? { aka: aka.slice(0, 12) } : {}) };
        catOf.set(out.key, this.categoryOf([out.name, ...(out.aka ?? [])]));
        return out;
      })
      .filter((g) => catOf.get(g.key) !== -1 && !(hideAi && isAiTag(g.name)) && !hiddenGenres.has(hideKey(g.name)));
    // Categories: each holds its genres; a category's row per source is that source's biggest genre in it.
    const t = this.taxonomy();
    const categories: { entry: GenreEntry & { memberKeys: string[] }; members: GenreEntry[] }[] = [];
    if (t) {
      const buckets = t.cats.map(() => [] as GenreEntry[]);
      for (const g of genres) {
        const c = catOf.get(g.key);
        if (c !== undefined && c >= 0) buckets[c]?.push(g);
      }
      t.cats.forEach((cat, i) => {
        const members = buckets[i] ?? [];
        if (!members.length) return;
        const best = new Map<string, GenreEntry['sources'][number]>();
        for (const m of members)
          for (const s of m.sources) {
            const have = best.get(s.sourceId);
            if (!have || (s.count ?? 0) > (have.count ?? 0)) best.set(s.sourceId, s);
          }
        categories.push({ entry: { key: `cat:${i}`, name: cat.name, ...(cat.description ? { description: cat.description } : {}), sources: [...best.values()], memberKeys: members.map((m) => m.key) }, members });
      });
      categories.sort((a, b) => b.entry.sources.length - a.entry.sources.length || b.members.length - a.members.length);
    }
    return { genres, categories };
  }

  private async genreAliases(): Promise<Record<string, string>> {
    const a = await this.readJson<Record<string, string>>(this.d.local, GENRE_ALIASES, {});
    return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
  }

  /** The user merges one genre into another (both by key); `into` null undoes every merge into or from `from`. */
  async genreMerge(from: unknown, into: unknown): Promise<{ ok: true }> {
    const f = str(from, 'from');
    const aliases = await this.genreAliases();
    if (into === null) {
      delete aliases[f];
      for (const k of Object.keys(aliases)) if (aliases[k] === f) delete aliases[k];
    } else {
      const t = str(into, 'into');
      if (t === f) throw invalid('A genre cannot be merged into itself');
      if (mergedKey(t, aliases) === f) throw invalid('That genre is already merged into this one');
      // Everything merged into `from` follows it.
      for (const k of Object.keys(aliases)) if (aliases[k] === f) aliases[k] = t;
      aliases[f] = t;
    }
    this.d.local.mkdirp('media');
    await this.d.local.writeText(GENRE_ALIASES, JSON.stringify(aliases));
    return { ok: true };
  }

  /** The genre keys merged into `key` by the user (for Split Back Out). */
  async genreMergedInto(key: unknown): Promise<string[]> {
    const k = str(key, 'key');
    const aliases = await this.genreAliases();
    return Object.keys(aliases).filter((x) => aliases[x] === k);
  }

  /** An image that needs the source's headers, as base64 (the UI turns it into a blob URL). */
  async image(sourceId: string, url: unknown): Promise<{ type: string; base64: string }> {
    const u = mediaUrl(url);
    if (!u) throw invalid('That is not an image address');
    const entry = (await this.index()).find((e) => e.id === sourceId);
    if (!entry) throw Object.assign(new Error('This gallery source is not installed'), { code: 'NOT_FOUND' });
    const r = await this.d.getBytes(u, entry.imageHeaders ?? {});
    if (r.status < 200 || r.status >= 300) throw new Error(`The image answered ${r.status}`);
    const ct = Object.entries(r.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    const type = ct.split(';')[0]?.trim().toLowerCase() ?? '';
    if (!/^image\/(?:jpeg|png|webp|gif|avif|heic|bmp)$/.test(type)) throw new Error('The site did not send an image');
    if (r.base64.length > MAX_IMAGE_BASE64) throw new Error('That image is too big');
    return { type, base64: r.base64 };
  }

  async remove(sourceId: string): Promise<{ removed: boolean }> {
    const list = await this.index();
    const entry = list.find((e) => e.id === sourceId);
    if (!entry) return { removed: false };
    await this.d.local.writeText(INDEX, JSON.stringify(list.filter((e) => e.id !== sourceId), null, 1));
    try {
      this.d.local.remove(entry.file);
    } catch {
      // already gone
    }
    this.adapters.delete(sourceId);
    const s = await this.loadState();
    s.follows = s.follows.filter((f) => f.sourceId !== sourceId);
    s.history = s.history.filter((h) => h.sourceId !== sourceId);
    if (s.accountSynced?.[sourceId]) delete s.accountSynced[sourceId];
    await this.saveState('state', 'history', 'progress', 'synced');
    return { removed: true };
  }

  async latest(sourceId: string, p: unknown, filter: unknown, filters?: unknown, lane?: unknown): Promise<MediaListPage> {
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const a = await this.adapter(sourceId);
    // A source whose main list is my account feed (latestLabel, e.g. Following) keeps its own order.
    const plan = a.latestLabel ? { site: forSite(f, a, 'latest'), popular: false } : await this.popularPlan(a, f, 'latest');
    const res = cleanPage(await a.latest(page(p), siteKind(kind), plan.site), cleanPost);
    return this.ordered(plan.popular, await this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) }, lane));
  }

  /** No sort picked and "most popular first" on: ask the site for its most viewed (else top rated) posts. */
  private async popularPlan(a: MediaAdapter, f: MediaFilters, entry: MediaSortEntry): Promise<{ site: MediaFilters; popular: boolean }> {
    const site = forSite(f, a, entry);
    if (f.sort || a.keepsOrder === true || (await this.prefs()).searchOrder !== 'popular') return { site, popular: false };
    const sorts = siteSortsOf(a, entry);
    const pick = sorts.includes('views') ? 'views' : sorts.includes('rating') ? 'rating' : undefined;
    return { site: pick ? { ...site, sort: pick } : site, popular: true };
  }

  /** Orders a page by views, then rating, when most-popular-first applies. */
  private ordered<T extends MediaPage<MediaPost>>(popular: boolean, res: T): T {
    return popular ? { ...res, items: byPopularity(res.items) } : res;
  }

  /**
   * The filters on a page. With a length filter on, videos the list shows no length for get it from their post page
   * (remembered in media/durations.json; at most DURATION_LOOKUPS reads per page, 3 at a time). Once a page has known
   * lengths, a video whose length stays unknown is left out, so the filter means what it says.
   */
  private async filtered(sourceId: string, a: MediaAdapter, res: MediaPage<MediaPost>, f: MediaFilters, lane?: unknown, ms?: number, stop?: () => boolean, budget?: number): Promise<MediaListPage> {
    const ctl = this.lookupCtl(lane, ms, stop);
    try {
      const out = await this.filteredIn(sourceId, a, res, f, ctl, budget);
      // Every listed post is a For You candidate (taste.ts pool: the last 7 days, at most 2,000).
      void this.taste.noteListed(sourceId, out.items).catch(() => undefined);
      return out;
    } finally {
      ctl.end();
    }
  }

  /**
   * One list page's post-page lookups: they stop starting new reads once the time budget (limits.lookupMs, ~1.2 s) is
   * spent or a newer request in the same lane (or media.cancel) makes this one stale. Reads already running finish
   * in the background and are remembered (a later page or media.photoCounts / media.lengths picks them up).
   */
  private lookupCtl(lane: unknown, ms?: number, stop?: () => boolean): LookupCtl {
    const name = typeof lane === 'string' && lane ? lane.slice(0, 200) : null;
    const gen = name ? this.bumpLane(name) : 0;
    const t = this.d.timer;
    let timedOut = false;
    let id: number | undefined;
    let wake: (() => void) | undefined;
    const deadline = t
      ? new Promise<void>((resolve) => {
          wake = resolve;
          id = t.set(ms ?? this.limit('lookupMs'), () => {
            timedOut = true;
            resolve();
          });
        })
      : null;
    const ctl: LookupCtl = {
      over: () => timedOut || (name !== null && this.lanes.get(name) !== gen) || stop?.() === true,
      wait: async (p) => {
        await (deadline ? Promise.race([p, deadline]) : p);
      },
      end: () => {
        if (id !== undefined) t?.clear(id);
        wake?.();
        ctl.ended = true;
      },
      ended: false,
    };
    return ctl;
  }

  /** Lookups for one page, 3 at a time, under the page's control; returns once done or the budget is over. */
  private async runLookups(todo: MediaPost[], ctl: LookupCtl, job: (x: MediaPost) => Promise<void>, what: string, workers = 3): Promise<void> {
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < todo.length && !ctl.over()) {
        const x = todo[i++] as MediaPost;
        try {
          await job(x);
        } catch (err) {
          this.d.log('warn', `media: ${what}: ${String(err)}`);
        }
        // Finished after its page went back: what it learned is written with the next batch.
        if (ctl.ended) void this.scheduleBatch();
      }
    };
    await ctl.wait(Promise.all(Array.from({ length: Math.max(1, workers) }, () => worker())));
  }

  private lanes = new Map<string, number>();

  private bumpLane(name: string): number {
    const gen = (this.lanes.get(name) ?? 0) + 1;
    this.lanes.delete(name);
    this.lanes.set(name, gen);
    while (this.lanes.size > 200) this.lanes.delete(this.lanes.keys().next().value as string);
    return gen;
  }

  /** The UI left a list (back, another chip): its post-page lookups stop starting new reads. */
  cancel(lane: unknown): { cancelled: boolean } {
    if (typeof lane !== 'string') return { cancelled: false };
    const name = lane.slice(0, 200);
    let hit = false;
    // A media.list gather in this lane stops after the page it is reading (its buffer is kept; asking again resumes).
    const key = this.listLanes.get(name);
    const g = key ? this.gathers.get(key) : undefined;
    if (g && !g.ended && !g.paused) {
      g.paused = true;
      hit = true;
      this.wake(g);
    }
    for (const l of [...this.lanes.keys()]) {
      if (l !== name && !l.startsWith(`${name}#`)) continue;
      this.bumpLane(l);
      hit = true;
    }
    return { cancelled: hit };
  }

  private async filteredIn(sourceId: string, a: MediaAdapter, res: MediaPage<MediaPost>, f: MediaFilters, ctl: LookupCtl, budgetOverride?: number): Promise<MediaListPage> {
    // A length range the site filters itself (filters.duration declared) needs no post-page reads here.
    const lengthRange = (f.minMinutes !== undefined || f.maxMinutes !== undefined) && filterSupportOf(a.filters)?.duration !== true;
    const wantsLength = lengthRange || f.sort === 'longest' || f.sort === 'shortest';
    const known = await this.knownDurations();
    for (const x of res.items) {
      if (x.durationSec !== undefined) this.rememberDuration(sourceId, x.id, x.durationSec);
      else {
        const d = known.get(`${sourceId}|${x.id}`);
        if (d !== undefined) x.durationSec = d;
      }
    }
    const heights = await this.knownHeights();
    const truths = await this.knownTruth();
    for (const x of res.items) {
      if (!x.hasVideo) continue;
      if (x.height !== undefined) this.rememberHeight(sourceId, x.id, x.height);
      else {
        const h = heights.get(postKey(sourceId, x.id));
        if (h !== undefined) x.height = h;
      }
      applyTruth(x, truths.get(postKey(sourceId, x.id)));
    }
    const counts = await this.knownPhotoCounts();
    for (const x of res.items) {
      if (!x.hasVideo) continue;
      if (x.photoCount !== undefined) this.rememberPhotoCount(sourceId, x.id, x.photoCount);
      else {
        const c = counts.get(`${sourceId}|${x.id}`);
        if (c !== undefined) x.photoCount = c;
      }
    }
    // Post pages this adapter lets the app open for this page (0 = its lists carry all it knows).
    const budget = budgetOverride ?? lookupBudgetOf(a, DURATION_LOOKUPS);
    // As many reads at once as the source's pacing allows (it queues the rest, in page order).
    const workers = Math.max(3, this.rates.get(a)?.window() ?? 3);
    // Posts whose check didn't finish in time (or was cancelled): left out of the page, handed back as `pending`.
    let unchecked: MediaPost[] = [];
    if (f.type === 'both' && budget > 0) {
      // Lists rarely say whether a video post has photos too: read the post pages (remembered).
      const todo = res.items.filter((x) => x.hasVideo && x.photoCount === undefined).slice(0, budget);
      await this.runLookups(
        todo,
        ctl,
        async (x) => {
          // Learned meanwhile (another page or list had the same post): no second read.
          const c = this.photoCounts?.get(postKey(sourceId, x.id));
          if (c !== undefined) {
            x.photoCount = c;
            return;
          }
          const d = await this.postOnce(sourceId, a, x.id);
          x.photoCount = d.photos.length;
          this.rememberPhotoCount(sourceId, x.id, d.photos.length);
          if (x.durationSec === undefined && d.durationSec !== undefined) {
            x.durationSec = d.durationSec;
            this.rememberDuration(sourceId, x.id, d.durationSec);
          }
        },
        `photos of a ${sourceId} post not found`,
        workers,
      );
      if (ctl.over()) unchecked = todo.filter((x) => x.photoCount === undefined);
    }
    if (wantsLength) {
      const todo = res.items.filter((x) => x.hasVideo && x.durationSec === undefined).slice(0, budget);
      await this.runLookups(
        todo,
        ctl,
        async (x) => {
          const k = this.durations?.get(postKey(sourceId, x.id));
          const d = k ?? (await this.lengthOnce(sourceId, a, x.id));
          if (d === undefined) return;
          x.durationSec = d;
          this.rememberDuration(sourceId, x.id, d);
        },
        `length of a ${sourceId} post not found`,
        workers,
      );
      if (lengthRange && res.items.some((x) => x.hasVideo && x.durationSec !== undefined)) {
        if (ctl.over()) unchecked = [...new Set([...unchecked, ...todo.filter((x) => x.durationSec === undefined)])];
        res = { ...res, items: res.items.filter((x) => !x.hasVideo || x.durationSec !== undefined) };
      }
    }
    await this.scheduleBatch();
    const prefs = await this.prefs();
    const hid = prefs.hidden.length ? this.hiddenTest(prefs, sourceId) : null;
    const extra = this.excludeExtra();
    const unmarked = await this.unmarkedTest(sourceId);
    const shown = (x: MediaPost): boolean => !hasExcludedGenre(x, extra) && !(prefs.hideAi && isAiMade(x)) && !(hid && (x.groups ?? []).some(hid)) && !unmarked(x);
    res = { ...res, items: res.items.filter(shown) };
    const out: MediaListPage = applyFilters(res, f, this.d.now());
    const kept = new Set(out.items);
    const pending = unchecked.filter((x) => !kept.has(x) && shown(x));
    return pending.length ? { ...out, pending } : out;
  }

  /**
   * Lengths of videos a list showed none for (tiles on screen ask): remembered ones at once, the rest read from
   * their post pages (at most LENGTHS_PER_CALL a call, 3 at a time) and remembered in media/durations.json.
   */
  async lengths(sourceId: string, ids: unknown): Promise<Record<string, number>> {
    const list = (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300).slice(0, LENGTHS_PER_CALL);
    const known = await this.knownDurations();
    const out: Record<string, number> = {};
    const todo: string[] = [];
    for (const id of list) {
      const d = known.get(`${sourceId}|${id}`);
      if (d !== undefined) out[id] = d;
      else todo.push(id);
    }
    // A source whose posts keep giving no length (not even from the video) is left alone this session.
    if (!todo.length || (this.noLengths.get(sourceId) ?? 0) >= 6) return out;
    // Background work: each post read waits while one of the owner's calls to this source runs (net/memo.ts).
    const a = background(await this.adapter(sourceId));
    // An adapter whose lists carry every length it knows (lookupBudget 0) is never asked to open posts for them.
    todo.splice(lookupBudgetOf(a, LENGTHS_PER_CALL));
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < todo.length) {
        const id = todo[i++] as string;
        if ((this.noLengths.get(sourceId) ?? 0) >= 6) return;
        try {
          const d = await this.lengthOf(a, id);
          if (d !== undefined) {
            out[id] = d;
            this.rememberDuration(sourceId, id, d);
            this.noLengths.set(sourceId, 0);
          } else this.noLengths.set(sourceId, (this.noLengths.get(sourceId) ?? 0) + 1);
        } catch (err) {
          this.d.log('warn', `media: length of ${sourceId} post not found: ${String(err)}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await this.scheduleBatch();
    return out;
  }

  /**
   * Photo counts of video posts a list didn't say (the UI's "Both" fill-in for a page's `pending` posts): remembered
   * ones at once, the rest read from their post pages (at most LENGTHS_PER_CALL a call, within the adapter's budget).
   */
  async photoCountsOf(sourceId: string, ids: unknown): Promise<Record<string, number>> {
    const list = (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300).slice(0, LENGTHS_PER_CALL);
    const known = await this.knownPhotoCounts();
    await this.knownDurations();
    const out: Record<string, number> = {};
    const todo: string[] = [];
    for (const id of list) {
      const c = known.get(postKey(sourceId, id));
      if (c !== undefined) out[id] = c;
      else todo.push(id);
    }
    if (!todo.length) return out;
    const a = background(await this.adapter(sourceId));
    todo.splice(lookupBudgetOf(a, LENGTHS_PER_CALL));
    let i = 0;
    const worker = async (): Promise<void> => {
      while (i < todo.length) {
        const id = todo[i++] as string;
        try {
          const d = cleanDetail(await a.post(id));
          out[id] = d.photos.length;
          this.rememberPhotoCount(sourceId, id, d.photos.length);
          if (d.durationSec !== undefined) this.rememberDuration(sourceId, id, d.durationSec);
        } catch (err) {
          this.d.log('warn', `media: photos of a ${sourceId} post not found: ${String(err)}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    await this.scheduleBatch();
    return out;
  }

  /**
   * Resolutions (shorter side) of videos a list showed none for (owner 2026-12-11: every video tile shows one): the
   * remembered ones at once, the rest from their post pages, else read from the first video (probe.ts), at most
   * LENGTHS_PER_CALL a call within the adapter's budget, 3 at a time. Remembered in media/heights.json and copied into
   * the Saved entries of those posts (so Saved, its backup and its tiles keep it).
   */
  async heights(sourceId: string, ids: unknown): Promise<Record<string, number>> {
    const list = (Array.isArray(ids) ? ids : []).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length < 300).slice(0, LENGTHS_PER_CALL);
    const known = await this.knownHeights();
    const truths = await this.knownTruth();
    await this.knownDurations();
    const out: Record<string, number> = {};
    const todo: string[] = [];
    for (const id of list) {
      const h = truths.get(postKey(sourceId, id))?.h ?? known.get(postKey(sourceId, id));
      if (h !== undefined) out[id] = h;
      else todo.push(id);
    }
    if (todo.length && (this.noHeights.get(sourceId) ?? 0) < 6) {
      const a = background(await this.adapter(sourceId));
      todo.splice(lookupBudgetOf(a, LENGTHS_PER_CALL));
      let i = 0;
      const worker = async (): Promise<void> => {
        while (i < todo.length && (this.noHeights.get(sourceId) ?? 0) < 6) {
          const id = todo[i++] as string;
          try {
            const d = await this.postOnce(sourceId, a, id);
            if (d.durationSec !== undefined) this.rememberDuration(sourceId, id, d.durationSec);
            let h = d.height;
            const v = d.videos[0];
            if (h === undefined && v) {
              const facts = await probeFacts(cleanStream(await a.resolveVideo(v.ref)), { get: (u, hd) => this.d.get(u, hd), getBytes: (u, hd) => this.d.getBytes(u, hd) });
              h = facts.height;
              if (facts.durationSec !== undefined && d.durationSec === undefined) this.rememberDuration(sourceId, id, facts.durationSec);
            }
            if (h !== undefined) {
              out[id] = h;
              this.rememberHeight(sourceId, id, h);
              this.noHeights.set(sourceId, 0);
            } else this.noHeights.set(sourceId, (this.noHeights.get(sourceId) ?? 0) + 1);
          } catch (err) {
            this.d.log('warn', `media: resolution of a ${sourceId} post not found: ${String(err)}`);
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    }
    await this.keepHeightsInSaved(sourceId, out);
    await this.scheduleBatch();
    return out;
  }

  /** Saved entries of `sourceId` without a height get the ones just found. */
  private async keepHeightsInSaved(sourceId: string, found: Record<string, number>): Promise<void> {
    if (!Object.keys(found).length) return;
    const s = await this.loadState();
    let changed = false;
    for (const x of s.saved ?? []) {
      const h = x.sourceId === sourceId && x.post.height === undefined ? found[x.post.id] : undefined;
      if (h === undefined) continue;
      x.post.height = h;
      changed = true;
    }
    if (changed) await this.saveState('saved');
  }

  private async knownHeights(): Promise<Map<string, number>> {
    if (!this.heightsMap) {
      this.heightsMap = factsFrom(await this.readJson<unknown>(this.d.local, HEIGHTS, {}));
      if (this.d.local.exists(OLD_HEIGHTS)) {
        this.d.local.remove(OLD_HEIGHTS);
        const s = await this.loadState();
        let changed = false;
        for (const x of s.saved ?? [])
          if (x.post.height !== undefined) {
            delete x.post.height;
            changed = true;
          }
        if (changed) await this.saveState('saved');
      }
    }
    return this.heightsMap;
  }

  private rememberHeight(sourceId: string, postId: string, h: number): void {
    const m = this.heightsMap;
    if (!m || !Number.isFinite(h) || h <= 0) return;
    const k = postKey(sourceId, postId);
    if (m.get(k) === h) return;
    m.delete(k);
    m.set(k, Math.round(h));
    while (m.size > MAX_DURATIONS) m.delete(m.keys().next().value as string);
    this.heightsDirty = true;
  }

  /** One post's video length: the post page's, else read from its first video (probe.ts). */
  /** One read of a post page at a time per post (pages read in parallel may share posts). */
  private postReads = new Map<string, Promise<MediaPostDetail>>();
  private lengthReads = new Map<string, Promise<number | undefined>>();

  private postOnce(sourceId: string, a: MediaAdapter, id: string): Promise<MediaPostDetail> {
    const k = postKey(sourceId, id);
    let p = this.postReads.get(k);
    if (!p) {
      p = a
        .post(id)
        .then(cleanDetail)
        .finally(() => this.postReads.delete(k));
      this.postReads.set(k, p);
    }
    return p;
  }

  private lengthOnce(sourceId: string, a: MediaAdapter, id: string): Promise<number | undefined> {
    const k = postKey(sourceId, id);
    let p = this.lengthReads.get(k);
    if (!p) {
      p = this.lengthOf(a, id).finally(() => this.lengthReads.delete(k));
      this.lengthReads.set(k, p);
    }
    return p;
  }

  private async lengthOf(a: MediaAdapter, id: string): Promise<number | undefined> {
    const detail = cleanDetail(await a.post(id));
    if (detail.durationSec !== undefined) return detail.durationSec;
    const v = detail.videos[0];
    if (!v) return undefined;
    const stream = cleanStream(await a.resolveVideo(v.ref));
    return probeLength(stream, { get: (u, h) => this.d.get(u, h), getBytes: (u, h) => this.d.getBytes(u, h) });
  }


  /**
   * Copies the user's account bookmarks (sources with bookmark() and a 'bookmarks' list) into Saved: newest
   * first, each post once. Pages until a page brings nothing new (first run: up to 25 pages, stopping after 2
   * pages in a row with nothing new). A page that fails (rate limit, signed out, offline) ends that source's run
   * at once, keeping what it found. At most once a minute unless `force`; one run at a time.
   */
  async syncAccountSaves(force: unknown): Promise<{ added: number }> {
    if (this.syncRun) return this.syncRun;
    if (force !== true && this.d.now() - this.syncAt < 60_000) return { added: 0 };
    this.syncRun = (async () => {
      let added = 0;
      try {
        for (const info of await this.sources()) {
          if (!info.accountSave || !info.feeds?.some((f) => f.id === 'bookmarks') || info.signedIn === false) continue;
          added += await this.syncSource(info.id).catch(() => 0);
        }
      } finally {
        this.syncAt = this.d.now();
        this.syncRun = undefined;
      }
      return { added };
    })();
    return this.syncRun;
  }

  private syncRun: Promise<{ added: number }> | undefined;
  private syncAt = 0;

  private async syncSource(sourceId: string): Promise<number> {
    // Background: waits while one of the owner's calls to this source runs.
    const a = background(await this.adapter(sourceId));
    if (typeof a.feed !== 'function') return 0;
    const s = await this.loadState();
    const done = new Set(s.accountSynced?.[sourceId] ?? []);
    const first = done.size === 0;
    const fresh: MediaPost[] = [];
    const seen = new Set<string>();
    let failed = false;
    let empty = 0;
    for (let pg = 1; pg <= (first ? SYNC_FIRST_PAGES : SYNC_PAGES); pg++) {
      let res: MediaPage<MediaPost>;
      try {
        res = cleanPage(await a.feed('bookmarks', pg, 'all', {}), cleanPost, Number.POSITIVE_INFINITY);
      } catch (err) {
        // A rate limit (or any failure) ends this run: no more pages until the next sync.
        this.d.log('warn', `media: account bookmarks of ${sourceId} stopped at page ${pg}: ${String(err)}`);
        failed = true;
        break;
      }
      const news = res.items.filter((x) => !done.has(x.id) && !seen.has(x.id));
      for (const x of news) {
        seen.add(x.id);
        fresh.push(x);
      }
      empty = news.length ? 0 : empty + 1;
      if (!res.hasNext || empty >= (first ? SYNC_FIRST_EMPTY_STOP : 1)) break;
    }
    if (!fresh.length) return 0;
    const st = await this.loadState();
    const have = new Set((st.saved ?? []).filter((x) => x.sourceId === sourceId).map((x) => x.post.id));
    const now = this.d.now();
    const adds: SavedEntry[] = fresh
      .filter((p) => !have.has(p.id))
      .map((p, i) => {
        const keep: SavedEntry['post'] = { id: p.id, title: p.title, hasVideo: p.hasVideo };
        if (p.cover) keep.cover = p.cover;
        if (p.durationSec !== undefined) keep.durationSec = p.durationSec;
        if (p.height !== undefined) keep.height = p.height;
        if (p.photoCount !== undefined) keep.photoCount = p.photoCount;
        return { sourceId, post: keep, at: now - i };
      });
    st.saved = [...adds, ...(st.saved ?? [])].sort((x, y) => y.at - x.at).slice(0, MAX_SAVED);
    // A run that stopped on an error marks nothing as copied: the next run pages over these again (Saved keeps
    // one copy of each) and goes on past where this one stopped.
    if (!failed) st.accountSynced = { ...(st.accountSynced ?? {}), [sourceId]: [...done, ...fresh.map((p) => p.id)].slice(-20_000) };
    await this.saveState('saved', 'synced');
    return adds.length;
  }

  /** Bookmarks or un-bookmarks a post on the user's own account on the source's site (sources with bookmark()). */
  async accountBookmark(sourceId: string, postId: string, on: unknown): Promise<{ saved: boolean }> {
    const a = await this.adapter(sourceId);
    if (typeof a.bookmark !== 'function') throw invalid(`${a.name} has no account bookmarks`);
    const want = on === true;
    await a.bookmark(postId, want);
    return { saved: want };
  }

  /** Hide or unhide a person/series (this source) or a genre (every source). */
  async hide(sourceId: string, group: unknown, on: unknown): Promise<HiddenEntry[]> {
    const g = groupRef(group);
    const p = { ...(await this.prefs()) };
    const same = (h: HiddenEntry): boolean => (g.kind === 'genre' ? h.kind === 'genre' && hideKey(h.name) === hideKey(g.name) : h.kind === g.kind && h.sourceId === sourceId && h.id === g.id);
    const rest = p.hidden.filter((h) => !same(h));
    p.hidden = on === true ? [{ kind: g.kind, name: g.name.slice(0, 200), ...(g.kind === 'genre' ? {} : { sourceId, id: g.id }) }, ...rest] : rest;
    await this.setPrefsRaw(p);
    return p.hidden;
  }

  /**
   * Settings › ERO › Home Feed (media.setHomeFeed): which kinds of a source's posts go into ERO › Home's merged grid.
   * `videos` / `photos` left out keep their current value (`on` sets both: the first call format). Stored by id in
   * prefs, so it holds through an update or a reinstall and over the adapter's default; the source stays in Search All,
   * Following, Continue Watching, Saved and the feeds.
   */
  async setHomeFeed(sourceId: string, args: { videos?: unknown; photos?: unknown; on?: unknown }): Promise<{ sourceId: string; homeFeed: HomeKinds }> {
    const entry = sourceId ? (await this.index()).find((e) => e.id === sourceId) : undefined;
    if (!entry) throw invalid('No such gallery source');
    const p = { ...(await this.prefs()) };
    const cur = p.home[sourceId] ?? homeKindsOf(entry.homeFeedDefault) ?? HOME_ALL;
    const both = typeof args.on === 'boolean' ? args.on : undefined;
    const next: HomeKinds = {
      videos: typeof args.videos === 'boolean' ? args.videos : (both ?? cur.videos),
      photos: typeof args.photos === 'boolean' ? args.photos : (both ?? cur.photos),
    };
    p.home = { ...p.home, [sourceId]: next };
    await this.setPrefsRaw(p);
    return { sourceId, homeFeed: next };
  }

  /** Whether a group is on my Hidden list. */
  private hiddenTest(prefs: MediaPrefs, sourceId: string): (g: { kind: string; id?: string; name: string }) => boolean {
    if (!prefs.hidden.length) return () => false;
    const genres = new Set(prefs.hidden.filter((h) => h.kind === 'genre').map((h) => hideKey(h.name)));
    const ids = new Set(prefs.hidden.filter((h) => h.kind !== 'genre' && h.sourceId === sourceId).map((h) => `${h.kind}|${h.id}`));
    return (g) => (g.kind === 'genre' ? genres.has(hideKey(g.name)) : ids.has(`${g.kind}|${g.id}`));
  }

  private async setPrefsRaw(p: MediaPrefs): Promise<void> {
    this.prefsCache = p;
    this.d.local.mkdirp('media');
    await this.d.local.writeText(PREFS, JSON.stringify(p));
  }

  private prefsCache: MediaPrefs | null = null;
  async prefs(): Promise<MediaPrefs> {
    if (!this.prefsCache) {
      const raw = await this.readJson<Partial<MediaPrefs>>(this.d.local, PREFS, {});
      this.prefsCache = {
        hideAi: raw?.hideAi !== false,
        upscale: raw?.upscale !== false,
        feedEnd: raw?.feedEnd === 'loop' || raw?.feedEnd === 'shuffle' ? raw.feedEnd : 'next',
        searchOrder: raw?.searchOrder === 'match' ? 'match' : 'popular',
        videoQuality: raw?.videoQuality === 'always' || raw?.videoQuality === 'auto' ? raw.videoQuality : 'wifi',
        saveAt60: raw?.saveAt60 !== false,
        autoUpgrade60: raw?.autoUpgrade60 !== false,
        hidden: Array.isArray(raw?.hidden) ? raw.hidden.filter((h) => h && typeof h.name === 'string' && GROUP_KINDS.includes(h.kind)).slice(0, 2000) : [],
        home: homeChoices(raw),
      };
    }
    return this.prefsCache;
  }
  async setPrefs(patch: unknown): Promise<MediaPrefs> {
    const p = { ...(await this.prefs()) };
    const o = patch && typeof patch === 'object' ? (patch as Partial<MediaPrefs>) : {};
    if (typeof o.hideAi === 'boolean') p.hideAi = o.hideAi;
    if (typeof o.upscale === 'boolean') p.upscale = o.upscale;
    if (o.feedEnd === 'loop' || o.feedEnd === 'next' || o.feedEnd === 'shuffle') p.feedEnd = o.feedEnd;
    if (o.searchOrder === 'popular' || o.searchOrder === 'match') p.searchOrder = o.searchOrder;
    if (o.videoQuality === 'wifi' || o.videoQuality === 'always' || o.videoQuality === 'auto') p.videoQuality = o.videoQuality;
    if (typeof o.saveAt60 === 'boolean') p.saveAt60 = o.saveAt60;
    if (typeof o.autoUpgrade60 === 'boolean') p.autoUpgrade60 = o.autoUpgrade60;
    this.prefsCache = p;
    this.d.local.mkdirp('media');
    await this.d.local.writeText(PREFS, JSON.stringify(p));
    return p;
  }

  private noLengths = new Map<string, number>();
  /**
   * Lengths for list tiles that show none (the UI asks for the tiles on screen): remembered ones, else read from up
   * to 8 post pages, 3 at a time. A source whose post pages carry no length stops being asked for this session
   * after 6 misses in a row.
   */
  /** Kept for older UI builds: the same as lengths(). */
  async durationsOf(sourceId: string, ids: unknown): Promise<Record<string, number>> {
    return this.lengths(sourceId, ids);
  }


  private async knownPhotoCounts(): Promise<Map<string, number>> {
    if (!this.photoCounts) {
      this.photoCounts = factsFrom(await this.readJson<unknown>(this.d.local, PHOTO_COUNTS, {}));
    }
    return this.photoCounts;
  }

  private rememberPhotoCount(sourceId: string, postId: string, n: number): void {
    const m = this.photoCounts;
    if (!m || !Number.isFinite(n) || n < 0) return;
    const k = `${sourceId}|${postId}`;
    if (m.get(k) === n) return;
    m.delete(k);
    m.set(k, n);
    while (m.size > MAX_DURATIONS) m.delete(m.keys().next().value as string);
    this.photoCountsDirty = true;
  }

  private async savePhotoCounts(): Promise<void> {
    if (!this.photoCountsDirty || !this.photoCounts) return;
    this.photoCountsDirty = false;
    this.d.local.mkdirp('media');
    await this.d.local.writeText(PHOTO_COUNTS, factsJson(this.photoCounts));
  }

  private async knownDurations(): Promise<Map<string, number>> {
    if (!this.durations) {
      this.durations = factsFrom(await this.readJson<unknown>(this.d.local, DURATIONS, {}));
    }
    return this.durations;
  }

  private rememberDuration(sourceId: string, postId: string, sec: number): void {
    const m = this.durations;
    if (!m) return;
    const k = `${sourceId}|${postId}`;
    if (m.get(k) === sec) return;
    m.delete(k);
    m.set(k, sec);
    while (m.size > MAX_DURATIONS) m.delete(m.keys().next().value as string);
    this.durationsDirty = true;
  }

  private async saveDurations(): Promise<void> {
    if (!this.durationsDirty || !this.durations) return;
    this.durationsDirty = false;
    this.d.local.mkdirp('media');
    await this.d.local.writeText(DURATIONS, factsJson(this.durations));
  }

  /** One page of a feed the source declared (its own tab, e.g. the user's bookmarks). */
  async feed(sourceId: string, feedId: string, p: unknown, filter: unknown, filters?: unknown, lane?: unknown): Promise<MediaListPage> {
    const a = await this.adapter(sourceId);
    if (typeof a.feed !== 'function' || !feedsOf(a.feeds)?.some((x) => x.id === feedId)) throw invalid(`${a.name} has no list called ${feedId}`);
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const res = cleanPage(await a.feed(feedId, page(p), siteKind(kind), forSite(f, a, 'feed')), cleanPost);
    return this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) }, lane);
  }

  async search(sourceId: string, query: string, p: unknown, filters?: unknown, lane?: unknown): Promise<MediaListPage> {
    // A search for a tag the app never shows (genre-exclude.ts) finds nothing.
    if (isExcludedGenre(query, this.excludeExtra())) return { items: [], hasNext: false };
    const f = filtersOf(filters);
    const a = await this.adapter(sourceId);
    // No sort picked and "most popular first" on: ask the site for its most viewed (or top rated) matches, and
    // order each page by views (then rating) where the site shows them.
    const plan = await this.popularPlan(a, f, 'search');
    return this.ordered(plan.popular, await this.filtered(sourceId, a, await this.rawSearch(a, query, page(p), plan.site), f, lane));
  }

  /** One page of a site search, cleaned (a short form like "cos" also searches its full word; real matches only). */
  private async rawSearch(a: MediaAdapter, query: string, pg: number, site: MediaFilters): Promise<MediaPage<MediaPost>> {
    const q = query.slice(0, 200);
    const long = longForm(q);
    if (!long) return cleanPage(await a.search(q, pg, site), cleanPost);
    // A short form ("cos") also searches its full word ("cosplay"): both pages merged, matches of either first.
    const [mine, full] = await Promise.all([
      a.search(q, pg, site).then((r) => cleanPage(r, cleanPost)).catch((): MediaPage<MediaPost> => ({ items: [], hasNext: false })),
      a.search(long, pg, site).then((r) => cleanPage(r, cleanPost)),
    ]);
    const seen = new Set<string>();
    const items = [...full.items, ...mine.items].filter((x) => !seen.has(x.id) && (seen.add(x.id), true));
    const hits = new RegExp(String.raw`(^|[^\p{L}\p{N}])(${SHORT_FORMS.map(([s, l]) => `${s}|${l}`).join('|')})`, 'iu');
    const text = (x: MediaPost): string => `${x.title} ${(x.groups ?? []).map((g) => g.name).join(' ')}`;
    // Only real matches: sites also return loose matches for a short word ("co…", "c…"), which the owner doesn't
    // want, so a post must have a word starting with the short form (or its full word) in its title or groups.
    const ranked = items.filter((x) => hits.test(text(x))).slice(0, MAX_PAGE_ITEMS);
    return { items: ranked, hasNext: mine.hasNext || full.hasNext };
  }

  async groups(sourceId: string, kind: unknown, p: unknown, query: unknown): Promise<MediaPage<MediaGroupRef & { count?: number; cover?: string }>> {
    if (!GROUP_KINDS.includes(kind as GroupKind)) throw invalid('kind must be person, series or genre');
    const q = typeof query === 'string' && query.trim() ? query.trim().slice(0, 100) : undefined;
    const res = cleanPage(await (await this.adapter(sourceId)).groups(kind as GroupKind, page(p), q), cleanGroup, MAX_GROUP_ITEMS);
    const covers = await this.loadCovers();
    const prefs = await this.prefs();
    const { hideAi } = prefs;
    const hid = this.hiddenTest(prefs, sourceId);
    const items = res.items.filter((g) => !hid(g) && (kind !== 'genre' || (this.categoryOf([g.name, g.id]) !== -1 && !(hideAi && isAiTag(g.name))))).map((g) => {
      const known = covers[coverKey(sourceId, g)];
      return g.cover || !known ? g : { ...g, cover: known };
    });
    // Most posts first (the owner's order for people, series and genres); groups without a count keep their place
    // after the counted ones. Adapters ask their site for its "most posts" order where it has one, so this only
    // tidies each page.
    const ranked = items
      .map((g, i) => ({ g, i }))
      .sort((a, b) => (b.g.count ?? -1) - (a.g.count ?? -1) || a.i - b.i)
      .map((x) => x.g);
    return { ...res, items: ranked };
  }

  async groupPosts(sourceId: string, group: unknown, p: unknown, filter: unknown, filters?: unknown, lane?: unknown): Promise<MediaListPage> {
    const g = groupRef(group);
    // A genre the app never shows has no page (a stale link, a merged id): nothing is asked of the site.
    if (g.kind === 'genre' && this.categoryOf([g.name, g.id]) === -1) return { items: [], hasNext: false };
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const a = await this.adapter(sourceId);
    const plan = await this.popularPlan(a, f, 'groups');
    const res = cleanPage(await a.groupPosts(g, page(p), siteKind(kind), plan.site), cleanPost);
    const cover = res.items.find((x) => x.cover)?.cover;
    if (cover && page(p) === 1 && Object.keys(f).length === 0) await this.rememberCover(sourceId, g, cover);
    return this.ordered(plan.popular, await this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) }, lane));
  }

  /**
   * One page of a feed over several sources' lists (Watch, Cosplay, a genre on every source): their posts interleaved
   * (first of each source, then the second of each...), each post once by postKey (source + id: two sites' "p1" are
   * two posts). With a `lane`, posts already sent on earlier pages of that lane are left out too and sources whose
   * list ended (or failed) are not asked again; page 1 starts the lane afresh. Without one, `skip` (source ids) does
   * that part. A failing source is skipped (`failed`); only when every source fails does the page fail.
   */
  async mix(parts: unknown, p: unknown, opts?: { videoOnly?: unknown; lane?: unknown; skip?: unknown }): Promise<MixPage> {
    const list = (Array.isArray(parts) ? parts : []).map(mixPartOf).filter((x): x is MixPart => x !== null).slice(0, 30);
    if (!list.length) throw invalid('parts are required');
    const pg = page(p);
    const lane = typeof opts?.lane === 'string' && opts.lane ? opts.lane.slice(0, 200) : null;
    let st = lane ? this.mixes.get(lane) : undefined;
    if (lane && (pg === 1 || !st)) {
      st = { seen: new Set(), done: new Set() };
      this.mixes.delete(lane);
      this.mixes.set(lane, st);
      while (this.mixes.size > 8) this.mixes.delete(this.mixes.keys().next().value as string);
    }
    const skip = new Set(Array.isArray(opts?.skip) ? opts.skip.filter((x): x is string => typeof x === 'string') : []);
    const live = list.map((part, i) => ({ part, i })).filter(({ part, i }) => !st?.done.has(i) && !skip.has(part.sourceId));
    const sub = (i: number): string | undefined => (lane ? `${lane}#${i}` : undefined);
    const pages = await Promise.all(
      live.map(async ({ part, i }) => {
        try {
          const r =
            part.list === 'search'
              ? await this.search(part.sourceId, part.query ?? '', pg, part.filters, sub(i))
              : part.list === 'feed'
                ? await this.feed(part.sourceId, part.feedId ?? '', pg, part.filter, part.filters, sub(i))
                : part.list === 'groupPosts'
                  ? await this.groupPosts(part.sourceId, part.group, pg, part.filter, part.filters, sub(i))
                  : await this.latest(part.sourceId, pg, part.filter, part.filters, sub(i));
          return { part, i, r, err: null };
        } catch (err) {
          this.d.log('warn', `media: mixed feed: ${part.sourceId} failed: ${String(err)}`);
          return { part, i, r: null, err };
        }
      }),
    );
    if (pages.length && pages.every((x) => !x.r)) {
      const first = pages[0]?.err;
      this.d.log('warn', `media: mixed feed: no source answered (${String(first)})`);
      throw Object.assign(new Error('No gallery source answered. Check your connection and try again.'), { code: 'NETWORK', retryable: true });
    }
    const done = new Set<string>([...skip]);
    const failed: string[] = [];
    for (const { part, i, r } of pages) {
      if (!r) failed.push(part.sourceId);
      if (!r || !r.hasNext) {
        st?.done.add(i);
        done.add(part.sourceId);
      }
    }
    if (st) for (const i of st.done) done.add(list[i]?.sourceId ?? '');
    done.delete('');
    const seen = st?.seen ?? new Set<string>();
    const lists = pages.map(({ part, r }) => (r?.items ?? []).filter((x) => opts?.videoOnly !== true || x.hasVideo).map((x) => ({ ...x, sourceId: part.sourceId })));
    const items: (MediaPost & { sourceId: string })[] = [];
    for (let k = 0; items.length < MAX_PAGE_ITEMS && lists.some((l) => k < l.length); k++)
      for (const l of lists) {
        const x = l[k];
        if (!x) continue;
        const key = postKey(x.sourceId, x.id);
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(x);
        if (items.length >= MAX_PAGE_ITEMS) break;
      }
    // A lane remembers at most 20,000 posts (a long scroll); the oldest are forgotten first.
    if (st && st.seen.size > 20_000) {
      let over = st.seen.size - 20_000;
      for (const k of st.seen) {
        if (over-- <= 0) break;
        st.seen.delete(k);
      }
    }
    const open = list.some((part, i) => !done.has(part.sourceId) && !st?.done.has(i));
    return { items, hasNext: open && pg < 500, done: [...done], failed };
  }

  private mixes = new Map<string, { seen: Set<string>; done: Set<number> }>();

  /**
   * media.list: the one entry for any filtered or sorted post list (a source's Latest, a search, a group, a feed tab,
   * or several sources mixed). The site does what its adapter declares (filters, filters.sorts / sortsOn); everything
   * else (an undeclared sort, type chips, lengths, quality, dates, hide-AI, hidden people) is done by the app over a
   * buffer gathered page by page, so the list keeps one stable order (never 30 min → 5 min → 25 min again).
   *
   *  - Pages are read several at a time (the source's request allowance, rate.ts) and committed in page order, so the
   *    order never depends on which page lands first. Several sources interleave one page each per round.
   *  - Site order: reading follows the reader, always about 3 screens of matches ahead of the furthest offset asked
   *    for, with no page budget. It ends only at the list's real end, when the site repeats itself (300 posts in a
   *    row already seen), on an error, or pauses on media.cancel. No "look further" is ever needed while scrolling.
   *  - App sort: the first answer comes after an initial gather (limits.listPages / listPosts / listMs); reading then
   *    goes on in the background up to limits.listMaxPages pages, and further whenever the reader nears the end.
   *    Positions already handed out stay where they are; later finds are sorted into the part not shown yet.
   *  - media.more({lane}) still reads another listPages pages on demand (kept for older UIs).
   * Buffers are kept per session for the same list (lane + params + hide prefs), a few at a time.
   */
  async list(args: unknown): Promise<ListPage> {
    const spec = listSpecOf(args);
    // Hiding AI posts or a person, or the popular-first order, changes the list: another buffer.
    const prefs = await this.prefs();
    spec.key += `|${shortHash(JSON.stringify([prefs.hideAi, prefs.hidden, prefs.searchOrder]))}`;
    if ((args as { refresh?: unknown })?.refresh === true) this.dropGather(spec.key);
    const o = (args ?? {}) as { offset?: unknown; limit?: unknown; waitMs?: unknown };
    const offset = typeof o.offset === 'number' ? Math.max(0, Math.floor(o.offset)) : 0;
    const limit = typeof o.limit === 'number' && o.limit > 0 ? Math.min(200, Math.floor(o.limit)) : 60;
    const waitMs = typeof o.waitMs === 'number' && o.waitMs >= 0 ? Math.min(25_000, o.waitMs) : 15_000;
    let g = this.gathers.get(spec.key);
    if (!g) g = await this.newGather(spec);
    else {
      // Most recently used last.
      this.gathers.delete(spec.key);
      this.gathers.set(spec.key, g);
    }
    if (spec.lane) this.listLanes.set(spec.lane, spec.key);
    if (g.appSort === 'foryou' && g.tasteVer !== this.taste.version) {
      // My taste changed (a like, a removed feature): the part not shown yet is ranked again.
      g.tasteScore = await this.tasteScorer();
      g.tasteVer = this.taste.version;
      if (g.order) g.order = g.order.slice(0, g.frozen);
    }
    g.demand = Math.max(g.demand, offset + limit);
    g.paused = false;
    if (g.ended?.reason === 'error') this.retryFailed(g);
    this.pump(g);
    const gg = g;
    const t0 = this.d.now();
    // Site order never reorders, so a slow list (every post needing a lookup) answers with what it has after
    // LIST_PARTIAL_MS (done:false; the UI asks again for the rest) instead of making the reader wait for a screen.
    const ready = (): boolean => this.listReady(gg, offset, limit) || (!gg.appSort && gg.buf.length > offset && this.d.now() - t0 >= LIST_PARTIAL_MS);
    await this.waitGather(g, ready, waitMs, LIST_PARTIAL_MS);
    if (g.ended?.reason === 'error' && !g.buf.length) throw g.error instanceof Error ? g.error : new Error('The gallery source failed');
    return this.listAnswer(g, offset, limit);
  }

  /** Reads another limits.listPages pages of the lane's list (older UIs' "look further"; never needed to scroll). */
  async more(lane: unknown, args?: unknown): Promise<ListPage> {
    const key = typeof lane === 'string' ? this.listLanes.get(lane.slice(0, 200)) : undefined;
    const g = key ? this.gathers.get(key) : undefined;
    if (!g) throw Object.assign(new Error('That list is no longer open; load it again'), { code: 'NOT_FOUND' });
    const o = (args ?? {}) as { offset?: unknown; limit?: unknown; waitMs?: unknown };
    const offset = typeof o.offset === 'number' ? Math.max(0, Math.floor(o.offset)) : 0;
    const limit = typeof o.limit === 'number' && o.limit > 0 ? Math.min(200, Math.floor(o.limit)) : 60;
    const waitMs = typeof o.waitMs === 'number' && o.waitMs >= 0 ? Math.min(25_000, o.waitMs) : 15_000;
    g.paused = false;
    if (g.ended?.reason === 'error') this.retryFailed(g);
    const target = g.pages + this.limit('listPages');
    g.minPages = Math.max(g.minPages, target);
    this.pump(g);
    await this.waitGather(g, () => !this.reading(g) || g.pages >= target, waitMs);
    return this.listAnswer(g, offset, limit);
  }

  private gathers = new Map<string, Gather>();
  private listLanes = new Map<string, string>();

  private dropGather(key: string): void {
    const g = this.gathers.get(key);
    if (!g) return;
    g.dead = true;
    for (let i = 0; i < g.cont.length; i++) this.contReset(g, i);
    if (g.readyTimer !== undefined) this.d.timer?.clear(g.readyTimer);
    this.gathers.delete(key);
    this.wake(g);
  }

  private async newGather(spec: ListSpec): Promise<Gather> {
    const adapters = await Promise.all(spec.parts.map((p) => this.adapter(p.sourceId)));
    const prefs = await this.prefs();
    // The site sorts when every list's adapter declares the sort for that list (one source: a global order already).
    // Several sources are always merged by the app (each site's order is only its own).
    const sort = spec.filters.sort && spec.filters.sort !== 'relevance' ? spec.filters.sort : undefined;
    const entries = spec.parts.map((p) => entryOf(p.list));
    const appSort = sort && (spec.parts.length > 1 || !adapters.every((a, i) => siteSorts(a, sort, entries[i]))) ? sort : null;
    const plans = adapters.map((a, i): MediaFilters => {
      // The biggest page the site offers: more posts per request.
      const sizes = Array.isArray(a.pageSizes) ? a.pageSizes.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0 && x <= MAX_PAGE_ITEMS) : [];
      const site: MediaFilters = { ...forSite(spec.filters, a, entries[i]), ...(sizes.length ? { perPage: Math.max(...sizes) } : {}) };
      if (appSort) {
        const { sort: _s, ...rest } = site;
        return rest;
      }
      if (spec.filters.sort || a.latestLabel || a.keepsOrder === true || prefs.searchOrder !== 'popular') return site;
      // No sort picked, most popular first: only when the site can do it (a global order); else the site's own order.
      const sorts = siteSortsOf(a, entries[i]);
      const pick: MediaSort | undefined = sorts.includes('views') ? 'views' : sorts.includes('rating') ? 'rating' : undefined;
      return pick ? { ...site, sort: pick } : site;
    });
    const n = spec.parts.length;
    const g: Gather = {
      key: spec.key,
      spec,
      appSort,
      plans,
      rates: adapters.map((a) => this.rates.get(a)),
      buf: [],
      seen: new Set(),
      seenRaw: new Set(),
      dry: 0,
      order: null,
      frozen: 0,
      round: 1,
      nextRound: Array.from({ length: n }, () => 1),
      endRound: Array.from({ length: n }, () => Number.POSITIVE_INFINITY),
      shift: Array.from({ length: n }, () => 0),
      epoch: Array.from({ length: n }, () => 0),
      failPage: Array.from({ length: n }, () => 1),
      landed: Array.from({ length: n }, () => new Map<number, Landed>()),
      cont: Array.from({ length: n }, () => new Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>()),
      checked: Array.from({ length: n }, () => new Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>()),
      inFlight: Array.from({ length: n }, () => 0),
      reissue: Array.from({ length: n }, (): number[] => []),
      attempts: new Map(),
      failed: new Set(),
      pages: 0,
      posts: 0,
      startedAt: this.d.now(),
      firstReady: appSort === null,
      minPages: appSort ? this.limit('listMaxPages') : 0,
      demand: 0,
      coveredFor: -1,
      coveredAt: 0,
      paused: false,
      dead: false,
      ended: null,
      error: null,
      waiters: new Set(),
    };
    if (appSort === 'foryou') {
      g.tasteScore = await this.tasteScorer();
      g.tasteVer = this.taste.version;
    }
    this.gathers.set(spec.key, g);
    while (this.gathers.size > LIST_BUFFERS) this.dropGather(this.gathers.keys().next().value as string);
    // App sort: the first answer comes at the latest after limits.listMs, with what has been read by then.
    if (appSort && this.d.timer)
      g.readyTimer = this.d.timer.set(this.limit('listMs'), () => {
        g.readyTimer = undefined;
        this.checkFirst(g, true);
        this.wake(g);
      });
    return g;
  }

  /** Pages still being read for this list (pages still landing after its end don't count). */
  private reading(g: Gather): boolean {
    return !g.dead && !g.ended && g.inFlight.some((x) => x > 0);
  }

  private listReady(g: Gather, offset: number, limit: number): boolean {
    if (g.dead || g.ended || !this.reading(g)) return true;
    if (!g.firstReady) return false;
    return g.buf.length - offset >= Math.min(limit, LIST_SCREEN);
  }

  /** App sort: the first answer is due (initial budget spent, list ended, or time up). */
  private checkFirst(g: Gather, timeUp = false): void {
    if (g.firstReady) return;
    const spent = g.pages >= this.limit('listPages') || g.posts >= this.limit('listPosts') || this.d.now() - g.startedAt >= this.limit('listMs');
    if (timeUp || g.ended || (spent && !this.reading(g))) g.firstReady = true;
  }

  /** Should more pages be fetched now? */
  private wantMore(g: Gather): boolean {
    if (g.dead || g.paused || g.ended) return false;
    const issued = g.pages + g.inFlight.reduce((s, x) => s + x, 0);
    if (issued < g.minPages && (g.firstReady || !g.appSort)) return true;
    if (!g.firstReady) return issued < this.limit('listPages') && g.posts < this.limit('listPosts') && this.d.now() - g.startedAt < this.limit('listMs');
    // Site order: keep about 3 screens of matches ahead of the furthest the reader has asked for, and while idle a
    // deeper lookahead of LIST_LOOKAHEAD pages past the page that covered it. App sort (past its background cap):
    // read on once the reader is within a screen of the end.
    if (g.appSort) return g.buf.length < g.demand + LIST_SCREEN;
    if (g.buf.length < g.demand + 3 * LIST_SCREEN) return true;
    if (g.coveredFor !== g.demand) {
      g.coveredFor = g.demand;
      g.coveredAt = g.pages;
    }
    return issued < g.coveredAt + LIST_LOOKAHEAD;
  }

  /** Starts page fetches up to each list's allowance (the source's current request window). */
  private pump(g: Gather): void {
    for (let i = 0; i < g.spec.parts.length; i++) {
      const w = Math.max(1, g.rates[i]?.window() ?? 1);
      while (g.inFlight[i] !== undefined && (g.inFlight[i] ?? 0) < w && this.wantMore(g)) {
        let r = g.reissue[i]?.shift();
        if (r === undefined) {
          const next = g.nextRound[i] ?? 1;
          if (next > (g.endRound[i] ?? 0) || next - (g.shift[i] ?? 0) > MAX_LIST_PAGE) break;
          g.nextRound[i] = next + 1;
          r = next;
        }
        this.issue(g, i, r);
      }
    }
  }

  private issue(g: Gather, i: number, r: number): void {
    g.inFlight[i] = (g.inFlight[i] ?? 0) + 1;
    const epoch = g.epoch[i];
    void this.pageTask(g, i, r, r - (g.shift[i] ?? 0)).then((res) => {
      g.inFlight[i] = (g.inFlight[i] ?? 1) - 1;
      if (!g.dead && epoch === g.epoch[i] && r <= (g.endRound[i] ?? 0)) {
        g.landed[i]?.set(r, res);
        this.commit(g);
      }
      this.checkFirst(g);
      this.pump(g);
      this.wake(g);
    });
  }

  /** One page of one list, with retries (network errors, timeouts; 429/503 are retried by the pacing itself). */
  private async pageTask(g: Gather, i: number, r: number, pg: number): Promise<Landed> {
    const stop = (): boolean => g.dead || g.paused;
    for (let attempt = 0; ; attempt++) {
      try {
        const page0 = await this.fetchListPage(g, i, pg);
        this.contSet(g, i, r, page0.hasNext);
        // Checks wait until the page before is known to go on: no lookups spent on pages past the list's end.
        if (!(await this.contOf(g, i, r - 1))) return { kind: 'ok', items: [], rawKeys: [], hasNext: false, raw: 0 };
        // Checks go page by page (each page gets the source's whole allowance), so the first pages fill first.
        await this.checkedOf(g, i, r - 1);
        let out: Awaited<ReturnType<MediaService['filterListPage']>>;
        try {
          out = await this.filterListPage(g, i, page0, stop);
        } finally {
          this.checkedEntry(g, i, r).set(true);
        }
        let items = out.res.items;
        let pending = out.res.pending ?? [];
        if (pending.length && !stop()) {
          // Posts whose length/photo check didn't finish: one more pass (what was learned is remembered).
          const a = await this.adapter((g.spec.parts[i] as MixPart).sourceId);
          const again = await this.filtered((g.spec.parts[i] as MixPart).sourceId, a, { items: pending, hasNext: out.res.hasNext }, out.appF, undefined, this.limit('callMs'), stop, MAX_PAGE_ITEMS);
          const pos = new Map(out.order.map((x, k) => [x, k]));
          items = [...items, ...again.items].sort((x, y) => (pos.get(x) ?? 0) - (pos.get(y) ?? 0));
          pending = again.pending ?? [];
        }
        const key = `${i}:${r}`;
        const tries = (g.attempts.get(key) ?? 0) + 1;
        // Still unchecked (paused, or the site is slow): read the page again later rather than lose a match.
        if (pending.length && tries < 3) {
          g.attempts.set(key, tries);
          return { kind: 'retry' };
        }
        g.attempts.delete(key);
        const sourceId = (g.spec.parts[i] as MixPart).sourceId;
        return { kind: 'ok', items: items.map((x) => ({ ...x, sourceId })), rawKeys: out.order.map((x) => postKey(sourceId, x.id)), hasNext: out.res.hasNext, raw: out.order.length };
      } catch (err) {
        if (attempt >= 2 || g.dead) {
          this.contSet(g, i, r, false);
          this.checkedEntry(g, i, r).set(true);
          return { kind: 'error', err };
        }
        this.d.log('warn', `media: list ${(g.spec.parts[i] as MixPart).sourceId} page ${pg} failed (retrying): ${String(err)}`);
        await this.sleepMs(Math.max(800 * (attempt + 1), (g.rates[i]?.stats().backoffUntil ?? 0) - this.d.now()));
      }
    }
  }

  /** Does round r of list i go on (its page said hasNext)? Settled once the page arrives (false on failure). */
  private contEntry(g: Gather, i: number, r: number): { p: Promise<boolean>; set: (v: boolean) => void } {
    const m = g.cont[i] as Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>;
    let e = m.get(r);
    if (!e) {
      let set: (v: boolean) => void = () => undefined;
      const p = new Promise<boolean>((resolve) => (set = resolve));
      e = { p, set };
      m.set(r, e);
    }
    return e;
  }

  private contSet(g: Gather, i: number, r: number, v: boolean): void {
    this.contEntry(g, i, r).set(v);
  }

  private contOf(g: Gather, i: number, q: number): Promise<boolean> {
    // Before the list's first page, or a round everyone has already committed: it went on.
    if (q < g.round || q - (g.shift[i] ?? 0) < 1) return Promise.resolve(true);
    return this.contEntry(g, i, q).p;
  }

  /** Releases everything waiting on list i's pages (it failed, was retried or the buffer was dropped). */
  private contReset(g: Gather, i: number): void {
    for (const e of g.cont[i]?.values() ?? []) e.set(false);
    g.cont[i]?.clear();
    for (const e of g.checked[i]?.values() ?? []) e.set(true);
    g.checked[i]?.clear();
  }

  /** Round r of list i has had its checks (lookups) done; the next page's checks start then. */
  private checkedEntry(g: Gather, i: number, r: number): { p: Promise<boolean>; set: (v: boolean) => void } {
    const m = g.checked[i] as Map<number, { p: Promise<boolean>; set: (v: boolean) => void }>;
    let e = m.get(r);
    if (!e) {
      let set: (v: boolean) => void = () => undefined;
      const p = new Promise<boolean>((resolve) => (set = resolve));
      e = { p, set };
      m.set(r, e);
    }
    return e;
  }

  private async checkedOf(g: Gather, i: number, q: number): Promise<void> {
    if (q < g.round || q - (g.shift[i] ?? 0) < 1) return;
    await this.checkedEntry(g, i, q).p;
  }

  private sleepMs(ms: number): Promise<void> {
    const t = this.d.timer;
    if (!t || ms <= 0) return Promise.resolve();
    return new Promise((resolve) => t.set(ms, resolve));
  }

  /** Commits landed pages in round order: each round = the next page of every list still going, interleaved. */
  private commit(g: Gather): void {
    const repeat = this.limit('listRepeat');
    for (;;) {
      if (g.ended) break;
      const r = g.round;
      const active = g.spec.parts.map((_, i) => i).filter((i) => !g.failed.has(i) && r <= (g.endRound[i] ?? 0));
      if (!active.length || active.some((i) => !g.landed[i]?.has(r))) break;
      let blocked = false;
      for (const i of active) {
        const l = g.landed[i]?.get(r) as Landed;
        if (l.kind === 'retry') {
          g.landed[i]?.delete(r);
          g.reissue[i]?.push(r);
          blocked = true;
        } else if (l.kind === 'error') {
          this.d.log('warn', `media: list ${(g.spec.parts[i] as MixPart).sourceId} stopped: ${String(l.err)}`);
          g.failed.add(i);
          g.failPage[i] = r - (g.shift[i] ?? 0);
          g.endRound[i] = r - 1;
          g.epoch[i] = (g.epoch[i] ?? 0) + 1;
          g.landed[i]?.clear();
          this.contReset(g, i);
          g.error = l.err;
        }
      }
      if (blocked) break;
      const step: ListItem[][] = [];
      for (const i of active) {
        if (g.failed.has(i)) continue;
        const l = g.landed[i]?.get(r);
        g.landed[i]?.delete(r);
        if (!l || l.kind !== 'ok') continue;
        g.pages++;
        g.posts += l.raw;
        g.cont[i]?.delete(r - 1);
        g.checked[i]?.delete(r - 1);
        for (const k of l.rawKeys) {
          if (g.seenRaw.has(k)) g.dry++;
          else {
            g.seenRaw.add(k);
            g.dry = 0;
          }
        }
        if (!l.hasNext || r - (g.shift[i] ?? 0) >= MAX_LIST_PAGE) {
          g.endRound[i] = r;
          for (const k of [...(g.landed[i]?.keys() ?? [])]) if (k > r) g.landed[i]?.delete(k);
        }
        step.push(l.items);
      }
      for (let k = 0; step.some((l) => k < l.length); k++)
        for (const l of step) {
          const x = l[k];
          if (!x) continue;
          const key = postKey(x.sourceId, x.id);
          if (g.seen.has(key)) continue;
          g.seen.add(key);
          g.buf.push(x);
        }
      g.round++;
      if (g.dry >= repeat) {
        g.ended = { reason: 'repeat' };
        break;
      }
    }
    if (!g.ended && g.spec.parts.every((_, i) => (g.endRound[i] ?? 0) < g.round)) g.ended = { reason: g.failed.size === g.spec.parts.length ? 'error' : 'end' };
    if (g.ended && g.readyTimer !== undefined) {
      this.d.timer?.clear(g.readyTimer);
      g.readyTimer = undefined;
    }
  }

  /** Failed lists are asked again from the page that failed (their later rounds start at the current one). */
  private retryFailed(g: Gather): void {
    for (const i of g.failed) {
      g.shift[i] = g.round - (g.failPage[i] ?? 1);
      g.nextRound[i] = g.round;
      g.endRound[i] = Number.POSITIVE_INFINITY;
      g.epoch[i] = (g.epoch[i] ?? 0) + 1;
      g.landed[i]?.clear();
      this.contReset(g, i);
    }
    g.failed.clear();
    g.ended = null;
    g.error = null;
  }

  /** One page of one list in a gather as the site gives it (its own filters/sort). */
  private async fetchListPage(g: Gather, i: number, pg: number): Promise<MediaPage<MediaPost>> {
    const part = g.spec.parts[i] as MixPart;
    const a = await this.adapter(part.sourceId);
    const kind = g.spec.filters.type ?? part.filter ?? 'all';
    const site = g.plans[i] ?? {};
    let page0: MediaPage<MediaPost>;
    if (part.list === 'search') page0 = await this.rawSearch(a, part.query ?? '', pg, site);
    else if (part.list === 'groupPosts') page0 = cleanPage(await a.groupPosts(groupRef(part.group), pg, siteKind(kind), site), cleanPost);
    else if (part.list === 'feed') {
      if (typeof a.feed !== 'function' || !feedsOf(a.feeds)?.some((x) => x.id === part.feedId)) throw invalid(`${a.name} has no list called ${part.feedId ?? ''}`);
      page0 = cleanPage(await a.feed(part.feedId ?? '', pg, siteKind(kind), site), cleanPost);
    } else page0 = cleanPage(await a.latest(pg, siteKind(kind), site), cleanPost);
    return page0;
  }

  /** The app's filters over a fetched page (lookups under the pacing). */
  private async filterListPage(g: Gather, i: number, page0: MediaPage<MediaPost>, stop: () => boolean): Promise<{ res: MediaListPage; order: MediaPost[]; appF: MediaFilters }> {
    const part = g.spec.parts[i] as MixPart;
    const a = await this.adapter(part.sourceId);
    const f = g.spec.filters;
    const kind = f.type ?? part.filter ?? 'all';
    const order = [...page0.items];
    // The app's filters; an app sort is kept (its lookups fill lengths) but each page's own order no longer matters.
    const appF: MediaFilters = { ...f, ...(kind !== 'all' ? { type: kind } : {}) };
    if (!g.appSort) delete appF.sort;
    // Every post of the page may be checked (the adapter's own lookupBudget still caps it): a match is never dropped
    // for lack of a check, and the pacing keeps the reads polite.
    const budget = typeof a.lookupBudget === 'number' ? lookupBudgetOf(a, MAX_PAGE_ITEMS) : MAX_PAGE_ITEMS;
    const res = await this.filtered(part.sourceId, a, page0, appF, undefined, this.limit('callMs'), stop, budget);
    return { res, order, appF };
  }

  private wake(g: Gather): void {
    for (const w of [...g.waiters]) w();
  }

  /** Waits until ready() (checked on every page commit, and once more after `recheckMs`), at most `ms`. */
  private waitGather(g: Gather, ready: () => boolean, ms: number, recheckMs?: number): Promise<void> {
    if (ready() || ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let id: number | undefined;
      let again: number | undefined;
      const done = (): void => {
        g.waiters.delete(check);
        if (id !== undefined) this.d.timer?.clear(id);
        if (again !== undefined) this.d.timer?.clear(again);
        resolve();
      };
      const check = (): void => {
        if (ready()) done();
      };
      g.waiters.add(check);
      if (this.d.timer) {
        id = this.d.timer.set(ms, done);
        if (recheckMs !== undefined && recheckMs < ms) again = this.d.timer.set(recheckMs, check);
      }
    });
  }

  /** App sort: the positions already handed out, then everything else sorted (re-sorted as the buffer grows). */
  private visibleOrder(g: Gather): ListItem[] {
    if (!g.appSort) return g.buf;
    if (g.order && g.order.length === g.buf.length) return g.order;
    const prefix = (g.order ?? []).slice(0, g.frozen);
    const kept = new Set(prefix);
    g.order = [...prefix, ...sortPosts(g.buf.filter((x) => !kept.has(x)), g.appSort, g.tasteScore)];
    return g.order;
  }

  private listAnswer(g: Gather, offset: number, limit: number): ListPage {
    const scanned = { pages: g.pages, posts: g.posts };
    const failed = [...new Set([...g.failed].map((i) => (g.spec.parts[i] as MixPart).sourceId))];
    const reading = this.reading(g);
    let inFlight = 0;
    let backoffUntil = 0;
    for (const r of new Set(g.rates)) {
      const s = r?.stats();
      inFlight += s?.inFlight ?? 0;
      backoffUntil = Math.max(backoffUntil, s?.backoffUntil ?? 0);
    }
    const ended = g.ended ?? (g.paused ? { reason: 'cancel' as const } : null);
    const base = {
      exhaustive: !!g.ended && g.ended.reason !== 'error' && g.failed.size === 0,
      scanned,
      order: g.appSort ? ('app' as const) : ('site' as const),
      failed,
      reading,
      rate: { inFlight, ...(backoffUntil > 0 ? { backoffUntil } : {}) },
      ...(ended ? { ended } : {}),
    };
    if (!g.firstReady) return { items: [], total: g.buf.length, done: false, more: false, ...base };
    const all = this.visibleOrder(g);
    const items = all.slice(offset, offset + limit);
    if (g.appSort) g.frozen = Math.max(g.frozen, offset + items.length);
    // `more`: only an app sort idles (past its background cap, reader not near the end); reading resumes on its own.
    return { items, total: all.length, done: items.length >= limit || !!g.ended, more: !g.ended && !reading && g.appSort !== null, ...base };
  }

  /** The source's sign-in page and cookie (null when it needs no account). */
  async signInOf(sourceId: string): Promise<{ url: string; cookie: string; site: string } | null> {
    const e = (await this.index()).find((x) => x.id === sourceId);
    if (!e) throw Object.assign(new Error('This gallery source is not installed'), { code: 'NOT_FOUND' });
    return e.signIn ? { ...e.signIn, site: e.site } : null;
  }

  isSignedIn(s: { url: string; cookie: string }): boolean {
    return this.signedIn(s);
  }

  /** A group card's picture: cached, else its newest post's cover (one page fetch). */
  async groupCover(sourceId: string, group: unknown): Promise<{ cover: string | null }> {
    const g = groupRef(group);
    const covers = await this.loadCovers();
    const known = covers[coverKey(sourceId, g)];
    if (known) return { cover: known };
    const res = await this.groupPosts(sourceId, g, 1, 'all');
    return { cover: res.items.find((x) => x.cover)?.cover ?? null };
  }

  async post(sourceId: string, postId: string, peek = false): Promise<MediaPostDetail & { position?: number; duration?: number; following: string[]; saved: boolean; liked: boolean }> {
    const raw = cleanDetail(await (await this.adapter(sourceId)).post(postId));
    // Genre tags the app never shows (the bundled genre map) are left off the post too.
    const detail = { ...raw, groups: raw.groups.filter((g) => g.kind !== 'genre' || this.categoryOf([g.name, g.id]) !== -1) };
    if (detail.durationSec !== undefined && (await this.knownDurations())) this.rememberDuration(sourceId, postId, detail.durationSec);
    if (detail.videos.length && (await this.knownPhotoCounts())) this.rememberPhotoCount(sourceId, postId, detail.photos.length);
    await this.scheduleBatch();
    const s = await this.loadState();
    const h = s.history.find((x) => x.sourceId === sourceId && x.post.id === postId);
    if (!peek) {
      this.touchHistory(sourceId, detail);
      await this.saveState('history');
    }
    const following = s.follows.filter((f) => f.sourceId === sourceId).map((f) => `${f.group.kind}|${f.group.id}`);
    const saved = (s.saved ?? []).some((x) => x.sourceId === sourceId && x.post.id === postId);
    const liked = (await this.taste.load()).likes.some((x) => x.sourceId === sourceId && x.post.id === postId);
    applyTruth(detail, (await this.knownTruth()).get(postKey(sourceId, postId)));
    return { ...detail, ...(h?.position !== undefined ? { position: h.position } : {}), ...(h?.duration !== undefined ? { duration: h.duration } : {}), following, saved, liked };
  }

  /** Downloaded posts, newest first. */
  async downloads(): Promise<DownloadEntry[]> {
    return this.withTruth((await this.loadState()).downloads ?? []);
  }

  /** Records a finished download (the files are already in place, written by the native side). */
  async downloadAdd(sourceId: string, post: unknown, id: unknown, files: unknown): Promise<DownloadEntry> {
    const p = cleanPost(post);
    if (!p) throw invalid('post is required');
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw invalid('id is required');
    const list = (Array.isArray(files) ? files : [])
      .map((f) => f as { name?: unknown; kind?: unknown; bytes?: unknown })
      .filter((f) => typeof f.name === 'string' && /^[^/\\]{1,120}$/.test(f.name) && f.name !== '..' && (f.kind === 'photo' || f.kind === 'video'))
      .map((f) => ({ name: f.name as string, kind: f.kind as 'photo' | 'video', bytes: typeof f.bytes === 'number' && f.bytes >= 0 ? Math.round(f.bytes) : 0 }));
    if (!list.length) throw invalid('files are required');
    const keep: SavedEntry['post'] = { id: p.id, title: p.title, hasVideo: p.hasVideo };
    if (p.cover) keep.cover = p.cover;
    if (p.durationSec !== undefined) keep.durationSec = p.durationSec;
    if (p.height !== undefined) keep.height = p.height;
    if (p.photoCount !== undefined) keep.photoCount = p.photoCount;
    const entry: DownloadEntry = { sourceId, post: keep, at: this.d.now(), id, files: list };
    const s = await this.loadState();
    await this.savedFromDownloads(s);
    s.downloads = [entry, ...(s.downloads ?? []).filter((x) => x.id !== id)];
    // A download is also in Saved (owner, 2026-12-20): added once, kept where it is when already there. No extra taste
    // signal (the download counts already).
    const parts: StatePart[] = ['downloads'];
    if (!(s.saved ?? []).some((x) => x.sourceId === sourceId && x.post.id === p.id)) {
      s.saved = [{ sourceId, post: { ...keep }, at: entry.at }, ...(s.saved ?? [])].slice(0, MAX_SAVED);
      parts.push('saved');
    }
    await this.saveState(...parts);
    // Taste: a download counts +1.5.
    await this.tasteSignal('dl', sourceId, p).catch(() => undefined);
    return entry;
  }

  async downloadRemove(id: unknown): Promise<{ removed: boolean }> {
    const s = await this.loadState();
    const before = (s.downloads ?? []).length;
    s.downloads = (s.downloads ?? []).filter((x) => x.id !== id);
    await this.saveState('downloads');
    return { removed: s.downloads.length < before };
  }

  /**
   * Updates one downloaded file after it was measured: bytes, width, height, fps (positive numbers). Unknown download
   * or file: { updated: false }. `made60: true`: the file is now a 60 fps copy made on this iPhone (fps60.ts): marked
   * so, and the stream's facts (truth.ts) are left alone (its frame rate is not the site's); `made60: false`: the file
   * was replaced by the site's own copy (the mark goes).
   */
  async downloadUpdate(id: unknown, name: unknown, patch: unknown): Promise<{ updated: boolean; entry?: DownloadEntry }> {
    if (typeof id !== 'string' || typeof name !== 'string') throw invalid('id and name are required');
    const s = await this.loadState();
    const entry = (s.downloads ?? []).find((x) => x.id === id);
    const file = entry?.files.find((f) => f.name === name);
    if (!entry || !file) return { updated: false };
    const o = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
    const num = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max ? v : undefined);
    const bytes = num(o.bytes, 1e13);
    if (bytes !== undefined) file.bytes = Math.round(bytes);
    const width = num(o.width, 16384);
    if (width !== undefined) file.width = Math.round(width);
    const height = num(o.height, 16384);
    if (height !== undefined) file.height = Math.round(height);
    const fps = num(o.fps, 1000);
    if (fps !== undefined) file.fps = Math.round(fps * 100) / 100;
    const made = o.made60 === true;
    if (made) file.made60 = true;
    else if (o.made60 === false) delete file.made60;
    // The saved file is the stream's best version, measured: the post's badge everywhere follows it (truth.ts). A post
    // with several videos only ever raises it.
    if (width !== undefined && height !== undefined && !made) {
      const videos = entry.files.filter((f) => f.kind === 'video');
      const index = videos.length > 1 ? 1 : 0;
      await this.measured(entry.sourceId, entry.post.id, { how: 'file', width, height, index, ...(fps !== undefined ? { fps } : {}) }).catch(() => undefined);
    }
    await this.saveState('downloads');
    return { updated: true, entry };
  }

  /**
   * A source's download allowance (src/core/download-plan.ts): connections for all its downloads together = its
   * declared limit, at most 6 (a browser's own per site), lowered to what the site taught this run when it pushed
   * back (rate.ts: a 429/503 halves the allowance); `gapMs` = its declared gap between two requests (0 when none).
   * `waitMs`: the site is waiting out a pushback right now (Retry-After).
   */
  async downloadPace(sourceId: string): Promise<{ connections: number; gapMs: number; waitMs?: number }> {
    const a = await this.loadAdapter(sourceId);
    const hint = await this.sourceRate(sourceId);
    let connections = siteBudget(hint.maxConcurrent);
    const g = this.rates.get(a);
    if (g) {
      const w = g.window();
      if (w < Math.min(RATE_DEFAULTS.start, g.max)) connections = Math.min(connections, Math.max(1, w));
    }
    const until = g?.stats().backoffUntil;
    const waitMs = until !== undefined ? Math.max(0, until - this.d.now()) : 0;
    return { connections, gapMs: Math.max(0, hint.minGapMs ?? 0), ...(waitMs > 0 ? { waitMs } : {}) };
  }

  /** The source's declared pacing (MediaAdapter.rate): the download queue caps its lanes per host with it. */
  async sourceRate(sourceId: string): Promise<{ maxConcurrent?: number; minGapMs?: number }> {
    const a = await this.loadAdapter(sourceId);
    const r = (a as { rate?: unknown }).rate as { maxConcurrent?: unknown; minGapMs?: unknown } | undefined;
    const out: { maxConcurrent?: number; minGapMs?: number } = {};
    if (typeof r?.maxConcurrent === 'number' && r.maxConcurrent >= 1) out.maxConcurrent = Math.min(16, Math.floor(r.maxConcurrent));
    if (typeof r?.minGapMs === 'number' && r.minGapMs >= 0) out.minGapMs = Math.min(60_000, r.minGapMs);
    return out;
  }

  /**
   * One time, after the offline Enhance feature was removed: drops the old enhance queue (state.json), the
   * "enhanced" / "fps kept" marks on downloaded files and the Enhance To / Smoothness settings. The downloads and their
   * files stay as they are (an enhanced video had replaced its original in place, so it is the download now).
   * REMOVE AFTER 2027-03-01 (added 2026-12-10): by then every install has run it once. Remove together: this method and EnhanceCleanup, the
   * 'media.clearEnhanceState' handler and type in core.ts, ENHANCE_GONE_KEY / OLD_ENHANCE_KEYS and the start-up call in
   * src/ui/media/download-measure.ts, and their tests.
   */
  async clearEnhanceState(): Promise<EnhanceCleanup> {
    const head = await this.readJson<Record<string, unknown>>(this.d.local, STATE, {});
    const jobs = Array.isArray(head?.enhanceQueue) ? head.enhanceQueue.length : 0;
    const s = await this.loadState();
    let marks = 0;
    for (const d of s.downloads ?? []) {
      for (const f of d.files as (DownloadFile & { enhanced?: unknown; fpsKept?: unknown })[]) {
        if (!('enhanced' in f) && !('fpsKept' in f)) continue;
        delete f.enhanced;
        delete f.fpsKept;
        marks++;
      }
    }
    // state.json is written from the in-memory state, which no longer carries the queue.
    if (head && 'enhanceQueue' in head) await this.saveState('state');
    if (marks) await this.saveState('downloads');
    const raw = await this.readJson<Record<string, unknown>>(this.d.local, PREFS, {});
    const prefs = !!raw && ('enhanceTarget' in raw || 'enhanceFps' in raw);
    if (prefs) {
      // setPrefs writes only the settings that still exist.
      this.prefsCache = null;
      await this.setPrefs({});
    }
    return { jobs, marks, prefs };
  }

  /** My Saved list, newest first (sources since removed are left out, their entries kept). */
  /**
   * Once per install (marker file DL_SAVED_MARK): posts downloaded before "a download is also in Saved" go into Saved,
   * each at its download time, newest first with the rest. Runs before Saved is first read.
   */
  private dlSavedChecked = false;
  private async savedFromDownloads(s: MediaState): Promise<void> {
    if (this.dlSavedChecked) return;
    this.dlSavedChecked = true;
    if (this.d.local.exists(DL_SAVED_MARK)) return;
    const have = new Set((s.saved ?? []).map((x) => postKey(x.sourceId, x.post.id)));
    const add = (s.downloads ?? []).filter((d) => !have.has(postKey(d.sourceId, d.post.id))).map((d) => ({ sourceId: d.sourceId, post: { ...d.post }, at: d.at }));
    if (add.length) {
      s.saved = [...(s.saved ?? []), ...add].sort((a, b) => b.at - a.at).slice(0, MAX_SAVED);
      await this.saveState('saved');
    }
    this.d.local.mkdirp('media');
    await this.d.local.writeText(DL_SAVED_MARK, JSON.stringify({ v: 1 }));
  }

  async saved(range?: { offset?: unknown; limit?: unknown }): Promise<SavedEntry[]> {
    const s = await this.loadState();
    await this.savedFromDownloads(s);
    const live = new Set((await this.index()).map((e) => e.id));
    const all = (s.saved ?? []).filter((x) => live.has(x.sourceId));
    // A page of it (the Saved grid pages as it scrolls); no range = the whole list, as before.
    const off = typeof range?.offset === 'number' && range.offset > 0 ? Math.floor(range.offset) : 0;
    const lim = typeof range?.limit === 'number' && range.limit > 0 ? Math.floor(range.limit) : undefined;
    return this.withTruth(off || lim !== undefined ? all.slice(off, lim !== undefined ? off + lim : undefined) : all);
  }

  /**
   * What is in Saved without the posts: postKey()s ("sourceId|postId"), newest first, and the count (~25 bytes a post
   * instead of ~210). For the tile bookmarks' saved/not-saved state.
   */
  async savedKeys(): Promise<{ keys: string[]; count: number }> {
    const keys = (await this.saved()).map((x) => postKey(x.sourceId, x.post.id));
    return { keys, count: keys.length };
  }

  /** Which of these postKey()s are in Saved (the tiles on screen; at most 2000 asked). */
  async savedHas(keys: unknown): Promise<string[]> {
    const want = (Array.isArray(keys) ? keys : []).filter((k): k is string => typeof k === 'string' && k.length < 400).slice(0, 2000);
    if (!want.length) return [];
    const s = await this.loadState();
    await this.savedFromDownloads(s);
    const have = new Set((s.saved ?? []).map((x) => postKey(x.sourceId, x.post.id)));
    return want.filter((k) => have.has(k));
  }

  /** Save or unsave a post (the tile's fields are kept so the Saved grid draws without asking the site). */
  /** `count`: Saved's size afterwards, `key`: the post's postKey(), so the UI updates its counts without re-reading the list. */
  async save(sourceId: string, post: unknown, on: unknown): Promise<{ saved: boolean; count: number; key: string }> {
    const p = cleanPost(post);
    if (!p) throw invalid('post is required');
    const s = await this.loadState();
    // The one-time copy runs first, so an unsave right here is never undone by it.
    await this.savedFromDownloads(s);
    const rest = (s.saved ?? []).filter((x) => !(x.sourceId === sourceId && x.post.id === p.id));
    if (on === true) {
      const keep: SavedEntry['post'] = { id: p.id, title: p.title, hasVideo: p.hasVideo };
      if (p.cover) keep.cover = p.cover;
      if (p.durationSec !== undefined) keep.durationSec = p.durationSec;
      if (p.height !== undefined) keep.height = p.height;
      if (p.photoCount !== undefined) keep.photoCount = p.photoCount;
      s.saved = [{ sourceId, post: keep, at: this.d.now() }, ...rest].slice(0, MAX_SAVED);
    } else s.saved = rest;
    await this.saveState('saved');
    // Taste: a save counts +1.5 while the post stays saved.
    await this.tasteSignal('save', sourceId, p, on === true).catch(() => undefined);
    return { saved: on === true, count: (await this.saved()).length, key: postKey(sourceId, p.id) };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // ERO › Likes and the taste model (taste.ts): ♥ on posts, For You on ERO Home, the For You sort, the Watch feed's
  // lean, Settings › ERO › Your Taste.

  /** The last feature context and what it was made from (taste.ts remembers features per context: keep it while equal). */
  private featureCtxCache: { sig: string; tax: unknown; ctx: FeatureCtx } | null = null;
  /** The learned part of the taste model, per taste version and feature context (taste.ts modelAt scales it to now). */
  private tasteBaseCache: { ver: number; ctx: FeatureCtx; base: TasteBase } | null = null;

  /** Genre normalization (the same genre key + the user's merges as the genre grids) and source names for features. */
  private async featureCtx(): Promise<FeatureCtx> {
    const aliases = await this.genreAliases();
    const index = await this.index();
    const sig = JSON.stringify([aliases, index.map((e) => [e.id, e.name])]);
    const tax = this.taxonomy();
    const had = this.featureCtxCache;
    if (had && had.sig === sig && had.tax === tax) return had.ctx;
    const names = new Map(index.map((e) => [e.id, e.name] as const));
    const memo = new Map<string, { key: string; label: string } | null>();
    const ctx: FeatureCtx = {
      genre: (name) => {
        let v = memo.get(name);
        if (v !== undefined) return v;
        const k = genreKey(name);
        v = !k || this.categoryOf([name]) === -1 ? null : { key: mergedKey(k, aliases), label: tidyGenreName(name) };
        memo.set(name, v);
        return v;
      },
      sourceName: (id) => names.get(id),
    };
    this.featureCtxCache = { sig, tax, ctx };
    return ctx;
  }

  /** A post with its people/genres: the post as given, else the copy in Recently Viewed or the For You pool. */
  private async richPost(sourceId: string, p: Partial<MediaPost> & { id: string }): Promise<TastePost> {
    if (p.groups?.length) return keepPost(p, false);
    const h = (await this.loadState()).history.find((x) => x.sourceId === sourceId && x.post.id === p.id);
    const pool = h?.post.groups?.length ? undefined : (await this.taste.poolEntries()).find((x) => x.sourceId === sourceId && x.post.id === p.id);
    const groups = h?.post.groups?.length ? h.post.groups : pool?.post.groups;
    return keepPost({ ...(pool?.post ?? {}), ...(h?.post ?? {}), ...p, ...(groups ? { groups } : {}) }, false);
  }

  private async tasteSignal(k: SignalKind, sourceId: string, p: Partial<MediaPost> & { id: string }, on = true): Promise<void> {
    await this.taste.signal(k, sourceId, on ? await this.richPost(sourceId, p) : { id: p.id, hasVideo: p.hasVideo === true }, on);
  }

  /** The model now, with the hidden people/genres muted hard. */
  private async tasteModel(ctx?: FeatureCtx): Promise<{ model: TasteModel; ctx: FeatureCtx; hidden: Set<string> }> {
    const c = ctx ?? (await this.featureCtx());
    const prefs = await this.prefs();
    const hidden = prefs.hidden.flatMap((h) => {
      const key = hiddenKeyOf(h, c);
      return key ? [{ key, label: h.kind === 'genre' ? tidyGenreName(h.name) : h.name, type: h.kind === 'genre' ? ('genre' as const) : ('person' as const) }] : [];
    });
    const file = await this.taste.load();
    const now = this.d.now();
    const had = this.tasteBaseCache;
    const base = had && had.ver === this.taste.version && had.ctx === c ? had.base : buildBase(file, c, now);
    this.tasteBaseCache = { ver: this.taste.version, ctx: c, base };
    return { model: modelAt(base, now, hidden), ctx: c, hidden: new Set(hidden.map((h) => h.key)) };
  }

  /** ♥ a post (or take the heart off). The tile's fields and its people/genres are kept (the Liked grid, the model). */
  async like(sourceId: string, post: unknown, on: unknown): Promise<{ liked: boolean; count: number; key: string }> {
    const p = cleanPost(post);
    if (!p) throw invalid('post is required');
    if (!sourceId) throw invalid('sourceId is required');
    const rich = await this.richPost(sourceId, p);
    return this.taste.like(sourceId, { ...keepPost(p, true), ...(rich.groups ? { groups: rich.groups } : {}) }, on === true);
  }

  /** Which of these postKey()s are liked (the hearts on screen; at most 2000 asked). */
  async likedHas(keys: unknown): Promise<string[]> {
    const want = (Array.isArray(keys) ? keys : []).filter((k): k is string => typeof k === 'string' && k.length < 400).slice(0, 2000);
    if (!want.length) return [];
    const have = new Set((await this.taste.load()).likes.map((x) => postKeyOf(x.sourceId, x.post.id)));
    return want.filter((k) => have.has(k));
  }

  /** The Liked grid, newest first (sources that are gone left out), paged. */
  async liked(offset: unknown, limit: unknown): Promise<{ items: LikeEntry[]; total: number }> {
    const live = new Set((await this.index()).map((e) => e.id));
    const all = (await this.taste.load()).likes.filter((x) => live.has(x.sourceId));
    const o = typeof offset === 'number' && offset > 0 ? Math.floor(offset) : 0;
    const n = typeof limit === 'number' && limit >= 0 ? Math.min(500, Math.floor(limit)) : all.length;
    return { items: await this.withTruth(all.slice(o, o + n)), total: all.length };
  }

  /** A skipped post in the Watch feed (left within ~3 s): −0.5. Only `skip` comes from the UI (the rest are recorded here). */
  async tasteSignalFromUi(kind: unknown, sourceId: string, post: unknown): Promise<{ ok: true }> {
    if (kind !== 'skip') throw invalid('kind must be skip');
    const p = cleanPost(post);
    if (!p || !sourceId) throw invalid('sourceId and post are required');
    await this.tasteSignal('skip', sourceId, p);
    return { ok: true };
  }

  /**
   * Settings › ERO › Your Taste: what the app learned, grouped (strongest first), with each feature's strength
   * 0..1 of the strongest; removed (muted) features listed apart so they can be restored.
   */
  async tasteSummary(): Promise<{ likes: number; signals: number; ready: boolean; groups: { type: string; items: { key: string; label: string; weight: number; strength: number }[] }[]; muted: { key: string; label: string }[] }> {
    const { model, ctx } = await this.tasteModel();
    const f = await this.taste.load();
    const byType = new Map<string, { key: string; label: string; weight: number; strength: number }[]>();
    for (const [key, w] of model.weights) {
      const feat = model.features.get(key);
      if (!feat || w <= 0.01) continue;
      const list = byType.get(feat.type) ?? [];
      list.push({ key, label: feat.label, weight: Math.round(w * 100) / 100, strength: w });
      byType.set(feat.type, list);
    }
    // Strength = share of the strongest feature of the same group (the bar).
    for (const list of byType.values()) {
      const max = Math.max(...list.map((x) => x.strength));
      for (const x of list) x.strength = max > 0 ? Math.round((x.strength / max) * 100) / 100 : 0;
    }
    const order = ['genre', 'person', 'source', 'length', 'res', 'type'];
    const groups = order.flatMap((type) => {
      const items = (byType.get(type) ?? []).sort((a, b) => b.weight - a.weight || a.label.localeCompare(b.label)).slice(0, 40);
      return items.length ? [{ type, items }] : [];
    });
    // A muted feature's label: from any stored post that has it.
    const labels = new Map<string, string>();
    if (f.muted.length) {
      const want = new Set(f.muted);
      for (const x of [...f.likes, ...f.signals]) {
        for (const feat of featuresOfCached(x.sourceId, x.post, ctx)) if (want.delete(feat.key)) labels.set(feat.key, feat.label);
        if (!want.size) break;
      }
    }
    return { likes: f.likes.length, signals: f.signals.length, ready: model.ready, groups, muted: f.muted.map((key) => ({ key, label: labels.get(key) ?? key.replace(/^[a-z]+:/, '') })) };
  }

  /** Remove a feature from my taste (on = true) or put it back (on = false: the Undo). */
  async tasteMute(key: unknown, on: unknown): Promise<{ muted: boolean }> {
    if (typeof key !== 'string' || !/^(genre|person|source|length|res|type):/.test(key) || key.length > 400) throw invalid('key is required');
    return this.taste.mute(key, on === true);
  }

  async tasteReset(): Promise<{ removed: number }> {
    return this.taste.reset();
  }

  /**
   * ERO Home › For You: the best matches among posts the app listed in the last 7 days (at most 2,000), leaving out
   * liked and already-opened posts, the hide rules (AI-made, hidden people/genres, excluded genres), sources that
   * are gone and posts behind another pill. Fewer than 3 likes: no picks (`ready: false`: the hint card).
   */
  async forYou(type: unknown, limit?: unknown): Promise<{ ready: boolean; likes: number; items: (MediaPost & { sourceId: string; why: string })[] }> {
    const t = homeTypeOf(type);
    const n = typeof limit === 'number' && limit > 0 ? Math.min(100, Math.floor(limit)) : 20;
    const { model, ctx, hidden } = await this.tasteModel();
    if (!model.ready) return { ready: false, likes: model.likes, items: [] };
    const s = await this.loadState();
    const f = await this.taste.load();
    const skip = new Set([...f.likes.map((x) => postKeyOf(x.sourceId, x.post.id)), ...s.history.map((x) => postKeyOf(x.sourceId, x.post.id))]);
    const live = new Set((await this.index()).map((e) => e.id));
    const tests = new Map<string, (x: Pick<MediaPost, 'title' | 'groups'>) => boolean>();
    const scored: { p: MediaPost & { sourceId: string; why: string }; score: number }[] = [];
    for (const e of await this.taste.poolEntries()) {
      if (!live.has(e.sourceId) || skip.has(postKeyOf(e.sourceId, e.post.id))) continue;
      let shown = tests.get(e.sourceId);
      if (!shown) tests.set(e.sourceId, (shown = await this.shownTest(e.sourceId)));
      const post: MediaPost = { title: '', groups: [], ...e.post };
      if (!shown(post) || !homeTypeMatch(post, t)) continue;
      const feats = featuresOfCached(e.sourceId, e.post, ctx);
      // A hidden genre / person under another source's spelling (the hide rule matches its own spelling only).
      if (hidden.size && feats.some((x) => hidden.has(x.key))) continue;
      const sc = scoreFeatures(model, feats);
      if (sc.score <= 0) continue;
      scored.push({ p: { ...post, sourceId: e.sourceId, why: whyText(sc.why) }, score: sc.score });
    }
    scored.sort((a, b) => b.score - a.score);
    const truths = await this.knownTruth();
    const items = scored.slice(0, n).map((x) => x.p);
    for (const x of items) applyTruth(x, truths.get(postKey(x.sourceId, x.id)));
    return { ready: true, likes: model.likes, items };
  }

  /**
   * The Watch feed's lean (media.tasteLean): with 3+ likes, the queue reordered ~75 % best matches / 25 % exploration
   * (taste.ts leanOrder; nothing dropped). `order`: indexes into `items`; `why` per item ('' = no match).
   */
  async tasteLean(items: unknown): Promise<{ ready: boolean; order: number[]; why: string[] }> {
    const list = (Array.isArray(items) ? items : []).slice(0, 2000) as { sourceId?: unknown; post?: unknown }[];
    const { model, ctx } = await this.tasteModel();
    const scores: number[] = [];
    const why: string[] = [];
    for (const x of list) {
      const p = typeof x?.sourceId === 'string' ? cleanPost(x.post) : null;
      const sc = p && model.ready ? scoreFeatures(model, featuresOfCached(x.sourceId as string, keepPost(p, false), ctx)) : { score: 0, why: [] };
      scores.push(sc.score);
      why.push(whyText(sc.why));
    }
    return { ready: model.ready, order: model.ready ? leanOrder(scores) : scores.map((_, i) => i), why };
  }

  /** The For You sort's scorer for a list buffer (0 = nothing matched; no ranking before 3 likes). */
  private async tasteScorer(): Promise<(x: ListItem) => number | undefined> {
    const { model, ctx, hidden } = await this.tasteModel();
    if (!model.ready) return () => undefined;
    const memo = new Map<ListItem, number>();
    return (x) => {
      let v = memo.get(x);
      if (v === undefined) {
        const feats = featuresOfCached(x.sourceId, x, ctx);
        memo.set(x, (v = hidden.size && feats.some((f) => hidden.has(f.key)) ? -1 : scoreFeatures(model, feats).score));
      }
      return v > 0 ? v : undefined;
    };
  }

  /**
   * A video's playable address. `kept`: the player may take the last one looked up for this video while its link is
   * still good (stream-life.ts: until a minute before the expiry the link names, 10 min when it names none; kept on the
   * device in the result cache, so a reopened app starts a reel without the site's lookup). Every lookup (kept or not:
   * downloads and the player's rescue ask fresh) replaces the kept one.
   */
  async video(sourceId: string, ref: string, opts?: { kept?: boolean }): Promise<MediaStream> {
    const a = await this.adapter(sourceId);
    const results = this.d.net?.results;
    const key = ResultCache.key(`media:${sourceId}`, String(a.version), 'stream', [ref]);
    if (results && opts?.kept === true) {
      const hit = await results.peek<{ s: MediaStream; until: number }>(key, STREAM_KEEP_MAX_MS);
      if (hit && hit.until > this.d.now()) return hit.s;
      // A warm-up (warmVideo) is looking it up right now: its answer, not a second lookup.
      const going = this.streamLookups.get(key);
      if (going) return going;
    }
    return this.keepLookup(key, a, ref);
  }

  /** Video lookups in flight by kept key (warmVideo's background one is joined by the player's tap). */
  private streamLookups = new Map<string, Promise<MediaStream>>();

  private keepLookup(key: string, a: MediaAdapter, ref: string): Promise<MediaStream> {
    const p = this.lookupVideo(a, ref).then((s) => {
      const until = keepUntil(s, this.d.now());
      if (until > this.d.now()) this.d.net?.results?.put(key, { s, until });
      return s;
    });
    this.streamLookups.set(key, p);
    void p.catch(() => undefined).finally(() => {
      if (this.streamLookups.get(key) === p) this.streamLookups.delete(key);
    });
    return p;
  }

  /**
   * The first reel a feed will show, looked up ahead (ERO Home asks when it shows): its post page and video address,
   * as background work (it waits while any of his own calls to the source runs: rate.ts), so Play starts on kept
   * answers. Skipped when the phone allows no read-ahead (Low Data / Low Power Mode: net.policy) or it is kept already.
   */
  async warmVideo(sourceId: string, postId: string, index = 0): Promise<{ warmed: boolean }> {
    const results = this.d.net?.results;
    if (!results || this.d.net?.level?.() === 'none') return { warmed: false };
    const a = await this.adapter(sourceId);
    const bg = background(a);
    const d = cleanDetail(await bg.post(postId));
    const v = d.videos[Math.max(0, Math.min(d.videos.length - 1, index))];
    if (!v) return { warmed: false };
    const key = ResultCache.key(`media:${sourceId}`, String(a.version), 'stream', [v.ref]);
    const hit = await results.peek<{ until: number }>(key, STREAM_KEEP_MAX_MS);
    if ((hit && hit.until > this.d.now() + 60_000) || this.streamLookups.has(key)) return { warmed: true };
    await this.keepLookup(key, bg, v.ref);
    return { warmed: true };
  }

  private async lookupVideo(a: MediaAdapter, ref: string): Promise<MediaStream> {
    const s = cleanStream(await a.resolveVideo(ref));
    // HLS: its versions, so the players start on the top one (variants.ts); a slow read is skipped after 2.5 s.
    const t = this.d.timer;
    const rungs = await readVariants(s, (u, h) => this.d.get(u, h), 2500, t ? (ms) => new Promise<void>((done) => void t.set(ms, done)) : undefined);
    return rungs ? { ...s, variants: rungs } : s;
  }

  private async knownTruth(): Promise<Map<string, Truth>> {
    this.truthMap ??= truthsFrom(await this.readJson<unknown>(this.d.local, TRUTH_FILE, {}));
    return this.truthMap;
  }

  /** Entries holding a post copy (Saved, Recent, Likes, Downloads) with the proven size on it. */
  private async withTruth<T extends { sourceId: string; post: { id: string; height?: number; soft?: number } }>(list: T[]): Promise<T[]> {
    const truths = await this.knownTruth();
    if (truths.size) for (const x of list) applyTruth(x.post, truths.get(postKey(x.sourceId, x.post.id)));
    return list;
  }

  /**
   * What a video really is (owner 2026-12-12: "1440p doesn't feel like 1440p"): the page's player read the decoded
   * picture (or the stream's best version), the native player its presentation size, a download its file. Kept in
   * media/heights-true.json; from then on every tile, the quality sort and filter use it instead of the site's claim
   * (truth.ts). `bitrate` (bits per second) runs the soft check. Returns the post's height and soft now.
   */
  async measured(sourceId: string, postId: string, o: unknown): Promise<{ height: number; soft?: number; changed: boolean }> {
    const r = (o && typeof o === 'object' ? o : {}) as Record<string, unknown>;
    const how = TRUTH_HOWS.includes(r.how as TruthHow) ? (r.how as TruthHow) : null;
    if (!how || !postId) throw invalid('how is stream, play or file');
    const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
    const m = await this.knownTruth();
    const key = postKey(sourceId, postId);
    // A single file played in the page: its bitrate from its size (one 2-byte read), once per post.
    let bitrate = n(r.bitrate);
    const probe = r.probe as { url?: unknown; headers?: unknown } | undefined;
    if (bitrate === undefined && how === 'play' && probe && typeof probe.url === 'string' && m.get(key)?.br === undefined)
      bitrate = await fileBitrate(probe.url, streamHeaders(probe.headers) ?? {}, n(r.duration) ?? 0, (u, h) => this.d.getBytes(u, h));
    const t = truthOf({
      width: n(r.width) ?? 0,
      height: n(r.height) ?? 0,
      how,
      index: Math.max(0, Math.floor(n(r.index) ?? 0)),
      ...(bitrate !== undefined ? { bitrate } : {}),
      ...((f) => (f !== undefined ? { fps: f } : {}))(n(r.fps)),
      ...(typeof r.codecs === 'string' ? { codecs: r.codecs } : {}),
    });
    if (!t) throw invalid('width and height are 16-16384 px');
    const next = mergeTruth(m.get(key), t, Math.max(0, Math.floor(n(r.index) ?? 0)));
    if (next) {
      m.delete(key);
      m.set(key, next);
      while (m.size > MAX_TRUTHS) m.delete(m.keys().next().value as string);
      this.truthDirty = true;
      await this.scheduleBatch();
    }
    const now = m.get(key) as Truth;
    return { height: now.h, ...(now.soft !== undefined ? { soft: now.soft } : {}), changed: !!next };
  }

  private touchHistory(sourceId: string, post: MediaPost): void {
    const s = this.state ?? emptyState();
    const old = s.history.find((x) => x.sourceId === sourceId && x.post.id === post.id);
    // No cover on the post: its first photo, else the one remembered from a list.
    const cover = post.cover ?? (post as Partial<MediaPostDetail>).photos?.[0]?.url ?? old?.post.cover;
    const entry: HistoryEntry = {
      ...(old ?? {}),
      sourceId,
      post: {
        id: post.id,
        title: post.title,
        hasVideo: post.hasVideo,
        ...(cover ? { cover } : {}),
        // Kept so the Recently Viewed tile shows the same pills as the list (length, quality, photo count).
        ...((d) => (d !== undefined ? { durationSec: d } : {}))(post.durationSec ?? this.durations?.get(`${sourceId}|${post.id}`) ?? old?.post.durationSec),
        ...(post.height !== undefined ? { height: post.height } : old?.post.height !== undefined ? { height: old.post.height } : {}),
        ...((post as Partial<MediaPostDetail>).photos?.length ? { photoCount: (post as MediaPostDetail).photos.length } : post.photoCount ? { photoCount: post.photoCount } : old?.post.photoCount ? { photoCount: old.post.photoCount } : {}),
        ...((g) => (g?.length ? { groups: g.slice(0, 12).map((x) => ({ kind: x.kind, id: x.id, name: x.name })) } : {}))(post.groups?.length ? post.groups : old?.post.groups),
      },
      at: this.d.now(),
    };
    s.history = [entry, ...s.history.filter((x) => x !== old)].slice(0, MAX_HISTORY);
  }

  /**
   * A video position (the player every few seconds). Kept in memory at once and written to the small
   * media/progress.json at most every limits.progressMs. `quiet: true`: nothing another screen shows changed, so the
   * UI should not send its app-wide "gallery state changed" refresh for it (only when the player/feed closes).
   */
  async progress(sourceId: string, postId: string, position: unknown, duration: unknown): Promise<{ quiet: true }> {
    const s = await this.loadState();
    const h = s.history.find((x) => x.sourceId === sourceId && x.post.id === postId);
    if (!h) return { quiet: true };
    if (typeof position === 'number' && Number.isFinite(position) && position >= 0) h.position = Math.round(position);
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) h.duration = Math.round(duration);
    h.at = this.d.now();
    if (this.state) await this.saveProgressSoon();
    // Taste: watched to the end (90 % in, or within the last 15 s) counts +1, once per post.
    if (h.position !== undefined && h.duration && (h.position >= h.duration * 0.9 || h.duration - h.position <= 15) && !(await this.taste.hasSignal('end', sourceId, postId)))
      await this.tasteSignal('end', sourceId, h.post).catch(() => undefined);
    return { quiet: true };
  }

  async history(): Promise<HistoryEntry[]> {
    const s = await this.loadState();
    const live = new Set((await this.index()).map((e) => e.id));
    return this.withTruth(s.history.filter((h) => live.has(h.sourceId)));
  }

  async clearHistory(sourceId?: string, postId?: string): Promise<{ removed: number }> {
    if (postId !== undefined && !sourceId) throw invalid('postId needs a sourceId');
    const s = await this.loadState();
    const before = s.history.length;
    s.history = s.history.filter((h) => (sourceId ? h.sourceId !== sourceId || (postId !== undefined && h.post.id !== postId) : false));
    await this.saveState('history', 'progress');
    return { removed: before - s.history.length };
  }

  async follows(): Promise<FollowEntry[]> {
    const s = await this.loadState();
    const live = new Set((await this.index()).map((e) => e.id));
    const covers = await this.loadCovers();
    return s.follows
      .filter((f) => live.has(f.sourceId))
      .map((f) => {
        const known = covers[coverKey(f.sourceId, f.group)];
        return f.cover || !known ? f : { ...f, cover: known };
      });
  }

  async follow(sourceId: string, group: unknown, on: unknown): Promise<{ following: boolean }> {
    const g = groupRef(group);
    const s = await this.loadState();
    s.follows = s.follows.filter((f) => !(f.sourceId === sourceId && f.group.kind === g.kind && f.group.id === g.id));
    if (on === true) {
      const cover = (await this.loadCovers())[coverKey(sourceId, g)];
      s.follows.unshift({ sourceId, group: g, at: this.d.now(), ...(cover ? { cover } : {}) });
    }
    await this.saveState('state');
    return { following: on === true };
  }

  // ---------------------------------------------------------------------------------------------------------------
  // ERO › Home (ero-home.ts): Continue Watching and Following across every source, each source's newest list and its
  // "new since the last visit" count. Hide rules (Hide AI-made posts, hidden people/genres) apply to all of it; the
  // type pill (home.ts) filters every part by the item's own data.

  /** Hide AI-made posts and the hidden people/genres of one source, as one test over a post's own data. */
  private async shownTest(sourceId: string): Promise<(x: Pick<MediaPost, 'title' | 'groups' | 'sensitive'>) => boolean> {
    const prefs = await this.prefs();
    const hid = prefs.hidden.length ? this.hiddenTest(prefs, sourceId) : null;
    const extra = this.excludeExtra();
    const unmarked = await this.unmarkedTest(sourceId);
    return (x) => !hasExcludedGenre(x, extra) && !(prefs.hideAi && isAiMade(x)) && !(hid && (x.groups ?? []).some(hid)) && !unmarked(x);
  }

  /**
   * A post its site did not mark as adult content (MediaPost.sensitive false, e.g. site x's own sensitive-media flag):
   * left out of lists unless its person/series is followed in ERO for that source. Posts without the field (adult-only
   * sites, the user's own bookmarks) always pass.
   */
  private async unmarkedTest(sourceId: string): Promise<(x: Pick<MediaPost, 'groups' | 'sensitive'>) => boolean> {
    const s = await this.loadState();
    const followed = new Set(s.follows.filter((f) => f.sourceId === sourceId).map((f) => `${f.group.kind}|${f.group.id}`));
    return (x) => x.sensitive === false && !(x.groups ?? []).some((g) => followed.has(`${g.kind}|${g.id}`));
  }

  /**
   * The local half of ERO Home: Continue Watching (every source, newest first) and Following with its visit marks
   * (the Home row shows the first 30; `all`: every followed person, for Following's See All screen).
   */
  async home(type: unknown, all = false): Promise<{ watching: HomeWatch[]; following: HomeFollow[] }> {
    const t = homeTypeOf(type);
    const s = await this.loadState();
    const live = new Set((await this.index()).map((e) => e.id));
    const tests = new Map<string, (x: Pick<MediaPost, 'title' | 'groups'>) => boolean>();
    const shown = async (sourceId: string): Promise<(x: Pick<MediaPost, 'title' | 'groups'>) => boolean> => {
      let f = tests.get(sourceId);
      if (!f) tests.set(sourceId, (f = await this.shownTest(sourceId)));
      return f;
    };
    const watching: HomeWatch[] = [];
    for (const h of [...s.history].sort((x, y) => y.at - x.at)) {
      if (watching.length >= 20) break;
      if (!live.has(h.sourceId) || !h.post.hasVideo || !resumable(h.position, h.duration)) continue;
      if (!(await shown(h.sourceId))(h.post) || !homeTypeMatch(h.post, t)) continue;
      watching.push(h);
    }
    const prefs = await this.prefs();
    const covers = await this.loadCovers();
    const following: HomeFollow[] = [];
    for (const f of s.follows) {
      if (!all && following.length >= 30) break;
      if (!live.has(f.sourceId)) continue;
      if (prefs.hidden.length && this.hiddenTest(prefs, f.sourceId)(f.group)) continue;
      if (f.group.kind === 'genre' && prefs.hideAi && isAiTag(f.group.name)) continue;
      const known = covers[coverKey(f.sourceId, f.group)];
      following.push({ ...f, ...(!f.cover && known ? { cover: known } : {}), seenAt: s.seen?.[seenGroupKey(f.sourceId, f.group)] ?? f.at });
    }
    return { watching, following };
  }

  /** ERO Home's cached list pages (newest first where the site can sort so): key → page and when it was read. */
  private homePages = new Map<string, { at: number; page: MediaPage<MediaPost> }>();

  private async homeCached(a: MediaAdapter, sourceId: string, parts: unknown[], read: () => Promise<MediaPage<MediaPost>>): Promise<MediaPage<MediaPost>> {
    const results = this.d.net?.results;
    if (results) return results.get(ResultCache.key(`media:${sourceId}`, String(a.version), 'home', parts), HOME_MEMO, read);
    const key = `${sourceId}|${parts.join('|')}`;
    const hit = this.homePages.get(key);
    if (hit && this.d.now() - hit.at < HOME_TTL_MS) return hit.page;
    const page = await read();
    this.homePages.delete(key);
    this.homePages.set(key, { at: this.d.now(), page });
    while (this.homePages.size > HOME_CACHE_MAX) this.homePages.delete(this.homePages.keys().next().value as string);
    return page;
  }

  /** One page of a source's list behind a pill: its newest posts (Cosplay: its "cos" search), cleaned, unfiltered. */
  /**
   * Self-healing's quiet re-test (src/ui/heal): the source's first list page as the site has it now (unmemo: never a
   * cached answer, so a source that is down can't look fine), behind the owner's own calls.
   */
  async probe(sourceId: string): Promise<{ ok: true }> {
    const a = await this.adapter(sourceId);
    await this.asBackground(a, () => unmemo(a).latest(1, siteKind('all'), {}));
    return { ok: true };
  }

  /** `f` as one of the owner's calls to `a`'s source (rate.ts: its requests go first). */
  private asOwner<R>(a: MediaAdapter, f: () => Promise<R>): Promise<R> {
    const r = this.rates.get(a);
    return r ? r.owner(f) : f();
  }

  /** `f` as background work on `a`'s source: it waits while one of the owner's calls runs there. */
  private asBackground<R>(a: MediaAdapter, f: () => Promise<R>): Promise<R> {
    const r = this.rates.get(a);
    return r ? r.background(f) : f();
  }

  private homeRaw(sourceId: string, a: MediaAdapter, t: HomeType, n: number): Promise<MediaPage<MediaPost>> {
    return this.homeCached(a, sourceId, [t, n], async () => {
      if (t === 'cos') return this.rawSearch(a, 'cos', n, siteSorts(a, 'newest', 'search') ? { sort: 'newest' } : {});
      const site: MediaFilters = siteSorts(a, 'newest', 'latest') ? { sort: 'newest' } : {};
      // The site as it is now (unmemo), still counted as the owner's call (it jumps the host's queue).
      return cleanPage(await this.asOwner(a, () => unmemo(a).latest(n, siteKind(t === 'all' ? 'all' : t), site)), cleanPost);
    });
  }

  /** Does the list come newest first (so a "new" count may stop at the first older post)? */
  private homeNewestFirst(a: MediaAdapter, t: HomeType): boolean {
    return t === 'cos' ? siteSorts(a, 'newest', 'search') : siteSorts(a, 'newest', 'latest') || !a.latestLabel;
  }

  /**
   * ERO Home › a source: one page of its newest posts behind the pill (hide rules and the pill applied to each post's
   * own data), and on page 1 how many are newer than the source's last visit (counted over up to HOME_COUNT_PAGES
   * pages; `more` = there are at least that many). A source seen for the first time is marked now (nothing pretends
   * to be new). A source whose posts carry no dates gets no count.
   */
  async homeFeed(sourceId: string, type: unknown, p: unknown, opts?: { lane?: unknown; refresh?: unknown; grid?: unknown; counts?: unknown }): Promise<HomeFeedPage> {
    const t = homeTypeOf(type);
    // The merged grid (grid: true) keeps only the kinds Settings › Home Feed lets in, in its posts and its "new" count;
    // the Watch feed and every other list ask without it.
    const kinds = opts?.grid === true ? ((await this.sources()).find((x) => x.id === sourceId)?.homeFeed ?? null) : null;
    const inGrid = (x: MediaPost): boolean => homeTypeMatch(x, t) && (!kinds || homeKindShown(x, kinds));
    const n = page(p);
    const a = await this.adapter(sourceId);
    if (opts?.refresh === true && n === 1) {
      for (const k of [...this.homePages.keys()]) if (k.startsWith(`${sourceId}|`)) this.homePages.delete(k);
      // Pull to refresh: the kept copies are read again and awaited, never shown (core.ts does the same for every call).
      this.d.net?.results?.markAllStale();
    }
    const raw = await this.homeRaw(sourceId, a, t, n);
    const shown = await this.shownTest(sourceId);
    const res = await this.filtered(sourceId, a, { ...raw, items: [...raw.items] }, t === 'video' || t === 'photo' ? { type: t } : {}, opts?.lane);
    const out: HomeFeedPage = { ...res, items: res.items.filter(inGrid), ...(res.pending ? { pending: res.pending.filter(inGrid) } : {}) };
    // counts: false (the Watch feed): no "new" count, so page 1 never waits for pages 2-3, and no visit mark.
    if (n !== 1 || opts?.counts === false) return out;
    const s = await this.loadState();
    s.seen ??= {};
    const key = seenSourceKey(sourceId);
    const since = s.seen[key];
    if (since === undefined) {
      s.seen[key] = this.d.now();
      await this.saveState('seen');
      return raw.items.some((x) => x.date) ? { ...out, fresh: { count: 0, more: false } } : out;
    }
    const newest = this.homeNewestFirst(a, t);
    let count = 0;
    let dated = false;
    let complete = false;
    let pg: MediaPage<MediaPost> = raw;
    for (let k = 1; k <= HOME_COUNT_PAGES; k++) {
      if (k > 1) {
        try {
          pg = await this.homeRaw(sourceId, a, t, k);
        } catch {
          break; // the count so far stands, marked "at least"
        }
      }
      const all = countNew(pg.items, since);
      const mine = countNew(pg.items.filter((x) => shown(x) && inGrid(x)), since);
      count += mine.count;
      dated ||= all.dated;
      if (!pg.hasNext || (newest && all.reachedOld)) {
        complete = true;
        break;
      }
    }
    return dated ? { ...out, fresh: { count, more: !complete } } : out;
  }

  /**
   * ERO Home › Following: how many of a followed person's (series', genre's) posts behind the pill are newer than
   * the last time it was opened (or the follow, for one never opened). Reads its newest pages (cached), at most
   * HOME_COUNT_PAGES; null count = its posts carry no dates.
   */
  async followNew(sourceId: string, group: unknown, type: unknown): Promise<{ count: number | null; more: boolean; cover?: string }> {
    const g = groupRef(group);
    const t = homeTypeOf(type);
    const s = await this.loadState();
    const f = s.follows.find((x) => x.sourceId === sourceId && x.group.kind === g.kind && x.group.id === g.id);
    if (!f) return { count: null, more: false };
    const since = s.seen?.[seenGroupKey(sourceId, g)] ?? f.at;
    const a = await this.adapter(sourceId);
    const newest = siteSorts(a, 'newest', 'groups');
    const site: MediaFilters = newest ? { sort: 'newest' } : {};
    const kind = t === 'video' || t === 'photo' ? t : 'all';
    const shown = await this.shownTest(sourceId);
    let count = 0;
    let dated = false;
    let complete = false;
    let cover: string | undefined;
    for (let k = 1; k <= HOME_COUNT_PAGES; k++) {
      let pg: MediaPage<MediaPost>;
      try {
        // homeCached keeps its own copy: the site as it is now underneath (unmemo), no read-ahead.
        pg = await this.homeCached(a, sourceId, ['g', g.kind, g.id, kind, k], async () => cleanPage(await this.asBackground(a, () => unmemo(a).groupPosts(g, k, siteKind(kind), site)), cleanPost));
      } catch (err) {
        if (k === 1) throw err;
        break;
      }
      cover ??= pg.items.find((x) => x.cover)?.cover;
      const all = countNew(pg.items, since);
      count += countNew(pg.items.filter((x) => shown(x) && homeTypeMatch(x, t)), since).count;
      dated ||= all.dated;
      // Without a newest-first order every page read is counted; reading stops at the cap ("at least").
      if (!pg.hasNext || (newest && all.reachedOld)) {
        complete = true;
        break;
      }
    }
    if (cover && !f.cover) await this.rememberCover(sourceId, g, cover);
    return { count: dated ? count : null, more: dated && !complete, ...(cover ? { cover } : {}) };
  }

  /** The user opened a source (or a followed group): its posts up to now stop counting as new on ERO Home. */
  async markSeen(sourceId: string, group?: unknown): Promise<{ at: number | null }> {
    const s = await this.loadState();
    const g = group === undefined || group === null ? null : groupRef(group);
    // Only followed groups keep a mark (opening any other person's page writes nothing).
    if (g && !s.follows.some((f) => f.sourceId === sourceId && f.group.kind === g.kind && f.group.id === g.id)) return { at: null };
    s.seen ??= {};
    const at = this.d.now();
    s.seen[g ? seenGroupKey(sourceId, g) : seenSourceKey(sourceId)] = at;
    await this.saveState('seen');
    return { at };
  }

  /**
   * Follows, history, positions, Saved, downloads and the account-sync marks, kept on the device only (privacy: never
   * in iCloud), each in its own file so a change writes only its part (a video position tick used to rewrite all of
   * it: 1.5 MB with a big Saved list). A single state.json from an older build (schemaVersion 1) is split once: a copy
   * is kept as state.v1.bak.json, the part files are written, and state.json is rewritten as v2 last, so a stop
   * half-way just splits again from the old file next time. A file that can't be read right now gives a temporary
   * empty state that is NOT cached and never saved (saveState only writes this.state), so the real files are not
   * overwritten; the next call tries again. A file that isn't valid JSON is kept aside as <name>.bad-<time>.json.
   */
  private async loadState(): Promise<MediaState> {
    if (this.state) return this.state;
    let text: string | null;
    try {
      text = await this.d.local.readText(STATE);
      if (text === null && this.d.synced.isSynced && this.d.synced.exists(STATE)) {
        text = await this.d.synced.readText(STATE);
        if (text !== null) {
          this.d.local.mkdirp('media');
          await this.d.local.writeText(STATE, text);
          this.d.synced.remove(STATE);
        }
      }
    } catch (err) {
      this.d.log('warn', `media: couldn't read ${STATE}, not saving until it can be read: ${String(err)}`);
      return emptyState();
    }
    const head = text ? await this.parseOrAside<Partial<LegacyState>>(STATE, text) : null;
    if (head && head.schemaVersion !== 2) {
      // An older build's single file: everything is in it.
      this.state = stateFrom(head, {});
      await this.migrate(text as string);
      return this.state;
    }
    const parts: Partial<Record<StatePart, unknown>> = {};
    try {
      for (const part of SPLIT_PARTS) {
        const t = await this.d.local.readText(PART_FILES[part]);
        parts[part] = t ? await this.parseOrAside(PART_FILES[part], t) : null;
      }
    } catch (err) {
      this.d.log('warn', `media: couldn't read the gallery state, not saving until it can be read: ${String(err)}`);
      return emptyState();
    }
    this.state = stateFrom(head ?? {}, parts);
    return this.state;
  }

  private async parseOrAside<T>(file: string, text: string): Promise<T | null> {
    try {
      const v = JSON.parse(text) as unknown;
      return v && typeof v === 'object' ? (v as T) : null;
    } catch {
      const aside = `${file.replace(/\.json$/, '')}.bad-${this.d.now()}.json`;
      this.d.log('warn', `media: ${file} is not valid JSON; kept as ${aside}`);
      await this.d.local.writeText(aside, text).catch(() => undefined);
      return null;
    }
  }

  /** True until state.json is the split (v2) head: every save then also tries to write it. */
  private legacyHead = false;

  private async migrate(oldText: string): Promise<void> {
    this.legacyHead = true;
    try {
      this.d.local.mkdirp('media');
      if (!this.d.local.exists(STATE_BACKUP)) await this.d.local.writeText(STATE_BACKUP, oldText);
      await this.saveState(...SPLIT_PARTS, 'state');
      this.d.log('info', `media: gallery state split into part files (${oldText.length} chars before)`);
    } catch (err) {
      this.d.log('warn', `media: couldn't split the gallery state yet: ${String(err)}`);
    }
  }

  /** Writes the named parts of the state (state.json last); no parts = all of them. */
  private async saveState(...parts: StatePart[]): Promise<void> {
    if (!this.state) return;
    const want = new Set<StatePart>(parts.length ? parts : [...SPLIT_PARTS, 'state']);
    // Positions waiting for their timer go along with any other write (the file is small).
    if (this.progressDirty) want.add('progress');
    if (this.legacyHead) want.add('state');
    if (want.has('progress')) this.clearProgressTimer();
    this.d.local.mkdirp('media');
    for (const part of [...SPLIT_PARTS, 'state'] as StatePart[]) {
      if (!want.has(part)) continue;
      if (part === 'progress') {
        this.progressDirty = false;
        this.progressAt = this.d.now();
      }
      await this.d.local.writeText(PART_FILES[part], serializePart(this.state, part));
      if (part === 'state') this.legacyHead = false;
    }
  }

  private progressDirty = false;
  private progressAt = 0;
  private progressTimer: number | undefined;

  private clearProgressTimer(): void {
    if (this.progressTimer !== undefined) this.d.timer?.clear(this.progressTimer);
    this.progressTimer = undefined;
  }

  /**
   * A position changed: written at most every limits.progressMs (10 s), the last one by a timer, and on flush() /
   * the app going to the background. Without a timer the first change is written and later ones wait for flush().
   */
  private async saveProgressSoon(): Promise<void> {
    this.progressDirty = true;
    const wait = this.progressAt + this.limit('progressMs') - this.d.now();
    if (wait <= 0) return this.saveState('progress');
    const t = this.d.timer;
    if (!t || this.progressTimer !== undefined) return;
    this.progressTimer = t.set(wait, () => {
      this.progressTimer = undefined;
      if (this.progressDirty) void this.saveState('progress').catch((err: unknown) => this.d.log('warn', `media: positions not saved: ${String(err)}`));
    });
  }

  private batchTimer: number | undefined;

  /**
   * Learned lengths, photo counts and group covers are written together after limits.batchMs (several list pages in a
   * row make one write), or right away without a timer.
   */
  private scheduleBatch(): Promise<void> {
    if (!this.durationsDirty && !this.photoCountsDirty && !this.coversDirty && !this.heightsDirty && !this.truthDirty) return Promise.resolve();
    const t = this.d.timer;
    if (!t) return this.writeBatch();
    // Big learned maps (tens of thousands of posts) are rewritten at most every 15 s; flush() writes at once.
    const big = (this.durations?.size ?? 0) + (this.photoCounts?.size ?? 0) > 10_000;
    this.batchTimer ??= t.set(big ? Math.max(15_000, this.limit('batchMs')) : this.limit('batchMs'), () => {
      this.batchTimer = undefined;
      void this.writeBatch().catch((err: unknown) => this.d.log('warn', `media: lengths/covers not saved: ${String(err)}`));
    });
    return Promise.resolve();
  }

  private async writeBatch(): Promise<void> {
    if (this.batchTimer !== undefined) this.d.timer?.clear(this.batchTimer);
    this.batchTimer = undefined;
    await this.saveDurations();
    await this.savePhotoCounts();
    if (this.heightsDirty && this.heightsMap) {
      this.heightsDirty = false;
      this.d.local.mkdirp('media');
      await this.d.local.writeText(HEIGHTS, factsJson(this.heightsMap));
    }
    if (this.truthDirty && this.truthMap) {
      this.truthDirty = false;
      this.d.local.mkdirp('media');
      await this.d.local.writeText(TRUTH_FILE, truthsJson(this.truthMap));
    }
    if (this.coversDirty && this.covers) {
      this.coversDirty = false;
      this.d.local.mkdirp('media');
      await this.d.local.writeText(COVERS, JSON.stringify(this.covers));
    }
  }

  /** A backup restore rewrote the files: pending writes go first, then the state is read again on next use. */
  async reloadState(): Promise<void> {
    await this.flush().catch(() => undefined);
    this.state = null;
    this.prefsCache = null;
    this.taste.reload();
  }

  /** Writes everything waiting for a timer now (media.flush; the app going to the background). */
  async flush(): Promise<void> {
    await this.writeBatch();
    if (this.progressDirty) await this.saveState('progress');
    await this.taste.flush();
  }

  private coversDirty = false;

  private async loadCovers(): Promise<Record<string, string>> {
    this.covers ??= await this.readJson<Record<string, string>>(this.d.local, COVERS, {});
    return this.covers;
  }

  /** Group covers: the most recently seen MAX_COVERS kept (a cover seen again moves to the end). */
  private async rememberCover(sourceId: string, group: MediaGroupRef, cover: string): Promise<void> {
    const c = await this.loadCovers();
    const key = coverKey(sourceId, group);
    const had = c[key];
    if (had === cover && Object.keys(c).at(-1) === key) return;
    delete c[key];
    c[key] = cover;
    const keys = Object.keys(c);
    if (keys.length > MAX_COVERS) for (const k of keys.slice(0, keys.length - MAX_COVERS)) delete c[k];
    if (had === cover) return; // re-ordered only: written with the next real change
    this.coversDirty = true;
    await this.scheduleBatch();
  }
}

/** The parts of the gallery state and their files (state.json holds the follows). */
type StatePart = 'state' | 'saved' | 'downloads' | 'history' | 'progress' | 'synced' | 'seen';
const SPLIT_PARTS: readonly StatePart[] = ['saved', 'downloads', 'history', 'progress', 'synced', 'seen'];
const PART_FILES: Record<StatePart, string> = {
  state: STATE,
  saved: 'media/saved.json',
  downloads: 'media/downloads.json',
  history: 'media/history.json',
  progress: 'media/progress.json',
  synced: 'media/account-synced.json',
  seen: 'media/seen.json',
};
/** The old single state.json, kept as it was when it was split (never read back by the app; a safety copy). */
const STATE_BACKUP = 'media/state.v1.bak.json';

/** state.json as older builds wrote it (everything in one file), or the v2 head (follows; older builds also kept the
 *  removed enhance queue there, dropped by clearEnhanceState). */
interface LegacyState {
  schemaVersion: number;
  follows: FollowEntry[];
  history: HistoryEntry[];
  saved: SavedEntry[];
  downloads: DownloadEntry[];
  accountSynced: Record<string, string[]>;
}

/** One position: [seconds in, length, when]. */
type ProgressRow = [number | null, number | null, number];

function itemsOf(v: unknown): unknown {
  return v && typeof v === 'object' && 'items' in v ? v.items : undefined;
}

/** The in-memory state from the head (v2 state.json, or a whole v1 file) and the part files (v2). */
function stateFrom(head: Partial<LegacyState>, parts: Partial<Record<StatePart, unknown>>): MediaState {
  const arr = <T>(part: StatePart, legacy: unknown): T[] => {
    const v = part in parts ? itemsOf(parts[part]) : legacy;
    return Array.isArray(v) ? (v as T[]) : [];
  };
  const history = arr<HistoryEntry>('history', head.history);
  const prog = itemsOf(parts.progress);
  if (prog && typeof prog === 'object') {
    const rows = prog as Record<string, ProgressRow>;
    for (const h of history) {
      const r = rows[postKey(h.sourceId, h.post?.id ?? '')];
      if (!Array.isArray(r)) continue;
      if (typeof r[0] === 'number') h.position = r[0];
      if (typeof r[1] === 'number') h.duration = r[1];
      if (typeof r[2] === 'number' && r[2] > (h.at ?? 0)) h.at = r[2];
    }
  }
  const synced = 'synced' in parts ? itemsOf(parts.synced) : head.accountSynced;
  const seenRaw = itemsOf(parts.seen);
  const seen: Record<string, number> = {};
  if (seenRaw && typeof seenRaw === 'object' && !Array.isArray(seenRaw)) for (const [k, v] of Object.entries(seenRaw)) if (typeof v === 'number' && Number.isFinite(v)) seen[k] = v;
  return {
    schemaVersion: 2,
    follows: Array.isArray(head.follows) ? head.follows : [],
    history,
    saved: arr<SavedEntry>('saved', head.saved),
    downloads: arr<DownloadEntry>('downloads', head.downloads),
    // Kept across launches: without it every launch looked like a first sync (25 pages) and re-added posts the
    // user had removed from Saved.
    ...(synced && typeof synced === 'object' && !Array.isArray(synced) ? { accountSynced: synced as Record<string, string[]> } : {}),
    seen,
  };
}

function serializePart(s: MediaState, part: StatePart): string {
  switch (part) {
    case 'state':
      return JSON.stringify({ schemaVersion: 2, follows: s.follows });
    case 'saved':
      return JSON.stringify({ schemaVersion: 1, items: s.saved ?? [] });
    case 'downloads':
      return JSON.stringify({ schemaVersion: 1, items: s.downloads ?? [] });
    case 'history':
      return JSON.stringify({ schemaVersion: 1, items: s.history.map(({ position: _p, duration: _d, ...h }) => h) });
    case 'progress': {
      const rows: Record<string, ProgressRow> = {};
      for (const h of s.history) if (h.position !== undefined || h.duration !== undefined) rows[postKey(h.sourceId, h.post.id)] = [h.position ?? null, h.duration ?? null, h.at];
      return JSON.stringify({ schemaVersion: 1, items: rows });
    }
    case 'synced':
      return JSON.stringify({ schemaVersion: 1, items: s.accountSynced ?? {} });
    case 'seen':
      return JSON.stringify({ schemaVersion: 1, items: s.seen ?? {} });
  }
}
