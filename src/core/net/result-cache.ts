/**
 * Parsed source results (a listing page, a series' details, its chapter list, a chapter's pages), kept so a revisit
 * or a prefetched screen skips the site AND our parsing. Keyed by source id + adapter version + call + arguments, so
 * a new adapter version parses again.
 *
 *   fresh  (younger than `freshMs`): answered at once, nothing runs;
 *   stale  (up to `staleMs`, only kinds that allow it): answered at once AND fetched again in the background; when the
 *          new result differs, `onRefreshed(key)` fires (core.ts turns it into the UI event `net.refreshed`, and the
 *          screen showing it reads again);
 *   miss   computed (one run per key at a time: callers asking the same thing share it).
 * An explicit refresh (markAllStale) makes every older entry a miss: it is computed and awaited, never served stale.
 * Kept in memory (LRU) and on the device (local store net/results/, LRU, written in the background), so a cold launch
 * shows the last listing at once while the fresh one loads.
 */
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { keyHash } from './http-cache.ts';

const DIR = 'net/results';
export const RESULTS = { MAX_MEMORY_CHARS: 16_000_000, MAX_DISK_CHARS: 32_000_000, MAX_ENTRY_CHARS: 3_000_000, WRITE_DELAY_MS: 1500 };

interface Entry {
  at: number;
  json: string;
}

export interface ResultCacheDeps {
  now(): number;
  store?: FileStore;
  timer?: { set(ms: number, cb: () => void): number; clear(id: number): void };
  log?(level: 'info' | 'warn', message: string): void;
  /** A stale answer was fetched again in the background and changed. */
  onRefreshed?(key: string): void;
}

export interface ResultOpts {
  freshMs: number;
  /** How old an answer may be shown while a fresh one loads (0 = never shown stale). */
  staleMs: number;
}

export class ResultCache {
  private readonly d: ResultCacheDeps;
  private readonly mem = new Map<string, Entry>();
  private memChars = 0;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private disk: Map<string, number> | null = null;
  private diskChars = 0;
  private readonly pending = new Map<string, Entry>();
  private writeId: number | undefined;
  private staleBefore = 0;
  readonly stats = { fresh: 0, stale: 0, miss: 0, joined: 0, refreshed: 0 };

  constructor(d: ResultCacheDeps) {
    this.d = d;
  }

  /** The cache key for one call (version: the adapter's own, so a new one parses again). */
  static key(sourceId: string, version: string, call: string, args: unknown): string {
    return `${sourceId}@${version}|${call}|${JSON.stringify(args ?? null)}`;
  }

  async get<T>(key: string, opts: ResultOpts, compute: () => Promise<T>): Promise<T> {
    const now = this.d.now();
    const e = this.mem.get(key) ?? (await this.readDisk(key));
    const usable = e && e.at >= this.staleBefore ? e : undefined;
    if (usable && now - usable.at < opts.freshMs) {
      this.stats.fresh++;
      this.touch(key, usable);
      return JSON.parse(usable.json) as T;
    }
    if (usable && opts.staleMs > 0 && now - usable.at < opts.staleMs) {
      this.stats.stale++;
      this.touch(key, usable);
      // Shown now; the fresh answer loads behind it and the screen is told if it changed.
      void this.run(key, compute)
        .then((json) => {
          if (json !== usable.json) {
            this.stats.refreshed++;
            this.d.onRefreshed?.(key);
          }
        })
        .catch(() => undefined);
      return JSON.parse(usable.json) as T;
    }
    this.stats.miss++;
    return JSON.parse(await this.run(key, compute)) as T;
  }

  /**
   * The kept answer for `key` when younger than `maxAgeMs` (memory, else the device), or undefined. For answers whose
   * own lifetime decides (a video address until its link expires: media/service.ts video), with `put`.
   */
  async peek<T>(key: string, maxAgeMs: number): Promise<T | undefined> {
    const e = this.mem.get(key) ?? (await this.readDisk(key));
    if (!e || e.at < this.staleBefore || this.d.now() - e.at >= maxAgeMs) return undefined;
    this.touch(key, e);
    return JSON.parse(e.json) as T;
  }

