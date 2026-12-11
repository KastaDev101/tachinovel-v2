/**
 * The owner's taps jump each host's queue (src/core/media/rate.ts): a request made while one of his calls runs goes
 * ahead of every queued background request (read-ahead, list lookups); a background request does not start while one
 * of his runs on that host; background calls wait to start while one of his calls runs, and a call of his for the same
 * thing starts a waiting background read at once (src/core/net/memo.ts).
 */
import { describe, expect, it } from 'vitest';
import { RateGroup } from '../src/core/media/rate.ts';
import { memoize, background } from '../src/core/net/memo.ts';
import type { MediaHttpResponse } from '../src/core/media/contract.ts';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A fake site: each URL's answer waits until the test releases it; `started` = start order. */
function site() {
  const started: string[] = [];
  const done: string[] = [];
  const open = new Map<string, () => void>();
  const call = (u: string) => (): Promise<MediaHttpResponse> =>
    new Promise((resolve) => {
      started.push(u);
      open.set(u, () => {
        done.push(u);
        resolve({ status: 200, url: u, headers: {}, text: u });
      });
    });
  const release = async (u: string): Promise<void> => {
    const f = open.get(u);
    if (!f) throw new Error(`${u} has not started`);
    open.delete(u);
    f();
    await tick();
    await tick();
  };
  return { started, done, call, release };
}

function group(max: number): RateGroup {
  const g = new RateGroup(() => Date.now(), undefined);
  g.setHint({ maxConcurrent: max, minGapMs: 0 });
  return g;
}

describe('owner requests jump the queue', () => {
  it("puts the owner's request ahead of queued background ones", async () => {
    const s = site();
    const g = group(1);
    const h = 'https://h.test/';
    void g.fetch(`${h}bg1`, s.call(`${h}bg1`));
    void g.fetch(`${h}bg2`, s.call(`${h}bg2`));
    void g.fetch(`${h}bg3`, s.call(`${h}bg3`));
    await tick();
    expect(s.started).toEqual([`${h}bg1`]);
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const tap = g.owner(async () => {
      const r = await g.fetch(`${h}tap`, s.call(`${h}tap`));
      await hold;
      return r;
    });
    expect(g.userBusy()).toBe(true);
    expect(g.calm()).toBe(false);
    await s.release(`${h}bg1`);
    // The tap goes next, ahead of bg2 and bg3 that were waiting first.
    expect(s.started).toEqual([`${h}bg1`, `${h}tap`]);
    await s.release(`${h}tap`);
    release();
    await tap;
    await tick();
    expect(s.started.slice(2)).toEqual([`${h}bg2`]);
    await s.release(`${h}bg2`);
    expect(s.started.slice(3)).toEqual([`${h}bg3`]);
    await s.release(`${h}bg3`);
    expect(g.calm()).toBe(true);
  });

  it('starts no background request while one of the owner runs on that host, even with a free slot', async () => {
    const s = site();
    const g = group(2);
    const h = 'https://h.test/';
    void g.fetch(`${h}bg1`, s.call(`${h}bg1`));
    void g.fetch(`${h}bg2`, s.call(`${h}bg2`));
    void g.fetch(`${h}bg3`, s.call(`${h}bg3`));
    await tick();
    expect(s.started).toEqual([`${h}bg1`, `${h}bg2`]);
    const tap = g.owner(() => g.fetch(`${h}tap`, s.call(`${h}tap`)));
    await s.release(`${h}bg1`);
    expect(s.started).toEqual([`${h}bg1`, `${h}bg2`, `${h}tap`]);
    await s.release(`${h}bg2`);
    // A slot is free, but the owner's request is still running here: bg3 waits.
    expect(s.started).toHaveLength(3);
    await s.release(`${h}tap`);
    await tap;
    await tick();
    expect(s.started).toEqual([`${h}bg1`, `${h}bg2`, `${h}tap`, `${h}bg3`]);
    await s.release(`${h}bg3`);
  });

  it('lets other hosts of the source run background work while the owner waits on one host', async () => {
    const s = site();
    const g = group(2);
    const a = 'https://a.test/';
    const b = 'https://b.test/';
    void g.fetch(`${b}bg1`, s.call(`${b}bg1`));
    void g.fetch(`${b}bg2`, s.call(`${b}bg2`));
    void g.fetch(`${b}bg3`, s.call(`${b}bg3`));
    const tap = g.owner(() => g.fetch(`${a}tap`, s.call(`${a}tap`)));
    await tick();
    await s.release(`${b}bg1`);
    expect(s.started).toContain(`${b}bg3`);
    await s.release(`${a}tap`);
    await tap;
    await s.release(`${b}bg2`);
    await s.release(`${b}bg3`);
  });
});

