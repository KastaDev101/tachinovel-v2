/**
 * The Anime section in the built UI (PC shell, personal flavor, Demo Sources on: made-up shows, a pretend player
 * clock and generated frames; no site is contacted). Browse → a source (filters, endless list) → a series (season
 * picker, Sub/Dub, episodes) → the player (skip intro, subtitles, sub/dub switch, quality, speed, next-episode
 * countdown) → back to Library/History/Updates with the progress saved. The screens load as their own script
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

  it('loads the Anime script; an empty library points to Browse', async () => {
    await expect.poll(() => shell.page.evaluate(() => [...document.scripts].some((s) => s.src.endsWith('/ui-anime.js'))), { timeout: 10_000 }).toBe(true);
    const lib = pane('library');
    await lib.getByTestId('screen-anime-library').waitFor({ timeout: 10_000 });
    await lib.getByTestId('anime-library-empty').waitFor({ timeout: 10_000 });
    await lib.getByTestId('anime-demo-note').waitFor({ timeout: 5000 });
    expect(await shell.page.locator('[data-testid^="anime-tab-"] .tabbar-label').allTextContents()).toEqual(['Library', 'Updates', 'Browse', 'History', 'More']);
  });

  it('Browse lists the demo source; its page has shelves, a grid that keeps loading, and filters', async () => {
    await shell.page.getByTestId('anime-tab-browse').click();
    const b = pane('browse');
    await b.getByTestId('screen-anime-browse').waitFor({ timeout: 5000 });
    await b.getByTestId('anime-source-demo-anime').waitFor({ timeout: 5000 });
    await snap('browse');
    await b.getByTestId('anime-source-demo-anime').click();
    const s = top().getByTestId('screen-anime-source');
    await s.waitFor({ timeout: 5000 });
    await expect.poll(() => s.locator('[data-testid="anime-shelf"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    const grid = s.getByTestId('anime-source-grid');
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThanOrEqual(10);
    await shell.page.waitForTimeout(400);
    await snap('source');
    // Endless list: scrolling to the end loads the next page.
    await s.getByTestId('anime-more-sentinel').scrollIntoViewIfNeeded();
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 8000 }).toBeGreaterThan(10);

    // Filters: Horror only → every tile is a horror show (the demo list has fewer than a page of them).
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
    await s.getByTestId('anime-filters-button').click();
    await shell.page.getByTestId('anime-filter-reset').click();
    await shell.page.getByTestId('anime-filter-apply').click();
    await expect.poll(() => grid.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBeGreaterThanOrEqual(10);
  });

  it('opens a series: hero, season picker, Sub/Dub, episodes with stills; no share button; adds to the library', async () => {
    const s = top().getByTestId('screen-anime-source');
    await s.getByTestId('anime-source-search').fill('Starfall');
    await s.getByTestId('anime-source-search').press('Enter');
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
    await page.getByTestId('anime-library-toggle').click();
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

  it('the series shows episode 1 watched and Continue E2; Library, History and Updates have it', async () => {
    const page = top().getByTestId('screen-anime-series');
    await expect.poll(() => page.locator('[data-testid="anime-episode-row"][data-ep="1"] .an-ep-done').count(), { timeout: 5000 }).toBe(1);
    await expect.poll(() => page.getByTestId('anime-play').textContent(), { timeout: 5000 }).toContain('E2');
    await back(); // series → source
    await back(); // source → Browse

    await shell.page.getByTestId('anime-tab-library').click();
    const lib = pane('library');
    await expect.poll(() => lib.locator('[data-testid="anime-tile"]').count(), { timeout: 5000 }).toBe(1);
    await lib.getByTestId('anime-continue').waitFor({ timeout: 5000 });
    await shell.page.waitForTimeout(400);
    await snap('library');

    await shell.page.getByTestId('anime-tab-history').click();
    const h = pane('history');
    await expect.poll(() => h.locator('[data-testid="anime-history-row"]').count(), { timeout: 5000 }).toBe(2);
    await snap('history');

    await shell.page.getByTestId('anime-tab-updates').click();
    const u = pane('updates');
    await expect.poll(() => u.locator('[data-testid="anime-update-row"]').count(), { timeout: 5000 }).toBeGreaterThan(0);
    await snap('updates');
  });

  it('Settings › Anime: player, audio, subtitle style with a sample, quality, demo switch', async () => {
    await shell.page.getByTestId('anime-tab-more').click();
    await pane('more').getByTestId('anime-more-settings').click();
    const s = top().getByTestId('screen-settings-anime');
    await s.waitFor({ timeout: 5000 });
    await s.getByTestId('anime-sub-sample').waitFor({ timeout: 5000 });
    await s.getByTestId('anime-set-demo').waitFor({ timeout: 5000 });
    await snap('settings');
    await back();
  });
});
