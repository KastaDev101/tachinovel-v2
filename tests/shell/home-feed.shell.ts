/**
 * Settings › ERO › Home Feed (owner, 2026-12-11): per gallery source a Videos and a Photos toggle decide what it adds
 * to ERO › Home's endless merged grid (New Today / Earlier, its Watch card art, the "N new" it reads); it stays
 * everywhere else. Proven in the built UI + core (PC shell, personal flavor) on the synthetic galleries of
 * tests/crawler/fake-gallery.ts (demo data only; post n there: photo set when n % 3 = 0, else a video, with photos
 * too when n is odd):
 *   - Settings › ERO › Home Feed lists every source with both pills on and the footer note;
 *   - Gallery One › Videos off → its video-only posts leave the grid, its photo sets stay; its own page and Search All
 *     still list its videos; the core stored { videos: false, photos: true };
 *   - Photos off too → none of its posts in the grid, "Hidden from Home" on its card and in Sources › See All;
 *   - every source off → "All sources are hidden from the Home Feed", whose button opens the Home Feed screen;
 *   - both back on → everything is back.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let env: CrawlEnv;

const ONE = 'qa-gallery-one';
const TWO = 'qa-gallery-two';
const page = () => env.page;
const home = () => page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]');
const top = () => page().locator('.tn-v.is-open').last();
interface Tile {
  src: string;
  n: number;
  hv: boolean;
}
const tiles = (): Promise<Tile[]> =>
  home()
    .locator('[data-testid="ero-home-new"] .tn-eh-tile[data-skey]')
    .evaluateAll((els) =>
      els.map((e) => {
        const [src = '', id = ''] = (e.getAttribute('data-skey') ?? '').split('|');
        return { src, n: Number(id.slice(1)), hv: e.getAttribute('data-hv') === '1' };
      }),
    );
const gridSources = async (): Promise<string[]> => [...new Set((await tiles()).map((t) => t.src))].sort();
const cardLine = async (id: string): Promise<string> => ((await home().locator(`[data-media-src="${id}"] [data-ehsrcnew]`).textContent()) ?? '').trim();
const subtitle = async (): Promise<string> => ((await home().getByTestId('ero-home-subtitle').textContent()) ?? '').trim();
const homeChoice = async (id: string): Promise<unknown> => (await env.core.call<{ home: Record<string, unknown> }>('media.prefs')).home[id];

async function openEro(): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId('section-ero').click();
  await home().locator(`[data-media-src="${ONE}"]`).waitFor({ timeout: 15_000 });
}

const LINE = /new|Up to date|Hidden from Home/;
/** The grid has answered from every source in it (tiles drawn and every card has its line). */
async function gridReady(): Promise<void> {
  await home().locator('[data-testid="ero-home-new"] .tn-eh-tile[data-skey]').first().waitFor({ timeout: 15_000 });
  await expect.poll(async () => LINE.test(await cardLine(ONE)) && LINE.test(await cardLine(TWO)), { timeout: 15_000 }).toBe(true);
  await page().waitForTimeout(1200); // the first round's late sources
}

/** ERO › Home › ⋯ › Gallery Settings (Settings › ERO) › Home Feed. */
async function openHomeFeed(): Promise<void> {
  env.answers.push(0); // the ⋯ sheet: Gallery Settings, Hidden, Add Source
  await home().locator('[data-ero-more]').click();
  await page().getByTestId('ero-home-feed').click();
  await top().getByTestId('home-feed-footer').waitFor({ timeout: 10_000 });
}
/** Back to the ERO Home from the Home Feed screen (the panel, then Settings › ERO). */
async function closeHomeFeed(): Promise<void> {
  await closeTop();
  await page().locator('.nav-root > .layer:last-child [data-testid="nav-back"]').click({ timeout: 3000 });
  await page().waitForTimeout(800);
}
async function setSwitch(id: string, kind: 'videos' | 'photos', on: boolean): Promise<void> {
  const sw = top().getByTestId(`home-feed-${id}-${kind}`);
  if ((await sw.getAttribute('aria-pressed')) !== String(on)) await sw.click();
  await expect.poll(async () => ((await homeChoice(id)) as Record<string, boolean> | undefined)?.[kind], { timeout: 5000 }).toBe(on);
  await page().waitForTimeout(400);
}

async function closeTop(): Promise<void> {
  await top().locator('.hd [data-act="close"]').first().click({ timeout: 3000 });
  await page().waitForTimeout(800);
}

