/**
 * Manhwa webtoon reader: the reading position never jumps (PC shell, WebKit, iPhone touch emulation, Demo Sources:
 * pages generated in the test, no site is contacted).
 *
 * The owner's bug (2026-12-14): "sometimes I finish a chapter, and as I'm scrolling it loads back to the start of the
 * chapter". Pages here are like most real sources: no width/height given, every image slow to arrive (150-1550 ms,
 * served by a Playwright route on the shell's own host, so they load late while flinging past them), some next
 * chapters slow to list. The strip is driven frame by frame: flings (finger drag, then momentum with no finger), slow
 * drags and pauses (when the reader drops its oldest chapter and gives late pages their height), through 5 chapter
 * boundaries; then the reader's own auto-scroll through more.
 *
 * Jump = the content under the reading line (a third down the screen, the reader's own line) moved by anything other
 * than the test's own scroll: every frame the element under the line is noted with its screen position, and on the
 * next frame it must sit exactly where the test's scroll put it (2 px slack). Auto-scroll: it must only ever move
 * forward, by at most one frame's step at the set speed (3 px slack). This test's frame callback and auto-scroll's run
 * in the same frame in a fixed order; when the test's runs first, the step it sees is auto-scroll's step of the frame
 * before (that frame's length), so the bound takes the longer of the two frames (frame lengths here vary 30-60 ms:
 * comparing with this frame's length alone flagged a correct 23 px step after a 57 ms frame as a jump).
 * Trace: .cache/shell-shots/sections/manga-jump-trace.json (per frame: ms, scrollTop, element under the line, chapters
 * mounted; and every jump with what changed in that frame).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const reader = () => top().getByTestId('screen-manga-reader');
const bars = (): Promise<boolean> => reader().evaluate((e) => e.classList.contains('bars-visible'));

/** A tap in the middle toggles the bars (the screen's push may still be settling: tap again until it took). */
async function setBars(on: boolean): Promise<void> {
  const vp = shell.page.viewportSize() ?? { width: 393, height: 852 };
  for (let i = 0; i < 5 && (await bars()) !== on; i++) {
    await shell.page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height / 2));
    await expect.poll(bars, { timeout: 1500 }).toBe(on).catch(() => undefined);
  }
  expect(await bars()).toBe(on);
}

/** Page sizes and load times, the same numbers in the page (pages) and in Node (the image route). */
const HASH = `function h(s){var x=2166136261;for(var i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,16777619);}return x>>>0;}`;

// Series s0 (opened at chapter 7, page 3) and s1: no sizes given, slow images, chapters 9 and 11 slow to list;
// from chapter 12 on (the auto-scroll run) short chapters with very late images.
const INIT = `(function(){${HASH}
  window.__TN_PERF__ = {
    demoDelay: function (method, ms) { return ms; },
    mangaPages: function (sourceId, key, n) {
      if (sourceId !== 'demo-webtoon' || key !== 's0') return undefined;
      var short = n >= 12;
      var count = short ? 3 : 6;
      var pages = [];
      for (var i = 0; i < count; i++) {
        var k = h('c' + n + 'p' + i);
        var hgt = short ? 900 + (k % 700) : 1800 + (k % 2600);
        // Most pages arrive in 0.15-1.5 s, every third one from a very slow host (2.5-6.5 s): flung past before it loads.
        var ms = short ? 400 + (k % 11000) : i % 3 === 2 ? 2500 + (k % 4000) : 150 + (k % 1400);
        // "local": the page's own address, not the phone's image relay (which the PC shell doesn't have).
        pages.push({ index: i, url: location.origin + '/slowimg/c' + n + '/' + i + '?h=' + hgt + '&ms=' + ms, local: { id: 'jump', name: 'c' + n + '-' + i } });
      }
      if (n === 9 || n === 11) return new Promise(function (r) { setTimeout(function () { r(pages); }, 1200); });
      return pages;
    },
  };
})();`;

