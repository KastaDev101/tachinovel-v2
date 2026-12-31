/**
 * Manhwa › Browse, layout C (src/ui/manga/browse.tsx) in the built UI (PC shell, personal flavor, Demo Sources on:
 * made-up sources only, no site is contacted):
 * - the pinned group pills switch the whole scroll, each group keeping its scroll offset and loaded grid pages;
 * - the discovery home flows into "Everything in <group>", an endless grid that keeps loading pages;
 * - the header hides going down and comes back going up; the context bar shows in the grid;
 * - Spicy has no switch: the pill always shows, and an old stored "off" is ignored;
 * - pull to refresh reloads the picked group.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const pane = () => shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="manga-browse"]');
const screen = () => pane().getByTestId('screen-manga-browse');
const scroller = () => pane().locator('.screen-scroll');
const active = () => pane().locator('.mg-feed.is-active');
const pill = (g: string) => pane().locator(`[data-testid="manga-browse-pill"][data-group="${g}"]`);
const tiles = async (): Promise<number> => Number((await active().getByTestId('manga-everything-grid').getAttribute('data-tiles')) ?? '0');
const scrollTop = (): Promise<number> => scroller().evaluate((el) => el.scrollTop);

/**
 * A failed step's message with the scroller's recent history (CI hunt 12-12: once in 16 runs the ERO pill was hidden
 * when the last test began, i.e. the bar had hidden after the pull-to-refresh test): scroll positions, scrollTo calls
 * and the screen's data-bar / data-grid changes, newest last.
 */
