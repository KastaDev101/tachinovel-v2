/**
 * Anime select mode, episode bookmarks / range select and migration in the built UI (PC shell, personal flavor, the
 * anime demo: two made-up sites run by the real engine on browser storage, no site is contacted):
 * - library select mode: count title, All / Invert, Unwatched, Remove with Undo, long-press enters it;
 * - a show: bookmark an episode (long-press menu), the Bookmarked filter, Select then a long-press range, Mark as Watched;
 * - Migrate: search the other sites for the show, preview what carries, Migrate opens it on the new site.
 * Screenshots: .cache/shell-shots/sections/anime-select-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;
/** The native action sheet answers with this title (cancels when it isn't offered). */
let pick = '';
/** The show the series and migrate tests work on (its tile id = its library key). */
let first = '';
const libraryKeys = (): Promise<string[]> =>
  shell.page.evaluate(() => Object.keys((JSON.parse(localStorage.getItem('tachinovel.v2.anime.demo.fs:synced/anime/library.json') ?? '{}') as { entries?: Record<string, unknown> }).entries ?? {}));

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="anime-${tab}"]`);
const tiles = () => pane('library').locator('[data-testid="anime-library-grid"] [data-testid="anime-tile"]');
const libTitle = () => pane('library').locator('.navbar-title').first().textContent();
const libIds = () => tiles().evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));

async function longPress(target: ReturnType<typeof top>): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await shell.page.waitForTimeout(400);
  const box = await target.boundingBox();
  if (!box) throw new Error('nothing to press');
  await shell.page.mouse.move(box.x + Math.min(40, box.width / 2), box.y + Math.min(20, box.height / 2));
  await shell.page.mouse.down();
  await shell.page.waitForTimeout(700);
  await shell.page.mouse.up();
}

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

describe('Anime select mode, bookmarks and migration (PC shell, demo sites)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-anime-select');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: {
        routes: {},
        ui: {
          actionSheet: (json, cb) => {
            const titles = (JSON.parse(json) as { actions: { title: string }[] }).actions.map((a) => a.title);
            setImmediate(() => cb(null, titles.indexOf(pick)));
          },
        },
      },
      // Added shows go to Plan to Watch: the library opens on that list.
      initStorage: { 'tachinovel.v2.anime.demoOn': '1', 'tachinovel.v2.anime.libraryList': 'planning' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-anime').click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('two shows both demo sites list go into the library (Browse search)', async () => {
    await shell.page.getByTestId('anime-tab-browse').click();
    for (const name of ['Iron Lantern', 'Midnight Relay']) {
      const input = pane('browse').getByTestId('anime-search-input');
      await input.fill(name);
      await input.press('Enter');
      const found = top().getByTestId('screen-anime-search');
      await found.waitFor({ timeout: 5000 });
      const tile = found.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: new RegExp(`^${name}$`) }) });
      await tile.first().waitFor({ timeout: 8000 });
      await tile.first().click();
      const s = top().getByTestId('screen-anime-series');
      await s.waitFor({ timeout: 5000 });
      await s.getByTestId('anime-library-toggle').click();
      await expect.poll(() => s.getByTestId('anime-library-toggle').getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');
      await back();
      await back();
    }
    await shell.page.getByTestId('anime-tab-library').click();
    await expect.poll(() => tiles().count(), { timeout: 10_000 }).toBe(2);
  });

  it('library select mode: count, All / Invert, Unwatched, Remove with Undo, long-press enters it', async () => {
    const lib = pane('library');
    await lib.getByTestId('anime-library-select').click();
    await lib.getByTestId('anime-select-toolbar').waitFor({ timeout: 5000 });
    await expect.poll(() => shell.page.locator('nav.tabbar').getAttribute('class'), { timeout: 5000 }).toContain('is-hidden');
    await expect.poll(libTitle, { timeout: 5000 }).toBe('Select Shows');
    await lib.getByTestId('anime-select-all').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('2 Selected');
    await lib.getByTestId('anime-select-invert').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('Select Shows');
    await tiles().nth(0).click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-library.png') });
    await lib.getByTestId('anime-sel-unwatched').click();
    await shell.page.getByTestId('toast').waitFor({ timeout: 5000 });
    await expect.poll(() => lib.getByTestId('anime-select-toolbar').count(), { timeout: 5000 }).toBe(0);

    const removed = (await libIds())[1] ?? '';
    await longPress(tiles().nth(1));
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await lib.getByTestId('anime-sel-remove').click();
    await expect.poll(libIds, { timeout: 5000 }).not.toContain(removed);
    await shell.page.getByTestId('toast-undo').click();
    await expect.poll(libIds, { timeout: 5000 }).toContain(removed);
  });

  it('a show: bookmark an episode, the Bookmarked filter, Select then a long-press range, Mark as Watched', async () => {
    first = (await libIds())[0] ?? '';
    await pane('library').locator(`[data-testid="anime-library-grid"] [data-id="${first}"]`).click();
    const s = top().getByTestId('screen-anime-series');
    await s.waitFor({ timeout: 5000 });
    const rows = s.locator('[data-testid="anime-episode-row"]');
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);
    pick = 'Bookmark';
    await longPress(rows.nth(0));
    await expect.poll(() => rows.nth(0).locator('.an-ep-bookmark').count(), { timeout: 5000 }).toBe(1);
    await s.getByTestId('anime-episode-bookmarked').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(1);
    await s.getByTestId('anime-episode-bookmarked').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);

    pick = 'Select';
    await longPress(rows.nth(1));
    await top().getByTestId('anime-select-bar').waitFor({ timeout: 5000 });
    await longPress(rows.nth(3));
    await expect.poll(() => s.locator('[data-testid="anime-episode-row"].is-selected').count(), { timeout: 5000 }).toBe(3);
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-episodes.png') });
    pick = 'Mark as Watched';
    await top().getByTestId('anime-select-actions').click();
    await expect.poll(() => top().getByTestId('anime-select-bar').count(), { timeout: 5000 }).toBe(0);
    for (const i of [1, 2, 3]) await expect.poll(() => rows.nth(i).getAttribute('class'), { timeout: 5000 }).toContain('is-watched');
    expect(await rows.nth(4).getAttribute('class')).not.toContain('is-watched');
  });

  it('Migrate: search the other sites, preview what carries, Migrate opens it on the new site', async () => {
    const s = top().getByTestId('screen-anime-series');
    await s.getByTestId('anime-migrate').click();
    const m = top().getByTestId('screen-migrate');
    await m.waitFor({ timeout: 10_000 });
    await expect.poll(() => m.locator('[data-testid="migrate-candidate"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await m.locator('[data-testid="migrate-candidate"]').first().click();
    const sheet = shell.page.getByTestId('migrate-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await expect.poll(() => sheet.getByTestId('migrate-preview').textContent(), { timeout: 5000 }).toContain('watched episodes keep their marks');
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-migrate.png') });
    await sheet.locator('.mig2-go').click();
    await top().getByTestId('screen-anime-series').waitFor({ timeout: 5000 });
    await back();
    // Still two shows; the old one is gone from the library, the new one is in (with the episodes it had watched).
    await expect.poll(libraryKeys, { timeout: 5000 }).not.toContain(first);
    expect(await libraryKeys()).toHaveLength(2);
  });

  it('no page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
