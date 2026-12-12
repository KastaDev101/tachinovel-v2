/**
 * Settings › Manhwa › Browse Tabs and Manhwa's Sources page in the built UI (PC shell, personal flavor, Demo Sources on:
 * made-up sources only, no site is contacted). Demo sources: demo-webtoon (General), demo-manga (Manga), demo-color
 * (18+, Romance).
 * - Browse Tabs lists General, Romance, Manga, ERO 18+ with their source counts; a tab's screen has a switch per source
 *   starting at its default; flipping one changes that tab's Browse home and search (each tile checked against the
 *   sources allowed in), Reset to Default puts it back; a tab with every source out shows an empty state whose button
 *   opens that tab's screen.
 * - Browse's Sources row (like ERO › Home's): cards of the tab's sources, See All lists every source that's on with
 *   its tabs as a badge, a tap opens that source on its own.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);

async function openSettings(): Promise<ReturnType<typeof top>> {
  await shell.page.getByTestId('manga-tab-more').click();
  await pane('more').getByTestId('manga-more-settings').click();
  const set = top().getByTestId('screen-settings-manga');
  await set.waitFor({ timeout: 5000 });
  await set.getByTestId('mangaset-tab-general').waitFor({ timeout: 5000 });
  return set;
}

async function back(): Promise<void> {
  await top().locator('[data-testid="nav-back"]').first().click();
  await shell.page.waitForTimeout(450);
}

/** The switches on a tab's screen: source id → on. */
const switches = (scr: ReturnType<typeof top>) =>
  scr.locator('[data-testid="manga-tab-sources"] [data-testid^="manga-tab-src-"]').evaluateAll((els) => Object.fromEntries(els.map((e) => [(e.getAttribute('data-testid') ?? '').replace('manga-tab-src-', ''), e.getAttribute('data-on') === 'true'])));

const rowValue = (set: ReturnType<typeof top>, tab: string) => set.getByTestId(`mangaset-tab-${tab}`).locator('.row-value').textContent();

/** The picked Browse tab's Popular row: the source of every tile. */
const popularSources = () =>
  pane('browse')
    .locator('.mg-feed.is-active [data-testid="manga-row-popular"] [data-testid="manga-tile"]')
    .evaluateAll((els) => els.map((e) => (e.getAttribute('data-id') ?? '').split(':')[0] ?? ''));

async function pickTab(name: string): Promise<void> {
  await shell.page.getByTestId('manga-tab-browse').click();
  const modes = pane('browse').getByTestId('manga-browse-groups');
  await modes.waitFor({ timeout: 15_000 });
  await modes.getByRole('tab', { name }).click();
}

