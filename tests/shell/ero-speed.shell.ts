/**
 * ERO speed pass (2026-12-12), in the built UI + core (PC shell, personal flavor) on the synthetic galleries of
 * tests/crawler/fake-gallery.ts with a slow simulated site (every list or post page 2.5 s, every video lookup 3 s; demo
 * data only, never a real site):
 *   - reopened an hour later, ERO Home draws its grid and Watch card from the device before the site has answered one
 *     page (media/service.ts homeCached → net/result-cache.ts), then reads the site underneath and stays put (no jump,
 *     scroll kept);
 *   - while Home is on screen the Watch feed's first reel is looked up in the background (media.warmVideo), so Play
 *     shows a playable video sooner than one site lookup;
 *   - Settings › Storage › Clear Cache empties what was kept: the next reopen waits for the site again.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let env: CrawlEnv;
const PAGE_MS = 2500;
const LOOKUP_MS = 3000;
const page = () => env.page;
const pane = '.section-pane.is-active';
const TILE = `${pane} .tn-eh-grid .tn-eh-tile[data-skey]`;
const DECK = `${pane} [data-eh="deck"] .c.front img`;
const FEED = '.tn-m-feedv.is-open';

/** The simulated site's delay per request (fake-gallery /api/list|post|resolve), 0 for everything else. */
function latency(url: string): number {
  if (url.includes('/api/resolve/')) return LOOKUP_MS;
  if (/\/api\/(list|post)\//.test(url)) return PAGE_MS;
  return 0;
}

async function closeSheets(): Promise<void> {
  for (let k = 0; k < 3 && (await page().locator('#overlay-root .sheet-body').count()) > 0; k++) {
    await page().keyboard.press('Escape');
    await page().waitForTimeout(400);
  }
}

/** Kill and reopen the app `advanceMs` later on ERO (memory gone, the core's files kept). */
async function reopen(advanceMs: number): Promise<number> {
  await page().waitForTimeout(2200); // kept answers reach the device 1.5 s after the last change
  await page().evaluate(() => localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ section: 'ero' })));
  await env.coldStart({ keepStore: true, advanceMs });
  return Date.now();
}

async function playVisible(): Promise<number> {
  const t0 = Date.now();
  await page().locator(`${pane} [data-testid="ero-home-play"]`).click({ timeout: 10_000 });
  await page().waitForFunction(
    (q) => [...document.querySelectorAll(q)].some((v) => { const r = v.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }),
    `${FEED} [data-slide] > video[src]`,
    { timeout: 30_000, polling: 25 },
  );
  return Date.now() - t0;
}

async function switchTo(id: string): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId(`section-${id}`).click();
  await page().locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
}

async function closeFeed(): Promise<void> {
  await page().locator(`${FEED} [data-fclose]`).click({ timeout: 5000 });
  await page().waitForTimeout(600);
}

