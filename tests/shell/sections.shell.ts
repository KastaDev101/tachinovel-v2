/**
 * The main sections in the built UI (PC shell, personal flavor): Web Novels · Manhwa · Anime · ERO · Settings, each
 * with its own bottom bar; the switcher swaps the bar for the sections; the app reopens on the last section and tab;
 * ERO keeps its tabs and settings; Anime has its placeholder tabs.
 * Screenshots: .cache/shell-shots/sections/<name>-<light|dark>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;

const tid = (id: string): string => `[data-testid="${id}"]`;
const visibleIds = async (prefix: string): Promise<string[]> =>
  shell.page.evaluate((p) => [...document.querySelectorAll<HTMLElement>(`[data-testid^="${p}"]`)].filter((e) => e.offsetParent !== null && !e.closest('[aria-hidden="true"], .is-off')).map((e) => e.dataset.testid ?? '').filter((id) => id !== 'section-scrim'), prefix);

/** A screenshot in both appearances (the page follows the system's light/dark). */
async function snap(name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await shell.page.emulateMedia({ colorScheme: scheme });
    await shell.page.waitForTimeout(250);
    await shell.page.screenshot({ path: path.join(shots, `${name}-${scheme}.png`) });
  }
}

async function switchTo(id: string): Promise<void> {
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.locator(tid('section-switcher')).click();
  await shell.page.locator(tid(`section-${id}`)).click();
  await shell.page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
}

