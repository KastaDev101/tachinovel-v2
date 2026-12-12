/**
 * The 'js' anime source kind: our private adapters (format tachinovel-anime/1; tachinovel-private/anime/contract.d.ts,
 * copied as AnimeJsAdapter in contract.ts). They run exactly like the gallery and manga adapters (media/host.ts:
 * v1's plugin scope with native globals blocked, the MediaContext with http/html/crypto/storage/sleep, ad hosts
 * refused); the anime service paces their requests per host. Everything an adapter returns is checked and trimmed
 * here, so the UI only sees well-formed values, and its error prefixes become app errors (AnimeSourceError).
 * A stream URL must be https; a stream header may only be Referer / Origin / User-Agent (what the player sends).
 */
import { createMediaContext, evaluateMediaModule, MediaAdapterError, type MediaHostDeps } from '../../media/host.ts';
import { AnimeSourceError } from '../errors.ts';
import {
  ANIME_FORMATS,
  ANIME_JS_FORMAT,
  ANIME_SEASONS,
  ANIME_STATUSES,
  type AnimeAiring,
  type AnimeDetails,
  type AnimeEntry,
  type AnimeEpisode,
  type AnimeFilterDef,
  type AnimeFilters,
  type AnimeFormat,
  type AnimeHlsRewrite,
  type AnimeIds,
  type AnimeJsAdapter,
  type AnimeJsModule,
  type AnimePage,
  type AnimeSeason,
  type AnimeSeasonLink,
  type AnimeShelf,
  type AnimeSkip,
  type AnimeSource,
  type AnimeSourceInfo,
  type AnimeSources,
  type AnimeStatus,
  type AnimeStream,
  type AnimeSubtitle,
  type AnimeTitle,
  type AnimeVariant,
} from '../contract.ts';

const REQUIRED: readonly (keyof AnimeJsAdapter)[] = ['catalogue', 'search', 'details', 'episodes', 'sources'];

export { AnimeSourceError, isAnimeSourceError } from '../errors.ts';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 2000): string | undefined => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
const httpUrl = (v: unknown): string | undefined => (typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v.trim()) && v.length < 4000 ? v.trim() : undefined);
const httpsUrl = (v: unknown): string | undefined => (typeof v === 'string' && /^https:\/\/[^\s]+$/i.test(v.trim()) && v.length < 4000 ? v.trim() : undefined);
const num = (v: unknown, min = -Infinity, max = Infinity): number | undefined => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};
const int = (v: unknown, min = 0, max = 1e9): number | undefined => {
  const n = num(v, min, max);
  return n === undefined ? undefined : Math.round(n);
};
const STREAM_HEADER = /^(referer|origin|user-agent)$/i;
const IMAGE_HEADER = /^(referer|origin|user-agent|accept)$/i;

function put<T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined): void {
  if (v !== undefined) o[k] = v;
}

/** Allowed headers only, canonical names, no line breaks. */
export function headersOf(v: unknown, allow = STREAM_HEADER): Record<string, string> | undefined {
  if (!isObj(v)) return undefined;
  const h: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (!allow.test(k) || typeof x !== 'string' || x.length > 512 || /[\r\n]/.test(x)) continue;
    const name = k.toLowerCase() === 'user-agent' ? 'User-Agent' : k.toLowerCase() === 'referer' ? 'Referer' : k.toLowerCase() === 'origin' ? 'Origin' : 'Accept';
    h[name] = x;
  }
  return Object.keys(h).length ? h : undefined;
}

function cleanTitle(v: unknown): AnimeTitle {
  const o = isObj(v) ? v : typeof v === 'string' ? { english: v } : {};
  const t: AnimeTitle = {};
  put(t, 'romaji', text(o.romaji, 300));
  put(t, 'english', text(o.english, 300));
  put(t, 'native', text(o.native, 300));
  return t;
}

const hasTitle = (t: AnimeTitle): boolean => !!(t.english || t.romaji || t.native);

