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
 * `create` gets a MediaContext (HTTP without CORS, an HTML parser, AES/base64 helpers) and returns a MediaAdapter. The
 * adapter only reads what the site serves free and logged out (same rule as novel sources: no logins, no paywalls).
 */

export const MEDIA_FORMAT = 'tachinovel-media/1';

/** How a source groups its posts: by the person in them, or by the show/game/series. */
/** person: who is in it; series: what it is from; genre: what kind it is (the universal genre search matches these across sources). */
export type GroupKind = 'person' | 'series' | 'genre';
export const GROUP_KINDS: readonly GroupKind[] = ['person', 'series', 'genre'];
/** What an adapter lists when it doesn't say (adapters before genres). */
export const DEFAULT_KINDS: readonly GroupKind[] = ['person', 'series'];

/** Which posts a gallery shows. */
export type PostFilter = 'all' | 'video' | 'photo';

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
  groups?: MediaGroupRef[];
}

export interface MediaPhoto {
  url: string;
  width?: number;
  height?: number;
}

export interface MediaVideo {
  /** Opaque to the app: handed back to resolveVideo. */
  ref: string;
  title?: string;
  poster?: string;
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
  latest(page: number, filter: PostFilter): Promise<MediaPage<MediaPost>>;
  search(query: string, page: number): Promise<MediaPage<MediaPost>>;
  groups(kind: GroupKind, page: number, query?: string): Promise<MediaPage<MediaGroup>>;
  groupPosts(group: MediaGroupRef, page: number, filter: PostFilter): Promise<MediaPage<MediaPost>>;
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
  };
  log(message: string): void;
}

export interface MediaModule {
  format: string;
  create(ctx: MediaContext): MediaAdapter;
}
