/**
 * Build 437's simulator smoke test failed: every launch stayed on the launch screen and the relaunch after the
 * WebContent process was killed never painted (ci/ios-sim-smoke.sh "6b"). Cause (CI logs): Narration.voiceSettings,
 * asked at launch, read iOS's voice list on the main thread, and the system voice service didn't answer, so the main
 * thread waited forever (fixed natively: AppleVoiceList in VoiceSettings.swift). This is the page's half of the
 * guarantee, in the built UI + core (PC shell, personal flavor): with the voice calls never answered, a launch and a
 * reload after the content process was killed still paint (library, then the last screen), hide the launch screen and
 * log the "boot: library visible" line the smoke test waits for.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { NO_REPLY, type PcShell, startPcShell } from '../helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let shell: PcShell;
const tid = (id: string): string => `[data-testid="${id}"]`;
const count = (pluginId: string, methodName: string): number =>
  shell.pluginCalls.filter((c) => c.pluginId === pluginId && c.methodName === methodName).length;
const logged = (text: string): number => shell.core.logs.filter((l) => l.line.includes(text)).length;
/** The voice calls the page makes at launch, never answered (a stuck system voice service). */
const STALLED = ['Narration.voiceSettings', 'Narration.voices', 'Narration.state'];

describe('launch with native voice calls that never answer (PC shell, personal)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-boot-stall');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    shell = await startPcShell({ wwwDir: www, core: { routes: {}, answers: [] }, initStorage: { 'tachinovel.v2.readerTips': '1' } });
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = shell.page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    for (const m of STALLED) shell.pluginReplies.set(m, () => NO_REPLY);
  });

  afterAll(async () => {
    await shell?.close();
  });

  it('a launch paints the library, hides the launch screen and logs the boot line', async () => {
    const asked = count('Narration', 'voiceSettings');
    const hides = count('SplashScreen', 'hide');
    const boots = logged('boot: library visible');
    const t0 = Date.now();
    await shell.page.reload();
    await shell.page.getByTestId('screen-library').waitFor({ timeout: 10_000 });
    // The page really asked (and is still waiting): the stall is in the launch path, not skipped.
    await expect.poll(() => count('Narration', 'voiceSettings'), { timeout: 10_000 }).toBeGreaterThan(asked);
    await expect.poll(() => count('SplashScreen', 'hide'), { timeout: 5_000 }).toBeGreaterThan(hides);
    await expect.poll(() => logged('boot: library visible'), { timeout: 10_000 }).toBeGreaterThan(boots);
    expect(Date.now() - t0).toBeLessThan(10_000);
    expect(shell.pageErrors).toEqual([]);
  });

  it('like the smoke run: Web Novels › More comes back after the content process was killed', async () => {
    await shell.page.locator(tid('tab-more')).click();
    await shell.page.waitForTimeout(600); // the screen and the section are saved a moment after they change
    const recovered = logged('recovery: the web view was restarted');
    const hides = count('SplashScreen', 'hide');
    const boots = logged('boot: library visible');
    shell.pluginReplies.set('TachiNative.consumeRecovery', () => ({ terminations: 1 }));
    await shell.page.reload();
    await expect.poll(() => logged('recovery: the web view was restarted'), { timeout: 15_000 }).toBe(recovered + 1);
    await expect.poll(() => shell.page.locator('.section-pane.is-active').getAttribute('data-section')).toBe('novels');
    await expect.poll(() => shell.page.locator(tid('tab-more')).getAttribute('aria-selected')).toBe('true');
    await shell.page.locator('.section-pane.is-active [data-testid="screen-more"]').first().waitFor({ state: 'visible', timeout: 10_000 });
    await expect.poll(() => count('SplashScreen', 'hide'), { timeout: 5_000 }).toBeGreaterThan(hides);
    await expect.poll(() => logged('boot: library visible'), { timeout: 10_000 }).toBeGreaterThan(boots);
    shell.pluginReplies.set('TachiNative.consumeRecovery', () => ({ terminations: 0 }));
    expect(shell.pageErrors).toEqual([]);
  });
});
