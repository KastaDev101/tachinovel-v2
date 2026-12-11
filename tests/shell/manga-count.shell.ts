/**
 * Manhwa's chapter-count filter (src/ui/discover/count-filter.ts) and the Browse group pills, in the built UI (PC
 * shell, personal flavor, Demo Sources on: made-up sources only, no site is contacted). Demo Manga's list gives each
 * series' count; the other demo sources don't, so theirs are counted in the background (manga.chapterCount):
 * - Browse's "Everything in" grid: a quick pick, tiles show their count or "Counting…", never a wrong pass, the chip
 *   clears it, the range is kept per screen type;
 * - search: a custom "between" range from the keypad fields;
 * - Library: the Library sheet's Chapter Count row, Chapter Count sort, a series that can't be counted is hidden;
 * - the pills: one balanced group (equal widths, equal margins) at 440 pt and still fitting at 375 pt; screenshots in
 *   docs/design/browse-groups/pills-*.png.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const designDir = path.join(root, 'docs', 'design', 'browse-groups');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const feed = () => pane('browse').locator('.mg-feed.is-active');

/** Seven countable library series (no categories) and one whose source is gone (it can't be counted). */
const DEMO_STATE = JSON.stringify({
  library: Object.fromEntries([
    ...[0, 1, 2, 3, 4, 5, 6].map((i): [string, object] => [`demo-webtoon:s${i}`, { addedAt: 10 - i, categoryIds: [] }]),
    ['demo-gone:s1', { addedAt: 1, categoryIds: [], title: 'Solo' }] as [string, object],
  ]) as Record<string, object>,
  categories: [],
  read: {},
  history: [],
});

/** The counts on the rendered tiles of a grid (null: still "Counting…" or no count shown). */
async function badgeCounts(grid: ReturnType<typeof top>): Promise<(number | null)[]> {
  return grid.locator('.grid-item').evaluateAll((els) =>
    els.map((el) => {
      const b = el.querySelector('[data-testid="count-badge"]');
      return b ? Number.parseInt((b.textContent ?? '').replace(/[^0-9]/g, ''), 10) : null;
    }),
  );
}

