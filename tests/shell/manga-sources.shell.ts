/**
 * Settings › Manhwa sources and the 18+ rules in the built UI (PC shell, personal flavor, Demo Sources on: made-up
 * sources only, no site is contacted):
 * - the All · General · Romance · Manga · ERO chips (ERO = 18+ sources; Romance / Manga = the source's groups) and
 *   Candidates (trial sources in review order, Keep / Drop);
 * - Browse's group pills General · Romance · Manga · ERO 18+: each fills its home from its sources only; ERO (and the
 *   18+ Romance demo source) with no switch to hide it: an old stored "off" is ignored;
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
      // The one action sheet (a series whose source is gone): Migrate to Another Source.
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

  it('a library series whose source is gone stays, labelled Source removed, and offers Migrate / Remove', async () => {
    const lib = pane('library');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    const gone = lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-gone:s1"]');
    await gone.waitFor({ timeout: 10_000 });
    await expect.poll(() => gone.locator('.grid-subtitle').textContent(), { timeout: 5000 }).toBe('Source removed');
    expect(await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"] .grid-subtitle', { hasText: 'Source removed' }).count()).toBe(0);
    // Tap: the action sheet (answered: its first action, Migrate to Another Source) opens the migrate screen.
    await gone.click();
    await top().getByTestId('screen-migrate').waitFor({ timeout: 5000 });
    await back();
  });

  it('groups: All, General (no 18+, no group), Romance, Manga, ERO (18+ only), Candidates in review order with Keep / Drop', async () => {
    const set = await openSettings();
    const seg = set.getByTestId('manga-source-groups');
    expect(await seg.locator('.mg-group-chip').allTextContents()).toEqual(['All', 'General', 'Romance', 'Manga', 'Spicy', 'Candidates']);
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-webtoon', 'demo-manga', 'demo-color', 'demo-cand-b', 'demo-cand-a']);
    await seg.getByRole('tab', { name: 'Spicy' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-color']);
    await seg.getByRole('tab', { name: 'Romance' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-color']);
    await seg.getByRole('tab', { name: 'Manga' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-manga']);
    await seg.getByRole('tab', { name: 'General' }).click();
    await expect.poll(() => rowIds(set), { timeout: 5000 }).toEqual(['demo-webtoon', 'demo-cand-b', 'demo-cand-a']);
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

  it('Browse groups: General by default, each pill fills the home from its own sources; Spicy has no switch and stays', async () => {
    await shell.page.getByTestId('manga-tab-browse').click();
    const b = pane('browse');
    const modes = b.getByTestId('manga-browse-groups');
    await modes.waitFor({ timeout: 15_000 });
    expect(await modes.locator('.mg-pill').allTextContents()).toEqual(['General', 'Romance', 'Manga', 'Spicy']);
    expect(await modes.getAttribute('data-group')).toBe('general');
    // Each group seen stays mounted (hidden): read the shown one.
    const popular = () => b.locator('.mg-feed.is-active [data-testid="manga-row-popular"] [data-testid="manga-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    const only = async (prefixes: string[]): Promise<boolean> => {
      const ids = await popular();
      return ids.length > 0 && ids.every((id) => prefixes.some((p) => id.startsWith(p)));
    };
    // General: the untagged sources that are on (demo-cand-b was dropped above, so it is off).
    await expect.poll(() => only(['demo-webtoon:', 'demo-cand-a:']), { timeout: 15_000 }).toBe(true);
    await modes.getByRole('tab', { name: 'Manga' }).click();
    await expect.poll(() => only(['demo-manga:']), { timeout: 15_000 }).toBe(true);
    await modes.getByRole('tab', { name: 'Spicy' }).click();
    await expect.poll(() => only(['demo-color:']), { timeout: 15_000 }).toBe(true);
    expect(await shell.page.evaluate(() => localStorage.getItem('tachinovel.v2.manga.browseGroup'))).toBe('ero');
    // No switch hides Spicy: a stored "off" from an older build is ignored on the next launch, and Settings has no row.
    await shell.page.evaluate(() => {
      const k = 'tachinovel.v2.manga.prefs';
      const v = JSON.parse(localStorage.getItem(k) ?? '{}') as Record<string, unknown>;
      localStorage.setItem(k, JSON.stringify({ ...v, adult: false }));
    });
    await shell.page.reload();
    await shell.page.getByTestId('manga-tab-browse').click();
    await expect.poll(() => modes.locator('.mg-pill').allTextContents(), { timeout: 15_000 }).toEqual(['General', 'Romance', 'Manga', 'Spicy']);
    expect(await modes.getAttribute('data-group')).toBe('ero');
    await expect.poll(() => only(['demo-color:']), { timeout: 15_000 }).toBe(true);
    const set = await openSettings();
    await set.getByTestId('manga-source-groups').waitFor({ timeout: 5000 });
    expect(await set.getByTestId('mangaset-adult').count()).toBe(0);
    await back();
  });
});