describe('Main sections (PC shell)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-sections');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('opens on Web Novels with its own tabs behind the switcher', async () => {
    // Every section's bar: Library · Browse · Downloads · History · More (no Updates tab).
    expect(await visibleIds('tab-')).toEqual(['tab-library', 'tab-browse', 'tab-downloads', 'tab-history', 'tab-more']);
    await expect.poll(() => shell.page.locator(tid('section-switcher')).textContent()).toContain('Novels');
    await snap('novels-library');
  });

  it('Web Novels › Downloads is a tab (More › Downloads as a root screen)', async () => {
    await shell.page.getByTestId('tab-downloads').click();
    const dl = shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="downloads"] ${tid('screen-novel-downloads')}`);
    await dl.waitFor({ timeout: 5000 });
    expect(await dl.getByTestId('nav-back').count()).toBe(0);
    await snap('novels-downloads');
    await shell.page.getByTestId('tab-library').click();
  });

  it('the switcher shows the five sections in order, and Escape puts the tabs back', async () => {
    await shell.page.locator(tid('section-switcher')).click();
    await expect.poll(() => visibleIds('section-'), { timeout: 3000 }).toEqual(['section-novels', 'section-manhwa', 'section-anime', 'section-ero', 'section-settings']);
    const labels = await shell.page.locator('.sb-sections .tabbar-label').allTextContents();
    expect(labels).toEqual(['Web Novels', 'Manhwa', 'Anime', 'Spicy', 'Settings']);
    // Every label fits its slot (no clipping with five).
    const clipped = await shell.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.sb-sections .tabbar-label')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent));
    expect(clipped).toEqual([]);
    await shell.page.waitForTimeout(400);
    await snap('switcher-open');
    await shell.page.keyboard.press('Escape');
    await expect.poll(() => visibleIds('section-'), { timeout: 3000 }).toEqual(['section-switcher']);
  });

  it('Anime has its own bar (Library · Browse · Downloads · History · More, no sources tab); More holds New Episodes and settings', async () => {
    await switchTo('anime');
    expect(await visibleIds('anime-tab-')).toEqual(['anime-tab-library', 'anime-tab-browse', 'anime-tab-downloads', 'anime-tab-history', 'anime-tab-more']);
    await shell.page.getByTestId('screen-anime-library').waitFor({ timeout: 5000 });
    await snap('anime-library');
    for (const t of ['browse', 'downloads', 'history']) {
      await shell.page.getByTestId(`anime-tab-${t}`).click();
      await shell.page.locator(`.section-pane.is-active .tab-pane.is-active ${tid(`screen-anime-${t}`)}`).waitFor({ timeout: 5000 });
    }
    await snap('anime-history');
    await shell.page.getByTestId('anime-tab-more').click();
    await shell.page.getByTestId('anime-more-new').click();
    await shell.page.getByTestId('screen-anime-updates').waitFor({ timeout: 5000 });
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
    await shell.page.getByTestId('anime-more-settings').click();
    await shell.page.getByTestId('screen-settings-anime').waitFor({ timeout: 5000 });
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
    await expect.poll(() => shell.page.locator('.nav-root > .layer').count()).toBe(1);
  });

  it('ERO keeps its five tabs, and its settings live in Settings › ERO', async () => {
    await switchTo('ero');
    expect(await visibleIds('ero-tab-')).toEqual(['ero-tab-home', 'ero-tab-saved', 'ero-tab-downloads', 'ero-tab-recent', 'ero-tab-watch']);
    await shell.page.locator(`.section-pane.is-active ${tid('screen-ero')}`).waitFor({ timeout: 5000 });
    await snap('ero-home');
    for (const t of ['saved', 'downloads', 'recent', 'watch']) {
      await shell.page.getByTestId(`ero-tab-${t}`).click();
      await shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="ero-${t}"]`).waitFor({ timeout: 5000 });
    }
    await shell.page.waitForTimeout(300);
    await snap('ero-watch');
    await switchTo('settings');
    await shell.page.getByTestId('settings-ero').click();
    const ero = shell.page.getByTestId('screen-settings-ero');
    await ero.waitFor({ timeout: 5000 });
    for (const id of ['ero-hide-ai', 'ero-search-order', 'ero-hidden', 'ero-feed-end', 'ero-reels-fit']) await ero.getByTestId(id).first().waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(450);
    await snap('settings-ero');
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
  });

  it('Settings shows the sections as its bar and a page per content type plus the app-wide rows', async () => {
    await switchTo('settings');
    expect(await visibleIds('section-switcher')).toEqual([]);
    for (const id of ['settings-novels', 'settings-manhwa', 'settings-anime', 'settings-ero', 'settings-pcsync', 'more-general', 'more-appearance', 'more-backup', 'more-storage', 'more-help', 'more-about']) await shell.page.getByTestId(id).waitFor({ timeout: 5000 });
    await snap('settings-home');
    await shell.page.getByTestId('settings-novels').click();
    const novels = shell.page.getByTestId('screen-settings-novels');
    await novels.waitFor({ timeout: 5000 });
    for (const id of ['novset-library', 'novset-reader', 'novset-sources', 'novset-downloads', 'novset-listen', 'novset-voices']) await novels.getByTestId(id).waitFor({ timeout: 5000 });
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
    await shell.page.getByTestId('settings-anime').click();
    await shell.page.getByTestId('screen-settings-anime').waitFor({ timeout: 5000 });
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
    await shell.page.getByTestId('settings-pcsync').click();
    await shell.page.getByTestId('screen-settings-pcsync').waitFor({ timeout: 5000 });
    await shell.page.locator('.nav-root > .layer').last().getByTestId('nav-back').click();
  });

  it('Web Novels › More keeps Listen, Voices and the novel settings; App Settings opens the Settings section', async () => {
    await switchTo('novels');
    await shell.page.getByTestId('tab-more').click();
    for (const id of ['more-listen', 'more-voices', 'more-library', 'more-reader', 'more-sources', 'more-downloads', 'more-stats', 'more-migrate']) await shell.page.getByTestId(id).waitFor({ timeout: 5000 });
    expect(await shell.page.locator(tid('more-share')).count()).toBe(0);
    await snap('novels-more');
    await shell.page.getByTestId('more-app-settings').evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await shell.page.getByTestId('more-app-settings').click();
    await shell.page.locator('.section-pane.is-active[data-section="settings"]').waitFor({ timeout: 5000 });
  });

  it('a section switch opens its default page (Library); the app reopens on the last section and tab', async () => {
    // Owner, 2026-12-11: switching sections lands on the default page (the full proof is section-home.shell.ts).
    await switchTo('novels');
    await shell.page.getByTestId('tab-history').click();
    await switchTo('anime');
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="anime-library"]').waitFor({ timeout: 5000 });
    await shell.page.getByTestId('anime-tab-history').click();
    await switchTo('novels');
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="library"]').waitFor({ timeout: 5000 });
    await switchTo('anime');
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="anime-library"]').waitFor({ timeout: 5000 });
    await shell.page.getByTestId('anime-tab-history').click();
    await shell.page.waitForTimeout(300); // saved after 120 ms
    await shell.page.reload();
    await shell.page.locator('.section-pane.is-active[data-section="anime"] .tab-pane.is-active[data-tab="anime-history"]').waitFor({ timeout: 20_000 });
    expect(await visibleIds('anime-tab-')).toHaveLength(5);
    await switchTo('novels');
    await shell.page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="library"]').waitFor({ timeout: 10_000 });
  });

  it('a section switch ticks the haptic without giving focus to its hidden switch (VoiceOver would find it)', async () => {
    // CI 12-11 (AppUITests): WebKit's label activation focused haptic()'s aria-hidden switch, and focused it was in
    // the accessibility tree as an unlabeled switch on the Settings screens (and took focus from whatever had it).
    await switchTo('settings');
    await switchTo('novels');
    const state = await shell.page.evaluate(() => {
      const hidden = document.querySelector<HTMLInputElement>('label[aria-hidden="true"] > input[switch]');
      return { haptic: hidden !== null, focused: hidden !== null && document.activeElement === hidden };
    });
    expect(state.haptic, 'haptic() ran (its hidden switch exists)').toBe(true);
    expect(state.focused, 'the hidden haptic switch holds focus').toBe(false);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
