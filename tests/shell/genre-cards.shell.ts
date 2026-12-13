/**
 * Genre cards everywhere (owner, 2026-12-12: "every genre tag should have like that rectangle pane preview, there
 * should never just be 'text'"). Driven in the built UI (PC shell, personal flavor), demo data only, no site contacted:
 *   - Web Novels: three made-up LNReader-format sources (tests/helpers/novel-demo.ts): Browse's Genres row, the Genres
 *     sheet, a novel page;
 *   - Manhwa / Anime: the Demo Sources (src/ui/manga/demo.ts, src/ui/anime/demo.ts), ERO: the synthetic galleries of
 *     tests/crawler/fake-gallery.ts (CrawlEnv), Settings › ERO › Your Taste and Hidden.
 * Every place a genre shows is walked at 393 pt: the genres there are picture cards (data-genre-card), no visible
 * element anywhere on the screen is just a genre name as text (textGenres(): a genre name as the whole text of an
 * element that is not inside a card, a heading, or one of the named controls), and tapping a card opens that genre.
 *
 * GENRE_SHOTS=before only walks and photographs (the code before the change): docs/design/genre-cards/before-*.png
 * and text-check-before.json (the text genres found per screen). Default: after-*.png plus every assertion.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Locator, Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';
import { NOVEL_DEMO_GENRES, NOVEL_DEMO_SOURCES, novelDemoPlugin, novelDemoRouter } from '../helpers/novel-demo.ts';

const BEFORE = process.env.GENRE_SHOTS === 'before';
const MODE = BEFORE ? 'before' : 'after';
const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, 'docs', 'design', 'genre-cards');
const www = path.join(root, '.cache', `shell-www-genre-cards-${MODE}`);

/** Every genre name the demo data uses (novel demo, Demo Library, Manhwa and Anime demos, the synthetic galleries). */
const KNOWN = [
  ...NOVEL_DEMO_GENRES,
  ...['Action', 'Fantasy', 'Regression', 'Murim', 'System', 'Academy', 'Romance', 'Comedy', 'Drama', 'Thriller'],
  ...['Adventure', 'Mystery', 'Sci-Fi', 'Horror', 'School', 'Supernatural', 'Psychological', 'Slice of Life', 'Sports', 'Mecha', 'Isekai', 'Seinen', 'Shounen', 'Music'],
  ...['Beach', 'Studio', 'Outdoor', 'Night', 'Portrait', 'Cosplay'],
];

/**
 * Elements whose own text is a genre name, outside a genre card. Allowed (named in INVENTORY.md): screen
 * titles and headings (the genre's own page), Manhwa's Browse tabs (General / Romance / Manga / ERO pick sources, not
 * a genre), the active-genre tokens on a genre results screen (remove buttons of a filter), text fields.
 */
async function textGenres(page: Page): Promise<string[]> {
  return page.evaluate((known) => {
    const names = new Set(known.map((n) => n.toLowerCase()));
    for (const el of document.querySelectorAll('[data-genre]')) names.add((el.getAttribute('data-genre') ?? '').toLowerCase());
    const allowed = '[data-genre-card], .tn-eh-gen, .navbar, .hd, h1, h2, h3, [role="heading"], [role="tablist"], .genre-chips, input, textarea, .sheet-header, [aria-hidden="true"]';
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('body *')) {
      // The element's own text (its direct text nodes): "Cosplay" in <button>Cosplay<span>1 source</span></button>.
      const t = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent ?? '')
        .join('')
        .trim();
      if (!t || t.length > 40 || !names.has(t.toLowerCase())) continue;
      if (el.closest(allowed)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
      // Only the screen in front: pushed screens/panels underneath and hidden tabs don't count.
      const st = getComputedStyle(el);
      if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
      const hit = document.elementFromPoint(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2)));
      if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) continue;
      out.push(`${t} <${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? ` class="${el.className}"` : ''}>`);
    }
    return out;
  }, KNOWN);
}

const found: Record<string, string[]> = {};
async function snap(page: Page, name: string, setScheme: (s: 'light' | 'dark') => Promise<void>): Promise<void> {
  found[name] = await textGenres(page);
  for (const scheme of ['light', 'dark'] as const) {
    await setScheme(scheme);
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(shots, `${MODE}-${name}-${scheme}.png`) });
  }
  if (!BEFORE) expect(found[name], `${name}: genres shown as plain text`).toEqual([]);
}

