/**
 * Browse › Galleries, core side (personal flavor only): installed media sources, their adapters (lazy media-host bundle),
 * follows, recently viewed and video resume points, and the `media.*` bridge methods (core.ts V2Methods).
 *
 * Files:
 *   local  media/sources/index.json   [{ id, name, site, version, icon, groupLabels, file, addedAt }]
 *   local  media/sources/<id>.js      the adapter file as added (device only, never synced or bundled)
 *   local  media/state.json           follows, history, resume points (device only: never synced to iCloud;
 *                                     an older synced copy is moved here once and removed from iCloud)
 *   local  media/covers.json          group → cover URL cache (the newest post's cover)
 */
import type { FileStore, LogLevel } from '@v1/shared/contracts/platform.ts';
import type { GroupKind, MediaAdapter, MediaFilterSupport, MediaFilters, MediaGroupRef, MediaPage, MediaPost, MediaPostDetail, MediaSort, MediaStream, MediaWithin, PostFilter } from './contract.ts';
import { probeLength } from './probe.ts';
import { mediaUrl } from './blocklist.ts';
import { APP_SORTS, DEFAULT_KINDS, GROUP_KINDS, MEDIA_SORTS, MEDIA_WITHIN } from './contract.ts';
import type { MediaHttpResponse } from './contract.ts';
import { isAiMade, isAiTag } from './ai-filter.ts';

export interface MediaSourceInfo {
  id: string;
  name: string;
  site: string;
  version: string;
  icon?: string;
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
  members?: GenreEntry[];
}

/** Site filler words that don't change what a genre is ("Asian Videos" = "Asian"). */
const GENRE_FILLER = new Set(['and', 'the', 'of', 'porn', 'xxx', 'video', 'videos', 'vids', 'clips', 'movies', 'tube', 'gallery', 'galleries', 'pics', 'photos', 'images', 'free']);

function singular(w: string): string {
  if (w.length <= 3 || /(ss|us|is|ous)$/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|xes|zes|sses)$/.test(w)) return w.slice(0, -2);
  return w.endsWith('s') ? w.slice(0, -1) : w;
}

/**
 * Genre names that mean the same thing compare equal: case, accents, punctuation, "&"/"and", filler words
 * ("videos", "porn"), plurals and word order are ignored ("Asian-Videos" = "asian video" = "Video Asian").
 */
export function genreKey(name: string): string {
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
  /** People/series I never want to see (by source + id) and genres (by name, every source). */
  hidden: HiddenEntry[];
}

export interface HiddenEntry {
  kind: GroupKind;
  name: string;
  /** People and series are per source; a genre is hidden everywhere by its name. */
  sourceId?: string;
  id?: string;
}

const hideKey = (name: string): string => name.trim().toLowerCase();
const MAX_DURATIONS = 5000;
/** Post pages read per list page to learn lengths (3 at a time) while a length filter is on. */
const DURATION_LOOKUPS = 24;
const LENGTHS_PER_CALL = 12;
/** ~15 MB images at most (base64). */
const MAX_IMAGE_BASE64 = 20_000_000;

interface IndexEntry extends MediaSourceInfo {
  file: string;
}

export interface FollowEntry {
  sourceId: string;
  group: MediaGroupRef;
  cover?: string;
  at: number;
}

export interface HistoryEntry {
  sourceId: string;
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo' | 'durationSec' | 'height' | 'photoCount'>;
  at: number;
  /** Seconds into the post's first video (resume), and its length. */
  position?: number;
  duration?: number;
}

export interface MediaState {
  schemaVersion: 1;
  follows: FollowEntry[];
  history: HistoryEntry[];
  /** My Saved list (newest first), across every source; on this device only, like follows and history. */
  saved?: SavedEntry[];
  /** Posts downloaded into the app (files in the app's own storage, never Photos/Files; native side). */
  downloads?: DownloadEntry[];
  /** Per source: post ids already copied from the user's account bookmarks into Saved (never copied twice, so a
   *  post removed from Saved stays removed). */
  accountSynced?: Record<string, string[]>;
}

export interface DownloadEntry {
  sourceId: string;
  post: SavedEntry['post'];
  at: number;
  /** Folder id under the app's downloads folder and its files (names only: the app's folder path can change). */
  id: string;
  files: { name: string; kind: 'photo' | 'video'; bytes: number }[];
}

