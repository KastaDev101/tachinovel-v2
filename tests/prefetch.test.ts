/**
 * Idle prefetch (src/core/net/prefetch.ts): one job at a time, spread out, only while the source is idle, old
 * screens' jobs dropped when the owner moves on, never more than MAX_QUEUE waiting, failures swallowed.
 */
import { describe, expect, it } from 'vitest';
import { PREFETCH, Prefetcher } from '../src/core/net/prefetch.ts';

function clock() {
  let now = 0;
  const timers = new Map<number, { at: number; cb: () => void }>();
  let id = 0;
  return {
    now: () => now,
    timer: {
      set: (ms: number, cb: () => void) => (timers.set(++id, { at: now + ms, cb }), id),
      clear: (i: number) => void timers.delete(i),
    },
    async advance(ms: number) {
      const end = now + ms;
      for (;;) {
        await new Promise((r) => setTimeout(r, 0));
        const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].cb();
      }
      now = end;
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe('idle prefetch', () => {
  it("runs the listing's next-page read-ahead next once it has waited LATER_MAX_MS behind the tiles", async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    const ran: string[] = [];
    // Each tile job takes 1.5 s (a slow-paced source: details + episode list).
    const slow = (name: string) => async () => {
      ran.push(name);
      await new Promise<void>((r) => c.timer.set(1500, r));
      return name;
    };
    const page2 = pf.add(null, 'page2', () => true, slow('page2'));
    await c.advance(300);
    for (const n of ['t1', 't2', 't3', 't4']) void pf.add('list', n, () => true, slow(n));
    await c.advance(20_000);
    // Behind the first two tiles at most, never behind all four.
    expect(ran.indexOf('page2')).toBeLessThanOrEqual(2);
    expect(ran.indexOf('page2')).toBeGreaterThan(0);
    expect(await page2).toBe('page2');
  });

  it("keeps the core's newest next-page read-ahead when the owner opens a series and its reader, behind their jobs", async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    let idle = false;
    const ran: string[] = [];
    const job = (name: string) => () => (ran.push(name), Promise.resolve(name));
    // Three lists' next pages read ahead (the owner searched twice), then the list's tiles.
    void pf.add(null, 'old1', () => idle, job('old1'));
    const old2 = pf.add(null, 'old2', () => idle, job('old2'));
    const page2 = pf.add(null, 'page2', () => idle, job('page2'));
    void pf.add('list', 'tile', () => idle, job('tile'));
    await c.advance(PREFETCH.LATER_MS + 4000);
    // He opened a series (its own jobs), then a chapter: long past the old 3 s adoption window.
    void pf.add('series', 'chapters', () => idle, job('chapters'));
    void pf.add('reader', 'next-chapter', () => idle, job('next-chapter'));
    expect(pf.waiting()).toBe(3);
    idle = true;
    await c.advance(10_000);
    expect(ran).toEqual(['next-chapter', 'old2', 'page2']);
    expect(await old2).toBe('old2');
    expect(await page2).toBe('page2');
  });

  it('reads several keys as one job: one slot, joined by any of its keys, claimed key by key', async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    let idle = false;
    let runs = 0;
    const job = pf.add('s', ['details:a', 'episodes:a'], () => idle, () => (runs++, Promise.resolve('both')));
    // The same series asked again by one of its keys: the same job.
    const again = pf.add('s', 'episodes:a', () => idle, () => Promise.resolve('other'));
    expect(pf.waiting()).toBe(1);
    // The owner opens the details himself: the job still runs for the episode list.
    pf.claim('details:a', Promise.resolve('mine'));
    expect(pf.waiting()).toBe(1);
    idle = true;
    await c.advance(2000);
    expect(runs).toBe(1);
    expect(await job).toBe('both');
    expect(await again).toBe('both');
    // Both keys claimed: the job never runs.
    idle = false;
    const second = pf.add('s', ['details:b', 'episodes:b'], () => idle, () => (runs++, Promise.resolve('x')));
    pf.claim('details:b', Promise.resolve('d'));
    pf.claim('episodes:b', Promise.resolve('e'));
    expect(pf.waiting()).toBe(0);
    expect(await second).toBe('e');
    expect(runs).toBe(1);
  });

  it("runs the screen's jobs (tiles in view) ahead of the core's next-page read-ahead, which the new screen keeps", async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    const order: string[] = [];
    let idle = false;
    const job = (k: string) => () => (order.push(k), Promise.resolve(k));
    void pf.add('old', 'stale', () => false, job('stale'));
    await c.advance(10_000);
    // The listing that draws the new screen queues its next page (the source is idle at once: it still waits
    // LATER_MS), then the screen asks for its first tiles.
    idle = true;
    void pf.add(null, 'page2', () => idle, job('page2'));
    await c.advance(300);
    expect(order).toEqual([]);
    void pf.add('tiles:1', 'post1', () => idle, job('post1'));
    void pf.add('tiles:1', 'post2', () => idle, job('post2'));
    await c.advance(5000);
    expect(order).toEqual(['post1', 'post2', 'page2']); // the old screen's job dropped, the read-ahead kept
  });

  it('runs one at a time, GAP_MS apart, waits for idle, drops old screens and expired jobs', async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    const starts: [string, number][] = [];
    let running = 0;
    let maxRunning = 0;
    const job = (name: string, ms = 50) => () => {
      starts.push([name, c.now()]);
      running++;
      maxRunning = Math.max(maxRunning, running);
      return new Promise((r) => c.timer.set(ms, () => (running--, r(name))));
    };
    let idle = true;
    const a = pf.add('s1', 'a', () => idle, job('a'));
    const b = pf.add('s1', 'b', () => idle, job('b'));
    await c.advance(2000);
    expect(await a).toBe('a');
    expect(await b).toBe('b');
    expect(maxRunning).toBe(1);
    expect(starts[1]![1] - starts[0]![1]).toBeGreaterThanOrEqual(50 + PREFETCH.GAP_MS);
    // Busy source: waits, then runs once idle.
    idle = false;
    const w = pf.add('s1', 'w', () => idle, job('w'));
    await c.advance(3000);
    expect(starts.map((s) => s[0])).not.toContain('w');
    idle = true;
    await c.advance(1000);
    expect(await w).toBe('w');
    // Another screen: the old screen's waiting jobs are dropped (resolve undefined).
    idle = false;
    const old = pf.add('s1', 'old', () => idle, job('old'));
    const fresh = pf.add('s2', 'new', () => idle, job('new'));
    expect(await old).toBeUndefined();
    idle = true;
    await c.advance(1000);
    expect(await fresh).toBe('new');
    // Never idle in time: dropped after WAIT_MS.
    idle = false;
    const late = pf.add('s2', 'late', () => idle, job('late'));
    await c.advance(PREFETCH.WAIT_MS + 1000);
    expect(await late).toBeUndefined();
    // Failures never throw.
    idle = true;
    const bad = pf.add('s2', 'bad', () => true, () => Promise.reject(new Error('x')));
    await c.advance(1000);
    expect(await bad).toBeUndefined();
    expect(pf.stats.failed).toBe(1);
  });

  it('keeps at most MAX_QUEUE waiting and joins the same key', async () => {
    const c = clock();
    const pf = new Prefetcher(c.now, c.timer);
    const all = Array.from({ length: PREFETCH.MAX_QUEUE + 4 }, (_, i) => pf.add('s', `k${i}`, () => false, () => Promise.resolve(i)));
    expect(pf.waiting()).toBe(PREFETCH.MAX_QUEUE);
    expect(await all[0]).toBeUndefined();
    const x = pf.add('t', 'same', () => true, () => Promise.resolve('one'));
    const y = pf.add('t', 'same', () => true, () => Promise.resolve('two'));
    await c.advance(1000);
    expect([await x, await y]).toEqual(['one', 'one']);
  });
});

