/**
 * Save Videos at 60 fps in the built UI + core (PC shell, personal flavor, demo galleries only, no site contacted), on
 * an app build whose core drives the downloader and has the 60 fps members (CrawlEnv coreDownloads + fps60). The
 * native copy maker is answered by this test (env.nativeHook): it holds each copy until the test lets it finish.
 *   - Settings › ERO has the "Save Videos at 60 fps" switch; it sets media.prefs saveAt60 both ways;
 *   - ...and "Upgrade Saved Videos to 60 fps Automatically" (on by default, its summary line), media.prefs autoUpgrade60;
 *   - ERO › Downloads counts only the downloaded videos under 50 fps ("Upgrade 2 videos to 60 fps");
 *   - a tap queues them: the status line says what runs ("Making 60 fps copies: 2 left · making the copy, 40 %"),
 *     one copy at a time;
 *   - each finished copy is measured again: Downloads lists 60 fps (made on the phone), the line empties and the
 *     button goes.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const ONE = 'qa-gallery-one';
let env: CrawlEnv;
const page = () => env.page;

/** The frame rate the fake native measure reads per "id/name". */
const fps = new Map<string, number>();
/** Copies asked for, in order, and how to let the running one finish. */
const converts: string[] = [];
let finish: (() => void) | null = null;

interface Entry {
  id: string;
  files: { name: string; fps?: number; made60?: boolean }[];
}

async function openSection(name: 'ero' | 'settings'): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId(`section-${name}`).click();
}

