/**
 * ERO › Likes (owner spec 2026-12-12), driven in the built UI + core (PC shell, personal flavor) on the synthetic
 * galleries of tests/crawler/fake-gallery.ts (demo data only: post n is a photo set when n % 3 = 0, person a(n % 8),
 * genre (n % 6) of Beach/Studio/Outdoor/Night/Portrait/Cosplay; both galleries use the same names). At iPhone width
 * (393 pt):
 *   - ERO Home shows the For You hint card before any like;
 *   - ♥ on a post page (top bar) likes it, the heart is filled again after reopening, the core stored it;
 *   - after 3 likes the For You row shows picks, each with "Because: …" equal to the core's reason, best first;
 *   - the For You sort on a source page orders the list as the core ranks it (not the site's order);
 *   - the Watch feed's heart likes the reel on screen;
 *   - Settings › ERO › Your Taste lists the learned features; Remove mutes one (Undo restores), Reset clears all;
 *   - Settings › Backup & Restore: a backup made before Reset brings the likes back.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-likes-shots');
let env: CrawlEnv;

const ONE = 'qa-gallery-one';
const page = () => env.page;
const home = () => page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]');
const top = () => page().locator('.tn-v.is-open').last();
const settle = (ms = 700) => page().waitForTimeout(ms);

interface Pick {
  sourceId: string;
  id: string;
  why: string;
}

async function openEro(): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId('section-ero').click();
  await home().locator(`[data-media-src="${ONE}"]`).waitFor({ timeout: 15_000 });
}
async function closeTop(): Promise<void> {
  await top().locator('.hd [data-act="close"]').first().click({ timeout: 3000 });
  await settle(800);
}
/** A post page from its grid tile on ERO Home (photo sets open their post page). */
async function openPostTile(id: string): Promise<void> {
  const tile = home().locator(`[data-testid="ero-home-new"] .tn-eh-tile[data-skey="${ONE}|${id}"]`);
  await tile.scrollIntoViewIfNeeded({ timeout: 15_000 });
  await tile.click();
  await top().getByTestId('post-like').waitFor({ timeout: 10_000 });
  await settle(500);
}
const liked = (keys: string[]) => env.core.call<string[]>('media.likedHas', { keys });
/** ERO Home ⋯ › Gallery Settings (Settings › ERO). */
async function openEroSettings(): Promise<void> {
  env.answers.push(0);
  await home().locator('[data-ero-more]').click();
  await page().getByTestId('ero-your-taste').waitFor({ timeout: 10_000 });
}
/** Settings › Backup & Restore (a pushed screen in Settings). */
async function openBackup() {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId('section-settings').click();
  await page().locator('[data-section="settings"].section-pane.is-active [data-testid="screen-settings"]').waitFor({ timeout: 5000 });
  await page().getByTestId('more-backup').click();
  const scr = page().locator('.nav-root > .layer').last().getByTestId('screen-backup');
  await scr.waitFor({ timeout: 5000 });
  return scr;
}
async function layerBack(): Promise<void> {
  await page().locator('.nav-root > .layer').last().locator('[data-testid="nav-back"]').first().click({ timeout: 3000 });
  await settle(800);
}
async function backToHome(): Promise<void> {
  await page().locator('.nav-root > .layer:last-child [data-testid="nav-back"]').click({ timeout: 3000 });
  await settle(800);
}