/** The cards in `scope`: names, and how many show a cover. */
async function cards(scope: Locator): Promise<{ names: string[]; art: number; labels: string[] }> {
  const c = scope.locator('[data-genre-card]');
  const names = await c.evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? ''));
  const labels = await c.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
  const art = await c.evaluateAll((els) => els.filter((e) => e.querySelector('img')).length);
  return { names, art, labels };
}

/** Cards never overflow their box: the name fits (no clipped word) and every card in a row has the same size. */
async function tidy(scope: Locator): Promise<void> {
  const r = await scope.locator('[data-genre-card]').evaluateAll((els) =>
    els.map((e) => {
      const b = e.getBoundingClientRect();
      const n = e.querySelector<HTMLElement>('.gb-name, b');
      return { w: Math.round(b.width), h: Math.round(b.height), clipped: n ? n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).textOverflow !== 'ellipsis' : false };
    }),
  );
  expect(r.length).toBeGreaterThan(0);
  expect(r.filter((x) => x.clipped)).toEqual([]);
  expect(new Set(r.map((x) => x.h)).size, 'one card height per place').toBe(1);
}

/**
 * The placeholder shown until ui-genre-cards.js has run (src/ui/genre-cards/lazy.css) takes the same height as the
 * cards it stands for, margins included, so nothing below moves when they draw.
 */
async function waitFits(row: Locator, cls: string): Promise<void> {
  const r = await row.evaluate((el, c) => {
    const s = getComputedStyle(el);
    const real = el.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
    const w = document.createElement('div');
    w.className = c;
    el.parentElement?.insertBefore(w, el);
    const wait = w.getBoundingClientRect().height;
    w.remove();
    return { real, wait };
  }, cls);
  expect(Math.abs(r.real - r.wait), `${cls}: placeholder ${r.wait}px vs cards ${r.real}px`).toBeLessThanOrEqual(1);
}

mkdirSync(shots, { recursive: true });

beforeAll(async () => {
  await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
}, 300_000);

afterAll(() => {
  writeFileSync(path.join(shots, `text-check-${MODE}.json`), `${JSON.stringify(found, null, 2)}\n`);
});

