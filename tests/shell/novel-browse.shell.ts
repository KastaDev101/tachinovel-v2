/**
 * Web Novels › Browse in the shared design (src/ui/novels, 2026-12-12) in the built UI (PC shell, personal flavor):
 * three made-up LNReader-format sources (tests/helpers/novel-demo.ts, answered from memory, no site is contacted), one
 * novel in the library with reading progress. Proves the home is real and wired:
 * - Popular / Latest merged from every source's own first page (with the source under each title), the featured
 *   carousel, Continue Reading from History, In Library marks from the library, Genres from the sources' filters;
 * - filling the home doesn't count as using a source (core patch tools/v1-novel-browse.ts), opening one does;
 * - Browse → a source card → its own browse → a novel → back; Sources (See All) → one source → back; Manage
 *   Extensions; long-press Pin; the search field (every source), a genre chip, For You, Latest by source, Read Now.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';
import { NOVEL_DEMO_GENRES, NOVEL_DEMO_SOURCES, novelDemoPlugin, novelDemoRouter } from '../helpers/novel-demo.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'novel-browse');
let shell: PcShell;

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = () => shell.page.locator('.nav-root > .layer').count();
const browse = () => shell.page.locator('.section-pane.is-active .tab-pane.is-active [data-testid="screen-browse"]');
const HEIR = 'demo-lantern:novel/the-clockwork-heir';

interface Src {
  id: string;
  lastUsedAt?: number;
  pinned: boolean;
}
const sourceList = async (): Promise<Src[]> => shell.core.call<Src[]>('sources.list');

async function back(): Promise<void> {
  const n = await layers();
  await top().getByTestId('nav-back').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
}

async function pushed(testId: string): Promise<ReturnType<typeof top>> {
  const screen = top().getByTestId(testId);
  await screen.waitFor({ timeout: 10_000 });
  return screen;
}

describe('Web Novels › Browse: the shared discovery design (PC shell, made-up sources)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-novel-browse');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      // Native prompts in order: Install (one per pasted plugin, "Install" = 0), then the long-press menu of Lantern
      // Library (Latest · Filters · Pin · Open in Safari → Pin).
      core: { routes: {}, answers: [...NOVEL_DEMO_SOURCES.map(() => 0), 2], router: (req) => novelDemoRouter(req) },
      beforeLoad: async (core) => {
        for (const s of NOVEL_DEMO_SOURCES) await core.call('sources.install', { code: novelDemoPlugin(s) });
        await core.call('sources.setEnabled', { id: 'stonescape', enabled: false });
        const page = await core.call<{ details: { pluginId: string; path: string; name: string }; chapters: { path: string }[] }>('novel.get', { pluginId: 'demo-lantern', path: 'novel/the-clockwork-heir' });
        await core.call('library.add', { novel: page.details, categoryIds: [] });
        await core.call('progress.save', { pluginId: 'demo-lantern', novelPath: 'novel/the-clockwork-heir', chapterPath: page.chapters[1]?.path, position: { percent: 0.4, paragraph: 3 } });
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

  it('fills the home from the sources, the library and History', async () => {
    await shell.page.getByTestId('tab-browse').click();
    await browse().waitFor({ timeout: 10_000 });
    await expect(browse().getByTestId('novel-browse-search').isVisible()).resolves.toBe(true);

    // Popular: every source's first page (6 each), round-robin, each tile naming its source.
    const popular = browse().locator('[data-testid="novel-row-popular"] [data-testid="novel-browse-tile"]');
    await expect.poll(() => popular.count(), { timeout: 15_000 }).toBe(18);
    const names = new Set(NOVEL_DEMO_SOURCES.map((s) => s.name));
    const captions = await popular.locator('.dc-tile-sub').allTextContents();
    expect(captions.every((c) => names.has(c))).toBe(true);
    expect(new Set(captions).size).toBe(3);
    // The first three are each source's #1 (interleaved), in the Sources order.
    const firstKeys = await popular.evaluateAll((els) => els.slice(0, 3).map((e) => e.getAttribute('data-key')));
    expect(firstKeys.sort()).toEqual(['demo-ember:novel/ghost-train-to-arden', 'demo-lantern:novel/ashes-of-the-ninth-gate', 'demo-willow:novel/signal-from-europa']);

    // Latest: the sources' own latest order (differs from popular).
    const latest = browse().locator('[data-testid="novel-row-latest"] [data-testid="novel-browse-tile"]');
    await expect.poll(() => latest.count(), { timeout: 15_000 }).toBeGreaterThan(0);
    expect(await latest.first().getAttribute('data-key')).not.toBe(await popular.first().getAttribute('data-key'));

    // In Library: the library novel is marked wherever it shows; nothing else is.
    const row = browse().getByTestId('novel-row-popular');
    await expect.poll(() => row.locator(`[data-key="${HEIR}"]`).getAttribute('class')).toContain('is-in-library');
    expect(await row.locator('.is-in-library').count()).toBe(1);

    // Continue Reading: History's entry, chapter 2.
    const cont = browse().getByTestId('novel-continue-item');
    await expect.poll(() => cont.first().getAttribute('aria-label'), { timeout: 10_000 }).toBe('The Clockwork Heir, continue Chapter 2');

    // Featured: popular novels not in the library first.
    const slides = browse().getByTestId('discover-hero-slide');
    await expect.poll(() => slides.count(), { timeout: 10_000 }).toBe(5);
    expect(await slides.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).not.toContain('The Clockwork Heir');

    // Genres: the sources' own genre options (every demo genre) as cards, For You first (something was read).
    const chips = browse().locator('[data-testid="novel-genres"] [data-genre-card]');
    await expect.poll(() => chips.count(), { timeout: 15_000 }).toBe(NOVEL_DEMO_GENRES.length);
    expect((await chips.evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? ''))).sort()).toEqual([...NOVEL_DEMO_GENRES].sort());
    await expect(browse().getByTestId('novel-browse-foryou').isVisible()).resolves.toBe(true);

    // Sources row: the three that are on (Stonescape is off), then Get Sources.
    const cards = browse().locator('[data-testid="novel-browse-sources"] [data-source]');
    expect(await cards.evaluateAll((els) => els.map((e) => e.getAttribute('data-source')).sort())).toEqual(['demo-ember', 'demo-lantern', 'demo-willow']);
    await expect(browse().getByTestId('novel-browse-add-source').isVisible()).resolves.toBe(true);
    // Filling the home is not "using" a source: no last-used times yet, so no card says "Used".
    expect((await sourceList()).filter((s) => s.id.startsWith('demo-')).every((s) => s.lastUsedAt === undefined)).toBe(true);
    expect(await cards.locator('.dc-src-badge').allTextContents()).toEqual(expect.arrayContaining(['ember.example.test', 'lantern.example.test', 'willow.example.test']));
    await shell.page.screenshot({ path: path.join(shots, '1-browse.png') });
  });

  it('Browse → a source card → its own browse → a novel → back to Browse', async () => {
    await browse().getByTestId('source-demo-willow').click();
    const src = await pushed('screen-source');
    const card = src.locator('[data-testid="browse-grid"] .grid-hit').first();
    await expect.poll(() => card.getAttribute('aria-label'), { timeout: 15_000 }).toBe('Signal From Europa');
    await card.click();
    const novel = await pushed('screen-novel');
    await expect.poll(() => novel.getByTestId('novel-title').textContent(), { timeout: 15_000 }).toBe('Signal From Europa');
    await expect.poll(() => novel.getByTestId('chapter-row').count()).toBe(5);
    await back();
    await back();
    await expect(browse().isVisible()).resolves.toBe(true);
    // Opening the source is a real use (core), and Browse shows it: it now leads the Sources row and says so.
    expect((await sourceList()).find((s) => s.id === 'demo-willow')?.lastUsedAt).toBeGreaterThan(0);
    const cards = browse().locator('[data-testid="novel-browse-sources"] [data-source]');
    await expect.poll(() => cards.first().getAttribute('data-source')).toBe('demo-willow');
    await expect(cards.first().locator('.dc-src-badge').textContent()).resolves.toBe('Used just now');
  });

  it('Sources › See All lists every source; a row opens that source; Manage Extensions opens Extensions', async () => {
    await browse().getByTestId('novel-browse-sources-more').click();
    const list = await pushed('screen-novel-sources');
    const rows = list.locator('[data-testid^="novel-sources-row-"]');
    await expect.poll(() => rows.count()).toBe(3);
    // Most recently used first (Willow was just opened), then by name; each with its line (when used, else its site).
    expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual(['novel-sources-row-demo-willow', 'novel-sources-row-demo-ember', 'novel-sources-row-demo-lantern']);
    expect(await rows.locator('.row-subtitle').allTextContents()).toEqual(['Used just now', 'ember.example.test', 'lantern.example.test']);
    await expect(list.getByTestId('novel-sources-footnote').textContent()).resolves.toContain('1 source is off');
    await shell.page.screenshot({ path: path.join(shots, '2-sources.png') });
    await list.getByTestId('novel-sources-row-demo-ember').click();
    const src = await pushed('screen-source');
    const card = src.locator('[data-testid="browse-grid"] .grid-hit').first();
    await expect.poll(() => card.getAttribute('aria-label'), { timeout: 15_000 }).toBe('Ghost Train to Arden');
    await back();
    await top().getByTestId('novel-sources-extensions').click();
    await pushed('screen-sources');
    await back();
    await back();
    await expect(browse().isVisible()).resolves.toBe(true);
  });

  it('long-press a source card: Pin moves it first and says Pinned', async () => {
    const card = browse().getByTestId('source-demo-lantern');
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    if (!box) throw new Error('no card');
    await shell.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await shell.page.mouse.down();
    await shell.page.waitForTimeout(700);
    await shell.page.mouse.up();
    await expect.poll(async () => (await sourceList()).find((s) => s.id === 'demo-lantern')?.pinned, { timeout: 5000 }).toBe(true);
    const cards = browse().locator('[data-testid="novel-browse-sources"] [data-source]');
    await expect.poll(() => cards.first().getAttribute('data-source')).toBe('demo-lantern');
    await expect(cards.first().locator('.dc-src-badge').textContent()).resolves.toBe('Pinned');
    // The long-press didn't also open the source.
    expect(await layers()).toBe(1);
  });

  it('the search field searches every source', async () => {
    const field = browse().getByTestId('novel-browse-search');
    await field.fill('Europa');
    await field.press('Enter');
    const gs = await pushed('screen-global-search');
    await expect.poll(() => gs.getByTestId('gs-demo-willow').textContent(), { timeout: 15_000 }).toContain('Signal From Europa');
    await back();
    await field.fill('');
  });

  it('a genre card, For You and Latest Updates › open their screens', async () => {
    await browse().locator('[data-testid="novel-genres"] [data-genre-card][data-genre="Romance"]').click();
    const genre = await pushed('screen-genre');
    await expect.poll(() => genre.getByTestId('genre-item').count(), { timeout: 15_000 }).toBeGreaterThan(0);
    await back();
    await browse().getByTestId('novel-browse-foryou').click();
    await pushed('screen-for-you');
    await back();
    await browse().getByTestId('novel-row-latest-more').click();
    await pushed('screen-latest');
    await back();
    // Genres › = every genre the sources can search (v1's Genres sheet).
    await browse().getByTestId('novel-genres-more').click();
    const sheet = shell.page.getByTestId('genres-sheet');
    await sheet.getByTestId('genre-pick-Romance').waitFor({ timeout: 10_000 });
    await sheet.getByTestId('sheet-close').click();
    await sheet.waitFor({ state: 'detached', timeout: 5000 });
  });

  it('Read Now on the featured novel opens its first chapter', async () => {
    await browse().evaluate((el) => el.querySelector('.screen-scroll')?.scrollTo(0, 0));
    const slide = browse().getByTestId('discover-hero-slide').first();
    await slide.waitFor({ timeout: 15_000 });
    const title = await slide.getAttribute('aria-label');
    await slide.getByTestId('discover-hero-play').click();
    const body = shell.page.locator('[data-testid="reader-chapter"][data-status="ready"] [data-testid="reader-body"]').first();
    await body.waitFor({ timeout: 15_000 });
    expect(await body.textContent()).toContain(`Chapter 1 of ${title}`);
  });

  it('no page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
