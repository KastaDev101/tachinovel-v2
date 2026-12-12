/**
 * Settings › Diagnostics with MetricKit reports stored (PC shell): the crash summaries appear in v1's
 * "Recent problems", and the v2 button shares the full reports through the share sheet.
 * Screenshot: .cache/shell-shots/diagnostics.png. Fixture data is synthetic.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { openAppSettings, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const shots = path.join(root, '.cache', 'shell-shots');
const PAYLOAD = readFileSync(path.join(root, 'tests', 'fixtures', 'metrickit', 'payload.json'), 'utf8');
let shell: PcShell;

describe('Diagnostics with crash reports (PC shell)', () => {
  beforeAll(async () => {
    mkdirSync(shots, { recursive: true });
    const www = path.join(root, '.cache', 'shell-www-diagnostics');
    await buildAll({ flavor: 'store', ads: false, dev: false, outDir: www });
    shell = await startPcShell({
      wwwDir: www,
      core: { routes: {}, answers: [] },
      beforeLoad: async (core) => {
        await core.call('diagnostics.metricPayload', { json: PAYLOAD });
      },
    });
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('lists the MetricKit problems and builds the crash-report row (never shown: no sharing)', async () => {
    const page = shell.page;
    await page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await openAppSettings(page);
    await page.getByTestId('more-about').click();
    await page.getByTestId('about-diagnostics').click();
    const screen = page.getByTestId('screen-diagnostics');
    await screen.waitFor({ timeout: 5000 });

    await expect.poll(() => screen.getByText(/MetricKit 2026-10-05 Crash: EXC_BAD_ACCESS \(SIGSEGV\)/).count(), { timeout: 5000 }).toBeGreaterThan(0);
    // The crash-report row is still built and counted, but never shown: sharing is off app-wide (owner's rule,
    // 2026-12-09, src/ui/native/no-share.ts hides it and the transport refuses diagnostics.shareReports).
    const share = page.getByTestId('diagnostics-share-crash-reports');
    // The count arrives asynchronously: once it is in the title the row must still be hidden (it used to show itself
    // when the count arrived, until the next DOM hook pass hid it again).
    await expect.poll(() => share.textContent(), { timeout: 5000 }).toBe('Share 5 Crash & Hang Reports');
    expect(await share.getAttribute('hidden')).not.toBeNull();
    expect(await share.isVisible()).toBe(false);
    await page.screenshot({ path: path.join(shots, 'diagnostics.png') });

    // The rows sit right under Copy Full Diagnostics (cleanup 1, 2026-10-15: no floating bar over them).
    expect(await screen.evaluate((el) => el.querySelector('[data-testid="diagnostics-copy"]')?.nextElementSibling?.getAttribute('data-testid'))).toBe('diagnostics-share-crash-reports');
    expect(await share.locator('.row-title.is-tint').count()).toBe(1);
    // Dynamic Type: at the largest size the UI follows (root 1.6 × 17 px, see src/ui/native/type.ts) a row's text
    // scales with v1's and still fits (the row grows instead of clipping). Measured on the visible Voice Speed Test row.
    const row = page.getByTestId('diagnostics-voice-speed');
    await expect.poll(() => row.isVisible(), { timeout: 5000 }).toBe(true);
    const metrics = () => row.locator('.row-title').evaluate((el) => ({ font: parseFloat(getComputedStyle(el).fontSize), clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight }));
    const base = (await metrics()).font;
    await page.addStyleTag({ content: 'html{font-size:27.2px !important}' });
    await expect.poll(async () => (await metrics()).font).toBeCloseTo(base * 1.6, 1);
    expect((await metrics()).clipped).toBe(false);
    await page.screenshot({ path: path.join(shots, 'diagnostics-large-text.png') });

    // Nothing was shared: the export file is only written by diagnostics.shareReports.
    expect(existsSync(path.join(shell.core.localAppDir, 'logs', 'metrickit-export.json'))).toBe(false);

    // Leaving the screen takes the rows with it.
    await screen.getByTestId('nav-back').click();
    await expect.poll(() => row.isVisible(), { timeout: 3000 }).toBe(false);
    expect(shell.pageErrors).toEqual([]);
  });
});
