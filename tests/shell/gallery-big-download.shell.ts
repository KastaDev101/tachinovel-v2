/**
 * A long 1440p video in ERO › Saved downloads (owner 2026-12-11: a 16-min 1440p post in Saved would not download).
 * Proven in the built UI + core (PC shell, personal flavor, demo galleries only, no site contacted) with the native
 * downloader answered by this test (env.nativeHook):
 *   - a 1.6 GB file: progress events while it arrives, then a silent "checking" phase (GalleryNormalize's rewrite or
 *     a separate-sound join) much longer than the watchdog: the post is NOT cancelled (it used to be, and after 3 tries
 *     the folder was deleted), it lands in Downloads and its tile gets the gold downloaded mark;
 *   - a stream neither downloader could save: the toast shows the native reason naming the step (never silent), and
 *     nothing is listed or marked;
 *   - that failure is kept (owner 2026-12-12: the toast "already went away"): a tap on the toast opens ERO › Download
 *     Problems with the native detail, ERO › Downloads lists the post under Couldn't Download (Retry, Details,
 *     Remove), and Settings › ERO counts it.
 * The watchdog is shortened to 2 s for the test (localStorage tachinovel.v2.dlWatchdogMs; the app's is 60 s).
 *
 * Run twice: the page running the queue (app builds before screen-off downloads), and the core running it
 * (CrawlEnv coreDownloads: `__native.transfers`; the page only shows the line, toasts and Download Problems arrive
 * through the core's events). The core keeps the app's 60 s watchdog, so there the checking phase is simply never cut.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const ONE = 'qa-gallery-one';
let env: CrawlEnv;
const page = () => env.page;
const top = () => page().locator('[data-testid="media-saved"]').last();
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const BIG = 1_600_000_000;
const REFUSED =
  "The app's own downloader couldn't save it: every version uses VP9, which this iPhone can't save. Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused).";

/** GalleryDownloadSkip.detail as builds after 432 send it (both routes' steps and AVFoundation's error). */
const DETAIL = { route: 'Apple downloader', step: 'export', 'mp4.errorDomain': 'AVFoundationErrorDomain', 'mp4.errorCode': '-11838', 'inApp.step': 'check copy', 'inApp.kind': 'hls-ts', file: 'v01.mp4' };

/** What the fake native downloader is doing per download id. */
const phase = new Map<string, 'arriving' | 'checking' | 'done'>();
const cancels: string[] = [];

async function openSaved(): Promise<void> {
  if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
  await page().getByTestId('section-ero').click();
  await page().locator('[data-testid="ero-tab-saved"]').click();
  await top().locator('.tn-m-tile[data-x="p2"]').waitFor({ timeout: 15_000 });
  await page().waitForTimeout(800);
}
// Saved's tiles keep the post id in data-x.
const tdl = (postId: string) => top().locator(`.tn-m-tile[data-x="${postId}"] [data-tdl]`);
const toastWith = (text: string) => page().locator('.toast-text').filter({ hasText: text });

