/**
 * Manhwa select mode, chapter bookmarks / range select and source migration in the built UI (PC shell, personal
 * flavor, Demo Sources on: made-up sources only, no site is contacted):
 * - library select mode (Select button and long-press): count title, Select All / Invert, Mark Read, Remove + Undo;
 * - a series: bookmark a chapter (long-press menu), the Bookmarked filter, Select then a long-press range, Mark as Read;
 * - a series whose source is gone: Migrate to Another Source → search → preview → Migrate opens it on the new source;
 * - Settings › Manhwa › Sources: Migrate Series opens the bulk screen for a source.
 * Screenshots: .cache/shell-shots/sections/manga-migrate-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;
/** The native action sheet answers with this title (cancels when it isn't offered); every sheet's titles are kept. */
let pick = '';
const sheets: string[][] = [];

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const tile = (key: string) => pane('library').locator(`[data-testid="manga-library-grid"] .grid-hit[data-key="${key}"]`);
const libTitle = () => pane('library').locator('.navbar-title').first().textContent();
const libKeys = () => pane('library').locator('[data-testid="manga-library-grid"] .grid-hit').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));

/** Four library series; one from a source that no longer exists, two chapters read on it. */
const DEMO_STATE = JSON.stringify({
  library: {
    'demo-webtoon:s0': { addedAt: 4, categoryIds: [] },
    'demo-webtoon:s1': { addedAt: 3, categoryIds: [] },
    'demo-manga:s2': { addedAt: 2, categoryIds: [] },
    'demo-gone:s1': { addedAt: 1, categoryIds: [], title: 'Solo' },
  },
  categories: [],
  read: { 'demo-gone:s1': { c1: { page: 0, pageCount: 10, read: true }, c2: { page: 0, pageCount: 10, read: true } } },
  history: [],
});

