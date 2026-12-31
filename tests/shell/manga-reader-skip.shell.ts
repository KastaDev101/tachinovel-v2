/**
 * Manhwa webtoon reader: scrolling past the end of a chapter never skips the next one (PC shell, WebKit, Demo
 * Sources: pages generated in the test and served from the shell's own host, no site is contacted).
 *
 * The owner's bug (2026-12-31): "sometimes when scrolling, i dont know if its due to load times or something, it
 * will like skip a chapter and i have to go back ... it only happens near the end of chapters".
 *
 * Pages here are harder than most real sources: no width/height given, heights from far shorter to far taller than
 * the 70vh placeholder, images slow (some very slow, some failing), chapters slow to list (one fails once). The strip
 * is driven frame by frame with flings (finger drag, then momentum with no finger), slow drags and pauses, and a burst
 * of hard flings every time the reading line nears the end of a chapter; more than 3 chapters, so the oldest drop.
 * Run twice: plain, and with Crop Borders + Gap Between Pages + Side Padding.
 *
 * Checked every frame:
 *   - jump: the content under the reading line (a third down the screen) sits exactly where the test's own scroll put
 *     it (2 px slack);
 *   - skip: the chapter under the reading line, and the chapter the reader shows as current, only ever move to the
 *     next or the previous chapter;
 * And per chapter that joined: its length when it joined (no page sizes known yet) against its length once its images
 * showed. The cause of the bug: every page of a joining chapter stood at a fixed 70vh, so a chapter of tall pages
 * joined at a third to a half of its real length (old code here: 0.53 and 0.58 overall, chapter 10 at 0.28), and a
 * fling over the join flew through all of it, still empty, into the chapter after. Must now be 0.65-1.35 overall
 * (CI's slower runner measured 0.735 on the fixed code, the PC 0.8+; old code 0.53 / 0.58 still fails).
 * Also reported: pages the reading line crossed before they ever showed their image (`unseen`).
 * Old code: both runs fail (a 64 px jump when chapter 10 failed to load: the spinner row went away under the reader
 * and the scroll clamped; and the 0.53 / 0.58 lengths). Trace: .cache/shell-shots/sections/manga-skip-trace.json.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
const www = path.join(root, '.cache', 'shell-www-manga-skip');
let built: Promise<void> | null = null;
const traces: Record<string, unknown> = {};

const HASH = `function h(s){var x=2166136261;for(var i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,16777619);}return x>>>0;}`;

// Series s0, opened at chapter 7 page 3. From chapter 8 on: 5-11 pages; heights 250-9000 (70vh is ~600 here); most
// images in 0.2-2.2 s, every 4th from a very slow host (3-7 s), about one in 12 failing; every third chapter slow to
// list (1.5-3 s); chapter 10 fails to list the first time.
const INIT = `(function(){${HASH}
  var failedOnce = {};
  window.__TN_PERF__ = {
    demoDelay: function (method, ms) { return ms; },
    mangaPages: function (sourceId, key, n) {
      if (sourceId !== 'demo-webtoon' || key !== 's0') return undefined;
      var count = n < 8 ? 6 : 5 + (h('n' + n) % 7);
      var pages = [];
      for (var i = 0; i < count; i++) {
        var k = h('c' + n + 'p' + i);
        var kind = k % 10;
        var hgt = kind < 3 ? 250 + (k % 250) : kind < 8 ? 1200 + (k % 1800) : 5000 + (k % 4000);
        var ms = i % 4 === 3 ? 3000 + (k % 4000) : 200 + (k % 2000);
        var fail = n >= 8 && k % 12 === 5 ? '&fail=1' : '';
        pages.push({ index: i, url: location.origin + '/skipimg/c' + n + '/' + i + '?h=' + hgt + '&ms=' + ms + fail, local: { id: 'skip', name: 'c' + n + '-' + i } });
      }
      if (n === 10 && !failedOnce[n]) {
        failedOnce[n] = true;
        return new Promise(function (_ok, no) { setTimeout(function () { no(Object.assign(new Error('The site did not answer'), { code: 'NETWORK' })); }, 900); });
      }
      if (n % 3 === 0) { var wait = 1500 + (h('w' + n) % 1500); return new Promise(function (r) { setTimeout(function () { r(pages); }, wait); }); }
      return pages;
    },
  };
})();`;

/** A page with white side margins (Crop Borders cuts them). */
const svg = (h: number, label: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${h}" viewBox="0 0 800 ${h}"><rect width="800" height="${h}" fill="#ffffff"/><rect x="60" y="0" width="680" height="${h}" fill="#7a8ab8"/><rect x="100" y="20" width="600" height="${Math.max(1, h - 40)}" fill="#c9d2ea"/><text x="400" y="${Math.min(200, h - 20)}" text-anchor="middle" font-size="64" fill="#223">${label}</text></svg>`;

interface Bad {
  kind: 'jump' | 'skip-line' | 'skip-current';
  frame: number;
  ms: number;
  detail: string;
  scrollTop: number;
  sections: string;
  sectionsBefore: string;
}
interface Run {
  bad: Bad[];
  frames: number;
  chapters: string[];
  current: string[];
  dropped: boolean;
  /** Per chapter: pages the reading line crossed before they ever showed their image. */
  unseen: Record<string, number>;
  /** Per chapter: pages the reading line crossed. */
  crossed: Record<string, number>;
  /** Per chapter: [height of its pages when they joined the strip, their height once their images showed] (pages that showed). */
  length: Record<string, [number, number]>;
  trace: (string | number)[][];
}

function drive(shell: PcShell, until: number, maxMs: number): Promise<Run> {
  const screen = shell.page.locator('.nav-root > .layer').last().getByTestId('screen-manga-reader');
  return screen.getByTestId('manga-webtoon').evaluate(
    async (first, { until, maxMs }) => {
      const scr = first.closest<HTMLElement>('[data-testid="screen-manga-reader"]') as HTMLElement;
      const sc = (): HTMLElement => scr.querySelector<HTMLElement>('[data-testid="manga-webtoon"]') ?? (first as HTMLElement);
      const idOf = (el: Element): string => {
        const sec = el.closest<HTMLElement>('section[data-section]')?.dataset['section'] ?? '?';
        const pg = (el as HTMLElement).dataset['page'];
        return `${sec}:${pg ?? (el.tagName === 'BUTTON' ? 'prev' : 'end')}`;
      };
      const kids = (s: HTMLElement): HTMLElement[] => [...s.querySelectorAll<HTMLElement>('section[data-section] > *')];
      const lineY = (s: HTMLElement): number => s.getBoundingClientRect().top + s.clientHeight / 3;
      const under = (s: HTMLElement): { el: HTMLElement; id: string; y: number } | null => {
        const line = lineY(s);
        for (const el of kids(s)) {
          const r = el.getBoundingClientRect();
          if (r.top <= line && r.bottom > line) return { el, id: idOf(el), y: r.top };
        }
        return null;
      };
      const find = (s: HTMLElement, id: string): HTMLElement | null => kids(s).find((el) => idOf(el) === id) ?? null;
      const sections = (s: HTMLElement): string => [...s.querySelectorAll<HTMLElement>('section[data-section]')].map((x) => x.dataset['section']).join(',');
      const num = (ch: string): number => Number(/(\d+)/.exec(ch)?.[1] ?? NaN);
      const currentTitle = (): string => scr.querySelector('[data-testid="manga-reader-chapter"]')?.textContent?.trim() ?? '';
      /** A page showing its image (a stand-in box for a far page was shown before, so it counts too). */
      const showing = (el: HTMLElement): boolean => (el instanceof HTMLImageElement ? el.complete && el.naturalWidth > 0 && !el.classList.contains('is-unsized') : el.classList.contains('mg-ph') || el.classList.contains('mg-pagefail'));
      const finger = (type: 'touchstart' | 'touchend'): void => {
        const ev = new Event(type, { bubbles: true });
        Object.defineProperty(ev, 'touches', { value: type === 'touchstart' ? [{ clientX: 200, clientY: 500 }] : [] });
        sc().dispatchEvent(ev);
      };
      const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));

      const t0 = performance.now();
      const bad: Bad[] = [];
      const trace: (string | number)[][] = [];
      const chapters: string[] = [];
      const current: string[] = [];
      const seen = new Set<string>();
      /** Per page: its height when it first appeared, and once it showed its image. */
      const h0 = new Map<string, number>();
      const h1 = new Map<string, number>();
      const crossedSet = new Set<string>();
      const unseenSet = new Set<string>();
      let dropped = false;
      let frames = 0;
      let prev: { id: string; y: number; d: number; sections: string } | null = null;
      let lastT = 0;
      let lastLine = '';
      let lastCur = '';

      const step = async (v: number): Promise<void> => {
        const t = await raf();
        const d = lastT ? Math.round((v * Math.min(100, t - lastT)) / 1000) : 0;
        const s = sc();
        frames++;
        const secs = sections(s);
        const base = { frame: frames, ms: Math.round(t - t0), scrollTop: Math.round(s.scrollTop), sections: secs, sectionsBefore: prev?.sections ?? '' };
        if (prev) {
          const el = find(s, prev.id);
          const y1 = el ? el.getBoundingClientRect().top : NaN;
          const drift = y1 - (prev.y - prev.d);
          if (!(Math.abs(drift) <= 2)) bad.push({ kind: 'jump', ...base, detail: `${prev.id} moved ${Number.isNaN(drift) ? 'away' : Math.round(drift)} px; now under the line: ${under(s)?.id ?? ''}` });
          if (prev.sections.split(',').length > secs.split(',').length) dropped = true;
        }
        // Pages on screen showing their image; every page's height when it joined and once it shows.
        const top = s.getBoundingClientRect().top;
        for (const el of kids(s)) {
          if (el.dataset['page'] === undefined) continue;
          const id = idOf(el);
          const r = el.getBoundingClientRect();
          if (!h0.has(id)) h0.set(id, r.height);
          const on = showing(el);
          if (on && el instanceof HTMLImageElement) h1.set(id, r.height);
          if (r.bottom > top && r.top < top + s.clientHeight && on) seen.add(id);
        }
        const a = under(s);
        if (a) {
          const ch = a.id.split(':')[0] ?? '';
          if (lastLine && Math.abs(num(ch) - num(lastLine)) > 1) bad.push({ kind: 'skip-line', ...base, detail: `line went ${lastLine} -> ${ch}` });
          if (chapters.at(-1) !== ch) chapters.push(ch);
          lastLine = ch;
          // The line is past this page's top: crossed (unseen when it never showed its image).
          if (a.el.dataset['page'] !== undefined && !crossedSet.has(a.id)) crossedSet.add(a.id);
        }
        for (const id of crossedSet) if (!seen.has(id) && id !== a?.id) unseenSet.add(id);
        const cur = currentTitle();
        if (cur) {
          if (lastCur && Math.abs(num(cur) - num(lastCur)) > 1) bad.push({ kind: 'skip-current', ...base, detail: `current chapter went ${lastCur} -> ${cur}` });
          if (current.at(-1) !== cur) current.push(cur);
          lastCur = cur;
        }
        lastT = t;
        const s0 = s.scrollTop;
        if (d) s.scrollTop = s0 + d;
        const moved = s.scrollTop - s0;
        prev = a ? { id: a.id, y: a.y, d: moved, sections: secs } : null;
        trace.push([Math.round(t - t0), Math.round(s.scrollTop), a?.id ?? '', secs, cur]);
      };

      const until_ = async (ms: number, v: (elapsed: number) => number): Promise<void> => {
        const a = performance.now();
        while (performance.now() - a < ms) await step(v(performance.now() - a));
      };
      const fling = async (v0: number): Promise<void> => {
        finger('touchstart');
        await until_(120, () => 2000);
        finger('touchend');
        const k = -Math.log(0.95) * 60;
        await until_((Math.log(v0 / 30) / k) * 1000, (e) => v0 * Math.exp((-k * e) / 1000));
      };
      const drag = async (v: number, ms: number): Promise<void> => {
        finger('touchstart');
        await until_(ms, () => v);
        finger('touchend');
      };
      const pause = (ms: number): Promise<void> => until_(ms, () => 0);
      /** The line within 1.5 screens of its chapter's end row. */
      const nearEnd = (): boolean => {
        const s = sc();
        const a = under(s);
        const end = a?.el.closest('section')?.querySelector<HTMLElement>(':scope > .mg-transition.is-end');
        if (!end) return false;
        const dy = end.getBoundingClientRect().top - lineY(s);
        return dy >= 0 && dy < s.clientHeight * 1.5;
      };
      const chapterNo = (): number => num(under(sc())?.id.split(':')[0] ?? 'c0');

      await pause(2500);
      const cycle: (() => Promise<void>)[] = [() => fling(3000), () => pause(400), () => drag(250, 800), () => fling(5000), () => pause(250), () => fling(2000), () => pause(700)];
      let k = 0;
      while (chapterNo() < until && performance.now() - t0 < maxMs) {
        if (nearEnd()) {
          // Hard flings near the end of a chapter, back to back (the momentum of the last one still going).
          await fling(9000);
          await fling(12000);
          await pause(300);
        } else await (cycle[k++ % cycle.length] as () => Promise<void>)();
      }
      await pause(1500);
      const unseen: Record<string, number> = {};
      const crossed: Record<string, number> = {};
      for (const id of crossedSet) crossed[id.split(':')[0] ?? ''] = (crossed[id.split(':')[0] ?? ''] ?? 0) + 1;
      for (const id of unseenSet) unseen[id.split(':')[0] ?? ''] = (unseen[id.split(':')[0] ?? ''] ?? 0) + 1;
      const length: Record<string, [number, number]> = {};
      for (const [id, b] of h1) {
        const ch = id.split(':')[0] ?? '';
        const l = (length[ch] ??= [0, 0]);
        l[0] += h0.get(id) ?? 0;
        l[1] += b;
      }
      return { bad, frames, chapters, current, dropped, unseen, crossed, length, trace };
    },
    { until, maxMs },
  );
}

