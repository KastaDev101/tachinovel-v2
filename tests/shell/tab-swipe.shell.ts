/**
 * Swipe between a section's tabs in the built UI (PC shell, personal flavor, iPhone touch emulation): a swipe moves
 * to the next tab and the bar's pill follows, the tab tracks the finger with its neighbour beside it, a short swipe
 * springs back, a vertical drag scrolls instead, the first tab rubber-bands, carousels / [data-noswipe] / the
 * left-edge strip keep the gesture, pushed screens never switch tabs, Reduce Motion switches at once, the setting
 * turns it off, and other sections (Anime) swipe their own tabs.
 * (Playwright's WebKit touchscreen only taps: swipes are touch events carrying touches lists, which is all
 * tab-swipe.ts reads; the auto-scroll test does the same.)
 * Screenshots: .cache/shell-shots/sections/tab-swipe-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;

interface Swipe {
  x: number;
  y: number;
  dx: number;
  dy?: number;
  steps?: number;
  stepMs?: number;
  /** Wait before lifting the finger (a slow release: no flick). */
  holdMs?: number;
  /** Leave the finger down (to look at the drag); `release()` lifts it. */
  keepDown?: boolean;
  /** Start on this element instead of the one under (x, y). */
  selector?: string;
}

/** Dispatches a one-finger swipe as touch events on the element under the start point (like a real touch). */
async function swipe(s: Swipe): Promise<void> {
  await shell.page.evaluate(async (o) => {
    const target = (o.selector ? document.querySelector(o.selector) : document.elementFromPoint(o.x, o.y)) as Element;
    const w = window as unknown as { __swipeTarget?: Element; __swipeAt?: { x: number; y: number } };
    w.__swipeTarget = target;
    const fire = (type: string, x: number, y: number, down: boolean): void => {
      const pt = { identifier: 7, clientX: x, clientY: y, pageX: x, pageY: y, target };
      const ev = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(ev, 'touches', { value: down ? [pt] : [] });
      Object.defineProperty(ev, 'changedTouches', { value: [pt] });
      target.dispatchEvent(ev);
    };
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
    const steps = o.steps ?? 12;
    fire('touchstart', o.x, o.y, true);
    let x = o.x;
    let y = o.y;
    for (let i = 1; i <= steps; i++) {
      await wait(o.stepMs ?? 16);
      x = o.x + (o.dx * i) / steps;
      y = o.y + ((o.dy ?? 0) * i) / steps;
      fire('touchmove', x, y, true);
    }
    w.__swipeAt = { x, y };
    if (o.keepDown) return;
    if (o.holdMs) await wait(o.holdMs);
    fire('touchend', x, y, false);
  }, s);
}

async function release(): Promise<void> {
  await shell.page.evaluate(() => {
    const w = window as unknown as { __swipeTarget?: Element; __swipeAt?: { x: number; y: number } };
    const at = w.__swipeAt ?? { x: 0, y: 0 };
    const pt = { identifier: 7, clientX: at.x, clientY: at.y, target: w.__swipeTarget };
    const ev = new Event('touchend', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'touches', { value: [] });
    Object.defineProperty(ev, 'changedTouches', { value: [pt] });
    w.__swipeTarget?.dispatchEvent(ev);
  });
}

