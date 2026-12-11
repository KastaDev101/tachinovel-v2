/**
 * Settings › Manhwa sources and the 18+ rules in the built UI (PC shell, personal flavor, Demo Sources on: made-up
 * sources only, no site is contacted):
 * - the All · General · ERO segments (ERO = 18+ sources) and Candidates (trial sources in review order, Keep / Drop);
 * - Browse's ERO chip (18+ sources only), gone with Show 18+ Titles off;
 * - a library series whose source is gone stays, labelled "Source removed".
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const rowIds = (scope: ReturnType<typeof top>) =>
  scope.locator('[data-testid="manga-extensions"] [data-testid^="manga-ext-"]:not([data-testid*="-open-"]):not([data-testid*="-remove-"])').evaluateAll((els) => els.map((e) => (e.getAttribute('data-testid') ?? '').replace('manga-ext-', '')));

/** The demo library with one series from a source that no longer exists. */
const DEMO_STATE = JSON.stringify({
  library: {
    'demo-webtoon:s0': { addedAt: 1, categoryIds: [] },
    'demo-gone:s1': { addedAt: 2, categoryIds: [], title: 'Gone Series' },
  },
  categories: [],
  read: {},
  history: [],
});

async function openSettings(): Promise<ReturnType<typeof top>> {
  await shell.page.getByTestId('manga-tab-more').click();
  await pane('more').getByTestId('manga-more-settings').click();
  const set = top().getByTestId('screen-settings-manga');
  await set.waitFor({ timeout: 5000 });
  await set.getByTestId('manga-source-groups').waitFor({ timeout: 5000 });
  return set;
}

async function back(): Promise<void> {
  await top().locator('[data-testid="nav-back"]').first().click();
  await shell.page.waitForTimeout(450);
}

describe('Manhwa sources: ERO, Candidates, Source removed (PC shell, demo sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-manga-sources');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      // The one action sheet (a series whose source is gone): Find in Other Sources.
      core: { routes: {}, answers: [0] },
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.manga.demoCandidates': '1', 'tachinovel.v2.manga.demo': DEMO_STATE, 'tachinovel.v2.readerTips': '1' },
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

  it('a library series whose source is gone stays, labelled Source removed, and offers Find / Remove', async () => {
    const lib = pane('library');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    const gone = lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-gone:s1"]');
    await gone.waitFor({ timeout: 10_000 });
    await expect.poll(() => gone.locator('.grid-subtitle').textContent(), { timeout: 5000 }).toBe('Source removed');
    expect(await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"] .grid-subtitle', { hasText: 'Source removed' }).count()).toBe(0);
    // Tap: the action sheet (answered: Find in Other Sources) opens a search for its title.
    await gone.click();
    await top().getByTestId('screen-manga-search').waitFor({ timeout: 5000 });
    await back();
  });

  it('segments: All, General (no 18+), ERO (18+ only), Candidates in review order with Keep / Drop', async () => {
    const set = await openSettings();
    const seg = set.getByTestId('manga-source-groups');
    expect(await seg.locator('.segmented-item').allTextContents()).toEqual(['All', 'General', 'ERO', 'Candidates']);
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-webtoon', 'demo-manga', 'demo-color', 'demo-cand-b', 'demo-cand-a']);
    await seg.getByRole('tab', { name: 'ERO' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-color']);
    await seg.getByRole('tab', { name: 'General' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-webtoon', 'demo-manga', 'demo-cand-b', 'demo-cand-a']);
    await seg.getByRole('tab', { name: 'Candidates' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-cand-a', 'demo-cand-b']);
    await expect.poll(() => set.getByTestId('manga-trial-count').textContent(), { timeout: 5000 }).toContain('0 of 2 reviewed');
    // Drop turns the source off (Browse and search skip it); Keep keeps it on.
    await set.getByTestId('manga-trial-drop-demo-cand-b').click();
    await set.getByTestId('manga-trial-keep-demo-cand-a').click();
    await expect.poll(() => set.getByTestId('manga-trial-count').textContent(), { timeout: 5000 }).toContain('2 of 2 reviewed');
    await expect.poll(() => set.getByTestId('manga-ext-demo-cand-b').locator('.row-subtitle').textContent(), { timeout: 5000 }).toContain('Dropped');
    await expect.poll(() => set.getByTestId('manga-ext-demo-cand-a').locator('.row-subtitle').textContent(), { timeout: 5000 }).toContain('Kept');
    const off = await shell.page.evaluate(() => JSON.parse(localStorage.getItem('tachinovel.v2.manga.disabledSources') ?? '[]') as string[]);
    expect(off).toContain('demo-cand-b');
    expect(off).not.toContain('demo-cand-a');
    await back();
  });

  it('Browse shows an ERO chip (18+ sources only) while Show 18+ Titles is on; off hides it', async () => {
    await shell.page.getByTestId('manga-tab-browse').click();
    const b = pane('browse');
    const chip = b.locator('[data-testid="manga-genres"] [data-testid="discover-genre-chip"][data-genre="ERO"]');
    await chip.waitFor({ timeout: 15_000 });
    expect(await b.locator('[data-testid="manga-genres"] [data-testid="discover-genre-chip"]').first().getAttribute('data-genre')).toBe('ERO');
    await chip.click();
    const g = top().getByTestId('screen-manga-genre');
    await g.waitFor({ timeout: 5000 });
    await expect.poll(() => g.locator('[data-testid="manga-genre-grid"] .grid-hit').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    const keys = await g.locator('[data-testid="manga-genre-grid"] .grid-hit').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
    expect(keys.every((k) => k.startsWith('demo-color:'))).toBe(true);
    await back();
    // Show 18+ Titles off: no ERO chip.
    const set = await openSettings();
    await set.getByTestId('mangaset-adult').click();
    await back();
    await shell.page.getByTestId('manga-tab-browse').click();
    await b.locator('[data-testid="manga-genres"] [data-testid="discover-genre-chip"]').first().waitFor({ timeout: 15_000 });
    expect(await chip.count()).toBe(0);
  });
});
