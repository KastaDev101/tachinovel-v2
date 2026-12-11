/**
 * Whole-app user flows in the built UI (PC shell, personal flavor). Made-up sources only (the synthetic novel site in
 * tests/fixtures/demo-site, Manhwa and Anime demo sources); no site is contacted. Each flow follows the real taps and
 * then checks every screen that shows the result, against the items' own data:
 *  - Web Novels: Add to Library asks which categories (like Manhwa and Anime; tools/v1-add-to.ts) → the category's
 *    Library tab; read → progress on the novel page and History's Continue card; download (a locked pick is named)
 *    → Downloads › On This iPhone; Library sort (A–Z) and Unread filter checked against each novel.
 *  - Backup → restore round trip through Settings › Backup & Restore (remove + restore brings the novel, its category
 *    and its read chapter back).
 *  - Web Novels: More › Migrate to a second made-up source keeps the category and progress.
 *  - Manhwa: Add to Library from Browse into a category → that Library tab; Alphabetical sort and Unread filter
 *    checked against each tile's own title and unread count.
 *  - Anime: Add to Library from Browse (the list sheet) → that list's Library tab; Remove → gone from the Library.
 * The button-level sweep of every screen is the crawler (`npm run crawl:app`, docs/qa.md); these are the flows.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import type { Route } from '../helpers/native-mock.ts';
import { openAppSettings, openNovelsMore, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const fx = (n: string): string => readFileSync(path.join(root, 'tests', 'fixtures', 'demo-site', n), 'utf8');
const SITE = 'https://novels.example.test/';
/** A second made-up source with the same novel, to migrate to. */
const MIRROR = 'https://mirror.example.test/';
const mirrorSpec = (): string => JSON.stringify({ ...(JSON.parse(fx('spec.json')) as Record<string, unknown>), id: 'demo-mirror', name: 'Demo Mirror', site: MIRROR });
const routes: Record<string, Route> = {
  [`${SITE}popular?page=1`]: { body: fx('popular.html') },
  [`${SITE}popular?page=2`]: { body: '<html><body></body></html>' },
  [`${SITE}latest?page=1`]: { body: fx('popular.html') },
  [`${SITE}novel/alpha`]: { body: fx('novel-alpha.html') },
  [`${SITE}novel/alpha/1`]: { body: fx('chapter-alpha-1.html') },
  [`${SITE}novel/alpha/2`]: { body: '<html><body><div id="content"><p>Chapter 2 - The Hall</p><p>The hall was long and very quiet tonight.</p></div></body></html>' },
  [`${SITE}novel/alpha/3`]: { body: fx('chapter-alpha-3.html') },
  [`${MIRROR}search?q=Alpha%20Story&page=1`]: { body: fx('popular.html') },
  [`${MIRROR}novel/alpha`]: { body: fx('novel-alpha.html') },
};