// ---------------------------------------------------------------------------------------------------------------
describe('Web Novels (made-up sources)', () => {
  let shell: PcShell;
  const page = (): Page => shell.page;
  const top = () => page().locator('.nav-root > .layer').last();
  const browse = () => page().locator('.section-pane.is-active .tab-pane.is-active [data-testid="screen-browse"]');
  const scheme = (s: 'light' | 'dark') => page().emulateMedia({ colorScheme: s });

  beforeAll(async () => {
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: NOVEL_DEMO_SOURCES.map(() => 0), router: (req) => novelDemoRouter(req) },
      beforeLoad: async (core) => {
        for (const s of NOVEL_DEMO_SOURCES) await core.call('sources.install', { code: novelDemoPlugin(s) });
        await core.call('sources.setEnabled', { id: 'stonescape', enabled: false });
        const p = await core.call<{ details: { pluginId: string; path: string; name: string }; chapters: { path: string }[] }>('novel.get', { pluginId: 'demo-lantern', path: 'novel/the-clockwork-heir' });
        await core.call('library.add', { novel: p.details, categoryIds: [] });
        await core.call('progress.save', { pluginId: 'demo-lantern', novelPath: 'novel/the-clockwork-heir', chapterPath: p.chapters[1]?.path, position: { percent: 0.4, paragraph: 3 } });
      },
      initStorage: { 'tachinovel.tips.reader': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.browse.getStarted.dismissed': '1' },
    });
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    for (let i = 0; i < 3; i++) {
      const skip = page().getByTestId('onboarding-skip');
      if (await skip.isVisible().catch(() => false)) await skip.click();
      const wn = page().getByTestId('whats-new');
      if (await wn.isVisible().catch(() => false)) await wn.getByRole('button', { name: 'Continue' }).click();
      await page().waitForTimeout(400);
    }
    await page().getByTestId('tab-browse').click();
    await browse().getByTestId('novel-discover').waitFor({ timeout: 15_000 });
  }, 120_000);

  afterAll(async () => {
    await shell?.close();
  });
  afterEach(async (ctx) => {
    if (ctx.task.result?.state === 'fail') await page().screenshot({ path: path.join(root, '.cache', `genre-cards-fail-${ctx.task.name.slice(0, 20).replace(/\W+/g, '_')}.png`) }).catch(() => undefined);
  });

  it('a novel page: its genres are a swipeable row of cards; a card opens that genre', async () => {
    const tile = browse().locator('[data-testid="novel-row-popular"] [data-key]').first();
    await tile.waitFor({ timeout: 15_000 });
    await tile.click();
    const s = top().getByTestId('screen-novel');
    await s.waitFor({ timeout: 10_000 });
    const row = s.locator('.genre-row');
    await row.waitFor({ timeout: 10_000 });
    await row.scrollIntoViewIfNeeded();
    await page().waitForTimeout(500);
    await snap(page(), 'novels-series', scheme);
    if (BEFORE) {
      await top().getByTestId('nav-back').first().click();
      await page().waitForTimeout(600);
      return;
    }
    const c = await cards(row);
    expect(c.names.length).toBeGreaterThan(0);
    expect(c.labels.every((l, i) => l === `${c.names[i]}, genre`)).toBe(true);
    await tidy(row);
    await waitFits(row, 'gb-wait is-series');
    // Scrolls sideways with snapping, never wraps.
    expect(await row.evaluate((e) => getComputedStyle(e).scrollSnapType)).toContain('x');
    const first = c.names[0] as string;
    await row.locator('[data-genre-card]').first().click();
    const g = top().getByTestId('screen-genre');
    await g.waitFor({ timeout: 10_000 });
    // Opened from a novel page: that source's genre search ("Genre: Action"), as v1's chip did.
    expect(await g.locator('.navbar-title').first().textContent()).toContain(first);
    await top().getByTestId('nav-back').first().click();
    await page().waitForTimeout(500);
    await top().getByTestId('nav-back').first().click();
    await page().waitForTimeout(500);
  });

  it('Browse: the Genres row is cards (For You first), the opened novel lends its cover; a card opens the genre', async () => {
    const row = browse().getByTestId('novel-genres');
    await row.waitFor({ timeout: 15_000 });
    await row.scrollIntoViewIfNeeded();
    await page().waitForTimeout(600);
    await snap(page(), 'novels-browse', scheme);
    if (BEFORE) return;
    const c = await cards(row);
    expect([...c.names].sort()).toEqual([...NOVEL_DEMO_GENRES].sort());
    // The novel page opened above remembered its cover for its own genres (a title that really has them).
    expect(c.art).toBeGreaterThan(0);
    await tidy(row);
    await waitFits(row.locator('.gb-hrow'), 'gb-wait is-cards');
    await row.locator('[data-genre-card][data-genre="Romance"]').click();
    const g = top().getByTestId('screen-genre');
    await g.waitFor({ timeout: 10_000 });
    expect(await g.locator('.navbar-title').first().textContent()).toBe('Genre: Romance');
    await top().getByTestId('nav-back').first().click();
    await page().waitForTimeout(500);
    await browse().getByTestId('novel-browse-foryou').click();
    await top().getByTestId('screen-for-you').waitFor({ timeout: 10_000 });
    await top().getByTestId('nav-back').first().click();
    await page().waitForTimeout(500);
  });

  it('Genres sheet (Browse › Genres ›): the most-shared genres and every genre are cards', async () => {
    await browse().getByTestId('novel-genres-more').click();
    const sheet = page().getByTestId('genres-sheet');
    await sheet.waitFor({ timeout: 10_000 });
    await page().waitForTimeout(800);
    await snap(page(), 'novels-genres-sheet', scheme);
    if (!BEFORE) {
      const c = await cards(sheet);
      expect(new Set(c.names)).toEqual(new Set(NOVEL_DEMO_GENRES));
      await sheet.locator('[data-genre-card][data-genre="Mystery"]').first().click();
      const g = top().getByTestId('screen-genre');
      await g.waitFor({ timeout: 10_000 });
      expect(await g.locator('.navbar-title').first().textContent()).toBe('Genre: Mystery');
      await top().getByTestId('nav-back').first().click();
      await page().waitForTimeout(500);
      // The genre search is remembered: Recent shows it as a card too.
      await browse().getByTestId('novel-genres-more').click();
      await sheet.waitFor({ timeout: 10_000 });
      const recent = sheet.getByTestId('genre-recent');
      await recent.waitFor({ timeout: 5000 });
      expect((await cards(recent)).names).toContain('Mystery');
      await waitFits(recent.locator('.gb-sheet-row'), 'gb-wait is-recent');
      await page().waitForTimeout(400);
      await snap(page(), 'novels-genres-sheet-recent', scheme);
    }
    await sheet.getByTestId('sheet-close').click();
    await sheet.waitFor({ state: 'detached', timeout: 5000 });
  });
});