const svg = (h: number, label: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${h}" viewBox="0 0 800 ${h}"><rect width="800" height="${h}" fill="#7a8ab8"/><rect x="40" y="40" width="720" height="${h - 80}" fill="#c9d2ea"/><text x="400" y="200" text-anchor="middle" font-size="64" fill="#223">${label}</text></svg>`;

interface Jump {
  frame: number;
  ms: number;
  id: string;
  drift: number;
  scrollTop: number;
  nowUnder: string;
  sections: string;
  sectionsBefore: string;
  unsizedAboveBefore: number;
  unsizedAboveNow: number;
}
interface Run {
  jumps: Jump[];
  frames: number;
  trace: (string | number)[][];
  chapters: string[];
  dropped: boolean;
  prevButtonAfterDrop: boolean;
  /** Frames with a page of unknown size still waiting above the reading line (it loaded or arrives late). */
  lateAbove: number;
}

/**
 * Drives the strip in the page, frame by frame (Playwright round trips never count), and checks every frame.
 * `plan`: 'manual' = flings / slow drags / pauses until the line is in chapter `until`; 'auto' = only watch while the
 * reader's auto-scroll runs, for `ms`.
 */
function drive(plan: { kind: 'manual'; until: number; maxMs: number } | { kind: 'auto'; ms: number; speed: number }): Promise<Run> {
  return reader()
    .getByTestId('manga-webtoon')
    .evaluate(async (first, plan) => {
      const screen = first.closest<HTMLElement>('[data-testid="screen-manga-reader"]') as HTMLElement;
      const sc = (): HTMLElement => screen.querySelector<HTMLElement>('[data-testid="manga-webtoon"]') ?? (first as HTMLElement);
      const idOf = (el: Element): string => {
        const sec = el.closest<HTMLElement>('section[data-section]')?.dataset['section'] ?? '?';
        const pg = (el as HTMLElement).dataset['page'];
        return `${sec}:${pg ?? (el.tagName === 'BUTTON' ? 'prev' : 'end')}`;
      };
      const kids = (s: HTMLElement): HTMLElement[] => [...s.querySelectorAll<HTMLElement>('section[data-section] > *')];
      const lineY = (s: HTMLElement): number => s.getBoundingClientRect().top + s.clientHeight / 3;
      const under = (s: HTMLElement): { id: string; y: number } | null => {
        const line = lineY(s);
        for (const el of kids(s)) {
          const r = el.getBoundingClientRect();
          if (r.top <= line && r.bottom > line) return { id: idOf(el), y: r.top };
        }
        return null;
      };
      const find = (s: HTMLElement, id: string): HTMLElement | null => kids(s).find((el) => idOf(el) === id) ?? null;
      const sections = (s: HTMLElement): string => [...s.querySelectorAll<HTMLElement>('section[data-section]')].map((x) => x.dataset['section']).join(',');
      const unsizedAbove = (s: HTMLElement): number => {
        const line = lineY(s);
        return [...s.querySelectorAll('.is-unsized')].filter((el) => el.getBoundingClientRect().bottom <= line).length;
      };
      const finger = (type: 'touchstart' | 'touchend'): void => {
        const ev = new Event(type, { bubbles: true });
        Object.defineProperty(ev, 'touches', { value: type === 'touchstart' ? [{ clientX: 200, clientY: 500 }] : [] });
        sc().dispatchEvent(ev);
      };
      const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));

      const t0 = performance.now();
      const jumps: Jump[] = [];
      const trace: (string | number)[][] = [];
      const chapters: string[] = [];
      let dropped = false;
      let prevButtonAfterDrop = false;
      let frames = 0;
      let lateAbove = 0;
      let prev: { id: string; y: number; d: number; sections: string; unsized: number } | null = null;
      let lastT = 0;
      /** The frame before's length (ms): auto-scroll's step seen this frame may be that frame's. */
      let lastDt = 0;

      /** One frame: check the last frame's anchor, then scroll by `v` points per second (manual) or let auto-scroll move it. */
      const step = async (v: number): Promise<void> => {
        const t = await raf();
        const d = lastT ? Math.round((v * Math.min(100, t - lastT)) / 1000) : 0;
        const s = sc();
        frames++;
        const secs = sections(s);
        if (prev) {
          const el = find(s, prev.id);
          const y1 = el ? el.getBoundingClientRect().top : NaN;
          // Manual: the element must sit where our own scroll put it. Auto: it only moves up, by one frame's step at most
          // (auto-scroll caps a frame at 100 ms; the longer of this frame and the one before, see the header).
          const drift = plan.kind === 'manual' ? y1 - (prev.y - prev.d) : y1 - prev.y;
          const step = plan.kind === 'auto' ? (plan.speed * Math.min(100, Math.max(t - lastT, lastDt))) / 1000 : 0;
          const bad = plan.kind === 'manual' ? !(Math.abs(drift) <= 2) : !(drift <= 2 && drift >= -(step + 3));
          if (bad) {
            jumps.push({
              frame: frames,
              ms: Math.round(t - t0),
              id: prev.id,
              drift: Number.isNaN(drift) ? -1e9 : Math.round(drift),
              scrollTop: Math.round(s.scrollTop),
              nowUnder: under(s)?.id ?? '',
              sections: secs,
              sectionsBefore: prev.sections,
              unsizedAboveBefore: prev.unsized,
              unsizedAboveNow: unsizedAbove(s),
            });
          }
        }
        if (prev && prev.sections.split(',').length > secs.split(',').length) {
          dropped = true;
          prevButtonAfterDrop = !!s.querySelector('section[data-section]:first-child > [data-testid="manga-prev-chapter"]');
        }
        lastDt = lastT ? t - lastT : 0;
        lastT = t;
        const a = under(s);
        const s0 = s.scrollTop;
        if (d) s.scrollTop = s0 + d;
        const moved = s.scrollTop - s0;
        const late = unsizedAbove(s);
        if (late) lateAbove++;
        prev = a ? { id: a.id, y: a.y, d: moved, sections: secs, unsized: late } : null;
        const ch = a?.id.split(':')[0] ?? '';
        if (ch && chapters.at(-1) !== ch) chapters.push(ch);
        trace.push([Math.round(t - t0), Math.round(s.scrollTop), a?.id ?? '', secs]);
      };

      if (plan.kind === 'auto') {
        while (performance.now() - t0 < plan.ms) await step(0);
        return { jumps, frames, trace, chapters, dropped, prevButtonAfterDrop, lateAbove };
      }

      const chapterNo = (): number => Number((under(sc())?.id ?? 'c0').split(':')[0]?.replace(/^c/, '') ?? 0);
      // Speeds in points per second, timed by the clock (the frame rate here is lower than a phone's).
      const until = async (ms: number, v: (elapsed: number) => number): Promise<void> => {
        const a = performance.now();
        while (performance.now() - a < ms) await step(v(performance.now() - a));
      };
      /** A finger drag (0.15 s), then momentum with no finger: iOS-like decay (x0.95 per 60 Hz frame) from v0. */
      const fling = async (v0: number): Promise<void> => {
        finger('touchstart');
        await until(150, () => 1800);
        finger('touchend');
        const k = -Math.log(0.95) * 60;
        await until(Math.log(v0 / 30) / k * 1000, (e) => v0 * Math.exp((-k * e) / 1000));
      };
      const drag = async (v: number, ms: number): Promise<void> => {
        finger('touchstart');
        await until(ms, () => v);
        finger('touchend');
      };
      const pause = (ms: number): Promise<void> => until(ms, () => 0);
      // Settle on the start page first (its pages above load after the start-page scroll).
      await pause(2500);
      const cycle: (() => Promise<void>)[] = [() => fling(4000), () => pause(500), () => fling(6000), () => pause(300), () => drag(200, 1000), () => pause(600), () => fling(8000), () => pause(500), () => fling(2500), () => pause(200)];
      let k = 0;
      while (chapterNo() < plan.until && performance.now() - t0 < plan.maxMs) await (cycle[k++ % cycle.length] as () => Promise<void>)();
      await pause(1500);
      return { jumps, frames, trace, chapters, dropped, prevButtonAfterDrop, lateAbove };
    }, plan);
}

