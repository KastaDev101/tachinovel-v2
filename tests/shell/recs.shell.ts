/**
 * Top Rated and More Like This in the built UI (PC shell, personal flavor). AniList is answered by the native mock from
 * hand-written fixtures (tests/helpers/meta-fixtures.ts); Web Novels uses the made-up LNReader-format sources
 * (tests/helpers/novel-demo.ts) and Manhwa its Demo Sources, so no site or API is contacted (the shell blocks the rest).
 * Proves, for Web Novels and Manhwa:
 *   - Browse has a Top Rated row (ranked AniList titles with score badges), each tile matched to the owner's sources by
 *     their own searches: the source line names the source that has it, "Not in your sources" when none does, "In
 *     Library" for a library series, dimmed "Read · …" for one he has read;
 *   - See All: the ranked grid (rank numbers), the next page as you scroll, the Origin / Status / Genre filters (each
 *     one a new AniList ask with that filter), the AniList credit;
 *   - a tap opens the matched source's own series page; a title no source has opens a search of every source for it;
 *   - More Like This on a series page: AniList's recommendations of that series, then top rated with its tags, matched;
 *   - AniList busy: the error state (Rate Limited) with Try Again, which fills the grid once AniList answers;
 *   - no share buttons on these screens.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { META_FIXTURE, metaAsks, metaRouter } from '../helpers/meta-fixtures.ts';
import { NOVEL_DEMO_SOURCES, novelDemoPlugin, novelDemoRouter } from '../helpers/novel-demo.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'recs');

let shell: PcShell;
const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = () => shell.page.locator('.nav-root > .layer').count();
const novelBrowse = () => shell.page.locator('.section-pane.is-active .tab-pane.is-active [data-testid="screen-browse"]');
const mangaPane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const meta = () => metaAsks(shell.core.requests);
const anilistUp = metaRouter();
const anilistBusy = metaRouter({ fail: { status: 429, fixture: META_FIXTURE.error429 } });
/** AniList answers 429 while this is on (the error state's test). */
let anilistDown = false;
const anilistRouter: typeof anilistUp = (req) => (anilistDown ? anilistBusy(req) : anilistUp(req));

type Loc = ReturnType<typeof top>;

async function back(): Promise<void> {
  const n = await layers();
  await top().getByTestId('nav-back').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
}

async function switchTo(id: string): Promise<void> {
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.locator('[data-testid="section-switcher"]').click();
  await shell.page.locator(`[data-testid="section-${id}"]`).click();
  await shell.page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
}

/** A tile by its title, once its source line has settled (no longer "Looking in your sources…"). */
async function tileLine(scope: Loc, title: string): Promise<string> {
  const tile = scope.locator(`[data-testid="recs-tile"][data-title="${title}"]`).first();
  await tile.waitFor({ timeout: 15_000 });
  await expect.poll(() => tile.getAttribute('data-match'), { timeout: 20_000 }).not.toMatch(/^(waiting|searching)$/);
  return (await tile.getByTestId('recs-source').textContent()) ?? '';
}

async function noShare(scope: Loc): Promise<void> {
  expect(await scope.getByRole('button', { name: /share/i }).count()).toBe(0);
}

