/**
 * The Anime section in the built UI (PC shell, personal flavor, Demo Sources on: two made-up sites, a pretend
 * player clock and generated frames; no site is contacted). The bar (Library · Browse · Downloads · History · More,
 * no sources tab) → Browse, a discovery home merging both sites (hero, rows, genres) → a genre grid → search (one
 * de-duplicated grid) → a series (season picker, Sub/Dub, episodes) → the player (skip intro, subtitles, sub/dub
 * switch, quality, speed, next-episode countdown) → Library (New Episodes, Continue Watching) and History with the
 * progress saved → Settings › Anime lists the sources (on/off), and a source's own catalogue keeps its filters. The screens load as their own script
 * (www/ui-anime.js) the first time Anime shows. The native player (ios/App/App/Native/Anime) only runs on the phone.
 * Screenshots: .cache/shell-shots/sections/anime-<name>-<light|dark>.png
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
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="anime-${tab}"]`);

async function snap(name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await shell.page.emulateMedia({ colorScheme: scheme });
    await shell.page.waitForTimeout(250);
    await shell.page.screenshot({ path: path.join(shots, `anime-${name}-${scheme}.png`) });
  }
}

async function back(): Promise<void> {
  const n = await layers();
  await top().locator('[data-testid="nav-back"], [data-testid="anime-player-close"]').first().click();
  await expect.poll(layers, { timeout: 5000 }).toBe(n - 1);
  await shell.page.waitForTimeout(400);
}

/** The player's controls up (a tap on the middle of the picture toggles them). */
async function controls(): Promise<void> {
  const p = top().getByTestId('anime-player');
  if (await p.getByTestId('anime-play-toggle').isVisible().catch(() => false)) {
    const op = await p.locator('.an-mid').evaluate((e) => getComputedStyle(e).opacity);
    if (op === '1') return;
  }
  await p.getByTestId('anime-surface').click({ position: { x: 220, y: 300 } });
  await expect.poll(() => p.locator('.an-mid').evaluate((e) => getComputedStyle(e).opacity), { timeout: 3000 }).toBe('1');
}