export interface SavedEntry {
  sourceId: string;
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo' | 'durationSec' | 'height' | 'photoCount'>;
  at: number;
}

export const MAX_SAVED = 5000;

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
    },
    label?: string,
  ): MediaAdapter;
}

export interface MediaServiceDeps {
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
  const sorts = Array.isArray(o.sorts) ? MEDIA_SORTS.filter((s) => (o.sorts as unknown[]).includes(s)) : [];
  const out: MediaFilterSupport = {
    ...(sorts.length > 0 ? { sorts } : {}),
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

/** The filters a source sees: the app's own sorts (shortest, highest quality) stay in the app. */
function forSite(f: MediaFilters): MediaFilters {
  // Sites know videos and photos only: "both" asks for videos, and the app keeps those that also have photos.
  const g: MediaFilters = f.type === 'both' ? { ...f, type: 'video' } : f;
  if (!g.sort || !APP_SORTS.includes(g.sort)) return g;
  const { sort: _s, ...rest } = g;
  return rest;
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
  // The four kinds don't overlap: a post with videos and photos is under Both, not Videos or Photos.
  const both = p.hasVideo && (p.photoCount ?? 0) > 0;
  if (f.type === 'video' && (!p.hasVideo || both)) return false;
  if (f.type === 'photo' && p.hasVideo) return false;
  if (f.type === 'both' && !both) return false;
  if (p.durationSec !== undefined && (f.minMinutes !== undefined || f.maxMinutes !== undefined)) {
    if (f.minMinutes !== undefined && p.durationSec < f.minMinutes * 60) return false;
    if (f.maxMinutes !== undefined && p.durationSec > f.maxMinutes * 60 + 59) return false;
  }
  if (f.minHeight !== undefined && p.height !== undefined && p.height < f.minHeight) return false;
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
  if (f.sort === 'quality') items = [...items].sort((a, b) => (b.height ?? 0) - (a.height ?? 0));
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
  return {
    id: o.id,
    title: typeof o.title === 'string' ? o.title.slice(0, 300) : '',
    ...(cover ? { cover } : {}),
    ...(typeof o.date === 'string' ? { date: o.date } : {}),
    hasVideo: o.hasVideo === true,
    ...(typeof o.photoCount === 'number' && o.photoCount >= 0 ? { photoCount: Math.floor(o.photoCount) } : {}),
    ...(num(o.durationSec, 0, 100_000) !== undefined ? { durationSec: Math.round(num(o.durationSec, 0, 100_000) ?? 0) } : {}),
    ...(num(o.height, 100, 10_000) !== undefined ? { height: Math.round(num(o.height, 100, 10_000) ?? 0) } : {}),
    ...(num(o.views, 0, 1e13) !== undefined ? { views: Math.round(num(o.views, 0, 1e13) ?? 0) } : {}),
    ...(num(o.rating, 0, 100) !== undefined ? { rating: Math.round(num(o.rating, 0, 100) ?? 0) } : {}),
    groups: Array.isArray(o.groups) ? o.groups.flatMap((g) => cleanGroup(g) ?? []) : [],
    ...(typeof o.accountSaved === 'boolean' ? { accountSaved: o.accountSaved } : {}),
  };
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

function cleanPage<T>(p: unknown, clean: (x: unknown) => T | null): MediaPage<T> {
  const o = p as Partial<MediaPage<unknown>> | null;
  if (!o || typeof o !== 'object' || !Array.isArray(o.items)) throw new Error('The source returned no list');
  return {
    items: o.items.flatMap((x) => clean(x) ?? []),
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
    return [{ url, ...(typeof ph.width === 'number' && ph.width > 0 ? { width: ph.width } : {}), ...(typeof ph.height === 'number' && ph.height > 0 ? { height: ph.height } : {}) }];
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
export function tidyGenreName(name: string): string {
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

function kindsOf(k: unknown): GroupKind[] {
  const list = Array.isArray(k) ? k.filter((x): x is GroupKind => GROUP_KINDS.includes(x as GroupKind)) : [];
  return list.length ? [...new Set(list)] : [...DEFAULT_KINDS];
}

/** People and series are numbered separately on many sites: the kind is part of every group key. */
function coverKey(sourceId: string, g: Pick<MediaGroupRef, 'kind' | 'id'>): string {
  return `${sourceId}|${g.kind}|${g.id}`;
}

function emptyState(): MediaState {
  return { schemaVersion: 1, follows: [], history: [] };
}

export class MediaService {
  private adapters = new Map<string, Promise<MediaAdapter>>();
  private lib: Promise<MediaHostLib> | null = null;
  private bundledSync: Promise<number> | null = null;
  private durations: Map<string, number> | null = null;
  private durationsDirty = false;
  private photoCounts: Map<string, number> | null = null;
  private photoCountsDirty = false;
  private state: MediaState | null = null;
  private covers: Record<string, string> | null = null;
  private genreCache: Record<string, { at: number; version: string; items: { group: MediaGroupRef; count?: number }[] }> | null = null;

  private readonly d: MediaServiceDeps;

  constructor(deps: MediaServiceDeps) {
    this.d = deps;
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
    return lib.createMediaAdapter(
      code,
      {
        get: (u, h, b) => this.d.get(u, h, b),
        log: (l, m) => this.d.log(l, m),
        ...(this.d.sha256Hex ? { sha256Hex: (t: string) => this.d.sha256Hex?.(t) ?? '' } : {}),
        ...(this.d.cookie ? { cookie: (u: string, n: string) => this.d.cookie?.(u, n) ?? '' } : {}),
      },
      label,
    );
  }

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
      const fingerprint = this.d.sha256Hex ? this.d.sha256Hex(codes.map(([f, c]) => `${f}\n${c}`).join('\n\u0000')) : `${codes.length}:${codes.reduce((n, [, c]) => n + c.length, 0)}`;
      const stored = await this.readJson<{ fingerprint?: string }>(this.d.local, BUNDLED, {});
      if (stored.fingerprint === fingerprint) return 0;
      let installed = 0;
      for (const [f, code] of codes) {
        try {
          if (await this.add({ code }, { silent: true })) installed++;
        } catch (err) {
          this.d.log('warn', `media: bundled source ${f} not installed: ${String(err)}`);
        }
      }
      this.d.local.mkdirp('media');
      await this.d.local.writeText(BUNDLED, JSON.stringify({ fingerprint, at: this.d.now(), files }));
      this.d.log('info', `media: ${installed} bundled gallery source(s) installed or updated`);
      return installed;
    })().catch((err: unknown) => {
      this.d.log('warn', `media: bundled sources failed: ${String(err)}`);
      return 0;
    });
    return this.bundledSync;
  }

  async sources(): Promise<MediaSourceInfo[]> {
    await this.syncBundled();
    return (await this.index()).map(({ file: _file, ...info }) => ({
      ...info,
      kinds: kindsOf(info.kinds),
      groupLabels: { ...info.groupLabels, genre: (info.groupLabels as Partial<Record<GroupKind, string>>).genre ?? 'Genres' },
      ...(info.signIn ? { signedIn: this.signedIn(info.signIn) } : {}),
    }));
  }

  private signedIn(s: { url: string; cookie: string }): boolean {
    return !!this.d.cookie && this.d.cookie(s.url, s.cookie) !== '';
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
    const file = `media/sources/${adapter.id}.js`;
    this.d.local.mkdirp('media/sources');
    await this.d.local.writeText(file, code);
    const next = [...list.filter((e) => e.id !== adapter.id), { ...info, file }];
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
  private taxonomyCache: { cats: { name: string; description: string }[]; of: Map<string, number> } | null | undefined;
  /**
   * The bundled genre categories (media-sources/genre-map.json from the PC packer): ~30 umbrella tags over every
   * source's genres, keyed by genreKey. -1 = a tag the app never shows. null when the app file has none.
   */
  private taxonomy(): { cats: { name: string; description: string }[]; of: Map<string, number> } | null {
    if (this.taxonomyCache !== undefined) return this.taxonomyCache;
    this.taxonomyCache = null;
    const text = this.d.readBundled?.('genre-map.json') ?? null;
    if (!text) return null;
    try {
      const j = JSON.parse(text) as { categories?: { name?: unknown; description?: unknown }[]; map?: Record<string, unknown> };
      const cats = (Array.isArray(j.categories) ? j.categories : []).slice(0, 60).map((c) => ({ name: typeof c.name === 'string' ? c.name.slice(0, 40) : '?', description: typeof c.description === 'string' ? c.description.slice(0, 120) : '' }));
      const of = new Map<string, number>();
      for (const [tag, v] of Object.entries(j.map ?? {})) {
        if (typeof v !== 'number' || !Number.isInteger(v) || v < -1 || v >= cats.length) continue;
        const k = genreKey(tag);
        if (!k) continue;
        // An excluded spelling wins over a categorised one with the same key.
        if (v === -1 || !of.has(k)) of.set(k, v);
      }
      this.taxonomyCache = { cats, of };
    } catch {
      this.d.log('warn', 'media: bundled genre map is not JSON');
    }
    return this.taxonomyCache;
  }

  /** The category index of a genre name (-1 = never shown), or undefined. */
  private categoryOf(names: string[]): number | undefined {
    const t = this.taxonomy();
    if (!t) return undefined;
    let found: number | undefined;
    for (const n of names) {
      const v = t.of.get(genreKey(n));
      if (v === -1) return -1;
      if (v !== undefined && found === undefined) found = v;
    }
    return found;
  }

  async genres(refresh = false): Promise<{ genres: GenreEntry[]; categories: GenreEntry[]; sources: string[]; failed: string[] }> {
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
            const res = cleanPage(await adapter.groups('genre', p), cleanGroup);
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
    const genres = [...merged.values()]
      .sort((a, b) => b.sources.length - a.sources.length || b.total - a.total || a.name.localeCompare(b.name))
      .map(({ total: _t, names, ...g }) => {
        const byUse = [...names.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([n]) => n);
        const name = tidyGenreName(byUse[0] ?? g.name);
        const aka = [...new Set(byUse.slice(1).map(tidyGenreName))].filter((n) => n.toLowerCase() !== name.toLowerCase());
        return { ...g, name, ...(aka.length ? { aka: aka.slice(0, 12) } : {}) };
      })
      .filter((g) => this.categoryOf([g.name, ...(g.aka ?? [])]) !== -1 && !(hideAi && isAiTag(g.name)) && !hiddenGenres.has(hideKey(g.name)));
    // Categories: each holds its genres; a category's row per source is that source's biggest genre in it.
    const t = this.taxonomy();
    const categories: GenreEntry[] = [];
    if (t) {
      const buckets = t.cats.map(() => [] as GenreEntry[]);
      for (const g of genres) {
        const c = this.categoryOf([g.name, ...(g.aka ?? [])]);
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
        categories.push({ key: `cat:${i}`, name: cat.name, ...(cat.description ? { description: cat.description } : {}), sources: [...best.values()], members });
      });
      categories.sort((a, b) => b.sources.length - a.sources.length || (b.members?.length ?? 0) - (a.members?.length ?? 0));
    }
    return { genres, categories, sources: list.map((s) => s.id), failed };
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
    await this.saveState();
    return { removed: true };
  }

  async latest(sourceId: string, p: unknown, filter: unknown, filters?: unknown): Promise<MediaPage<MediaPost>> {
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const a = await this.adapter(sourceId);
    // A source whose main list is my account feed (latestLabel, e.g. Following) keeps its own order.
    const plan = a.latestLabel ? { site: forSite(f), popular: false } : await this.popularPlan(a, f);
    const res = cleanPage(await a.latest(page(p), siteKind(kind), plan.site), cleanPost);
    return this.ordered(plan.popular, await this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) }));
  }