async function explained(name: string, step: () => Promise<unknown>): Promise<void> {
  try {
    await step();
  } catch (err) {
    const d = await shell.page
      .evaluate(() => ({
        log: (window as unknown as { __mgLog?: string[] }).__mgLog?.slice(-80),
        now: Math.round(performance.now()),
        scrollTop: document.querySelector('.section-pane.is-active .tab-pane.is-active[data-tab="manga-browse"] .screen-scroll')?.scrollTop,
      }))
      .catch((e: unknown) => ({ error: String(e) }));
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n${name}: ${JSON.stringify(d)}`, { cause: err });
  }
}

/** Scrolls in steps (one scroll event each, like a finger), then lets the bar settle. */
async function scrollBy(dy: number, steps = 6): Promise<void> {
  for (let i = 0; i < steps; i++) {
    await scroller().evaluate((el, d) => (el.scrollTop += d), dy / steps);
    await shell.page.waitForTimeout(40);
  }
  await shell.page.waitForTimeout(250);
}

describe('Manhwa Browse, layout C (PC shell, demo sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-manga-browse');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
    await shell.page.getByTestId('manga-tab-browse').click();
    await active().getByTestId('manga-everything-grid').waitFor({ timeout: 15_000 });
    // Diagnostics for explained(): the scroller's positions (one per frame), scrollTo calls and the bar's state.
    await scroller().evaluate((sc) => {
      const w = window as unknown as { __mgLog: string[] };
      w.__mgLog = [];
      const L = (s: string): void => {
        w.__mgLog.push(`${Math.round(performance.now())} ${s}`);
        if (w.__mgLog.length > 400) w.__mgLog.splice(0, 100);
      };
      let raf = 0;
      sc.addEventListener('scroll', () => {
        if (!raf) raf = requestAnimationFrame(() => ((raf = 0), L(`top ${Math.round(sc.scrollTop)}`)));
      }, { passive: true });
      const scrollTo = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTo')?.value as (this: Element, ...a: unknown[]) => void;
      Element.prototype.scrollTo = function (this: Element, ...a: unknown[]): void {
        if (this === sc) L(`scrollTo ${JSON.stringify(a)}`);
        scrollTo.apply(this, a);
      };
      const scr = sc.closest('.screen');
      if (scr) new MutationObserver(() => L(`bar=${scr.getAttribute('data-bar') ?? '-'} grid=${scr.getAttribute('data-grid') ?? '-'}`)).observe(scr, { attributes: true, attributeFilter: ['data-bar', 'data-grid'] });
    });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('pills: General picked, VoiceOver labels with the selected state; ERO marked 18+', async () => {
    const tabs = pane().getByRole('tab');
    expect(await tabs.allTextContents()).toEqual(['General', 'Romance', 'Manga', 'Spicy']);
    expect(await pill('general').getAttribute('aria-selected')).toBe('true');
    expect(await pill('manga').getAttribute('aria-selected')).toBe('false');
    expect(await pill('ero').getAttribute('aria-label')).toBe('Spicy');
    const box = await pill('general').boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(36);
    // The home comes first, then the grid, in one scroll.
    await active().getByTestId('manga-hero').waitFor({ timeout: 8000 });
    await active().getByTestId('manga-row-popular').waitFor({ timeout: 8000 });
    await expect.poll(() => active().getByTestId('manga-everything').locator('.dc-row-title').textContent()).toBe('Everything in General');
  });

  it('the endless grid keeps loading pages as it nears the end', async () => {
    await expect.poll(tiles, { timeout: 10_000 }).toBeGreaterThan(0);
    const first = await tiles();
    // Down to the end, in steps, until the demo source runs out.
    for (let i = 0; i < 12 && !(await active().getByTestId('manga-everything-more').locator('.list-footnote').count()); i++) {
      await scroller().evaluate((el) => (el.scrollTop = el.scrollHeight));
      await shell.page.waitForTimeout(400);
    }
    await expect.poll(tiles, { timeout: 10_000 }).toBeGreaterThan(first);
    await expect.poll(() => active().getByTestId('manga-everything-more').textContent(), { timeout: 10_000 }).toContain('End of the list');
    // Windowed: the rows in the DOM are the ones near the screen, not all of them.
    const rendered = await active().locator('[data-testid="manga-everything-grid"] .grid-hit').count();
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThanOrEqual(await tiles());
  });

  it('the header hides going down, comes back going up; the context bar and back-to-top show in the grid', async () => {
    await scroller().evaluate((el) => (el.scrollTop = el.scrollHeight - el.clientHeight - 900));
    await shell.page.waitForTimeout(300);
    await scrollBy(400);
    expect(await screen().getAttribute('data-bar')).toBe('hidden');
    expect(await screen().getAttribute('data-grid')).toBe('');
    // Transform only: the pills slide up out of view.
    expect(await pane().locator('.navbar-accessory').evaluate((el) => getComputedStyle(el).transform)).not.toBe('none');
    await scrollBy(-120);
    expect(await screen().getAttribute('data-bar')).toBeNull();
    expect(await pane().getByTestId('manga-browse-context').isVisible()).toBe(true);
    expect(await pane().getByTestId('manga-browse-context').textContent()).toContain('Everything in General');
    expect(await pane().getByTestId('manga-browse-top').isVisible()).toBe(true);
    expect(await pane().getByTestId('manga-browse-search').isVisible()).toBe(true);
  });

  it('switching groups keeps each one where it was, with its loaded pages', async () => {
    await scroller().evaluate((el) => (el.scrollTop = 900));
    await shell.page.waitForTimeout(300);
    const generalTiles = await tiles();
    const at = await scrollTop();
    await pill('manga').click();
    await expect.poll(() => active().getAttribute('data-group')).toBe('manga');
    expect(await pill('manga').getAttribute('aria-selected')).toBe('true');
    expect(await scrollTop()).toBe(0);
    await active().getByTestId('manga-everything-grid').waitFor({ timeout: 15_000 });
    const ids = await active().locator('[data-testid="manga-row-popular"] [data-testid="manga-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => id.startsWith('demo-manga:'))).toBe(true);
    // Recommended for You is General's only.
    expect(await active().getByTestId('manga-row-recommended').count()).toBe(0);
    // Down (the bar hides), then a little back up to bring the pills back, like a finger would.
    await scrollBy(400);
    await scrollBy(-60);
    expect(await screen().getAttribute('data-bar')).toBeNull();
    const mangaAt = await scrollTop();
    await pill('general').click();
    await expect.poll(() => active().getAttribute('data-group')).toBe('general');
    expect(Math.abs((await scrollTop()) - at)).toBeLessThanOrEqual(1);
    expect(await tiles()).toBe(generalTiles);
    await pill('manga').click();
    await expect.poll(() => active().getAttribute('data-group')).toBe('manga');
    expect(Math.abs((await scrollTop()) - mangaAt)).toBeLessThanOrEqual(1);
    // Tapping the picked pill goes to the top of that group.
    await pill('manga').click();
    await expect.poll(scrollTop, { timeout: 3000 }).toBe(0);
    await pill('general').click();
  });

  it('a sideways swipe on the pill bar picks the next group', async () => {
    await expect.poll(() => active().getAttribute('data-group')).toBe('general');
    await pane().locator('.mg-pills').evaluate((el) => {
      const r = el.getBoundingClientRect();
      // Desktop WebKit has no Touch constructor: an event carrying the same touch lists.
      const fire = (type: string, touches: object[], changed: object[]): void => {
        const e = new Event(type, { bubbles: true });
        Object.defineProperties(e, { touches: { value: touches }, changedTouches: { value: changed } });
        el.dispatchEvent(e);
      };
      const t = (x: number): object => ({ identifier: 1, clientX: x, clientY: r.top + r.height / 2 });
      fire('touchstart', [t(300)], [t(300)]);
      fire('touchend', [], [t(200)]);
    });
    await expect.poll(() => active().getAttribute('data-group')).toBe('romance');
    await pill('general').click();
    await expect.poll(() => active().getAttribute('data-group')).toBe('general');
  });

  it('See All on a row jumps to the grid with that sort', async () => {
    await scroller().evaluate((el) => (el.scrollTop = 0));
    await shell.page.waitForTimeout(300);
    await active().getByTestId('manga-row-latest-more').click();
    await expect.poll(() => active().getByTestId('manga-everything-sort').getAttribute('data-sort')).toBe('latest');
    await expect.poll(() => screen().getAttribute('data-grid'), { timeout: 5000 }).toBe('');
    expect(await pane().getByTestId('manga-context-sort').getAttribute('data-sort')).toBe('latest');
  });

  it('pull to refresh reloads the picked group', async () => {
    await scroller().evaluate((el) => (el.scrollTop = 0));
    await shell.page.waitForTimeout(300);
    await active().getByTestId('manga-everything-grid').waitFor({ timeout: 15_000 });
    // The group's home goes back to loading (its hero placeholder shows) while it reloads.
    await active().evaluate((feed) => {
      const w = window as unknown as { __reloaded?: boolean };
      w.__reloaded = false;
      new MutationObserver(() => {
        if (feed.querySelector('[data-testid="manga-hero-loading"]')) w.__reloaded = true;
      }).observe(feed, { childList: true, subtree: true });
    });
    // Desktop WebKit can't overscroll: report the native bounce's negative scrollTop the screen reads.
    await scroller().evaluate((el) => {
      const real = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
      el.dispatchEvent(new Event('touchstart'));
      Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => -100, set: (v: number) => real?.set?.call(el, v) });
      el.dispatchEvent(new Event('scroll'));
      el.dispatchEvent(new Event('touchend'));
      delete (el as unknown as Record<string, unknown>).scrollTop;
    });
    await expect.poll(() => shell.page.evaluate(() => (window as unknown as { __reloaded?: boolean }).__reloaded), { timeout: 10_000 }).toBe(true);
    await active().getByTestId('manga-hero').waitFor({ timeout: 10_000 });
    await expect.poll(tiles, { timeout: 10_000 }).toBeGreaterThan(0);
  });

  it('Spicy has no switch: the pill stays and Settings offers nothing to turn it off', async () => {
    await explained('ero-pill', () => pill('ero').click());
    await expect.poll(() => active().getAttribute('data-group')).toBe('ero');
    expect(await active().getByTestId('manga-ero-note').isVisible()).toBe(true);
    await shell.page.getByTestId('manga-tab-more').click();
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="manga-more"]').getByTestId('manga-more-settings').click();
    const set = top().getByTestId('screen-settings-manga');
    await set.waitFor({ timeout: 5000 });
    await set.getByTestId('mangaset-categories').waitFor({ timeout: 5000 });
    expect(await set.getByTestId('mangaset-adult').count()).toBe(0);
    expect(await set.textContent()).not.toContain('Show Spicy');
    await top().locator('[data-testid="nav-back"]').first().click();
    await shell.page.waitForTimeout(450);
    await shell.page.getByTestId('manga-tab-browse').click();
    await expect.poll(() => pane().getByRole('tab').allTextContents(), { timeout: 15_000 }).toEqual(['General', 'Romance', 'Manga', 'Spicy']);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
