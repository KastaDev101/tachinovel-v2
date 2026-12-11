/**
 * The shared response cache every source adapter's GETs go through (media, manga and anime; RateGroup.fetch, rate.ts).
 * Owner rules: loading must feel instant, and a site's rate limit must never show as an error when a copy is at hand.
 *
 *   fresh      (younger than the response's max-age, at most MAX_FRESH_MS; FRESH_MS when it names none): answered from
 *              memory or disk, no network at all;
 *   stale      revalidated with its validators (If-None-Match / If-Modified-Since): a 304 keeps the copy, no body moves;
 *   limited    the host is in backoff or its queue is long (RateGroup's view): the copy is answered at once, any age up
 *              to STALE_MS, and nothing is asked of the site;
 *   failed     a network error, a 429 or a 5xx with a copy at hand: the copy (any age up to STALE_MS);
 *   in flight  an identical GET already on its way: the same answer, one request.
 * Never cached: anything but a 200, a Range request, bodies over MAX_ENTRY_CHARS. `no-store` / Set-Cookie pages get a
 * short fresh window (freshness). A POST to a host ends that host's fresh windows (forgetHost: they may have changed).
 * Kept in memory (LRU, MAX_MEMORY_CHARS) and on the device (local store net/http/, LRU, MAX_DISK_CHARS, written in
 * the background a moment later): a cold launch still finds yesterday's pages for a limited or offline site.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { MediaHttpResponse } from '../media/contract.ts';

export const CACHE = {
  FRESH_MS: 120_000,
  /** Fresh window of a page sent with no-store or a Set-Cookie (see freshness). */
  SHORT_FRESH_MS: 30_000,
  MAX_FRESH_MS: 600_000,
  STALE_MS: 7 * 24 * 3600_000,
  MAX_ENTRY_CHARS: 2_000_000,
  MAX_MEMORY_CHARS: 24_000_000,
  MAX_DISK_CHARS: 48_000_000,
  WRITE_DELAY_MS: 1500,
};

const DIR = 'net/http';

/** How an answer was made (x-tn-cache on the response, for logs and tests). */
export type CacheOutcome = 'miss' | 'fresh' | 'revalidated' | 'limited' | 'fallback' | 'joined' | 'nostore';

interface Entry {
  key: string;
  /** When it was fetched or last revalidated (epoch ms). */
  at: number;
  /** Fresh for this long after `at`. */
  freshMs: number;
  res: MediaHttpResponse;
  size: number;
}

export interface HttpCacheDeps {
  now(): number;
  /** The device-only store; missing = memory only. */
  store?: FileStore;
  /** Background writes (missing: written at once). */
  timer?: { set(ms: number, cb: () => void): number; clear(id: number): void };
  log?(level: 'info' | 'warn', message: string): void;
}

export interface CacheStats {
  fresh: number;
  revalidated: number;
  limited: number;
  fallback: number;
  joined: number;
  miss: number;
}

/** FNV-1a over UTF-16 units, two lanes: a 16-hex-digit file name for a key (no crypto needed: names only). */
export function keyHash(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c ^ (a >>> 7), 0x5bd1e995);
  }
  return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