export function cleanIds(v: unknown): AnimeIds {
  const o = isObj(v) ? v : {};
  const ids: AnimeIds = {};
  for (const k of ['anilist', 'mal', 'kitsu', 'anidb', 'tvdb', 'tmdb'] as const) {
    const raw = Array.isArray(o[k]) ? (o[k] as unknown[])[0] : o[k];
    put(ids, k, int(raw, 1, 1e10));
  }
  const imdb = Array.isArray(o.imdb) ? (o.imdb as unknown[])[0] : o.imdb;
  if (typeof imdb === 'string' && /^tt\d{3,12}$/.test(imdb)) ids.imdb = imdb;
  return ids;
}

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | undefined => (list.includes(v as T) ? (v as T) : undefined);

export function cleanEntry(raw: unknown): AnimeEntry | null {
  if (!isObj(raw)) return null;
  const key = text(raw.key, 500);
  const title = cleanTitle(raw.title);
  if (!key || !hasTitle(title)) return null;
  const e: AnimeEntry = { key, title, ids: cleanIds(raw.ids) };
  put(e, 'cover', httpUrl(raw.cover));
  if (typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color)) e.color = raw.color;
  put(e, 'banner', httpUrl(raw.banner));
  put(e, 'format', oneOf<AnimeFormat>(ANIME_FORMATS, raw.format));
  put(e, 'status', oneOf<AnimeStatus>(ANIME_STATUSES, raw.status));
  put(e, 'season', oneOf<AnimeSeason>(ANIME_SEASONS, raw.season));
  put(e, 'year', int(raw.year, 1900, 2200));
  put(e, 'score', num(raw.score, 0, 100));
  put(e, 'popularity', int(raw.popularity));
  put(e, 'episodes', int(raw.episodes, 0, 10000));
  if (isObj(raw.counts)) {
    const c: NonNullable<AnimeEntry['counts']> = {};
    put(c, 'raw', int(raw.counts.raw, 0, 10000));
    put(c, 'sub', int(raw.counts.sub, 0, 10000));
    put(c, 'dub', int(raw.counts.dub, 0, 10000));
    if (Object.keys(c).length) e.counts = c;
  }
  put(e, 'duration', num(raw.duration, 0, 1000));
  if (raw.adult === true) e.adult = true;
  if (Array.isArray(raw.genres)) {
    const g = raw.genres.map((x) => text(x, 60)).filter((x): x is string => !!x).slice(0, 40);
    if (g.length) e.genres = g;
  }
  // The site's own show grouping (one show's seasons; anime/franchise.ts) and, in a related list, the relation.
  if (isObj(raw.cluster)) {
    const id = typeof raw.cluster.id === 'number' && Number.isFinite(raw.cluster.id) ? String(raw.cluster.id) : text(raw.cluster.id, 200);
    if (id) {
      const position = int(raw.cluster.position, 0, 10000);
      e.cluster = position !== undefined ? { id, position } : { id };
    }
  }
  const relation = text(raw.relation, 40);
  if (relation && /^[A-Z_]+$/i.test(relation)) e.relation = relation.toUpperCase();
  if (isObj(raw.nextAiring)) {
    const ep = int(raw.nextAiring.episode, 0, 10000);
    const at = int(raw.nextAiring.at, 0, 1e11);
    if (ep !== undefined && at !== undefined) e.nextAiring = { episode: ep, at };
  }
  return e;
}

function cleanEntries(v: unknown, max = 200): AnimeEntry[] {
  const seen = new Set<string>();
  return (Array.isArray(v) ? v : [])
    .map(cleanEntry)
    .filter((e): e is AnimeEntry => !!e && !seen.has(e.key) && !!seen.add(e.key))
    .slice(0, max);
}

export function cleanPage(raw: unknown): AnimePage<AnimeEntry> {
  const o = isObj(raw) ? raw : {};
  const items = cleanEntries(o.items, 500);
  const next = text(o.next, 2000);
  const hasNext = o.hasNext === true && !!next;
  return { items, hasNext, ...(hasNext && next ? { next } : {}) };
}

