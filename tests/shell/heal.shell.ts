/**
 * Self-healing sources in the built UI (PC shell, personal flavor, Demo Sources on: made-up sources only, no site is
 * contacted). The demo provider can play a source that stopped answering and a series its source no longer has
 * (tachinovel.v2.manga.demoHealth); the engine (www/ui-heal.js) is driven through its timer (`__tnHeal.tick`) with the
 * clock moved forward (`__tnHealSkew`) instead of waiting minutes:
 * (a) a demo source starts failing → hidden from Manhwa Browse → it recovers → back, with its notes;
 * (b) a demo library series goes not-found → moved to the other demo source that has it → read marks kept → the note in
 *     Settings › Fixed for You → Undo puts it back.
 * Screenshots: .cache/shell-shots/sections/heal-<name>.png
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { openAppSettings, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots', 'sections');
const HEALTH = 'tachinovel.v2.manga.demoHealth';
let shell: PcShell;
/** Two library series; two chapters read on the one that will go missing from its source. */
const DEMO_STATE = JSON.stringify({
  library: { 'demo-webtoon:s1': { addedAt: 2, categoryIds: [] }, 'demo-manga:s2': { addedAt: 1, categoryIds: [] } },
  categories: [],
  read: { 'demo-webtoon:s1': { c1: { page: 0, pageCount: 10, read: true }, c2: { page: 0, pageCount: 10, read: true } } },
  history: [],
});

