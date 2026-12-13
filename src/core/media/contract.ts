/**
 * Media sources (personal flavor only): sites organised by people and series, whose posts hold photo sets and/or videos.
 * The app shows them as Browse › Galleries: a source's Latest / People / Series grids, a group's All / Videos / Photos
 * gallery, a post's photos (swipe viewer) and videos (the app's own player). No site is built into the app: each source
 * is an adapter file the user adds from Files (it is stored on the device, never in this repository).
 *
 * Adapter file format "tachinovel-media/1", a CommonJS module:
 *
 *   module.exports = { format: 'tachinovel-media/1', create(ctx) { return adapter; } };
 *
 * `create` gets a MediaContext (HTTP without CORS, an HTML parser, AES/base64/SHA-256 helpers, the site's cookies) and
 * returns a MediaAdapter. The adapter reads what the site serves free: no paywalls, never a password. A site that needs
 * the user's own account declares `signIn`: the user signs in themself in the app's visible browser sheet, and the
 * adapter's requests then carry that session's cookies.
 */

import type { HlsRung } from './variants.ts';

export const MEDIA_FORMAT = 'tachinovel-media/1';

/** How a source groups its posts: by the person in them, or by the show/game/series. */
/** person: who is in it; series: what it is from; genre: what kind it is (the universal genre search matches these across sources). */
export type GroupKind = 'person' | 'series' | 'genre';
export const GROUP_KINDS: readonly GroupKind[] = ['person', 'series', 'genre'];
/** What an adapter lists when it doesn't say (adapters before genres). */
export const DEFAULT_KINDS: readonly GroupKind[] = ['person', 'series'];

/** Which posts a gallery shows. */
/** What a list shows: everything, video-only posts, photo-only posts, or posts with both videos and photos. */
export type PostFilter = 'all' | 'video' | 'photo' | 'both';

/**
 * Order of a post list. relevance = the site's best match (searches); newest first; views, rating = most popular;
 * foryou = best match for my likes first (taste.ts, the app's own ranking: never a site sort).
 */
export type MediaSort = 'relevance' | 'newest' | 'views' | 'rating' | 'longest' | 'shortest' | 'quality' | 'foryou';
export const MEDIA_SORTS: readonly MediaSort[] = ['relevance', 'newest', 'views', 'rating', 'longest', 'shortest', 'quality', 'foryou'];
/** Sorts the app does itself on what it has loaded (by known length / height / my taste); never sent to a source. */
export const APP_SORTS: readonly MediaSort[] = ['shortest', 'quality', 'foryou'];
/** Sorts only the app can do (an adapter declaring one is ignored). */
export const APP_ONLY_SORTS: readonly MediaSort[] = ['foryou'];
/** Posted within the last day/week/month/year. */
export type MediaWithin = 'day' | 'week' | 'month' | 'year';
export const MEDIA_WITHIN: readonly MediaWithin[] = ['day', 'week', 'month', 'year'];

/**
 * Filters the user set on a post list (search results, Latest, a group's gallery). Every field is optional. The adapter
 * applies what the site can do server-side (map minutes to the site's nearest length bucket, a quality to its HD
 * filter); the app then also drops posts whose durationSec/height fall outside, so a filter is exact wherever the
 * adapter fills those fields.
 */
export interface MediaFilters {
  sort?: MediaSort;
  /** Posts per page the app asks for (only set when the adapter declares pageSizes; adapters may ignore it). */
  perPage?: number;
  /** Length bounds in minutes (min inclusive, max inclusive). */
  minMinutes?: number;
  maxMinutes?: number;
  /** Lowest video height in pixels: 720 = HD, 1080 = Full HD, 2160 = 4K. */
  minHeight?: number;
  within?: MediaWithin;
  /** Videos only / photos only. */
  type?: PostFilter;
}

/** The lists a sort can be declared for in MediaFilterSupport.sortsOn (groups = a person/series/genre's posts). */
export type MediaSortEntry = 'latest' | 'search' | 'groups' | 'feed';

/** Which MediaFilters the adapter applies on the site (the app shows only those controls). */
export interface MediaFilterSupport {
  sorts?: MediaSort[];
  /**
   * Where each sort works, when it differs per list (e.g. most viewed only in search). A list named here sorts
   * only by the sorts listed for it; a list not named uses `sorts`. A sort the site doesn't do on a list is done by
   * the app over a gathered buffer (media.list). A site sort is taken as one order across pages, even if loose.
   */
  sortsOn?: Partial<Record<MediaSortEntry, MediaSort[]>>;
  duration?: boolean;
  quality?: boolean;
  within?: boolean;
  type?: boolean;
}

export interface MediaGroupRef {
  kind: GroupKind;
  id: string;
  name: string;
}

export interface MediaGroup extends MediaGroupRef {
  /** Number of posts, when the site says. */
  count?: number;
  /** A picture for the group's card (the adapter may leave it out; the app then uses its newest post's cover). */
  cover?: string;
}

