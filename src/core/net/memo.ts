/**
 * A source adapter's site calls through the parsed-result cache (result-cache.ts) and idle read-ahead (prefetch.ts),
 * for the gallery and anime services (manga does the same inline in its service):
 *   - each listed method answers from a kept parse while fresh (or stale where its window allows, read again behind);
 *   - a call the owner makes himself takes over a read-ahead job still waiting for the same thing (claim);
 *   - a list page answered for the owner queues the next page as a read-ahead job, only when the phone allows full
 *     prefetch (Wi-Fi, no Low Data / Low Power Mode: src/ui/net-policy.ts reports it as net.policy), so the next page
 *     is in hand at the listing's first idle moment.
 * Keyed by section:source id, adapter version, method and arguments (a new adapter version parses again).
 * With `hooks` (the source's rate group, media/rate.ts): the owner's calls are counted while they run, and read-ahead
 * jobs and list lookups (the background() view) wait until none runs; inside each host's queue the owner's requests go
 * ahead of background ones. Background reads answer into the same kept parses, so what they read opens instantly.
 */
import { ResultCache, type ResultOpts } from './result-cache.ts';
import type { Prefetcher } from './prefetch.ts';

export type PrefetchLevel = 'none' | 'light' | 'full';

export interface MemoNet {
  results?: ResultCache;
  prefetch?: Prefetcher;
  level?: () => PrefetchLevel;
}

export interface MemoSpec {
  opts: ResultOpts;
  /** A list method: the next page's arguments from this call's arguments and answer (null = no next page). */
  next?: (args: unknown[], result: unknown) => unknown[] | null;
}

/** The source's priority gate (media/rate.ts RateGroup.owner/background). */
export interface MemoHooks {
  owner<R>(f: () => Promise<R>): Promise<R>;
  /** `handle.up` is set while the call waits: calling it starts the call now as the owner's (he asked for it too). */
  background<R>(f: () => Promise<R>, handle?: { up?: () => void }): Promise<R>;
  /** Other adapter methods counted as the owner's (and run as background from the background() view). */
  wrap?: readonly string[];
}

type Mode = 'owner' | 'bg';

export interface Memoized {
  /** Runs `method` as a read-ahead job (lowest priority, net/prefetch.ts); resolves undefined when dropped. */
  ahead(scope: string | null, method: string, args: unknown[]): Promise<unknown>;
  /** Several calls as ONE read-ahead job (one slot, run together); the ones already kept fresh are left out. */
  aheadAll(scope: string | null, calls: [method: string, args: unknown[]][]): Promise<unknown>;
  /** Whether a fresh parse of this call is kept. */
  fresh(method: string, args: unknown[]): boolean;
}

/**
 * `target` with `spec`'s methods memoized (other members read through). `key` = `section:sourceId`, `idle` = the
 * source's rate group has nothing in flight (read-ahead waits for that).
 */
export function memoize<T extends object>(target: T, key: string, version: string, spec: Record<string, MemoSpec>, net: MemoNet | undefined, idle: () => boolean, hooks?: MemoHooks): T & Memoized {
  const out = Object.create(target) as T & Memoized;
  const slots = out as unknown as Record<string, unknown>;
  const raw = target as unknown as Record<string, unknown>;
  const results = net?.results;
  const pf = net?.prefetch;
  const k = (m: string, args: unknown[]): string => ResultCache.key(key, version, m, args);
  const run = (m: string, args: unknown[], mode: Mode, handle?: { up?: () => void }): Promise<unknown> => {
    const fn = raw[m] as (...a: unknown[]) => Promise<unknown>;
    const go = (): Promise<unknown> => fn.apply(target, args);
    if (!hooks) return go();
    return mode === 'owner' ? hooks.owner(go) : hooks.background(go, handle);
  };
  /** Background reads still waiting to start, by result key (an owner call for the same thing starts them now). */
  const waiting = new Map<string, { up?: () => void }>();
  const call = (m: string, args: unknown[], mode: Mode): Promise<unknown> => {
    const s = spec[m] as MemoSpec;
    if (!results) return run(m, args, mode);
    const rk = k(m, args);
    if (mode === 'owner') waiting.get(rk)?.up?.();
    const p = results.get(rk, s.opts, () => {
      if (mode === 'owner') return run(m, args, mode);
      const h: { up?: () => void } = {};
      waiting.set(rk, h);
      return run(m, args, mode, h).finally(() => {
        if (waiting.get(rk) === h) waiting.delete(rk);
      });
    });
    if (mode !== 'owner') return p;
    pf?.claim(rk, p);
    if (s.next && pf && net?.level?.() === 'full')
      void p
        .then((r) => {
          const n = s.next?.(args, r);
          if (n && !results.hasFresh(k(m, n), s.opts.freshMs)) void pf.add(null, k(m, n), idle, () => call(m, n, 'bg'));
        })
        .catch(() => undefined);
    return p;
  };
  const wrap = (hooks?.wrap ?? []).filter((m) => !spec[m] && typeof raw[m] === 'function');
  for (const m of Object.keys(spec)) if (typeof raw[m] === 'function') slots[m] = (...args: unknown[]) => call(m, args, 'owner');
  for (const m of wrap) slots[m] = (...args: unknown[]) => run(m, args, 'owner');
  out.ahead = (scope, m, args) => (pf && typeof raw[m] === 'function' && spec[m] ? pf.add(scope, k(m, args), idle, () => call(m, args, 'bg')) : Promise.resolve(undefined));
  out.aheadAll = (scope, calls) => {
    const todo = calls.filter(([m, args]) => typeof raw[m] === 'function' && spec[m] && !out.fresh(m, args));
    if (!pf || !todo.length) return Promise.resolve(undefined);
    return pf.add(
      scope,
      todo.map(([m, args]) => k(m, args)),
      idle,
      () => Promise.all(todo.map(([m, args]) => call(m, args, 'bg'))),
    );
  };
  out.fresh = (m, args) => !!results && !!spec[m] && results.hasFresh(k(m, args), spec[m].opts.freshMs);
  (out as unknown as { [RAW]: T })[RAW] = target;
  // The lookups' view: the same calls (and kept parses), run as background work.
  const bg = Object.create(out) as T & Memoized;
  const bgSlots = bg as unknown as Record<string, unknown>;
  for (const m of Object.keys(spec)) if (typeof raw[m] === 'function') bgSlots[m] = (...args: unknown[]) => call(m, args, 'bg');
  for (const m of wrap) bgSlots[m] = (...args: unknown[]) => run(m, args, 'bg');
  (out as unknown as { [BG]: T })[BG] = bg;
  return out;
}

const RAW = Symbol('memo.raw');
const BG = Symbol('memo.bg');

/** The view for background lookups: its post pages wait behind every request of the owner's (media/rate.ts). */
export function background<T>(x: T): T {
  return (x as { [BG]?: T } | null)?.[BG] ?? x;
}

/** The adapter itself, without the cache: background update checks must see the site as it is now, never a kept copy. */
export function unmemo<T>(x: T): T {
  return (x as { [RAW]?: T } | null)?.[RAW] ?? x;
}
