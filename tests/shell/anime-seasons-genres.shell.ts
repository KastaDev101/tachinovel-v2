/**
 * Anime, 2026-12-12 asks, in the built UI (PC shell, personal flavor, Demo Sources on: made-up sites, no site
 * contacted). The demo lists "Skybreaker" the way real sites do: six seasons/parts, a movie and an OVA as separate
 * catalogue titles (src/ui/anime/demo.ts), and "Skybreaker Academy", a different show sharing a word.
 *  1. One show, not seven: Browse and search show one Skybreaker tile ("4 Seasons · 2 Extras"); the
 *     series page has a season picker (Seasons, then Movies/OVAs) and opens on the season being watched; Skybreaker
 *     Academy stays its own show; History says which season.
 *  2. Genres as picture cards: Browse's row and the Genres screen (sections, a filter field), each card's cover a title
 *     with that genre.
 *  3. Endless rows: Trending Now keeps loading as it scrolls sideways; See All is an endless grid.
 * Screenshots (iPhone size, light + dark): docs/qa/2026-12-12/anime-genres/after-*.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, 'docs', 'qa', '2026-12-12', 'anime-genres');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="anime-${tab}"]`);

async function snap(name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await shell.page.emulateMedia({ colorScheme: scheme });
    await shell.page.waitForTimeout(300);
    await shell.page.screenshot({ path: path.join(shots, `after-${name}-${scheme}.png`) });
  }
}

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

const tileNames = (scope: ReturnType<typeof top>) => scope.locator('[data-testid="anime-tile"] .an-tile-title').allTextContents();

describe('Anime: one show per franchise, genre cards, endless rows (PC shell, demo)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-anime-seasons');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.anime.demoOn': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-anime').click();
    await shell.page.getByTestId('anime-tab-browse').click();
    await pane('browse').getByTestId('anime-discover').waitFor({ timeout: 10_000 });
  }, 180_000);

  afterAll(async () => {
    await shell?.close();
  });

  it('search shows Skybreaker once (all its parts are one show) and Skybreaker Academy apart', async () => {
    const b = pane('browse');
    await b.getByTestId('anime-search-input').fill('Skybreaker');
    await b.getByTestId('anime-search-input').press('Enter');
    const grid = top().getByTestId('anime-search-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(1);
    await shell.page.waitForTimeout(600);
    const names = await tileNames(top());
    // 8 catalogue titles of one show on each of two sites + a different show: two tiles.
    expect(names.filter((n) => n === 'Skybreaker')).toHaveLength(1);
    expect(names).toContain('Skybreaker Academy');
    expect(names.some((n) => /Season|Final|Movie|OVA/.test(n))).toBe(false);
    const sky = grid.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: /^Skybreaker$/ }) });
    expect(await sky.locator('.an-tile-sub').textContent()).toMatch(/^4 Seasons · 2 Extras$/);
    await snap('search-one-show');
  });

  it('the series page has a season picker in order, movies and OVAs apart, and opens on the first season', async () => {
    const grid = top().getByTestId('anime-search-grid');
    await grid.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: /^Skybreaker$/ }) }).first().click();
    const page = top().getByTestId('screen-anime-series');
    await page.waitFor({ timeout: 5000 });
    await expect.poll(() => page.getByTestId('anime-title').textContent(), { timeout: 5000 }).toBe('Skybreaker');
    const picker = page.getByTestId('anime-season-picker');
    await picker.waitFor({ timeout: 8000 });
    await expect.poll(() => page.getByTestId('anime-season-current').textContent(), { timeout: 5000 }).toBe('Season 1');
    const options = await picker.locator('option').allTextContents();
    expect(options.map((o) => o.trim())).toEqual(['Season 1', 'Season 2', 'Season 3', 'Season 3 · Part 2', 'Season 4 · The Final Season', 'Season 4 · The Final Season Part 2', 'Movie · Ember Gate', 'OVA']);
    expect(await picker.locator('optgroup').evaluateAll((els) => els.map((e) => e.getAttribute('label')))).toEqual(['Seasons', 'Movies', 'OVAs']);
    await picker.scrollIntoViewIfNeeded();
    await picker.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shell.page.waitForTimeout(500);
    await snap('series-season-picker');
    // Pick Season 2: its own episode list, the page stays the show.
    await picker.locator('select').selectOption({ label: 'Season 2' });
    await expect.poll(() => page.getByTestId('anime-season-current').textContent(), { timeout: 5000 }).toBe('Season 2');
    await expect.poll(() => page.locator('[data-testid="anime-episode-row"]').count(), { timeout: 5000 }).toBe(12);
    expect(await page.getByTestId('anime-title').textContent()).toBe('Skybreaker');
  });

  it('watching Season 2 makes the show open there next time, and History says "Season 2"', async () => {
    const page = top().getByTestId('screen-anime-series');
    await page.locator('[data-testid="anime-episode-row"]').nth(2).click();
    const p = top().getByTestId('anime-player');
    await p.waitFor({ timeout: 8000 });
    await shell.page.waitForTimeout(2500);
    await top().locator('[data-testid="anime-player-close"]').first().click();
    await shell.page.waitForTimeout(600);
    await back(); // series
    await back(); // search
    await pane('browse').getByTestId('anime-search-input').fill('Skybreaker');
    await pane('browse').getByTestId('anime-search-input').press('Enter');
    const grid = top().getByTestId('anime-search-grid');
    await grid.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: /^Skybreaker$/ }) }).first().click();
    const again = top().getByTestId('screen-anime-series');
    await expect.poll(() => again.getByTestId('anime-season-current').textContent(), { timeout: 8000 }).toBe('Season 2');
    await back();
    await back();
    await shell.page.getByTestId('anime-tab-history').click();
    const row = pane('history').locator('[data-testid="anime-history-row"]').first();
    await row.waitFor({ timeout: 5000 });
    expect(await row.locator('.an-lrow-title').textContent()).toBe('Skybreaker');
    expect(await row.locator('.an-lrow-sub').first().textContent()).toMatch(/^Season 2 · E3/);
    await shell.page.getByTestId('anime-tab-browse').click();
  });

  it('Browse: genres are picture cards with covers of titles in that genre; the header opens every genre', async () => {
    const b = pane('browse');
    await b.getByTestId('anime-search-input').fill('');
    await b.getByTestId('anime-search-input').blur();
    const row = b.getByTestId('anime-genres');
    await row.waitFor({ timeout: 8000 });
    const cards = row.locator('[data-testid="genre-card"]');
    await expect.poll(() => cards.count(), { timeout: 8000 }).toBeGreaterThan(4);
    expect(await b.locator('[data-testid="discover-genre-chip"]').count()).toBe(0);
    // Most cards have a cover (all those whose genre a loaded title has).
    await expect.poll(() => row.locator('[data-testid="genre-card"][data-art="1"]').count(), { timeout: 8000 }).toBeGreaterThan(3);
    await row.scrollIntoViewIfNeeded();
    await shell.page.waitForTimeout(700);
    await snap('browse-genre-row');
    await b.getByTestId('anime-genres-more').click();
    const g = top().getByTestId('screen-anime-genres');
    await g.waitFor({ timeout: 5000 });
    // The sections fill in once the sources' genre lists and the watch history have loaded.
    await expect.poll(() => g.locator('.gb-section-title').allTextContents(), { timeout: 8000 }).toEqual(expect.arrayContaining(['For You', 'Popular']));
    expect((await g.locator('.gb-section-title').allTextContents())[0]).toBe('For You');
    // Every genre once.
    const names = await g.locator('[data-testid="genre-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre')));
    expect(new Set(names).size).toBe(names.length);
    await expect.poll(() => g.locator('[data-testid="genre-card"][data-art="1"]').count(), { timeout: 8000 }).toBe(names.length);
    await shell.page.waitForTimeout(700);
    await snap('genres-screen');
    // The filter field.
    await g.getByTestId('anime-genres-browse-search').fill('hor');
    await expect.poll(() => g.locator('[data-testid="genre-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre'))), { timeout: 3000 }).toEqual(['Horror']);
    await snap('genres-filter');
    await g.locator('[data-testid="genre-card"][data-genre="Horror"]').click();
    const grid = top().getByTestId('anime-genre-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThan(1);
    await back();
    await back();
  });

  it('Trending Now keeps loading as it scrolls sideways (the demo sites page 10 at a time); See All is endless', async () => {
    const row = pane('browse').getByTestId('anime-row-trending');
    const tiles = row.locator('[data-testid="anime-tile"]');
    await expect.poll(() => tiles.count(), { timeout: 8000 }).toBeGreaterThan(5);
    const first = await tiles.count();
    for (let i = 0; i < 6; i++) {
      await row.locator('.dc-hrow').evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
      await shell.page.waitForTimeout(500);
    }
    await expect.poll(() => tiles.count(), { timeout: 8000 }).toBeGreaterThan(first);
    const names = await tileNames(row);
    expect(new Set(names).size).toBe(names.length);
    await row.getByTestId('anime-row-trending-more').click();
    const feed = top().getByTestId('anime-feed-grid');
    await expect.poll(() => feed.locator('[data-testid="anime-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(5);
    await back();
  });
});
