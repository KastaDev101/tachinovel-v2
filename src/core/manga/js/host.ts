/**
 * The 'js' source kind: our private manga adapters (format tachinovel-manga/1; the shape is
 * tachinovel-private/manga/contract.d.ts, copied as MangaJsAdapter in contract.ts). They run exactly like the gallery
 * adapters (media/host.ts: v1's plugin scope with native globals blocked, the MediaContext with http/html/crypto/
 * storage/sleep, ad hosts refused), so the "gallery bridge" adapters (a gallery adapter inlined and served as manga)
 * need nothing extra. The manga service paces their requests per host. What an adapter returns is checked and
 * trimmed here, so the UI only ever sees well-formed values; its error prefixes become app errors (MangaSourceError).
 */
import { createMediaContext, evaluateMediaModule, MediaAdapterError, type MediaHostDeps } from '../../media/host.ts';
import {
  MANGA_JS_FORMAT,
  MANGA_SOURCE_TAGS,
  type MangaChapter,
  type MangaEntry,
  type MangaFilter,
  type MangaFilterValue,
  type MangaFormat,
  type MangaJsAdapter,
  type MangaJsFilterDef,
  type MangaJsFilters,
  type MangaJsModule,
  type MangaListing,
  type MangaPage,
  type MangaPageResult,
  type MangaSource,
  type MangaSourceInfo,
  type MangaSourceTag,
  type MangaStatus,
  type MangaViewer,
} from '../contract.ts';

/** The adapter's known source groups (romance, manga, mixed), each once; anything else is dropped. */
export function sourceTags(v: unknown): MangaSourceTag[] {
  if (!Array.isArray(v)) return [];
  return MANGA_SOURCE_TAGS.filter((t) => v.includes(t));
}

const REQUIRED: readonly (keyof MangaJsAdapter)[] = ['popular', 'latest', 'search', 'details', 'chapters', 'pages'];
const STATUSES: readonly MangaStatus[] = ['unknown', 'ongoing', 'completed', 'cancelled', 'hiatus'];
const FORMATS: readonly MangaFormat[] = ['manga', 'manhwa', 'manhua', 'doujinshi', 'gallery', 'posts'];
const LISTINGS: MangaListing[] = [
  { id: 'popular', name: 'Popular' },
  { id: 'latest', name: 'Latest' },
];

/** An adapter's error prefix, as an app error: NEEDS_BROWSER (with the url), LOCKED, LOGIN, NOT_FOUND. */
export class MangaSourceError extends Error {
  readonly kind: 'NEEDS_BROWSER' | 'LOCKED' | 'LOGIN' | 'NOT_FOUND';
  readonly url?: string;
  constructor(kind: MangaSourceError['kind'], message: string, url?: string) {
    super(message);
    this.name = 'MangaSourceError';
    this.kind = kind;
    if (url) this.url = url;
  }
}

/**
 * By shape, not instanceof: the adapters run in the lazy manga-host bundle, which has its own copy of this class.
 */
export function isMangaSourceError(e: unknown): e is MangaSourceError {
  return e instanceof Error && e.name === 'MangaSourceError' && typeof (e as { kind?: unknown }).kind === 'string';
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 2000): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const url = (v: unknown): string | undefined => (typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v.trim()) ? v.trim() : undefined);
const texts = (v: unknown, max = 100): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.map((x) => text(x, 200)).filter((x): x is string => !!x);
  return out.length ? out.slice(0, max) : undefined;
};
const names = (v: unknown): string[] | undefined => {
  const s = text(v, 500);
  return s
    ? s
        .split(/\s*,\s*/)
        .filter(Boolean)
        .slice(0, 10)
    : undefined;
};
const finite = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const IMAGE_HEADER = /^(referer|origin|user-agent|accept)$/i;
const COOKIE_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

function put<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined): void {
  if (v !== undefined) o[k] = v;
}

function headersOf(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined;
  const h: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (IMAGE_HEADER.test(k) && typeof x === 'string') h[k] = x;
  return Object.keys(h).length ? h : undefined;
}

const viewerOf = (f: MangaFormat | undefined): MangaViewer | undefined => (f === 'manhwa' || f === 'manhua' ? 'webtoon' : f === 'manga' ? 'rtl' : undefined);