  /** Keeps `value` as the answer for `key` from now (memory, and the device like every answer). */
  put(key: string, value: unknown): void {
    const json = JSON.stringify(value ?? null);
    if (json.length <= RESULTS.MAX_ENTRY_CHARS) this.store(key, { at: this.d.now(), json });
  }

  /** Whether a fresh answer is already kept (prefetch skips those). */
  hasFresh(key: string, freshMs: number): boolean {
    const e = this.mem.get(key) ?? this.pending.get(key);
    return !!e && e.at >= this.staleBefore && this.d.now() - e.at < freshMs;
  }

  /** An explicit refresh: nothing kept before now is answered (each is computed again and awaited). */
  markAllStale(): void {
    this.staleBefore = this.d.now();
  }

  /** Settings › Storage › Clear cache. */
  clear(): void {
    this.mem.clear();
    this.memChars = 0;
    this.pending.clear();
    const st = this.d.store;
    if (st) for (const n of st.list(DIR)) st.remove(`${DIR}/${n}`);
    this.disk = new Map();
    this.diskChars = 0;
  }

  /** Bytes kept on the device (Settings › Storage). */
  diskBytes(): number {
    this.diskIndex();
    return this.diskChars;
  }

  private run(key: string, compute: () => Promise<unknown>): Promise<string> {
    const joined = this.inflight.get(key) as Promise<string> | undefined;
    if (joined) {
      this.stats.joined++;
      return joined;
    }
    const p = compute()
      .then((v) => {
        const json = JSON.stringify(v ?? null);
        if (json.length <= RESULTS.MAX_ENTRY_CHARS) this.store(key, { at: this.d.now(), json });
        return json;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private store(key: string, e: Entry): void {
    const old = this.mem.get(key);
    if (old) this.memChars -= old.json.length;
    this.mem.delete(key);
    this.mem.set(key, e);
    this.memChars += e.json.length;
    for (const [k, v] of this.mem) {
      if (this.memChars <= RESULTS.MAX_MEMORY_CHARS) break;
      this.mem.delete(k);
      this.memChars -= v.json.length;
    }
    if (!this.d.store) return;
    this.pending.set(key, e);
    if (!this.d.timer) {
      void this.flush();
      return;
    }
    this.writeId ??= this.d.timer.set(RESULTS.WRITE_DELAY_MS, () => {
      this.writeId = undefined;
      void this.flush();
    });
  }

  private touch(key: string, e: Entry): void {
    const old = this.mem.get(key);
    if (old) this.memChars -= old.json.length;
    this.mem.delete(key);
    this.mem.set(key, e);
    this.memChars += e.json.length;
  }

  async flush(): Promise<void> {
    if (this.writeId !== undefined) this.d.timer?.clear(this.writeId);
    this.writeId = undefined;
    const st = this.d.store;
    if (!st) return;
    const batch = [...this.pending];
    this.pending.clear();
    if (!batch.length) return;
    st.mkdirp(DIR);
    const index = this.diskIndex();
    for (const [key, e] of batch) {
      const name = keyHash(key);
      const text = JSON.stringify({ v: 1, key, at: e.at, json: e.json });
      try {
        await st.writeText(`${DIR}/${name}.json`, text);
      } catch (err) {
        this.d.log?.('warn', `net: result write failed: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      this.diskChars -= index.get(name) ?? 0;
      index.delete(name);
      index.set(name, text.length);
      this.diskChars += text.length;
    }
    for (const [name, size] of index) {
      if (this.diskChars <= RESULTS.MAX_DISK_CHARS) break;
      index.delete(name);
      this.diskChars -= size;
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
    const p = this.pending.get(key);
    if (p) return p;
    const name = keyHash(key);
    if (!this.diskIndex().has(name)) return undefined;
    try {
      const text = await st.readText(`${DIR}/${name}.json`);
      const o = text ? (JSON.parse(text) as { v?: number; key?: string; at?: number; json?: string }) : null;
      if (o?.v !== 1 || o.key !== key || typeof o.at !== 'number' || typeof o.json !== 'string') return undefined;
      const e = { at: o.at, json: o.json };
      this.touch(key, e);
      return e;
    } catch {
      return undefined;
    }
  }
}