/** The shown tab pane's data-tab ("browse", "anime-library", …). */
const shownTab = (): Promise<string | undefined> => shell.page.evaluate(() => document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active')?.dataset.tab);
/** Inline transforms left on the panes (none once a swipe has settled). */
const leftovers = (): Promise<string[]> =>
  shell.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sections-root .tab-pane')].filter((p) => p.style.transform !== '' || p.hasAttribute('data-swipe-peek')).map((p) => p.dataset.tab ?? '?'));
const width = (): number => shell.page.viewportSize()?.width ?? 393;

async function selectNovelTab(id: string): Promise<void> {
  await shell.page.getByTestId(`tab-${id}`).click();
  await expect.poll(shownTab, { timeout: 3000 }).toBe(id);
}

describe('Swipe between tabs (PC shell)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-tab-swipe');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.waitForFunction(() => document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active')?.dataset.tab === 'library', undefined, { timeout: 5000 });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('a swipe left moves to the next tab; the bar pill slides there; nothing is left behind', async () => {
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 120 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('browse');
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    expect(await shell.page.getByTestId('tab-browse').getAttribute('aria-selected')).toBe('true');
    // The pill sits on the Browse button once its slide ends.
    await expect
      .poll(
        () =>
          shell.page.evaluate(() => {
            const pill = document.querySelector<HTMLElement>('.sb-tabs .sb-pill');
            const btn = document.querySelector<HTMLElement>('[data-testid="tab-browse"]');
            if (!pill || !btn) return null;
            return Math.abs(new DOMMatrix(getComputedStyle(pill).transform).m41 - btn.offsetLeft) < 1 && pill.closest('[data-pill]') !== null;
          }),
        { timeout: 2000 },
      )
      .toBe(true);
    // And back with a swipe right.
    await swipe({ x: 100, y: 500, dx: 220, holdMs: 120 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('library');
  });

  it('the tab tracks the finger with its neighbour beside it (transform only)', async () => {
    await swipe({ x: 300, y: 500, dx: -120, keepDown: true });
    const drag = await shell.page.evaluate(() => {
      const cur = document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active');
      const peek = document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane[data-swipe-peek]');
      return { cur: cur?.style.transform, peek: peek?.dataset.tab, peekX: peek ? new DOMMatrix(peek.style.transform).m41 : null, peekVisible: peek ? getComputedStyle(peek).visibility : null };
    });
    expect(drag.cur).toBe('translate3d(-120px, 0px, 0px)');
    expect(drag.peek).toBe('browse');
    expect(drag.peekX).toBe(width() - 120);
    expect(drag.peekVisible).toBe('visible');
    await shell.page.screenshot({ path: path.join(shots, 'tab-swipe-drag.png') });
    await shell.page.waitForTimeout(150);
    await release();
    // 120 of 393 (< 35 %), released slowly: back to Library.
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    expect(await shownTab()).toBe('library');
  });

  it('a short swipe springs back; a quick flick of the same length goes', async () => {
    await swipe({ x: 300, y: 500, dx: -60, steps: 12, stepMs: 30, holdMs: 150 });
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    expect(await shownTab()).toBe('library');
    await swipe({ x: 300, y: 500, dx: -60, steps: 3, stepMs: 16 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('browse');
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    await selectNovelTab('library');
  });

  it('a vertical drag (or a mostly vertical one) does not switch', async () => {
    await swipe({ x: 200, y: 600, dx: 0, dy: -200, holdMs: 50 });
    await swipe({ x: 200, y: 600, dx: -60, dy: -120, holdMs: 50 });
    await shell.page.waitForTimeout(300);
    expect(await shownTab()).toBe('library');
    expect(await leftovers()).toEqual([]);
  });

  it('the first tab rubber-bands and stays', async () => {
    await swipe({ x: 100, y: 500, dx: 200, keepDown: true });
    const x = await shell.page.evaluate(() => new DOMMatrix(document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active')?.style.transform ?? '').m41);
    expect(x).toBeGreaterThan(0);
    expect(x).toBeLessThan(100);
    await release();
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    expect(await shownTab()).toBe('library');
  });

  it('a carousel, a [data-noswipe] element and the left-edge strip keep the gesture', async () => {
    await shell.page.evaluate(() => {
      const pane = document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active');
      const box = document.createElement('div');
      box.id = 'swipe-test-box';
      box.style.cssText = 'position:absolute;left:0;right:0;top:380px;z-index:50;';
      box.innerHTML =
        '<div id="swipe-carousel" style="overflow-x:auto;height:80px;background:#345"><div style="width:1600px;height:80px"></div></div>' +
        '<div id="swipe-noswipe" data-noswipe style="height:80px;background:#543"></div>';
      pane?.append(box);
    });
    await swipe({ x: 300, y: 420, dx: -220, holdMs: 100, selector: '#swipe-carousel > div' });
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 100, selector: '#swipe-noswipe' });
    await shell.page.evaluate(() => document.getElementById('swipe-test-box')?.remove());
    await swipe({ x: 12, y: 600, dx: 220, holdMs: 100 });
    await swipe({ x: 12, y: 600, dx: -220, holdMs: 100 });
    await shell.page.waitForTimeout(300);
    expect(await shownTab()).toBe('library');
    expect(await leftovers()).toEqual([]);
  });

  it('never switches on a pushed screen (nor through it onto the covered tabs)', async () => {
    await selectNovelTab('more');
    await shell.page.getByTestId('more-stats').click();
    await expect.poll(() => shell.page.locator('.nav-root > .layer').count(), { timeout: 5000 }).toBe(2);
    await shell.page.waitForTimeout(450);
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 100 });
    await swipe({ x: 300, y: 500, dx: 220, holdMs: 100 });
    // Straight onto the covered More pane too.
    await swipe({ x: 300, y: 500, dx: 220, holdMs: 100, selector: '.section-pane.is-active > .tab-pane.is-active .screen' });
    await shell.page.waitForTimeout(400);
    expect(await shell.page.locator('.nav-root > .layer').count()).toBe(2);
    expect(await leftovers()).toEqual([]);
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
    await expect.poll(() => shell.page.locator('.nav-root > .layer').count(), { timeout: 5000 }).toBe(1);
    expect(await shownTab()).toBe('more');
    // The last tab rubber-bands too.
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 120 });
    await expect.poll(leftovers, { timeout: 2000 }).toEqual([]);
    expect(await shownTab()).toBe('more');
    await selectNovelTab('library');
  });

  it('Reduce Motion: nothing tracks the finger, a swipe switches at once', async () => {
    await shell.page.emulateMedia({ reducedMotion: 'reduce' });
    try {
      await swipe({ x: 300, y: 500, dx: -220, keepDown: true });
      expect(await leftovers()).toEqual([]);
      await release();
      expect(await shownTab()).toBe('browse');
      await selectNovelTab('library');
    } finally {
      await shell.page.emulateMedia({ reducedMotion: 'no-preference' });
    }
  });

  it('Settings › General › Swipe Between Tabs turns it off (and on)', async () => {
    const toggle = async (): Promise<void> => {
      await shell.page.getByTestId('section-switcher').click();
      await shell.page.getByTestId('section-settings').click();
      await shell.page.getByTestId('more-general').click();
      const row = shell.page.locator('.nav-root > .layer').last().getByTestId('tab-swipe-setting');
      await row.waitFor({ timeout: 5000 });
      await row.click();
      await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
      await expect.poll(() => shell.page.locator('.nav-root > .layer').count(), { timeout: 5000 }).toBe(1);
      await shell.page.getByTestId('section-novels').click();
      await expect.poll(shownTab, { timeout: 3000 }).toBe('library');
    };
    await toggle();
    expect(await shell.page.evaluate(() => localStorage.getItem('tachinovel.v2.tabSwipe'))).toBe('0');
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 100 });
    await shell.page.waitForTimeout(400);
    expect(await shownTab()).toBe('library');
    expect(await leftovers()).toEqual([]);
    await toggle();
    expect(await shell.page.evaluate(() => localStorage.getItem('tachinovel.v2.tabSwipe'))).toBe('1');
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 100 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('browse');
    await selectNovelTab('library');
  });

  it('Anime swipes its own tabs and never leaves the section', async () => {
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-anime').click();
    await shell.page.getByTestId('screen-anime-library').waitFor({ timeout: 10_000 });
    await expect.poll(shownTab).toBe('anime-library');
    // The section switch has finished (its slide), so the swipe lands on Anime's own pane.
    await shell.page.locator('.section-pane.is-active[data-section="anime"]').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(500);
    // Below the list tabs (a sideways row, which keeps its own swipe).
    await swipe({ x: 300, y: 500, dx: -220, holdMs: 100 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('anime-browse');
    expect(await shell.page.getByTestId('anime-tab-browse').getAttribute('aria-selected')).toBe('true');
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active [data-testid="screen-anime-browse"]').waitFor({ timeout: 10_000 });
    await shell.page.screenshot({ path: path.join(shots, 'tab-swipe-anime-browse.png') });
    await swipe({ x: 100, y: 500, dx: 220, holdMs: 100 });
    await expect.poll(shownTab, { timeout: 3000 }).toBe('anime-library');
    await swipe({ x: 100, y: 500, dx: 220, holdMs: 100 });
    await shell.page.waitForTimeout(400);
    expect(await shownTab()).toBe('anime-library');
    expect(await shell.page.evaluate(() => document.querySelector<HTMLElement>('.section-pane.is-active')?.dataset.section)).toBe('anime');
    expect(shell.pageErrors).toEqual([]);
  });
});
