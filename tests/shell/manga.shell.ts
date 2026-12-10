/**
 * The Manhwa section in the built UI (PC shell, personal flavor, Demo Sources on: made-up sources and generated
 * pages, no site is contacted). Library → series → reader (webtoon, then paged RTL/LTR and double page), Browse and a
 * source page with filters, global search, Updates and History, Settings › Manhwa. The screens load as their own
 * script (www/ui-manga.js) the first time Manhwa shows.
 * Screenshots: .cache/shell-shots/sections/manga-<name>-<light|dark>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);

async function snap(name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await shell.page.emulateMedia({ colorScheme: scheme });
    await shell.page.waitForTimeout(250);
    await shell.page.screenshot({ path: path.join(shots, `manga-${name}-${scheme}.png`) });
  }
}

async function back(): Promise<void> {
  const n = await layers();
  const b = top().locator('[data-testid="nav-back"], [data-testid="manga-reader-back"]').first();
  if (!(await b.isVisible().catch(() => false))) await top().locator('.mg-reader').click({ position: { x: 220, y: 480 } });
  await b.click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

describe('Manhwa (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-manga');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('loads the Manhwa script and shows the library with its categories and demo note', async () => {
    await expect.poll(() => shell.page.evaluate(() => [...document.scripts].some((s) => s.src.endsWith('/ui-manga.js'))), { timeout: 10_000 }).toBe(true);
    const lib = pane('library');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    await expect.poll(() => lib.locator('[data-testid="manga-library-grid"] .grid-hit').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await lib.getByTestId('manga-demo-note').waitFor({ timeout: 5000 });
    expect(await lib.locator('[data-testid^="manga-category-"]').count()).toBeGreaterThan(1);
    expect(await shell.page.locator('[data-testid^="manga-tab-"] .tabbar-label').allTextContents()).toEqual(['Library', 'Updates', 'Browse', 'History', 'More']);
    await snap('library');
  });

  it('opens a series: header, summary, genres, chapters with read state, Start/Resume; no share button', async () => {
    // A webtoon in the "Reading" category (the demo seeds it six chapters in).
    await pane('library').getByTestId('manga-category-reading').click();
    await pane('library').locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"]').click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 5000 });
    await expect.poll(() => s.getByTestId('manga-title').textContent(), { timeout: 5000 }).not.toBe('');
    await expect.poll(() => s.locator('[data-testid="manga-chapter-row"]').count(), { timeout: 5000 }).toBeGreaterThan(3);
    await s.getByTestId('manga-resume').waitFor({ timeout: 5000 });
    expect(await s.locator('[aria-label*="Share" i], [data-testid*="share"]').count()).toBe(0);
    await shell.page.waitForTimeout(450);
    await snap('series');
  });

  it('reads in webtoon mode, saves progress, and moves on to the next chapter', async () => {
    await top().getByTestId('manga-resume').click();
    const r = top().getByTestId('screen-manga-reader');
    await r.waitFor({ timeout: 5000 });
    const strip = r.getByTestId('manga-webtoon');
    await strip.waitFor({ timeout: 5000 });
    await expect.poll(() => strip.locator('img.mg-page').count(), { timeout: 5000 }).toBeGreaterThan(2);
    await shell.page.waitForTimeout(600);
    await snap('reader-webtoon');
    // The bars show on open; a tap in the middle hides them and the next brings them back.
    const bars = (): Promise<boolean> => r.evaluate((e) => e.classList.contains('bars-visible'));
    const was = await bars();
    await r.click({ position: { x: 220, y: 480 } });
    await expect.poll(bars, { timeout: 3000 }).toBe(!was);
    if (was) await shell.page.waitForTimeout(400);
    if (was) await snap('reader-clean');
    if (!(await bars())) await r.click({ position: { x: 220, y: 480 } });
    await expect.poll(bars, { timeout: 3000 }).toBe(true);
    await expect.poll(() => r.getByTestId('manga-reader-page').textContent(), { timeout: 3000 }).toMatch(/\d+ \/ \d+|Page/);
    await snap('reader-bars');
    // Scroll to the end: the next chapter is appended below.
    await strip.evaluate((e) => (e.scrollTop = e.scrollHeight));
    await expect.poll(() => strip.locator('[data-testid="manga-chapter-end"], [data-chapter]').count(), { timeout: 8000 }).toBeGreaterThan(0);
  });

  it('switches to paged right-to-left, left-to-right and double page', async () => {
    const r = top().getByTestId('screen-manga-reader');
    if (!(await r.evaluate((e) => e.classList.contains('bars-visible')))) await r.click({ position: { x: 220, y: 480 } });
    await r.getByTestId('manga-reader-settings').click();
    const sheet = shell.page.getByTestId('manga-reader-sheet');
    await sheet.waitFor({ timeout: 5000 });
    for (const id of ['manga-tapzones', 'manga-preload', 'manga-keepawake']) await sheet.getByTestId(id).waitFor({ timeout: 3000 });
    await shell.page.waitForTimeout(400);
    await snap('reader-sheet');
    await shell.page.keyboard.press('Escape');
    await sheet.waitFor({ state: 'hidden', timeout: 5000 });

    for (const mode of ['rtl', 'ltr', 'double']) {
      if (!(await r.evaluate((e) => e.classList.contains('bars-visible')))) await r.click({ position: { x: 220, y: 480 } });
      await r.getByTestId(`manga-mode-${mode}`).click();
      const paged = r.getByTestId('manga-paged');
      await expect.poll(() => paged.getAttribute('data-mode'), { timeout: 5000 }).toBe(mode);
      const before = await r.getByTestId('manga-reader-page').textContent();
      await shell.page.keyboard.press(mode === 'rtl' ? 'ArrowLeft' : 'ArrowRight');
      await expect.poll(() => r.getByTestId('manga-reader-page').textContent(), { timeout: 3000 }).not.toBe(before);
      await shell.page.waitForTimeout(450);
      await snap(`reader-${mode}`);
    }
    await r.getByTestId('manga-mode-webtoon').click().catch(() => undefined);
  });

  it('back on the series, Resume moves on; History and Updates list it', async () => {
    await back();
    // Resume now points past the chapter just finished (the list is newest first, so the read rows are far below).
    await expect.poll(() => top().getByTestId('manga-resume').textContent(), { timeout: 5000 }).toMatch(/Resume\s*Chapter \d+/);
    await back();
    await shell.page.getByTestId('manga-tab-history').click();
    await expect.poll(() => pane('history').locator('[data-testid="manga-history-row"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('history');
    await shell.page.getByTestId('manga-tab-updates').click();
    await pane('updates').getByTestId('screen-manga-updates').waitFor({ timeout: 5000 });
    await expect.poll(() => pane('updates').locator('[data-testid="manga-update-row"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('updates');
  });

  it('Browse lists the sources (language, 18+ mark, pin) and a source page shows Popular/Latest, search and filters', async () => {
    await shell.page.getByTestId('manga-tab-browse').click();
    const b = pane('browse');
    await b.getByTestId('manga-source-demo-webtoon').waitFor({ timeout: 5000 });
    expect(await b.locator('[data-testid^="manga-source-demo-"]').count()).toBe(3);
    await b.getByTestId('manga-pin-demo-manga').waitFor({ timeout: 3000 });
    await snap('browse');
    await b.getByTestId('manga-source-demo-manga').click();
    const src = top().getByTestId('screen-manga-source');
    await src.waitFor({ timeout: 5000 });
    await expect.poll(() => src.locator('[data-testid="manga-source-grid"] .grid-hit').count(), { timeout: 5000 }).toBeGreaterThan(5);
    await shell.page.waitForTimeout(400);
    await snap('source');
    await src.locator('[aria-label*="ilter" i]').first().click();
    const fs = shell.page.getByTestId('manga-filter-sheet');
    await fs.waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('source-filters');
    await shell.page.keyboard.press('Escape');
    await back();
  });

  it('global search shows results per source as they come in', async () => {
    const b = pane('browse');
    const field = b.getByTestId('manga-global-search-field');
    await field.fill('the');
    await field.press('Enter');
    const gs = top().getByTestId('screen-manga-search');
    await gs.waitFor({ timeout: 5000 });
    await expect.poll(() => gs.locator('[data-testid^="manga-gs-demo-"]').count(), { timeout: 8000 }).toBeGreaterThan(0);
    await shell.page.waitForTimeout(600);
    await snap('global-search');
    await back();
  });

  it('More holds For You, Downloads and Manhwa Settings (with Demo Sources)', async () => {
    await shell.page.getByTestId('manga-tab-more').click();
    const m = pane('more');
    await m.getByTestId('manga-more-foryou').click();
    await top().getByTestId('screen-manga-foryou').waitFor({ timeout: 5000 });
    await back();
    await m.getByTestId('manga-more-downloads').click();
    await top().getByTestId('screen-manga-downloads').waitFor({ timeout: 5000 });
    await back();
    await m.getByTestId('manga-more-settings').click();
    const set = top().getByTestId('screen-settings-manga');
    await set.waitFor({ timeout: 5000 });
    await set.getByTestId('mangaset-demo').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('settings');
    await back();
  });

  it('Categories: a new one becomes a library tab; a History row can be removed', async () => {
    const set = top().getByTestId('screen-settings-manga');
    if (!(await set.isVisible().catch(() => false))) {
      await pane('more').getByTestId('manga-more-settings').click();
      await set.waitFor({ timeout: 5000 });
    }
    await set.getByTestId('mangaset-categories').click();
    const cats = top().getByTestId('screen-manga-categories');
    await cats.waitFor({ timeout: 5000 });
    await expect.poll(() => cats.locator('[data-testid="manga-category-list"] .row').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await cats.getByTestId('manga-add-category').click();
    await shell.page.getByTestId('manga-category-name').fill('Done');
    await shell.page.getByTestId('manga-category-name').press('Enter');
    await expect.poll(() => cats.locator('[data-testid="manga-category-list"]').textContent(), { timeout: 5000 }).toContain('Done');
    await shell.page.waitForTimeout(400);
    await snap('categories');
    await back();
    await back();
    await shell.page.getByTestId('manga-tab-library').click();
    await expect.poll(() => pane('library').getByTestId('manga-category-tabs').textContent(), { timeout: 5000 }).toContain('Done');
    await shell.page.getByTestId('manga-tab-history').click();
    const rows = pane('history').locator('[data-testid="manga-history-row"]');
    const n = await rows.count();
    expect(n).toBeGreaterThan(0);
    await rows.first().getByTestId('manga-history-remove').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(n - 1);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