async function longPress(target: ReturnType<typeof top>): Promise<void> {
  // the middle of the screen: a toast (e.g. "Bookmarked") sits over the bottom rows
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // let a scroll (and a closing sheet) settle: a press during momentum is not a long-press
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

describe('Manhwa select mode, bookmarks and migration (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-manga-migrate');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: {
        routes: {},
        ui: {
          actionSheet: (json, cb) => {
            const titles = (JSON.parse(json) as { actions: { title: string }[] }).actions.map((a) => a.title);
            sheets.push(titles);
            setImmediate(() => cb(null, titles.indexOf(pick)));
          },
        },
      },
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.manga.demo': DEMO_STATE, 'tachinovel.v2.readerTips': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
    await pane('library').getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    await tile('demo-gone:s1').waitFor({ timeout: 10_000 });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('library select mode: count, Select All / Invert, Mark Read, Remove with Undo, long-press enters it', async () => {
    const lib = pane('library');
    // Select is in the Library's ⋯, like Web Novels' and Anime's (no unlabelled ✓ button).
    pick = 'Select Series';
    await lib.getByTestId('manga-library-more').click();
    await lib.getByTestId('manga-select-toolbar').waitFor({ timeout: 5000 });
    await expect.poll(() => shell.page.locator('nav.tabbar').getAttribute('class'), { timeout: 5000 }).toContain('is-hidden');
    await tile('demo-webtoon:s0').click();
    await tile('demo-manga:s2').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('2 Selected');
    await lib.getByTestId('manga-select-all').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('4 Selected');
    await lib.getByTestId('manga-select-invert').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('Select Series');
    await tile('demo-webtoon:s0').click();
    await shell.page.screenshot({ path: path.join(shots, 'manga-migrate-library-select.png') });
    await lib.getByTestId('manga-sel-read').click();
    await shell.page.getByTestId('toast').waitFor({ timeout: 5000 });
    await expect.poll(() => lib.getByTestId('manga-select-toolbar').count(), { timeout: 5000 }).toBe(0);

    // Long-press a tile: select mode with that series picked; Remove is undoable.
    await longPress(tile('demo-webtoon:s1'));
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await lib.getByTestId('manga-sel-remove').click();
    await expect.poll(libKeys, { timeout: 5000 }).not.toContain('demo-webtoon:s1');
    await shell.page.getByTestId('toast-undo').click();
    await expect.poll(libKeys, { timeout: 5000 }).toContain('demo-webtoon:s1');
  });

  it('a series: bookmark a chapter, the Bookmarked filter, Select then a long-press range, Mark as Read', async () => {
    await tile('demo-webtoon:s0').click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 5000 });
    const rows = s.locator('[data-testid="manga-chapter-row"]');
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);
    pick = 'Bookmark';
    const firstKey = await rows.nth(0).getAttribute('data-key');
    await longPress(rows.nth(0));
    await expect.poll(() => s.locator(`[data-key="${firstKey}"] .chapter-bookmark`).count(), { timeout: 5000 }).toBe(1);
    await s.getByTestId('manga-chapter-filter').click();
    await shell.page.getByTestId('manga-cf-bookmarked').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(1);
    await shell.page.getByTestId('manga-cf-bookmarked').click();
    await shell.page.getByTestId('manga-chapter-sheet').getByTestId('sheet-close').click();
    await expect.poll(() => shell.page.getByTestId('manga-chapter-sheet').count(), { timeout: 3000 }).toBe(0);
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);

    // Select (row 1 picked); a long-press on row 4 picks 1-4; the selection menu: Mark as Read.
    pick = 'Select';
    await longPress(rows.nth(1));
    await top().getByTestId('manga-select-bar').waitFor({ timeout: 5000 });
    await longPress(rows.nth(4));
    await expect.poll(() => s.locator('[data-testid="manga-chapter-row"].is-selected').count(), { timeout: 5000 }).toBe(4);
    await shell.page.screenshot({ path: path.join(shots, 'manga-migrate-chapter-range.png') });
    const picked = await s.locator('[data-testid="manga-chapter-row"].is-selected').evaluateAll((els) => els.map((e) => e.getAttribute('data-key')));
    pick = 'Mark as Read';
    await top().getByTestId('manga-select-more').click();
    await expect.poll(() => top().getByTestId('manga-select-bar').count(), { timeout: 5000 }).toBe(0);
    for (const k of picked) await expect.poll(() => s.locator(`[data-key="${k}"] .chapter-row`).getAttribute('class'), { timeout: 5000 }).toContain('is-read');
    await back();
  });

  it('a series page: download button per chapter, the ⋯ menu, Add to Library into categories (New Category…, last used, long-press)', async () => {
    await tile('demo-webtoon:s1').click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 5000 });
    const rows = s.locator('[data-testid="manga-chapter-row"]');
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);
    // The row's download button: arrow → (ring) → check; the check offers Delete Download.
    // (the newest chapters of a demo series can be locked: those show a lock and no download)
    const key = await rows.filter({ has: shell.page.getByTestId('manga-chapter-download') }).first().getAttribute('data-key');
    expect(await s.getByTestId('manga-chapter-locked').count()).toBeGreaterThan(0);
    expect(await s.getByTestId('manga-chapter-locked').count()).toBe(await s.locator('[data-testid="manga-chapter-row"]:has(.chapter-row.is-locked)').count());
    const row = s.locator(`[data-testid="manga-chapter-row"][data-key="${key}"]`);
    await row.getByTestId('manga-chapter-download').click();
    await expect.poll(() => row.getByTestId('manga-chapter-downloaded').count(), { timeout: 20_000 }).toBe(1);
    await shell.page.screenshot({ path: path.join(shots, 'manga-series-chapter-downloaded.png') });
    pick = 'Delete Download';
    await row.getByTestId('manga-chapter-downloaded').click();
    await expect.poll(() => row.getByTestId('manga-chapter-download').count(), { timeout: 10_000 }).toBe(1);
    expect(sheets[sheets.length - 1]).toEqual(['Delete Download']);

    // ⋯ holds what used to sit between the genres and the chapters: one "other sources" entry (Search All Sources is
    // inside its sheet), separate from Migrate (which moves the progress).
    pick = '';
    await s.getByTestId('manga-series-more').click();
    await expect.poll(() => sheets[sheets.length - 1]?.includes('Migrate to Another Source…'), { timeout: 5000 }).toBe(true);
    expect(sheets[sheets.length - 1]).toEqual(expect.arrayContaining(['Edit Categories…', 'Migrate to Another Source…']));
    expect(sheets[sheets.length - 1]?.filter((t) => /Other Sources|Also On/.test(t))).toHaveLength(1);
    expect(sheets[sheets.length - 1]).not.toContain('Search All Sources');
    expect(await s.locator('[data-testid="manga-migrate"], [data-testid="manga-also-on"], [data-testid="manga-global-search"]').count()).toBe(0);

    const toggle = s.getByTestId('manga-library-toggle');
    const inLib = (): Promise<string | null> => toggle.getAttribute('aria-pressed');
    const cats = (): Promise<string[]> => shell.page.evaluate(() => (JSON.parse(localStorage.getItem('tachinovel.v2.manga.demo') ?? '{}') as { library?: Record<string, { categoryIds: string[] }> }).library?.['demo-webtoon:s1']?.categoryIds ?? ['(gone)']);
    const sheet = shell.page.getByTestId('manga-category-sheet');
    // No categories yet: Add to Library adds to Default at once.
    await toggle.click();
    await expect.poll(inLib, { timeout: 5000 }).toBe('false');
    await toggle.click();
    await expect.poll(inLib, { timeout: 5000 }).toBe('true');
    expect(await sheet.count()).toBe(0);

    // Edit Categories: New Category… typed inline is created and checked; Save moves the series there.
    pick = 'Edit Categories…';
    await s.getByTestId('manga-series-more').click();
    await sheet.getByTestId('manga-category-new').click();
    await sheet.getByTestId('manga-category-new-name').fill('Weekly');
    await sheet.getByTestId('manga-category-new-name').press('Enter');
    await expect.poll(() => sheet.locator('[data-testid="manga-category-option"][aria-checked="true"]').count(), { timeout: 5000 }).toBe(1);
    await sheet.getByTestId('manga-category-save').click();
    await expect.poll(cats, { timeout: 5000 }).toHaveLength(1);

    // Now there are categories: Add to Library asks, with the last-used one checked.
    await toggle.click();
    await expect.poll(inLib, { timeout: 5000 }).toBe('false');
    await toggle.click();
    await expect.poll(() => sheet.locator('[data-testid="manga-category-option"][aria-checked="true"]').count(), { timeout: 5000 }).toBe(1);
    await shell.page.waitForTimeout(400);
    await shell.page.screenshot({ path: path.join(shots, 'manga-series-category-sheet.png') });
    await sheet.getByTestId('manga-category-save').click();
    await expect.poll(inLib, { timeout: 5000 }).toBe('true');
    await expect.poll(cats, { timeout: 5000 }).toHaveLength(1);

    // A long-press on Add to Library skips the sheet: straight into the last-used category.
    await toggle.click();
    await expect.poll(inLib, { timeout: 5000 }).toBe('false');
    await expect.poll(() => sheet.count(), { timeout: 3000 }).toBe(0);
    await longPress(toggle);
    await expect.poll(inLib, { timeout: 5000 }).toBe('true');
    expect(await sheet.count()).toBe(0);
    await expect.poll(cats, { timeout: 5000 }).toHaveLength(1);

    // Back to Default (the next tests look at the Default tab).
    await s.getByTestId('manga-series-more').click();
    await sheet.locator('[data-testid="manga-category-option"]').first().click();
    await sheet.getByTestId('manga-category-save').click();
    await expect.poll(cats, { timeout: 5000 }).toEqual([]);
    await back();
  });

  it('Library Sort & Filter: Source Missing keeps only the gone series (Select All → Migrate); sort reverses; list display', async () => {
    const lib = pane('library');
    await lib.getByTestId('manga-library-options').click();
    const sheet = shell.page.getByTestId('manga-library-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByTestId('manga-filter-gone').click();
    await expect.poll(libKeys, { timeout: 5000 }).toEqual(['demo-gone:s1']);
    // A-Z then tap again: Z-A (the order on screen follows).
    await sheet.getByTestId('manga-filter-gone').click();
    await sheet.getByTestId('manga-sort-alpha').click();
    const az = await libKeys();
    await sheet.getByTestId('manga-sort-alpha').click();
    await expect.poll(libKeys, { timeout: 5000 }).toEqual([...az].reverse());
    await sheet.getByTestId('manga-sort-alpha').click();
    await sheet.getByTestId('manga-filter-gone').click();
    await sheet.getByTestId('sheet-close').click();
    await expect.poll(() => shell.page.getByTestId('manga-library-sheet').count(), { timeout: 3000 }).toBe(0);
    // Select All → Migrate with one gone series opens its migrate screen.
    pick = 'Select Series';
    await lib.getByTestId('manga-library-more').click();
    await lib.getByTestId('manga-select-all').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await lib.getByTestId('manga-sel-migrate').click();
    await top().getByTestId('screen-migrate').waitFor({ timeout: 5000 });
    await back();
    // Clear the filter (the next tests use the whole library) and leave select mode.
    if (await lib.getByTestId('manga-select-toolbar').isVisible().catch(() => false)) await lib.getByTestId('manga-select-done').click().catch(() => undefined);
    await lib.getByTestId('manga-library-options').click();
    await shell.page.getByTestId('manga-filter-gone').click();
    await shell.page.getByTestId('manga-library-sheet').getByTestId('sheet-close').click();
    await expect.poll(() => libKeys().then((k) => k.length), { timeout: 5000 }).toBe(4);
  });

  it('⋯ › New Chapters by Date opens the Manhwa New Chapters list (not a tab); Manhwa › More has it too', async () => {
    const lib = pane('library');
    pick = 'New Chapters by Date';
    await lib.getByTestId('manga-library-more').click();
    const scr = top().getByTestId('screen-manga-new');
    await scr.waitFor({ timeout: 5000 });
    expect(sheets.at(-1)).toEqual(['Update Library', 'Select Series', 'New Chapters by Date', 'Search All Sources']);
    await back();
    await shell.page.getByTestId('manga-tab-more').click();
    await pane('more').getByTestId('manga-more-new').click();
    await top().getByTestId('screen-manga-new').waitFor({ timeout: 5000 });
    await back();
    await shell.page.getByTestId('manga-tab-library').click();
  });

  it('a series whose source is gone migrates: search, preview of what carries, Migrate opens it on the new source', async () => {
    pick = 'Migrate to Another Source';
    await tile('demo-gone:s1').click();
    const m = top().getByTestId('screen-migrate');
    await m.waitFor({ timeout: 5000 });
    await expect.poll(() => m.locator('[data-testid="migrate-candidate"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await shell.page.screenshot({ path: path.join(shots, 'manga-migrate-search.png') });
    await m.locator('[data-testid="migrate-candidate"]').first().click();
    const sheet = shell.page.getByTestId('migrate-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await expect.poll(() => sheet.getByTestId('migrate-preview').textContent(), { timeout: 5000 }).toContain('read chapters keep their read marks');
    await shell.page.screenshot({ path: path.join(shots, 'manga-migrate-preview.png') });
    await sheet.locator('.mig2-go').click();
    await top().getByTestId('screen-manga-series').waitFor({ timeout: 5000 });
    // The two read chapters moved with it (the demo keeps its state in localStorage).
    const moved = await shell.page.evaluate(() => {
      const st = JSON.parse(localStorage.getItem('tachinovel.v2.manga.demo') ?? '{}') as { read: Record<string, Record<string, { read: boolean }>> };
      return { gone: 'demo-gone:s1' in st.read, carried: Object.entries(st.read).filter(([k, m]) => k !== 'demo-webtoon:s0' && m.c1?.read && m.c2?.read).map(([k]) => k) };
    });
    expect(moved.gone).toBe(false);
    expect(moved.carried).toHaveLength(1);
    await back();
    await expect.poll(libKeys, { timeout: 5000 }).not.toContain('demo-gone:s1');
    expect((await libKeys()).length).toBe(4);
  });

  it('Settings › Manhwa › Sources: Migrate Series opens the bulk screen for a source', async () => {
    await shell.page.getByTestId('manga-tab-more').click();
    await pane('more').getByTestId('manga-more-settings').click();
    const set = top().getByTestId('screen-settings-manga');
    await set.waitFor({ timeout: 5000 });
    const row = set.getByTestId('manga-migrate-from-demo-webtoon');
    await row.scrollIntoViewIfNeeded();
    await row.click();
    const all = top().getByTestId('screen-migrate-all');
    await all.waitFor({ timeout: 10_000 });
    await expect.poll(() => all.locator('[data-testid="migrate-all-target"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await all.getByTestId('migrate-all-any').waitFor({ timeout: 5000 });
    await shell.page.screenshot({ path: path.join(shots, 'manga-migrate-all.png') });
    await back();
    await back();
  });

  it('no page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
