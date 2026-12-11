/**
 * Parsed-result cache (src/core/net/result-cache.ts): a revisit skips the site and the parse, a stale answer is shown
 * at once while the fresh one loads (and the screen is told when it changed), a new adapter version parses again,
 * an explicit refresh waits for the fresh answer, and a cold start (same disk) still has the last answer.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { ResultCache } from '../src/core/net/result-cache.ts';

function memoryStore(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => (files.set(p, t), Promise.resolve()),
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: (a, b) => (files.set(b, files.get(a) ?? ''), void files.delete(a)),
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => null,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const opts = { freshMs: 1000, staleMs: 60_000 };

describe('parsed-result cache', () => {
  it('fresh: no second run; stale: answered at once, refreshed behind, the change reported; version and refresh honoured', async () => {
    let now = 0;
    const refreshed: string[] = [];
    const disk = memoryStore();
    const c = new ResultCache({ now: () => now, store: disk, onRefreshed: (k) => refreshed.push(k) });
    let runs = 0;
    let value = 'a';
    const compute = () => (runs++, Promise.resolve({ items: [value] }));
    const key = ResultCache.key('manga:s1', '1.0.0', 'list', { page: 1 });
    expect(await c.get(key, opts, compute)).toEqual({ items: ['a'] });
    expect(await c.get(key, opts, compute)).toEqual({ items: ['a'] });
    expect(runs).toBe(1);
    // Stale: the old answer at once, the new one loads behind and is reported.
    now = 5000;
    value = 'b';
    expect(await c.get(key, opts, compute)).toEqual({ items: ['a'] });
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(2);
    expect(refreshed).toEqual([key]);
    expect(await c.get(key, opts, compute)).toEqual({ items: ['b'] });
    // Unchanged on the next background read: nothing reported.
    now = 10_000;
    await c.get(key, opts, compute);
    await new Promise((r) => setTimeout(r, 0));
    expect(refreshed).toHaveLength(1);
    // A new adapter version is a different key: parsed again.
    await c.get(ResultCache.key('manga:s1', '1.1.0', 'list', { page: 1 }), opts, compute);
    expect(runs).toBe(4);
    // An explicit refresh: awaited, never the kept answer.
    value = 'c';
    now = 15_000;
    c.markAllStale();
    expect(await c.get(key, opts, compute)).toEqual({ items: ['c'] });
    // Never stale for kinds that forbid it (page lists).
    now = 20_000;
    value = 'd';
    expect(await c.get(key, { freshMs: 1000, staleMs: 0 }, compute)).toEqual({ items: ['d'] });
    // A cold start on the same disk has the last answer (shown stale while a new one loads).
    await c.flush();
    const cold = new ResultCache({ now: () => now + 5000, store: disk });
    let coldRuns = 0;
    expect(await cold.get(key, opts, () => (coldRuns++, Promise.resolve({ items: ['e'] })))).toEqual({ items: ['d'] });
    await new Promise((r) => setTimeout(r, 0));
    expect(coldRuns).toBe(1); // read again behind the shown copy
    expect(cold.diskBytes()).toBeGreaterThan(0);
    cold.clear();
    expect(cold.diskBytes()).toBe(0);
  });

  it('errors are not kept, and identical calls in flight share one run', async () => {
    const c = new ResultCache({ now: () => 0 });
    let runs = 0;
    const key = 'k';
    await expect(c.get(key, opts, () => (runs++, Promise.reject(new Error('down'))))).rejects.toThrow('down');
    const slow = () => (runs++, new Promise<number>((r) => setTimeout(() => r(7), 10)));
    const all = await Promise.all([c.get(key, opts, slow), c.get(key, opts, slow), c.get(key, opts, slow)]);
    expect(all).toEqual([7, 7, 7]);
    expect(runs).toBe(2);
  });
});