describe('Save Videos at 60 fps (PC shell, demo galleries, the core runs the line)', () => {
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'shell-www-fps60');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1, coreDownloads: true, fps60: true });
    await env.prepare();
    await env.launch();
    await env.reset();
    await env.relaunch();
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    await page().waitForTimeout(1500);
    // First-launch sheets (what's new and the like) out of the way.
    for (let k = 0; k < 5 && (await page().locator('#overlay-root .sheet-body').count()) > 0; k++) {
      await page().keyboard.press('Escape');
      await page().waitForTimeout(400);
    }
    env.nativeHook = (plugin, method, o) => {
      if (plugin !== 'TachiNative') return undefined;
      const key = `${String(o.id)}/${String(o.name)}`;
      if (method === 'videoInfo') return Promise.resolve({ width: 1920, height: 1080, duration: 20, fps: fps.get(key) ?? 30 });
      if (method === 'fps60Caps') return Promise.resolve({ supported: true });
      if (method === 'remoteVideoInfo') return Promise.resolve({ width: 1920, height: 1080, fps: 30 }); // no 60 fps copy at the site
      if (method === 'fps60Progress') return Promise.resolve(converts.length ? { id: converts.at(-1)?.split('/')[0], name: converts.at(-1)?.split('/')[1], done: 0.4 } : {});
      if (method === 'fps60Convert') {
        converts.push(key);
        return new Promise((resolve) => {
          finish = () => {
            fps.set(key, 60);
            resolve({ ok: true, fps: 60, width: 1920, height: 1080, bytes: 300_000, seconds: 3 });
          };
        });
      }
      return undefined;
    };
    // The setting off first, so the test's own downloads get no job by themselves (the button queues them).
    await env.core.call('media.setPrefs', { saveAt60: false });
    for (const [pid, rate] of [['p1', 30], ['p3', 25], ['p5', 60]] as const) {
      const id = `${ONE}_${pid}`;
      await env.core.call('media.downloadAdd', { sourceId: ONE, id, post: { id: pid, title: `Clip ${pid}`, hasVideo: true }, files: [{ name: 'v01.mp4', kind: 'video', bytes: 250_000 }] });
      fps.set(`${id}/v01.mp4`, rate);
      await env.core.call('media.downloadUpdate', { id, name: 'v01.mp4', width: 1920, height: 1080, fps: rate });
    }
  });
  afterAll(async () => {
    await env?.close();
  });

  it('Settings › ERO: the switch sets media.prefs saveAt60 both ways', async () => {
    await openSection('settings');
    await page().getByTestId('settings-ero').click();
    const ero = page().getByTestId('screen-settings-ero').last();
    const row = ero.getByTestId('ero-save60').first();
    await row.waitFor({ timeout: 8000 });
    expect((await row.textContent()) ?? '').toContain('Save Videos at 60 fps');
    const box = row.locator('input[data-save60]');
    await expect.poll(() => box.isChecked(), { timeout: 5000 }).toBe(false);
    expect(await box.isDisabled()).toBe(false);
    await row.click();
    await expect.poll(async () => (await env.core.call<{ saveAt60: boolean }>('media.prefs')).saveAt60, { timeout: 5000 }).toBe(true);
    await row.click();
    await expect.poll(async () => (await env.core.call<{ saveAt60: boolean }>('media.prefs')).saveAt60, { timeout: 5000 }).toBe(false);
    // Upgrade Saved Videos to 60 fps Automatically: shown (the core runs it), on by default, its quiet summary, both ways.
    const auto = ero.getByTestId('ero-auto60').first();
    await auto.waitFor({ state: 'visible', timeout: 8000 });
    expect((await auto.textContent()) ?? '').toContain('Upgrade Saved Videos to 60 fps Automatically');
    expect((await auto.locator('[data-auto60-note]').textContent()) ?? '').toBe('Rechecks slower saved videos on Wi-Fi while the app is open and swaps in the site’s 60 fps copy');
    const autoBox = auto.locator('input[data-auto60]');
    await expect.poll(() => autoBox.isChecked(), { timeout: 5000 }).toBe(true);
    await auto.click();
    await expect.poll(async () => (await env.core.call<{ autoUpgrade60: boolean }>('media.prefs')).autoUpgrade60, { timeout: 5000 }).toBe(false);
    await expect.poll(async () => (await env.core.call<{ auto?: { on: boolean } }>('media.fps60Status')).auto?.on, { timeout: 5000 }).toBe(false);
    await auto.click();
    await expect.poll(async () => (await env.core.call<{ autoUpgrade60: boolean }>('media.prefs')).autoUpgrade60, { timeout: 5000 }).toBe(true);
    await page().screenshot({ path: path.join(root, '.cache', 'shell-fps60-settings.png') });
    await page().locator('.nav-root > .layer').last().getByTestId('nav-back').click().catch(() => undefined);
  }, 60_000);

  it('Downloads: Upgrade counts only the videos under 50 fps, runs one copy at a time, then reads 60', async () => {
    await openSection('ero');
    await page().getByTestId('ero-tab-downloads').click();
    const pane = page().locator('.section-pane.is-active');
    const btn = pane.getByTestId('dl-upgrade60');
    await btn.waitFor({ timeout: 10_000 });
    expect((await btn.textContent())?.trim()).toBe('Upgrade 2 videos to 60 fps');
    await btn.click();
    const line = pane.locator('[data-f60-line]');
    await expect.poll(async () => (await line.textContent().catch(() => '')) ?? '', { timeout: 10_000 }).toMatch(/^Making 60 fps copies: 2 left · making the copy, 40 %$/);
    expect(await pane.getByTestId('dl-upgrade60').count()).toBe(0); // all in line
    await page().screenshot({ path: path.join(root, '.cache', 'shell-fps60-downloads.png') });
    // One at a time: the second waits for the first.
    expect(converts).toHaveLength(1);
    finish?.();
    await expect.poll(() => converts.length, { timeout: 10_000 }).toBe(2);
    await expect.poll(async () => (await line.textContent().catch(() => '')) ?? '', { timeout: 10_000 }).toContain('1 left');
    finish?.();
    await expect.poll(() => line.count(), { timeout: 10_000 }).toBe(0);
    const list = await env.core.call<Entry[]>('media.downloads');
    for (const pid of ['p1', 'p3']) expect(list.find((x) => x.id === `${ONE}_${pid}`)?.files[0]).toMatchObject({ fps: 60, made60: true });
    expect(list.find((x) => x.id === `${ONE}_p5`)?.files[0]?.made60).toBeUndefined();
    expect(converts.sort()).toEqual([`${ONE}_p1/v01.mp4`, `${ONE}_p3/v01.mp4`]);
    expect(await pane.getByTestId('dl-upgrade60').count()).toBe(0);
    expect(await env.core.call('media.fps60Status')).toMatchObject({ waiting: 0, done: 2, failed: 0 });
  }, 60_000);
});