describe('Home Feed settings (PC shell, demo galleries)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-home-feed');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
    await env.prepare();
    await env.launch();
    await env.reset();
    // As the sweep does: a reload, then any first-run sheet (What's New) is closed.
    await page().reload();
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    await page().waitForTimeout(800);
    for (let k = 0; k < 3 && (await page().locator('#overlay-root .sheet-body').count()) > 0; k++) {
      await page().keyboard.press('Escape');
      await page().waitForTimeout(400);
    }
  });

  afterAll(async () => {
    await env?.close();
  });

  it('starts with both sources in the grid, every kind', async () => {
    await openEro();
    await gridReady();
    expect(await gridSources()).toEqual([ONE, TWO]);
    const one = (await tiles()).filter((t) => t.src === ONE);
    expect(one.some((t) => t.hv) && one.some((t) => !t.hv)).toBe(true);
    expect(await cardLine(ONE)).toBe('4 new');
    expect(await subtitle()).toBe('2 sources · 4 new');
  });

  it('Settings › ERO › Home Feed: every source, Videos and Photos on, the footer note', async () => {
    await openHomeFeed();
    expect(await top().locator('[data-hfsrc] b').allTextContents()).toEqual(['Gallery One', 'Gallery Two']);
    expect(await top().locator('[data-hfstate]').allTextContents()).toEqual(['Everything', 'Everything']);
    for (const id of [ONE, TWO]) for (const k of ['videos', 'photos'] as const) expect(await top().getByTestId(`home-feed-${id}-${k}`).getAttribute('aria-pressed')).toBe('true');
    expect(((await top().getByTestId('home-feed-footer').textContent()) ?? '').trim()).toBe('Sources turned off still show in Search, their own page, Following and Saved.');
    // One place only: the Home's ⋯ sheet has no Home Feed item (it is in Settings › ERO).
    const sheet = env.nativeUi.filter((e) => e.kind === 'actionSheet').at(-1);
    expect(sheet?.actions?.map((x) => x.title)).toEqual(['Gallery Settings', 'Hidden', 'Add Source']);
  });

  it('Gallery One › Videos off: its video posts leave the grid, its photo sets stay', async () => {
    await setSwitch(ONE, 'videos', false);
    expect(await homeChoice(ONE)).toEqual({ videos: false, photos: true });
    expect(((await top().locator(`[data-hfsrc="${ONE}"] [data-hfstate]`).textContent()) ?? '').trim()).toBe('Photos only');
    await closeHomeFeed();
    await gridReady();
    const t = await tiles();
    const one = t.filter((x) => x.src === ONE);
    expect(one.length).toBeGreaterThan(0);
    expect(one.some((x) => !x.hv)).toBe(true);
    // Only photo sets and posts with a video AND photos (odd n in the fake gallery) may stay.
    expect(one.filter((x) => x.hv && x.n % 2 === 0)).toEqual([]);
    for (const x of one) expect(x.hv ? x.n % 2 === 1 : x.n % 3 === 0).toBe(true);
    // Gallery Two is untouched: still its videos.
    expect(t.some((x) => x.src === TWO && x.hv)).toBe(true);
    expect(await cardLine(ONE)).toMatch(/new|Up to date/);
  });

  it('its own page still lists its videos; Search All still finds them', async () => {
    await home().locator(`[data-media-src="${ONE}"]`).click();
    await top().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 15_000 });
    const labels = await top().locator('.tn-m-grid .tn-m-tile[data-post]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
    expect(labels.some((l) => l.includes(', video'))).toBe(true);
    await closeTop();
    await home().locator('[data-ero-search]').click();
    await page().waitForTimeout(800);
    await top().locator('[data-search]').fill('night');
    await top().locator('[data-search]').press('Enter');
    const row = top().locator('section[data-row]').filter({ hasText: 'Gallery One' });
    await row.locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 15_000 });
    expect(await row.locator('.tn-m-tile[data-post]').count()).toBeGreaterThan(0);
    await closeTop();
  });

  it('Photos off too: out of the grid, "Hidden from Home" on its card and in Sources › See All', async () => {
    await openHomeFeed();
    await setSwitch(ONE, 'photos', false);
    await closeHomeFeed();
    await gridReady();
    expect(await gridSources()).toEqual([TWO]);
    expect(await cardLine(ONE)).toBe('Hidden from Home');
    expect(await subtitle()).toBe('2 sources · 0 new');
    expect(await home().getByTestId('ero-home-play').count()).toBe(1); // Play still covers every source
    await home().getByTestId('ero-home-sources-all').click();
    await page().waitForTimeout(1000);
    expect(((await top().locator(`[data-ehls="${ONE}"] .tn-eh-lnew`).textContent()) ?? '').trim()).toBe('Hidden from Home');
    await closeTop();
  });

  it('every source off: a clear note whose button opens the Home Feed screen; both back on restores everything', async () => {
    await openHomeFeed();
    await setSwitch(TWO, 'videos', false);
    await setSwitch(TWO, 'photos', false);
    await closeHomeFeed();
    await home().getByTestId('ero-home-new-alloff').waitFor({ timeout: 10_000 });
    expect(await home().getByTestId('ero-home-new-alloff').textContent()).toContain('All sources are hidden from the Home Feed');
    expect(await tiles()).toEqual([]);
    await home().getByTestId('ero-home-feed-settings').click();
    await top().getByTestId('home-feed-footer').waitFor({ timeout: 10_000 });
    for (const id of [ONE, TWO]) {
      await setSwitch(id, 'videos', true);
      await setSwitch(id, 'photos', true);
    }
    await closeTop();
    await gridReady();
    expect(await gridSources()).toEqual([ONE, TWO]);
    expect((await tiles()).some((x) => x.src === ONE && x.hv && x.n % 2 === 0)).toBe(true);
    expect(await homeChoice(ONE)).toEqual({ videos: true, photos: true });
  });
});
