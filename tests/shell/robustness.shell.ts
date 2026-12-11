/**
 * Robustness and performance in the built UI (PC shell, personal flavor, hidden WebKit; QA track 4,
 * docs/qa/2026-12-11/ROBUSTNESS.md). Fake data only.
 *  - a 500-series Manhwa library (real core, files seeded): first paint and scroll frame timing;
 *  - the Manhwa reader opened and closed 50 times (demo sources): DOM nodes, live timers, intervals, window/document
 *    listeners and animation-frame loops must not grow;
 *  - idle cost: core calls and animation frames while the app sits on each section (battery).
 * Numbers print to the log (PC timings with JIT; the phone is slower).
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let www: string;

/** Counters set before the page's own scripts: live timeouts / intervals, window+document listeners, rAF calls, core calls. */
const COUNTERS = `(() => {
  const w = window;
  const T = { timeouts: new Set(), intervals: new Set(), listeners: 0, raf: 0, calls: {} };
  w.__qa = T;
  const st = w.setTimeout.bind(w), ct = w.clearTimeout.bind(w), si = w.setInterval.bind(w), ci = w.clearInterval.bind(w), raf = w.requestAnimationFrame.bind(w);
  w.setTimeout = function (fn, ms, ...a) { const id = st(function () { T.timeouts.delete(id); if (typeof fn === 'function') fn(...a); }, ms); T.timeouts.add(id); return id; };
  w.clearTimeout = function (id) { T.timeouts.delete(id); return ct(id); };
  w.setInterval = function (fn, ms, ...a) { const id = si(fn, ms, ...a); T.intervals.add(id); return id; };
  w.clearInterval = function (id) { T.intervals.delete(id); return ci(id); };
  w.requestAnimationFrame = function (fn) { T.raf++; return raf(fn); };
  for (const tgt of [w, document]) {
    const add = tgt.addEventListener, rem = tgt.removeEventListener;
    tgt.addEventListener = function (t, f, o) { T.listeners++; return add.call(this, t, f, o); };
    tgt.removeEventListener = function (t, f, o) { T.listeners--; return rem.call(this, t, f, o); };
  }
  const bridge = w.webkit.messageHandlers.bridge, post = bridge.postMessage;
  bridge.postMessage = function (m) {
    try { if (m.pluginId === 'Core' && m.methodName === 'call') { const k = JSON.parse(m.options.json).method; T.calls[k] = (T.calls[k] || 0) + 1; } } catch (e) {}
    return post.call(this, m);
  };
})();`;

interface Counters {
  timeouts: number;
  intervals: number;
  listeners: number;
  raf: number;
  nodes: number;
  calls: Record<string, number>;
}

const counters = (shell: PcShell): Promise<Counters> =>
  shell.page.evaluate(() => {
    const t = (window as unknown as { __qa: { timeouts: Set<number>; intervals: Set<number>; listeners: number; raf: number; calls: Record<string, number> } }).__qa;
    return { timeouts: t.timeouts.size, intervals: t.intervals.size, listeners: t.listeners, raf: t.raf, nodes: document.getElementsByTagName('*').length, calls: { ...t.calls } };
  });

async function openManhwa(shell: PcShell): Promise<void> {
  await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
  const skip = shell.page.getByTestId('onboarding-skip');
  if (await skip.isVisible().catch(() => false)) await skip.click();
  await shell.page.getByTestId('section-switcher').click();
  await shell.page.getByTestId('section-manhwa').click();
}

