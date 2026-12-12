/**
 * Anime select mode, episode bookmarks / range select and migration in the built UI (PC shell, personal flavor, the
 * anime demo: two made-up sites run by the real engine on browser storage, no site is contacted):
 * - Add to Library's list sheet (the last-used list checked), then Anime › More › Lists: a new list becomes a tab, select
 *   mode's List moves shows to it, deleting it moves them to the picked list (never out of the library);
 * - library select mode: count title, All / Invert, Unwatched, Remove with Undo, long-press enters it;
 * - a show: bookmark an episode (long-press menu), the Bookmarked filter, Select then a long-press range, Mark as Watched;
 * - Migrate: search the other sites for the show, preview what carries, Migrate opens it on the new site.
 * Screenshots: .cache/shell-shots/sections/anime-select-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
let shell: PcShell;
/** The native action sheet answers with this title (cancels when it isn't offered); a list answers sheets in turn. */
let pick: string | string[] = '';
/** The show the series and migrate tests work on (its tile id = its library key). */
let first = '';
const libraryKeys = (): Promise<string[]> =>
  shell.page.evaluate(() => Object.keys((JSON.parse(localStorage.getItem('tachinovel.v2.anime.demo.fs:synced/anime/library.json') ?? '{}') as { entries?: Record<string, unknown> }).entries ?? {}));

const top = () => shell.page.locator('.nav-root > .layer').last();
const layers = (): Promise<number> => shell.page.locator('.nav-root > .layer').count();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="anime-${tab}"]`);
const tiles = () => pane('library').locator('[data-testid="anime-library-grid"] [data-testid="anime-tile"]');
const libTitle = () => pane('library').locator('.navbar-title').first().textContent();
const libIds = () => tiles().evaluateAll((els) => els.map((e) => e.getAttribute('data-id') ?? ''));

/**
 * What the library shows and holds, for a failed check's message (CI 2026-12-11: the Rewatch tab showed 0 shows on
 * 2 of 4 runs and never locally; this says which part was off): the tabs (selected, counts), the stored lists and
 * each show's list, the remembered tab, toasts, page loads since the start (a reload re-applies initStorage), the
 * storage size, and the recorder's log (taps with their target, tab rows added/removed, writes of the remembered tab).
 * Also saves a screenshot next to the others (CI uploads them).
 */
async function explain(name: string): Promise<string> {
  await shell.page.screenshot({ path: path.join(shots, `anime-select-fail-${name}.png`) }).catch(() => undefined);
  const d = await shell.page
    .evaluate(() => {
      const lib = JSON.parse(localStorage.getItem('tachinovel.v2.anime.demo.fs:synced/anime/library.json') ?? '{}') as { lists?: { id: string; name: string }[]; entries?: Record<string, { name?: string; list?: string }> };
      return {
        tabs: [...document.querySelectorAll('.section-pane.is-active .tab-pane.is-active[data-tab="anime-library"] [role="tab"]')].map((t) => `${t.getAttribute('data-testid') ?? ''}${t.getAttribute('aria-selected') === 'true' ? '*' : ''} ${t.textContent ?? ''}`),
        activeTab: document.querySelector('.section-pane.is-active .tab-pane.is-active')?.getAttribute('data-tab'),
        storedLists: (lib.lists ?? []).map((l) => `${l.id}=${l.name}`),
        shows: Object.values(lib.entries ?? {}).map((e) => `${e.name ?? ''} → ${e.list ?? ''}`),
        rememberedTab: localStorage.getItem('tachinovel.v2.anime.libraryList'),
        toasts: [...document.querySelectorAll('[data-testid="toast"]')].map((t) => t.textContent),
        pageLoads: sessionStorage.getItem('anime-select.loads'),
        storageChars: Object.keys(localStorage).reduce((n, k) => n + k.length + (localStorage.getItem(k)?.length ?? 0), 0),
        log: (window as unknown as { __selLog?: string[] }).__selLog?.slice(-60) ?? 'recorder gone (page reloaded?)',
      };
    })
    .catch((err: unknown) => ({ error: String(err) }));
  return JSON.stringify(d);
}

/** Scroll offsets in the screen stack (#app, its nav roots and layers), which must never scroll; empty when none is. */
const stackScroll = (): Promise<string[]> =>
  shell.page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('#app, #app .nav-root, #app .layer')].filter((e) => e.scrollTop !== 0 || e.scrollLeft !== 0).map((e) => `${e.id || e.className} ${e.scrollLeft},${e.scrollTop}`),
  );

/** `check`, and when it fails, the error says what the library showed (explain). */
async function explained(name: string, check: () => Promise<unknown>): Promise<void> {
  try {
    await check();
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\n${name}: ${await explain(name)}`, { cause: err });
  }
}