export function cleanDetails(raw: unknown, key: string): AnimeDetails {
  const o = isObj(raw) ? raw : {};
  const base = cleanEntry({ ...o, key: o.key ?? key }) ?? { key, title: { english: '' }, ids: {} };
  const d: AnimeDetails = { ...base, genres: (Array.isArray(o.genres) ? o.genres : []).map((g) => text(g, 60)).filter((g): g is string => !!g).slice(0, 40) };
  put(d, 'description', text(o.description, 12000));
  const studios = (Array.isArray(o.studios) ? o.studios : []).map((s) => text(s, 100)).filter((s): s is string => !!s).slice(0, 10);
  if (studios.length) d.studios = studios;
  put(d, 'backdrop', httpUrl(o.backdrop));
  put(d, 'logo', httpUrl(o.logo));
  if (isObj(o.trailer) && text(o.trailer.site, 30) && text(o.trailer.id, 100)) d.trailer = { site: text(o.trailer.site, 30) as string, id: text(o.trailer.id, 100) as string };
  put(d, 'startDate', text(o.startDate, 30));
  put(d, 'endDate', text(o.endDate, 30));
  const seasons: AnimeSeasonLink[] = [];
  for (const s of Array.isArray(o.seasons) ? o.seasons.slice(0, 60) : []) {
    if (!isObj(s)) continue;
    const k = text(s.key, 500);
    const t = cleanTitle(s.title);
    if (!k || !hasTitle(t)) continue;
    const link: AnimeSeasonLink = { key: k, title: t };
    put(link, 'cover', httpUrl(s.cover));
    put(link, 'year', int(s.year, 1900, 2200));
    put(link, 'number', int(s.number, 0, 1000));
    seasons.push(link);
  }
  if (seasons.length) d.seasons = seasons;
  const related = cleanEntries(o.related, 40);
  if (related.length) d.related = related;
  const recs = cleanEntries(o.recommendations, 40);
  if (recs.length) d.recommendations = recs;
  put(d, 'url', httpUrl(o.url));
  return d;
}

export function cleanEpisodes(raw: unknown): AnimeEpisode[] {
  const seen = new Set<number>();
  const out: AnimeEpisode[] = [];
  // Long-running series pass 1,800+ episodes; the cap only guards against a runaway adapter.
  for (const r of Array.isArray(raw) ? raw.slice(0, 20_000) : []) {
    if (!isObj(r)) continue;
    const n = num(r.number, 0, 100000);
    if (n === undefined || seen.has(n)) continue;
    seen.add(n);
    const e: AnimeEpisode = { number: n };
    put(e, 'title', text(r.title, 300));
    put(e, 'image', httpUrl(r.image));
    put(e, 'airDate', text(r.airDate, 30));
    put(e, 'duration', num(r.duration, 0, 36000));
    put(e, 'description', text(r.description, 4000));
    if (r.filler === true) e.filler = true;
    out.push(e);
  }
  return out.sort((a, b) => a.number - b.number);
}

function cleanStream(raw: unknown): AnimeStream | null {
  if (!isObj(raw)) return null;
  const u = httpsUrl(raw.url);
  if (!u) return null;
  const s: AnimeStream = { url: u, type: raw.type === 'mp4' ? 'mp4' : 'hls' };
  put(s, 'height', int(raw.height, 100, 5000));
  put(s, 'headers', headersOf(raw.headers));
  return s;
}

function cleanSubtitle(raw: unknown): AnimeSubtitle | null {
  if (!isObj(raw)) return null;
  const u = httpsUrl(raw.url);
  if (!u) return null;
  const s: AnimeSubtitle = { url: u, label: text(raw.label, 80) ?? text(raw.lang, 20) ?? 'Subtitles', format: raw.format === 'srt' ? 'srt' : raw.format === 'ass' ? 'ass' : 'vtt' };
  put(s, 'lang', text(raw.lang, 20));
  if (raw.forced === true) s.forced = true;
  if (raw.default === true) s.default = true;
  put(s, 'headers', headersOf(raw.headers));
  return s;
}