// ---------------------------------------------------------------------------------------------------------------
describe('Manhwa, Anime, ERO and Settings (demo sources, synthetic galleries)', () => {
  let env: CrawlEnv;
  const page = (): Page => env.page;
  const top = () => page().locator('.nav-root > .layer').last();
  const panel = () => page().locator('.tn-v.is-open').last();
  const scheme = (s: 'light' | 'dark') => page().emulateMedia({ colorScheme: s });
  const settle = (ms = 700) => page().waitForTimeout(ms);
  const ONE = 'qa-gallery-one';
  const eroHome = () => page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]');

  async function section(name: 'novels' | 'manhwa' | 'anime' | 'ero' | 'settings'): Promise<void> {
    if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
    else await page().getByTestId('section-switcher').click();
    await page().getByTestId(`section-${name}`).click();
    await settle(600);
  }
  async function layerBack(): Promise<void> {
    await top().locator('[data-testid="nav-back"]').first().click({ timeout: 3000 });
    await settle(700);
  }
  async function closePanel(): Promise<void> {
    await panel().locator('.hd [data-act="close"]').first().click({ timeout: 3000 });
    await settle(700);
  }

  beforeAll(async () => {
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
    await env.prepare();
    await env.launch();
    await env.reset();
    await page().setViewportSize({ width: 393, height: 852 });
    await page().reload();
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    await settle(800);
    for (let k = 0; k < 3 && (await page().locator('#overlay-root .sheet-body').count()) > 0; k++) {
      await page().keyboard.press('Escape');
      await settle(400);
    }
  }, 180_000);

  afterAll(async () => {
    await env?.close();
  });
  afterEach(async (ctx) => {
    if (ctx.task.result?.state === 'fail') await page().screenshot({ path: path.join(root, '.cache', `genre-cards-fail-${ctx.task.name.slice(0, 20).replace(/\W+/g, '_')}.png`) }).catch(() => undefined);
  });

  it('Web Novels: a library novel’s page (Demo Library)', async () => {
    await page().locator('.section-pane.is-active [data-testid="screen-library"]').getByRole('tab', { name: /^Reading/ }).click();
    await settle(500);
    const tile = page().locator('.section-pane.is-active [data-testid="screen-library"] .grid-hit[aria-label^="Alpha Story"]').first();
    await tile.waitFor({ timeout: 10_000 });
    await tile.click();
    const s = top().getByTestId('screen-novel');
    await s.waitFor({ timeout: 10_000 });
    const row = s.locator('.genre-row');
    await row.waitFor({ timeout: 10_000 });
    await row.scrollIntoViewIfNeeded();
    await settle(600);
    await snap(page(), 'novels-library-series', scheme);
    if (!BEFORE) {
      const c = await cards(row);
      expect(c.names).toEqual(['Fantasy', 'Adventure']);
      // Its own cover on the first card at least (no other title with these genres was opened yet).
      expect(c.art).toBeGreaterThan(0);
    }
    await layerBack();
  });

  it('Manhwa: Browse’s Genres row and a series page; cards open the genre grid', async () => {
    await section('manhwa');
    await page().getByTestId('manga-tab-browse').click();
    const b = page().locator('.section-pane.is-active .tab-pane.is-active[data-tab="manga-browse"]');
    await b.getByTestId('manga-discover').waitFor({ timeout: 15_000 });
    const row = b.getByTestId('manga-genres');
    await row.waitFor({ timeout: 15_000 });
    // The Recommended row's verified genre queries lend covers to the genres they matched.
    await b.getByTestId('manga-row-recommended').waitFor({ timeout: 15_000 });
    await settle(1200);
    await row.scrollIntoViewIfNeeded();
    await settle(600);
    await snap(page(), 'manhwa-browse', scheme);
    if (!BEFORE) {
      const c = await cards(row);
      expect(c.names).toContain('Regression');
      expect(c.art).toBeGreaterThan(0);
      await tidy(row);
      await row.locator('[data-genre-card][data-genre="Regression"]').click();
      const g = top().getByTestId('screen-manga-genre');
      await g.waitFor({ timeout: 8000 });
      expect(await g.locator('.navbar-title').first().textContent()).toBe('Regression');
      await layerBack();
    }
    const tile = b.locator('[data-testid="manga-row-popular"] [data-testid="manga-tile"]').first();
    await tile.scrollIntoViewIfNeeded();
    await tile.click();
    const s = top().getByTestId('screen-manga-series');
    await s.waitFor({ timeout: 8000 });
    const genres = s.locator('.genre-row');
    await genres.waitFor({ timeout: 8000 });
    await genres.scrollIntoViewIfNeeded();
    await settle(700);
    await snap(page(), 'manhwa-series', scheme);
    if (!BEFORE) {
      const c = await cards(genres);
      expect(c.names.length).toBeGreaterThan(0);
      expect(c.art).toBeGreaterThan(0);
      await tidy(genres);
      const first = c.names[0] as string;
      await genres.getByTestId('manga-series-genre').first().click();
      const g = top().getByTestId('screen-manga-genre');
      await g.waitFor({ timeout: 8000 });
      expect(await g.locator('.navbar-title').first().textContent()).toBe(first);
      await layerBack();
    }
    await layerBack();
  });

  it('Anime: a series page; its cards open the genre grid', async () => {
    await section('anime');
    await page().getByTestId('anime-tab-browse').click();
    const b = page().locator('.section-pane.is-active .tab-pane.is-active[data-tab="anime-browse"]');
    await b.getByTestId('anime-discover').waitFor({ timeout: 15_000 });
    await settle(1200);
    const gr = b.getByTestId('anime-genres');
    await gr.scrollIntoViewIfNeeded();
    await settle(500);
    await snap(page(), 'anime-browse', scheme);
    const tile = b.locator('[data-testid="anime-row-trending"] [data-testid="anime-tile"]').first();
    await tile.scrollIntoViewIfNeeded();
    await tile.click();
    const s = top().getByTestId('screen-anime-series');
    await s.waitFor({ timeout: 8000 });
    const genres = s.locator('.genre-row');
    await genres.waitFor({ timeout: 8000 });
    await genres.scrollIntoViewIfNeeded();
    await settle(700);
    await snap(page(), 'anime-series', scheme);
    if (!BEFORE) {
      const c = await cards(genres);
      expect(c.names.length).toBeGreaterThan(0);
      expect(c.art).toBeGreaterThan(0);
      await tidy(genres);
      const first = c.names[0] as string;
      await genres.getByTestId('anime-series-genre').first().click();
      const g = top().getByTestId('screen-anime-genre');
      await g.waitFor({ timeout: 8000 });
      expect(await g.locator('.navbar-title').first().textContent()).toBe(first);
      await layerBack();
    }
    await layerBack();
  });

  it('ERO: a post page’s genres are cards (people stay name chips); a card opens the genre', async () => {
    await section('ero');
    await eroHome().locator(`[data-media-src="${ONE}"]`).waitFor({ timeout: 15_000 });
    const tile = eroHome().locator(`[data-testid="ero-home-new"] .tn-eh-tile[data-skey="${ONE}|p3"]`);
    await tile.scrollIntoViewIfNeeded({ timeout: 15_000 });
    await tile.click();
    await panel().getByTestId('post-like').waitFor({ timeout: 10_000 });
    await settle(1200);
    await snap(page(), 'ero-post', scheme);
    if (!BEFORE) {
      const c = await cards(panel());
      expect(c.names).toEqual(['Night']);
      await tidy(panel().locator('[data-post-genres]'));
      await expect.poll(async () => (await cards(panel())).art, { timeout: 8000 }).toBe(1);
      await panel().locator('[data-genre-card]').first().click();
      await expect.poll(async () => (await panel().locator('.hd .tn-title, .hd [role="heading"], .hd h1, .hd .title').first().textContent().catch(() => '')) ?? '', { timeout: 8000 }).toContain('Night');
      await closePanel();
    }
    await closePanel();
  });

  it('ERO: the Genres screen is a grid of cards with covers; a card opens the genre', async () => {
    await eroHome().locator('[data-media-genres]').first().click();
    await panel().locator('[data-genre]').first().waitFor({ timeout: 10_000 });
    await settle(1500);
    await snap(page(), 'ero-genres', scheme);
    if (!BEFORE) {
      const c = await cards(panel());
      expect(new Set(c.names)).toEqual(new Set(['Beach', 'Studio', 'Outdoor', 'Night', 'Portrait', 'Cosplay']));
      await expect.poll(async () => (await cards(panel())).art, { timeout: 10_000 }).toBe(6);
      await tidy(panel().locator('[data-genres]'));
      await panel().locator('[data-genre-card][data-genre-name="Beach"]').click();
      await panel().locator('.tn-m-tile').first().waitFor({ timeout: 10_000 });
      await closePanel();
    }
    await closePanel();
  });

  it('ERO: Search All shows the matching genres as cards', async () => {
    await eroHome().locator('[data-media-search]').first().click();
    await settle(800);
    await panel().locator('[data-search]').fill('cos');
    await panel().locator('[data-search]').press('Enter');
    await panel().locator('[data-gkey]').first().waitFor({ timeout: 10_000 });
    await settle(1500);
    await snap(page(), 'ero-search', scheme);
    if (!BEFORE) {
      const c = await cards(panel());
      expect(c.names).toContain('Cosplay');
      await panel().locator('[data-genre-card][data-genre-name="Cosplay"]').first().click();
      await panel().locator('.tn-m-tile').first().waitFor({ timeout: 10_000 });
      await closePanel();
    }
    await closePanel();
  });

  it('Settings › ERO › Your Taste: learned genres are cards with their strength; Hidden: a hidden genre is a card', async () => {
    // Four liked posts (the core learns their genres), then one hidden genre.
    const listed = await env.core.call<{ items: { id: string }[] }>('media.list', { list: 'latest', sourceId: ONE, limit: 12 });
    for (const it of listed.items.slice(0, 4)) {
      const d = await env.core.call<Record<string, unknown>>('media.post', { sourceId: ONE, postId: it.id });
      await env.core.call('media.like', { sourceId: ONE, post: { id: it.id, title: d['title'], hasVideo: d['hasVideo'] ?? false, cover: d['cover'], groups: d['groups'] }, on: true });
    }
    await env.core.call('media.hide', { sourceId: ONE, group: { kind: 'genre', id: 'g5', name: 'Cosplay' }, on: true });
    env.answers.push(0);
    await eroHome().locator('[data-ero-more]').click();
    await page().getByTestId('ero-your-taste').waitFor({ timeout: 10_000 });
    await page().getByTestId('ero-your-taste').click();
    const taste = panel();
    await taste.getByTestId('taste-group-genre').waitFor({ timeout: 10_000 });
    await settle(1500);
    await snap(page(), 'ero-taste', scheme);
    if (!BEFORE) {
      const g = taste.getByTestId('taste-group-genre');
      const c = await cards(g);
      expect(c.names.length).toBeGreaterThan(0);
      expect(await g.locator('[role="meter"]').count()).toBe(c.names.length);
      await expect.poll(async () => (await cards(g)).art, { timeout: 8000 }).toBeGreaterThan(0);
      await tidy(g);
    }
    // Back on Settings › ERO: its Hidden row.
    while ((await page().locator('.tn-v.is-open').count()) > 0) await closePanel();
    await top().getByText('Hidden', { exact: true }).click();
    await panel().locator('[data-unhide]').first().waitFor({ timeout: 10_000 });
    await settle(1200);
    await snap(page(), 'ero-hidden', scheme);
    if (!BEFORE) {
      const c = await cards(panel());
      expect(c.names).toEqual(['Cosplay']);
    }
    await closePanel();
    await layerBack();
  });
});
