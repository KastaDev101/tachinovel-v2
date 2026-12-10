/**
 * Aidoku source host: runs one source's main.wasm behind the MangaSource contract. Written from the MIT aidoku-rs
 * crate (import declarations in crates/lib/src/imports, the register_source! exports, the test-runner's behaviour);
 * nothing from the Aidoku app (GPL-3.0) or AidokuRunner (source-available). See THIRD_PARTY_NOTICES.md.
 *
 * ABI in short: data crosses as descriptors (rids) the host owns (std.buffer_len/read_buffer read them; strings as raw
 * UTF-8, structs as postcard). An export returns a pointer to [len i32][cap i32][postcard…] in the module's memory
 * (len counts the 8 header bytes), or [-1][cap][len][message] for an error message, or a negative error code; the host
 * frees it with the module's free_result.
 *
 * Networking: WASM imports are synchronous and the core's HTTP is not. Until the native worker (MangaWorker.swift,
 * a blocking httpSync on its own queue) exists, a call that needs a page it doesn't have yet stops at net.send (the
 * import throws), the host fetches what was asked (paced per host), and the call runs again from the start on a
 * fresh instance with the answers cached. Sources are deterministic for a given set of responses (current_date is
 * frozen per call), so the rerun takes the same path one request further. With `httpSync` the call runs once.
 */
import { utf8Decode, utf8Encode } from '../../media/host.ts';
import type {
  MangaChapter,
  MangaEntry,
  MangaFilter,
  MangaFilterValue,
  MangaListing,
  MangaPage,
  MangaPageResult,
  MangaSource,
  MangaSourceInfo,
} from '../contract.ts';
import type { WasmApi } from '../wasm-probe.ts';
import { readFilter, readListing, readManga, readMangaPageResult, readPages, writeChapter, writeFilterValue, writeListing, writeManga, type AidokuManga } from './abi.ts';
import { parseSwiftDate } from './dates.ts';
import * as H from './html.ts';
import { settingsDefaults, type AidokuPackage } from './package.ts';
import { Reader, Writer } from './postcard.ts';

export interface AidokuHttpRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs?: number;
}

export interface AidokuHttpResponse {
  status: number;
  url: string;
  /** Lower-cased names. */
  headers: Record<string, string>;
  body: Uint8Array;
}

/** A stored setting: the Aidoku defaults kind (1 bool, 2 int, 3 float, 4 string, 5 string array, 0 raw postcard). */
export interface DefaultEntry {
  kind: 0 | 1 | 2 | 3 | 4 | 5;
  value: boolean | number | string | string[] | number[];
}

export interface AidokuDeps {
  wasm: WasmApi;
  /** The core's HTTP (paced by the caller's rate limiter). Rejects on a network failure. */
  http(req: AidokuHttpRequest): Promise<AidokuHttpResponse>;
  /** A blocking request (native worker queue). When present, calls run once without restarts. */
  httpSync?(req: AidokuHttpRequest): AidokuHttpResponse;
  now(): number;
  log(level: 'info' | 'warn' | 'error', message: string): void;
  /** The source's saved settings (loaded once; `save` gets the whole map after a call that changed it). */
  settings?: { load(): Record<string, DefaultEntry>; save(all: Record<string, DefaultEntry>): void };
  /** net.set_rate_limit from the source: at most `permits` requests per `periodMs`. */
  setRateLimit?(permits: number, periodMs: number): void;
  /** App language codes the source may ask for (defaults key "languages"); default ['en']. */
  languages?: string[];
}

export class AidokuSourceError extends Error {
  readonly code: string;
  constructor(message: string, code = 'SOURCE_ERROR') {
    super(message);
    this.code = code;
  }
}

/** Thrown by net.send when the response isn't fetched yet (restart-on-miss). */
class NeedNetwork extends Error {}

const MAX_ROUNDS = 24;
const MAX_BODY = 16 * 1024 * 1024;

const ERROR_CODES: Record<number, string> = {
  [-1]: 'The source could not read what the app sent it',
  [-2]: 'The source does not support this',
  [-3]: 'The source could not load the site',
  [-4]: 'The source could not read the site’s page',
  [-5]: 'The source needs JavaScript the app cannot run yet',
  [-6]: 'The source needs image drawing the app cannot do yet',
  [-7]: 'The site sent text the source could not read',
  [-8]: 'The site sent JSON the source could not read',
  [-9]: 'The source could not read what the app sent it',
};