async function openReader(shell: PcShell): Promise<void> {
  const top = () => shell.page.locator('.nav-root > .layer').last();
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
  const reader = top().getByTestId('screen-manga-reader');
  await reader.getByTestId('manga-webtoon').waitFor({ timeout: 5000 });
  await reader.locator('[data-page]').nth(2).waitFor({ timeout: 5000 });
  // Bars away: just the pages, like reading.
  const bars = (): Promise<boolean> => reader.evaluate((e) => e.classList.contains('bars-visible'));
  const vp = shell.page.viewportSize() ?? { width: 393, height: 852 };
  for (let i = 0; i < 5 && (await bars()); i++) {
    await shell.page.touchscreen.tap(Math.round(vp.width / 2), Math.round(vp.height / 2));
    for (let w = 0; w < 15 && (await bars()); w++) await shell.page.waitForTimeout(100);
  }
  if (await bars()) throw new Error('the reader bars did not hide');
}

const VARIANTS = [
  { name: 'plain', settings: { autoSpeed: 400 } },
  { name: 'crop+gap+padding', settings: { autoSpeed: 400, crop: true, gap: true, sidePad: 10 } },
] as const;

afterAll(() => {
  mkdirSync(shots, { recursive: true });
  writeFileSync(path.join(shots, 'manga-skip-trace.json'), JSON.stringify(traces, null, 1));
});