const pane = (shell: PcShell, tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const top = (shell: PcShell) => shell.page.locator('.nav-root > .layer').last();

beforeAll(async () => {
  www = path.join(root, '.cache', 'shell-www-robustness');
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
});

describe('a 500-series Manhwa library (real core)', () => {
  let shell: PcShell;
  let dataDir: string;
  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-shell-scale-'));
    const synced = path.join(dataDir, 'icloud', 'TachiNovel', 'manga');
    mkdirSync(synced, { recursive: true });
    const cats = Array.from({ length: 50 }, (_, i) => `Cat ${i}`);
    const entries: Record<string, unknown> = {};
    for (let i = 0; i < 500; i++) entries[`qa.manga\u0001s${i}`] = { sourceId: 'qa.manga', key: `s${i}`, title: `Series ${i}`, categories: [], addedAt: i, lastReadAt: i * 1000, chapterCount: 300, unread: i % 7 };
    writeFileSync(path.join(synced, 'library.json'), JSON.stringify({ schemaVersion: 1, categories: cats, entries }));
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [], dataDir }, initScript: COUNTERS, initStorage: { 'tachinovel.v2.readerTips': '1' } });
  });
  afterAll(async () => {
    await shell?.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('first paint and scroll: every tile reachable, frames measured', async () => {
    const t0 = Date.now();
    await openManhwa(shell);
    const grid = pane(shell, 'library').locator('[data-testid="manga-library-grid"]');
    await expect.poll(() => grid.locator('.grid-hit').count(), { timeout: 15_000 }).toBeGreaterThan(0);
    const firstTile = Date.now() - t0;
    const tiles = await grid.locator('.grid-hit').count();
    // Scroll the library's own scroller top to bottom in steps, one per frame, timing the frames (second pass: the first
    // one warms up layout and the JIT, which otherwise dominate on a busy PC).
    const pass = () => shell.page.evaluate(async () => {
      const g = document.querySelector('.section-pane.is-active .tab-pane.is-active [data-testid="manga-library-grid"]');
      let sc: Element | null = g;
      while (sc && !(sc.scrollHeight > sc.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      if (!sc) return { deltas: [] as number[], height: 0 };
      const deltas: number[] = [];
      let last = performance.now();
      for (let y = 0; y <= sc.scrollHeight; y += 400) {
        sc.scrollTop = y;
        await new Promise((r) => requestAnimationFrame(r));
        const now = performance.now();
        deltas.push(now - last);
        last = now;
      }
      sc.scrollTop = 0;
      return { deltas, height: sc.scrollHeight };
    });
    await pass();
    const frames = await pass();
    const sorted = [...frames.deltas].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const over50 = frames.deltas.filter((d) => d > 50).length;
    const tilesAfter = await grid.locator('.grid-hit').count();
    console.log(`library 500: first tile ${firstTile} ms after the section tap; ${tiles} tiles in the DOM at first, ${tilesAfter} after scrolling; scroll height ${frames.height}px; ${frames.deltas.length} frames, p95 ${p95.toFixed(1)} ms, ${over50} over 50 ms`);
    expect(tilesAfter).toBeGreaterThan(0);
    // The grid is windowed (src/ui/manga/windowed-grid.tsx): the far end mounts once scrolled to, and the first tile
    // is back after scrolling home.
    const scrollTo = (end: boolean) => shell.page.evaluate((toEnd) => {
      let sc: Element | null = document.querySelector('.section-pane.is-active .tab-pane.is-active [data-testid="manga-library-grid"]');
      while (sc && !(sc.scrollHeight > sc.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      if (sc) sc.scrollTop = toEnd ? sc.scrollHeight : 0;
    }, end);
    await scrollTo(true);
    await expect.poll(() => grid.getByRole('button', { name: 'Series 0', exact: true }).count(), { timeout: 5000 }).toBe(1);
    await scrollTo(false);
    await expect.poll(() => grid.getByRole('button', { name: 'Series 499', exact: true }).count(), { timeout: 5000 }).toBe(1);
    expect(firstTile).toBeLessThan(10_000);
    // Headless WebKit's frame clock is ~33-40 ms and swings with PC load (24 of 97 frames over 50 ms on a busy run, 1-4
    // on a quiet one), so only a stuck frame fails here; the numbers above are the measurement.
    expect(p95).toBeLessThan(250);
  });

  it('idle on the library for 15 s: no polling of the core, no animation loop', async () => {
    await shell.page.waitForTimeout(2000);
    const a = await counters(shell);
    await shell.page.waitForTimeout(15_000);
    const b = await counters(shell);
    const calls: Record<string, number> = {};
    for (const [k, v] of Object.entries(b.calls)) if (v - (a.calls[k] ?? 0) > 0) calls[k] = v - (a.calls[k] ?? 0);
    console.log(`idle 15 s on Manhwa › Library: core calls ${JSON.stringify(calls)}, animation frames ${b.raf - a.raf}, intervals live ${b.intervals}, timeouts live ${b.timeouts}`);
    expect(Object.values(calls).reduce((s, v) => s + v, 0)).toBeLessThanOrEqual(3);
    expect(b.raf - a.raf).toBeLessThan(60);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});

describe('the Manhwa reader opened and closed 50 times (demo sources)', () => {
  let shell: PcShell;
  beforeAll(async () => {
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initScript: COUNTERS, initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' } });
    await openManhwa(shell);
    const lib = pane(shell, 'library');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    await lib.getByTestId('manga-category-reading').click();
    await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"]').click();
    await top(shell).getByTestId('screen-manga-series').waitFor({ timeout: 5000 });
    await top(shell).getByTestId('manga-resume').waitFor({ timeout: 5000 });
  });
  afterAll(async () => {
    await shell?.close();
  });

  it('nodes, timers, intervals, listeners and animation loops stay flat', { timeout: 400_000 }, async () => {
    const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
    const base = await layers();
    const cycle = async (): Promise<void> => {
      await top(shell).getByTestId('manga-resume').click();
      const r = top(shell).getByTestId('screen-manga-reader');
      await r.waitFor({ timeout: 5000 });
      await expect.poll(() => r.locator('img.mg-page').count(), { timeout: 5000 }).toBeGreaterThan(0);
      const b = top(shell).locator('[data-testid="manga-reader-back"]').first();
      if (!(await b.isVisible().catch(() => false))) await r.click({ position: { x: 220, y: 480 } });
      await b.click();
      await expect.poll(layers, { timeout: 5000 }).toBe(base);
    };
    const settle = async (): Promise<Counters> => {
      await shell.page.waitForTimeout(1500);
      return counters(shell);
    };
    await cycle();
    const after1 = await settle();
    for (let i = 0; i < 9; i++) await cycle();
    const after10 = await settle();
    for (let i = 0; i < 40; i++) await cycle();
    const after50 = await settle();
    const rafA = (await counters(shell)).raf;
    await shell.page.waitForTimeout(3000);
    const rafIdle = (await counters(shell)).raf - rafA;
    const row = (c: Counters): string => `nodes ${c.nodes}, timeouts ${c.timeouts}, intervals ${c.intervals}, listeners ${c.listeners}`;
    console.log(`reader open/close: after 1: ${row(after1)}\n  after 10: ${row(after10)}\n  after 50: ${row(after50)}\n  animation frames in 3 s idle after: ${rafIdle}`);
    expect(after50.nodes - after10.nodes).toBeLessThan(200);
    expect(after50.intervals - after1.intervals).toBeLessThanOrEqual(1);
    expect(after50.listeners - after10.listeners).toBeLessThanOrEqual(5);
    expect(after50.timeouts - after10.timeouts).toBeLessThanOrEqual(5);
    expect(rafIdle).toBeLessThan(30);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