interface Req {
  method: string;
  url?: string;
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs?: number;
  res?: AidokuHttpResponse;
}

type Item = { t: 'bytes'; b: Uint8Array } | { t: 'req'; r: Req } | { t: 'html'; h: H.HtmlRef };

type Cached = AidokuHttpResponse | { error: string };

const METHODS = ['GET', 'POST', 'PUT', 'HEAD', 'DELETE', 'PATCH', 'OPTIONS', 'CONNECT', 'TRACE'];

function signature(r: AidokuHttpRequest): string {
  const headers = Object.keys(r.headers)
    .sort()
    .map((k) => `${k.toLowerCase()}:${r.headers[k] ?? ''}`)
    .join('\n');
  let body = '';
  if (r.body) for (const b of r.body) body += String.fromCharCode(b);
  return `${r.method} ${r.url}\n${headers}\n\n${body}`;
}

function encodeDefault(e: DefaultEntry): Uint8Array {
  const w = new Writer();
  switch (e.kind) {
    case 1:
      w.bool(e.value === true);
      break;
    case 2:
      w.i32(typeof e.value === 'number' ? Math.trunc(e.value) : 0);
      break;
    case 3:
      w.f32(typeof e.value === 'number' ? e.value : 0);
      break;
    case 4:
      w.str(typeof e.value === 'string' ? e.value : '');
      break;
    case 5:
      w.strings(Array.isArray(e.value) ? e.value.map(String) : []);
      break;
    case 0:
      w.raw(Uint8Array.from(Array.isArray(e.value) ? e.value.map(Number) : []));
      break;
  }
  return w.bytes();
}

function decodeDefault(kind: number, payload: Uint8Array): DefaultEntry | null {
  const r = new Reader(payload);
  switch (kind) {
    case 1:
      return { kind, value: r.bool() };
    case 2:
      return { kind, value: r.i32() };
    case 3:
      return { kind, value: r.f32() };
    case 4:
      return { kind, value: r.str() };
    case 5:
      return { kind, value: r.strings() };
    case 0:
      return { kind, value: [...payload] };
    default:
      return null;
  }
}

/** settings.json defaults → typed entries. */
export function defaultsFromSettings(settings: unknown): Record<string, DefaultEntry> {
  const out: Record<string, DefaultEntry> = {};
  for (const [k, v] of Object.entries(settingsDefaults(settings))) {
    if (typeof v === 'boolean') out[k] = { kind: 1, value: v };
    else if (typeof v === 'number') out[k] = Number.isInteger(v) ? { kind: 2, value: v } : { kind: 3, value: v };
    else if (typeof v === 'string') out[k] = { kind: 4, value: v };
    else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) out[k] = { kind: 5, value: v };
  }
  return out;
}

/** One run of an export on a fresh instance. */
class Run {
  readonly items = new Map<number, Item>();
  private nextRid = 1;
  readonly pending: AidokuHttpRequest[] = [];
  readonly writes = new Map<string, DefaultEntry | null>();
  memory: (() => Uint8Array) | null = null;
  private readonly host: AidokuSource;
  private readonly cache: Map<string, Cached>;
  readonly frozenNow: number;

  constructor(host: AidokuSource, cache: Map<string, Cached>, frozenNow: number) {
    this.host = host;
    this.cache = cache;
    this.frozenNow = frozenNow;
  }

  mem(): Uint8Array {
    if (!this.memory) throw new AidokuSourceError('The source has no memory export');
    return this.memory();
  }

  put(item: Item): number {
    const rid = this.nextRid++;
    this.items.set(rid, item);
    return rid;
  }

  putString(s: string): number {
    return this.put({ t: 'bytes', b: utf8Encode(s) });
  }

  putEncoded(b: Uint8Array): number {
    return this.put({ t: 'bytes', b });
  }