describe('ERO Likes (PC shell, demo galleries)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-likes');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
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
  });

  afterAll(async () => {
    await env?.close();
  });

  it('before any like: ERO Home shows the For You hint card', async () => {
    await openEro();
    await home().locator('[data-testid="ero-home-new"] .tn-eh-tile[data-skey]').first().waitFor({ timeout: 15_000 });
    const hint = home().getByTestId('ero-home-foryou-hint');
    await hint.waitFor({ timeout: 10_000 });
    expect(await hint.textContent()).toMatch(/Like a few posts and picks show up here.*3 more likes to go/);
    // It sits right after Continue Watching (before Following / the grid).
    const order = await home().locator('[data-eh]').evaluateAll((els) => els.map((e) => e.getAttribute('data-eh')));
    expect(order.indexOf('foryou')).toBe(order.indexOf('watching') + 1);
  });

  it('♥ on a post page likes it; the heart is filled again after reopening; the core stored it', async () => {
    await openPostTile('p3');
    const heart = top().getByTestId('post-like');
    expect(await heart.getAttribute('aria-pressed')).toBe('false');
    expect(await heart.getAttribute('aria-label')).toBe('Like');
    // The top bar fits at 393 pt: heart between Download and Save, all inside the screen.
    const boxes = await top()
      .locator('[data-testid="post-download"], [data-testid="post-like"], [data-testid="post-save"]')
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, w: r.width })));
    expect(boxes.length).toBe(3);
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i] as { l: number; r: number; w: number };
      expect(b.w).toBeGreaterThanOrEqual(28);
      expect(b.r).toBeLessThanOrEqual(393);
      if (i) expect(b.l).toBeGreaterThanOrEqual((boxes[i - 1] as { r: number }).r - 1);
    }
    await heart.click();
    expect(await heart.getAttribute('aria-pressed')).toBe('true');
    expect(await heart.getAttribute('aria-label')).toBe('Unlike');
    // Filled in iOS's like red (not the bar's white).
    expect(await heart.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(255, 55, 95)');
    await expect.poll(() => liked([`${ONE}|p3`]), { timeout: 5000 }).toEqual([`${ONE}|p3`]);
    await page().screenshot({ path: path.join(shots, 'post-liked.png') });
    await closeTop();
    await openPostTile('p3');
    expect(await top().getByTestId('post-like').getAttribute('aria-pressed')).toBe('true');
    // Unlike + like again works both ways.
    await top().getByTestId('post-like').click();
    await expect.poll(() => liked([`${ONE}|p3`]), { timeout: 5000 }).toEqual([]);
    await top().getByTestId('post-like').click();
    await expect.poll(() => liked([`${ONE}|p3`]), { timeout: 5000 }).toEqual([`${ONE}|p3`]);
    await closeTop();
  });

  it('after 3 likes the For You row shows picks with the core’s reason, best first', async () => {
    for (const id of ['p6', 'p9']) {
      await openPostTile(id);
      await top().getByTestId('post-like').click();
      await expect.poll(() => liked([`${ONE}|${id}`]), { timeout: 5000 }).toEqual([`${ONE}|${id}`]);
      await closeTop();
    }
    const row = home().getByTestId('ero-home-foryou-row');
    await row.waitFor({ timeout: 10_000 });
    await expect.poll(() => home().getByTestId('ero-home-foryou-hint').count()).toBe(0);
    const core = await env.core.call<{ ready: boolean; items: Pick[] }>('media.forYou', { type: 'all', limit: 24 });
    expect(core.ready).toBe(true);
    expect(core.items.length).toBeGreaterThan(3);
    const ui = await row.locator('[data-testid="ero-home-foryou-pick"] .why').allTextContents();
    expect(ui.length).toBe(core.items.length);
    expect(ui).toEqual(core.items.map((x) => `Because: ${x.why}`));
    // Liked photo sets of Night (p3, p9) and Beach (p6): the top picks are photo sets of those genres or people.
    expect(ui[0]).toMatch(/Because: .*(Night|Beach|Photos)/);
    // Never a liked or opened post.
    expect(core.items.some((x) => x.sourceId === ONE && ['p3', 'p6', 'p9'].includes(x.id))).toBe(false);
    await row.scrollIntoViewIfNeeded();
    await page().screenshot({ path: path.join(shots, 'home-foryou.png') });
    // A pick opens: a photo set → its post page.
    const firstPhoto = core.items.findIndex((x) => Number(x.id.slice(1)) % 3 === 0);
    if (firstPhoto >= 0) {
      await row.locator(`[data-tyfy="${firstPhoto}"]`).click();
      await top().getByTestId('post-like').waitFor({ timeout: 10_000 });
      await closeTop();
    }
  });

  it('the For You sort orders a source’s list as the core ranks it', async () => {
    await home().locator(`[data-media-src="${ONE}"]`).click();
    const src = top();
    await src.locator('[data-list] .tn-m-tile[data-post]').first().waitFor({ timeout: 15_000 });
    const plain = await src.locator('[data-list] .tn-m-tile[data-post]').evaluateAll((els) => els.slice(0, 12).map((e) => e.getAttribute('data-post')));
    // Past the screen's double-tap guard (a tap within 350 ms of a screen opening is ignored, like a real double tap).
    await settle(600);
    await src.locator('[data-filters]').first().click();
    const chip = page().getByRole('radio', { name: 'For You' });
    await chip.waitFor({ timeout: 5000 });
    await chip.click();
    await page().getByTestId('gallery-filters-done').click();
    await settle(1500);
    await expect.poll(async () => (await src.locator('[data-list] .tn-m-tile[data-post]').count()) >= 12, { timeout: 15_000 }).toBe(true);
    const sorted = await src.locator('[data-list] .tn-m-tile[data-post]').evaluateAll((els) => els.slice(0, 12).map((e) => e.getAttribute('data-post')));
    const core = await env.core.call<{ items: { id: string }[] }>('media.list', { list: 'latest', sourceId: ONE, filter: 'all', filters: { sort: 'foryou' }, offset: 0, limit: 12, waitMs: 8000 });
    expect(sorted).toEqual(core.items.map((x) => x.id));
    expect(sorted).not.toEqual(plain);
    // Best matches first: the liked genres (Night = n % 6 = 3, Beach = n % 6 = 0) lead.
    const lead = sorted.slice(0, 4).map((id) => Number(String(id).slice(1)) % 6);
    expect(lead.every((g) => g === 3 || g === 0)).toBe(true);
    // Back to no sort (the saved filters stay per source).
    await src.locator('[data-filters]').first().click();
    await page().getByRole('radio', { name: 'For You' }).click();
    await page().getByTestId('gallery-filters-done').click();
    await settle(800);
    await closeTop();
  });

  it('the Watch feed’s heart likes the reel on screen', async () => {
    await home().getByTestId('ero-home-play').click();
    const rail = page().locator('.tn-m-frail [data-flike]').first();
    await rail.waitFor({ timeout: 15_000 });
    await settle(1200);
    expect(await rail.getAttribute('aria-pressed')).toBe('false');
    await rail.click();
    expect(await rail.getAttribute('aria-pressed')).toBe('true');
    expect(await rail.evaluate((e) => getComputedStyle(e).color)).toBe('rgb(255, 55, 95)');
    await expect.poll(async () => (await env.core.call<{ total: number }>('media.liked', { offset: 0, limit: 0 })).total, { timeout: 5000 }).toBe(4);
    await page().screenshot({ path: path.join(shots, 'feed-liked.png') });
    await rail.click();
    await expect.poll(async () => (await env.core.call<{ total: number }>('media.liked', { offset: 0, limit: 0 })).total, { timeout: 5000 }).toBe(3);
    await page().locator('[data-fclose]').click();
    await settle(800);
  });

  it('Saved › Liked opens the Liked grid: the liked posts, newest first; a tile opens its post', async () => {
    await page().getByTestId('ero-tab-saved').click();
    const chip = page().getByTestId('saved-liked').last();
    await chip.waitFor({ timeout: 10_000 });
    await chip.click();
    const grid = top();
    await grid.locator('[data-lidx]').first().waitFor({ timeout: 10_000 });
    const keys = await grid.locator('[data-lidx]').evaluateAll((els) => els.map((e) => e.getAttribute('data-x')));
    expect(keys).toEqual(['p9', 'p6', 'p3']);
    await settle(500); // past the double-tap guard of the chip's tap (tapOk, 350 ms)
    await grid.locator('[data-lidx="1"]').click();
    await top().getByTestId('post-like').waitFor({ timeout: 10_000 });
    expect(await top().getByTestId('post-like').getAttribute('aria-pressed')).toBe('true');
    await closeTop();
    await closeTop();
    await page().getByTestId('ero-tab-home').click();
    await settle(600);
  });

  it('Settings › Backup & Restore: a backup with the likes in it', async () => {
    const scr = await openBackup();
    await scr.getByTestId('backup-create').click();
    await expect.poll(() => scr.getByTestId('backup-row').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await layerBack();
    await openEro();
  });

  it('Your Taste lists what it learned; Remove mutes (Undo restores); Reset clears every like', async () => {
    await openEroSettings();
    await expect.poll(async () => ((await page().getByTestId('ero-your-taste').locator('[data-taste-count]').textContent()) ?? '').trim()).toBe('3');
    await page().getByTestId('ero-your-taste').click();
    const scr = top();
    await scr.getByTestId('taste-group-genre').waitFor({ timeout: 10_000 });
    expect(await scr.getByTestId('taste-like-count').textContent()).toBe('3');
    const genres = await scr.getByTestId('taste-group-genre').locator('[data-genre-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? ''));
    expect(genres.slice(0, 2).sort()).toEqual(['Beach', 'Night']);
    const people = await scr.getByTestId('taste-group-person').locator('.main > span:first-child').allTextContents();
    // p3 = Dee Hollow, p6 = Gia Holt, p9 = Bea Lorne (person n % 8).
    expect([...people].sort()).toEqual(['Bea Lorne', 'Dee Hollow', 'Gia Holt']);
    await page().screenshot({ path: path.join(shots, 'your-taste.png') });
    // Remove Night: gone from the list, muted in the core; Undo brings it back.
    const night = scr.getByTestId('taste-feature').filter({ hasText: 'Night' });
    await night.locator('[data-tymute]').click();
    await expect.poll(async () => (await env.core.call<{ muted: { label: string }[] }>('media.taste')).muted.map((m) => m.label)).toEqual(['Night']);
    await expect.poll(() => scr.getByTestId('taste-group-genre').locator('[data-genre-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? ''))).not.toContain('Night');
    await page().getByTestId('toast-undo').click();
    await expect.poll(async () => (await env.core.call<{ muted: unknown[] }>('media.taste')).muted.length).toBe(0);
    await expect.poll(() => scr.getByTestId('taste-group-genre').locator('[data-genre-card]').evaluateAll((els) => els.map((e) => e.getAttribute('data-genre-name') ?? ''))).toContain('Night');
    // Reset Taste (confirmed in the native alert).
    env.answers.push(0);
    await scr.getByTestId('taste-reset').click();
    await expect.poll(async () => (await env.core.call<{ likes: number; groups: unknown[] }>('media.taste')).likes, { timeout: 5000 }).toBe(0);
    await expect.poll(() => scr.getByTestId('taste-like-count').textContent()).toBe('0');
    expect(await scr.getByTestId('taste-empty').count()).toBe(1);
    expect(env.nativeUi.some((e) => e.kind === 'alert' && e.title === 'Reset Taste?')).toBe(true);
    await closeTop();
    await backToHome();
    await home().getByTestId('ero-home-foryou-hint').waitFor({ timeout: 10_000 });
  });

  it('restoring the backup brings the likes back (hearts filled, For You on again)', async () => {
    const scr = await openBackup();
    env.answers.push(0, 0, 0);
    await scr.getByTestId('backup-row').first().click();
    const sheet = page().getByTestId('restore-sheet');
    await sheet.waitFor({ timeout: 10_000 });
    await sheet.getByRole('button', { name: /Replace Everything/ }).click();
    await sheet.waitFor({ state: 'hidden', timeout: 15_000 });
    await expect.poll(() => liked([`${ONE}|p3`, `${ONE}|p6`, `${ONE}|p9`]), { timeout: 10_000 }).toEqual([`${ONE}|p3`, `${ONE}|p6`, `${ONE}|p9`]);
    await layerBack();
    await openEro();
    await home().getByTestId('ero-home-foryou-row').waitFor({ timeout: 15_000 });
    await openPostTile('p6');
    expect(await top().getByTestId('post-like').getAttribute('aria-pressed')).toBe('true');
    await closeTop();
    const errors = await page().evaluate(() => (window as unknown as { __qaProbe?: { errors: string[] } }).__qaProbe?.errors ?? []);
    expect(errors).toEqual([]);
  });
});