describe('background calls wait for the owner', () => {
  it('waits to start while an owner call runs; up() starts it at once as his', async () => {
    const g = group(4);
    let release!: () => void;
    const tap = g.owner(() => new Promise<void>((r) => (release = r)));
    const order: string[] = [];
    const bg = g.background(() => Promise.resolve(void order.push('bg')));
    await tick();
    expect(order).toEqual([]);
    release();
    await tap;
    await bg;
    expect(order).toEqual(['bg']);

    let release2!: () => void;
    const tap2 = g.owner(() => new Promise<void>((r) => (release2 = r)));
    const handle: { up?: () => void } = {};
    const bg2 = g.background(() => Promise.resolve(void order.push(`bg2 owner=${String(g.ownerActive())}`)), handle);
    await tick();
    expect(typeof handle.up).toBe('function');
    handle.up?.();
    await bg2;
    expect(order).toEqual(['bg', 'bg2 owner=true']);
    expect(handle.up).toBeUndefined();
    release2();
    await tap2;
    expect(g.ownerActive()).toBe(false);
  });

  it("memoized adapter: lookups wait while the owner's call runs; his tap on the same post starts the waiting read once", async () => {
    const g = group(4);
    const calls: string[] = [];
    let releaseList!: () => void;
    const adapter = {
      latest: () => (calls.push('latest'), new Promise<{ items: number[] }>((r) => (releaseList = () => r({ items: [1] })))),
      post: (id: string) => (calls.push(`post${id}`), Promise.resolve({ id })),
      resolveVideo: (ref: string) => (calls.push(`video${ref}`), Promise.resolve({ ref, owner: g.ownerActive() })),
    };
    const { ResultCache } = await import('../src/core/net/result-cache.ts');
    const net = { results: new ResultCache({ now: () => Date.now() }) };
    const spec = { latest: { opts: { freshMs: 60_000, staleMs: 0 } }, post: { opts: { freshMs: 60_000, staleMs: 0 } } };
    const m = memoize(adapter, 'media:x', '1', spec, net, () => g.calm(), {
      owner: (f) => g.owner(f),
      background: (f, h) => g.background(f, h),
      wrap: ['resolveVideo'],
    });
    const list = m.latest();
    await tick();
    expect(g.ownerActive()).toBe(true);
    const bg = background(m);
    const lookupA = bg.post('a');
    const lookupB = bg.post('b');
    await tick();
    expect(calls).toEqual(['latest']); // lookups wait for the owner's list
    const tap = m.post('a'); // he taps post a: its waiting lookup starts now, once
    expect(await tap).toEqual({ id: 'a' });
    expect(await lookupA).toEqual({ id: 'a' });
    expect(calls).toEqual(['latest', 'posta']);
    releaseList();
    await list;
    expect(await lookupB).toEqual({ id: 'b' });
    expect(calls).toEqual(['latest', 'posta', 'postb']);
    // Wrapped calls count as the owner's from his view, as background from the lookups' view.
    expect(await m.resolveVideo('r1')).toEqual({ ref: 'r1', owner: true });
    expect(await bg.resolveVideo('r2')).toEqual({ ref: 'r2', owner: false });
  });
});

