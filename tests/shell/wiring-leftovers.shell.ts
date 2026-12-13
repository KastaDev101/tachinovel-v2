/**
 * The wiring audit's leftovers (docs/qa/WIRING_2026-12-11.md), in the built UI (PC shell, personal flavor, demo
 * sources and the anime demo: made-up sites only, nothing is contacted), each proven where it acts:
 * - a Manhwa series page's genre chip opens the verified genre grid over its source's Browse group (not a text search);
 * - Add to Library's category picker puts the series in that category, and the Library's category tab lists it;
 * - the Browse Everything note counts the sources filling the grid;
 * - an Anime show's genre chip opens the anime genre grid; ⋯ › Skip Intros & Credits saves the show's own auto-skip;
 * - Settings › Library › Updates (Web Novels): Check in the Background / How Often / Only on Wi-Fi reach the core's
 *   settings file, the footer follows them, and a background run skips the novel check while it is off.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;
/** The native action sheet answers with these titles in turn (cancels when one isn't offered); every sheet is kept. */
let picks: string[] = [];
const sheets: string[][] = [];

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const mangaPane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const animePane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="anime-${tab}"]`);

/** Demo Manga (Browse group Manga) and Demo Webtoons (General) in the library; one category, "Weekly", empty. */
const DEMO_STATE = JSON.stringify({
  library: {
    'demo-manga:s2': { addedAt: 2, categoryIds: [] },
    'demo-webtoon:s0': { addedAt: 1, categoryIds: [] },
  },
  categories: [{ id: 'weekly', name: 'Weekly' }],
  read: {},
  history: [],
});

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

async function switchTo(section: 'novels' | 'manhwa' | 'anime'): Promise<void> {
  await shell.page.getByTestId('section-switcher').click();
  await shell.page.getByTestId(`section-${section}`).click();
}

describe('wiring leftovers (PC shell, demo sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-wiring-leftovers');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: {
        routes: {},
        ui: {
          actionSheet: (json, cb) => {
            const titles = (JSON.parse(json) as { actions: { title: string }[] }).actions.map((a) => a.title);
            sheets.push(titles);
            const want = picks.shift() ?? '';
            setImmediate(() => cb(null, titles.indexOf(want)));
          },
        },
      },
      initStorage: {
        'tachinovel.v2.manga.demoOn': '1',
        'tachinovel.v2.manga.demo': DEMO_STATE,
        'tachinovel.v2.anime.demoOn': '1',
        'tachinovel.v2.readerTips': '1',
      },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('Web Novels › Settings › Library › Updates: background switch, interval and Wi-Fi reach the core and the background run', async () => {
    const file = path.join(shell.core.dir, 'icloud', 'TachiNovel', 'novels', 'update-settings.json');
    const saved = (): Record<string, unknown> | null => {
      try {
        return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      } catch {
        return null;
      }
    };
    await shell.page.getByTestId('tab-more').click();
    await shell.page.getByTestId('more-library').click();
    const page = top().getByTestId('screen-library-settings');
    await page.waitFor({ timeout: 5000 });
    const enabled = page.getByTestId('novel-upd-enabled');
    await enabled.waitFor({ timeout: 5000 });
    // Default: on, every 4 hours (as before the setting existed).
    await expect.poll(() => page.getByTestId('novel-upd-interval').locator('select').inputValue(), { timeout: 5000 }).toBe('4');
    await expect.poll(() => page.locator('.group-footer').allTextContents().then((t) => t.join(' ')), { timeout: 5000 }).toContain('every 4 hours at most');

    await page.getByTestId('novel-upd-interval').locator('select').selectOption('12');
    await expect.poll(() => saved()?.['intervalHours'], { timeout: 5000 }).toBe(12);
    await page.getByTestId('novel-upd-wifi').click();
    await expect.poll(() => saved()?.['wifiOnly'], { timeout: 5000 }).toBe(true);
    await expect.poll(() => page.textContent(), { timeout: 5000 }).toContain('every 12 hours at most, on Wi-Fi only');
    // The next background run is asked for no sooner than the soonest section due (novels: never ran = now → 1 h floor).
    expect((await shell.core.call<{ refreshHours: number }>('updates.refreshPlan')).refreshHours).toBeGreaterThanOrEqual(1);
    // Wi-Fi only on cellular: the novel check is skipped.
    expect(await shell.core.call<{ checked: boolean }>('updates.backgroundCheck', { budgetMs: 5000, network: 'cellular' })).toMatchObject({ checked: false });

    await enabled.click();
    await expect.poll(() => saved()?.['enabled'], { timeout: 5000 }).toBe(false);
    await expect.poll(() => page.getByTestId('novel-upd-interval').count(), { timeout: 5000 }).toBe(0);
    await expect.poll(() => page.textContent(), { timeout: 5000 }).toContain('Background checks are off');
    expect(await shell.core.call<{ checked: boolean }>('updates.backgroundCheck', { budgetMs: 5000, network: 'wifi' })).toMatchObject({ checked: false });

    await enabled.click();
    await expect.poll(() => saved()?.['enabled'], { timeout: 5000 }).toBe(true);
    const r = await shell.core.call<{ checked: boolean; refreshHours: number }>('updates.backgroundCheck', { budgetMs: 5000, network: 'wifi' });
    expect(r.checked).toBe(true);
    // It just ran: the novels are due again in 12 hours (Manhwa / Anime may be due sooner).
    expect(r.refreshHours).toBeLessThanOrEqual(12);
    await back();
  });

  it('Manhwa: a genre chip opens the genre grid of its source group; Add to Library puts it in the picked category tab', async () => {
    await switchTo('manhwa');
    await mangaPane('library').getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    const tile = mangaPane('library').locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-manga:s2"]');
    // The Default tab holds both series.
    await mangaPane('library').getByTestId('manga-category-default').click();
    await tile.waitFor({ timeout: 10_000 });
    await tile.click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 5000 });
    const chip = s.getByTestId('manga-series-genre').first();
    await chip.waitFor({ timeout: 5000 });
    const genre = (await chip.getAttribute('data-genre-name')) ?? '';
    await chip.click();
    const g = top().getByTestId('screen-manga-genre');
    await g.waitFor({ timeout: 5000 });
    expect(await g.locator('.navbar-title').first().textContent()).toBe(genre);
    const keys = (): Promise<string[]> => g.locator('[data-testid="manga-grid-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
    await expect.poll(async () => (await keys()).length, { timeout: 10_000 }).toBeGreaterThan(0);
    // Browse is on General (Demo Webtoons), yet the chip of a Demo Manga series asks its own group's sources.
    expect((await keys()).every((k) => k.startsWith('demo-manga:'))).toBe(true);
    expect(await top().getByTestId('screen-manga-search').count()).toBe(0);
    await back();

    // Remove, then Add to Library: the sheet asks; pick Weekly; the Library's Weekly tab lists it.
    const toggle = s.getByTestId('manga-library-toggle');
    await toggle.click();
    await expect.poll(() => toggle.getAttribute('aria-pressed'), { timeout: 5000 }).toBe('false');
    await toggle.click();
    const sheet = shell.page.getByTestId('manga-category-sheet');
    const weekly = sheet.locator('[data-testid="manga-category-option"]', { hasText: 'Weekly' });
    await weekly.waitFor({ timeout: 5000 });
    if ((await weekly.getAttribute('aria-checked')) !== 'true') await weekly.click();
    await sheet.getByTestId('manga-category-save').click();
    await expect.poll(() => toggle.getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');
    await back();
    const weeklyTab = mangaPane('library').getByTestId('manga-category-weekly');
    await weeklyTab.click();
    await expect.poll(() => weeklyTab.textContent(), { timeout: 5000 }).toContain('1');
    const lib = (): Promise<string[]> => mangaPane('library').locator('[data-testid="manga-library-grid"] .grid-hit').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
    await expect.poll(lib, { timeout: 5000 }).toEqual(['demo-manga:s2']);
    await mangaPane('library').getByTestId('manga-category-default').click();
    await expect.poll(lib, { timeout: 5000 }).toEqual(['demo-webtoon:s0']);
  });

  it('Manhwa Browse: the Everything note counts the sources filling the grid', async () => {
    await shell.page.getByTestId('manga-tab-browse').click();
    const note = mangaPane('browse').getByTestId('manga-everything-note');
    // General: only Demo Webtoons (Demo Manga is in Manga, Demo Full Color in Romance / 18+).
    await expect.poll(() => note.textContent(), { timeout: 15_000 }).toBe('From 1 source · keeps going as you scroll');
  });

  it('Anime: a genre chip opens the genre grid; ⋯ › Skip Intros & Credits saves the show’s own auto-skip', async () => {
    await switchTo('anime');
    await shell.page.getByTestId('anime-tab-browse').click();
    const input = animePane('browse').getByTestId('anime-search-input');
    await input.fill('Iron Lantern');
    await input.press('Enter');
    const found = top().getByTestId('screen-anime-search');
    await found.waitFor({ timeout: 5000 });
    const tile = found.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: /^Iron Lantern$/ }) }).first();
    await tile.waitFor({ timeout: 8000 });
    await tile.click();
    const s = top().getByTestId('screen-anime-series');
    await s.waitFor({ timeout: 5000 });

    const chip = s.getByTestId('anime-series-genre').filter({ hasText: 'Supernatural' });
    await chip.waitFor({ timeout: 8000 });
    await chip.click();
    const g = top().getByTestId('screen-anime-genre');
    await g.waitFor({ timeout: 5000 });
    expect(await g.locator('.navbar-title').first().textContent()).toBe('Supernatural');
    await expect.poll(() => g.locator('[data-testid="anime-tile"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    expect(await top().getByTestId('screen-anime-source').count()).toBe(0);
    await back();

    const prefs = (): Promise<Record<string, { autoSkip?: boolean }>> =>
      shell.page.evaluate(() => (JSON.parse(localStorage.getItem('tachinovel.v2.anime.demo.fs:synced/anime/prefs.json') ?? '{}') as { series?: Record<string, { autoSkip?: boolean }> }).series ?? {});
    const skipOf = async (): Promise<boolean | undefined> => Object.values(await prefs()).find((p) => 'autoSkip' in p)?.autoSkip;
    sheets.length = 0;
    picks = ['Skip Intros & Credits: Setting (Off)…', 'On for This Show'];
    await s.getByTestId('anime-series-more').click();
    await expect.poll(skipOf, { timeout: 5000 }).toBe(true);
    expect(sheets[1]?.[0]).toBe('Use Setting (Off) ✓');
    // The ⋯ row now shows the show's own choice; Use Setting clears it.
    picks = ['Skip Intros & Credits: On…', 'Use Setting (Off)'];
    await s.getByTestId('anime-series-more').click();
    await expect.poll(async () => Object.values(await prefs()).some((p) => 'autoSkip' in p), { timeout: 5000 }).toBe(false);
    expect(sheets.some((t) => t.includes('Skip Intros & Credits: On…'))).toBe(true);
    await back();
    await back();
  });
});
