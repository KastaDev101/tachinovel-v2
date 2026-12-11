/**
 * The chapter / episode count filter's pure parts (src/ui/discover/count-filter.ts, count-range.ts) and its count
 * cache and background counter (count-cache.ts): ranges typed or picked, matching (never a wrong pass), labels, and
 * the store's time limits, cap, failures and shared in-flight counting.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countChapters, countLabel, countPasses, normalizeRange, rangeLabel, sameRange } from '../src/ui/discover/count-filter.ts';
import { COUNT_PRESETS, formOf, parseCountRange, rangeFromForm } from '../src/ui/discover/count-range.ts';
import { COUNT_AHEAD, COUNT_TTL_MS, createCounter, createCountStore, FRESH_FOR_MAX_MS, type CountJob } from '../src/ui/discover/count-cache.ts';
import { createFanout } from '../src/ui/discover/fanout.ts';

describe('count ranges', () => {
  it('reads the ways people type a range', () => {
    expect(parseCountRange('100+')).toEqual({ min: 100 });
    expect(parseCountRange('167')).toEqual({ min: 167 });
    expect(parseCountRange('167+ chapters')).toEqual({ min: 167 });
    expect(parseCountRange('at least 100')).toEqual({ min: 100 });
    expect(parseCountRange('≥ 100')).toEqual({ min: 100 });
    expect(parseCountRange('more than 99')).toEqual({ min: 100 });
    expect(parseCountRange('100-200')).toEqual({ min: 100, max: 200 });
    expect(parseCountRange('100 – 200 ch')).toEqual({ min: 100, max: 200 });
    expect(parseCountRange('100 to 200')).toEqual({ min: 100, max: 200 });
    expect(parseCountRange('200-100')).toEqual({ min: 100, max: 200 });
    expect(parseCountRange('1,000+')).toEqual({ min: 1000 });
    // "less than 99" means 98 or fewer.
    expect(parseCountRange('less than 99')).toEqual({ max: 98 });
    expect(parseCountRange('<99')).toEqual({ max: 98 });
    expect(parseCountRange('under 99 eps')).toEqual({ max: 98 });
    expect(parseCountRange('at most 98')).toEqual({ max: 98 });
    expect(parseCountRange('98 or fewer')).toEqual({ max: 98 });
    expect(parseCountRange('≤98')).toEqual({ max: 98 });
    for (const bad of ['', 'lots', 'less than 0', '-5', '1.5+', 'abc 100']) expect(parseCountRange(bad)).toBeNull();
  });

  it('normalizes: whole numbers, 0 as no minimum, swapped ends, empty is none', () => {
    expect(normalizeRange({ min: 0 })).toBeNull();
    expect(normalizeRange({ min: 0, max: 50 })).toEqual({ max: 50 });
    expect(normalizeRange({ min: 12.7 })).toEqual({ min: 12 });
    expect(normalizeRange({ min: 300, max: 100 })).toEqual({ min: 100, max: 300 });
    expect(normalizeRange({})).toBeNull();
    expect(normalizeRange(null)).toBeNull();
    expect(normalizeRange({ min: Number.NaN })).toBeNull();
  });

  it('the keypad form both ways', () => {
    expect(rangeFromForm('atLeast', '167')).toEqual({ min: 167 });
    expect(rangeFromForm('lessThan', '99')).toEqual({ max: 98 });
    expect(rangeFromForm('lessThan', '0')).toBeNull();
    expect(rangeFromForm('between', '100', '')).toBeNull();
    expect(rangeFromForm('between', '100', '200')).toEqual({ min: 100, max: 200 });
    expect(rangeFromForm('atLeast', '')).toBeNull();
    expect(rangeFromForm('atLeast', '1e3')).toBeNull();
    for (const r of [{ min: 167 }, { max: 98 }, { min: 100, max: 200 }]) {
      const f = formOf(r);
      expect(rangeFromForm(f.mode, f.a, f.b)).toEqual(r);
    }
    expect(formOf(null)).toEqual({ mode: 'atLeast', a: '', b: '' });
    expect(COUNT_PRESETS.map((p) => p.min)).toEqual([50, 100, 200, 500]);
  });

  it('matching: unknown is undecided, never a pass; ends included', () => {
    expect(countPasses({ min: 100 }, undefined)).toBeUndefined();
    expect(countPasses({ min: 100 }, 100)).toBe(true);
    expect(countPasses({ min: 100 }, 99)).toBe(false);
    expect(countPasses({ max: 98 }, 98)).toBe(true);
    expect(countPasses({ max: 98 }, 99)).toBe(false);
    expect(countPasses({ min: 100, max: 200 }, 200)).toBe(true);
    expect(countPasses({ min: 100, max: 200 }, 201)).toBe(false);
    expect(countPasses(null, undefined)).toBe(true);
    expect(sameRange({ min: 100 }, { min: 100 })).toBe(true);
    expect(sameRange({ min: 100 }, { min: 100, max: 200 })).toBe(false);
  });

  it('labels, short and spoken', () => {
    expect(rangeLabel({ min: 100 }, 'ch')).toBe('100+ ch');
    expect(rangeLabel({ min: 100, max: 200 }, 'ch')).toBe('100–200 ch');
    expect(rangeLabel({ max: 98 }, 'ep')).toBe('≤ 98 ep');
    expect(rangeLabel({ min: 100 }, 'ch', true)).toBe('100 or more chapters');
    expect(rangeLabel({ min: 100, max: 200 }, 'ep', true)).toBe('100 to 200 episodes');
    expect(rangeLabel({ max: 98 }, 'ch', true)).toBe('98 or fewer chapters');
    expect(countLabel(167, 'ch')).toBe('167 ch');
  });

  it('a chapter list counts distinct numbers plus unnumbered extras', () => {
    expect(countChapters([{ number: 1 }, { number: 2 }, { number: 2 }, { number: 2.5 }, {}, { number: Number.NaN }])).toBe(5);
    expect(countChapters([])).toBe(0);
  });
});

describe('count store', () => {
  let t = 1_000_000_000_000;
  const now = (): number => t;
  const mem = (): { data: Map<string, string>; getItem(k: string): string | null; setItem(k: string, v: string): void } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps counts for its time limit; a "fewer than" filter only trusts fresh ones', () => {
    const s = createCountStore('k', { now, storage: mem() });
    s.put('a:1', 167);
    expect(s.get('a:1')).toBe(167);
    t += FRESH_FOR_MAX_MS + 60_000;
    expect(s.get('a:1')).toBe(167);
    expect(s.get('a:1', FRESH_FOR_MAX_MS)).toBeUndefined();
    t += COUNT_TTL_MS;
    expect(s.get('a:1')).toBeUndefined();
  });

  it('persists (small), reloads, and drops the oldest past its cap', () => {
    const storage = mem();
    const s = createCountStore('k', { now, storage, cap: 3 });
    for (const [i, id] of ['a:1', 'a:2', 'a:3', 'a:4'].entries()) s.put(id, 10 + i);
    vi.advanceTimersByTime(2000);
    const raw = JSON.parse(storage.data.get('k') ?? '{}') as { v: number; e: Record<string, [number, number]> };
    expect(raw.v).toBe(1);
    expect(Object.keys(raw.e)).toEqual(['a:2', 'a:3', 'a:4']);
    const again = createCountStore('k', { now, storage });
    expect(again.get('a:4')).toBe(13);
    expect(again.get('a:1')).toBeUndefined();
    // Unreadable storage starts empty.
    storage.data.set('k', '{oops');
    expect(createCountStore('k', { now, storage }).get('a:4')).toBeUndefined();
  });

  it('bad counts are ignored; a failure is remembered for a while, a count clears it', () => {
    const s = createCountStore('k', { now, storage: null });
    s.put('a:1', -1);
    s.put('a:2', Number.NaN);
    expect(s.get('a:1')).toBeUndefined();
    expect(s.get('a:2')).toBeUndefined();
    s.fail('a:3');
    expect(s.failed('a:3')).toBe(true);
    t += 11 * 60_000;
    expect(s.failed('a:3')).toBe(false);
    s.fail('a:3');
    s.put('a:3', 5);
    expect(s.failed('a:3')).toBe(false);
  });

  it('counts change the version (batched), so tiles re-read', () => {
    const s = createCountStore('k', { now, storage: null });
    const v = s.version.value;
    s.put('a:1', 1);
    s.put('a:2', 2);
    vi.advanceTimersByTime(200);
    expect(s.version.value).toBe(v + 1);
  });
});

describe('background counter', () => {
  const job = (id: string, run: () => Promise<number | null>, sourceId = 'src'): CountJob => ({ id, sourceId, run });
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  };

  it('counts what is unknown, stores it, and marks failures', async () => {
    const s = createCountStore('k', { storage: null });
    s.put('a:known', 9);
    const c = createCounter(s);
    const known = vi.fn(() => Promise.resolve(1));
    c.want([job('a:known', known), job('a:1', () => Promise.resolve(120)), job('a:2', () => Promise.resolve(null)), job('a:3', () => Promise.reject(new Error('down')))]);
    await settle();
    await new Promise((r) => setTimeout(r, 20));
    expect(known).not.toHaveBeenCalled();
    expect(s.get('a:1')).toBe(120);
    expect(s.failed('a:2')).toBe(true);
    expect(s.failed('a:3')).toBe(true);
  });

  it('one request per series across screens; at most COUNT_AHEAD waiting per screen', async () => {
    const s = createCountStore('k', { storage: null });
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const run = vi.fn(async () => (await gate, 50));
    const one = createCounter(s);
    const two = createCounter(s);
    one.want([job('a:1', run)]);
    two.want([job('a:1', run)]);
    expect(two.busy('a:1')).toBe(true);
    const many = createCounter(s, undefined, () => createFanout(100, 100));
    many.want(Array.from({ length: COUNT_AHEAD + 10 }, (_, i) => job(`b:${i}`, run, `s${i}`)));
    expect(many.busy(`b:${COUNT_AHEAD - 1}`)).toBe(true);
    expect(many.busy(`b:${COUNT_AHEAD}`)).toBe(false);
    release();
    await new Promise((r) => setTimeout(r, 20));
    // 'a:1' once for both screens, plus COUNT_AHEAD of the many.
    expect(run).toHaveBeenCalledTimes(1 + COUNT_AHEAD);
    expect(s.get('a:1')).toBe(50);
  });

  it('a screen that closes drops what has not started, without marking it failed', async () => {
    const s = createCountStore('k', { storage: null });
    const c = createCounter(s, undefined, () => createFanout(1, 1));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    c.want([job('a:1', async () => (await gate, 3)), job('a:2', () => Promise.resolve(4))]);
    c.stop();
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(s.failed('a:2')).toBe(false);
    expect(s.get('a:2')).toBeUndefined();
  });
});