describe('memoized adapters (src/core/net/memo.ts)', () => {
  it('caches parsed answers, reads the next page ahead only on Wi-Fi, lets a tap take over a waiting job, unmemo = the site now', async () => {
    const { memoize, unmemo } = await import('../src/core/net/memo.ts');
    const { ResultCache } = await import('../src/core/net/result-cache.ts');
    const c = clock();
    const calls: string[] = [];
    const site = {
      id: 'x',
      latest: (page: number) => (calls.push(`latest${page}`), Promise.resolve({ items: [page], hasNext: page < 3 })),
      post: (id: string) => (calls.push(`post${id}`), Promise.resolve({ id })),
    };
    let level: 'none' | 'light' | 'full' = 'light';
    let idle = true;
    const pf = new Prefetcher(c.now, c.timer);
    const net = { results: new ResultCache({ now: c.now }), prefetch: pf, level: () => level };
    const spec = {
      latest: { opts: { freshMs: 60_000, staleMs: 0 }, next: (a: unknown[], r: unknown) => ((r as { hasNext: boolean }).hasNext ? [(a[0] as number) + 1] : null) },
      post: { opts: { freshMs: 60_000, staleMs: 0 } },
    };
    const m = memoize(site, 'media:x', '1', spec, net, () => idle);
    await m.latest(1);
    await m.latest(1);
    await c.advance(2000);
    expect(calls).toEqual(['latest1']); // cached; no read-ahead on cellular
    level = 'full';
    await m.latest(2);
    await c.advance(2000);
    expect(calls).toEqual(['latest1', 'latest2', 'latest3']); // page 3 read ahead on Wi-Fi
    expect(await m.latest(3)).toEqual({ items: [3], hasNext: false });
    expect(calls).toHaveLength(3);
    // A tap on a post whose read-ahead job is still waiting (source busy): the tap answers it, one request.
    idle = false;
    const job = m.ahead('screen', 'post', ['p1']);
    expect(pf.waiting()).toBe(1);
    expect(await m.post('p1')).toEqual({ id: 'p1' });
    expect(pf.waiting()).toBe(0);
    expect(await job).toEqual({ id: 'p1' });
    expect(calls.filter((x) => x === 'postp1')).toHaveLength(1);
    expect(pf.stats.claimed).toBe(1);
    // A running job for the same post: the tap joins it (one request).
    idle = true;
    const running = m.ahead('screen', 'post', ['p2']);
    await c.advance(10);
    const tap = m.post('p2');
    expect(await tap).toEqual(await running);
    expect(calls.filter((x) => x === 'postp2')).toHaveLength(1);
    // The background check sees the site itself, never the kept copy.
    await unmemo(m).latest(1);
    expect(calls.filter((x) => x === 'latest1')).toHaveLength(2);
  });
});