  /** No sort picked and "most popular first" on: ask the site for its most viewed (else top rated) posts. */
  private async popularPlan(a: MediaAdapter, f: MediaFilters): Promise<{ site: MediaFilters; popular: boolean }> {
    const site = forSite(f);
    if (f.sort || a.keepsOrder === true || (await this.prefs()).searchOrder !== 'popular') return { site, popular: false };
    const sorts = a.filters?.sorts ?? [];
    const pick = sorts.includes('views') ? 'views' : sorts.includes('rating') ? 'rating' : undefined;
    return { site: pick ? { ...site, sort: pick } : site, popular: true };
  }

  /** Orders a page by views, then rating, when most-popular-first applies. */
  private ordered(popular: boolean, res: MediaPage<MediaPost>): MediaPage<MediaPost> {
    return popular ? { ...res, items: byPopularity(res.items) } : res;
  }

  /**
   * The filters on a page. With a length filter on, videos the list shows no length for get it from their post page
   * (remembered in media/durations.json; at most DURATION_LOOKUPS reads per page, 3 at a time). Once a page has known
   * lengths, a video whose length stays unknown is left out, so the filter means what it says.
   */
  private async filtered(sourceId: string, a: MediaAdapter, res: MediaPage<MediaPost>, f: MediaFilters): Promise<MediaPage<MediaPost>> {
    const wantsLength = f.minMinutes !== undefined || f.maxMinutes !== undefined || f.sort === 'longest' || f.sort === 'shortest';
    const known = await this.knownDurations();
    for (const x of res.items) {
      if (x.durationSec !== undefined) this.rememberDuration(sourceId, x.id, x.durationSec);
      else {
        const d = known.get(`${sourceId}|${x.id}`);
        if (d !== undefined) x.durationSec = d;
      }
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
    if (f.type === 'both') {
      // Lists rarely say whether a video post has photos too: read the post pages (remembered).
      const todo = res.items.filter((x) => x.hasVideo && x.photoCount === undefined).slice(0, DURATION_LOOKUPS);
      let j = 0;
      const worker = async (): Promise<void> => {
        while (j < todo.length) {
          const x = todo[j++] as MediaPost;
          try {
            const d = cleanDetail(await a.post(x.id));
            x.photoCount = d.photos.length;
            this.rememberPhotoCount(sourceId, x.id, d.photos.length);
            if (x.durationSec === undefined && d.durationSec !== undefined) {
              x.durationSec = d.durationSec;
              this.rememberDuration(sourceId, x.id, d.durationSec);
            }
          } catch (err) {
            this.d.log('warn', `media: photos of ${sourceId} post not found: ${String(err)}`);
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    }
    if (this.photoCountsDirty) await this.savePhotoCounts();
    if (wantsLength) {
      const todo = res.items.filter((x) => x.hasVideo && x.durationSec === undefined).slice(0, DURATION_LOOKUPS);
      let i = 0;
      const worker = async (): Promise<void> => {
        while (i < todo.length) {
          const x = todo[i++] as MediaPost;
          try {
            const d = await this.lengthOf(a, x.id);
            if (d !== undefined) {
              x.durationSec = d;
              this.rememberDuration(sourceId, x.id, d);
            }
          } catch (err) {
            this.d.log('warn', `media: length of ${sourceId} post not found: ${String(err)}`);
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      await this.saveDurations();
      if ((f.minMinutes !== undefined || f.maxMinutes !== undefined) && res.items.some((x) => x.hasVideo && x.durationSec !== undefined)) {
        res = { ...res, items: res.items.filter((x) => !x.hasVideo || x.durationSec !== undefined) };
      }
    } else if (this.durationsDirty) await this.saveDurations();
    const prefs = await this.prefs();
    if (prefs.hideAi) res = { ...res, items: res.items.filter((x) => !isAiMade(x)) };
    if (prefs.hidden.length) {
      const hid = this.hiddenTest(prefs, sourceId);
      res = { ...res, items: res.items.filter((x) => !(x.groups ?? []).some(hid)) };
    }
    return applyFilters(res, f, this.d.now());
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
    const a = await this.adapter(sourceId);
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
    if (this.durationsDirty) await this.saveDurations();
    return out;
  }

  /** One post's video length: the post page's, else read from its first video (probe.ts). */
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
   * first, each post once. Pages until a page brings nothing new (first run: up to 25 pages). A source that
   * fails (signed out, offline) is skipped. At most once a minute unless `force`; one run at a time.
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
    const a = await this.adapter(sourceId);
    if (typeof a.feed !== 'function') return 0;
    const s = await this.loadState();
    const done = new Set(s.accountSynced?.[sourceId] ?? []);
    const first = done.size === 0;
    const fresh: MediaPost[] = [];
    const seen = new Set<string>();
    for (let pg = 1; pg <= (first ? 25 : 8); pg++) {
      const res = cleanPage(await a.feed('bookmarks', pg, 'all', {}), cleanPost);
      const news = res.items.filter((x) => !done.has(x.id) && !seen.has(x.id));
      for (const x of news) {
        seen.add(x.id);
        fresh.push(x);
      }
      if (!res.hasNext || (!first && news.length === 0)) break;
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
    st.accountSynced = { ...(st.accountSynced ?? {}), [sourceId]: [...done, ...fresh.map((p) => p.id)].slice(-20_000) };
    await this.saveState();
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
        hidden: Array.isArray(raw?.hidden) ? raw.hidden.filter((h) => h && typeof h.name === 'string' && GROUP_KINDS.includes(h.kind)).slice(0, 2000) : [],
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
      const raw = await this.readJson<Record<string, number>>(this.d.local, PHOTO_COUNTS, {});
      this.photoCounts = new Map(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter((e): e is [string, number] => typeof e[1] === 'number'));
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
    await this.d.local.writeText(PHOTO_COUNTS, JSON.stringify(Object.fromEntries(this.photoCounts)));
  }

  private async knownDurations(): Promise<Map<string, number>> {
    if (!this.durations) {
      const raw = await this.readJson<Record<string, number>>(this.d.local, DURATIONS, {});
      this.durations = new Map(Object.entries(raw && typeof raw === 'object' ? raw : {}).filter((e): e is [string, number] => typeof e[1] === 'number'));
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
    await this.d.local.writeText(DURATIONS, JSON.stringify(Object.fromEntries(this.durations)));
  }

  /** One page of a feed the source declared (its own tab, e.g. the user's bookmarks). */
  async feed(sourceId: string, feedId: string, p: unknown, filter: unknown, filters?: unknown): Promise<MediaPage<MediaPost>> {
    const a = await this.adapter(sourceId);
    if (typeof a.feed !== 'function' || !feedsOf(a.feeds)?.some((x) => x.id === feedId)) throw invalid(`${a.name} has no list called ${feedId}`);
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const res = cleanPage(await a.feed(feedId, page(p), siteKind(kind), forSite(f)), cleanPost);
    return this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) });
  }

  async search(sourceId: string, query: string, p: unknown, filters?: unknown): Promise<MediaPage<MediaPost>> {
    const f = filtersOf(filters);
    const a = await this.adapter(sourceId);
    // No sort picked and "most popular first" on: ask the site for its most viewed (or top rated) matches, and
    // order each page by views (then rating) where the site shows them.
    const plan = await this.popularPlan(a, f);
    const q = query.slice(0, 200);
    const long = longForm(q);
    if (!long) return this.ordered(plan.popular, await this.filtered(sourceId, a, cleanPage(await a.search(q, page(p), plan.site), cleanPost), f));
    // A short form ("cos") also searches its full word ("cosplay"): both pages merged, matches of either first.
    const [mine, full] = await Promise.all([
      a.search(q, page(p), plan.site).then((r) => cleanPage(r, cleanPost)).catch((): MediaPage<MediaPost> => ({ items: [], hasNext: false })),
      a.search(long, page(p), plan.site).then((r) => cleanPage(r, cleanPost)),
    ]);
    const seen = new Set<string>();
    const items = [...full.items, ...mine.items].filter((x) => !seen.has(x.id) && (seen.add(x.id), true));
    const hits = new RegExp(String.raw`(^|[^\p{L}\p{N}])(${SHORT_FORMS.map(([s, l]) => `${s}|${l}`).join('|')})`, 'iu');
    const text = (x: MediaPost): string => `${x.title} ${(x.groups ?? []).map((g) => g.name).join(' ')}`;
    const ranked = [...items.filter((x) => hits.test(text(x))), ...items.filter((x) => !hits.test(text(x)))];
    return this.ordered(plan.popular, await this.filtered(sourceId, a, { items: ranked, hasNext: mine.hasNext || full.hasNext }, f));
  }

  async groups(sourceId: string, kind: unknown, p: unknown, query: unknown): Promise<MediaPage<MediaGroupRef & { count?: number; cover?: string }>> {
    if (!GROUP_KINDS.includes(kind as GroupKind)) throw invalid('kind must be person, series or genre');
    const q = typeof query === 'string' && query.trim() ? query.trim().slice(0, 100) : undefined;
    const res = cleanPage(await (await this.adapter(sourceId)).groups(kind as GroupKind, page(p), q), cleanGroup);
    const covers = await this.loadCovers();
    const prefs = await this.prefs();
    const { hideAi } = prefs;
    const hid = this.hiddenTest(prefs, sourceId);
    return {
      ...res,
      items: res.items.filter((g) => !hid(g) && (kind !== 'genre' || (this.categoryOf([g.name]) !== -1 && !(hideAi && isAiTag(g.name))))).map((g) => {
        const known = covers[coverKey(sourceId, g)];
        return g.cover || !known ? g : { ...g, cover: known };
      }),
    };
  }

  async groupPosts(sourceId: string, group: unknown, p: unknown, filter: unknown, filters?: unknown): Promise<MediaPage<MediaPost>> {
    const g = groupRef(group);
    const f = filtersOf(filters);
    const kind = f.type ?? filterOf(filter);
    const a = await this.adapter(sourceId);
    const plan = await this.popularPlan(a, f);
    const res = cleanPage(await a.groupPosts(g, page(p), siteKind(kind), plan.site), cleanPost);
    const cover = res.items.find((x) => x.cover)?.cover;
    if (cover && page(p) === 1 && Object.keys(f).length === 0) await this.rememberCover(sourceId, g, cover);
    return this.ordered(plan.popular, await this.filtered(sourceId, a, res, { ...f, ...(kind !== 'all' ? { type: kind } : {}) }));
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

  async post(sourceId: string, postId: string, peek = false): Promise<MediaPostDetail & { position?: number; duration?: number; following: string[]; saved: boolean }> {
    const raw = cleanDetail(await (await this.adapter(sourceId)).post(postId));
    // Genre tags the app never shows (the bundled genre map) are left off the post too.
    const detail = { ...raw, groups: raw.groups.filter((g) => g.kind !== 'genre' || this.categoryOf([g.name]) !== -1) };
    if (detail.durationSec !== undefined && (await this.knownDurations())) {
      this.rememberDuration(sourceId, postId, detail.durationSec);
      await this.saveDurations();
    }
    if (detail.videos.length && (await this.knownPhotoCounts())) {
      this.rememberPhotoCount(sourceId, postId, detail.photos.length);
      if (this.photoCountsDirty) await this.savePhotoCounts();
    }
    const s = await this.loadState();
    const h = s.history.find((x) => x.sourceId === sourceId && x.post.id === postId);
    if (!peek) {
      this.touchHistory(sourceId, detail);
      await this.saveState();
    }
    const following = s.follows.filter((f) => f.sourceId === sourceId).map((f) => `${f.group.kind}|${f.group.id}`);
    const saved = (s.saved ?? []).some((x) => x.sourceId === sourceId && x.post.id === postId);
    return { ...detail, ...(h?.position !== undefined ? { position: h.position } : {}), ...(h?.duration !== undefined ? { duration: h.duration } : {}), following, saved };
  }

  /** Downloaded posts, newest first. */
  async downloads(): Promise<DownloadEntry[]> {
    return (await this.loadState()).downloads ?? [];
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
    s.downloads = [entry, ...(s.downloads ?? []).filter((x) => x.id !== id)];
    await this.saveState();
    return entry;
  }

  async downloadRemove(id: unknown): Promise<{ removed: boolean }> {
    const s = await this.loadState();
    const before = (s.downloads ?? []).length;
    s.downloads = (s.downloads ?? []).filter((x) => x.id !== id);
    await this.saveState();
    return { removed: s.downloads.length < before };
  }

  /** My Saved list, newest first (sources since removed are left out, their entries kept). */
  async saved(): Promise<SavedEntry[]> {
    const s = await this.loadState();
    const live = new Set((await this.index()).map((e) => e.id));
    return (s.saved ?? []).filter((x) => live.has(x.sourceId));
  }

  /** Save or unsave a post (the tile's fields are kept so the Saved grid draws without asking the site). */
  async save(sourceId: string, post: unknown, on: unknown): Promise<{ saved: boolean }> {
    const p = cleanPost(post);
    if (!p) throw invalid('post is required');
    const s = await this.loadState();
    const rest = (s.saved ?? []).filter((x) => !(x.sourceId === sourceId && x.post.id === p.id));
    if (on === true) {
      const keep: SavedEntry['post'] = { id: p.id, title: p.title, hasVideo: p.hasVideo };
      if (p.cover) keep.cover = p.cover;
      if (p.durationSec !== undefined) keep.durationSec = p.durationSec;
      if (p.height !== undefined) keep.height = p.height;
      if (p.photoCount !== undefined) keep.photoCount = p.photoCount;
      s.saved = [{ sourceId, post: keep, at: this.d.now() }, ...rest].slice(0, MAX_SAVED);
    } else s.saved = rest;
    await this.saveState();
    return { saved: on === true };
  }

  async video(sourceId: string, ref: string): Promise<MediaStream> {
    return cleanStream(await (await this.adapter(sourceId)).resolveVideo(ref));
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
      },
      at: this.d.now(),
    };
    s.history = [entry, ...s.history.filter((x) => x !== old)].slice(0, MAX_HISTORY);
  }

  async progress(sourceId: string, postId: string, position: unknown, duration: unknown): Promise<void> {
    const s = await this.loadState();
    const h = s.history.find((x) => x.sourceId === sourceId && x.post.id === postId);
    if (!h) return;
    if (typeof position === 'number' && Number.isFinite(position) && position >= 0) h.position = Math.round(position);
    if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) h.duration = Math.round(duration);
    h.at = this.d.now();
    await this.saveState();
  }

  async history(): Promise<HistoryEntry[]> {
    const s = await this.loadState();
    const live = new Set((await this.index()).map((e) => e.id));
    return s.history.filter((h) => live.has(h.sourceId));
  }

  async clearHistory(sourceId?: string, postId?: string): Promise<{ removed: number }> {
    if (postId !== undefined && !sourceId) throw invalid('postId needs a sourceId');
    const s = await this.loadState();
    const before = s.history.length;
    s.history = s.history.filter((h) => (sourceId ? h.sourceId !== sourceId || (postId !== undefined && h.post.id !== postId) : false));
    await this.saveState();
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
    await this.saveState();
    return { following: on === true };
  }

  /**
   * Follows + history, kept on the device only (privacy: never in iCloud). A copy left in iCloud by an older
   * build is moved here once and deleted there. A missing file starts empty. A file that can't be read right
   * now gives a temporary empty state that is NOT cached and never saved (saveState only writes this.state),
   * so the real file is not overwritten; the next call tries again. A file that isn't valid JSON is kept aside
   * as state.bad-<time>.json and replaced.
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
    let s: Partial<MediaState> = emptyState();
    if (text) {
      try {
        s = JSON.parse(text) as Partial<MediaState>;
      } catch {
        const aside = `media/state.bad-${this.d.now()}.json`;
        this.d.log('warn', `media: ${STATE} is not valid JSON; kept as ${aside}`);
        await this.d.local.writeText(aside, text);
      }
    }
    this.state = {
      schemaVersion: 1,
      follows: Array.isArray(s.follows) ? s.follows : [],
      history: Array.isArray(s.history) ? s.history : [],
      saved: Array.isArray(s.saved) ? s.saved : [],
      downloads: Array.isArray(s.downloads) ? s.downloads : [],
    };
    return this.state;
  }

  private async saveState(): Promise<void> {
    if (!this.state) return;
    this.d.local.mkdirp('media');
    await this.d.local.writeText(STATE, JSON.stringify(this.state));
  }

  private async loadCovers(): Promise<Record<string, string>> {
    this.covers ??= await this.readJson<Record<string, string>>(this.d.local, COVERS, {});
    return this.covers;
  }

  private async rememberCover(sourceId: string, group: MediaGroupRef, cover: string): Promise<void> {
    const c = await this.loadCovers();
    const key = coverKey(sourceId, group);
    if (c[key] === cover) return;
    c[key] = cover;
    const keys = Object.keys(c);
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete c[k];
    this.d.local.mkdirp('media');
    await this.d.local.writeText(COVERS, JSON.stringify(c));
  }
}
