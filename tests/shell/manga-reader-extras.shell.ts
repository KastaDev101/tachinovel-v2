/**
 * Manhwa reader extras in the built UI (PC shell, iPhone touch emulation, Demo Sources: generated pages, no site is
 * contacted): webtoon auto-scroll (start, a real touchscreen tap pauses and it STAYS paused, a tap resumes, a held
 * finger holds it, scrolling yourself stops it, Stop), full screen (status bar hidden only while the bars are, back on
 * close), "just the story" with the bars hidden (nothing but the pages: no page number, blank chapter rows, no toasts,
 * no scroll indicator), the paged Scale modes, background, the opt-in page number, and the top-bar series title that
 * returns to the series page.
 * Screenshots: .cache/shell-shots/sections/manga-extras-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const reader = () => top().getByTestId('screen-manga-reader');
const scrollTop = (): Promise<number> => reader().getByTestId('manga-webtoon').evaluate((e) => e.scrollTop);
const autoMode = (): Promise<string | null> => reader().getAttribute('data-auto');
const bars = (): Promise<boolean> => reader().evaluate((e) => e.classList.contains('bars-visible'));
/** The last StatusBar.hide / show call (src/ui/native/immersive.ts). */
const statusBar = (): string | undefined => shell.pluginCalls.filter((c) => c.pluginId === 'StatusBar' && (c.methodName === 'hide' || c.methodName === 'show')).at(-1)?.methodName;
/** The last TachiNative.setImmersive call (home indicator). */
const homeIndicator = (): unknown => shell.pluginCalls.filter((c) => c.pluginId === 'TachiNative' && c.methodName === 'setImmersive').at(-1)?.options.on;

function center(): { x: number; y: number } {
  const vp = shell.page.viewportSize() ?? { width: 393, height: 852 };
  return { x: Math.round(vp.width / 2), y: Math.round(vp.height / 2) };
}

async function showBars(): Promise<void> {
  if (await bars()) return;
  const c = center();
  await shell.page.touchscreen.tap(c.x, c.y);
  await expect.poll(bars, { timeout: 3000 }).toBe(true);
}

async function pick(testId: string, value: string): Promise<void> {
  await showBars();
  await reader().getByTestId('manga-reader-settings').click();
  const sheet = shell.page.getByTestId('manga-reader-sheet');
  await sheet.waitFor({ timeout: 5000 });
  await sheet.getByTestId(testId).locator('select').selectOption(value);
  await shell.page.keyboard.press('Escape');
  await sheet.waitFor({ state: 'hidden', timeout: 5000 });
}

