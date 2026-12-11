/**
 * Chapter / episode counts for the count filter (count-filter.ts): what the listings said, what the library knows,
 * and what was counted in the background, kept on this phone with a time limit; and the background counter that
 * fills in the ones no listing gives.
 *
 * - Store: one small localStorage record per section ({id: [count, minute]}), at most `cap` series (oldest dropped),
 *   written a moment after the last change. A count is used for `ttlMs` (3 days). Series only grow, so an old count
 *   can only be too low: fine for "100 or more" (it may hide one that has since passed, never show one that hasn't),
 *   but a "98 or fewer" filter only trusts counts from the last `FRESH_FOR_MAX_MS` (12 h), so it never shows a wrong
 *   pass.
 * - Counter: asks for the series whose count isn't known, a few at a time through its own fan-out (fanout.ts; fewer
 *   at once than Browse's home), as background calls (the core's render queue puts them behind the screens the owner
 *   opened). A count that failed isn't asked again for 10 minutes. `stop()` (the filter cleared, the screen closed)
 *   drops what hasn't started.
 */
import { signal, type Signal } from '@preact/signals';
import { createFanout, type Fanout } from './fanout.ts';

export const COUNT_TTL_MS = 3 * 86_400_000;
export const FRESH_FOR_MAX_MS = 12 * 3_600_000;
const RETRY_MS = 10 * 60_000;
/** At most this many counts asked at once in all, and per source. */
export const COUNT_TOTAL = 3;
export const COUNT_PER_SOURCE = 1;
/** A counter keeps at most this many series waiting (more are asked as these finish). */
export const COUNT_AHEAD = 18;

export interface CountStore {
  /** The count if known and younger than `maxAgeMs` (default: the store's time limit). */
  get(id: string, maxAgeMs?: number): number | undefined;
  put(id: string, n: number): void;
  /** Counts up when counts change (a short moment after, batched), so tiles re-read them. */
  readonly version: Signal<number>;
  /** Whether a count failed in the last 10 minutes. */
  failed(id: string): boolean;
  fail(id: string): void;
  flush(): void;
}

interface Storage_ {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export function createCountStore(key: string, opts: { ttlMs?: number; cap?: number; now?: () => number; storage?: Storage_ | null } = {}): CountStore {
  const ttl = opts.ttlMs ?? COUNT_TTL_MS;
  const cap = opts.cap ?? 1200;
  const now = opts.now ?? Date.now;
  const store = opts.storage === undefined ? (globalThis as { localStorage?: Storage_ }).localStorage ?? null : opts.storage;
  const version = signal(0);
  const fails = new Map<string, number>();
  let map: Map<string, [number, number]> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let bumpTimer: ReturnType<typeof setTimeout> | null = null;

  const minute = (): number => Math.floor(now() / 60_000);
  const load = (): Map<string, [number, number]> => {
    if (map) return map;
    map = new Map();
    try {
      const raw = JSON.parse(store?.getItem(key) ?? 'null') as { v?: number; e?: Record<string, [number, number]> } | null;
      const oldest = minute() - ttl / 60_000;
      for (const [id, v] of Object.entries(raw?.v === 1 ? (raw.e ?? {}) : {})) if (Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number' && v[1] >= oldest) map.set(id, [v[0], v[1]]);
    } catch {
      // unreadable: start empty
    }
    return map;
  };
  const save = (): void => {
    saveTimer = null;
    const m = load();
    while (m.size > cap) m.delete(m.keys().next().value as string);
    try {
      store?.setItem(key, JSON.stringify({ v: 1, e: Object.fromEntries(m) }));
    } catch {
      // storage full: kept for this run
    }
  };
  return {
    version,
    get(id, maxAgeMs = ttl) {
      const v = load().get(id);
      return v && (minute() - v[1]) * 60_000 <= Math.min(maxAgeMs, ttl) ? v[0] : undefined;
    },
    put(id, n) {
      if (!Number.isFinite(n) || n < 0) return;
      const m = load();
      const old = m.get(id);
      const at = minute();
      fails.delete(id);
      if (old && old[0] === Math.floor(n) && old[1] === at) return;
      // Re-inserted, so the map's order stays oldest first (the cap drops from the front).
      m.delete(id);
      m.set(id, [Math.floor(n), at]);
      saveTimer ??= setTimeout(save, 1500);
      bumpTimer ??= setTimeout(() => {
        bumpTimer = null;
        version.value++;
      }, 120);
    },
    failed(id) {
      const at = fails.get(id);
      return at !== undefined && now() - at < RETRY_MS;
    },
    fail(id) {
      fails.set(id, now());
      bumpTimer ??= setTimeout(() => {
        bumpTimer = null;
        version.value++;
      }, 120);
    },
    flush() {
      if (saveTimer) clearTimeout(saveTimer);
      save();
    },
  };
}

/** One series to count: `run` resolves with its count (null: couldn't tell). */
export interface CountJob {
  id: string;
  sourceId: string;
  run: () => Promise<number | null>;
}

export interface Counter {
  /** Asks for these (in screen order) until COUNT_AHEAD are waiting; known, failed and waiting ones are skipped. */
  want(jobs: Iterable<CountJob>): void;
  /** Whether the id is waiting or being counted. */
  busy(id: string): boolean;
  stop(): void;
}

/** Counts in flight in any screen (one request per series, whoever asked first). */
const inflight = new Map<string, Promise<void>>();

export function createCounter(store: CountStore, maxAgeMs?: number, fanout: () => Fanout = () => createFanout(COUNT_TOTAL, COUNT_PER_SOURCE)): Counter {
  let fan: Fanout | null = null;
  const mine = new Set<string>();
  return {
    want(jobs) {
      for (const j of jobs) {
        if (mine.size >= COUNT_AHEAD) return;
        if (mine.has(j.id) || inflight.has(j.id) || store.failed(j.id) || store.get(j.id, maxAgeMs) !== undefined) continue;
        fan ??= fanout();
        const f = fan;
        mine.add(j.id);
        const p = f
          .run(j.sourceId, j.run)
          .then(
            (n) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? store.put(j.id, n) : store.fail(j.id)),
            (err: unknown) => {
              // Dropped because the screen closed: not a failure, it's asked again next time.
              if ((err as { code?: string } | null)?.code !== 'CANCELLED') store.fail(j.id);
            },
          )
          .finally(() => {
            mine.delete(j.id);
            if (inflight.get(j.id) === p) inflight.delete(j.id);
            // A slot freed: the screen asks again on its next render (the store's version moved).
            store.version.value++;
          });
        inflight.set(j.id, p);
      }
    },
    busy: (id) => mine.has(id) || inflight.has(id),
    stop() {
      fan?.stop();
      fan = null;
    },
  };
}