/** Moves the scrubber to `t` seconds, as a drag ending there would. */
async function seekTo(t: number): Promise<void> {
  await controls();
  await top()
    .getByTestId('anime-seek')
    .evaluate((el, v) => {
      const input = el as HTMLInputElement;
      input.value = String(v);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, t);
}

const playerTime = (): Promise<number> =>
  top()
    .getByTestId('anime-seek')
    .evaluate((el) => Number((el as HTMLInputElement).value));

describe('Anime (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-anime');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.anime.demoOn': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-anime').click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('loads the Anime script; the bar has no sources tab; an empty library points to Browse', async () => {
    await expect.poll(() => shell.page.evaluate(() => [...document.scripts].some((s) => s.src.endsWith('/ui-anime.js'))), { timeout: 10_000 }).toBe(true);
    const lib = pane('library');
    await lib.getByTestId('screen-anime-library').waitFor({ timeout: 10_000 });
    await lib.getByTestId('anime-library-empty').waitFor({ timeout: 10_000 });
    await lib.getByTestId('anime-demo-note').waitFor({ timeout: 5000 });
    const labels = await shell.page.locator('[data-testid^="anime-tab-"] .tabbar-label').allTextContents();
    expect(labels).toEqual(['Library', 'Browse', 'Downloads', 'History', 'More']);
    expect(labels.some((l) => /source|extension|updates/i.test(l))).toBe(false);
  });

  it('Browse is a discovery home: hero, rows merged from both demo sites, genres; no source list or add-source', async () => {
    await shell.page.getByTestId('anime-tab-browse').click();
    const b = pane('browse');
    await b.getByTestId('screen-anime-browse').waitFor({ timeout: 5000 });
    await b.getByTestId('anime-discover').waitFor({ timeout: 8000 });
    await b.getByTestId('anime-hero').waitFor({ timeout: 8000 });
    expect(await b.locator('[data-testid="discover-hero-slide"]').count()).toBeGreaterThan(0);
    const trending = b.getByTestId('anime-row-trending');
    await expect.poll(() => trending.locator('[data-testid="anime-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(5);
    // Tiles come from both sites (data-id = "<sourceId>\u0001<key>"), and no title shows twice.
    const ids = await trending.locator('[data-testid="anime-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));
    expect(new Set(ids.map((id) => id.split('\u0001')[0])).size).toBe(2);
    const names = await trending.locator('.an-tile-title').allTextContents();
    expect(new Set(names).size).toBe(names.length);
    await b.getByTestId('anime-row-recommended').waitFor({ timeout: 8000 });
    const picks = await b.getByTestId('anime-row-recommended').locator('.an-tile-title').allTextContents();
    expect(picks.length).toBeGreaterThan(0);
    expect(picks.some((t) => /villainess/i.test(t))).toBe(false);
    await b.getByTestId('anime-row-latest').waitFor({ timeout: 5000 });
    await b.getByTestId('anime-row-top').waitFor({ timeout: 5000 });
    await b.getByTestId('anime-genres').waitFor({ timeout: 5000 });
    // Genres are picture cards (genre-browse.tsx); liked genres lead.
    expect((await b.locator('[data-testid="anime-genres"] [data-testid="genre-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre')))).slice(0, 2)).toEqual(['Action', 'Fantasy']);
    expect(await b.locator('[data-testid^="anime-source-"], [data-testid="anime-add-source"]').count()).toBe(0);
    await shell.page.waitForTimeout(500);
    await snap('browse');
  });

  it('a genre card opens a grid merged from both sites', async () => {
    const b = pane('browse');
    await b.locator('[data-testid="anime-genres"] [data-testid="genre-card"][data-genre="Horror"]').click();
    const g = top().getByTestId('screen-anime-genre');
    await g.waitFor({ timeout: 5000 });
    const grid = g.getByTestId('anime-genre-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThan(1);
    const titles = await grid.locator('.an-tile-title').allTextContents();
    expect(titles).toContain('Gutter Saint'); // only the second site lists it
    expect(titles).toContain('The Ninth Gate Clinic'); // the first site's
    expect(new Set(titles).size).toBe(titles.length);
    await snap('genre');
    await back();
  });

  it('search merges both sites into one grid without duplicates', async () => {
    const b = pane('browse');
    await b.getByTestId('anime-search-input').fill('Starfall');
    await b.getByTestId('anime-search-input').press('Enter');
    const s = top().getByTestId('screen-anime-search');
    await s.waitFor({ timeout: 5000 });
    const grid = s.getByTestId('anime-search-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await shell.page.waitForTimeout(400);
    // Both sites list "Starfall Academy" (same AniList id): one tile.
    expect(await grid.locator('.an-tile-title', { hasText: /^Starfall Academy$/ }).count()).toBe(1);
    await snap('search');
  });

  it('opens a series: hero, season picker, Sub/Dub, episodes with stills; no share button; adds to the library', async () => {
    const s = top().getByTestId('screen-anime-search');
    const tile = s.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: /^Starfall Academy$/ }) });
    await tile.first().waitFor({ timeout: 5000 });
    await tile.first().click();
    const page = top().getByTestId('screen-anime-series');
    await page.waitFor({ timeout: 5000 });
    await expect.poll(() => page.getByTestId('anime-title').textContent(), { timeout: 5000 }).toBe('Starfall Academy');
    await expect.poll(() => page.locator('[data-testid="anime-episode-row"]').count(), { timeout: 5000 }).toBeGreaterThan(3);
    await page.getByTestId('anime-season-picker').waitFor({ timeout: 5000 });
    await page.getByTestId('anime-audio-pref').waitFor({ timeout: 5000 });
    expect(await page.locator('[aria-label*="Share" i], [data-testid*="share"]').count()).toBe(0);
    await shell.page.waitForTimeout(450);
    await snap('series');
    // Add to Library: the list sheet (Plan to Watch checked to start), then Add.
    await page.getByTestId('anime-library-toggle').click();
    const sheet = shell.page.getByTestId('anime-list-sheet');
    await sheet.getByTestId('anime-list-option').first().waitFor({ timeout: 8000 });
    await sheet.getByTestId('anime-list-save').click();
    await expect.poll(() => page.getByTestId('anime-library-toggle').getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');
  });

  it('plays episode 1: subtitles from an SRT-in-.vtt, Skip Intro, ±10 s, quality and speed sheets', async () => {
    const page = top().getByTestId('screen-anime-series');
    await page.getByTestId('anime-play').click();
    const p = top().getByTestId('anime-player');
    await p.waitFor({ timeout: 5000 });
    await p.getByTestId('anime-demo-frame').waitFor({ timeout: 5000 });
    await expect.poll(() => p.getByTestId('anime-player-title').textContent(), { timeout: 5000 }).toContain('Episode 1');
    // The pretend clock runs.
    const t0 = await playerTime();
    await expect.poll(playerTime, { timeout: 5000 }).toBeGreaterThan(t0);

    // A subtitle cue (the demo's first line runs 0:04-0:07.5, a top line with {\an8} later).
    await seekTo(5);
    await expect.poll(() => p.locator('[data-testid="anime-cue"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('player');

    // Inside the intro: the Skip Intro pill jumps to its end.
    await seekTo(75);
    const skip = p.getByTestId('anime-skip');
    await skip.waitFor({ timeout: 5000 });
    expect(await skip.getAttribute('data-kind')).toBe('intro');
    await snap('player-skip');
    await skip.click();
    await expect.poll(playerTime, { timeout: 3000 }).toBeGreaterThanOrEqual(150);
    await expect.poll(() => skip.isVisible(), { timeout: 3000 }).toBe(false);

    // ±10 s.
    await controls();
    await p.getByTestId('anime-play-toggle').click();
    await expect.poll(() => p.getByTestId('anime-play-toggle').getAttribute('data-paused')).toBe('1');
    const before = await playerTime();
    await p.getByTestId('anime-fwd10').click();
    await expect.poll(playerTime).toBeGreaterThanOrEqual(before + 9);
    await p.getByTestId('anime-back10').click();
    await expect.poll(playerTime).toBeLessThan(before + 2);

    // Subtitles sheet: off, then English again.
    await controls();
    await p.getByTestId('anime-subs-button').click();
    const subs = shell.page.getByTestId('anime-subs-sheet');
    await subs.waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('player-subs');
    await subs.getByTestId('anime-sub-off').click();
    await expect.poll(() => subs.isVisible(), { timeout: 5000 }).toBe(false);
    await seekTo(5);
    await shell.page.waitForTimeout(400);
    expect(await p.locator('[data-testid="anime-cue"]').count()).toBe(0);
    await controls();
    await p.getByTestId('anime-subs-button').click();
    await shell.page.locator('[data-testid^="anime-sub-track-"]').first().click();
    await expect.poll(() => p.locator('[data-testid="anime-cue"]').count(), { timeout: 5000 }).toBeGreaterThan(0);

    // Quality and speed.
    await controls();
    await p.getByTestId('anime-quality-button').click();
    const q = shell.page.getByTestId('anime-quality-sheet');
    await q.waitFor({ timeout: 5000 });
    await q.getByTestId('anime-quality-720').click();
    await expect.poll(() => q.isVisible(), { timeout: 5000 }).toBe(false);
    await controls();
    await p.getByTestId('anime-speed').click();
    await shell.page.getByTestId('anime-speed-1_5').click();
    await expect.poll(() => p.getByTestId('anime-speed').textContent(), { timeout: 3000 }).toContain('1.5');
  });

  it('switches to the dub and back; near the end the next-episode card plays episode 2', async () => {
    const p = top().getByTestId('anime-player');
    await controls();
    const audio = p.getByTestId('anime-audio');
    await audio.locator('button', { hasText: 'Dub' }).click();
    await expect.poll(() => audio.locator('button[aria-selected="true"]').textContent(), { timeout: 5000 }).toBe('Dub');
    await controls();
    await audio.locator('button', { hasText: 'Sub' }).click();
    await expect.poll(() => audio.locator('button[aria-selected="true"]').textContent(), { timeout: 5000 }).toBe('Sub');

    // Into the credits: Skip Credits shows, and the next-episode card counts down.
    await seekTo(1340);
    await p.getByTestId('anime-next-card').waitFor({ timeout: 5000 });
    await snap('player-next');
    await p.getByTestId('anime-next-cancel').click();
    await expect.poll(() => p.getByTestId('anime-next-card').isVisible(), { timeout: 3000 }).toBe(false);
    await controls();
    await p.getByTestId('anime-next-episode').click();
    await expect.poll(() => p.getByTestId('anime-player-title').textContent(), { timeout: 5000 }).toContain('Episode 2');
    await seekTo(400);
    await shell.page.waitForTimeout(300);
    await back();
  });

  it('the series shows episode 1 watched and Continue E2; Library (New Episodes, Continue Watching) and History have it', async () => {
    const page = top().getByTestId('screen-anime-series');
    await expect.poll(() => page.locator('[data-testid="anime-episode-row"][data-ep="1"] .an-ep-done').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => page.getByTestId('anime-play').textContent(), { timeout: 5000 }).toContain('E2');
    await back(); // series → search
    await back(); // search → Browse
    await expect.poll(() => pane('browse').getByTestId('anime-row-continue').isVisible(), { timeout: 5000 }).toBe(true);

    await shell.page.getByTestId('anime-tab-library').click();
    const lib = pane('library');
    await expect.poll(() => lib.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBe(1);
    await lib.getByTestId('anime-continue').waitFor({ timeout: 5000 });
    await expect.poll(() => lib.locator('[data-testid="anime-new-episode"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await shell.page.waitForTimeout(400);
    await snap('library');

    await shell.page.getByTestId('anime-tab-history').click();
    const h = pane('history');
    await expect.poll(() => h.locator('[data-testid="anime-history-row"]').count(), { timeout: 5000 }).toBe(2);
    await snap('history');

    await shell.page.getByTestId('anime-tab-library').click();
    await pane('library').getByTestId('anime-new-episodes-more').click();
    const u = top().getByTestId('screen-anime-updates');
    await expect.poll(() => u.locator('[data-testid="anime-update-row"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('updates');
    await back();

    await shell.page.getByTestId('anime-tab-downloads').click();
    await pane('downloads').getByTestId('anime-downloads-empty').waitFor({ timeout: 5000 });
  });

  it('Downloads: an episode saved from the series gets a Saved badge, is listed in the Downloads tab, and deletes', async () => {
    await shell.page.getByTestId('anime-tab-library').click();
    await pane('library').locator('[data-testid="anime-tile"]').first().click();
    const page = top().getByTestId('screen-anime-series');
    await page.waitFor({ timeout: 5000 });
    const wrap = page.locator('.an-ep-wrap', { has: shell.page.locator('[data-testid="anime-episode-row"][data-ep="3"]') });
    await wrap.getByTestId('anime-episode-download').click();
    // Demo mode: the pretend transfer takes about two seconds, then the row says Saved.
    await wrap.getByTestId('anime-episode-saved').waitFor({ timeout: 10_000 });
    expect(await wrap.getByTestId('anime-episode-download').getAttribute('data-status')).toBe('done');
    await back();

    await shell.page.getByTestId('anime-tab-downloads').click();
    const dl = pane('downloads');
    await expect.poll(() => dl.locator('[data-testid="anime-download-row"]').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => dl.getByTestId('anime-downloads-summary').textContent(), { timeout: 5000 }).toMatch(/on this iPhone/);
    await snap('downloads');
    await dl.getByTestId('anime-download-delete').click();
    await dl.getByTestId('anime-downloads-empty').waitFor({ timeout: 5000 });
  });

  it('Settings › Anime: player, subtitles with a sample, quality, the sources (on/off, add), demo switch', async () => {
    await shell.page.getByTestId('anime-tab-more').click();
    await pane('more').getByTestId('anime-more-settings').click();
    const s = top().getByTestId('screen-settings-anime');
    await s.waitFor({ timeout: 5000 });
    await s.getByTestId('anime-sub-sample').waitFor({ timeout: 5000 });
    await s.getByTestId('anime-set-demo').waitFor({ timeout: 5000 });
    const list = s.getByTestId('anime-source-list');
    await list.getByTestId('anime-source-demo-anime').waitFor({ timeout: 5000 });
    await list.getByTestId('anime-source-demo-anime-2').waitFor({ timeout: 5000 });
    await s.getByTestId('anime-add-source').waitFor({ timeout: 5000 });
    await s.getByTestId('anime-source-demo-anime').scrollIntoViewIfNeeded();
    await snap('settings');

    // Off: Browse leaves that site out (every trending tile from the first site), then back on.
    await list.locator('[data-testid="anime-source-demo-anime-2"] input[type="checkbox"]').click();
    await expect.poll(() => list.getByTestId('anime-source-demo-anime-2').getAttribute('class'), { timeout: 3000 }).toContain('is-off');
    await back();
    await shell.page.getByTestId('anime-tab-browse').click();
    const trending = pane('browse').getByTestId('anime-row-trending');
    await expect
      .poll(async () => new Set((await trending.locator('[data-testid="anime-tile"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''))).map((id) => id.split('\u0001')[0])), { timeout: 8000 })
      .toEqual(new Set(['demo-anime']));
    await shell.page.getByTestId('anime-tab-more').click();
    await pane('more').getByTestId('anime-more-settings').click();
    const s2 = top().getByTestId('screen-settings-anime');
    await s2.locator('[data-testid="anime-source-demo-anime-2"] input[type="checkbox"]').click();
    await expect.poll(() => s2.getByTestId('anime-source-demo-anime-2').getAttribute('class'), { timeout: 3000 }).not.toContain('is-off');
  });

  it('a source’s own catalogue (from Settings): shelves, a grid that keeps loading, and filters', async () => {
    const set = top().getByTestId('screen-settings-anime');
    await set.getByTestId('anime-source-open-demo-anime').click();
    const s = top().getByTestId('screen-anime-source');
    await s.waitFor({ timeout: 5000 });
    await expect.poll(() => s.locator('[data-testid="anime-shelf"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    const grid = s.getByTestId('anime-source-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThanOrEqual(10);
    await shell.page.waitForTimeout(400);
    await snap('source');
    await s.getByTestId('anime-more-sentinel').scrollIntoViewIfNeeded();
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(10);
    await s.getByTestId('anime-filters-button').click();
    const sheet = shell.page.getByTestId('anime-filter-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('filters');
    await sheet.getByTestId('anime-f-genres-Horror').click();
    await sheet.getByTestId('anime-filter-apply').click();
    await expect.poll(() => sheet.isVisible(), { timeout: 5000 }).toBe(false);
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeLessThan(10);
    expect(await grid.locator('[data-testid="anime-tile"]').count()).toBeGreaterThan(0);
    await back();
    await back();
  });
});