describe('Manhwa reader extras (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-manga-extras');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: [] },
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.v2.manga.reader': JSON.stringify({ defaults: { autoSpeed: 400 } }) },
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
    await reader().locator('img.mg-page').nth(2).waitFor({ timeout: 5000 });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('auto-scroll: starts from the bars, a touchscreen tap pauses and it stays paused, a tap resumes, Stop ends it', async () => {
    await showBars();
    await reader().getByTestId('manga-auto').click();
    await expect.poll(autoMode, { timeout: 3000 }).toBe('running');
    expect(await bars()).toBe(false);
    const a = await scrollTop();
    await expect.poll(scrollTop, { timeout: 3000 }).toBeGreaterThan(a + 40);

    // A real tap: its own touchstart only holds the strip, its click pauses (the novel reader's old bug resumed here).
    const c = center();
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(autoMode, { timeout: 3000 }).toBe('paused');
    await expect.poll(bars, { timeout: 3000 }).toBe(true);
    await reader().getByTestId('manga-auto-bar').waitFor({ timeout: 3000 });
    await shell.page.waitForTimeout(300);
    const held = await scrollTop();
    await shell.page.waitForTimeout(900);
    expect(await autoMode()).toBe('paused');
    expect(await scrollTop()).toBe(held);
    await shell.page.screenshot({ path: path.join(shots, 'manga-extras-auto-paused.png') });

    // Another tap resumes and hides the bars.
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(autoMode, { timeout: 3000 }).toBe('running');
    await expect.poll(scrollTop, { timeout: 3000 }).toBeGreaterThan(held + 40);
    expect(await bars()).toBe(false);

    // A finger held on the strip holds it (still "running"); lifting lets it go on. (No Touch constructor in this
    // WebKit: plain events carrying a touches list, which is all auto-scroll.ts reads.)
    const finger = (type: string, n: number): Promise<boolean> =>
      reader()
        .getByTestId('manga-webtoon')
        .evaluate(
          (sc, [t, k]) => {
            const ev = new Event(t, { bubbles: true });
            Object.defineProperty(ev, 'touches', { value: Array.from({ length: k }, () => ({})) });
            return sc.dispatchEvent(ev);
          },
          [type, n] as const,
        );
    await finger('touchstart', 1);
    await shell.page.waitForTimeout(150);
    const down = await scrollTop();
    await shell.page.waitForTimeout(700);
    expect(await scrollTop()).toBe(down);
    expect(await autoMode()).toBe('running');
    await finger('touchend', 0);
    await expect.poll(scrollTop, { timeout: 3000 }).toBeGreaterThan(down + 20);

    // Full screen while it runs with the bars hidden.
    await expect.poll(statusBar, { timeout: 3000 }).toBe('hide');
    expect(homeIndicator()).toBe(true);

    // Scrolling yourself stops it for good: a wobble under 10 pt does nothing, a drag past it ends auto-scroll.
    const drag = (type: string, y: number | null): Promise<boolean> =>
      reader()
        .getByTestId('manga-webtoon')
        .evaluate(
          (sc, [t, yy]) => {
            const ev = new Event(t, { bubbles: true });
            Object.defineProperty(ev, 'touches', { value: yy === null ? [] : [{ clientX: 200, clientY: yy }] });
            return sc.dispatchEvent(ev);
          },
          [type, y] as const,
        );
    await drag('touchstart', 500);
    await drag('touchmove', 506);
    await shell.page.waitForTimeout(200);
    expect(await autoMode()).toBe('running');
    await drag('touchmove', 440);
    await expect.poll(autoMode, { timeout: 3000 }).toBe('off');
    await drag('touchend', null);
    const stopped = await scrollTop();
    await shell.page.waitForTimeout(700);
    expect(await scrollTop()).toBe(stopped);

    // Start again for the Stop button.
    await showBars();
    await expect.poll(statusBar, { timeout: 3000 }).toBe('show');
    expect(homeIndicator()).toBe(false);
    await reader().getByTestId('manga-auto').click();
    await expect.poll(autoMode, { timeout: 3000 }).toBe('running');

    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(autoMode, { timeout: 3000 }).toBe('paused');
    await reader().getByTestId('manga-auto-stop').click();
    await expect.poll(autoMode, { timeout: 3000 }).toBe('off');
  });

  it('bars hidden = nothing but the pages: no page number, blank chapter rows, no toasts, no scroll indicator', async () => {
    const c = center();
    // Scrolled to a chapter row (the next chapter joins below it), with an app toast up.
    const strip = reader().getByTestId('manga-webtoon');
    await strip.evaluate((e) => {
      const end = e.querySelector<HTMLElement>('[data-testid="manga-chapter-end"]');
      if (end) e.scrollTop = Math.max(0, end.offsetTop - e.clientHeight / 2);
    });
    if (!(await bars())) await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(bars, { timeout: 3000 }).toBe(true);
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(bars, { timeout: 3000 }).toBe(false);
    await shell.page.waitForTimeout(450);
    const shown = await shell.page.evaluate(() => {
      const vis = (el: Element): boolean => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && cs.visibility !== 'hidden' && Number(cs.opacity) > 0.01;
      };
      const rd = [...document.querySelectorAll('[data-testid="screen-manga-reader"]')].at(-1) as HTMLElement;
      // Every element with its own text or a control, on screen inside the reader or the app's toast area.
      const texty = [...rd.querySelectorAll('*'), ...document.querySelectorAll('.toast-host *')].filter((el) => vis(el) && ([...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim()) || el.matches('button, input, [role="status"]')));
      return { texty: texty.map((el) => `${el.tagName}.${el.className}`), scrollbar: getComputedStyle(rd.querySelector('.mg-scroll') as Element).scrollbarWidth, clean: document.documentElement.classList.contains('mg-clean') };
    });
    expect(shown.texty).toEqual([]);
    expect(shown.scrollbar).toBe('none');
    expect(shown.clean).toBe(true);
    expect(await reader().getByTestId('manga-page-number').count()).toBe(0);
    // An app toast raised now stays off the pages (it shows once the bars are back).
    await shell.page.evaluate(() => {
      const host = document.querySelector('.toast-host');
      return host ? getComputedStyle(host).visibility : 'none';
    }).then((v) => expect(['hidden', 'none']).toContain(v));
    await shell.page.screenshot({ path: path.join(shots, 'manga-extras-just-the-story-393x852.png') });
    await showBars();
    await expect.poll(() => shell.page.evaluate(() => document.documentElement.classList.contains('mg-clean')), { timeout: 3000 }).toBe(false);
    await expect.poll(() => reader().getByTestId('manga-chapter-end').first().evaluate((e) => getComputedStyle(e).visibility), { timeout: 3000 }).toBe('visible');
  });

  it('Show Page Number (opt-in) puts it over the pages with the bars hidden; white background', async () => {
    await pick('manga-bg', 'white');
    await expect.poll(() => reader().getAttribute('data-bg'), { timeout: 3000 }).toBe('white');
    expect(await reader().evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/255, 255, 255/);
    await reader().getByTestId('manga-reader-settings').click();
    const sheet = shell.page.getByTestId('manga-reader-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByTestId('manga-pagenumber').locator('input').click();
    await shell.page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden', timeout: 5000 });
    const c = center();
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(bars, { timeout: 3000 }).toBe(false);
    await expect.poll(() => reader().getByTestId('manga-page-number').textContent(), { timeout: 3000 }).toMatch(/^\d+ \/ \d+$/);
    // Really on screen (it once kept v1's hidden pill style).
    await expect.poll(() => reader().getByTestId('manga-page-number').evaluate((e) => Number(getComputedStyle(e).opacity)), { timeout: 3000 }).toBeGreaterThan(0.5);
    await showBars();
    await reader().getByTestId('manga-reader-settings').click();
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByTestId('manga-pagenumber').locator('input').click();
    await shell.page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden', timeout: 5000 });
    await pick('manga-bg', 'black');
  });

  it('paged Scale: fit screen, fit width, fit height, original size (pans; RTL starts at the right)', async () => {
    await showBars();
    await reader().getByTestId('manga-mode-rtl').click();
    const paged = reader().getByTestId('manga-paged');
    await expect.poll(() => paged.getAttribute('data-mode'), { timeout: 5000 }).toBe('rtl');
    const vp = shell.page.viewportSize() ?? { width: 393, height: 852 };
    const page = () => paged.locator('.mg-spread.is-current .mg-page').first();
    const box = async (): Promise<{ w: number; h: number; sw: number; cw: number; sl: number }> =>
      page().evaluate((el) => {
        const sp = el.closest('.mg-spread') as HTMLElement;
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height, sw: sp.scrollWidth, cw: sp.clientWidth, sl: sp.scrollLeft };
      });
    await expect.poll(async () => (await box()).w, { timeout: 5000 }).toBeGreaterThan(0);

    let b = await box();
    expect(b.w).toBeLessThanOrEqual(vp.width + 1);
    expect(b.h).toBeLessThanOrEqual(vp.height + 1);

    await pick('manga-scale', 'width');
    await expect.poll(() => paged.getAttribute('data-scale'), { timeout: 3000 }).toBe('width');
    await expect.poll(async () => Math.round((await box()).w), { timeout: 3000 }).toBe(vp.width);

    await pick('manga-scale', 'height');
    // The page fills the height (the strip's pages are taller than wide, so it fits across here).
    await expect.poll(async () => Math.abs((await box()).h - vp.height), { timeout: 3000 }).toBeLessThan(3);

    await pick('manga-scale', 'original');
    await expect.poll(async () => Math.round((await box()).w), { timeout: 3000 }).toBe(800);
    b = await box();
    expect(b.sw).toBeGreaterThan(b.cw);
    // Right to left: a page wider than the screen starts at its right edge.
    expect(b.sl).toBeGreaterThan(b.sw - b.cw - 3);
    await shell.page.screenshot({ path: path.join(shots, 'manga-extras-original.png') });

    await pick('manga-scale', 'screen');
    await expect.poll(async () => (await box()).w, { timeout: 3000 }).toBeLessThanOrEqual(vp.width + 1);
    await showBars();
    await reader().getByTestId('manga-mode-webtoon').click();
  });

  it('the series title in the top bar goes back to the series page (chapters, Add to Library), and back into the chapter', async () => {
    await showBars();
    await reader().getByTestId('manga-reader-series').click();
    await reader().waitFor({ state: 'detached', timeout: 5000 });
    await top().getByTestId('screen-manga-series').waitFor({ timeout: 5000 });
    expect(await shell.page.locator('.nav-root > .layer').count()).toBeGreaterThan(0);
    // Not opened on top of a second copy: the series page is the top layer, the reader is gone.
    expect(await shell.page.getByTestId('screen-manga-reader').count()).toBe(0);
    await top().getByTestId('manga-resume').click();
    await reader().getByTestId('manga-webtoon').waitFor({ timeout: 5000 });
    await reader().locator('img.mg-page').nth(2).waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(600); // the push animation ends before the next test taps the page
  });

  it('full screen ends with the reader: hidden bars, then back brings the status bar and home indicator back', async () => {
    const c = center();
    if (await bars()) await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(bars, { timeout: 3000 }).toBe(false);
    await expect.poll(statusBar, { timeout: 3000 }).toBe('hide');
    await showBars();
    await expect.poll(statusBar, { timeout: 3000 }).toBe('show');
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(statusBar, { timeout: 3000 }).toBe('hide');
    // Leave while still full screen (as a swipe back would): the unmount turns it off.
    await reader().getByTestId('manga-reader-back').evaluate((b) => (b as HTMLElement).click());
    await reader().waitFor({ state: 'detached', timeout: 5000 });
    await expect.poll(statusBar, { timeout: 3000 }).toBe('show');
    expect(homeIndicator()).toBe(false);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