export interface MediaPost {
  id: string;
  title: string;
  /** Cover image URL (absolute). */
  cover?: string;
  /** ISO date. */
  date?: string;
  hasVideo: boolean;
  /** Number of photos, when known without opening the post. */
  photoCount?: number;
  /** Video length in seconds (tile badge, length filter). */
  durationSec?: number;
  /** Best video size in pixels as its shorter side, e.g. 1080 for 1920x1080 and for a vertical 1080x1920 (tile badge "1080p", quality filter). */
  height?: number;
  /**
   * Width in pixels of that same video, when the adapter knows both sides: the app then keeps min(width, height) as
   * `height` (so an adapter may pass a raw 1080x1920 as width 1080 + height 1920) and drops `width`.
   */
  width?: number;
  /**
   * Set by the app, never by an adapter (truth.ts): the shorter side this video's bitrate can really fill when that is
   * proven well under `height` (a "1440p" carrying 720p detail). Badges then read "~720p"; the quality sort and filter
   * use it.
   */
  soft?: number;
  /** View count, when the site shows one. */
  views?: number;
  /** Likes or rating, 0-100 (percent), when the site shows one. */
  rating?: number;
  groups?: MediaGroupRef[];
  /** Bookmarked on the user's own site account (sources with bookmark()), when the site says. */
  accountSaved?: boolean;
  /**
   * The site's own adult-content mark, for a site that mixes in other posts (e.g. a social feed): false = the site did
   * not mark it; the app then leaves it out of every list unless its person/series is followed in ERO. Left out by
   * adult-only sites and on lists that must never be filtered (the user's own bookmarks): always shown then.
   */
  sensitive?: boolean;
}

export interface MediaPhoto {
  url: string;
  /** A small version for the post's photo grid (optional; the grid falls back to `url`). */
  thumb?: string;
  width?: number;
  height?: number;
}

export interface MediaVideo {
  /** Opaque to the app: handed back to resolveVideo. */
  ref: string;
  title?: string;
  poster?: string;
  /** Seconds, when the post page states each clip's length (shown on its tile). */
  durationSec?: number;
}

export interface MediaPostDetail extends MediaPost {
  photos: MediaPhoto[];
  videos: MediaVideo[];
  groups: MediaGroupRef[];
  /** The post's page on the site (Open in Safari, Share). */
  url?: string;
}

export interface MediaStream {
  url: string;
  type: 'hls' | 'mp4';
  poster?: string;
  /** Request headers the stream needs (unused by the WebView player; kept for a native player). */
  headers?: Record<string, string>;
  /** An MP4 whose HEVC track is tagged 'hev1': only the native player can play it (it re-tags it to 'hvc1'). */
  retag?: boolean;
  /**
   * Set by the app (media.video), never by an adapter: an HLS stream's versions read from its multivariant playlist
   * (variants.ts), so the players can start on the top one instead of letting the player pick by its on-screen size.
   */
  variants?: HlsRung[];
}

export interface MediaPage<T> {
  items: T[];
  hasNext: boolean;
  total?: number;
}

export interface MediaAdapter {
  id: string;
  name: string;
  /** The site's origin, e.g. https://example.com. */
  site: string;
  version: string;
  /** Icon URL. */
  icon?: string;
  /** Tab names for the group kinds (default People / Series / Genres). */
  groupLabels?: Partial<Record<GroupKind, string>>;
  /** The group kinds groups() can list, in tab order (default person, series). Add 'genre' to join the universal genre search. */
  kinds?: GroupKind[];
  /** Headers the site's images need (Referer/Origin/User-Agent only); the app then loads them through the core. */
  imageHeaders?: Record<string, string>;
  /** Filters this adapter applies on the site (latest/search/groupPosts get them as `filters`). */
  filters?: MediaFilterSupport;
  /**
   * The site needs the user's own account: `url` is its sign-in page (https), opened in the app's visible browser
   * sheet where the user signs in themself; `cookie` is a cookie the site sets only while signed in.
   */
  signIn?: { url: string; cookie: string };
  /** The name of the latest() tab (default Latest), e.g. Following when latest() is the user's own feed. */
  latestLabel?: string;
  /** The site's own search order is best (personal ranking): the app never swaps in a most-popular sort. */
  keepsOrder?: boolean;
  /**
   * Its default in ERO › Home's merged grid (Settings › ERO › Home Feed): false = left out (a source with so many posts
   * it would flood it), or { videos, photos } for one kind only. It stays everywhere else; the user's own Videos /
   * Photos switches override it either way.
   */
  homeFeed?: boolean | { videos?: boolean; photos?: boolean };
  /**
   * Post pages the app may open per list page (and per tile-length request) to learn lengths or photo counts the
   * list didn't show (default 24 per page, 12 per request). 0 = the lists already carry everything the site knows
   * (e.g. a rate-limited site where every post page is a counted call): the app never opens posts for that.
   */
  lookupBudget?: number;
  /**
   * Pacing hint for the app's request limiter (per host): at most `maxConcurrent` requests at once (1-8, default 6)
   * and starts at least `minGapMs` apart (default 50). The app starts at 4, halves on 429/503 (honouring
   * Retry-After) and climbs back after successes. A site that throttles itself (ctx.sleep) should say 1 here.
   */
  rate?: { maxConcurrent?: number; minGapMs?: number };
  /**
   * Page sizes the site offers (posts per list page). media.list asks for the largest through filters.perPage, so a
   * filtered list reads more posts per request.
   */
  pageSizes?: number[];
  /** The app is going to the background: write any state the adapter batches (ctx.storage) now. */
  flush?(): Promise<void>;
  /** Bookmarks (on) or un-bookmarks a post on the user's own site account. */
  bookmark?(postId: string, on: boolean): Promise<void>;
  /** More post lists shown as their own tabs after latest (e.g. the user's bookmarks): id + tab name, at most 4. */
  feeds?: { id: string; name: string }[];
  /** One page of a declared feed (required when feeds is set). */
  feed?(id: string, page: number, filter: PostFilter, filters?: MediaFilters): Promise<MediaPage<MediaPost>>;
  latest(page: number, filter: PostFilter, filters?: MediaFilters): Promise<MediaPage<MediaPost>>;
  search(query: string, page: number, filters?: MediaFilters): Promise<MediaPage<MediaPost>>;
  groups(kind: GroupKind, page: number, query?: string): Promise<MediaPage<MediaGroup>>;
  groupPosts(group: MediaGroupRef, page: number, filter: PostFilter, filters?: MediaFilters): Promise<MediaPage<MediaPost>>;
  post(id: string): Promise<MediaPostDetail>;
  resolveVideo(ref: string): Promise<MediaStream>;
}

