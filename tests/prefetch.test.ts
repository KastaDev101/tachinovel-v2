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
