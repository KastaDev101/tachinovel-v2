/**
 * Browse's merged homes don't flood the core or the hidden browser (audit 2026-12-10 M5):
 * - src/ui/discover/fanout.ts: a few requests at once, per source and in all; the rest wait in order; stop drops them;
 *   the home asks the most used sources only;
 * - src/core/render-queue.ts: page renders one at a time, 'user' before 'background', stale ones dropped, a bounded
 *   background lane;
 * - the manga service marks a source's renders 'background' only while Browse's merged home is all it runs.
 */
import { describe, expect, it } from 'vitest';
import { createFanout, homeSources } from '../src/ui/discover/fanout.ts';
import { createRenderQueue, type RenderPriority } from '../src/core/render-queue.ts';

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deferred<T>(): { promise: Promise<T>; resolve(v: T): void; reject(e: unknown): void } {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

describe('home fan-out', () => {
  it('runs at most `total` at once and `perSource` per source, in the order asked', async () => {
    const fan = createFanout(3, 1);
    const started: string[] = [];
    const gates = new Map<string, ReturnType<typeof deferred<string>>>();
    const ask = (src: string, n: number): Promise<string> =>
      fan.run(src, () => {
        const id = `${src}${n}`;
        started.push(id);
        const g = deferred<string>();
        gates.set(id, g);
        return g.promise;
      });
    const all = [ask('a', 1), ask('a', 2), ask('b', 1), ask('c', 1), ask('d', 1)];
    await tick();
    expect(started).toEqual(['a1', 'b1', 'c1']); // a2 waits for a1 (1 per source); d1 for a free slot
    gates.get('a1')?.resolve('x');
    await tick();
    expect(started).toEqual(['a1', 'b1', 'c1', 'a2']);
    gates.get('b1')?.resolve('x');
    await tick();
    expect(started).toEqual(['a1', 'b1', 'c1', 'a2', 'd1']);
    for (const id of ['c1', 'a2', 'd1']) gates.get(id)?.resolve('x');
    await expect(Promise.all(all)).resolves.toHaveLength(5);
  });

  it('stop drops what hasn’t started; a failure frees its slot', async () => {
    const fan = createFanout(1, 1);
    const g = deferred<number>();
    const first = fan.run('a', () => g.promise);
    const second = fan.run('b', () => Promise.resolve(2));
    fan.stop();
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' });
    g.reject(new Error('boom'));
    await expect(first).rejects.toThrow('boom');
    await expect(fan.run('c', () => Promise.resolve(3))).rejects.toMatchObject({ code: 'CANCELLED' });
    const fresh = createFanout(1, 1);
    await expect(fresh.run('a', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await expect(fresh.run('a', () => Promise.resolve(4))).resolves.toBe(4);
  });

  it('asks the most used sources first, at most 12', () => {
    const sources = Array.from({ length: 20 }, (_, i) => ({ id: `s${i}` }));
    const picked = homeSources(sources, ['s15', 's15', 's9', 's3', 's15']);
    expect(picked).toHaveLength(12);
    expect(picked.slice(0, 4).map((s) => s.id)).toEqual(['s15', 's3', 's9', 's0']);
    expect(homeSources(sources.slice(0, 3), [])).toEqual(sources.slice(0, 3));
  });
});

describe('render queue', () => {
  type Opts = { waitFor: string; priority?: RenderPriority };

  it('one at a time; user renders go before waiting background ones; priority is not passed on', async () => {
    const order: string[] = [];
    const seen: unknown[] = [];
    const gates: ReturnType<typeof deferred<string>>[] = [];
    const q = createRenderQueue<Opts, string>(
      (url, opts) => {
        order.push(url);
        seen.push(opts);
        const g = deferred<string>();
        gates.push(g);
        return g.promise;
      },
      { now: () => 0 },
    );
    const b1 = q('bg1', { waitFor: 'x', priority: 'background' });
    const b2 = q('bg2', { waitFor: 'x', priority: 'background' });
    const u1 = q('reader', { waitFor: 'x' });
    await tick();
    expect(order).toEqual(['bg1']);
    gates[0]?.resolve('a');
    await tick();
    expect(order).toEqual(['bg1', 'reader']); // jumps the waiting background render
    gates[1]?.resolve('b');
    await tick();
    gates[2]?.resolve('c');
    await expect(Promise.all([b1, b2, u1])).resolves.toEqual(['a', 'c', 'b']);
    expect(seen[0]).toEqual({ waitFor: 'x' });
  });

  it('a render that waited over a minute is dropped (TIMEOUT); the background lane is bounded (BUSY)', async () => {
    let now = 0;
    const g = deferred<string>();
    let calls = 0;
    const q = createRenderQueue<Opts, string>(
      () => {
        calls++;
        return calls === 1 ? g.promise : Promise.resolve('late');
      },
      { now: () => now, maxBackground: 2 },
    );
    const first = q('a', { waitFor: 'x' });
    const stale = q('b', { waitFor: 'x', priority: 'background' });
    const kept = q('c', { waitFor: 'x', priority: 'background' });
    await expect(q('d', { waitFor: 'x', priority: 'background' })).rejects.toMatchObject({ code: 'BUSY' });
    now = 61_000;
    const fresh = q('e', { waitFor: 'x' });
    g.resolve('first');
    await expect(first).resolves.toBe('first');
    await expect(stale).rejects.toMatchObject({ code: 'TIMEOUT', retryable: true });
    await expect(kept).rejects.toMatchObject({ code: 'TIMEOUT' });
    await expect(fresh).resolves.toBe('late');
  });
});

describe('manga service: render priority', () => {
  it('background only while the source runs nothing but Browse’s merged home', async () => {
    const { MangaService } = await import('../src/core/manga/service.ts');
    const svc = Object.create(MangaService.prototype) as InstanceType<typeof MangaService>;
    Object.assign(svc, { inFlight: new Map() });
    expect(svc.renderPriority('s')).toBe('user');
    const bg = deferred<void>();
    const home = svc.tracked('s', 'background', () => bg.promise);
    expect(svc.renderPriority('s')).toBe('background');
    const user = deferred<void>();
    const reader = svc.tracked('s', 'user', () => user.promise);
    expect(svc.renderPriority('s')).toBe('user');
    user.resolve();
    await reader;
    expect(svc.renderPriority('s')).toBe('background');
    bg.resolve();
    await home;
    expect(svc.renderPriority('s')).toBe('user');
  });
});
