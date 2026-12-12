/**
 * The ERO player's low-res sharpener lives in its own script (www/ui-ero-player.js, 2026-12-12) so index.html keeps
 * its budget. In the built UI + core (PC shell, personal flavor, demo galleries of tests/crawler/fake-gallery.ts):
 *   - with Sharpen Low-Res Videos off, opening the Watch feed never loads that script;
 *   - with it on, the feed loads it (CSP allows it: it is added by the trusted main script) and its sharpenVideo is
 *     the one the player calls; no page errors.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
let env: CrawlEnv;
const page = () => env.page;
const home = () => page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]');
const settle = (ms = 700) => page().waitForTimeout(ms);
const errors: string[] = [];
const loaded = () => page().evaluate(() => typeof (globalThis as { __tnEroPlayerUi?: { sharpenVideo?: unknown } }).__tnEroPlayerUi?.sharpenVideo === 'function');
const tagged = () => page().locator('script[src="ui-ero-player.js"]').count();

async function openFeed(): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId('section-ero').click();
  await home().getByTestId('ero-home-play').waitFor({ timeout: 15_000 });
  await home().getByTestId('ero-home-play').click();
  await page().locator('.tn-m-frail [data-flike]').first().waitFor({ timeout: 15_000 });
  await settle(2500);
}

describe('ERO player sharpener script (PC shell, demo galleries)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-ero-player');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
    await env.prepare();
    await env.launch();
    await env.reset();
    page().on('pageerror', (e) => errors.push(String(e)));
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

  it('Sharpen off: the Watch feed plays without loading the sharpener script', async () => {
    await env.core.call('media.setPrefs', { upscale: false });
    await openFeed();
    expect(await tagged()).toBe(0);
    expect(await loaded()).toBe(false);
  });

  it('Sharpen on: the Watch feed loads it and the player gets sharpenVideo', async () => {
    await env.core.call('media.setPrefs', { upscale: true });
    // The app reopens on the section last used (ERO): the library is in the page, not on screen.
    await page().reload();
    await page().getByTestId('screen-library').waitFor({ state: 'attached', timeout: 20_000 });
    await settle(1500);
    await openFeed();
    await expect.poll(loaded, { timeout: 10_000 }).toBe(true);
    expect(await tagged()).toBe(1);
    expect(errors).toEqual([]);
  });
});