describe('Top Rated + More Like This (PC shell, fixtures + demo sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-recs');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: NOVEL_DEMO_SOURCES.map(() => 0), router: (req) => anilistRouter(req) ?? novelDemoRouter(req) },
      beforeLoad: async (core) => {
        for (const s of NOVEL_DEMO_SOURCES) await core.call('sources.install', { code: novelDemoPlugin(s) });
        await core.call('sources.setEnabled', { id: 'stonescape', enabled: false });
        // In the library and read: Moonlit Cartographer (Lantern Library).
        const page = await core.call<{ details: { pluginId: string; path: string; name: string }; chapters: { path: string }[] }>('novel.get', { pluginId: 'demo-lantern', path: 'novel/moonlit-cartographer' });
        await core.call('library.add', { novel: page.details, categoryIds: [] });
        await core.call('progress.save', { pluginId: 'demo-lantern', novelPath: 'novel/moonlit-cartographer', chapterPath: page.chapters[0]?.path, position: { percent: 0.3, paragraph: 2 } });
      },
      initStorage: { 'tachinovel.tips.reader': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.browse.getStarted.dismissed': '1', 'tachinovel.v2.manga.demoOn': '1' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    for (let i = 0; i < 3; i++) {
      const skip = shell.page.getByTestId('onboarding-skip');
      if (await skip.isVisible().catch(() => false)) await skip.click();
      const wn = shell.page.getByTestId('whats-new');
      if (await wn.isVisible().catch(() => false)) await wn.getByRole('button', { name: 'Continue' }).click();
      await shell.page.waitForTimeout(400);
    }
  }, 240_000);

  afterAll(async () => {
    await shell?.close();
  });

  it('Web Novels › Browse: a Top Rated row, each title matched to the sources that have it', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await novelBrowse().waitFor({ timeout: 10_000 });
    const row = novelBrowse().getByTestId('novel-row-top-rated');
    await row.scrollIntoViewIfNeeded().catch(() => undefined);
    await expect.poll(() => row.getByTestId('recs-tile').count(), { timeout: 20_000 }).toBe(6);
    // Order and placement: AniList's ranking, right below Latest Updates.
    expect(await row.getByTestId('recs-tile').evaluateAll((els) => els.map((e) => e.getAttribute('data-title')))).toEqual(['The Clockwork Heir', 'Signal From Europa', 'Pale Harbor', 'Moonlit Cartographer', 'A Story No Source Lists', 'Glass Garden Murders']);
    const order = await novelBrowse().locator('.dc-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(order.indexOf('novel-row-top-rated')).toBe(order.indexOf('novel-row-latest') + 1);
    await expect(row.locator('.dc-row-title').first().textContent()).resolves.toBe('Top Rated');
    expect(await row.getByTestId('recs-score').first().textContent()).toBe('9.1');
    // Each line from that source's own search of the title.
    expect(await tileLine(row, 'The Clockwork Heir')).toBe('Lantern Library');
    expect(await tileLine(row, 'Signal From Europa')).toBe('Willow Reads');
    expect(await tileLine(row, 'Pale Harbor')).toBe('Ember Archive');
    expect(await tileLine(row, 'A Story No Source Lists')).toBe('Not in your sources');
    // In the library and read: marked, dimmed, and not searched for.
    const moon = row.locator('[data-testid="recs-tile"][data-title="Moonlit Cartographer"]');
    await expect.poll(() => moon.getByTestId('recs-source').textContent(), { timeout: 10_000 }).toBe('Read · Lantern Library');
    expect(await moon.locator('.badge-library').textContent()).toBe('In library');
    expect(await moon.getAttribute('class')).toContain('rc-is-read');
    const searched = shell.core.requests.filter((r) => /api\/search\?q=/.test(r.url)).map((r) => decodeURIComponent(new URL(r.url).searchParams.get('q') ?? ''));
    expect(searched).toContain('The Clockwork Heir');
    expect(searched).not.toContain('Moonlit Cartographer');
    // The row asked AniList once, for novels.
    expect(meta().filter((a) => a.query.includes('format: NOVEL') && a.variables.search === undefined).length).toBe(1);
    await row.scrollIntoViewIfNeeded();
    await shell.page.screenshot({ path: path.join(shots, '1-novel-row.png') });
    await noShare(novelBrowse());
  });

  it('Web Novels › Top Rated › See All: ranked grid, next page, filters, credit; a tap opens the source’s novel', async () => {
    await novelBrowse().getByTestId('novel-row-top-rated-more').click();
    const screen = top().getByTestId('screen-recs-top');
    await screen.waitFor({ timeout: 10_000 });
    const grid = screen.getByTestId('recs-top-grid');
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles')), { timeout: 15_000 }).toBeGreaterThanOrEqual(6);
    expect(await grid.getByTestId('recs-rank').first().textContent()).toBe('1');
    // Page 2 as the end nears; then the end.
    await screen.evaluate((el) => el.querySelector('.screen-scroll')?.scrollTo(0, 1e6));
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles')), { timeout: 15_000 }).toBe(8);
    await screen.getByTestId('recs-top-more').getByText('End of the list').waitFor({ timeout: 10_000 });
    await expect(screen.getByText('Rankings and scores from AniList.').count()).resolves.toBe(1);
    expect(await grid.getByTestId('recs-rank').nth(7).textContent()).toBe('8');
    await shell.page.screenshot({ path: path.join(shots, '2-novel-see-all.png') });
    // Filters: each one asks AniList with it.
    await screen.getByTestId('recs-filter-status').selectOption('finished');
    await expect.poll(() => meta().some((a) => a.query.includes('format: NOVEL') && a.variables.status === 'FINISHED'), { timeout: 10_000 }).toBe(true);
    await screen.getByTestId('recs-filter-origin').selectOption('KR');
    await expect.poll(() => meta().some((a) => a.variables.country === 'KR' && a.variables.status === 'FINISHED'), { timeout: 10_000 }).toBe(true);
    await expect.poll(() => screen.getByTestId('recs-filter-genre').locator('option').count(), { timeout: 10_000 }).toBeGreaterThan(10);
    await screen.getByTestId('recs-filter-genre').selectOption('Romance');
    await expect.poll(() => meta().some((a) => a.variables.genre === 'Romance' && a.variables.country === 'KR'), { timeout: 10_000 }).toBe(true);
    await noShare(screen);
    // A tap opens the matched source's own novel page.
    const tile = grid.locator('[data-testid="recs-tile"][data-title="The Clockwork Heir"]');
    await expect.poll(() => tile.getAttribute('data-match'), { timeout: 20_000 }).toBe('found');
    await tile.click();
    const novel = top().getByTestId('screen-novel');
    await novel.waitFor({ timeout: 10_000 });
    await expect.poll(() => novel.getByTestId('novel-title').textContent(), { timeout: 10_000 }).toBe('The Clockwork Heir');
  });

  it('More Like This on the novel page: its readers’ recommendations, then more like it, matched', async () => {
    const novel = top().getByTestId('screen-novel');
    const mlt = novel.getByTestId('novel-more-like-this');
    await expect
      .poll(
        async () => {
          await novel.evaluate((el) => el.querySelector('.screen-scroll')?.scrollTo(0, 1e6));
          return mlt.getByTestId('recs-tile').count();
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(2);
    const titles = await mlt.getByTestId('recs-tile').evaluateAll((els) => els.map((e) => e.getAttribute('data-title')));
    expect(titles.slice(0, 2)).toEqual(['Pale Harbor', 'Library of Lost Doors']);
    expect(titles).not.toContain('The Clockwork Heir');
    await expect(mlt.locator('.dc-row-note').textContent()).resolves.toBe('What its readers also liked, then more like it.');
    expect(await tileLine(mlt, 'Library of Lost Doors')).toBe('Willow Reads');
    expect(meta().some((a) => a.variables.search === 'The Clockwork Heir')).toBe(true);
    expect(meta().some((a) => JSON.stringify(a.variables.tagIn) === '["Steampunk","Inheritance"]')).toBe(true);
    // After the chapter list.
    const after = await novel.evaluate((el) => {
      const list = el.querySelector('[data-testid="novel-more-like-this"]');
      const chapters = el.querySelector('.chapter-row, [data-testid="chapter-row"]');
      return Boolean(list && chapters && chapters.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    expect(after).toBe(true);
    await shell.page.screenshot({ path: path.join(shots, '3-novel-more-like-this.png') });
    await noShare(mlt);
    await back();
    await back();
  });

  it('a title no source has opens a search of every source for it', async () => {
    const row = novelBrowse().getByTestId('novel-row-top-rated');
    const lost = row.locator('[data-testid="recs-tile"][data-title="A Story No Source Lists"]');
    await expect.poll(() => lost.getAttribute('data-match'), { timeout: 10_000 }).toBe('done');
    await lost.click();
    const search = top().getByTestId('screen-global-search');
    await search.waitFor({ timeout: 10_000 });
    await expect(search.locator('input').first().inputValue()).resolves.toBe('A Story No Source Lists');
    await back();
  });

  it('Manhwa › Browse: Top Rated Manhwa (Korean), matched to the demo sources; See All; a tap opens the series', async () => {
    await switchTo('manhwa');
    await shell.page.getByTestId('manga-tab-browse').click();
    const feed = mangaPane('browse').locator('.mg-feed.is-active');
    const row = feed.getByTestId('manga-row-top-rated');
    await row.waitFor({ timeout: 20_000 });
    await row.scrollIntoViewIfNeeded();
    await expect.poll(() => row.getByTestId('recs-tile').count(), { timeout: 20_000 }).toBe(6);
    await expect(row.locator('.dc-row-title').first().textContent()).resolves.toBe('Top Rated Manhwa');
    const mOrder = await feed.locator('.dc-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(mOrder.indexOf('manga-row-top-rated')).toBe(mOrder.indexOf('manga-row-latest') + 1);
    expect(meta().some((a) => a.variables.country === 'KR' && a.query.includes('format_in: [MANGA]'))).toBe(true);
    // Iron Duke: in the demo library and read.
    const duke = row.locator('[data-testid="recs-tile"][data-title="Iron Duke"]');
    await expect.poll(() => duke.getByTestId('recs-source').textContent(), { timeout: 10_000 }).toMatch(/^Read · /);
    expect(await duke.locator('.badge-library').textContent()).toBe('In library');
    expect(await tileLine(row, 'Crimson Swordmaster')).toMatch(/^Demo/);
    expect(await tileLine(row, 'A Manhwa No Source Lists')).toBe('Not in your sources');
    await shell.page.screenshot({ path: path.join(shots, '4-manhwa-row.png') });
    await row.getByTestId('manga-row-top-rated-more').click();
    const screen = top().getByTestId('screen-recs-top');
    await screen.waitFor({ timeout: 10_000 });
    const grid = screen.getByTestId('recs-top-grid');
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles')), { timeout: 15_000 }).toBe(6);
    // Opened on Korean; the Origin filter says so.
    await expect(screen.getByTestId('recs-filter-origin').inputValue()).resolves.toBe('KR');
    await screen.getByText('Korean (Manhwa)').first().waitFor({ timeout: 5000 });
    await noShare(screen);
    // AniList busy on a list not asked yet: the error state with Try Again; once AniList answers, Try Again fills it.
    anilistDown = true;
    await screen.getByTestId('recs-filter-origin').selectOption('CN');
    const state = screen.locator('.state');
    await state.getByText('Rate Limited').waitFor({ timeout: 15_000 });
    // The push animation done before the picture.
    await shell.page.waitForTimeout(1000);
    await shell.page.screenshot({ path: path.join(shots, '4b-manhwa-error.png') });
    anilistDown = false;
    await state.getByRole('button', { name: 'Try Again' }).click();
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles')), { timeout: 20_000 }).toBe(6);
    expect(meta().some((a) => a.variables.country === 'CN')).toBe(true);
    await screen.getByTestId('recs-filter-origin').selectOption('KR');
    await expect.poll(async () => Number(await grid.getAttribute('data-tiles')), { timeout: 15_000 }).toBe(6);
    const tile = grid.locator('[data-testid="recs-tile"][data-title="The Last Regressor"]');
    await expect.poll(() => tile.getAttribute('data-match'), { timeout: 20_000 }).toBe('found');
    await tile.click();
    const series = top().getByTestId('screen-manga-series');
    await series.waitFor({ timeout: 10_000 });
    await expect.poll(() => series.getByTestId('manga-title').textContent(), { timeout: 10_000 }).toBe('The Last Regressor');
    await back();
    await back();
  });

  it('More Like This on a Manhwa series page (Crimson Blacksmith): recommendations of that series, not its sequel', async () => {
    // Open the series from its source (Demo Webtoons s4) through Search.
    await mangaPane('browse').getByTestId('manga-browse-search').first().click();
    await top().getByTestId('screen-manga-search').waitFor({ timeout: 10_000 });
    const box = top().getByTestId('screen-manga-search').locator('input').first();
    await box.fill('Crimson Blacksmith');
    await box.press('Enter');
    const hit = top().getByTestId('manga-search-grid').getByTestId('manga-grid-tile').filter({ has: shell.page.locator('.grid-title', { hasText: /^Crimson Blacksmith$/ }) }).first();
    await hit.waitFor({ timeout: 15_000 });
    await hit.click();
    const series = top().getByTestId('screen-manga-series');
    await series.waitFor({ timeout: 10_000 });
    await expect.poll(() => series.getByTestId('manga-title').textContent(), { timeout: 10_000 }).toBe('Crimson Blacksmith');
    const mlt = series.getByTestId('manga-more-like-this');
    // Scrolled to the end as the chapter list fills in (the row loads as it nears the screen).
    await expect
      .poll(
        async () => {
          await series.evaluate((el) => el.querySelector('.screen-scroll')?.scrollTo(0, 1e6));
          return mlt.getByTestId('recs-tile').count();
        },
        { timeout: 20_000 },
      )
      .toBe(4);
    expect(await mlt.getByTestId('recs-tile').evaluateAll((els) => els.map((e) => e.getAttribute('data-title')))).toEqual(['The Last Necromancer', 'Heavenly Duke', 'A Recommendation No Source Lists', 'Silent Tower Climber']);
    expect(await tileLine(mlt, 'The Last Necromancer')).toMatch(/^Demo/);
    expect(await tileLine(mlt, 'A Recommendation No Source Lists')).toBe('Not in your sources');
    await shell.page.screenshot({ path: path.join(shots, '5-manhwa-more-like-this.png') });
    await noShare(mlt);
    // A tap opens the matched demo series.
    await mlt.locator('[data-testid="recs-tile"][data-title="The Last Necromancer"]').click();
    const next = top().getByTestId('screen-manga-series');
    await expect.poll(() => next.getByTestId('manga-title').textContent(), { timeout: 10_000 }).toBe('The Last Necromancer');
  });
});