async function longPress(target: ReturnType<typeof top>): Promise<void> {
  await target.scrollIntoViewIfNeeded();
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

describe('Anime select mode, bookmarks and migration (PC shell, demo sites)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-anime-select');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: {
        routes: {},
        ui: {
          actionSheet: (json, cb) => {
            const titles = (JSON.parse(json) as { actions: { title: string }[] }).actions.map((a) => a.title);
            const want = Array.isArray(pick) ? (pick.shift() ?? '') : pick;
            setImmediate(() => cb(null, titles.indexOf(want)));
          },
        },
      },
      // Added shows go to Plan to Watch: the library opens on that list.
      initStorage: { 'tachinovel.v2.anime.demoOn': '1', 'tachinovel.v2.anime.libraryList': 'planning' },
    });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await shell.page.getByTestId('section-switcher').click();
    await shell.page.getByTestId('section-anime').click();
    // Diagnostics for explain(): a later page load counts itself; the recorder logs taps, tab rows and the remembered tab.
    await shell.page.addInitScript(() => sessionStorage.setItem('anime-select.loads', String(Number(sessionStorage.getItem('anime-select.loads') ?? '0') + 1)));
    await shell.page.evaluate(() => {
      const w = window as unknown as { __selLog: string[] };
      w.__selLog = [];
      const L = (s: string): void => void w.__selLog.push(`${Math.round(performance.now())} ${s}`);
      for (const type of ['pointerdown', 'pointerup', 'click'])
        document.addEventListener(type, (e) => {
          const t = e.target instanceof Element ? e.target : null;
          L(`${type} ${t?.closest('[data-testid]')?.getAttribute('data-testid') ?? t?.nodeName ?? '?'}${t?.isConnected === false ? ' (detached)' : ''}`);
        }, true);
      const tabRow = (n: Node): boolean => n instanceof Element && (n.matches('.navbar-accessory, [role="tab"]') || !!n.querySelector('[role="tab"]'));
      let shown = -1;
      new MutationObserver((ms) => {
        for (const m of ms) {
          if ([...m.removedNodes].some(tabRow)) L('tab row removed');
          if ([...m.addedNodes].some(tabRow)) L('tab row added');
        }
        const n = document.querySelectorAll('[data-tab="anime-library"] [data-testid="anime-library-grid"] [data-testid="anime-tile"]').length;
        if (n !== shown) L(`tiles ${(shown = n)}`);
      }).observe(document.body, { subtree: true, childList: true });
      const set = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')?.value as (this: Storage, k: string, v: string) => void;
      Storage.prototype.setItem = function (this: Storage, k: string, v: string): void {
        if (k === 'tachinovel.v2.anime.libraryList') L(`remembered tab = ${v}`);
        set.call(this, k, v);
      };
    });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('two shows both demo sites list go into the library (Browse search)', async () => {
    // Add to Library's sheet asks which list (the last-used one, Plan to Watch to start, is checked).
    await shell.page.getByTestId('anime-tab-browse').click();
    for (const name of ['Iron Lantern', 'Midnight Relay']) {
      const input = pane('browse').getByTestId('anime-search-input');
      await input.fill(name);
      await input.press('Enter');
      const found = top().getByTestId('screen-anime-search');
      await found.waitFor({ timeout: 5000 });
      const tile = found.locator('[data-testid="anime-tile"]', { has: shell.page.locator('.an-tile-title', { hasText: new RegExp(`^${name}$`) }) });
      await tile.first().waitFor({ timeout: 8000 });
      await tile.first().click();
      const s = top().getByTestId('screen-anime-series');
      await s.waitFor({ timeout: 5000 });
      await s.getByTestId('anime-library-toggle').click();
      const sheet = shell.page.getByTestId('anime-list-sheet');
      await sheet.getByTestId('anime-list-option').first().waitFor({ timeout: 8000 });
      expect(await sheet.locator('[data-testid="anime-list-option"][aria-checked="true"]').getAttribute('data-id')).toBe('planning');
      expect(await sheet.locator('[data-testid="anime-list-option"] .row-title').allTextContents()).toEqual(['Watching', 'Plan to Watch', 'Completed', 'Paused', 'Dropped']);
      if (name === 'Iron Lantern') await shell.page.screenshot({ path: path.join(shots, 'anime-select-list-sheet.png') });
      await sheet.getByTestId('anime-list-save').click();
      await expect.poll(() => s.getByTestId('anime-library-toggle').getAttribute('aria-pressed'), { timeout: 5000 }).toBe('true');
      await expect.poll(() => s.getByTestId('anime-library-toggle').textContent(), { timeout: 5000 }).toContain('Plan to Watch');
      await back();
      await back();
    }
    await shell.page.getByTestId('anime-tab-library').click();
    await expect.poll(() => tiles().count(), { timeout: 10_000 }).toBe(2);
  });

  it('Lists: a new list is a tab, List moves shows to it, deleting it moves them to the picked list', async () => {
    const lib = pane('library');
    await shell.page.getByTestId('anime-tab-more').click();
    await pane('more').getByTestId('anime-more-lists').click();
    const screen = top().getByTestId('screen-anime-lists');
    await screen.waitFor({ timeout: 10_000 });
    await expect.poll(() => screen.locator('[data-testid^="anime-list-row-"]').count(), { timeout: 5000 }).toBe(5);
    await screen.getByTestId('anime-add-list').click();
    const edit = shell.page.getByTestId('anime-list-sheet');
    await edit.getByTestId('anime-list-name').fill('Rewatch');
    await edit.getByRole('button', { name: 'Save list' }).click();
    await expect.poll(() => screen.locator('[data-testid^="anime-list-row-"] .row-title').allTextContents(), { timeout: 5000 }).toEqual(['Watching', 'Plan to Watch', 'Completed', 'Paused', 'Dropped', 'Rewatch']);
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-lists.png') });
    await back();
    await shell.page.getByTestId('anime-tab-library').click();
    const rewatch = lib.locator('[data-testid^="anime-list-l"]', { hasText: 'Rewatch' });
    await rewatch.waitFor({ timeout: 5000 });

    // Select mode's List: both Plan to Watch shows to Rewatch.
    pick = 'Select Shows';
    await lib.getByTestId('anime-library-more').click();
    await lib.getByTestId('anime-select-all').click();
    pick = 'Rewatch';
    await lib.getByTestId('anime-sel-list').click();
    // The screen stack never scrolls: a tap's scroll-into-view (the toolbar slides in from below) must not shift the
    // whole screen, which then slid back under the next tap (CI 2026-12-12).
    expect(await stackScroll()).toEqual([]);
    await explained('moved-off-planning', () => expect.poll(() => tiles().count(), { timeout: 5000 }).toBe(0));
    await rewatch.click();
    await explained('rewatch-tab', () => expect.poll(() => tiles().count(), { timeout: 5000 }).toBe(2));

    // Delete Rewatch: its shows go to the list picked (Plan to Watch).
    await shell.page.getByTestId('anime-tab-more').click();
    await pane('more').getByTestId('anime-more-lists').click();
    const screen2 = top().getByTestId('screen-anime-lists');
    await screen2.waitFor({ timeout: 10_000 });
    const row = screen2.locator('[data-testid^="anime-list-row-"]', { hasText: 'Rewatch' });
    // Delete, then the move-to sheet: Plan to Watch.
    pick = ['Delete', 'Plan to Watch'];
    await row.click();
    await expect.poll(() => screen2.locator('[data-testid^="anime-list-row-"]').count(), { timeout: 5000 }).toBe(5);
    expect(await screen2.getByTestId('anime-list-row-planning').locator('.row-value').textContent()).toBe('2');
    await back();
    await shell.page.getByTestId('anime-tab-library').click();
    await lib.getByTestId('anime-list-planning').click();
    await expect.poll(() => tiles().count(), { timeout: 5000 }).toBe(2);
  });

  it('library select mode: count, All / Invert, Unwatched, Remove with Undo, long-press enters it', async () => {
    const lib = pane('library');
    pick = 'Select Shows';
    await lib.getByTestId('anime-library-more').click();
    await lib.getByTestId('anime-select-toolbar').waitFor({ timeout: 5000 });
    await expect.poll(() => shell.page.locator('nav.tabbar').getAttribute('class'), { timeout: 5000 }).toContain('is-hidden');
    await expect.poll(libTitle, { timeout: 5000 }).toBe('Select Shows');
    await lib.getByTestId('anime-select-all').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('2 Selected');
    await lib.getByTestId('anime-select-invert').click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('Select Shows');
    await tiles().nth(0).click();
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-library.png') });
    await lib.getByTestId('anime-sel-unwatched').click();
    await shell.page.getByTestId('toast').waitFor({ timeout: 5000 });
    await expect.poll(() => lib.getByTestId('anime-select-toolbar').count(), { timeout: 5000 }).toBe(0);

    const removed = (await libIds())[1] ?? '';
    await longPress(tiles().nth(1));
    await expect.poll(libTitle, { timeout: 5000 }).toBe('1 Selected');
    await lib.getByTestId('anime-sel-remove').click();
    await expect.poll(libIds, { timeout: 5000 }).not.toContain(removed);
    await shell.page.getByTestId('toast-undo').click();
    await expect.poll(libIds, { timeout: 5000 }).toContain(removed);
  });

  it('Library header = Web Novels / Manhwa: Search, Sort & Filter (reversible sort), ⋯ › Update Library says what it found', async () => {
    const lib = pane('library');
    for (const id of ['anime-library-search-btn', 'anime-library-options', 'anime-library-more']) await lib.getByTestId(id).waitFor({ timeout: 5000 });
    expect(await lib.getByTestId('anime-library-select').count()).toBe(0);
    // Sort A-Z, tap again: Z-A.
    await lib.getByTestId('anime-library-options').click();
    const sheet = shell.page.getByTestId('anime-library-sheet');
    await sheet.getByTestId('anime-sort-alpha').click();
    const az = await libIds();
    await sheet.getByTestId('anime-sort-alpha').click();
    await expect.poll(libIds, { timeout: 5000 }).toEqual([...az].reverse());
    // Source Missing: both demo sites are installed, so nothing passes (with Clear Filters).
    await sheet.getByTestId('anime-filter-gone').click();
    await lib.getByTestId('anime-library-filter-empty').waitFor({ timeout: 5000 });
    await sheet.getByTestId('anime-filter-gone').click();
    await sheet.getByTestId('anime-sort-lastWatched').click();
    await sheet.getByTestId('sheet-close').click();
    await expect.poll(() => shell.page.getByTestId('anime-library-sheet').count(), { timeout: 3000 }).toBe(0);
    // Search filters the library by name.
    const first = (await libIds())[0] ?? '';
    await lib.getByTestId('anime-library-search-btn').click();
    await lib.getByTestId('anime-library-search').fill('zzzz-no-show');
    await lib.getByTestId('anime-library-search-empty').waitFor({ timeout: 5000 });
    await lib.getByTestId('anime-library-search').fill('');
    await expect.poll(libIds, { timeout: 5000 }).toContain(first);
    // ⋯ › Update Library: the demo's real update check, then the toast with what it found.
    pick = 'Update Library';
    await lib.getByTestId('anime-library-more').click();
    await expect
      .poll(async () => (await shell.page.getByTestId('toast').allTextContents()).join(' '), { timeout: 15_000 })
      .toMatch(/new episodes? found|up to date|No new episodes/);
  });

  it('a show: bookmark an episode, the Bookmarked filter, Select then a long-press range, Mark as Watched', async () => {
    first = (await libIds())[0] ?? '';
    await pane('library').locator(`[data-testid="anime-library-grid"] [data-id="${first}"]`).click();
    const s = top().getByTestId('screen-anime-series');
    await s.waitFor({ timeout: 5000 });
    const rows = s.locator('[data-testid="anime-episode-row"]');
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);
    pick = 'Bookmark';
    await longPress(rows.nth(0));
    await expect.poll(() => rows.nth(0).locator('.an-ep-bookmark').count(), { timeout: 5000 }).toBe(1);
    await s.getByTestId('anime-episode-bookmarked').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBe(1);
    await s.getByTestId('anime-episode-bookmarked').click();
    await expect.poll(() => rows.count(), { timeout: 5000 }).toBeGreaterThan(4);

    pick = 'Select';
    await longPress(rows.nth(1));
    await top().getByTestId('anime-select-bar').waitFor({ timeout: 5000 });
    await longPress(rows.nth(3));
    await expect.poll(() => s.locator('[data-testid="anime-episode-row"].is-selected').count(), { timeout: 5000 }).toBe(3);
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-episodes.png') });
    pick = 'Mark as Watched';
    await top().getByTestId('anime-select-actions').click();
    await expect.poll(() => top().getByTestId('anime-select-bar').count(), { timeout: 5000 }).toBe(0);
    for (const i of [1, 2, 3]) await expect.poll(() => rows.nth(i).getAttribute('class'), { timeout: 5000 }).toContain('is-watched');
    expect(await rows.nth(4).getAttribute('class')).not.toContain('is-watched');

    // Change List (the in-library button): the sheet checks the show's own list; Watching, Save.
    await s.getByTestId('anime-library-toggle').click();
    const ls = shell.page.getByTestId('anime-list-sheet');
    await expect.poll(() => ls.locator('[data-testid="anime-list-option"][aria-checked="true"]').getAttribute('data-id'), { timeout: 8000 }).toBe('planning');
    await ls.getByTestId('anime-list-remove').waitFor({ timeout: 5000 });
    await ls.locator('[data-testid="anime-list-option"][data-id="watching"]').click();
    await ls.getByTestId('anime-list-save').click();
    await expect.poll(() => s.getByTestId('anime-library-toggle').textContent(), { timeout: 5000 }).toContain('Watching');
  });

  it('Migrate: search the other sites, preview what carries, Migrate opens it on the new site', async () => {
    const s = top().getByTestId('screen-anime-series');
    pick = 'Migrate to Another Source';
    await s.getByTestId('anime-series-more').click();
    const m = top().getByTestId('screen-migrate');
    await m.waitFor({ timeout: 10_000 });
    await expect.poll(() => m.locator('[data-testid="migrate-candidate"]').count(), { timeout: 10_000 }).toBeGreaterThan(0);
    await m.locator('[data-testid="migrate-candidate"]').first().click();
    const sheet = shell.page.getByTestId('migrate-sheet');
    await sheet.waitFor({ timeout: 5000 });
    await expect.poll(() => sheet.getByTestId('migrate-preview').textContent(), { timeout: 5000 }).toContain('watched episodes keep their marks');
    await shell.page.screenshot({ path: path.join(shots, 'anime-select-migrate.png') });
    await sheet.locator('.mig2-go').click();
    await top().getByTestId('screen-anime-series').waitFor({ timeout: 5000 });
    await back();
    // Still two shows; the old one is gone from the library, the new one is in (with the episodes it had watched).
    await expect.poll(libraryKeys, { timeout: 5000 }).not.toContain(first);
    expect(await libraryKeys()).toHaveLength(2);
    // The migrated show stays on the list it was moved to (Watching); the other one on Plan to Watch.
    const onLists = await shell.page.evaluate(() =>
      Object.values((JSON.parse(localStorage.getItem('tachinovel.v2.anime.demo.fs:synced/anime/library.json') ?? '{}') as { entries?: Record<string, { list: string }> }).entries ?? {})
        .map((e) => e.list)
        .sort(),
    );
    expect(onLists).toEqual(['planning', 'watching']);
  });

  it('no page errors', () => {
    expect(shell.pageErrors).toEqual([]);
  });
});