  bytesAt(ptr: number, len: number): Uint8Array {
    const m = this.mem();
    if (ptr < 0 || len < 0 || ptr + len > m.length) throw new AidokuSourceError('The source pointed outside its memory');
    return m.slice(ptr, ptr + len);
  }

  strAt(ptr: number, len: number): string {
    return utf8Decode(this.bytesAt(ptr, len));
  }

  i32At(ptr: number): number {
    const m = this.mem();
    return m[ptr]! | (m[ptr + 1]! << 8) | (m[ptr + 2]! << 16) | (m[ptr + 3]! << 24);
  }

  writeAt(ptr: number, b: Uint8Array): boolean {
    const m = this.mem();
    if (ptr < 0 || ptr + b.length > m.length) return false;
    m.set(b, ptr);
    return true;
  }

  req(rid: number): Req | null {
    const it = this.items.get(rid);
    return it?.t === 'req' ? it.r : null;
  }

  html(rid: number): H.HtmlRef | null {
    const it = this.items.get(rid);
    return it?.t === 'html' ? it.h : null;
  }

  /** Attach a response to `r` from the cache / sync HTTP, or queue it and return false. */
  resolve(r: Req): number | false {
    if (!r.url) return -9;
    const q: AidokuHttpRequest = { method: r.method, url: r.url, headers: r.headers, ...(r.body ? { body: r.body } : {}), ...(r.timeoutMs ? { timeoutMs: r.timeoutMs } : {}) };
    const sig = signature(q);
    let hit = this.cache.get(sig);
    if (!hit && this.host.deps.httpSync) {
      try {
        hit = this.host.deps.httpSync(q);
      } catch (err) {
        hit = { error: err instanceof Error ? err.message : String(err) };
      }
      this.cache.set(sig, hit);
    }
    if (!hit) {
      if (!this.pending.some((p) => signature(p) === sig)) this.pending.push(q);
      return false;
    }
    if ('error' in hit) return -10;
    r.res = hit;
    return 0;
  }
}

export class AidokuSource implements MangaSource {
  readonly info: Omit<MangaSourceInfo, 'addedAt'>;
  readonly deps: AidokuDeps;
  private readonly pkg: AidokuPackage;
  private module: object | null = null;
  private settings: Record<string, DefaultEntry>;
  private warned = new Set<string>();

  constructor(pkg: AidokuPackage, deps: AidokuDeps) {
    this.pkg = pkg;
    this.deps = deps;
    const i = pkg.info;
    this.info = {
      id: i.id,
      name: i.name,
      kind: 'aidoku',
      version: String(i.version),
      languages: i.languages,
      ...(i.url ? { site: i.url } : {}),
      ...(pkg.icon ? { icon: pkg.icon } : {}),
      contentRating: i.contentRating,
      listings: i.listings,
    };
    this.settings = { ...defaultsFromSettings(pkg.settings), ...(deps.settings?.load() ?? {}) };
  }

  private compiled(): object {
    if (!this.module) {
      const mod = new this.deps.wasm.Module(this.pkg.wasm);
      const exports = this.deps.wasm.Module.exports(mod).map((e) => e.name);
      if (!exports.includes('get_search_manga_list') && (exports.includes('initialize') || exports.includes('get_manga_listing'))) {
        throw new AidokuSourceError(`${this.info.name} is a legacy Aidoku source (before 0.7); it needs an update from its repo`, 'UNSUPPORTED');
      }
      this.module = mod;
    }
    return this.module;
  }

  // ---- contract ----

  listings(): Promise<MangaListing[]> {
    if (this.info.listings.length > 0 || !this.hasExport('get_listings')) return Promise.resolve(this.info.listings);
    return this.call('get_listings', () => [], (r) => r.seq(readListing));
  }

  filters(): Promise<MangaFilter[]> {
    if (!this.hasExport('get_filters')) return Promise.resolve(this.pkg.filters);
    return this.call('get_filters', () => [], (r) => r.seq(readFilter)).then((dynamic) => [...this.pkg.filters, ...dynamic]);
  }

  getMangaList(listing: MangaListing, page: number): Promise<MangaPageResult> {
    if (!this.hasExport('get_manga_list')) {
      // Sources without listings browse through an empty search.
      return this.search(null, page, []);
    }
    return this.call('get_manga_list', (run) => [run.putEncoded(new Writer().also((w) => writeListing(w, listing)).bytes()), page], readMangaPageResult);
  }