describe('ERO speed: kept Home pages and the warmed first reel (PC shell, slow demo site)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-ero-speed');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1, latency, siteHttp: true });
    await env.prepare();
    await env.launch();
    await env.reset();
    await page().reload();
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    await page().waitForTimeout(800);
    await closeSheets();
  }, 240_000);

  afterAll(async () => {
    await env?.close();
  });

  it('first visit waits for the site; Watch opened once (its pages are kept too)', async () => {
    const t0 = Date.now();
    if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
    await page().getByTestId('section-ero').click();
    await page().locator(TILE).first().waitFor({ timeout: 30_000 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(PAGE_MS);
    await page().waitForTimeout(PAGE_MS * 3); // the "new" counts read their pages
    await playVisible();
    await page().waitForTimeout(1000);
    await closeFeed();
  }, 120_000);

  it('reopened an hour later: grid and Watch card from the device before the site answers, then it stays put', async () => {
    const t0 = await reopen(3_600_000);
    await page().locator(TILE).first().waitFor({ timeout: 30_000 });
    await page().locator(DECK).first().waitFor({ timeout: 5000 });
    const shown = Date.now() - t0;
    expect(shown).toBeLessThan(PAGE_MS);
    const before = await page().locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-skey')));
    expect(before.length).toBeGreaterThanOrEqual(6);
    // Scrolled a little while the site is read underneath: nothing jumps, nothing blanks.
    const scroller = page().locator(`${pane} [data-testid="screen-ero"] .screen-scroll`).first();
    await scroller.evaluate((el) => el.scrollBy(0, 30));
    const top = await scroller.evaluate((el) => el.scrollTop);
    await page().waitForTimeout(PAGE_MS * 2 + 1000);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBe(top);
    const after = await page().locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-skey')));
    expect(after.slice(0, before.length)).toEqual(before);
    expect(await page().locator(`${pane} .tn-eh-grid .tn-eh-tile.skel`).count()).toBe(0);
  }, 120_000);

  it('Play: the first reel was looked up while Home was on screen, so a video is ready sooner than one site lookup', async () => {
    // Home has been on screen for a few seconds (the previous test): the warm-up had time.
    const ms = await playVisible();
    expect(ms).toBeLessThan(LOOKUP_MS);
    await closeFeed();
  }, 60_000);

  it('another ERO tab or section in front: Home’s content leaves the page, then comes back whole at its place in that frame', async () => {
    const screen = `${pane} [data-testid="screen-ero"]`;
    const scroller = page().locator(`${screen} .screen-scroll`).first();
    await scroller.evaluate((el) => el.scrollTo(0, 240));
    const top = await scroller.evaluate((el) => el.scrollTop);
    expect(top).toBeGreaterThan(100);
    const keys = await page().locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-skey')));
    const onPage = (): Promise<{ nodes: number; imgs: number }> =>
      page().evaluate(() => {
        const s = document.querySelector('[data-testid="screen-ero"]');
        return { nodes: s?.querySelectorAll('*').length ?? 0, imgs: s?.querySelectorAll('img').length ?? 0 };
      });
    const shown = await onPage();
    await page().getByTestId('ero-tab-saved').last().click();
    await page().waitForTimeout(400);
    const parked = await onPage();
    expect(parked.imgs).toBe(0);
    expect(parked.nodes).toBeLessThan(shown.nodes / 4);
    // Back to Home: the grid and the scroll place are there before the next frame paints.
    const back = await page().evaluate(
      () =>
        new Promise<{ tiles: number; top: number }>((done) => {
          [...document.querySelectorAll<HTMLElement>('[data-testid="ero-tab-home"]')].pop()?.click();
          requestAnimationFrame(() => {
            const s = document.querySelector('.section-pane.is-active [data-testid="screen-ero"]');
            done({ tiles: s?.querySelectorAll('.tn-eh-grid .tn-eh-tile[data-skey]').length ?? 0, top: s?.querySelector('.screen-scroll')?.scrollTop ?? -1 });
          });
        }),
    );
    expect(back.tiles).toBe(keys.length);
    expect(back.top).toBe(top);
    expect(await page().locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-skey')))).toEqual(keys);
    // Another section in front: the same.
    await switchTo('novels');
    await page().waitForTimeout(400);
    expect((await onPage()).imgs).toBe(0);
    await switchTo('ero');
    await page().locator(TILE).first().waitFor({ timeout: 5000 });
    // The same tiles, not redrawn (a section opens on its page's top by design: app.tsx sectionHome).
    expect(await page().locator(TILE).evaluateAll((els) => els.map((e) => e.getAttribute('data-skey')))).toEqual(keys);
  }, 60_000);

  it('See All › Sources opens from its own script (ui-ero-lists.js)', async () => {
    await page().locator(`${pane} [data-testid="ero-home-sources-all"]`).click();
    await page().getByTestId('sources-list').last().waitFor({ timeout: 10_000 });
    expect(await page().evaluate(() => [...document.scripts].some((s) => s.src.endsWith('ui-ero-lists.js')))).toBe(true);
  }, 30_000);

  it('Settings › Storage › Clear Cache: the next reopen waits for the site again', async () => {
    await env.core.call('storage.clear', { category: 'cache' });
    const t0 = await reopen(60_000);
    await page().locator(TILE).first().waitFor({ timeout: 30_000 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(PAGE_MS);
  }, 120_000);
});
