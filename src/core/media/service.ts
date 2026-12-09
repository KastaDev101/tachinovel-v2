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
import type { GroupKind, MediaAdapter, MediaGroupRef, MediaPage, MediaPost, MediaPostDetail, MediaStream, PostFilter } from './contract.ts';
import { mediaUrl } from './blocklist.ts';
import { DEFAULT_KINDS, GROUP_KINDS } from './contract.ts';
import type { MediaHttpResponse } from './contract.ts';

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
  addedAt: number;
}

/** One genre across every source that has it (matched by genreKey). */
export interface GenreEntry {
  key: string;
  name: string;
  sources: { sourceId: string; group: MediaGroupRef; count?: number }[];
}

/** Genre names that mean the same thing compare equal: case, spaces, punctuation and a plural s are ignored. */
export function genreKey(name: string): string {
  const k = name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  return k.length > 3 && k.endsWith('s') && !k.endsWith('ss') ? k.slice(0, -1) : k;
}

const GENRE_TTL_MS = 24 * 3600_000;
const GENRE_MAX_PAGES = 15;
const GENRES = 'media/genres.json';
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
  post: Pick<MediaPost, 'id' | 'title' | 'cover' | 'hasVideo'>;
  at: number;
  /** Seconds into the post's first video (resume), and its length. */
  position?: number;
  duration?: number;
}

export interface MediaState {
  schemaVersion: 1;
  follows: FollowEntry[];
  history: HistoryEntry[];
}

export const MAX_HISTORY = 300;
const INDEX = 'media/sources/index.json';
const STATE = 'media/state.json';
const COVERS = 'media/covers.json';
const MAX_ADAPTER_BYTES = 512 * 1024;

export interface MediaHostLib {
  createMediaAdapter(
    code: string,
    deps: { get(url: string, headers: Record<string, string>, body?: string): Promise<MediaHttpResponse>; log(level: LogLevel, message: string): void },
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
  return v === 'video' || v === 'photo' ? v : 'all';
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
    groups: Array.isArray(o.groups) ? o.groups.flatMap((g) => cleanGroup(g) ?? []) : [],
  };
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
    return [{ ref: v.ref, ...(typeof v.title === 'string' ? { title: v.title } : {}), ...(poster ? { poster } : {}) }];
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
  return { url, type: o?.type === 'mp4' ? 'mp4' : /\.mp4(\?|$)/i.test(url) ? 'mp4' : 'hls', ...(poster ? { poster } : {}), ...(headers ? { headers } : {}) };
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
    return lib.createMediaAdapter(code, { get: (u, h, b) => this.d.get(u, h, b), log: (l, m) => this.d.log(l, m) }, label);
  }

  private adapter(sourceId: string): Promise<MediaAdapter> {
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

  async sources(): Promise<MediaSourceInfo[]> {
    return (await this.index()).map(({ file: _file, ...info }) => ({ ...info, kinds: kindsOf(info.kinds), groupLabels: { ...info.groupLabels, genre: (info.groupLabels as Partial<Record<GroupKind, string>>).genre ?? 'Genres' } }));
  }

  /** Adds (or updates) a source from adapter code: from the file picker, or `code` directly (tests, paste). */
  async add(args: { code?: string } | undefined): Promise<MediaSourceInfo | null> {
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
    if (existing && !(await this.d.confirm(`Replace ${existing.name}?`, `Version ${existing.version} is installed. The file you picked is version ${adapter.version}.`, 'Replace'))) {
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
  async genres(refresh = false): Promise<{ genres: GenreEntry[]; sources: string[]; failed: string[] }> {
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
    const merged = new Map<string, GenreEntry & { total: number }>();
    for (const s of list) {
      for (const it of cache[s.id]?.items ?? []) {
        const key = genreKey(it.group.name);
        if (!key) continue;
        let e = merged.get(key);
        if (!e) merged.set(key, (e = { key, name: it.group.name, sources: [], total: 0 }));
        if (e.sources.some((x) => x.sourceId === s.id)) continue;
        e.sources.push({ sourceId: s.id, group: it.group, ...(it.count !== undefined ? { count: it.count } : {}) });
        e.total += it.count ?? 0;
      }
    }
    const genres = [...merged.values()]
      .sort((a, b) => b.sources.length - a.sources.length || b.total - a.total || a.name.localeCompare(b.name))
      .map(({ total: _t, ...g }) => g);
    return { genres, sources: list.map((s) => s.id), failed };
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

  async latest(sourceId: string, p: unknown, filter: unknown): Promise<MediaPage<MediaPost>> {
    return cleanPage(await (await this.adapter(sourceId)).latest(page(p), filterOf(filter)), cleanPost);
  }

  async search(sourceId: string, query: string, p: unknown): Promise<MediaPage<MediaPost>> {
    return cleanPage(await (await this.adapter(sourceId)).search(query.slice(0, 200), page(p)), cleanPost);
  }

  async groups(sourceId: string, kind: unknown, p: unknown, query: unknown): Promise<MediaPage<MediaGroupRef & { count?: number; cover?: string }>> {
    if (!GROUP_KINDS.includes(kind as GroupKind)) throw invalid('kind must be person, series or genre');
    const q = typeof query === 'string' && query.trim() ? query.trim().slice(0, 100) : undefined;
    const res = cleanPage(await (await this.adapter(sourceId)).groups(kind as GroupKind, page(p), q), cleanGroup);
    const covers = await this.loadCovers();
    return {
      ...res,
      items: res.items.map((g) => {
        const known = covers[coverKey(sourceId, g)];
        return g.cover || !known ? g : { ...g, cover: known };
      }),
    };
  }

  async groupPosts(sourceId: string, group: unknown, p: unknown, filter: unknown): Promise<MediaPage<MediaPost>> {
    const g = groupRef(group);
    const res = cleanPage(await (await this.adapter(sourceId)).groupPosts(g, page(p), filterOf(filter)), cleanPost);
    const cover = res.items.find((x) => x.cover)?.cover;
    if (cover && page(p) === 1) await this.rememberCover(sourceId, g, cover);
    return res;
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

  async post(sourceId: string, postId: string, peek = false): Promise<MediaPostDetail & { position?: number; duration?: number; following: string[] }> {
    const detail = cleanDetail(await (await this.adapter(sourceId)).post(postId));
    const s = await this.loadState();
    const h = s.history.find((x) => x.sourceId === sourceId && x.post.id === postId);
    if (!peek) {
      this.touchHistory(sourceId, detail);
      await this.saveState();
    }
    const following = s.follows.filter((f) => f.sourceId === sourceId).map((f) => `${f.group.kind}|${f.group.id}`);
    return { ...detail, ...(h?.position !== undefined ? { position: h.position } : {}), ...(h?.duration !== undefined ? { duration: h.duration } : {}), following };
  }

  async video(sourceId: string, ref: string): Promise<MediaStream> {
    return cleanStream(await (await this.adapter(sourceId)).resolveVideo(ref));
  }

  private touchHistory(sourceId: string, post: MediaPost): void {
    const s = this.state ?? emptyState();
    const old = s.history.find((x) => x.sourceId === sourceId && x.post.id === post.id);
    const entry: HistoryEntry = {
      ...(old ?? {}),
      sourceId,
      post: { id: post.id, title: post.title, hasVideo: post.hasVideo, ...(post.cover ? { cover: post.cover } : {}) },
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