describe.each([{ runner: 'page', core: false }, { runner: 'core', core: true }])('a long 1440p video in Saved downloads (PC shell, demo galleries, $runner runs the queue)', ({ core }) => {
  beforeAll(async () => {
    phase.clear();
    cancels.length = 0;
    const www = path.join(root, '.cache', 'shell-www-big-download');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1, coreDownloads: core });
    await env.prepare();
    await env.launch();
    await env.reset();
    // Two video posts in Saved (p2: a long 1440p one; p4: the one whose stream can't be saved).
    for (const id of ['p4', 'p2']) await env.core.call('media.save', { sourceId: ONE, post: { id, title: `Saved ${id}`, hasVideo: true, height: 1440, durationSec: 960 }, on: true });
    await page().evaluate(() => localStorage.setItem('tachinovel.v2.dlWatchdogMs', '2000'));
    await env.relaunch();
    await page().getByTestId('screen-library').waitFor({ timeout: 20_000 });
    await page().waitForTimeout(1500);
    for (let k = 0; k < 5 && (await page().locator('#overlay-root .sheet-body').count()) > 0; k++) {
      await page().keyboard.press('Escape');
      await page().waitForTimeout(400);
    }
    env.nativeHook = (plugin, method, o) => {
      if (plugin !== 'TachiNative') return undefined;
      const id = typeof o.id === 'string' ? o.id : '';
      if (method === 'cancelDownload') {
        cancels.push(id);
        return Promise.resolve({});
      }
      if (method === 'downloadStatus') {
        const p = phase.get(id);
        const active = p === 'arriving' || p === 'checking';
        return Promise.resolve({ active, done: p === 'checking' || p === 'done' ? 1 : 0, total: 1, fraction: p === 'arriving' ? 0.5 : p ? 1 : 0, files: [] });
      }
      if (method !== 'downloadFiles') return undefined;
      const dir = `/qa/Library/Application Support/GalleryDownloads/${id}`;
      if (id.endsWith('p4')) {
        // GalleryDownloader.skipOrFail: the video is left out with both downloaders' reasons.
        return Promise.resolve({ dir, files: [], skipped: [{ name: 'v01.mp4', message: REFUSED, code: 'UNSUPPORTED', detail: DETAIL }] });
      }
      return (async () => {
        phase.set(id, 'arriving');
        for (let k = 1; k <= 10; k++) {
          await sleep(150);
          env.emitPluginEvent('TachiNative', 'galleryDownloadProgress', { id, done: k === 10 ? 1 : 0, total: 1, fraction: k / 10, bytes: (BIG / 10) * k });
        }
        // Every byte saved; the format check / rewrite runs with no progress events for 3.5 watchdog periods.
        phase.set(id, 'checking');
        await sleep(7000);
        phase.set(id, 'done');
        return { dir, files: [{ name: 'v01.mp4', path: `${dir}/v01.mp4`, bytes: BIG }] };
      })();
    };
  }, 180_000);

  afterAll(async () => {
    if (env) env.nativeHook = undefined;
    await env?.close();
  });

  it('Saved video tiles at 393x852: "1440p" + length, no pill overlapping another or the bookmark/download marks', async () => {
    await openSaved();
    await page().setViewportSize({ width: 393, height: 852 });
    await page().waitForTimeout(1200);
    const info = await top().locator('.tn-m-tile[data-x]').evaluateAll((els) =>
      els.map((e) => {
        const boxes = [...e.querySelectorAll<HTMLElement>('.tn-m-badge, .tn-m-meta, .tn-m-tsave, .tn-m-tdl')]
          .filter((x) => getComputedStyle(x).display !== 'none' && x.getBoundingClientRect().width > 0)
          .map((x) => x.getBoundingClientRect());
        const t = e.getBoundingClientRect();
        let clash = false;
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i] as DOMRect;
          const b = boxes[j] as DOMRect;
          if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) clash = true;
        }
        return { id: (e as HTMLElement).dataset.x, meta: e.querySelector('.tn-m-meta')?.textContent ?? '', clash, out: boxes.some((b) => b.left < t.left - 0.5 || b.right > t.right + 0.5), w: Math.round(t.width) };
      }),
    );
    const vids = info.filter((x) => x.id === 'p2' || x.id === 'p4');
    expect(vids.map((x) => x.meta)).toEqual(['1440p16:00', '1440p16:00']);
    expect(info.filter((x) => x.clash || x.out)).toEqual([]);
    expect(vids[0]?.w).toBeLessThan(190);
    await page().screenshot({ path: path.join(root, '.cache', 'shell-big-download-saved-393.png') });
    await page().setViewportSize({ width: 402, height: 874 });
    await page().waitForTimeout(600);
  }, 30_000);

  it('a 1.6 GB file with a long silent checking phase is kept: listed in Downloads, gold mark on its tile, never cancelled', async () => {
    await openSaved();
    await tdl('p2').click();
    await expect.poll(() => phase.get(`${ONE}_p2`), { timeout: 10_000 }).toBe('checking');
    await expect.poll(async () => (await env.core.call<{ id: string }[]>('media.downloads')).some((x) => x.id === `${ONE}_p2`), { timeout: 20_000, interval: 500 }).toBe(true);
    expect(cancels).toEqual([]);
    const listed = (await env.core.call<{ id: string; files: { name: string; bytes: number }[] }[]>('media.downloads')).find((x) => x.id === `${ONE}_p2`);
    expect(listed?.files).toEqual([{ name: 'v01.mp4', bytes: BIG, kind: 'video' }]);
    await expect.poll(async () => (await tdl('p2').getAttribute('class')) ?? '', { timeout: 5000 }).toMatch(/\bon\b/);
    await expect.poll(async () => toastWith('Downloaded').count(), { timeout: 5000 }).toBeGreaterThan(0);
    // Who downloaded it: the core alone (the page made no downloader call), or the page alone.
    const pageCalls = env.pluginCalls.filter((c) => c.method === 'downloadFiles').length;
    const coreCalls = env.coreTransferCalls.filter((c) => c.method === 'downloadFiles').length;
    expect(core ? [pageCalls, coreCalls > 0] : [pageCalls > 0, coreCalls]).toEqual(core ? [0, true] : [true, 0]);
  }, 60_000);

  it('a stream neither downloader can save: the toast names the step and reason, nothing is listed or marked', async () => {
    await tdl('p4').click();
    await expect.poll(async () => toastWith("couldn't be copied to a file").count(), { timeout: 15_000 }).toBeGreaterThan(0);
    expect((await env.core.call<{ id: string }[]>('media.downloads')).some((x) => x.id === `${ONE}_p4`)).toBe(false);
    expect((await tdl('p4').getAttribute('class')) ?? '').not.toMatch(/\bon\b/);
  }, 30_000);

  it('that failure is kept: the toast opens Download Problems with the detail, Downloads lists it with Retry, Settings counts it', async () => {
    // The toast is still up (10 s, not 2.6 s) and a tap on it opens the details.
    await toastWith("couldn't be copied to a file").first().click();
    const probs = page().locator('[data-testid="media-dlprob"]').last();
    await probs.waitFor({ timeout: 5000 });
    const row = probs.locator('[data-prob]').first();
    await expect.poll(async () => (await row.textContent()) ?? '', { timeout: 5000 }).toContain('mp4.errorDomain: AVFoundationErrorDomain');
    const text = (await row.textContent()) ?? '';
    for (const want of ['Left out', 'qa-gallery-one', 'UNSUPPORTED', "couldn't be copied to a file", 'inApp.step: check copy', 'Copy Details', 'Retry']) expect(text, want).toContain(want);
    expect(await probs.locator('[data-pcopyall]').count()).toBe(1);
    await page().screenshot({ path: path.join(root, '.cache', 'shell-download-problems-panel.png') });
    await probs.locator('[data-act="close"]').click();
    await probs.waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined);
    // ERO › Downloads: Couldn't Download, with Retry / Details / Remove.
    await page().getByTestId('ero-tab-downloads').click();
    const failed = page().locator('.section-pane.is-active [data-testid="dl-failed"]');
    await failed.waitFor({ timeout: 8000 });
    expect((await failed.textContent()) ?? '').toContain('Saved p4');
    for (const b of ['[data-dl-retry]', '[data-dl-why]', '[data-dl-dismiss]']) expect(await failed.locator(b).count(), b).toBe(1);
    await page().screenshot({ path: path.join(root, '.cache', 'shell-download-problems-downloads.png') });
    // Settings › ERO › Download Problems shows the count of kept records.
    if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
    await page().getByTestId('section-settings').click();
    await page().getByTestId('settings-ero').click();
    const ero = page().getByTestId('screen-settings-ero').last();
    await ero.getByTestId('ero-dlprob').first().waitFor({ timeout: 5000 });
    expect(Number((await ero.locator('[data-dlprob-count]').first().textContent()) ?? '0')).toBeGreaterThan(0);
    await page().screenshot({ path: path.join(root, '.cache', 'shell-download-problems.png') });
    // Remove takes it off Downloads (it stays in Download Problems).
    await page().locator('.nav-root > .layer').last().getByTestId('nav-back').click().catch(() => undefined);
    if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
    await page().getByTestId('section-ero').click();
    await page().getByTestId('ero-tab-downloads').click();
    await failed.locator('[data-dl-dismiss]').click();
    await expect.poll(() => failed.count(), { timeout: 5000 }).toBe(0);
  }, 60_000);
});