for (const variant of VARIANTS) {
  describe(`Manhwa webtoon reader never skips a chapter (${variant.name}; PC shell, demo sources)`, () => {
    let shell: PcShell;
    beforeAll(async () => {
      built ??= (async () => {
        if (!existsSync(path.join(www, 'index.html')) || process.env['SKIP_REBUILD'] !== '1') await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
      })();
      await built;
      shell = await startPcShell({
        wwwDir: www,
        core: { routes: {}, answers: [] },
        initScript: INIT,
        initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.v2.manga.reader': JSON.stringify({ defaults: variant.settings }) },
      });
      await shell.page.route(/\/skipimg\//, async (r) => {
        const u = new URL(r.request().url());
        await new Promise((ok) => setTimeout(ok, Number(u.searchParams.get('ms') ?? 0)));
        if (u.searchParams.get('fail')) return r.fulfill({ status: 404, body: '' }).catch(() => undefined);
        await r.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=3600' }, body: svg(Number(u.searchParams.get('h') ?? 1000), u.pathname.slice(9)) }).catch(() => undefined);
      });
      await openReader(shell);
    });
    afterAll(async () => {
      await shell?.close();
    });

    it('hard flings near chapter ends, slow drags and pauses: never a skipped chapter, never a jump', async () => {
      const run = await drive(shell, 13, 110_000);
      traces[variant.name] = { ...run, trace: run.trace };
      // Read from chapter 7 into chapter 13, every chapter on the way, drops on the way.
      expect(run.chapters[0]).toBe('c7');
      expect(run.chapters).toEqual(expect.arrayContaining(['c8', 'c9', 'c10', 'c11', 'c12', 'c13']));
      expect(run.dropped).toBe(true);
      expect(run.bad.slice(0, 12)).toEqual([]);
      // A chapter joins about as long as it really is (its pages' sizes unknown yet): a fling over the join covers as
      // much of it as it would once its images are in, never a chapter's worth of short empty placeholders.
      const joined = Object.entries(run.length).filter(([ch]) => ch !== 'c7');
      const atJoin = joined.reduce((n, [, l]) => n + l[0], 0);
      const real = joined.reduce((n, [, l]) => n + l[1], 0);
      expect(joined.length).toBeGreaterThanOrEqual(4);
      expect(atJoin / real).toBeGreaterThan(0.65);
      expect(atJoin / real).toBeLessThan(1.35);
      expect(shell.pageErrors).toEqual([]);
    });
  });
}