describe('Manhwa webtoon reader keeps the reading position (PC shell, demo sources)', () => {
  const runs: Record<string, Run> = {};

  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-manga-jump');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: [] },
      initScript: INIT,
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.v2.manga.reader': JSON.stringify({ defaults: { autoSpeed: 400 } }) },
    });
    // The test's slow images, on the shell's own host (never a real site).
    await shell.page.route(/\/slowimg\//, async (r) => {
      const u = new URL(r.request().url());
      await new Promise((ok) => setTimeout(ok, Number(u.searchParams.get('ms') ?? 0)));
      await r.fulfill({ status: 200, contentType: 'image/svg+xml', body: svg(Number(u.searchParams.get('h') ?? 1000), u.pathname.slice(9)) }).catch(() => undefined);
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
    const lib = shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="manga-library"]');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    await lib.getByTestId('manga-category-reading').click();
    await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"]').click();
    await top().getByTestId('manga-resume').click();
    await reader().getByTestId('manga-webtoon').waitFor({ timeout: 5000 });
  });

  afterAll(async () => {
    writeFileSync(path.join(shots, 'manga-jump-trace.json'), JSON.stringify(runs, null, 1));
    await shell?.close();
  });

  it('flings, slow drags and pauses through 5 chapter boundaries: no jump, ever', async () => {
    // Bars away: just the pages, like reading.
    await reader().locator('[data-page]').nth(2).waitFor({ timeout: 5000 });
    await setBars(false);
    const run = await drive({ kind: 'manual', until: 12, maxMs: 100_000 });
    runs['manual'] = run;
    // Where it read: chapter 7 (opened at page 3) into chapter 12.
    expect(run.chapters[0]).toBe('c7');
    expect(run.chapters).toEqual(expect.arrayContaining(['c8', 'c9', 'c10', 'c11', 'c12']));
    // The oldest chapter was dropped on the way, and the new first chapter shows its previous-chapter row.
    expect(run.dropped).toBe(true);
    expect(run.prevButtonAfterDrop).toBe(true);
    // Pages really arrived late above the line (the case being tested), and nothing jumped.
    expect(run.lateAbove).toBeGreaterThan(0);
    expect(run.jumps.slice(0, 12)).toEqual([]);
    expect(shell.pageErrors).toEqual([]);
  });

  it("the reader's own auto-scroll through more chapters: only ever forward, one step at a time", async () => {
    await setBars(true);
    await reader().getByTestId('manga-auto').click();
    await expect.poll(() => reader().getAttribute('data-auto'), { timeout: 3000 }).toBe('running');
    // 400 pt/s (the speed set above), frames capped at 100 ms by auto-scroll.ts: ~7 pt in a 16.7 ms frame.
    const run = await drive({ kind: 'auto', ms: 16_000, speed: 400 });
    runs['auto'] = run;
    expect(await reader().getAttribute('data-auto')).toBe('running');
    expect(run.chapters.length).toBeGreaterThanOrEqual(3);
    expect(run.jumps.slice(0, 12)).toEqual([]);
    expect(shell.pageErrors).toEqual([]);
  });
});