  search(query: string | null, page: number, filters: MangaFilterValue[]): Promise<MangaPageResult> {
    return this.call(
      'get_search_manga_list',
      (run) => [query ? run.putString(query) : -1, page, run.putEncoded(new Writer().seq(filters, writeFilterValue).bytes())],
      readMangaPageResult,
    );
  }

  async getMangaDetails(manga: MangaEntry): Promise<MangaEntry> {
    const m = await this.update(manga, true, false);
    const { chapters: _c, ...details } = m;
    return { ...manga, ...details };
  }

  async getChapterList(manga: MangaEntry): Promise<MangaChapter[]> {
    return (await this.update(manga, false, true)).chapters ?? [];
  }

  getPageList(manga: MangaEntry, chapter: MangaChapter): Promise<MangaPage[]> {
    return this.call(
      'get_page_list',
      (run) => [run.putEncoded(new Writer().also((w) => writeManga(w, manga)).bytes()), run.putEncoded(new Writer().also((w) => writeChapter(w, chapter)).bytes())],
      readPages,
    );
  }

  private update(manga: MangaEntry, details: boolean, chapters: boolean): Promise<AidokuManga> {
    return this.call('get_manga_update', (run) => [run.putEncoded(new Writer().also((w) => writeManga(w, manga)).bytes()), details ? 1 : 0, chapters ? 1 : 0], readManga);
  }

  hasExport(name: string): boolean {
    const exports = this.deps.wasm.Module.exports(this.compiled());
    return exports.some((e) => e.name === name);
  }

  // ---- calls ----