describe('a tap never waits behind background work on a host that never pushed back', () => {
  const timer = { set: (ms: number, cb: () => void) => setTimeout(cb, ms) as unknown as number, clear: (id: number) => clearTimeout(id) };
  const paced = (max: number, gap: number): RateGroup => {
    const g = new RateGroup(() => Date.now(), timer);
    g.setHint({ maxConcurrent: max, minGapMs: gap });
    return g;
  };
  const quick = (log: [string, number][], name: string, t0: number, status = 200) => (): Promise<MediaHttpResponse> => {
    log.push([name, Date.now() - t0]);
    return new Promise((r) => setTimeout(() => r({ status, url: name, headers: status === 429 ? { 'retry-after': '0.05' } : {}, text: name }), 5));
  };
  const at = (log: [string, number][], name: string): number => log.find((x) => x[0] === name)?.[1] ?? Number.NaN;

  it('starts at once right after a background start (no gap wait); background pays the start back', async () => {
    const g = paced(2, 300);
    const h = 'https://h.test/';
    const log: [string, number][] = [];
    const t0 = Date.now();
    const bg1 = g.fetch(`${h}bg1`, quick(log, 'bg1', t0));
    await tick();
    await g.owner(() => g.fetch(`${h}tap`, quick(log, 'tap', t0)));
    await Promise.all([bg1, g.fetch(`${h}bg2`, quick(log, 'bg2', t0))]);
    expect(at(log, 'tap') - at(log, 'bg1')).toBeLessThan(60);
    // The host's pace holds over time: the next background start waits two gaps (its own and the one he took).
    expect(at(log, 'bg2') - at(log, 'tap')).toBeGreaterThanOrEqual(550);
  });

  it('background alone keeps the gap between starts', async () => {
    const g = paced(2, 200);
    const h = 'https://h.test/';
    const log: [string, number][] = [];
    const t0 = Date.now();
    await Promise.all(['a', 'b', 'c'].map((n) => g.fetch(`${h}${n}`, quick(log, n, t0))));
    expect(at(log, 'b') - at(log, 'a')).toBeGreaterThanOrEqual(190);
    expect(at(log, 'c') - at(log, 'b')).toBeGreaterThanOrEqual(190);
  });

  it('takes one slot past the allowance while background requests hold it (never two)', async () => {
    const s = site();
    const g = group(2);
    const h = 'https://h.test/';
    void g.fetch(`${h}bg1`, s.call(`${h}bg1`));
    void g.fetch(`${h}bg2`, s.call(`${h}bg2`));
    await tick();
    const tap = g.owner(() => Promise.all([g.fetch(`${h}tap1`, s.call(`${h}tap1`)), g.fetch(`${h}tap2`, s.call(`${h}tap2`))]));
    await tick();
    expect(s.started).toEqual([`${h}bg1`, `${h}bg2`, `${h}tap1`]);
    await s.release(`${h}bg1`);
    expect(s.started).toContain(`${h}tap2`);
    await s.release(`${h}tap1`);
    await s.release(`${h}tap2`);
    await tap;
    await s.release(`${h}bg2`);
    expect(g.stats().peak).toBe(3);
  });

  it('a host that pushed back keeps strict spacing and its allowance for the owner too (the floor is the site)', async () => {
    const g = paced(2, 100);
    const h = 'https://h.test/';
    const log: [string, number][] = [];
    let n = 0;
    const t0 = Date.now();
    // One 429 (Retry-After 0.05 s): the host learns a gap and its allowance halves.
    await g.fetch(`${h}x`, () => (n++ === 0 ? quick(log, 'x429', t0, 429)() : quick(log, 'x', t0)()));
    const bg = g.fetch(`${h}bg`, quick(log, 'bg', t0));
    while (!log.some((x) => x[0] === 'bg')) await new Promise((r) => setTimeout(r, 20));
    const tap = g.owner(() => g.fetch(`${h}tap`, quick(log, 'tap', t0)));
    await Promise.all([bg, tap]);
    expect(at(log, 'tap') - at(log, 'bg')).toBeGreaterThanOrEqual(1000);
  }, 10_000);
});