const top = () => shell.page.locator('.nav-root > .layer').last();
const pane = (tab: string) => shell.page.locator(`.section-pane.is-active .tab-pane.is-active[data-tab="manga-${tab}"]`);
const libKeys = () => pane('library').locator('[data-testid="manga-library-grid"] .grid-hit').evaluateAll((els) => els.map((e) => e.getAttribute('data-key') ?? ''));
const rowSources = () => pane('browse').locator('.mg-feed.is-active [data-testid="manga-row-sources-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('data-source') ?? ''));

interface HealDebug {
  tick(force?: boolean): Promise<void>;
  retestNow(area: string, id: string): Promise<boolean>;
  health(area: string, id: string): { episodes: number; hiddenAt?: number } | undefined;
  notes(): { kind: string }[];
}
type W = typeof globalThis & { __tnHeal?: HealDebug; __tnHealSkew?: number };

/** Moves the engine's clock forward and runs its timer once (a forced pass also scans the library). */
async function later(ms: number, force = false): Promise<void> {
  await shell.page.evaluate(
    async ([ms, force]) => {
      const w = globalThis as W;
      w.__tnHealSkew = (w.__tnHealSkew ?? 0) + ms;
      await w.__tnHeal?.tick(force);
    },
    [ms, force] as const,
  );
}
const health = (id: string) => shell.page.evaluate((id) => (globalThis as W).__tnHeal?.health('manga', id) ?? null, id);
const setHealth = (h: { down?: string[]; gone?: string[] }) => shell.page.evaluate(([k, v]) => localStorage.setItem(k, v), [HEALTH, JSON.stringify(h)] as const);

async function back(): Promise<void> {
  await top().locator('[data-testid="nav-back"]').first().click();
  await shell.page.waitForTimeout(450);
}

async function manhwa(tab: 'library' | 'browse'): Promise<void> {
  if (await shell.page.locator('.sb-sections.is-off').count()) await shell.page.getByTestId('section-switcher').click();
  await shell.page.getByTestId('section-manhwa').click();
  await shell.page.getByTestId(`manga-tab-${tab}`).click();
  await pane(tab).waitFor({ timeout: 10_000 });
}

/** Settings › Fixed for You. */
async function openNotes(): Promise<ReturnType<typeof top>> {
  await openAppSettings(shell.page);
  const row = shell.page.locator('[data-section="settings"].section-pane.is-active [data-testid="settings-heal"]');
  await row.waitFor({ timeout: 10_000 });
  await row.click();
  const scr = top().getByTestId('screen-heal');
  await scr.waitFor({ timeout: 10_000 });
  return scr;
}

describe('Self-healing sources (PC shell, demo sources)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-heal');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {} }, initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.manga.demo': DEMO_STATE, 'tachinovel.v2.readerTips': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    // The engine loads a few seconds after the first paint.
    await shell.page.waitForFunction(() => (globalThis as W).__tnHeal !== undefined, undefined, { timeout: 20_000 });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('a source that keeps failing is hidden from Browse, rechecked quietly, and comes back by itself', async () => {
    await manhwa('browse');
    await expect.poll(rowSources, { timeout: 15_000 }).toContain('demo-webtoon');
    // Browse › Sources › See All, then the source stops answering and its own page fails …
    await pane('browse').locator('.mg-feed.is-active [data-testid="manga-row-sources-more"]').click();
    const list = top().getByTestId('screen-manga-sources');
    await list.waitFor({ timeout: 5000 });
    await setHealth({ down: ['demo-webtoon'] });
    await list.getByTestId('manga-sources-list-row-demo-webtoon').click();
    await top().getByTestId('screen-manga-source').waitFor({ timeout: 5000 });
    await expect.poll(() => health('demo-webtoon'), { timeout: 10_000 }).toMatchObject({ episodes: 1 });
    await back();
    expect(await list.locator('[data-testid^="manga-sources-list-row-"]').count()).toBeGreaterThan(1);
    await expect.poll(() => list.getByTestId('manga-sources-list-row-demo-webtoon').count(), { timeout: 3000 }).toBe(1);
    // … and the quiet re-test a few minutes later fails too: hidden, from this list and Browse's row.
    await later(3 * 60_000);
    await expect.poll(() => health('demo-webtoon'), { timeout: 10_000 }).toMatchObject({ episodes: 2 });
    await expect.poll(() => list.getByTestId('manga-sources-list-row-demo-webtoon').count(), { timeout: 10_000 }).toBe(0);
    await back();
    await expect.poll(rowSources, { timeout: 10_000 }).not.toContain('demo-webtoon');
    await shell.page.screenshot({ path: path.join(shots, 'heal-browse-hidden.png') });

    // The note, and the hidden source with its next check.
    let scr = await openNotes();
    await expect.poll(() => scr.getByTestId('heal-note-hidden').locator('.row-title').textContent(), { timeout: 5000 }).toBe('Demo Webtoons is down, hidden from Browse until it’s back');
    await expect.poll(() => scr.getByTestId('heal-hidden').locator('.row-subtitle').textContent(), { timeout: 5000 }).toMatch(/^Manhwa · Down · checked again in \d+m$/);
    await shell.page.waitForTimeout(500);
    await shell.page.screenshot({ path: path.join(shots, 'heal-notes-hidden.png') });
    await back();

    // It answers again: the next quiet re-test brings it back.
    await setHealth({});
    await later(60 * 60_000);
    await expect.poll(() => health('demo-webtoon'), { timeout: 10_000 }).toBeNull();
    await manhwa('browse');
    await expect.poll(rowSources, { timeout: 10_000 }).toContain('demo-webtoon');
    scr = await openNotes();
    await expect.poll(() => scr.getByTestId('heal-note-back').locator('.row-title').textContent(), { timeout: 5000 }).toBe('Demo Webtoons works again and is back in Browse');
    expect(await scr.getByTestId('heal-note-hidden').count()).toBe(0);
    expect(await scr.getByTestId('heal-hidden').count()).toBe(0);
    await back();
  });

  it('a library series its source no longer has moves to the demo source that has it, read marks kept; Undo puts it back', async () => {
    await manhwa('library');
    await expect.poll(libKeys, { timeout: 10_000 }).toContain('demo-webtoon:s1');
    const readOn = (id: string) =>
      shell.page.evaluate((id) => {
        const st = JSON.parse(localStorage.getItem('tachinovel.v2.manga.demo') ?? '{}') as { read?: Record<string, Record<string, { read?: boolean }>> };
        return Object.entries(st.read?.[id] ?? {})
          .filter(([, v]) => v.read)
          .map(([k]) => k)
          .sort();
      }, id);
    const readBefore = await readOn('demo-webtoon:s1');
    expect(readBefore.length).toBeGreaterThan(0);

    await setHealth({ gone: ['demo-webtoon:s1'] });
    // Opening it meets "no longer on the site".
    await pane('library').locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s1"]').click();
    await shell.page.waitForTimeout(1500);
    if ((await shell.page.locator('.nav-root > .layer').count()) > 1) await back();
    // The engine's next library pass moves it.
    await later(60_000, true);
    const twin = 'demo-manga:m-demo-webtoon-s1';
    await expect.poll(libKeys, { timeout: 15_000 }).toContain(twin);
    expect(await libKeys()).not.toContain('demo-webtoon:s1');
    expect(await readOn(twin)).toEqual(readBefore);
    await shell.page.screenshot({ path: path.join(shots, 'heal-library-moved.png') });

    // The note says so, with Undo; the Settings row counts it as new.
    const unseen = await shell.page.evaluate(() => (globalThis as W).__tnHeal?.notes().length ?? 0);
    expect(unseen).toBeGreaterThan(0);
    await openAppSettings(shell.page);
    await expect.poll(() => shell.page.locator('[data-section="settings"].section-pane.is-active [data-testid="settings-heal"] .mrow-value').textContent(), { timeout: 5000 }).toMatch(/^\d+ New$/);
    const scr = await openNotes();
    const note = scr.getByTestId('heal-note-moved');
    await expect.poll(() => note.locator('.row-title').textContent(), { timeout: 5000 }).toMatch(/^Moved “.+” from Demo Webtoons to Demo Manga \(progress kept\)$/);
    await shell.page.waitForTimeout(500);
    await shell.page.screenshot({ path: path.join(shots, 'heal-notes-moved.png') });
    await note.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => scr.getByTestId('heal-note-undone').locator('.row-title').textContent(), { timeout: 10_000 }).toMatch(/^Moved “.+” back to Demo Webtoons$/);
    expect(await scr.getByTestId('heal-note-moved').count()).toBe(0);
    await back();

    await manhwa('library');
    await expect.poll(libKeys, { timeout: 10_000 }).toContain('demo-webtoon:s1');
    expect(await libKeys()).not.toContain(twin);
    expect(await readOn('demo-webtoon:s1')).toEqual(readBefore);
    // Kept where the owner put it back: still gone there, never moved again.
    await later(4 * 24 * 3_600_000, true);
    await shell.page.waitForTimeout(500);
    expect(await libKeys()).toContain('demo-webtoon:s1');
  });
});
