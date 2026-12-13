/**
 * Highest quality + honest badges in the built UI (owner 2026-12-12: "sometimes this 1440p doesn't actually feel like
 * 1440p"). PC shell, personal flavor, 393×852 portrait; one made-up gallery ("Quality Test", https://qq-quality.test)
 * served from local fixtures only (tests/fixtures/media/hls/variants): no site is ever contacted.
 *   - a streamed post (4 versions, 360p…1440p) starts on its top version's own playlist in the post page player and in
 *     the Watch feed (the src the page sets first); desktop WebKit can't play HLS at all, so the same run also proves
 *     the fallback: the player then gets the full stream back (its own pick), and the long-press info line says so;
 *   - Settings › ERO › Video Quality › Automatic: the players get the full stream straight away (the core keeps it);
 *   - an MP4 the site lists as 1080p decodes 640×360: the core keeps 360p, every badge follows (lists, Recent, ERO
 *     Home after a fresh start). Desktop WebKit can't load these files in the shell (see decodedAs): the element
 *     reports the files' ffprobe'd size; everything after the decode is the app's own;
 *   - a "1440p" MP4 blown up from 360p at 165 kb/s: the badge says "~360p" (the bits-per-pixel check), and the info
 *     line names it.
 * Set ERO_QUALITY_SHOTS=<dir> for screenshots.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NativeHttpRequest } from '../../src/core/native-api.ts';
import { MEDIA_FORMAT } from '../../src/core/media/contract.ts';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv } from '../crawler/env.ts';
import type { Route } from '../helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const www = path.join(root, '.cache', 'shell-www-ero-quality');
const FIX = path.join(root, 'tests', 'fixtures', 'media', 'hls', 'variants');
const shots = process.env.ERO_QUALITY_SHOTS;
const HOST = 'https://qq-quality.test';
const SID = 'qa-quality';
const TOP = `${HOST}/hls/r1440/index.m3u8`;
const MASTER = `${HOST}/hls/master.m3u8`;

const ADAPTER = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const S = '${HOST}';
  const posts = [
    { id: 'hls', title: 'Quality Ladder', hasVideo: true, height: 1440, durationSec: 2, date: '2026-12-12' },
    { id: 'mp4', title: 'Quality Plain', hasVideo: true, height: 1080, durationSec: 2, date: '2026-12-12' },
    { id: 'soft', title: 'Quality Soft', hasVideo: true, height: 1440, durationSec: 2, date: '2026-12-12' },
  ];
  return { id: '${SID}', name: 'Quality Test', site: S, version: '1.0.0', kinds: ['person'],
    async latest() { return { items: posts, hasNext: false }; },
    async search() { return { items: posts, hasNext: false }; },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts() { return { items: posts, hasNext: false }; },
    async post(id) { return { ...posts.find((p) => p.id === id), photos: [], videos: [{ ref: id }], groups: [], url: S + '/post/' + id }; },
    async resolveVideo(ref) { return ref === 'hls' ? { url: S + '/hls/master.m3u8', type: 'hls' } : { url: S + '/' + ref + '.mp4', type: 'mp4' }; },
  }; } };`;

/** The fixture file behind a test-host path (or null). */
function fileOf(pathname: string): { bytes: Buffer; type: string } | null {
  const hls = /^\/hls\/(master\.m3u8|r(?:360|720|1080|1440)\/(?:index\.m3u8|s\d\.m2ts))$/.exec(pathname);
  if (hls?.[1]) {
    const p = path.join(FIX, 'ladder4', ...hls[1].split('/'));
    return { bytes: readFileSync(p), type: p.endsWith('.m2ts') ? 'video/mp2t' : 'application/vnd.apple.mpegurl' };
  }
  if (pathname === '/mp4.mp4') return { bytes: readFileSync(path.join(FIX, 'plain-360.mp4')), type: 'video/mp4' };
  if (pathname === '/soft.mp4') return { bytes: readFileSync(path.join(FIX, 'upscaled-1440.mp4')), type: 'video/mp4' };
  return null;
}

