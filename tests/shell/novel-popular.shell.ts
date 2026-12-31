/**
 * Web Novels › Browse discovery in the built UI (PC shell, personal flavor): Popular › See All, the Popular in <genre>
 * rows and Hide Machine-Translated Sources. Made-up LNReader-format sources answered from memory (tests/helpers/
 * novel-demo.ts, no site is contacted): the three demo sources plus a made-up "machine-translation" one with the plugin
 * id `wuxiamtl` (one of discovery.ts MTL_SOURCE_IDS) that lists two of the same novels as the others. Three library
 * novels have reading progress, so the genres you read most are known from their own pages.
 * Proves:
 *   - See All merges every source's Popular pages, loads the next pages as you scroll, stops at the end, and (with
 *     the MTL source on) lists a shared novel once with "Also on 1 more source"; the tile opens the copy shown;
 *   - the genre rows: the 3 genres read most, in order, each row only novels whose own page has that genre, header →
 *     the genre screen;
 *   - the setting: on by default (rows, See All and their requests skip the MTL source; it stays in the Sources row and
 *     global search), its title and subtitle, off brings the source back, the core stores it.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';
import { type DemoNovelSource, NOVEL_DEMO_SOURCES, novelDemoGenres, novelDemoPlugin, novelDemoRouter } from '../helpers/novel-demo.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'novel-popular');

const MTL: DemoNovelSource = {
  id: 'wuxiamtl',
  name: 'Wuxia MTL',
  site: 'https://wuxiamtl.example.test/',
  hue: 120,
  titles: ['Ashes of the Ninth Gate (Web Novel)', 'Signal from Europa', 'Machine Dawn Chronicle', 'Copper Lotus Sect'],
};
const ALL = [...NOVEL_DEMO_SOURCES, MTL];
const DEMO_TITLES = NOVEL_DEMO_SOURCES.reduce((n, s) => n + s.titles.length, 0);
/** Read oldest first: Moonlit (Romance, Adventure), Seven Swords (Mystery, Romance), Clockwork Heir (Fantasy, Sci-Fi). */
const READS = ['novel/moonlit-cartographer', 'novel/seven-swords-rising', 'novel/the-clockwork-heir'];

let shell: PcShell;
const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = () => shell.page.locator('.nav-root > .layer').count();
const browse = () => shell.page.locator('.section-pane.is-active .tab-pane.is-active [data-testid="screen-browse"]');
const tid = (id: string): string => `[data-testid="${id}"]`;

async function back(): Promise<void> {
  const n = await layers();
  await top().getByTestId('nav-back').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
}

async function switchTo(id: string): Promise<void> {
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.locator(tid('section-switcher')).click();
  await shell.page.locator(tid(`section-${id}`)).click();
  await shell.page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
}

/** Popular-list requests the core sent to a made-up site (`genres` empty = the plain Popular list). */
function popularRequests(site: string, o: { genre?: boolean } = {}): number[] {
  return shell.core.requests
    .filter((r) => r.url.startsWith(`${site}api/list?sort=popular`))
    .map((r) => new URL(r.url))
    .filter((u) => ((u.searchParams.get('genres') ?? '') !== '') === (o.genre === true))
    .map((u) => Number(u.searchParams.get('page')));
}

const sourceOf = (key: string): DemoNovelSource | undefined => ALL.find((s) => key.startsWith(`${s.id}:`));

async function openSeeAll(): Promise<ReturnType<typeof top>> {
  await browse().getByTestId('novel-row-popular-more').click();
  const screen = top().getByTestId('screen-novel-popular');
  await screen.waitFor({ timeout: 10_000 });
  return screen;
}

/** Scrolls See All to the end until the list says so. */
async function scrollToEnd(screen: ReturnType<typeof top>): Promise<void> {
  const end = screen.getByTestId('novel-popular-more').getByText('End of the list');
  for (let i = 0; i < 40 && !(await end.isVisible().catch(() => false)); i++) {
    await screen.evaluate((el) => {
      const sc = el.querySelector('.screen-scroll');
      sc?.scrollTo(0, sc.scrollHeight);
    });
    await shell.page.waitForTimeout(250);
  }
  await end.waitFor({ timeout: 10_000 });
}

const tiles = (screen: ReturnType<typeof top>) => screen.getByTestId('novel-popular-grid');