function cleanRewrite(raw: unknown): AnimeHlsRewrite | undefined {
  if (!isObj(raw)) return undefined;
  const r: AnimeHlsRewrite = {};
  put(r, 'segmentOrigin', httpsUrl(raw.segmentOrigin));
  if (isObj(raw.playlistQuery)) {
    const q: Record<string, string> = {};
    for (const [k, v] of Object.entries(raw.playlistQuery).slice(0, 20)) if (/^[\w.-]{1,40}$/.test(k) && typeof v === 'string' && v.length < 500) q[k] = v;
    if (Object.keys(q).length) r.playlistQuery = q;
  }
  const drop = (Array.isArray(raw.dropQuery) ? raw.dropQuery : []).filter((k): k is string => typeof k === 'string' && /^[\w.-]{1,40}$/.test(k)).slice(0, 20);
  if (drop.length) r.dropQuery = drop;
  return Object.keys(r).length ? r : undefined;
}

export function cleanSources(raw: unknown, episode: number): AnimeSources {
  const o = isObj(raw) ? raw : {};
  const variants: AnimeVariant[] = [];
  for (const v of Array.isArray(o.variants) ? o.variants.slice(0, 40) : []) {
    if (!isObj(v)) continue;
    const servers = (Array.isArray(v.servers) ? v.servers.slice(0, 10) : [])
      .map((s) => (isObj(s) ? { name: text(s.name, 60) ?? 'Server', streams: (Array.isArray(s.streams) ? s.streams.slice(0, 10) : []).map(cleanStream).filter((x): x is AnimeStream => !!x) } : null))
      .filter((s): s is AnimeVariant['servers'][number] => !!s && s.streams.length > 0);
    if (!servers.length) continue;
    const variant: AnimeVariant = {
      audio: v.audio === 'dub' ? 'dub' : 'sub',
      subs: v.subs === 'hard' ? 'hard' : v.subs === 'none' ? 'none' : 'soft',
      provider: text(v.provider, 60) ?? 'Provider',
      servers,
      subtitles: (Array.isArray(v.subtitles) ? v.subtitles.slice(0, 80) : []).map(cleanSubtitle).filter((x): x is AnimeSubtitle => !!x),
    };
    put(variant, 'thumbnailsVtt', httpsUrl(v.thumbnailsVtt));
    put(variant, 'rewrite', cleanRewrite(v.rewrite));
    variants.push(variant);
  }
  const skips: AnimeSkip[] = [];
  for (const s of Array.isArray(o.skips) ? o.skips.slice(0, 20) : []) {
    if (!isObj(s)) continue;
    const kind = s.kind === 'intro' || s.kind === 'outro' || s.kind === 'recap' ? s.kind : null;
    const start = num(s.start, 0, 36000);
    const end = num(s.end, 0, 36000);
    if (kind && start !== undefined && end !== undefined && end > start) skips.push({ kind, start, end });
  }
  // Rewrite-free providers first (the site's order otherwise).
  const ordered = [...variants.filter((v) => !v.rewrite), ...variants.filter((v) => v.rewrite)];
  return { number: num(o.number, 0, 100000) ?? episode, variants: ordered, skips, ...(skips.length ? { skipsFrom: 'site' as const } : {}) };
}

export function cleanAirings(raw: unknown): AnimeAiring[] {
  const out: AnimeAiring[] = [];
  for (const r of Array.isArray(raw) ? raw.slice(0, 1000) : []) {
    if (!isObj(r)) continue;
    const key = text(r.key, 500);
    const title = cleanTitle(r.title);
    const episode = num(r.episode, 0, 100000);
    const at = int(r.at, 0, 1e11);
    if (!key || !hasTitle(title) || episode === undefined || at === undefined) continue;
    const a: AnimeAiring = { key, title, episode, at, ids: cleanIds(r.ids) };
    put(a, 'cover', httpUrl(r.cover));
    if (r.audio === 'sub' || r.audio === 'dub' || r.audio === 'raw') a.audio = r.audio;
    out.push(a);
  }
  return out;
}

export function cleanShelves(raw: unknown): AnimeShelf[] {
  const out: AnimeShelf[] = [];
  for (const s of Array.isArray(raw) ? raw.slice(0, 20) : []) {
    if (!isObj(s)) continue;
    const id = text(s.id, 60);
    const name = text(s.name, 80);
    const items = cleanEntries(s.items, 60);
    if (id && name && items.length) out.push({ id, name, items });
  }
  return out;
}