function hostOf(url: string): string {
  return /^https?:\/\/([^/?#]+)/i.exec(url)?.[1]?.toLowerCase() ?? '';
}

/** Request headers that change the answer, in a stable order (User-Agent is fixed per app build and left out). */
function cacheKey(url: string, headers: Record<string, string>): string {
  const parts = Object.entries(headers)
    .filter(([k]) => !/^user-agent$/i.test(k))
    .map(([k, v]) => `${k.toLowerCase()}:${v}`)
    .sort();
  return `${url}\n${parts.join('\n')}`;
}

function header(h: Record<string, string>, name: string): string | undefined {
  return h[name] ?? h[name.toLowerCase()] ?? Object.entries(h).find(([k]) => k.toLowerCase() === name)?.[1];
}

/**
 * How long a response stays fresh, or null when it may not be kept at all.
 * This is the app's own on-device cache for one person, not a shared proxy: `no-store` and Set-Cookie (the stock
 * session headers many site frameworks send on every page) shorten the fresh window to SHORT_FRESH_MS instead of
 * refusing the copy, so back/forward and reopening a page stay instant, and the copy still stands in when the site
 * pushes back or can't be reached. The cookie itself already went to the shared cookie jar natively; the kept copy
 * never carries Set-Cookie. A POST to the host ends every fresh window there (forgetHost), so a form never reads an
 * old token from a page fetched before it.
 */
export function freshness(res: MediaHttpResponse): number | null {
  if (res.status !== 200) return null;
  if (res.text.length > CACHE.MAX_ENTRY_CHARS) return null;
  const cc = (header(res.headers, 'cache-control') ?? '').toLowerCase();
  if (/no-store/.test(cc) || header(res.headers, 'set-cookie')) return CACHE.SHORT_FRESH_MS;
  if (/no-cache/.test(cc)) return 0;
  const m = /(?:^|[,\s])(?:s-maxage|max-age)=(\d+)/.exec(cc);
  if (m) return Math.min(CACHE.MAX_FRESH_MS, Number(m[1]) * 1000);
  return CACHE.FRESH_MS;
}

export class HttpCache {
  private readonly d: HttpCacheDeps;
  /** Memory LRU: Map order = least recently used first. */
  private readonly mem = new Map<string, Entry>();
  private memChars = 0;
  private readonly inflight = new Map<string, Promise<MediaHttpResponse>>();
  /** Disk index: key hash → size, least recently used first (built on first use). */
  private disk: Map<string, number> | null = null;
  private diskChars = 0;
  private readonly pendingWrites = new Map<string, Entry>();
  private writeTimer: number | undefined;
  /** Hosts a POST went to, and when: copies older than that aren't fresh any more. */
  private readonly hostTouched = new Map<string, number>();
  readonly stats: CacheStats = { fresh: 0, revalidated: 0, limited: 0, fallback: 0, joined: 0, miss: 0 };

  constructor(d: HttpCacheDeps) {
    this.d = d;
  }

  /**
   * A GET through the cache. `fetch` makes the real request (paced by the caller), with `extra` validator headers when
   * revalidating and `hasCopy` when a copy can stand in (the caller then hands back a 429/503 at once instead of
   * waiting it out); `limited` says the host is pushing back right now.
   */
  async get(
    url: string,
    headers: Record<string, string>,
    opts: { limited?: () => boolean },
    fetch: (extra: Record<string, string>, hasCopy: boolean) => Promise<MediaHttpResponse>,
  ): Promise<MediaHttpResponse> {
    if (Object.keys(headers).some((k) => /^range$/i.test(k))) return fetch({}, false);
    const key = cacheKey(url, headers);
    const joined = this.inflight.get(key);
    if (joined) {
      this.stats.joined++;
      return joined;
    }
    const p = this.resolve(key, url, opts, fetch).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async resolve(
    key: string,
    url: string,
    opts: { limited?: () => boolean },
    fetch: (extra: Record<string, string>, hasCopy: boolean) => Promise<MediaHttpResponse>,
  ): Promise<MediaHttpResponse> {
    const now = this.d.now();
    const entry = this.mem.get(key) ?? (await this.readDisk(key));
    const usable = entry && now - entry.at < CACHE.STALE_MS ? entry : undefined;
    if (usable) {
      const touched = this.hostTouched.get(hostOf(url)) ?? 0;
      if (now - usable.at < usable.freshMs && usable.at > touched && usable.at > this.staleBefore) {
        this.stats.fresh++;
        this.touch(usable);
        return tag(usable.res, 'fresh');
      }
      if (opts.limited?.()) {
        this.stats.limited++;
        this.touch(usable);
        return tag(usable.res, 'limited');
      }
    }
    const extra: Record<string, string> = {};
    if (usable) {
      const etag = header(usable.res.headers, 'etag');
      const lastModified = header(usable.res.headers, 'last-modified');
      if (etag) extra['If-None-Match'] = etag;
      if (lastModified) extra['If-Modified-Since'] = lastModified;
    }
    let res: MediaHttpResponse;
    try {
      res = await fetch(extra, usable !== undefined);
    } catch (err) {
      // A sign-in is never hidden behind a copy (the screens offer it). A bot check is: the copy is answered while the
      // host is blocked (rate.ts ChallengeGate), and any page without a copy still brings up the check sheet.
      const code = (err as { code?: unknown } | null)?.code;
      if (usable && code !== 'AUTH' && code !== 'LOGIN_REQUIRED') {
        this.stats.fallback++;
        this.d.log?.('info', `net: ${hostOf(url)} unreachable, answered from the copy of ${Math.round((now - usable.at) / 60_000)} min ago`);
        return tag(usable.res, 'fallback');
      }
      throw err;
    }
    if (res.status === 304 && usable) {
      this.stats.revalidated++;
      const fresh = freshness({ ...usable.res, headers: { ...usable.res.headers, ...res.headers } }) ?? CACHE.FRESH_MS;
      this.store({ ...usable, at: this.d.now(), freshMs: fresh });
      return tag(usable.res, 'revalidated');
    }
    if (usable && (res.status === 429 || res.status >= 500)) {
      this.stats.fallback++;
      this.d.log?.('info', `net: ${hostOf(url)} answered ${res.status}, answered from the copy of ${Math.round((now - usable.at) / 60_000)} min ago`);
      return tag(usable.res, 'fallback');
    }
    this.stats.miss++;
    const fresh = freshness(res);
    if (fresh === null) {
      if (res.status === 200) this.forget(key);
      return res;
    }
    // Only what the adapter reads is kept: status, final URL, body and the headers that matter later.
    const kept: Record<string, string> = {};
    for (const k of ['content-type', 'etag', 'last-modified', 'cache-control', 'date', 'location']) {
      const v = header(res.headers, k);
      if (v !== undefined) kept[k] = v;
    }
    this.store({ key, at: this.d.now(), freshMs: fresh, res: { status: res.status, url: res.url, text: res.text, headers: kept }, size: res.text.length + 200 });
    return res;
  }

  /** An explicit refresh: no copy made before now is fresh (each is revalidated; still kept for limits and failures). */
  markAllStale(): void {
    this.staleBefore = this.d.now();
  }

  private staleBefore = 0;

  /** A POST went to this URL's host: its copies are no longer fresh (they are still kept for limits and failures). */
  forgetHost(url: string): void {
    this.hostTouched.set(hostOf(url), this.d.now());
  }

  /** Bytes kept on the device (Settings › Storage, counted under Cache). */
  diskBytes(): number {
    this.diskIndex();
    let pending = 0;
    for (const e of this.pendingWrites.values()) pending += e.size;
    return this.diskChars + pending;
  }

  /** Drops everything (Settings › Clear Cache). */
  clear(): void {
    this.mem.clear();
    this.memChars = 0;
    this.pendingWrites.clear();
    const st = this.d.store;
    if (st) {
      for (const n of st.list(DIR)) st.remove(`${DIR}/${n}`);
    }
    this.disk = new Map();
    this.diskChars = 0;
  }

  /** Writes waiting in the background, now (tests, app going to the background). */
  async flush(): Promise<void> {
    if (this.writeTimer !== undefined) this.d.timer?.clear(this.writeTimer);
    this.writeTimer = undefined;
    const st = this.d.store;
    if (!st) return;
    const batch = [...this.pendingWrites.values()];
    this.pendingWrites.clear();
    if (batch.length) st.mkdirp(DIR);
    const index = this.diskIndex();
    for (const e of batch) {
      const name = keyHash(e.key);
      const text = JSON.stringify({ v: 1, key: e.key, at: e.at, freshMs: e.freshMs, res: e.res });
      try {
        await st.writeText(`${DIR}/${name}.json`, text);
      } catch (err) {
        this.d.log?.('warn', `net: cache write failed: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      this.diskChars -= index.get(name) ?? 0;
      index.delete(name);
      index.set(name, text.length);
      this.diskChars += text.length;
    }
    for (const [name, size] of index) {
      if (this.diskChars <= CACHE.MAX_DISK_CHARS) break;
      index.delete(name);
      this.diskChars -= size;
      try {
        st.remove(`${DIR}/${name}.json`);
      } catch {
        // already gone
      }
    }
  }

  private store(e: Entry): void {
    this.forget(e.key, false);
    this.mem.set(e.key, e);
    this.memChars += e.size;
    for (const [k, old] of this.mem) {
      if (this.memChars <= CACHE.MAX_MEMORY_CHARS) break;
      this.mem.delete(k);
      this.memChars -= old.size;
    }
    if (!this.d.store) return;
    this.pendingWrites.set(e.key, e);
    if (!this.d.timer) {
      void this.flush();
      return;
    }
    if (this.writeTimer === undefined) {
      this.writeTimer = this.d.timer.set(CACHE.WRITE_DELAY_MS, () => {
        this.writeTimer = undefined;
        void this.flush();
      });
    }
  }

  private touch(e: Entry): void {
    if (this.mem.get(e.key) === e) {
      this.mem.delete(e.key);
      this.mem.set(e.key, e);
    } else {
      this.mem.set(e.key, e);
      this.memChars += e.size;
    }
  }

  private forget(key: string, disk = true): void {
    const old = this.mem.get(key);
    if (old) {
      this.mem.delete(key);
      this.memChars -= old.size;
    }
    if (!disk) return;
    this.pendingWrites.delete(key);
    const st = this.d.store;
    const index = st ? this.diskIndex() : null;
    const name = keyHash(key);
    if (st && index?.has(name)) {
      this.diskChars -= index.get(name) ?? 0;
      index.delete(name);
      try {
        st.remove(`${DIR}/${name}.json`);
      } catch {
        // already gone
      }
    }
  }

  private diskIndex(): Map<string, number> {
    if (this.disk) return this.disk;
    const st = this.d.store;
    const rows = st
      ? st
          .list(DIR)
          .filter((n) => n.endsWith('.json'))
          .map((n) => ({ name: n.slice(0, -5), at: st.modifiedAt(`${DIR}/${n}`) ?? 0, size: st.size(`${DIR}/${n}`) }))
          .sort((x, y) => x.at - y.at)
      : [];
    this.disk = new Map(rows.map((r) => [r.name, r.size]));
    this.diskChars = rows.reduce((n, r) => n + r.size, 0);
    return this.disk;
  }

  private async readDisk(key: string): Promise<Entry | undefined> {
    const st = this.d.store;
    if (!st) return undefined;
    const pending = this.pendingWrites.get(key);
    if (pending) return pending;
    const name = keyHash(key);
    if (!this.diskIndex().has(name)) return undefined;
    try {
      const text = await st.readText(`${DIR}/${name}.json`);
      if (!text) return undefined;
      const o = JSON.parse(text) as { v?: number; key?: string; at?: number; freshMs?: number; res?: MediaHttpResponse };
      if (o.v !== 1 || o.key !== key || typeof o.at !== 'number' || !o.res || typeof o.res.text !== 'string') return undefined;
      const e: Entry = { key, at: o.at, freshMs: typeof o.freshMs === 'number' ? o.freshMs : CACHE.FRESH_MS, res: o.res, size: o.res.text.length + 200 };
      this.touch(e);
      return e;
    } catch {
      return undefined;
    }
  }
}

function tag(res: MediaHttpResponse, how: CacheOutcome): MediaHttpResponse {
  return { ...res, headers: { ...res.headers, 'x-tn-cache': how } };
}