let shell: PcShell;
const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="${tab}"]`);

async function settle(): Promise<void> {
  await shell.page.waitForFunction(() => !document.querySelector('.nav-root.is-animating'));
  await shell.page.waitForTimeout(300);
}

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"], [data-testid="reader-back"], [data-testid="manga-reader-back"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await settle();
}

async function toRoot(): Promise<void> {
  while ((await layers()) > 1) await back();
}

async function section(id: 'novels' | 'manhwa' | 'anime' | 'ero' | 'settings'): Promise<void> {
  await toRoot();
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.getByTestId('section-switcher').click();
  await shell.page.getByTestId(`section-${id}`).click();
  await shell.page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
  await settle();
}

async function longPress(target: ReturnType<typeof top>): Promise<void> {
  await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shell.page.waitForTimeout(400);
  const box = await target.boundingBox();
  if (!box) throw new Error('nothing to press');
  await shell.page.mouse.move(box.x + Math.min(40, box.width / 2), box.y + Math.min(20, box.height / 2));
  await shell.page.mouse.down();
  await shell.page.waitForTimeout(700);
  await shell.page.mouse.up();
}

/** The Library grid's tiles (Web Novels): name and unread badge, in screen order. */
const novelTiles = () =>
  pane('library')
    .locator('[data-testid="library-grid"] .grid-hit')
    .evaluateAll((els) => els.map((e) => ({ name: (e.querySelector('.grid-title, .grid-compact-title .clamp-2')?.textContent ?? e.getAttribute('aria-label') ?? '').trim(), unread: Number(e.querySelector('.badge-unread, .unread-badge, [data-testid="unread-badge"]')?.textContent ?? '0') || 0 })));

describe('Whole-app flows (PC shell, made-up sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-app-flows');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      // Native popups answer their first option: the backup row's "Restore…", "Replace Everything" confirmed.
      core: { routes, answers: [] },
      beforeLoad: async (core) => {
        await core.call('sources.install', { code: fx('spec.json') });
        await core.call('sources.install', { code: mirrorSpec() });
        await core.call('categories.save', { categories: [{ id: 'reading', name: 'Reading', order: 0 }] });
      },
      initStorage: { 'tachinovel.tips.reader': '1', 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.anime.demoOn': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await settle();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('Web Novels: Add to Library into a category puts it on that Library tab', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await shell.page.getByTestId('source-demo-library').first().click();
    const card = top().locator('[data-testid="browse-grid"] .grid-hit').first();
    await expect.poll(() => card.getAttribute('aria-label'), { timeout: 15_000 }).toBe('Alpha Story');
    await card.click();
    await expect.poll(() => top().getByTestId('novel-title').textContent(), { timeout: 15_000 }).toBe('Alpha Story');
    await top().getByTestId('library-toggle').click();
    const picker = shell.page.getByTestId('category-picker');
    await picker.waitFor({ timeout: 5000 });
    await picker.locator('[data-testid="category-option"][data-id="reading"]').click();
    await expect.poll(() => picker.locator('[data-testid="category-option"][data-id="reading"]').getAttribute('aria-checked')).toBe('true');
    await shell.page.getByTestId('category-picker-save').click();
    await expect.poll(() => top().getByTestId('library-toggle').textContent(), { timeout: 5000 }).toMatch(/In Library/i);
    // The core has it in that category.
    const lib = await shell.core.call<{ name: string; categoryIds: string[] }[]>('library.list');
    expect(lib.map((e) => [e.name, e.categoryIds])).toEqual([['Alpha Story', ['reading']]]);
    await toRoot();
    await shell.page.getByTestId('tab-library').click();
    await pane('library').getByTestId('category-tab-reading').click();
    await expect.poll(async () => (await novelTiles()).map((t) => t.name), { timeout: 5000 }).toEqual(['Alpha Story']);
    // …and not in Default.
    await pane('library').getByTestId('category-tab-default').click();
    await expect.poll(async () => (await novelTiles()).length, { timeout: 5000 }).toBe(0);
  });

  it('Web Novels: reading saves progress (novel page, History) and a download shows in the Downloads tab', async () => {
    await pane('library').getByTestId('category-tab-reading').click();
    await pane('library').locator('[data-testid="library-grid"] .grid-hit').first().click();
    await expect.poll(() => top().getByTestId('chapter-row').count(), { timeout: 15_000 }).toBe(3);
    await top().getByTestId('resume').click();
    await shell.page.locator('[data-testid="reader-chapter"][data-status="ready"] [data-testid="reader-body"]').first().waitFor({ timeout: 15_000 });
    // Read to the end of chapter 1: it counts as read.
    await top().locator('.screen-scroll, .reader-scroll, [data-testid="reader-scroll"]').first().evaluate((el) => (el.scrollTop = el.scrollHeight));
    await shell.page.waitForTimeout(2500);
    await back();
    await expect.poll(() => top().getByTestId('resume').textContent(), { timeout: 5000 }).toMatch(/Chapter (1|2)/);
    // The core's library entry carries the progress (where Continue goes, one chapter fewer unread).
    const entry = (await shell.core.call<{ name: string; lastChapterPath?: string; unreadCount: number; chapterCount: number }[]>('library.list')).find((e) => e.name === 'Alpha Story');
    expect(entry?.lastChapterPath).toMatch(/^novel\/alpha\/[12]$/);
    expect(entry?.unreadCount).toBeLessThan(entry?.chapterCount ?? 0);
    expect((await shell.core.call<{ novelName: string }[]>('history.list', {})).map((h) => h.novelName)).toEqual(['Alpha Story']);
    // History lists it.
    await toRoot();
    await shell.page.getByTestId('tab-history').click();
    // The newest entry is History's Continue card (the rest are rows).
    await expect.poll(() => pane('history').getByTestId('history-continue').textContent(), { timeout: 5000 }).toContain('Alpha Story');
    // Download (select mode: long-press a chapter row, tap another, then Download).
    await shell.page.getByTestId('tab-library').click();
    await pane('library').getByTestId('category-tab-reading').click();
    await pane('library').locator('[data-testid="library-grid"] .grid-hit').first().click();
    await expect.poll(() => top().getByTestId('chapter-row').count(), { timeout: 15_000 }).toBe(3);
    // Pick chapter 3 (locked: coins) and chapter 2, then Download.
    await longPress(top().getByTestId('chapter-row').last());
    await top().getByTestId('chapter-row').nth(1).click();
    await top().getByTestId('chapter-toolbar').getByRole('button', { name: 'Download', exact: true }).click();
    // The download sheet says the locked one won't download and offers the other.
    const dlSheet = shell.page.getByTestId('audio-sheet');
    await dlSheet.waitFor({ timeout: 5000 });
    await expect.poll(() => dlSheet.getByTestId('audio-locked-note').textContent()).toContain('1 of the chapters you picked is locked');
    expect(await dlSheet.textContent()).toContain('Download 1 Chapter');
    const include = dlSheet.getByTestId('audio-include').locator('input');
    if (await include.isChecked()) await include.click();
    await dlSheet.getByRole('button', { name: 'Download', exact: true }).click();
    await expect
      .poll(async () => (await shell.core.call<{ name: string; downloadedCount: number }[]>('library.list')).find((e) => e.name === 'Alpha Story')?.downloadedCount, { timeout: 10_000 })
      .toBe(1);
    await toRoot();
    await shell.page.getByTestId('tab-downloads').click();
    const dl = pane('downloads').getByTestId('screen-novel-downloads');
    await dl.waitFor({ timeout: 5000 });
    // On This iPhone lists it by name with the core's count, and opens the novel.
    const row = dl.getByTestId('novel-dl-series');
    await expect.poll(() => row.allTextContents(), { timeout: 10_000 }).toEqual([expect.stringContaining('Alpha Story')]);
    expect(await row.textContent()).toContain('1 chapter downloaded');
    await row.click();
    await expect.poll(() => top().getByTestId('chapter-row').count(), { timeout: 15_000 }).toBe(3);
  });

  it('Web Novels: the Library sort (A–Z) and the Unread filter match each novel', async () => {
    // A second novel (Default category) so order and filters have something to decide.
    await shell.core.call('library.add', { novel: { pluginId: 'demo-library', path: 'novel/beta', name: 'Beta Tale', chapterCount: 2 }, categoryIds: ['reading'] });
    await shell.page.reload();
    await shell.page.locator('.nav-root > .layer').first().waitFor({ timeout: 20_000 });
    await settle();
    await shell.page.getByTestId('tab-library').click();
    await pane('library').getByTestId('screen-library').waitFor({ timeout: 10_000 });
    await pane('library').getByTestId('category-tab-reading').click();
    await pane('library').getByTestId('library-options').click();
    const sheet = shell.page.getByTestId('library-options-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await sheet.getByRole('tab', { name: 'Sort' }).click();
    const alpha = sheet.getByTestId('sort-alpha');
    await alpha.click();
    await shell.page.keyboard.press('Escape');
    await settle();
    const names = (await novelTiles()).map((t) => t.name);
    expect(names.length).toBe(2);
    const dir = (await shell.core.call<{ library: { sort: { by: string; dir: string } } }>('settings.set', { patch: {} })).library.sort;
    expect(dir.by).toBe('alpha');
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(dir.dir === 'asc' ? sorted : sorted.reverse());
    // Unread filter: only novels with unread chapters, by the library's own counts.
    const entries = await shell.core.call<{ name: string; unreadCount: number }[]>('library.list');
    const unreadOf = (e: (typeof entries)[number]): number => e.unreadCount;
    await pane('library').getByTestId('library-options').click();
    await sheet.getByRole('tab', { name: 'Filter' }).click();
    await sheet.getByTestId('filter-unread').click();
    await shell.page.keyboard.press('Escape');
    await settle();
    const shown = (await novelTiles()).map((t) => t.name).sort();
    expect(shown).toEqual(entries.filter((e) => unreadOf(e) > 0).map((e) => e.name).sort());
    // Off again: both back.
    await pane('library').getByTestId('library-options').click();
    await sheet.getByTestId('filter-unread').click();
    await shell.page.keyboard.press('Escape');
    await expect.poll(async () => (await novelTiles()).length, { timeout: 5000 }).toBe(2);
  });

  it('Backup → restore round trip (Settings › Backup & Restore) brings back the novel, its category and progress', async () => {
    await openAppSettings(shell.page);
    await shell.page.getByTestId('more-backup').click();
    const scr = top().getByTestId('screen-backup');
    await scr.waitFor({ timeout: 5000 });
    await scr.getByTestId('backup-create').click();
    await expect.poll(() => scr.getByTestId('backup-row').count(), { timeout: 10_000 }).toBe(1);
    // Lose it: remove Alpha Story from the library.
    const before = await shell.core.call<{ name: string; categoryIds: string[] }[]>('library.list');
    await shell.core.call('library.remove', { pluginId: 'demo-library', path: 'novel/alpha' });
    expect((await shell.core.call<{ name: string }[]>('library.list')).map((e) => e.name)).not.toContain('Alpha Story');
    // Restore it: the row's menu (first option: Restore…), Replace Everything (confirmed).
    await scr.getByTestId('backup-row').first().click();
    const sheet = shell.page.getByTestId('restore-sheet');
    await sheet.waitFor({ timeout: 10_000 });
    await expect.poll(() => sheet.getByTestId('restore-contents').textContent()).toMatch(/novel/i);
    await sheet.getByRole('button', { name: /Replace Everything/ }).click();
    await sheet.waitFor({ state: 'hidden', timeout: 10_000 });
    const after = await shell.core.call<{ name: string; categoryIds: string[]; lastChapterPath?: string }[]>('library.list');
    expect(after.map((e) => [e.name, e.categoryIds]).sort()).toEqual(before.map((e) => [e.name, e.categoryIds]).sort());
    expect(after.find((e) => e.name === 'Alpha Story')?.lastChapterPath).toMatch(/^novel\/alpha\/[12]$/);
    // The Library screen shows it again on its category tab.
    await section('novels');
    await shell.page.getByTestId('tab-library').click();
    await pane('library').getByTestId('category-tab-reading').click();
    await expect.poll(async () => (await novelTiles()).map((t) => t.name), { timeout: 5000 }).toContain('Alpha Story');
  });

  it('Web Novels: Migrate moves the novel to another source and keeps its category and progress', async () => {
    const before = (await shell.core.call<{ pluginId: string; name: string; categoryIds: string[]; lastChapterPath?: string; unreadCount: number }[]>('library.list')).find((e) => e.name === 'Alpha Story');
    expect(before?.pluginId).toBe('demo-library');
    await openNovelsMore(shell.page);
    await shell.page.getByTestId('more-migrate').click();
    const scr = top().getByTestId('screen-migrate');
    await scr.waitFor({ timeout: 5000 });
    await scr.getByTestId('migrate-novel').filter({ hasText: 'Alpha Story' }).first().click();
    const search = top().getByTestId('screen-migrate-search');
    await search.waitFor({ timeout: 5000 });
    const candidate = search.getByTestId('mig-demo-mirror').locator('[data-testid="migrate-candidate"][aria-label="Alpha Story, match"]');
    await candidate.waitFor({ timeout: 15_000 });
    await candidate.click();
    const sheet = shell.page.getByTestId('migrate-sheet');
    await sheet.waitFor({ timeout: 10_000 });
    await sheet.getByRole('button', { name: /^Migrate( Anyway)?$/ }).click();
    await expect
      .poll(async () => (await shell.core.call<{ pluginId: string; name: string }[]>('library.list')).filter((e) => e.name === 'Alpha Story').map((e) => e.pluginId), { timeout: 15_000 })
      .toEqual(['demo-mirror']);
    const after = (await shell.core.call<{ pluginId: string; name: string; categoryIds: string[]; lastChapterPath?: string }[]>('library.list')).find((e) => e.name === 'Alpha Story');
    expect(after?.categoryIds).toEqual(before?.categoryIds);
    expect(after?.lastChapterPath).toMatch(/^novel\/alpha\/[12]$/);
    // The Library shows it on the same category tab.
    await toRoot();
    await section('novels');
    await shell.page.getByTestId('tab-library').click();
    await pane('library').getByTestId('category-tab-reading').click();
    await expect.poll(async () => (await novelTiles()).map((t) => t.name), { timeout: 5000 }).toContain('Alpha Story');
  });

  it('Manhwa: Add to Library from Browse into a category puts it on that Library tab', async () => {
    await section('manhwa');
    await shell.page.getByTestId('manga-tab-browse').click();
    const b = pane('manga-browse');
    const popular = b.getByTestId('manga-row-popular');
    await expect.poll(() => popular.locator('[data-testid="manga-tile"]').count(), { timeout: 10_000 }).toBeGreaterThan(3);
    // A series that isn't in the library yet.
    const ids = await popular.locator('[data-testid="manga-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    const id = ids.find((x) => !['demo-webtoon:s0', 'demo-webtoon:s1', 'demo-webtoon:s2'].includes(x)) as string;
    await popular.locator(`[data-testid="manga-tile"][data-id="${id}"]`).click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 8000 });
    const title = ((await s.getByTestId('manga-title').textContent()) ?? '').trim();
    await s.getByTestId('manga-library-toggle').click();
    const cat = shell.page.getByTestId('manga-category-sheet');
    await cat.waitFor({ timeout: 5000 });
    await cat.getByText('Reading', { exact: true }).click();
    await shell.page.getByTestId('manga-category-save').click();
    await expect.poll(() => s.getByTestId('manga-library-toggle').textContent(), { timeout: 5000 }).toMatch(/In Library/i);
    await section('manhwa');
    await shell.page.getByTestId('manga-tab-library').click();
    const lib = pane('manga-library');
    await lib.getByTestId('manga-category-reading').click();
    await expect.poll(() => lib.locator(`[data-testid="manga-library-grid"] .grid-hit[data-key="${id}"]`).count(), { timeout: 5000 }).toBe(1);
    expect(await lib.locator(`[data-testid="manga-library-grid"] .grid-hit[data-key="${id}"]`).getAttribute('aria-label')).toContain(title);
  });

  it('Manhwa: the Alphabetical sort and the Unread filter match each series', async () => {
    const lib = pane('manga-library');
    await lib.getByTestId('manga-category-reading').click();
    const tiles = () =>
      lib.locator('[data-testid="manga-library-grid"] .grid-hit').evaluateAll((els) =>
        els.map((e) => ({ key: e.getAttribute('data-key') ?? '', name: (e.querySelector('.grid-title, .tile-title, .gs-name')?.textContent ?? e.getAttribute('aria-label') ?? '').trim(), unread: Number(e.querySelector('.badge-unread')?.textContent ?? '0') || 0 })),
      );
    const all = await tiles();
    expect(all.length).toBeGreaterThan(1);
    await lib.getByTestId('manga-library-options').click();
    const sheet = shell.page.getByTestId('manga-library-sheet');
    await sheet.getByText('Alphabetical', { exact: true }).click();
    await shell.page.keyboard.press('Escape');
    await settle();
    const names = (await tiles()).map((t) => t.name);
    const az = [...names].sort((a, b) => a.localeCompare(b));
    expect(names.join('|') === az.join('|') || names.join('|') === [...az].reverse().join('|')).toBe(true);
    // Unread: exactly the tiles whose own unread count is above zero.
    await lib.getByTestId('manga-library-options').click();
    await sheet.getByTestId('manga-filter-unread').click();
    await shell.page.keyboard.press('Escape');
    await settle();
    const unread = (await tiles()).map((t) => t.key).sort();
    expect(unread).toEqual(all.filter((t) => t.unread > 0).map((t) => t.key).sort());
    await lib.getByTestId('manga-library-options').click();
    await sheet.getByTestId('manga-filter-unread').click();
    await shell.page.keyboard.press('Escape');
    await expect.poll(async () => (await tiles()).length, { timeout: 5000 }).toBe(all.length);
  });

  it('Anime: Add to Library from Browse puts it on the picked list; Remove takes it out', async () => {
    await section('anime');
    await shell.page.getByTestId('anime-tab-browse').click();
    const row = pane('anime-browse').getByTestId('anime-row-trending');
    await expect.poll(() => row.locator('[data-testid="anime-tile"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    // A show that isn't in the library yet.
    const s = top().getByTestId('screen-anime-series');
    const toggle = s.getByTestId('anime-library-toggle');
    for (let i = 0; ; i++) {
      await row.locator('[data-testid="anime-tile"]').nth(i).click();
      await s.waitFor({ timeout: 8000 });
      await expect.poll(() => toggle.isEnabled(), { timeout: 8000 }).toBe(true);
      if ((await toggle.getAttribute('aria-pressed')) === 'false') break;
      expect(i).toBeLessThan(5);
      await back();
    }
    const name = ((await s.getByTestId('anime-title').textContent()) ?? '').trim();
    // Add asks which list (the last used one checked), like Manhwa's categories and Web Novels'.
    await toggle.click();
    const sheet = shell.page.getByTestId('anime-list-sheet');
    await sheet.waitFor({ timeout: 5000 });
    const picked = sheet.locator('[data-testid="anime-list-option"][aria-checked="true"]');
    await expect.poll(() => picked.count(), { timeout: 5000 }).toBe(1);
    const listId = (await picked.getAttribute('data-id')) ?? '';
    await sheet.getByTestId('anime-list-save').click();
    await expect.poll(() => toggle.getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');
    // With the "Added to …" toast still up, the Change List sheet's Remove is not under it (toasts go to the top while
    // a sheet is open, src/ui/shell/shell.css).
    expect(await shell.page.locator('.toast-text').filter({ hasText: 'Added to' }).isVisible()).toBe(true);
    await toggle.click();
    const change = shell.page.getByTestId('anime-list-sheet');
    const remove = change.getByTestId('anime-list-remove');
    await remove.waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(450);
    expect(
      await remove.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }),
    ).toBe(true);
    await change.locator('.sheet-backdrop').click({ position: { x: 40, y: 40 } });
    await change.waitFor({ state: 'hidden', timeout: 5000 });
    // The Library shows it on that list's tab.
    await section('anime');
    await shell.page.getByTestId('anime-tab-library').click();
    const lib = pane('anime-library');
    await lib.getByTestId(`anime-list-${listId}`).click();
    const tiles = () => lib.locator('[data-testid="anime-library-grid"] [data-testid="anime-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
    await expect.poll(tiles, { timeout: 5000 }).toContain(name);
    // The episode list's order is kept for the show across a relaunch (its core prefs; Bookmarked only, which shows
    // once an episode is bookmarked, is kept the same way: tests/anime-episode-view.test.ts).
    const openShow = async () => {
      await lib.locator(`[data-testid="anime-library-grid"] [data-testid="anime-tile"][aria-label="${name}"]`).click();
      const page = top().getByTestId('screen-anime-series');
      await page.waitFor({ timeout: 8000 });
      await page.getByTestId('anime-episode-sort').waitFor({ timeout: 8000 });
      return page;
    };
    const sv = await openShow();
    await sv.getByTestId('anime-episode-sort').click();
    await expect.poll(() => sv.getByTestId('anime-episode-sort').getAttribute('aria-label')).toBe('Order: newest first');
    await shell.page.waitForTimeout(300);
    await shell.page.reload();
    await shell.page.locator('.nav-root > .layer').first().waitFor({ timeout: 20_000 });
    await section('anime');
    await shell.page.getByTestId('anime-tab-library').click();
    await lib.getByTestId(`anime-list-${listId}`).click();
    await expect.poll(tiles, { timeout: 10_000 }).toContain(name);
    const sv2 = await openShow();
    await expect.poll(() => sv2.getByTestId('anime-episode-sort').getAttribute('aria-label'), { timeout: 5000 }).toBe('Order: newest first');
    // Back to the defaults (nothing kept), then Remove.
    await sv2.getByTestId('anime-episode-sort').click();
    // Remove (the series page's list sheet › Remove from Library): gone from the Library.
    const s2 = sv2;
    await s2.getByTestId('anime-library-toggle').click();
    const sheet2 = shell.page.getByTestId('anime-list-sheet');
    await sheet2.waitFor({ timeout: 5000 });
    await sheet2.getByTestId('anime-list-remove').click();
    await expect.poll(() => s2.getByTestId('anime-library-toggle').getAttribute('aria-pressed'), { timeout: 5000 }).toBe('false');
    await section('anime');
    await shell.page.getByTestId('anime-tab-library').click();
    await expect.poll(tiles, { timeout: 5000 }).not.toContain(name);
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
    expect(shell.consoleErrors.filter((e) => !/403|Failed to load resource|blocked/i.test(e))).toEqual([]);
  });
});