  private async call<T>(name: string, args: (run: Run) => number[], decode: (r: Reader) => T): Promise<T> {
    const cache = new Map<string, Cached>();
    const frozen = this.deps.now();
    const mod = this.compiled();
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const run = new Run(this, cache, frozen);
      const instance = new this.deps.wasm.Instance(mod, this.imports(run, mod));
      const ex = instance.exports;
      const memory = ex.memory as { buffer: ArrayBuffer } | undefined;
      if (memory) run.memory = () => new Uint8Array(memory.buffer);
      const fn = ex[name];
      if (typeof fn !== 'function') throw new AidokuSourceError(`${this.info.name} does not support ${name}`, 'UNSUPPORTED');
      let ptr: number;
      try {
        if (typeof ex.start === 'function') (ex.start as () => void)();
        ptr = (fn as (...a: number[]) => number)(...args(run));
      } catch (err) {
        if (err instanceof NeedNetwork) {
          await this.fetchAll(run.pending, cache);
          continue;
        }
        if (err instanceof AidokuSourceError) throw err;
        throw new AidokuSourceError(`${this.info.name} stopped: ${err instanceof Error ? err.message : String(err)}`, 'SOURCE_CRASH');
      }
      const result = this.result(run, ex, ptr, decode);
      this.commitSettings(run);
      return result;
    }
    throw new AidokuSourceError(`${this.info.name} asked for more than ${MAX_ROUNDS} rounds of pages in one go`, 'TOO_MANY_REQUESTS');
  }

  private result<T>(run: Run, ex: Record<string, unknown>, ptr: number, decode: (r: Reader) => T): T {
    if (ptr < 0) throw new AidokuSourceError(ERROR_CODES[ptr] ?? `The source failed (code ${ptr})`, ptr === -2 ? 'UNSUPPORTED' : 'SOURCE_ERROR');
    const free = (): void => {
      if (typeof ex.free_result === 'function') (ex.free_result as (p: number) => void)(ptr);
    };
    const len = run.i32At(ptr);
    if (len === -1) {
      const total = run.i32At(ptr + 8);
      const message = run.strAt(ptr + 12, Math.max(0, total - 12));
      free();
      throw new AidokuSourceError(message || 'The source failed');
    }
    if (len < 8 || len > MAX_BODY) throw new AidokuSourceError('The source returned a broken result');
    const payload = run.bytesAt(ptr + 8, len - 8);
    free();
    try {
      return decode(new Reader(payload));
    } catch (err) {
      throw new AidokuSourceError(`The source returned data this app could not read (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private async fetchAll(pending: AidokuHttpRequest[], cache: Map<string, Cached>): Promise<void> {
    await Promise.all(
      pending.map(async (q) => {
        const sig = signature(q);
        try {
          const r = await this.deps.http(q);
          if (r.body.length > MAX_BODY) throw new Error('the page is too big');
          cache.set(sig, r);
        } catch (err) {
          cache.set(sig, { error: err instanceof Error ? err.message : String(err) });
        }
      }),
    );
  }

  private commitSettings(run: Run): void {
    if (run.writes.size === 0) return;
    for (const [k, v] of run.writes) {
      if (v === null) delete this.settings[k];
      else this.settings[k] = v;
    }
    this.deps.settings?.save({ ...this.settings });
  }

  private warnOnce(what: string): void {
    if (this.warned.has(what)) return;
    this.warned.add(what);
    this.deps.log('warn', `[${this.info.id}] uses ${what}, which this app does not provide yet`);
  }

  // ---- imports ----

  private imports(run: Run, mod: object): Record<string, Record<string, unknown>> {
    const ours = this.implemented(run);
    const out: Record<string, Record<string, unknown>> = {};
    for (const imp of this.deps.wasm.Module.imports(mod)) {
      if (imp.kind !== 'function') continue;
      const fn = ours[imp.module]?.[imp.name];
      (out[imp.module] ??= {})[imp.name] =
        fn ??
        ((): number => {
          this.warnOnce(`${imp.module}.${imp.name}`);
          return -1;
        });
    }
    return out;
  }

  private implemented(run: Run): Record<string, Record<string, (...a: never[]) => unknown>> {
    const log = (level: 'info' | 'warn' | 'error', message: string): void => this.deps.log(level, message);
    const id = this.info.id;
    const str = (s: string | null): number => (s === null ? -5 : run.putString(s));
    const html = (rid: number): H.HtmlRef | null => run.html(rid);
    const withHtml =
      <A extends unknown[]>(f: (h: H.HtmlRef, ...a: A) => number) =>
      (rid: number, ...a: A): number => {
        const h = html(rid);
        if (!h) return -1;
        try {
          return f(h, ...a);
        } catch {
          return -6;
        }
      };
    const putHtml = (h: H.HtmlRef | null): number => (h ? run.put({ t: 'html', h }) : -5);
    const responseOf = (rid: number): AidokuHttpResponse | number => {
      const r = run.req(rid);
      if (!r) return -1;
      return r.res ?? -8;
    };
    return {
      env: {
        abort: () => {
          throw new AidokuSourceError(`${this.info.name} aborted`, 'SOURCE_CRASH');
        },
        print: (ptr: number, len: number) => log('info', `[${id}] ${run.strAt(ptr, len)}`),
        sleep: () => undefined,
        send_partial_result: () => undefined,
      },
      std: {
        destroy: (rid: number) => void run.items.delete(rid),
        buffer_len: (rid: number) => {
          const it = run.items.get(rid);
          return it?.t === 'bytes' ? it.b.length : -1;
        },
        read_buffer: (rid: number, ptr: number, len: number) => {
          const it = run.items.get(rid);
          if (it?.t !== 'bytes') return -1;
          if (len > it.b.length) return -2;
          return run.writeAt(ptr, it.b.subarray(0, len)) ? 0 : -3;
        },
        current_date: () => Math.floor(run.frozenNow / 1000),
        utc_offset: () => BigInt(new Date(run.frozenNow).getTimezoneOffset() * 60),
        parse_date: (sp: number, sl: number, fp: number, fl: number, _lp: number, _ll: number, tp: number, tl: number) => {
          try {
            const tz = tl > 0 ? run.strAt(tp, tl) : 'UTC';
            const t = parseSwiftDate(run.strAt(sp, sl), run.strAt(fp, fl), tz);
            return t === null ? -5 : t;
          } catch {
            return -4;
          }
        },
      },
      defaults: {
        get: (kp: number, kl: number) => {
          const key = run.strAt(kp, kl);
          const w = run.writes.has(key) ? run.writes.get(key) : this.settings[key];
          if (w) return run.putEncoded(encodeDefault(w));
          if (key === 'languages') return run.putEncoded(new Writer().strings(this.deps.languages ?? ['en']).bytes());
          return -1;
        },
        set: (kp: number, kl: number, kind: number, vp: number) => {
          const key = run.strAt(kp, kl);
          if (kind === 6 || vp === 0) {
            run.writes.set(key, null);
            return 0;
          }
          const len = run.i32At(vp);
          if (len < 8) return -2;
          const entry = decodeDefault(kind, run.bytesAt(vp + 8, len - 8));
          if (!entry) return -2;
          run.writes.set(key, entry);
          return 0;
        },
      },
      net: {
        init: (method: number) => (METHODS[method] ? run.put({ t: 'req', r: { method: METHODS[method], headers: {} } }) : -3),
        set_url: (rid: number, ptr: number, len: number) => {
          const r = run.req(rid);
          if (!r) return -1;
          const url = run.strAt(ptr, len).trim();
          if (!/^https?:\/\/[^\s/?#]+/i.test(url)) return -4;
          r.url = url;
          return 0;
        },
        set_header: (rid: number, kp: number, kl: number, vp: number, vl: number) => {
          const r = run.req(rid);
          if (!r) return -1;
          r.headers[run.strAt(kp, kl)] = run.strAt(vp, vl);
          return 0;
        },
        set_body: (rid: number, ptr: number, len: number) => {
          const r = run.req(rid);
          if (!r) return -1;
          r.body = run.bytesAt(ptr, len);
          return 0;
        },
        set_timeout: (rid: number, secs: number) => {
          const r = run.req(rid);
          if (!r) return -1;
          r.timeoutMs = Math.min(60_000, Math.max(1000, secs * 1000));
          return 0;
        },
        send: (rid: number) => {
          const r = run.req(rid);
          if (!r) return -1;
          const got = run.resolve(r);
          if (got === false) throw new NeedNetwork();
          return got;
        },
        send_all: (ptr: number, len: number) => {
          const rids: number[] = [];
          for (let i = 0; i < len; i++) rids.push(run.i32At(ptr + i * 4));
          const results = rids.map((rid) => {
            const r = run.req(rid);
            return r ? run.resolve(r) : -1;
          });
          if (results.includes(false)) throw new NeedNetwork();
          const codes = results as number[];
          const out = new Uint8Array(len * 4);
          const dv = new DataView(out.buffer);
          codes.forEach((c, i) => dv.setInt32(i * 4, c, true));
          if (!run.writeAt(ptr, out)) return -11;
          return codes.some((c) => c !== 0) ? -10 : 0;
        },
        data_len: (rid: number) => {
          const res = responseOf(rid);
          return typeof res === 'number' ? res : res.body.length;
        },
        read_data: (rid: number, ptr: number, size: number) => {
          const res = responseOf(rid);
          if (typeof res === 'number') return res;
          if (size > res.body.length) return -6;
          return run.writeAt(ptr, res.body.subarray(0, size)) ? 0 : -11;
        },
        get_image: () => {
          this.warnOnce('net.get_image (image processing)');
          return -12;
        },
        get_header: (rid: number, kp: number, kl: number) => {
          const res = responseOf(rid);
          if (typeof res === 'number') return res;
          const v = res.headers[run.strAt(kp, kl).toLowerCase()];
          return v === undefined ? -7 : run.putString(v);
        },
        get_status_code: (rid: number) => {
          const res = responseOf(rid);
          return typeof res === 'number' ? res : res.status;
        },
        get_url: (rid: number) => {
          const res = responseOf(rid);
          return typeof res === 'number' ? res : run.putString(res.url);
        },
        html: (rid: number) => {
          const res = responseOf(rid);
          if (typeof res === 'number') return res;
          try {
            return run.put({ t: 'html', h: H.parseDocument(utf8Decode(res.body), res.url) });
          } catch {
            return -5;
          }
        },
        set_rate_limit: (permits: number, period: number, unit: number) => {
          const ms = period * (unit === 2 ? 3_600_000 : unit === 1 ? 60_000 : 1000);
          if (permits > 0 && ms > 0) this.deps.setRateLimit?.(permits, ms);
        },
      },
      html: {
        parse: (hp: number, hl: number, bp: number, bl: number) => run.put({ t: 'html', h: H.parseDocument(run.strAt(hp, hl), bl > 0 ? run.strAt(bp, bl) : null) }),
        parse_fragment: (hp: number, hl: number, bp: number, bl: number) =>
          run.put({ t: 'html', h: H.parseDocument(run.strAt(hp, hl), bl > 0 ? run.strAt(bp, bl) : null, true) }),
        escape: (p: number, l: number) => run.putString(H.escapeHtml(run.strAt(p, l))),
        unescape: (p: number, l: number) => run.putString(H.unescapeHtml(run.strAt(p, l))),
        kind: (rid: number) => {
          const h = html(rid);
          return h ? H.kindOf(h) : 0;
        },
        child_nodes: withHtml((h) => putHtml(H.childNodes(h))),
        has_attr: (rid: number, p: number, l: number) => {
          const h = html(rid);
          return h && H.hasAttr(h, run.strAt(p, l)) ? 1 : 0;
        },
        set_attr: withHtml((h, kp: number, kl: number, vp: number, vl: number) => (H.setAttr(h, run.strAt(kp, kl), run.strAt(vp, vl)), 0)),
        remove_attr: withHtml((h, p: number, l: number) => (H.removeAttr(h, run.strAt(p, l)), 0)),
        set_text: withHtml((h, p: number, l: number) => (H.setText(h, run.strAt(p, l)), 0)),
        set_html: withHtml((h, p: number, l: number) => (H.setHtml(h, run.strAt(p, l)), 0)),
        prepend: withHtml((h, p: number, l: number) => (H.prepend(h, run.strAt(p, l)), 0)),
        append: withHtml((h, p: number, l: number) => (H.append(h, run.strAt(p, l)), 0)),
        children: withHtml((h) => putHtml(H.children(h))),
        base_uri: withHtml((h) => str(h.base ?? '')),
        own_text: withHtml((h) => run.putString(H.ownText(h))),
        data: withHtml((h) => run.putString(H.data(h))),
        id: withHtml((h) => str(H.attr(h, 'id'))),
        tag_name: withHtml((h) => str(H.tagName(h))),
        class_name: withHtml((h) => run.putString(H.classNames(h))),
        has_class: (rid: number, p: number, l: number) => {
          const h = html(rid);
          return h && H.hasClass(h, run.strAt(p, l)) ? 1 : 0;
        },
        add_class: withHtml((h, p: number, l: number) => (H.addClass(h, run.strAt(p, l)), 0)),
        remove_class: withHtml((h, p: number, l: number) => (H.removeClass(h, run.strAt(p, l)), 0)),
        first: withHtml((h) => putHtml(H.item(h, 0))),
        last: withHtml((h) => putHtml(H.item(h, -1))),
        get: withHtml((h, i: number) => putHtml(H.item(h, i))),
        size: withHtml((h) => h.nodes.length),
        parent: withHtml((h) => putHtml(H.parent(h))),
        siblings: withHtml((h) => putHtml(H.siblings(h))),
        next: withHtml((h) => putHtml(H.next(h))),
        previous: withHtml((h) => putHtml(H.previous(h))),
        attr: withHtml((h, p: number, l: number) => str(H.attr(h, run.strAt(p, l)))),
        outer_html: withHtml((h) => run.putString(H.outerHtml(h))),
        remove: withHtml((h) => (H.remove(h), 0)),
        select: (rid: number, p: number, l: number) => {
          const h = html(rid);
          if (!h) return -1;
          try {
            return putHtml(H.select(h, run.strAt(p, l)));
          } catch {
            return -4;
          }
        },
        select_first: (rid: number, p: number, l: number) => {
          const h = html(rid);
          if (!h) return -1;
          try {
            return putHtml(H.item(H.select(h, run.strAt(p, l)), 0));
          } catch {
            return -4;
          }
        },
        text: withHtml((h) => run.putString(H.text(h))),
        untrimmed_text: withHtml((h) => run.putString(H.untrimmedText(h))),
        html: withHtml((h) => run.putString(H.innerHtml(h))),
      },
    };
  }
}
