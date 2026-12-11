/**
 * A section switch lands on the section's default page at its root (owner, 2026-12-11): Library for Web Novels,
 * Manhwa and Anime, Home for ERO, the Settings home for Settings; nothing pushed, no gallery panel left open,
 * scrolled to the top. Proven per section in the built UI (PC shell, personal flavor, demo data only):
 *   - from another tab of the section, with the default page scrolled down: away and back = default page at the top;
 *   - from a deep inner screen (pushed screens, and for ERO a gallery panel on top) a tapped update notification for
 *     another section shows that section's Library, and switching back lands on the default page at the root;
 *   - tapping the section that already shows pops to its default page (iOS re-tap);
 *   - a deep link that names a tab (Manhwa › For You › Open Browse) still goes there (tab swipes: tab-swipe.shell.ts);
 *   - the app reopens (cold start) on the section and tab it was left on.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;

type Section = 'novels' | 'manhwa' | 'anime' | 'ero' | 'settings';
/** The default page's pane (data-tab) per section. */
const DEFAULT_PANE: Record<Section, string> = { novels: 'library', manhwa: 'manga-library', anime: 'anime-library', ero: 'ero-home', settings: 'settings' };
/** The screen in each default page. */
const DEFAULT_SCREEN: Record<Section, string> = { novels: 'screen-library', manhwa: 'screen-manga-library', anime: 'screen-anime-library', ero: 'screen-ero', settings: 'settings-novels' };