export function cleanFilterDefs(raw: unknown): AnimeFilterDef[] {
  const out: AnimeFilterDef[] = [];
  for (const d of Array.isArray(raw) ? raw.slice(0, 40) : []) {
    if (!isObj(d)) continue;
    const id = text(d.id, 40);
    const kind = d.kind;
    if (!id || (kind !== 'sort' && kind !== 'select' && kind !== 'multi' && kind !== 'tri' && kind !== 'text' && kind !== 'range')) continue;
    const def: AnimeFilterDef = { id, name: text(d.name, 60) ?? id, kind };
    const options = (Array.isArray(d.options) ? d.options.slice(0, 600) : [])
      .filter(isObj)
      .map((o) => ({ id: typeof o.id === 'string' ? o.id.slice(0, 120) : '', name: text(o.name, 80) ?? (typeof o.id === 'string' ? o.id : '') }))
      .filter((o) => o.name);
    if (options.length) def.options = options;
    if (typeof d.default === 'string') def.default = d.default.slice(0, 120);
    put(def, 'min', num(d.min));
    put(def, 'max', num(d.max));
    if (d.verified === true && (kind === 'multi' || kind === 'tri')) def.verified = true;
    out.push(def);
  }
  return out;
}

/** Filter values sent to an adapter: only the ids it declared, in the shape each kind takes. */
export function cleanFilters(values: unknown, defs: readonly AnimeFilterDef[]): AnimeFilters {
  const out: AnimeFilters = {};
  if (!isObj(values)) return out;
  for (const d of defs) {
    const v = values[d.id];
    if (v === undefined || v === null || v === '') continue;
    if (d.kind === 'multi' && Array.isArray(v)) {
      const list = v.filter((x): x is string => typeof x === 'string').slice(0, 100);
      if (list.length) out[d.id] = list;
    } else if (d.kind === 'tri' && isObj(v)) {
      const inc = (Array.isArray(v.include) ? v.include : []).filter((x): x is string => typeof x === 'string').slice(0, 100);
      const exc = (Array.isArray(v.exclude) ? v.exclude : []).filter((x): x is string => typeof x === 'string').slice(0, 100);
      if (inc.length || exc.length) out[d.id] = { include: inc, exclude: exc };
    } else if (d.kind === 'range' && Array.isArray(v) && v.length === 2) {
      const a = num(v[0]);
      const b = num(v[1]);
      if (a !== undefined && b !== undefined) out[d.id] = [Math.min(a, b), Math.max(a, b)];
    } else if ((d.kind === 'sort' || d.kind === 'select' || d.kind === 'text') && typeof v === 'string') {
      out[d.id] = v.slice(0, 200);
    }
  }
  return out;
}

export function adapterProblems(a: unknown): string[] {
  if (!isObj(a)) return ['create() returned nothing'];
  const p: string[] = [];
  if (typeof a.id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(a.id)) p.push('id must be lower-case letters, digits, . _ - (max 64)');
  if (!text(a.name)) p.push('name is missing');
  if (!httpUrl(a.site)) p.push('site must be an http(s) URL');
  if (!text(a.version)) p.push('version is missing');
  for (const k of REQUIRED) if (typeof a[k] !== 'function') p.push(`${k}() is missing`);
  return p;
}

/** An adapter error with a contract prefix → AnimeSourceError; anything else unchanged. */
export function adapterError(err: unknown): unknown {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const m = /^(NEEDS_BROWSER|LOGIN|NOT_FOUND|REMOVED):\s*(.*)$/s.exec(message);
  if (!m) return err;
  const kind = m[1] as AnimeSourceError['kind'];
  const rest = (m[2] ?? '').trim();
  if (kind === 'NEEDS_BROWSER') return new AnimeSourceError(kind, 'The site wants its own page opened first', httpsUrl(rest.split(/\s/)[0]));
  if (kind === 'LOGIN') return new AnimeSourceError(kind, 'The site wants you signed in to your own account for this');
  if (kind === 'REMOVED') return new AnimeSourceError(kind, 'The site removed this title');
  return new AnimeSourceError(kind, rest ? `Not on the site anymore (${rest.slice(0, 120)})` : 'Not on the site anymore');
}

