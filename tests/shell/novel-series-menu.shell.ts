/**
 * Web Novels series page, Kasta's rule: nothing sits between the genre pills and the chapter list
 * (tools/v1-design.ts novelMenuPatches). In the built UI (PC shell, personal flavor, the demo source's made-up site;
 * nothing is contacted):
 *  - v1's "Global Search · Find “<title>” in all sources" row is gone: the genre row is followed by the chapters header;
 *  - the nav bar's ⋯ lists Search All Sources (and, once in the library, Edit Categories… and Migrate to Another
 *    Source…, in Manhwa's order, with Manhwa's note on what Migrate carries); the audio items stay last;
 *  - each one acts: Search All Sources opens Global Search for the title, Migrate opens the migrate search for this
 *    novel, Edit Categories… opens the category picker.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import type { Route } from '../helpers/native-mock.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const fx = (n: string): string => readFileSync(path.join(root, 'tests', 'fixtures', 'demo-site', n), 'utf8');
const SITE = 'https://novels.example.test/';
const routes: Record<string, Route> = {
  [`${SITE}popular?page=1`]: { body: fx('popular.html') },
  [`${SITE}popular?page=2`]: { body: '<html><body></body></html>' },
  [`${SITE}latest?page=1`]: { body: fx('popular.html') },
  [`${SITE}novel/alpha`]: { body: fx('novel-alpha.html') },
  [`${SITE}novel/alpha/1`]: { body: fx('chapter-alpha-1.html') },
  [`${SITE}novel/alpha/3`]: { body: fx('chapter-alpha-3.html') },
};

let shell: PcShell;
/** Every native action sheet shown; it answers with `pick` (cancels when that title isn't offered). */
const sheets: { title?: string; message?: string; actions: string[] }[] = [];
let pick = '';

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

/** Opens ⋯ answering `choice`; returns that sheet. */
async function menu(choice: string): Promise<(typeof sheets)[number] | undefined> {
  const n = sheets.length;
  pick = choice;
  await top().getByTestId('novel-more').click();
  await expect.poll(() => sheets.length, { timeout: 5000 }).toBe(n + 1);
  return sheets.at(-1);
}

describe('Web Novels series page: search actions live in the ⋯ menu (PC shell)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-novel-menu');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: {
        routes,
        ui: {
          symbol: () => null,
          actionSheet: (json, cb) => {
            const s = JSON.parse(json) as { title?: string; message?: string; actions: { title: string }[] };
            const actions = s.actions.map((a) => a.title);
            sheets.push({ ...(s.title !== undefined ? { title: s.title } : {}), ...(s.message !== undefined ? { message: s.message } : {}), actions });
            setImmediate(() => cb(null, actions.indexOf(pick)));
          },
        },
      },
      beforeLoad: async (core) => {
        await core.call('sources.install', { code: fx('spec.json') });
      },
      initStorage: { 'tachinovel.tips.reader': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('nothing between the genre pills and the chapter list', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await shell.page.getByTestId('source-demo-library').first().click();
    const grid = shell.page.locator('[data-testid="browse-grid"] .grid-hit').first();
    await expect.poll(() => grid.getAttribute('aria-label'), { timeout: 15_000 }).toBe('Alpha Story');
    await grid.click();
    const page = top().getByTestId('screen-novel');
    await expect.poll(() => page.getByTestId('chapter-row').count(), { timeout: 15_000 }).toBe(3);
    const genres = page.locator('.genre-row');
    await expect.poll(() => genres.locator('[data-genre-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? '')), { timeout: 5000 }).toEqual(['Fantasy', 'Adventure']);
    expect(await page.getByTestId('novel-global-search').count()).toBe(0);
    expect(await page.getByText('Global Search').count()).toBe(0);
    // The page from the top: the Download with Audio card stays above the genres (it is added after v1 renders, and
    // the genres mount after it), and the genre row is followed straight by the chapters header.
    const order = (): Promise<string[]> =>
      genres.evaluate((el) => [...(el.parentElement?.children ?? [])].map((c) => c.className.split(' ')[0] ?? '').filter((c) => c !== '').slice(0, 6));
    await expect.poll(order, { timeout: 5000 }).toEqual(['novel-hero', 'novel-actions', 'novel-summary', 'nar-card', 'genre-row', 'chapters-header']);
    await shell.page.waitForTimeout(600);
    expect(await order()).toEqual(['novel-hero', 'novel-actions', 'novel-summary', 'nar-card', 'genre-row', 'chapters-header']);
  });

  it('⋯ › Search All Sources opens Global Search for the title (not in the library: no Migrate)', async () => {
    const s = await menu('Search All Sources');
    expect(s?.title).toBe('Alpha Story');
    expect(s?.message).toBeUndefined();
    expect(s?.actions).toContain('Search All Sources');
    expect(s?.actions).not.toContain('Migrate to Another Source…');
    expect(s?.actions).not.toContain('Edit Categories…');
    const gs = top().getByTestId('screen-global-search');
    await gs.waitFor({ timeout: 5000 });
    expect(await gs.getByTestId('global-search-field').inputValue()).toBe('Alpha Story');
    // It searched (the query reached the sources), not just a pre-filled field.
    await expect.poll(() => gs.locator('[data-testid="gs-progress"], [data-testid^="gs-"]').count(), { timeout: 8000 }).toBeGreaterThan(0);
    await back();
  });

  it('in the library: Edit Categories…, Migrate to Another Source…, Search All Sources in Manhwa’s order; each acts', async () => {
    await top().getByTestId('library-toggle').click();
    await expect.poll(() => top().getByTestId('library-toggle').getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');

    const s = await menu('Migrate to Another Source…');
    const a = s?.actions ?? [];
    const i = a.indexOf('Edit Categories…');
    expect(i).toBeGreaterThan(-1);
    expect(a.slice(i, i + 3)).toEqual(['Edit Categories…', 'Migrate to Another Source…', 'Search All Sources']);
    expect(a).not.toContain('Set Categories');
    expect(a).not.toContain('Migrate');
    expect(s?.message).toBe('Migrate moves your read marks, bookmarks, position and categories to the other source. Search All Sources only finds the novel there.');
    await top().getByTestId('screen-migrate-search').waitFor({ timeout: 5000 });
    await back();

    await menu('Edit Categories…');
    await shell.page.getByTestId('category-picker').waitFor({ timeout: 5000 });
    await shell.page.getByTestId('category-picker-cancel').click();
    await expect.poll(() => shell.page.getByTestId('category-picker').count(), { timeout: 5000 }).toBe(0);

    await menu('Search All Sources');
    await top().getByTestId('screen-global-search').waitFor({ timeout: 5000 });
    await back();
  });
});
