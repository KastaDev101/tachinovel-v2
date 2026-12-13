/**
 * The Manhwa section in the built UI (PC shell, personal flavor, Demo Sources on: made-up sources and generated
 * pages, no site is contacted). Library → series → reader (webtoon, then paged RTL/LTR and double page), Browse (a
 * discovery home merging the sources; the sources themselves are in Settings › Manhwa) and a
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
    expect(await shell.page.locator('[data-testid^="manga-tab-"] .tabbar-label').allTextContents()).toEqual(['Library', 'Browse', 'Downloads', 'History', 'More']);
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
    await expect.poll(() => r.getByTestId('manga-reader-page').textContent(), { timeout: 3000 }).toMatch(/^\d+(–\d+)?$/);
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
      // Under 2 busy workers the first key can land before the new mode has bound its keys: press again while waiting.
      const key = mode === 'rtl' ? 'ArrowLeft' : 'ArrowRight';
      await shell.page.keyboard.press(key);
      await expect
        .poll(async () => {
          const now = await r.getByTestId('manga-reader-page').textContent();
          if (now === before) await shell.page.keyboard.press(key);
          return now;
        }, { timeout: 5000 })
        .not.toBe(before);
      await shell.page.waitForTimeout(450);
      await snap(`reader-${mode}`);
    }
    await r.getByTestId('manga-mode-webtoon').click().catch(() => undefined);
  });

  it('back on the series, Resume moves on; History lists it; the Library filters to New Chapters; Downloads is a tab', async () => {
    await back();
    // Resume now points past the chapter just finished (the list is newest first, so the read rows are far below).
    await expect.poll(() => top().getByTestId('manga-resume').textContent(), { timeout: 5000 }).toMatch(/Resume\s*Chapter \d+/);
    await back();
    await shell.page.getByTestId('manga-tab-history').click();
    await expect.poll(() => pane('history').locator('[data-testid="manga-history-row"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('history');
    // No Updates tab: found chapters are the Library's New Chapters filter (unread, found this week).
    await shell.page.getByTestId('manga-tab-library').click();
    const lib = pane('library');
    const tiles = lib.locator('[data-testid="manga-library-grid"] .grid-hit');
    await lib.getByTestId('manga-category-reading').click();
    const before = await tiles.count();
    await lib.getByTestId('manga-library-options').click();
    const sheet = shell.page.getByTestId('manga-library-sheet');
    await sheet.getByTestId('manga-filter-new').click();
    await expect.poll(() => sheet.getByTestId('manga-filter-new').getAttribute('aria-checked')).toBe('true');
    await shell.page.keyboard.press('Escape');
    await expect.poll(() => tiles.count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('library-new');
    await lib.getByTestId('manga-library-options').click();
    await sheet.getByTestId('manga-filter-new').click();
    await shell.page.keyboard.press('Escape');
    await expect.poll(() => tiles.count(), { timeout: 5000 }).toBe(before);
    // Downloads is a tab: a root screen (no back button).
    await shell.page.getByTestId('manga-tab-downloads').click();
    await pane('downloads').getByTestId('screen-manga-downloads').waitFor({ timeout: 8000 });
    expect(await pane('downloads').getByTestId('nav-back').count()).toBe(0);
    await snap('downloads-tab');
  });

  it('Browse is a discovery home: hero, rows from the General demo sources, genres; no source list', async () => {
    await shell.page.getByTestId('manga-tab-browse').click();
    const b = pane('browse');
    await b.getByTestId('manga-discover').waitFor({ timeout: 8000 });
    await b.getByTestId('manga-hero').waitFor({ timeout: 8000 });
    const popular = b.getByTestId('manga-row-popular');
    await expect.poll(() => popular.locator('[data-testid="manga-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(5);
    const ids = await popular.locator('[data-testid="manga-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    // General (the default Browse mode): untagged sources only; demo-manga is Manga, demo-color 18+ Romance.
    expect(new Set(ids.map((id) => id.split(':')[0]))).toEqual(new Set(['demo-webtoon']));
    const names = await popular.locator('.gs-name').allTextContents();
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    await b.getByTestId('manga-row-recommended').waitFor({ timeout: 8000 });
    await b.getByTestId('manga-row-latest').waitFor({ timeout: 5000 });
    await b.getByTestId('manga-genres').waitFor({ timeout: 5000 });
    expect(await b.locator('[data-testid^="manga-source-"], [data-testid="manga-add-source"], [data-testid^="manga-pin-"]').count()).toBe(0);
    await shell.page.waitForTimeout(500);
    await snap('browse');

    await b.locator('[data-testid="manga-genres"] [data-genre-card][data-genre="Regression"]').click();
    const g = top().getByTestId('screen-manga-genre');
    await g.waitFor({ timeout: 5000 });
    await expect.poll(() => g.locator('[data-testid="manga-genre-grid"] .grid-hit').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('genre');
    await back();
  });

  it('global search shows one merged grid (library matches first)', async () => {
    const b = pane('browse');
    // The search field folds away once Browse scrolls (the genre tap above scrolled it): back to the top first.
    await b.locator('.screen-scroll').evaluate((el) => (el.scrollTop = 0));
    await shell.page.waitForTimeout(300);
    const field = b.getByTestId('manga-global-search-field');
    await field.fill('the');
    await field.press('Enter');
    const gs = top().getByTestId('screen-manga-search');
    await gs.waitFor({ timeout: 5000 });
    await expect.poll(() => gs.locator('[data-testid="manga-search-grid"] .grid-hit').count(), { timeout: 8000 }).toBeGreaterThan(0);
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
    // The sources live here now: each demo source with an on/off switch, and Add Source.
    await set.getByTestId('manga-ext-demo-webtoon').waitFor({ timeout: 5000 });
    expect(await set.locator('[data-testid^="manga-ext-demo-"]:not([data-testid*="-open-"]):not([data-testid*="-remove-"])').count()).toBe(3);
    await set.getByTestId('manga-add-source').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('settings');
    // A source's own catalogue (Popular/Latest, filters) opens from its row.
    await set.getByTestId('manga-ext-open-demo-manga').click();
    const src = top().getByTestId('screen-manga-source');
    await src.waitFor({ timeout: 5000 });
    await expect.poll(() => src.locator('[data-testid="manga-source-grid"] .grid-hit').count(), { timeout: 5000 }).toBeGreaterThan(5);
    await src.locator('[aria-label*="ilter" i]').first().click();
    await shell.page.getByTestId('manga-filter-sheet').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('source-filters');
    await shell.page.keyboard.press('Escape');
    await back();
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

  it('downloads a chapter: queue, the mark on its row, the cover count, More › Downloads, and reading it offline', async () => {
    await shell.page.getByTestId('manga-tab-library').click();
    await pane('library').getByTestId('manga-category-reading').click();
    await pane('library').locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s1"]').click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 5000 });
    await expect.poll(() => s.locator('[data-testid="manga-chapter-row"]').count(), { timeout: 5000 }).toBeGreaterThan(3);
    await s.getByTestId('manga-download').click();
    await shell.page.getByTestId('manga-download-sheet').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('download-sheet');
    await shell.page.getByTestId('manga-dl-next1').click();
    // Next Chapter = c1, the oldest: at the far end of the newest-first (virtualized) list, so the Downloaded filter
    // brings it up. Once saved, it is the only row, with the downloaded mark.
    await s.getByTestId('manga-chapter-filter').click();
    await shell.page.getByTestId('manga-cf-downloaded').click();
    await shell.page.keyboard.press('Escape');
    await expect.poll(() => s.locator('[data-testid="manga-chapter-downloaded"]').count(), { timeout: 20_000 }).toBe(1);
    expect(await s.locator('[data-testid="manga-chapter-row"]').count()).toBe(1);
    const row = s.locator('[data-testid="manga-chapter-row"]', { has: shell.page.getByTestId('manga-chapter-downloaded') });
    expect(await row.getAttribute('data-key')).toBe('c1');
    await shell.page.waitForTimeout(400);
    await snap('series-downloaded');
    // Read it with the network off: its pages come from the saved files.
    await shell.page.context().setOffline(true);
    try {
      await s.getByTestId('manga-resume').click();
      const reader = top().locator('.mg-reader');
      await reader.waitFor({ timeout: 5000 });
      await expect.poll(() => reader.locator('[data-local="1"][data-chapter="c1"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
      expect(await reader.locator('[data-testid="manga-page-failed"]').count()).toBe(0);
      await back();
    } finally {
      await shell.page.context().setOffline(false);
    }
    await back();
    // The library cover counts the saved chapter.
    await expect.poll(() => pane('library').locator('.grid-hit[data-key="demo-webtoon:s1"] .badge-downloaded').textContent(), { timeout: 5000 }).toBe('1');
    // More › Downloads lists it under On This Phone.
    await shell.page.getByTestId('manga-tab-more').click();
    await pane('more').getByTestId('manga-more-downloads').click();
    const d = top().getByTestId('screen-manga-downloads');
    await d.waitFor({ timeout: 5000 });
    await expect.poll(() => d.locator('[data-testid="manga-dl-series"]').count(), { timeout: 5000 }).toBe(1);
    await d.getByTestId('mangaset-dl-wifi').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('downloads');
    await back();
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