export function cleanEntry(raw: unknown): MangaEntry | null {
  if (!isObj(raw)) return null;
  const key = text(raw.key, 500);
  const title = text(raw.title, 300);
  if (!key || !title) return null;
  const e: MangaEntry = { key, title };
  put(e, 'cover', url(raw.cover));
  if (STATUSES.includes(raw.status as MangaStatus)) e.status = raw.status as MangaStatus;
  // List items may name the author and other titles (series matching across sources, src/ui/discover/series-match.ts).
  put(e, 'authors', names(raw.author));
  put(e, 'altTitles', texts(raw.altTitles, 8));
  // The genres the site's list gives: genre rows check each series against them (src/ui/manga/genre-grid.ts).
  put(e, 'tags', texts(raw.genres));
  // The chapter count the site's list gives (the count filter, src/ui/discover/count-filter.ts).
  const n = finite(raw.chapterCount);
  if (n !== undefined && n >= 0 && n <= 100_000) e.chapterCount = Math.floor(n);
  return e;
}

export function cleanDetails(raw: unknown, fallback: MangaEntry): MangaEntry {
  const o = isObj(raw) ? raw : {};
  const e = cleanEntry({ key: o.key ?? fallback.key, title: o.title ?? fallback.title, cover: o.cover, status: o.status }) ?? { ...fallback };
  put(e, 'cover', e.cover ?? fallback.cover);
  put(e, 'authors', names(o.author));
  put(e, 'artists', names(o.artist));
  put(e, 'description', text(o.description, 8000));
  put(e, 'tags', texts(o.genres));
  put(e, 'altTitles', texts(o.altTitles, 20));
  put(e, 'url', url(o.url));
  if (FORMATS.includes(o.format as MangaFormat)) {
    e.format = o.format as MangaFormat;
    put(e, 'viewer', viewerOf(e.format));
  }
  return e;
}

export function cleanList(raw: unknown): MangaPageResult {
  const o = isObj(raw) ? raw : {};
  const seen = new Set<string>();
  const entries = (Array.isArray(o.items) ? o.items : [])
    .map(cleanEntry)
    .filter((e): e is MangaEntry => !!e && !seen.has(e.key) && !!seen.add(e.key))
    .slice(0, 500);
  return { entries, hasNextPage: o.hasNext === true };
}

export function cleanChapter(raw: unknown): MangaChapter | null {
  if (!isObj(raw)) return null;
  // Chapter keys are kept whole (a cut key could collide with another chapter's and drop it from the list).
  const key = text(raw.key, 4000);
  if (!key) return null;
  const c: MangaChapter = { key };
  put(c, 'title', text(raw.name, 300));
  put(c, 'number', finite(raw.number));
  put(c, 'volume', finite(raw.volume));
  if (typeof raw.date === 'string') {
    const t = Date.parse(raw.date);
    if (Number.isFinite(t)) c.date = t;
  } else put(c, 'date', finite(raw.date));
  const scan = text(raw.scanlator, 200);
  if (scan) c.scanlators = [scan];
  put(c, 'url', url(raw.url));
  if (raw.locked === true) c.locked = true;
  return c;
}

export function cleanPages(raw: unknown): MangaPage[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: MangaPage[] = [];
  for (const p of list.slice(0, 3000)) {
    const o = typeof p === 'string' ? { url: p } : isObj(p) ? p : null;
    const u = o ? url(o.url) : undefined;
    if (!o || !u) continue;
    const page: MangaPage = { index: out.length, url: u };
    put(page, 'headers', headersOf(o.headers));
    const fb = url(o.fallback);
    if (fb && fb !== u) page.fallback = fb;
    out.push(page);
  }
  return out;
}