describe('Web Novels › Browse: See All, genre rows, Hide Machine-Translated Sources (PC shell, made-up sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-novel-popular');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: ALL.map(() => 0), router: (req) => novelDemoRouter(req, [MTL]) },
      beforeLoad: async (core) => {
        for (const s of ALL) await core.call('sources.install', { code: novelDemoPlugin(s) });
        await core.call('sources.setEnabled', { id: 'stonescape', enabled: false });
        for (const p of READS) {
          const page = await core.call<{ details: { pluginId: string; path: string; name: string }; chapters: { path: string }[] }>('novel.get', { pluginId: 'demo-lantern', path: p });
          await core.call('library.add', { novel: page.details, categoryIds: [] });
          await core.call('progress.save', { pluginId: 'demo-lantern', novelPath: p, chapterPath: page.chapters[0]?.path, position: { percent: 0.3, paragraph: 2 } });
          await new Promise((r) => setTimeout(r, 30));
        }
      },
      initStorage: { 'tachinovel.tips.reader': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.browse.getStarted.dismissed': '1' },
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

  it('with the setting on (default), the home rows skip the machine-translation source; it stays in Sources', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await browse().waitFor({ timeout: 10_000 });
    const popular = browse().locator('[data-testid="novel-row-popular"] [data-testid="novel-browse-tile"]');
    await expect.poll(() => popular.count(), { timeout: 15_000 }).toBe(18);
    const keys = await popular.evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
    expect(keys.some((k) => k.startsWith('wuxiamtl:'))).toBe(false);
    const latest = browse().locator('[data-testid="novel-row-latest"] [data-testid="novel-browse-tile"]');
    await expect.poll(() => latest.count(), { timeout: 15_000 }).toBeGreaterThan(0);
    expect((await latest.evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''))).some((k) => k.startsWith('wuxiamtl:'))).toBe(false);
    // Still installed and one tap away: its card in the Sources row.
    await expect(browse().getByTestId('source-wuxiamtl').count()).resolves.toBe(1);
    // The core was never asked for its lists by the home.
    expect(shell.core.requests.some((r) => r.url.startsWith(`${MTL.site}api/list`))).toBe(false);
  });

  it('shows a Popular in <genre> row for each of the 3 genres read most, each holding only that genre', async () => {
    const rows = browse().locator('[data-testid="novel-row-genre"]');
    await expect.poll(() => rows.count(), { timeout: 20_000 }).toBe(3);
    await expect.poll(() => rows.locator('.dc-row-more').allTextContents(), { timeout: 20_000 }).toEqual(['Popular in Romance', 'Popular in Fantasy', 'Popular in Sci-Fi']);
    // Right below Popular, above Latest Updates.
    const order = await browse().locator('.dc-row').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(order.slice(order.indexOf('novel-row-popular'), order.indexOf('novel-row-popular') + 5)).toEqual(['novel-row-popular', 'novel-row-genre', 'novel-row-genre', 'novel-row-genre', 'novel-row-latest']);
    for (const [i, genre] of ['Romance', 'Fantasy', 'Sci-Fi'].entries()) {
      const row = rows.nth(i);
      const items = row.getByTestId('novel-browse-tile');
      await expect.poll(() => items.count(), { timeout: 15_000 }).toBeGreaterThan(0);
      const keys = await items.evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
      expect(keys.length).toBeLessThanOrEqual(20);
      // Every tile's own data has the genre (accuracy rule), from more than one source, never the MTL one.
      for (const k of keys) {
        const s = sourceOf(k);
        expect(s?.id).not.toBe('wuxiamtl');
        expect(novelDemoGenres(s as DemoNovelSource, k.slice(k.indexOf(':') + 1))).toContain(genre);
      }
      expect(new Set(keys.map((k) => sourceOf(k)?.id)).size).toBeGreaterThan(1);
    }
    // Asked with the source's own genre filter (one request per row).
    expect(popularRequests(NOVEL_DEMO_SOURCES[0]?.site ?? '', { genre: true }).length).toBeGreaterThanOrEqual(3);
    await rows.nth(0).scrollIntoViewIfNeeded();
    await shell.page.screenshot({ path: path.join(shots, '1-home-genre-rows.png') });
    // The header opens the genre screen for that genre.
    await rows.nth(0).getByTestId('novel-row-genre-more').click();
    const genre = top().getByTestId('screen-genre');
    await genre.waitFor({ timeout: 10_000 });
    await expect(genre.getByTestId('genre-chip').first().textContent()).resolves.toBe('Romance');
    await back();
  });

  it('Popular › See All: every source merged, the next pages load as you scroll, then the end', async () => {
    const screen = await openSeeAll();
    await expect.poll(async () => Number(await tiles(screen).getAttribute('data-tiles')), { timeout: 15_000 }).toBeGreaterThanOrEqual(18);
    const first = await screen.getByTestId('novel-popular-tile').evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute('data-key')));
    // Interleaved: each source's #1 first (Sources order: Ember, Lantern, Willow).
    expect(first).toEqual(['demo-ember:novel/ghost-train-to-arden', 'demo-lantern:novel/ashes-of-the-ninth-gate', 'demo-willow:novel/signal-from-europa']);
    await shell.page.screenshot({ path: path.join(shots, '2-see-all.png') });
    await scrollToEnd(screen);
    // Every demo title once (pages of 6: 12 + 10 + 8), none from the hidden source.
    await expect(tiles(screen).getAttribute('data-tiles')).resolves.toBe(String(DEMO_TITLES));
    for (const s of NOVEL_DEMO_SOURCES) expect([...new Set(popularRequests(s.site))].sort()).toEqual([1, 2, 3]);
    expect(popularRequests(MTL.site)).toEqual([]);
    // Three rounds of pages: 1, 2, then the empty page 3 that ends every source.
    await expect(tiles(screen).getAttribute('data-pages')).resolves.toBe('3');
    await back();
  });

  it('the setting: on by default, says what it does, and off brings the source back everywhere', async () => {
    await switchTo('settings');
    await shell.page.getByTestId('settings-novels').click();
    const page = top().getByTestId('screen-settings-novels');
    await page.waitFor({ timeout: 5000 });
    const row = page.getByTestId('novset-hide-mtl');
    await expect(row.locator('.row-title').textContent()).resolves.toBe('Hide Machine-Translated Sources');
    await expect(row.locator('.row-subtitle').textContent()).resolves.toBe(
      'Browse’s Popular, Latest Updates and genre rows skip them. They stay installed: search still finds them, and the Sources row still opens them.',
    );
    const sw = row.locator('input[type="checkbox"]');
    await expect(sw.isChecked()).resolves.toBe(true);
    await shell.page.waitForTimeout(600);
    await shell.page.screenshot({ path: path.join(shots, '3-setting.png') });
    await sw.click();
    await expect(sw.isChecked()).resolves.toBe(false);
    await expect.poll(async () => (await shell.core.call<{ hideMachineTranslated?: boolean }>('settings.set', { patch: {} })).hideMachineTranslated).toBe(false);
    await back();
    await switchTo('novels');
    await shell.page.getByTestId('tab-browse').click();
    // The home reloads with the source: the row is full (20) and has its novels.
    const popular = browse().locator('[data-testid="novel-row-popular"] [data-testid="novel-browse-tile"]');
    await expect.poll(async () => (await popular.evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''))).some((k) => k.startsWith('wuxiamtl:')), { timeout: 15_000 }).toBe(true);
    expect(await popular.count()).toBe(20);
  });

  it('See All with the source on: a novel two sources list shows once, "Also on 1 more source", and opens the copy shown', async () => {
    const screen = await openSeeAll();
    await scrollToEnd(screen);
    // The MTL source adds its two own novels; its copies of Ashes and Signal are merged into the first copies.
    await expect(tiles(screen).getAttribute('data-tiles')).resolves.toBe(String(DEMO_TITLES + 2));
    await screen.evaluate((el) => el.querySelector('.screen-scroll')?.scrollTo(0, 0));
    const ashes = screen.locator('[data-testid="novel-popular-tile"][data-key="demo-lantern:novel/ashes-of-the-ninth-gate"]');
    await ashes.waitFor({ timeout: 5000 });
    await expect(ashes.getAttribute('data-also')).resolves.toBe('1');
    await expect(ashes.getByTestId('novel-popular-also').textContent()).resolves.toBe('Also on 1 more source');
    await expect(screen.locator('[data-testid="novel-popular-tile"][data-key="demo-willow:novel/signal-from-europa"]').getByTestId('novel-popular-also').textContent()).resolves.toBe('Also on 1 more source');
    expect(await screen.locator('[data-key^="wuxiamtl:novel/ashes"]').count()).toBe(0);
    await shell.page.screenshot({ path: path.join(shots, '4-see-all-also-on.png') });
    await ashes.click();
    const novel = top().getByTestId('screen-novel');
    await expect.poll(() => novel.getByTestId('novel-title').textContent(), { timeout: 15_000 }).toBe('Ashes of the Ninth Gate');
    await back();
    await back();
  });

  it('the MTL source stays searchable while hidden (turned back on: global search still finds it)', async () => {
    await switchTo('settings');
    await shell.page.getByTestId('settings-novels').click();
    await top().getByTestId('novset-hide-mtl').locator('input[type="checkbox"]').click();
    await expect.poll(async () => (await shell.core.call<{ hideMachineTranslated?: boolean }>('settings.set', { patch: {} })).hideMachineTranslated).toBe(true);
    await back();
    await switchTo('novels');
    await shell.page.getByTestId('tab-browse').click();
    const popular = browse().locator('[data-testid="novel-row-popular"] [data-testid="novel-browse-tile"]');
    await expect.poll(async () => (await popular.evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''))).some((k) => k.startsWith('wuxiamtl:')), { timeout: 15_000 }).toBe(false);
    const field = browse().getByTestId('novel-browse-search');
    await field.fill('Machine Dawn');
    await field.press('Enter');
    const gs = top().getByTestId('screen-global-search');
    await gs.waitFor({ timeout: 10_000 });
    await expect.poll(() => gs.getByTestId('gs-wuxiamtl').textContent(), { timeout: 15_000 }).toContain('Machine Dawn Chronicle');
    await back();
    await field.fill('');
  });

  it('no page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
