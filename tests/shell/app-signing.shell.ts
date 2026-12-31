/**
 * App signing in the built UI (PC shell, personal flavor): the native profile date comes from the mock's
 * `appSigning` (what AppSigning.swift answers), changed between steps. The banner shows from 2 days left, opens
 * AltStore, hides for the day with ×, comes back stronger under 12 hours, and goes when nothing is known; Settings ›
 * About shows the date. No home server is paired (no network: the PC shell blocks it).
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { openAppSettings, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const HOUR = 3_600_000;
let shell: PcShell;
let profile = '';
const expiresIn = (ms: number): void => {
  profile = JSON.stringify({ expiresAt: Date.now() + ms, createdAt: Date.now() - 5 * 24 * HOUR });
};
const banner = () => shell.page.getByTestId('signing-banner');
/** The app came back to the foreground (WKWebView fires visibilitychange). */
const foreground = (): Promise<void> => shell.page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
const top = () => shell.page.locator('.nav-root > .layer').last();

describe('app signing banner and About row (PC shell)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-signing');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    expiresIn(40 * HOUR);
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, appSigning: () => profile } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('shows at launch with 2 days or less left, and Open AltStore opens AltStore', async () => {
    await banner().waitFor({ timeout: 10_000 });
    expect(await banner().getAttribute('data-level')).toBe('soon');
    expect(await banner().textContent()).toContain('TachiNovel needs a refresh in AltStore within 2 days');
    await shell.page.getByTestId('signing-banner-open').click();
    await expect.poll(() => shell.core.openedUrls).toEqual(['altstore://']);
    expect(await banner().count()).toBe(1); // it stays until refreshed or closed
  });

  it('× hides it for the day: a return to the app doesn’t bring it back', async () => {
    await shell.page.getByTestId('signing-banner-close').click();
    expect(await banner().count()).toBe(0);
    await foreground();
    await shell.page.waitForTimeout(400);
    expect(await banner().count()).toBe(0);
  });

  it('under 12 hours it comes back, stronger, on the next return to the app', async () => {
    expiresIn(5 * HOUR - 60_000);
    await foreground();
    await banner().waitFor({ timeout: 5000 });
    expect(await banner().getAttribute('data-level')).toBe('urgent');
    expect(await banner().getAttribute('role')).toBe('alert');
    expect(await banner().textContent()).toContain('TachiNovel stops opening in 5 hours. Refresh it in AltStore now.');
  });

  it('Settings › About shows when it expires', async () => {
    await openAppSettings(shell.page);
    await shell.page.getByTestId('more-about').click();
    const row = top().getByTestId('about-signing');
    await row.waitFor({ timeout: 5000 });
    expect(await row.textContent()).toMatch(/App SigningExpires [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} (AM|PM)$/);
  });

  it('no profile (simulator, CI builds): no banner and no About row', async () => {
    profile = '';
    await foreground();
    await expect.poll(() => banner().count(), { timeout: 5000 }).toBe(0);
    await expect.poll(() => top().getByTestId('about-signing').count(), { timeout: 5000 }).toBe(0);
    expect(shell.pageErrors).toEqual([]);
  });
});