/** The adapter's filter controls in the app's filter shape (ids kept, so values map back). */
export function filtersFromJs(defs: unknown): MangaFilter[] {
  const out: MangaFilter[] = [];
  for (const d of Array.isArray(defs) ? defs.slice(0, 40) : []) {
    if (!isObj(d) || typeof d.id !== 'string' || !d.id) continue;
    const def = d as unknown as MangaJsFilterDef;
    const title = text(def.name, 60) ?? def.id;
    const opts = (Array.isArray(def.options) ? def.options : []).filter((o) => isObj(o) && typeof o.id === 'string').slice(0, 500);
    const options = opts.map((o) => text(o.name, 80) ?? o.id);
    const ids = opts.map((o) => o.id);
    switch (def.kind) {
      case 'text':
        out.push({ type: 'text', id: def.id, title });
        break;
      case 'sort': {
        const dflt = typeof def.default === 'string' ? def.default : '';
        const i = ids.indexOf(dflt.replace(/:asc$/, ''));
        out.push({ type: 'sort', id: def.id, title, options, ids, canAscend: true, ...(i >= 0 ? { default: { index: i, ascending: dflt.endsWith(':asc') } } : {}) });
        break;
      }
      case 'select':
        out.push({ type: 'select', id: def.id, title, options, ids, isGenre: false, ...(typeof def.default === 'string' ? { default: def.default } : {}) });
        break;
      case 'multi':
      case 'tri':
        out.push({ type: 'multi-select', id: def.id, title, options, ids, isGenre: /genre|tag/i.test(def.id), canExclude: def.kind === 'tri', ...(def.verified === true ? { verified: true } : {}) });
        break;
    }
  }
  return out;
}

/** The app's filter values back into the adapter's MangaFilters (by the controls it declared). */
export function filterValuesToJs(values: MangaFilterValue[], filters: MangaFilter[]): MangaJsFilters {
  const out: MangaJsFilters = {};
  for (const v of values) {
    const f = filters.find((x) => x.id === v.id);
    if (!f) continue;
    if (v.type === 'text' && v.value.trim()) out[v.id] = v.value.trim();
    else if (v.type === 'select' && v.value) out[v.id] = v.value;
    else if (v.type === 'sort' && f.type === 'sort') {
      const id = f.ids?.[v.index];
      if (id) out[v.id] = v.ascending ? `${id}:asc` : id;
    } else if (v.type === 'multi-select' && f.type === 'multi-select') {
      if (f.canExclude) {
        if (v.included.length || v.excluded.length) out[v.id] = { include: v.included, exclude: v.excluded };
      } else if (v.included.length) out[v.id] = v.included;
    }
  }
  return out;
}

export function adapterProblems(a: unknown): string[] {
  if (!isObj(a)) return ['create() returned nothing'];
  const p: string[] = [];
  if (typeof a.id !== 'string' || !/^[a-z0-9._-]{1,64}$/.test(a.id)) p.push('id must be lower-case letters, digits, . _ - (max 64)');
  if (!text(a.name)) p.push('name is missing');
  if (!url(a.site)) p.push('site must be an http(s) URL');
  if (!text(a.version)) p.push('version is missing');
  for (const k of REQUIRED) if (typeof a[k] !== 'function') p.push(`${k}() is missing`);
  return p;
}

/** An adapter error with a contract prefix → MangaSourceError; anything else unchanged. */
export function adapterError(err: unknown): unknown {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const m = /^(NEEDS_BROWSER|LOCKED|LOGIN|NOT_FOUND):\s*(.*)$/s.exec(message);
  if (!m) return err;
  const kind = m[1] as MangaSourceError['kind'];
  const rest = (m[2] ?? '').trim();
  if (kind === 'NEEDS_BROWSER') return new MangaSourceError(kind, 'The site wants its own page opened first (a bot check or its reader)', url(rest.split(/\s/)[0]));
  if (kind === 'LOCKED') return new MangaSourceError(kind, rest ? `This chapter is locked on the site (${rest})` : 'This chapter is locked on the site');
  if (kind === 'LOGIN') return new MangaSourceError(kind, 'The site wants you signed in to your own account for this');
  return new MangaSourceError(kind, rest ? `Not on the site anymore (${rest})` : 'Not on the site anymore');
}

/** Evaluates a tachinovel-manga/1 file and returns it as a MangaSource; throws MediaAdapterError with the reason. */
export function createJsMangaSource(code: string, deps: MediaHostDeps, label = 'manga source'): MangaSource & { rate?: unknown } {
  const mod = evaluateMediaModule(code, label, (level, message) => deps.log(level, message)) as Partial<MangaJsModule> | null;
  if (!isObj(mod)) throw new MediaAdapterError(`${label}: the file exports nothing`);
  if (mod.format !== MANGA_JS_FORMAT) throw new MediaAdapterError(`${label}: not a TachiNovel manga source (format "${String(mod.format)}", expected "${MANGA_JS_FORMAT}")`);
  if (typeof mod.create !== 'function') throw new MediaAdapterError(`${label}: missing create()`);
  let a: unknown;
  try {
    a = mod.create(createMediaContext(deps, label));
  } catch (err) {
    throw new MediaAdapterError(`${label}: create() threw (${err instanceof Error ? err.message : String(err)})`);
  }
  const problems = adapterProblems(a);
  if (problems.length) throw new MediaAdapterError(`${label}: ${problems.join('; ')}`);
  return new JsMangaSource(a as MangaJsAdapter);
}