export interface MediaHttpResponse {
  status: number;
  /** Final URL after redirects. */
  url: string;
  text: string;
  headers: Record<string, string>;
}

/** A parsed document: cheerio's API (typed loosely here so adapters don't depend on cheerio's types). */
export interface MediaDocument {
  (selector: string): MediaSelection;
}
export interface MediaSelection {
  length: number;
  attr(name: string): string | undefined;
  text(): string;
  each(fn: (index: number, el: unknown) => void): unknown;
  find(selector: string): MediaSelection;
  eq(index: number): MediaSelection;
  toArray(): unknown[];
}

export interface MediaContext {
  http: {
    get(url: string, opts?: { headers?: Record<string, string> }): Promise<MediaHttpResponse>;
    /**
     * POST an already-encoded body (form or JSON; set Content-Type in headers), e.g. a site's "load more" call.
     * Bodies over 64 KB are refused.
     */
    post(url: string, body: string, opts?: { headers?: Record<string, string> }): Promise<MediaHttpResponse>;
    /** GET, throw unless 2xx, JSON.parse. */
    json<T = unknown>(url: string, opts?: { headers?: Record<string, string> }): Promise<{ data: T; headers: Record<string, string> }>;
  };
  html: { load(html: string): MediaDocument; wrap(el: unknown): MediaSelection };
  crypto: {
    base64ToBytes(b64: string): Uint8Array;
    utf8Encode(s: string): Uint8Array;
    utf8Decode(b: Uint8Array): string;
    /** AES-CBC with PKCS#7 padding (key 16/24/32 bytes, iv 16 bytes). */
    aesCbcDecrypt(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Uint8Array;
    /** SHA-256 of the UTF-8 bytes of `text`, lowercase hex. */
    sha256Hex(text: string): string;
  };
  /** A cookie the app holds for an https URL's site ('' when none), e.g. a CSRF token the site wants echoed in a header. */
  cookie(url: string, name: string): string;
  log(message: string): void;
  /**
   * Small text values the adapter keeps on the device between launches (e.g. a site's rate-limit budget, a response
   * cache). Keys: lower-case letters, digits, . _ - (max 64; start them with the adapter id); values up to 2 MB;
   * set(key, null) deletes. Missing in app builds before it: adapters keep such state in memory then.
   */
  storage?: {
    get(key: string): Promise<string | null>;
    set(key: string, value: string | null): Promise<void>;
  };
  /** Resolves after ms (at most 60 s), e.g. to wait for a rate-limit window. Missing in app builds before it. */
  sleep?(ms: number): Promise<void>;
  /**
   * The app's hidden web view (manga sources): `render` loads a page, lets the site's own script build it, and
   * resolves with its outerHTML once `waitFor` (a CSS selector) matches or `timeoutMs` (default 15 s, at most 20 s)
   * passes; read the result to see whether the selector made it. `scroll`: scroll down a screen at a time while
   * waiting (readers that fill in images as they come into view). `headers`: Referer / Accept-Language only. No clicks,
   * no forms; one render at a time per source; same cookies as `http`. A bot check that stays up, or the site's own
   * security check (`challenge`: its CSS selector, e.g. a CAPTCHA dialog the page script opens), rejects with the app's
   * verify error (code CLOUDFLARE): let it through, the user passes the check himself. Missing in app builds up to
   * 415: keep a fallback.
   */
  browser?: {
    render(url: string, opts: { waitFor: string; timeoutMs?: number; headers?: Record<string, string>; scroll?: boolean; challenge?: string }): Promise<string>;
  };
}

export interface MediaModule {
  format: string;
  create(ctx: MediaContext): MediaAdapter;
}