/** Evaluates a tachinovel-anime/1 file and returns it as an AnimeSource; throws MediaAdapterError with the reason. */
export function createJsAnimeSource(code: string, deps: MediaHostDeps, label = 'anime source'): AnimeSource {
  const mod = evaluateMediaModule(code, label, (level, message) => deps.log(level, message)) as Partial<AnimeJsModule> | null;
  if (!isObj(mod)) throw new MediaAdapterError(`${label}: the file exports nothing`);
  if (mod.format !== ANIME_JS_FORMAT) throw new MediaAdapterError(`${label}: not a TachiNovel anime source (format "${String(mod.format)}", expected "${ANIME_JS_FORMAT}")`);
  if (typeof mod.create !== 'function') throw new MediaAdapterError(`${label}: missing create()`);
  let a: unknown;
  try {
    a = mod.create(createMediaContext(deps, label));
  } catch (err) {
    throw new MediaAdapterError(`${label}: create() threw (${err instanceof Error ? err.message : String(err)})`);
  }
  const problems = adapterProblems(a);
  if (problems.length) throw new MediaAdapterError(`${label}: ${problems.join('; ')}`);
  return new JsAnimeSource(a as AnimeJsAdapter);
}

class JsAnimeSource implements AnimeSource {
  readonly info: Omit<AnimeSourceInfo, 'addedAt'>;
  readonly rate: unknown;
  private readonly a: AnimeJsAdapter;

  constructor(a: AnimeJsAdapter) {
    this.a = a;
    this.rate = a.rate;
    const icon = httpUrl(a.icon);
    const headers = headersOf(a.imageHeaders, IMAGE_HEADER);
    this.info = {
      id: a.id,
      name: a.name.slice(0, 80),
      kind: 'js',
      version: String(a.version).slice(0, 40),
      lang: text(a.lang, 20) ?? 'en',
      site: a.site,
      ...(icon ? { icon } : {}),
      adult: a.adult === true,
      filters: cleanFilterDefs(a.filters),
      ...(headers ? { imageHeaders: headers } : {}),
      can: { home: typeof a.home === 'function', schedule: typeof a.schedule === 'function', recent: typeof a.recent === 'function', findByIds: typeof a.findByIds === 'function' },
    };
  }

  private async call<T>(f: () => Promise<T>): Promise<T> {
    try {
      return await f();
    } catch (err) {
      throw adapterError(err);
    }
  }

  home(): Promise<AnimeShelf[]> {
    const a = this.a;
    return a.home ? this.call(async () => cleanShelves(await a.home?.())) : Promise.resolve([]);
  }

  catalogue(next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>> {
    return this.call(async () => cleanPage(await this.a.catalogue(next, cleanFilters(filters, this.info.filters))));
  }

  search(query: string, next: string, filters: AnimeFilters): Promise<AnimePage<AnimeEntry>> {
    return this.call(async () => cleanPage(await this.a.search(query, next, cleanFilters(filters, this.info.filters))));
  }

  schedule(weekOffset: number): Promise<AnimeAiring[]> {
    const a = this.a;
    return a.schedule ? this.call(async () => cleanAirings(await a.schedule?.(weekOffset))) : Promise.resolve([]);
  }

  recent(): Promise<AnimeAiring[]> {
    const a = this.a;
    return a.recent ? this.call(async () => cleanAirings(await a.recent?.())) : Promise.resolve([]);
  }

  details(key: string): Promise<AnimeDetails> {
    return this.call(async () => cleanDetails(await this.a.details(key), key));
  }

  episodes(key: string): Promise<AnimeEpisode[]> {
    return this.call(async () => cleanEpisodes(await this.a.episodes(key)));
  }

  sources(key: string, episode: number): Promise<AnimeSources> {
    return this.call(async () => cleanSources(await this.a.sources(key, episode), episode));
  }

  findByIds(ids: AnimeIds, title: string): Promise<string | null> {
    const a = this.a;
    return a.findByIds ? this.call(async () => text(await a.findByIds?.(ids, title), 500) ?? null) : Promise.resolve(null);
  }
}
