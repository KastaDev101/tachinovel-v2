/**
 * WebContent recovery with the main sections (personal flavor). ci/ios-sim-smoke.sh opens Web Novels › More,
 * kills the content process and expects the "recovery: the web view was restarted" log line; the same here, plus
 * a Manhwa series: the reloaded UI must come back in the right section and tab, with the pushed screen on top.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;
const tid = (id: string): string => `[data-testid="${id}"]`;
const recovered = (): number => shell.core.logs.filter((l) => l.line.includes('recovery: the web view was restarted')).length;

async function reloadAfterKill(): Promise<void> {
  shell.pluginReplies.set('TachiNative.consumeRecovery', () => ({ terminations: 1 }));
  const before = recovered();
  await shell.page.reload();
  await expect.poll(recovered, { timeout: 25_000 }).toBe(before + 1);
  shell.pluginReplies.set('TachiNative.consumeRecovery', () => ({ terminations: 0 }));
}

describe('recovery with sections (PC shell, personal)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-recovery-sections');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('like the simulator smoke run: Web Novels › More comes back after the content process was killed', async () => {
    await shell.page.locator(tid('tab-more')).click();
    await shell.page.waitForTimeout(600); // the screen and the section are saved a moment after they change
    await reloadAfterKill();
    await expect.poll(() => shell.page.locator('.section-pane.is-active').getAttribute('data-section')).toBe('novels');
    await expect.poll(() => shell.page.locator(tid('tab-more')).getAttribute('aria-selected')).toBe('true');
    expect(shell.pageErrors).toEqual([]);
  });

  it('a Manhwa series comes back in Manhwa, on top of its tab', async () => {
    await shell.page.locator(tid('section-switcher')).click();
    await shell.page.locator(tid('section-manhwa')).click();
    await shell.page.locator('.section-pane.is-active[data-section="manhwa"]').waitFor({ timeout: 5000 });
    const lib = shell.page.locator('.section-pane.is-active .tab-pane[data-tab="manga-library"]');
    await lib.getByTestId('manga-category-reading').click({ timeout: 15_000 });
    await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"]').click();
    await shell.page.locator('.nav-root > .layer:last-child [data-testid="screen-manga-series"]').waitFor({ timeout: 15_000 });
    await shell.page.waitForTimeout(600);
    await reloadAfterKill();
    await shell.page.locator('.nav-root > .layer:last-child [data-testid="screen-manga-series"]').waitFor({ timeout: 15_000 });
    expect(await shell.page.locator('.section-pane.is-active').getAttribute('data-section')).toBe('manhwa');
    // Back lands on the Manhwa library, not Web Novels.
    await shell.page.locator('.nav-root > .layer:last-child [data-testid="nav-back"]').first().click();
    await shell.page.waitForFunction(() => document.querySelectorAll('.nav-root > .layer').length === 1, null, { timeout: 5000 });
    expect(await shell.page.locator('.section-pane.is-active').getAttribute('data-section')).toBe('manhwa');
    expect(shell.pageErrors).toEqual([]);
  });
});