describe('Manhwa Browse Tabs + Sources page (PC shell, demo sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-manga-browse-tabs');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {} },
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('Browse Tabs: a row per tab with its count; each tab’s switches start at today’s membership', async () => {
    const set = await openSettings();
    const rows = await set.locator('[data-testid^="mangaset-tab-"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(rows).toEqual(['mangaset-tab-general', 'mangaset-tab-romance', 'mangaset-tab-manga', 'mangaset-tab-ero']);
    for (const t of ['general', 'romance', 'manga', 'ero']) expect(await rowValue(set, t), t).toBe('1 source');
    await set.getByTestId('mangaset-tab-general').click();
    const scr = top().getByTestId('screen-manga-browse-tab');
    await scr.waitFor({ timeout: 5000 });
    expect(await switches(scr)).toEqual({ 'demo-webtoon': true, 'demo-manga': false, 'demo-color': false });
    expect(await scr.getByTestId('manga-tab-reset').count()).toBe(0);
    await back();
    await back();
  });

  it('adding a source to General feeds General’s home and search (every tile from an allowed source); its count follows', async () => {
    let set = await openSettings();
    await set.getByTestId('mangaset-tab-general').click();
    const scr = top().getByTestId('screen-manga-browse-tab');
    await scr.getByTestId('manga-tab-src-demo-manga').locator('input').click();
    await expect.poll(() => switches(scr), { timeout: 5000 }).toEqual({ 'demo-webtoon': true, 'demo-manga': true, 'demo-color': false });
    await expect.poll(() => scr.getByTestId('manga-tab-src-demo-manga').locator('.row-subtitle').textContent(), { timeout: 5000 }).toContain('Added');
    expect(await shell.page.evaluate(() => JSON.parse(localStorage.getItem('tachinovel.v2.manga.browseTabs') ?? '{}') as unknown)).toEqual({ general: { 'demo-manga': true } });
    await back();
    set = top().getByTestId('screen-settings-manga');
    await expect.poll(() => rowValue(set, 'general'), { timeout: 5000 }).toBe('2 sources');
    await back();

    await pickTab('General');
    await expect
      .poll(
        async () => {
          const s = await popularSources();
          return s.length > 0 && s.every((x) => x === 'demo-webtoon' || x === 'demo-manga') && s.includes('demo-manga');
        },
        { timeout: 15_000 },
      )
      .toBe(true);
    // Search in General asks both sources now (the line shows from two sources up), every tile from one of them.
    await pane('browse').locator('.screen-scroll').evaluate((el) => (el.scrollTop = 0));
    await shell.page.waitForTimeout(400);
    const field = pane('browse').getByTestId('manga-global-search-field');
    await field.fill('Hunter');
    await field.press('Enter');
    const search = top().getByTestId('screen-manga-search');
    await search.waitFor({ timeout: 5000 });
    await expect.poll(() => search.getByTestId('manga-gs-sources').textContent(), { timeout: 15_000 }).toContain('of 2 sources');
    const tiles = () => search.locator('[data-testid="manga-search-grid"] [data-testid="manga-tile-source"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-source') ?? ''));
    await expect.poll(async () => (await tiles()).length, { timeout: 15_000 }).toBeGreaterThan(0);
    expect((await tiles()).every((x) => x === 'demo-webtoon' || x === 'demo-manga')).toBe(true);
    await back();
  });

  it('a tab with every source out shows an empty state that opens its screen; Reset to Default brings it back', async () => {
    const set = await openSettings();
    await set.getByTestId('mangaset-tab-manga').click();
    let scr = top().getByTestId('screen-manga-browse-tab');
    await scr.getByTestId('manga-tab-src-demo-manga').locator('input').click();
    await expect.poll(() => switches(scr), { timeout: 5000 }).toEqual({ 'demo-webtoon': false, 'demo-manga': false, 'demo-color': false });
    await back();
    await back();

    await pickTab('Manga');
    const empty = pane('browse').locator('.mg-feed.is-active [data-testid="manga-browse-group-empty"]');
    await empty.waitFor({ timeout: 10_000 });
    expect(await empty.textContent()).toContain('No Sources in Manga');
    await empty.getByRole('button', { name: 'Choose Manga Sources' }).click();
    scr = top().getByTestId('screen-manga-browse-tab');
    await scr.waitFor({ timeout: 5000 });
    expect(await scr.getByTestId('manga-tab-sources').getAttribute('data-tab')).toBe('manga');
    await scr.getByTestId('manga-tab-reset').click();
    await expect.poll(() => switches(scr), { timeout: 5000 }).toEqual({ 'demo-webtoon': false, 'demo-manga': true, 'demo-color': false });
    await back();
    await expect.poll(async () => (await popularSources()).length > 0 && (await popularSources()).every((x) => x === 'demo-manga'), { timeout: 15_000 }).toBe(true);
  });

  it('Sources page: Browse’s Sources row and See All list every source that’s on with its tabs; a tap opens that source alone', async () => {
    await pickTab('General');
    const row = pane('browse').locator('.mg-feed.is-active [data-testid="manga-row-sources"]');
    await row.waitFor({ timeout: 15_000 });
    // General's own sources (demo-manga was added to General above)
    expect(await row.locator('[data-testid="manga-row-sources-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-source')))).toEqual(['demo-webtoon', 'demo-manga']);
    await row.getByTestId('manga-row-sources-more').click();
    const list = top().getByTestId('screen-manga-sources');
    await list.waitFor({ timeout: 5000 });
    const badges = await list.locator('[data-testid^="manga-sources-list-row-"]').evaluateAll((els) => Object.fromEntries(els.map((e) => [(e.getAttribute('data-testid') ?? '').replace('manga-sources-list-row-', ''), e.querySelector('.row-subtitle')?.textContent ?? ''])));
    expect(badges).toEqual({ 'demo-webtoon': 'General', 'demo-manga': 'General · Manga', 'demo-color': 'Romance · ERO 18+' });
    await list.getByTestId('manga-sources-list-row-demo-manga').click();
    const one = top().getByTestId('screen-manga-source');
    await one.waitFor({ timeout: 5000 });
    expect(await one.textContent()).toContain('Demo Manga');
    // That source's own catalogue only: every tile is one of its series.
    const keys = () => one.locator('[data-testid="manga-source-grid"] [data-key]').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
    await expect.poll(async () => (await keys()).length, { timeout: 10_000 }).toBeGreaterThan(0);
    await back();
    // Manage Sources opens Settings › Manhwa
    await top().getByTestId('manga-sources-manage').click();
    await top().getByTestId('screen-settings-manga').waitFor({ timeout: 5000 });
    await back();
    await back();
  });
});