const tid = (id: string): string => `[data-testid="${id}"]`;
const top = () => shell.page.locator('.nav-root > .layer').last();
const depth = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const shownPane = (): Promise<string | null> => shell.page.evaluate(() => document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active')?.dataset.tab ?? null);
const shownSection = (): Promise<string | null> => shell.page.evaluate(() => document.querySelector<HTMLElement>('.section-pane.is-active')?.dataset.section ?? null);
/** Gallery panels open over the page (not the ERO tabs' embedded ones). */
const openPanels = (): Promise<number> => shell.page.evaluate(() => document.querySelectorAll('.tn-v.is-open:not(.is-embedded)').length);

async function switchTo(id: Section): Promise<void> {
  // Settings shows the sections as its bar; elsewhere the switcher opens them.
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.locator(tid('section-switcher')).click();
  await shell.page.locator(tid(`section-${id}`)).click();
  await shell.page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
}

/** The default page of `id` on screen, at the root and the top. */
async function expectDefault(id: Section): Promise<void> {
  await expect.poll(shownSection, { timeout: 5000 }).toBe(id);
  await expect.poll(shownPane, { timeout: 5000 }).toBe(DEFAULT_PANE[id]);
  await expect.poll(depth, { timeout: 5000 }).toBe(1);
  await expect.poll(openPanels, { timeout: 3000 }).toBe(0);
  await shell.page.locator(`.section-pane.is-active > .tab-pane.is-active ${tid(DEFAULT_SCREEN[id])}`).first().waitFor({ timeout: 10_000 });
  await expect.poll(scrollOfDefault, { timeout: 3000 }).toBe(0);
}

/** The shown pane's scroll offset (its screen's scroller). */
function scrollOfDefault(): Promise<number> {
  return shell.page.evaluate(() => document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active .screen-scroll')?.scrollTop ?? -1);
}

/** Scrolls the shown default page down (a tall spacer makes even a short demo list scrollable). */
async function scrollDown(): Promise<void> {
  const at = await shell.page.evaluate(() => {
    const sc = document.querySelector<HTMLElement>('.section-pane.is-active > .tab-pane.is-active .screen-scroll');
    if (!sc) return -1;
    const spacer = document.createElement('div');
    spacer.style.height = '3000px';
    spacer.dataset.testSpacer = '';
    (sc.firstElementChild ?? sc).append(spacer);
    sc.scrollTop = 800;
    return sc.scrollTop;
  });
  expect(at).toBeGreaterThan(100);
}

/** A tapped update notification (BackgroundRefresh.swift → launchAction), as native sends it. */
async function notify(action: 'updates.novels' | 'updates.manga' | 'updates.anime'): Promise<void> {
  shell.emitPluginEvent('TachiNative', 'launchAction', { action });
  await shell.page.waitForTimeout(100);
}

describe('A section switch lands on its default page (PC shell)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-section-home');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('Web Novels: another tab and a scrolled Library → Library at the top; from More › Reading Insights too', async () => {
    await expectDefault('novels');
    await scrollDown();
    await shell.page.getByTestId('tab-history').click();
    await switchTo('manhwa');
    await switchTo('novels');
    await expectDefault('novels');
    expect(await shell.page.getByTestId('tab-library').getAttribute('aria-selected')).toBe('true');
    // Deep: More › Reading Insights pushed, then a Manhwa notification, then back to Web Novels.
    await shell.page.getByTestId('tab-more').click();
    await shell.page.getByTestId('more-stats').click();
    await top().getByTestId('screen-stats').waitFor({ timeout: 5000 });
    expect(await depth()).toBe(2);
    await notify('updates.manga');
    await expectDefault('manhwa');
    await switchTo('novels');
    await expectDefault('novels');
  });

  it('Manhwa: another tab and a scrolled Library → Library at the top; from a series and its reader too', async () => {
    await switchTo('manhwa');
    await expectDefault('manhwa');
    await expect.poll(() => shell.page.locator('.section-pane.is-active [data-testid="manga-library-grid"] .grid-hit').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await scrollDown();
    await shell.page.getByTestId('manga-tab-history').click();
    await expect.poll(shownPane).toBe('manga-history');
    await switchTo('anime');
    await switchTo('manhwa');
    await expectDefault('manhwa');
    // Deep: More › Manhwa Settings pushed, then the series and reader from the Library (two pushed screens).
    await shell.page.getByTestId('manga-tab-more').click();
    await shell.page.getByTestId('manga-more-settings').click();
    await top().getByTestId('screen-settings-manga').waitFor({ timeout: 10_000 });
    await notify('updates.anime');
    await expectDefault('anime');
    await switchTo('manhwa');
    await expectDefault('manhwa');
    await shell.page.locator('.section-pane.is-active [data-testid="manga-library-grid"] .grid-hit').first().click();
    await top().getByTestId('screen-manga-series').waitFor({ timeout: 5000 });
    await top().getByTestId('manga-resume').click();
    await top().getByTestId('screen-manga-reader').waitFor({ timeout: 10_000 });
    expect(await depth()).toBe(3);
    await notify('updates.novels');
    await expectDefault('novels');
    await switchTo('manhwa');
    await expectDefault('manhwa');
  });

  it('Anime: another tab → Library at the top; from More › New Episodes too', async () => {
    await switchTo('anime');
    await expectDefault('anime');
    await scrollDown();
    await shell.page.getByTestId('anime-tab-browse').click();
    await expect.poll(shownPane).toBe('anime-browse');
    await switchTo('ero');
    await switchTo('anime');
    await expectDefault('anime');
    await shell.page.getByTestId('anime-tab-more').click();
    await shell.page.getByTestId('anime-more-new').click();
    await top().getByTestId('screen-anime-updates').waitFor({ timeout: 5000 });
    await notify('updates.novels');
    await expectDefault('novels');
    await switchTo('anime');
    await expectDefault('anime');
  });

  it('ERO: another tab and a scrolled Home → Home at the top; from Gallery Settings › Hidden (a panel) too', async () => {
    await switchTo('ero');
    await expectDefault('ero');
    await scrollDown();
    await shell.page.getByTestId('ero-tab-recent').click();
    await expect.poll(shownPane).toBe('ero-recent');
    await switchTo('settings');
    await switchTo('ero');
    await expectDefault('ero');
    // Deep: Home › ⋯ › Gallery Settings (pushed; the sheet's first action, the mock's default answer) › Hidden (a
    // gallery panel over everything), then a notification.
    await shell.page.locator(`.section-pane.is-active ${tid('ero-home-more')}`).click();
    await top().getByTestId('screen-settings-ero').waitFor({ timeout: 5000 });
    await top().getByTestId('ero-hidden').first().click();
    await expect.poll(openPanels, { timeout: 5000 }).toBe(1);
    await notify('updates.manga');
    await expectDefault('manhwa');
    await switchTo('ero');
    await expectDefault('ero');
  });

  it('Settings: from Settings › Web Novels › Library (two pushed screens) → the Settings home at the top', async () => {
    await switchTo('settings');
    await expectDefault('settings');
    await scrollDown();
    await switchTo('novels');
    await switchTo('settings');
    await expectDefault('settings');
    await shell.page.getByTestId('settings-novels').click();
    await top().getByTestId('screen-settings-novels').waitFor({ timeout: 5000 });
    await top().getByTestId('novset-library').click();
    await expect.poll(depth, { timeout: 5000 }).toBe(3);
    await notify('updates.anime');
    await expectDefault('anime');
    await switchTo('settings');
    await expectDefault('settings');
  });

  it('tapping the section that already shows pops to its default page (iOS re-tap)', async () => {
    for (const [id, tab, pane] of [
      ['novels', 'tab-browse', 'browse'],
      ['manhwa', 'manga-tab-downloads', 'manga-downloads'],
      ['anime', 'anime-tab-history', 'anime-history'],
      ['ero', 'ero-tab-saved', 'ero-saved'],
    ] as const) {
      await switchTo(id);
      await shell.page.getByTestId(tab).click();
      await expect.poll(shownPane).toBe(pane);
      await switchTo(id);
      await expectDefault(id);
      // On the default page already: a re-tap scrolls it to the top and stays.
      await scrollDown();
      await switchTo(id);
      await expect.poll(scrollOfDefault, { timeout: 3000 }).toBe(0);
      expect(await shownPane()).toBe(DEFAULT_PANE[id]);
    }
  });

  it('a deep link that names a tab still goes there (Manhwa › More › For You › Open Browse)', async () => {
    await switchTo('manhwa');
    await shell.page.getByTestId('manga-tab-more').click();
    await shell.page.getByTestId('manga-more-foryou').click();
    await top().getByTestId('manga-foryou-empty').locator('button').click();
    await expect.poll(depth, { timeout: 5000 }).toBe(1);
    await expect.poll(shownPane, { timeout: 5000 }).toBe('manga-browse');
  });

  it('the app reopens (cold start) on the section and tab it was left on; the next switch lands on default pages', async () => {
    await switchTo('anime');
    await shell.page.getByTestId('anime-tab-history').click();
    await expect.poll(shownPane).toBe('anime-history');
    await shell.page.waitForTimeout(300); // saved after 120 ms
    await shell.page.reload();
    await shell.page.locator('.section-pane.is-active[data-section="anime"] .tab-pane.is-active[data-tab="anime-history"]').waitFor({ timeout: 20_000 });
    await switchTo('novels');
    await expectDefault('novels');
    await switchTo('anime');
    await expectDefault('anime');
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
