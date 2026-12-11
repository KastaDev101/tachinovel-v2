/**
 * Manhwa reader extras in the built UI (PC shell, iPhone touch emulation, Demo Sources: generated pages, no site is
 * contacted): webtoon auto-scroll (start, a real touchscreen tap pauses and it STAYS paused, a tap resumes, a held
 * finger holds it, Stop), the paged Scale modes, background and the page number.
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

    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(autoMode, { timeout: 3000 }).toBe('paused');
    await reader().getByTestId('manga-auto-stop').click();
    await expect.poll(autoMode, { timeout: 3000 }).toBe('off');
  });

  it('page number shows while the bars are hidden; white background', async () => {
    await pick('manga-bg', 'white');
    await expect.poll(() => reader().getAttribute('data-bg'), { timeout: 3000 }).toBe('white');
    expect(await reader().evaluate((e) => getComputedStyle(e).backgroundColor)).toMatch(/255, 255, 255/);
    const c = center();
    await shell.page.touchscreen.tap(c.x, c.y);
    await expect.poll(bars, { timeout: 3000 }).toBe(false);
    await expect.poll(() => reader().getByTestId('manga-page-number').textContent(), { timeout: 3000 }).toMatch(/^\d+ \/ \d+$/);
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

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