/** A response with byte ranges (what a real CDN answers; the core reads a file's size from one 2-byte range). */
function answer(pathname: string, range: string | undefined): { status: number; bytes: Buffer; headers: Record<string, string> } | null {
  const f = fileOf(pathname);
  if (!f) return null;
  const m = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
  if (!m) return { status: 200, bytes: f.bytes, headers: { 'content-type': f.type, 'accept-ranges': 'bytes', 'content-length': String(f.bytes.length) } };
  const start = Number(m[1]);
  const end = Math.min(f.bytes.length - 1, m[2] ? Number(m[2]) : f.bytes.length - 1);
  const part = f.bytes.subarray(start, end + 1);
  return { status: 206, bytes: part, headers: { 'content-type': f.type, 'accept-ranges': 'bytes', 'content-range': `bytes ${start}-${end}/${f.bytes.length}`, 'content-length': String(part.length) } };
}

let env: CrawlEnv;
const page = () => env.page;
const top = () => page().locator('.tn-v.is-open').last();
const settle = (ms = 700) => page().waitForTimeout(ms);
const shot = async (n: string): Promise<void> => {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await settle(300);
  await page().screenshot({ path: path.join(shots, `${n}.png`) });
};

/**
 * Desktop WebKit can't load these MP4s in the shell (measured: Playwright's WebKit never routes a <video>'s own
 * requests through page.route, a blob: copy fails with error 4 too, and the page's CSP rightly refuses http:). From
 * 127.0.0.1 over http the same files decode at 640×360 and 2560×1440 (= ffprobe). So when the app sets one of these
 * addresses, the element reports that decoded size and length (set in the src setter above); everything after the
 * decode is the app's own: the player's watch, media.measured, the core reading the file's size with one 2-byte range
 * through its HTTP, the truth store and every badge.
 */
async function decodedAs(): Promise<void> {
  await page().evaluate((m) => void ((window as unknown as { __decoded?: unknown }).__decoded = m), {
    [`${HOST}/mp4.mp4`]: [640, 360, 2],
    [`${HOST}/soft.mp4`]: [2560, 1440, 2],
  });
}

/** Every src the page gave a <video>, in order (instrumented below). */
const srcs = (): Promise<string[]> => page().evaluate(() => [...((window as unknown as { __vsrc?: string[] }).__vsrc ?? [])]);
const clearSrcs = (): Promise<void> => page().evaluate(() => void ((window as unknown as { __vsrc?: string[] }).__vsrc = []));
const historyOf = async (id: string): Promise<{ height?: number; soft?: number } | undefined> =>
  (await env.core.call<{ sourceId: string; post: { id: string; height?: number; soft?: number } }[]>('media.history')).find((h) => h.sourceId === SID && h.post.id === id)?.post;

async function closeAll(): Promise<void> {
  await page().locator('.tn-m-feedv.is-open [data-fclose]').click({ timeout: 800 }).catch(() => undefined);
  for (let k = 0; k < 4 && (await page().locator('.tn-v.is-open').count()) > 0; k++) {
    await top().locator('.hd [data-act="close"]').first().click({ timeout: 1500 }).catch(() => undefined);
    await settle(600);
  }
}

/** A fresh page (the core keeps what it learned), back on ERO Home. */
async function reloadToEroHome(): Promise<void> {
  await page().reload({ waitUntil: 'domcontentloaded' });
  await settle(1500);
  if (!(await page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]').count())) {
    if (await page().locator('.sb-sections.is-off').count()) await page().getByTestId('section-switcher').click();
    await page().getByTestId('section-ero').click();
  }
  await page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]').waitFor({ timeout: 20_000 });
  for (let k = 0; k < 4 && (await page().locator('#overlay-root > *').count()) > 0; k++) {
    await page().keyboard.press('Escape');
    await settle(400);
  }
  await page().getByTestId('ero-tab-home').click();
  await settle(800);
}