class JsMangaSource implements MangaSource {
  readonly info: Omit<MangaSourceInfo, 'addedAt'>;
  /** The adapter's pacing hint, for the service's per-host limiter. */
  readonly rate: unknown;
  private readonly a: MangaJsAdapter;
  private dynamic: Promise<MangaFilter[]> | null = null;

  constructor(a: MangaJsAdapter) {
    this.a = a;
    this.rate = a.rate;
    const icon = url(a.icon);
    const headers = headersOf(a.imageHeaders);
    const lang = text(a.lang, 20);
    const groups = sourceTags(a.groups);
    this.info = {
      id: a.id,
      name: a.name.slice(0, 80),
      kind: 'js',
      version: String(a.version).slice(0, 40),
      languages: [lang && lang !== 'all' ? lang : 'multi'],
      site: a.site,
      ...(icon ? { icon } : {}),
      contentRating: a.adult === true ? 2 : 0,
      listings: LISTINGS,
      ...(headers ? { imageHeaders: headers } : {}),
      ...(a.browser === 'pages' || a.browser === 'all' ? { browser: a.browser } : {}),
      ...(typeof a.sessionCookie === 'string' && COOKIE_NAME.test(a.sessionCookie) ? { sessionCookie: a.sessionCookie } : {}),
      ...(a.trial === true ? { trial: true, ...(typeof a.trialRank === 'number' && Number.isFinite(a.trialRank) ? { trialRank: a.trialRank } : {}) } : {}),
      ...(groups.length ? { groups } : {}),
    };
  }

  private async call<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (err) {
      throw adapterError(err);
    }
  }

  listings(): Promise<MangaListing[]> {
    return Promise.resolve(this.info.listings);
  }

  filters(): Promise<MangaFilter[]> {
    this.dynamic ??= (async () => {
      let defs: unknown = this.a.filters ?? [];
      if (typeof this.a.filterData === 'function') {
        try {
          defs = await this.a.filterData();
        } catch {
          // Site options unavailable: the static controls still work.
        }
      }
      return filtersFromJs(defs);
    })();
    return this.dynamic;
  }

  getMangaList(listing: MangaListing, page: number): Promise<MangaPageResult> {
    return this.call(async () => cleanList(listing.id === 'latest' ? await this.a.latest(page) : await this.a.popular(page)));
  }

  search(query: string | null, page: number, filters: MangaFilterValue[]): Promise<MangaPageResult> {
    return this.call(async () => {
      const f = filters.length ? filterValuesToJs(filters, await this.filters()) : undefined;
      // Filters without a query: the adapter's popular() takes them (search('') isn't part of its contract).
      const q = query?.trim();
      return cleanList(q ? await this.a.search(q, page, f) : await this.a.popular(page, f));
    });
  }

  getMangaDetails(manga: MangaEntry): Promise<MangaEntry> {
    return this.call(async () => cleanDetails(await this.a.details(manga.key), manga));
  }

  getChapterList(manga: MangaEntry): Promise<MangaChapter[]> {
    return this.call(async () => {
      const raw = await this.a.chapters(manga.key);
      const seen = new Set<string>();
      return (Array.isArray(raw) ? raw : [])
        .map(cleanChapter)
        .filter((c): c is MangaChapter => !!c && !seen.has(c.key) && !!seen.add(c.key))
        .slice(0, 20_000);
    });
  }

  getPageList(_manga: MangaEntry, chapter: MangaChapter): Promise<MangaPage[]> {
    if (chapter.locked) return Promise.reject(new MangaSourceError('LOCKED', 'This chapter is locked on the site'));
    return this.call(async () => cleanPages(await this.a.pages(chapter.key)));
  }

  fromTachimanga(ref: { url: string; memo?: Record<string, unknown>; realUrl?: string }): Promise<string | null | undefined> {
    const a = this.a;
    if (typeof a.fromTachimanga !== 'function') return Promise.resolve(undefined);
    return this.call(async () => {
      const k: unknown = await a.fromTachimanga?.(ref);
      return typeof k === 'string' && k ? k.slice(0, 2048) : null;
    });
  }
}