describe('Manhwa chapter-count filter and Browse pills (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(designDir, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-manga-count');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: [] },
      initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.manga.demo': DEMO_STATE, 'tachinovel.v2.readerTips': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-manhwa').click();
    await shell.page.getByTestId('manga-tab-browse').click();
    await feed().getByTestId('manga-everything-grid').waitFor({ timeout: 15_000 });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('pills: one balanced group of equal widths at 440 pt, still fitting at 375 pt', async () => {
    const row = pane('browse').getByTestId('manga-browse-groups');
    for (const [w, h] of [
      [440, 956],
      [375, 812],
    ] as const) {
      await shell.page.setViewportSize({ width: w, height: h });
      await shell.page.waitForTimeout(300);
      const m = await row.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const pills = [...el.querySelectorAll('[data-testid="manga-browse-pill"]')].map((p) => ({ box: p.getBoundingClientRect(), clipped: p.scrollWidth > p.clientWidth + 1 }));
        const style = getComputedStyle(el);
        return {
          scrolls: el.scrollWidth > el.clientWidth + 1,
          widths: pills.map((p) => p.box.width),
          clipped: pills.some((p) => p.clipped),
          left: (pills[0]?.box.left ?? 0) - r.left - Number.parseFloat(style.paddingLeft),
          right: r.right - Number.parseFloat(style.paddingRight) - (pills[pills.length - 1]?.box.right ?? 0),
          gaps: pills.slice(1).map((p, i) => p.box.left - (pills[i]?.box.right ?? 0)),
          screenLeft: pills[0]?.box.left ?? 0,
          screenRight: window.innerWidth - (pills[pills.length - 1]?.box.right ?? 0),
        };
      });
      expect(m.widths).toHaveLength(4);
      expect(m.scrolls).toBe(false);
      expect(m.clipped).toBe(false);
      // Equal widths, equal gaps, the same margin both sides (centered as a group).
      expect(Math.max(...m.widths) - Math.min(...m.widths)).toBeLessThan(1);
      expect(Math.max(...m.gaps) - Math.min(...m.gaps)).toBeLessThan(1);
      expect(Math.abs(m.left)).toBeLessThan(1);
      expect(Math.abs(m.right)).toBeLessThan(1);
      expect(Math.abs(m.screenLeft - m.screenRight)).toBeLessThan(1);
      // The search box above lines up with the pills.
      const search = await pane('browse').locator('.mg-c-search .search-box').boundingBox();
      expect(Math.abs((search?.x ?? 0) - m.screenLeft)).toBeLessThan(1);
      expect(Math.abs(w - (search?.x ?? 0) - (search?.width ?? 0) - m.screenRight)).toBeLessThan(1);
      await shell.page.screenshot({ path: path.join(designDir, `pills-${w}.png`), clip: { x: 0, y: 0, width: w, height: 260 } });
    }
    // Romance picked: the tint moves, the group stays put.
    await pane('browse').locator('[data-testid="manga-browse-pill"][data-group="romance"]').click();
    await shell.page.waitForTimeout(300);
    await shell.page.screenshot({ path: path.join(designDir, 'pills-375-romance.png'), clip: { x: 0, y: 0, width: 375, height: 260 } });
    await pane('browse').locator('[data-testid="manga-browse-pill"][data-group="general"]').click();
    await shell.page.setViewportSize({ width: 393, height: 852 });
    await shell.page.waitForTimeout(300);
  });

  it('Browse: 200+ shows only series with 200 or more chapters, counting the rest in the background', async () => {
    const section = feed().getByTestId('manga-everything');
    await section.getByTestId('manga-count-pick').scrollIntoViewIfNeeded();
    await section.getByTestId('manga-count-pick').click();
    await shell.page.getByTestId('manga-count-sheet').waitFor();
    await shell.page.locator('[data-testid="manga-count-sheet-preset"][data-min="200"]').click();
    await expect.poll(() => section.getByTestId('manga-count-chip').textContent()).toBe('200+ ch');
    // The context bar shows the range too.
    expect(await pane('browse').getByTestId('manga-context-count').textContent()).toBe('200+ ch');
    const grid = feed().getByTestId('manga-everything-grid');
    // Never a wrong pass: every tile shown either has a count of 200 or more, or is still being counted.
    await expect
      .poll(
        async () => {
          const counts = await badgeCounts(grid);
          if (counts.some((n) => n !== null && n < 200)) return 'wrong pass';
          return counts.length > 0 && counts.every((n) => n !== null) ? 'counted' : 'counting';
        },
        { timeout: 30_000, interval: 500 },
      )
      .toBe('counted');
    // Kept for this screen type.
    const saved = await shell.page.evaluate(() => JSON.parse(localStorage.getItem('tachinovel.v2.countFilters') ?? '{}') as Record<string, unknown>);
    expect(saved['manga.browse']).toEqual({ min: 200 });
    // ✕ clears it: every tile again, the plain "Chapters" button back.
    await section.getByTestId('manga-count-clear').click();
    await section.getByTestId('manga-count-pick').waitFor();
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles'))).toBeGreaterThan(20);
  });

  it('search: a custom 100–150 range from the keypad fields', async () => {
    await pane('browse').locator('.screen-scroll').evaluate((el) => (el.scrollTop = 0));
    await shell.page.waitForTimeout(400);
    const field = pane('browse').getByTestId('manga-global-search-field');
    await field.fill('Hunter');
    await field.press('Enter');
    await top().getByTestId('screen-manga-search').waitFor({ timeout: 10_000 });
    const grid = top().getByTestId('manga-search-grid');
    await grid.waitFor({ timeout: 15_000 });
    await top().getByTestId('manga-count-pick').click();
    await shell.page.getByTestId('manga-count-sheet').waitFor();
    await shell.page.getByTestId('manga-count-sheet').getByRole('tab', { name: 'Between' }).click();
    await shell.page.getByTestId('manga-count-sheet-a').fill('100');
    await shell.page.getByTestId('manga-count-sheet-b').fill('150');
    await expect.poll(() => shell.page.getByTestId('manga-count-sheet-hint').textContent()).toContain('100 to 150 chapters');
    await shell.page.locator('.cs-apply').click();
    await expect.poll(() => top().getByTestId('manga-count-chip').textContent()).toBe('100–150 ch');
    await expect
      .poll(
        async () => {
          const counts = await badgeCounts(grid);
          if (counts.some((n) => n !== null && (n < 100 || n > 150))) return 'wrong pass';
          return counts.every((n) => n !== null) ? 'counted' : 'counting';
        },
        { timeout: 30_000, interval: 500 },
      )
      .toBe('counted');
    // Search keeps its own range; Browse's stays cleared.
    const saved = await shell.page.evaluate(() => JSON.parse(localStorage.getItem('tachinovel.v2.countFilters') ?? '{}') as Record<string, unknown>);
    expect(saved['manga.search']).toEqual({ min: 100, max: 150 });
    expect(saved['manga.browse']).toBeUndefined();
    await top().getByTestId('manga-count-clear').click();
    await top().locator('[data-testid="nav-back"]').first().click();
    await shell.page.waitForTimeout(500);
  });

  it('Library: Chapter Count sort, then "at least" from the Library sheet; the series that can’t be counted is hidden', async () => {
    await shell.page.getByTestId('manga-tab-library').click();
    const lib = pane('library');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    const grid = lib.getByTestId('manga-library-grid');
    await expect.poll(() => grid.locator('.grid-hit').count(), { timeout: 10_000 }).toBe(8);
    // Sort by Chapter Count: each series' count in its line, most first, the uncountable one last.
    await lib.getByTestId('manga-library-options').click();
    await shell.page.getByTestId('manga-sort-chapters').click();
    await shell.page.keyboard.press('Escape');
    await shell.page.waitForTimeout(400);
    const lines = async (): Promise<string[]> => grid.locator('.grid-item').evaluateAll((els) => els.map((el) => el.querySelector('.grid-subtitle')?.textContent ?? ''));
    const counts = (await lines()).map((s) => /^(\d+) chapters?$/.exec(s)?.[1]).filter((x): x is string => x !== undefined).map(Number);
    expect(counts).toHaveLength(7);
    expect([...counts].sort((a, b) => b - a)).toEqual(counts);
    // At least the median count, typed in the sheet's field.
    const min = counts[3] as number;
    if (await shell.page.getByTestId('manga-library-sheet').isVisible().catch(() => false)) await shell.page.keyboard.press('Escape');
    await lib.getByTestId('manga-library-options').click();
    await shell.page.getByTestId('manga-filter-chapters').click();
    await shell.page.getByTestId('manga-library-count-sheet').waitFor({ timeout: 10_000 });
    await shell.page.getByTestId('manga-library-count-sheet-a').fill(String(min));
    await expect.poll(() => shell.page.getByTestId('manga-library-count-sheet-hint').textContent()).toContain(`${min} or more chapters`);
    await shell.page.locator('.cs-apply').click();
    await expect.poll(() => lib.getByTestId('manga-library-count-chip').textContent()).toBe(`${min}+ ch`);
    await expect.poll(() => grid.locator('.grid-hit').count()).toBe(counts.filter((n) => n >= min).length);
    for (const s of await lines()) expect(Number(/^(\d+)/.exec(s)?.[1])).toBeGreaterThanOrEqual(min);
    // The series from the removed source can't be counted: hidden, and the bar says so.
    expect(await grid.locator('.grid-hit[data-key="demo-gone:s1"]').count()).toBe(0);
    expect(await lib.getByTestId('manga-library-count-status').textContent()).toBe('1 couldn’t be counted');
    // Clearing brings everything back; sort back to Last Read.
    await lib.getByTestId('manga-library-count-clear').click();
    await expect.poll(() => grid.locator('.grid-hit').count()).toBe(8);
    await lib.getByTestId('manga-library-options').click();
    await shell.page.getByTestId('manga-sort-lastRead').click();
    await shell.page.keyboard.press('Escape');
  });

  it('ran without page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