/** ERO › Recent › the post titled `title`: its post page, video playing (or failing over). */
async function openFromRecent(title: string): Promise<void> {
  await closeAll();
  await page().getByTestId('ero-tab-home').click();
  await settle(400);
  await page().getByTestId('ero-tab-recent').click();
  await settle(1200);
  const row = page().locator('.tn-ero-pane.is-active [data-hidx]').filter({ hasText: title }).first();
  await row.waitFor({ timeout: 10_000 });
  await row.click();
  await top().locator('[data-player] > video').last().waitFor({ state: 'attached', timeout: 15_000 });
}

/** A long press (0.7 s, still) in the middle of `sel`; resolves with the info line shown. */
async function longPress(sel: string): Promise<string> {
  const box = await page().locator(sel).last().boundingBox();
  if (!box) throw new Error(`no ${sel}`);
  await page().mouse.move(box.x + box.width / 2, box.y + box.height * 0.4);
  await page().mouse.down();
  await settle(750);
  await page().mouse.up();
  const info = page().locator(`${sel} [data-qinfo]`).last();
  await info.waitFor({ state: 'attached', timeout: 3000 });
  return (await info.textContent()) ?? '';
}

describe('ERO video quality (PC shell, local fixtures only)', () => {
  beforeAll(async () => {
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1, device: { viewport: { width: 393, height: 852 }, safe: { top: 59, bottom: 34, left: 0, right: 0 } }, startSection: 'ero' });
    await env.prepare();
    await env.launch();
    // Every src given to a <video> (the property and the attribute), in order.
    await page().addInitScript(() => {
      const w = window as unknown as { __vsrc: string[]; __decoded?: Record<string, [number, number, number]> };
      w.__vsrc = [];
      const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      const desc: { get?: (this: HTMLMediaElement) => string; set?: (this: HTMLMediaElement, v: string) => void } | undefined = d;
      const get = desc?.get;
      const set = desc?.set;
      if (get && set) {
        Object.defineProperty(HTMLMediaElement.prototype, 'src', {
          configurable: true,
          get(this: HTMLMediaElement) {
            return get.call(this);
          },
          set(this: HTMLMediaElement, v: string) {
            if (this instanceof HTMLVideoElement) w.__vsrc.push(String(v));
            const dec = w.__decoded?.[String(v)];
            if (!dec) return set.call(this, v);
            // The test host's MP4 (see decodedAs): the element reports the file's own size and length.
            const [vw, vh, dur] = dec;
            Object.defineProperty(this, 'videoWidth', { configurable: true, get: () => vw });
            Object.defineProperty(this, 'videoHeight', { configurable: true, get: () => vh });
            Object.defineProperty(this, 'duration', { configurable: true, get: () => dur });
            setTimeout(() => this.dispatchEvent(new Event('loadedmetadata')), 50);
          },
        });
      }
    });
    // The test host for the page's <video> (a later route wins over the shell's "block everything else").
    await page().route(new RegExp(`^${HOST.replace(/\./g, '\\.')}/`), async (r) => {
      const u = new URL(r.request().url());
      const a = answer(u.pathname, (await r.request().allHeaders()).range);
      if (!a) return r.fulfill({ status: 404, body: 'not found' });
      return r.fulfill({ status: a.status, body: a.bytes, headers: a.headers });
    });
    await env.reset();
    // ... and for the core's requests (lists go through the adapter; the stream's versions; the 2-byte range).
    const base = env.web.route.bind(env.web);
    env.web.route = (req: NativeHttpRequest): Route => {
      if (!req.url.startsWith(`${HOST}/`)) return base(req);
      const u = new URL(req.url);
      const range = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === 'range')?.[1];
      const a = answer(u.pathname, range);
      if (!a) return { status: 404, body: 'not found' };
      return { status: a.status, headers: a.headers, ...(a.headers['content-type']?.includes('mpegurl') ? { body: a.bytes.toString('utf8') } : { bytes: new Uint8Array(a.bytes) }) };
    };
    await env.core.call('media.add', { code: ADAPTER });
    await env.core.call('media.markSeen', { sourceId: SID });
    // Opened once each, so they are in ERO › Recent (oldest first: the ladder ends up on top).
    for (const id of ['soft', 'mp4', 'hls']) await env.core.call('media.post', { sourceId: SID, postId: id });
    await page().reload({ waitUntil: 'domcontentloaded' });
    await page().locator('.tn-ero-pane.is-active [data-testid="screen-ero"]').waitFor({ timeout: 20_000 });
    for (let k = 0; k < 6; k++) {
      await settle(500);
      if ((await page().locator('#overlay-root > *').count()) === 0) break;
      await page().keyboard.press('Escape');
    }
  }, 240_000);

  afterAll(async () => {
    await env?.close();
  });

  it('the core reads the stream’s 4 versions (local fixture, time-limited)', async () => {
    const s = await env.core.call<{ url: string; variants?: { url: string; height?: number }[] }>('media.video', { sourceId: SID, ref: 'hls' });
    expect(s.url).toBe(MASTER);
    expect(s.variants?.map((v) => v.height)).toEqual([360, 720, 1080, 1440]);
    expect(s.variants?.at(-1)?.url).toBe(TOP);
  });

  it('post page: the player starts on the top version; when it can’t play it, the full stream (the player’s own pick)', async () => {
    await clearSrcs();
    await openFromRecent('Quality Ladder');
    // Desktop WebKit can't play HLS: the top version errors, the watch hands the full stream back.
    await expect.poll(srcs, { timeout: 10_000 }).toContain(MASTER);
    const all = await srcs();
    expect(all[0], `srcs ${all.join(' , ')}`).toBe(TOP);
    expect(all.indexOf(TOP)).toBeLessThan(all.indexOf(MASTER));
    await shot('post-ladder');
    const info = await longPress('.tn-v.is-open [data-player]');
    console.log('[post ladder] info:', info);
    expect(info).toMatch(/automatic/);
    expect(info).toMatch(/top 2560×1440/);
    expect(info).toMatch(/fell back:/);
    await shot('post-ladder-info');
  });

  it('Watch feed: a streamed reel starts on its top version too', async () => {
    await closeAll();
    await page().getByTestId('ero-tab-home').click();
    await settle(800);
    await clearSrcs();
    const tile = page().locator(`.tn-ero-pane.is-active .tn-eh-tile[data-skey="${SID}|hls"]`).first();
    await tile.scrollIntoViewIfNeeded({ timeout: 15_000 });
    await tile.click();
    await page().locator('.tn-m-feedv.is-open [data-slide] > video').first().waitFor({ state: 'attached', timeout: 15_000 });
    await expect.poll(async () => (await srcs()).includes(TOP), { timeout: 10_000 }).toBe(true);
    const all = await srcs();
    // The reel's first src is the top version (a warm-up of a neighbour may come before it, never the master).
    expect(all.indexOf(TOP), `srcs ${all.join(' , ')}`).toBeGreaterThanOrEqual(0);
    const firstOfReel = all.find((x) => x.startsWith(`${HOST}/hls/`));
    expect(firstOfReel).toBe(TOP);
    await shot('feed-ladder');
    await page().locator('.tn-m-feedv.is-open [data-fclose]').click();
    await settle(800);
  });

  it('an MP4 listed as 1080p that decodes 640×360: 360p in the core, its lists and Recent (core truth)', async () => {
    await decodedAs();
    await openFromRecent('Quality Plain');
    await expect
      .poll(() => page().evaluate(() => [...document.querySelectorAll<HTMLVideoElement>('.tn-v.is-open [data-player] > video')].at(-1)?.videoWidth ?? 0), { timeout: 15_000 })
      .toBe(640);
    await expect.poll(async () => (await historyOf('mp4'))?.height, { timeout: 8000 }).toBe(360);
    expect((await historyOf('mp4'))?.soft).toBeUndefined();
    const info = await longPress('.tn-v.is-open [data-player]');
    console.log('[post plain] info:', info);
    expect(info).toMatch(/^Playing 640×360 · single file \(MP4\)/);
    expect(info).toMatch(/site said 1080p/);
    // The core's lists, Recent and Search All carry it (core truth), and ERO Home's tile after a fresh start.
    const list = await env.core.call<{ items: { id: string; height?: number }[] }>('media.latest', { sourceId: SID, page: 1 });
    expect(list.items.find((x) => x.id === 'mp4')?.height).toBe(360);
  });

  it('a "1440p" blown up from 360p at 165 kb/s: the badge says ~360p', async () => {
    await decodedAs();
    await openFromRecent('Quality Soft');
    await expect
      .poll(() => page().evaluate(() => [...document.querySelectorAll<HTMLVideoElement>('.tn-v.is-open [data-player] > video')].at(-1)?.videoHeight ?? 0), { timeout: 15_000 })
      .toBe(1440);
    await expect.poll(async () => (await historyOf('soft'))?.soft ?? 0, { timeout: 8000 }).toBeGreaterThan(0);
    const p = await historyOf('soft');
    expect(p?.height).toBe(1440);
    expect(p?.soft ?? 9999).toBeLessThan(480);
    const info = await longPress('.tn-v.is-open [data-player]');
    console.log('[post soft] info:', info);
    expect(info).toMatch(/Playing 2560×1440/);
    expect(info).toMatch(/bitrate carries only ~\d+p of detail/);
    await shot('post-soft-info');
  });

  it('Settings › ERO › Video Quality › Automatic: the core keeps it and the players get the full stream', async () => {
    await closeAll();
    await page().getByTestId('ero-tab-home').click();
    await settle(800);
    env.answers.push(0);
    await page().locator('.tn-ero-pane.is-active [data-ero-more]').click();
    const row = page().getByTestId('ero-video-quality');
    await row.waitFor({ timeout: 10_000 });
    expect((await row.locator('[data-vq-label]').textContent())?.trim()).toBe('Highest on Wi-Fi');
    await row.locator('select[data-vq]').selectOption('auto');
    expect((await row.locator('[data-vq-label]').textContent())?.trim()).toBe('Automatic');
    await expect.poll(async () => (await env.core.call<{ videoQuality?: string }>('media.prefs')).videoQuality, { timeout: 5000 }).toBe('auto');
    await shot('settings-video-quality');
    await page().locator('.nav-root > .layer').last().locator('[data-testid="nav-back"]').first().click({ timeout: 3000 }).catch(() => undefined);
    await settle(800);
    await clearSrcs();
    await openFromRecent('Quality Ladder');
    await expect.poll(async () => (await srcs()).length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect((await srcs())[0]).toBe(MASTER);
    expect(await srcs()).not.toContain(TOP);
    // Back to the default for whatever runs next.
    await env.core.call('media.setPrefs', { videoQuality: 'wifi' });
  });

  it('after a fresh start, ERO Home’s tiles show the proven sizes: 360p and ~360p (not the sites’ 1080p / 1440p)', async () => {
    await closeAll();
    await reloadToEroHome();
    const badge = (id: string) => page().locator(`.tn-ero-pane.is-active .tn-eh-tile[data-skey="${SID}|${id}"] .tn-eh-q`).first();
    await badge('mp4').waitFor({ state: 'attached', timeout: 20_000 });
    await shot('home-badges');
    expect(await badge('mp4').textContent()).toBe('360p');
    expect(await badge('soft').textContent()).toMatch(/^~\d+p$/);
    expect(await badge('hls').textContent()).toBe('1440p');
  });

  it('no console errors from the quality code', () => {
    const mine = env.consoleErrors.filter((e) => /media\.measured|play-quality|qinfo/i.test(e));
    expect(mine).toEqual([]);
    expect(env.pageErrors).toEqual([]);
  });
});
