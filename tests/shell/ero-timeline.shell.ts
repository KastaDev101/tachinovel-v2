/**
 * ERO video timelines sit clear of the iOS home indicator (owner, 2026-12-11): grabbing the timeline used to mean
 * touching the very bottom of the screen, which often swiped him out of the app. The line stays thin; it now sits
 * at least safe-area-inset-bottom + ~20 pt up, and an invisible band around it (most of it above the line) takes the
 * touch. Proven in the built UI (PC shell, personal flavor, demo galleries of tests/crawler/fake-gallery.ts only) on
 * a 393×852 portrait iPhone (insets 59 / 34) and the same phone in landscape (852×393, insets 0 / 21 / 59 / 59):
 *   - the Watch feed (reels) and the post page's player in full screen;
 *   - elementFromPoint 10 / 20 / 30 pt above the line (and 6 pt below it) lands on the timeline, the band never
 *     reaches into the home-indicator inset, the line is >= inset + 18 pt from the bottom;
 *   - every other control (Close, Sound, bookmarks, Save, full screen) still gets its own touches, nothing overlaps
 *     the band, and the time label stays on screen next to the line;
 *   - a drag on the band (started 20 pt above the line) seeks to where the finger let go;
 *   - while a gallery video is full screen the home indicator auto-hides (TachiNative.setImmersive on).
 * Set ERO_TIMELINE_SHOTS=<dir> to save dark screenshots of each screen.
 * The test video may not decode in desktop WebKit: its length and seeks are then simulated on the element itself
 * (duration 600 s); the layout and the touch routing under test are the app's own either way.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAll } from '../../tools/build.ts';
import { CrawlEnv, type EnvOptions } from '../crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..', '..');
const www = path.join(root, '.cache', 'shell-www-ero-timeline');
const shots = process.env.ERO_TIMELINE_SHOTS;

type Device = NonNullable<EnvOptions['device']>;
const DEVICES: Record<string, Device> = {
  portrait: { viewport: { width: 393, height: 852 }, safe: { top: 59, bottom: 34, left: 0, right: 0 } },
  landscape: { viewport: { width: 852, height: 393 }, safe: { top: 0, bottom: 21, left: 59, right: 59 } },
};

interface Geometry {
  /** The visual line's centre (client px) and its distance from the bottom edge. */
  lineY: number;
  lineFromBottom: number;
  /** The touch band (client px). */
  bandTop: number;
  bandBottom: number;
  /** For each probe "dy@xf" (dy above the line, at a fraction of the width): did it land on the timeline? */
  hits: Record<string, boolean>;
  /** Controls whose own centre is not theirs (covered by something else). */
  covered: string[];
  /** Controls whose box overlaps the band. */
  overlapping: string[];
  /** The time label: on screen, above the band's bottom, readable (opacity). */
  label: { text: string; top: number; bottom: number; left: number; right: number; opacity: number } | null;
}

/**
 * Reads the timeline's geometry inside `scope` (the feed's shown slide, or the full-screen player): `line` = the
 * visual line, `band` = its touch target, `match` = what counts as "landed on the timeline", `controls` = buttons
 * that must keep their touches, `label` = the time label.
 */
async function geometry(
  env: CrawlEnv,
  sel: { line: string; band: string; controls: string; label: string },
): Promise<Geometry> {
  return env.page.evaluate((s) => {
    const vis = (e: Element): boolean => {
      const r = e.getBoundingClientRect();
      const cs = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    const line = [...document.querySelectorAll(s.line)].find(vis);
    const band = [...document.querySelectorAll(s.band)].find(vis);
    if (!line || !band) throw new Error(`no timeline: line ${!!line} band ${!!band}`);
    const lr = line.getBoundingClientRect();
    const br = band.getBoundingClientRect();
    const lineY = lr.top + lr.height / 2;
    const hits: Record<string, boolean> = {};
    for (const dy of [30, 20, 10, 0, -6]) {
      for (const xf of [0.2, 0.5, 0.8]) {
        const x = br.left + br.width * xf;
        const hit = document.elementFromPoint(x, lineY - dy);
        hits[`${dy}@${xf}`] = !!hit && (hit === band || band.contains(hit));
      }
    }
    const covered: string[] = [];
    const overlapping: string[] = [];
    for (const c of document.querySelectorAll(s.controls)) {
      if (!vis(c)) continue;
      const r = c.getBoundingClientRect();
      const name = c.getAttribute('aria-label') ?? c.className;
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!at || !(at === c || c.contains(at))) covered.push(`${name} (got ${at?.className || at?.tagName})`);
      if (!band.contains(c) && r.bottom > br.top && r.top < br.bottom && r.right > br.left && r.left < br.right) overlapping.push(name);
    }
    const lab = [...document.querySelectorAll(s.label)].find(vis);
    const labr = lab?.getBoundingClientRect();
    return {
      lineY,
      lineFromBottom: innerHeight - lineY,
      bandTop: br.top,
      bandBottom: br.bottom,
      hits,
      covered,
      overlapping,
      label: lab && labr ? { text: lab.textContent ?? '', top: labr.top, bottom: labr.bottom, left: labr.left, right: labr.right, opacity: Number(getComputedStyle(lab).opacity) } : null,
    };
  }, sel);
}

/** Gives a page video a length and records seeks when this WebKit can't decode the test mp4 (see the header). */
async function ensurePlayable(env: CrawlEnv, videoSel: string): Promise<'real' | 'simulated'> {
  const real = await env.page
    .waitForFunction((q) => {
      const v = [...document.querySelectorAll<HTMLVideoElement>(q)].at(-1);
      return !!v && !v.error && Number.isFinite(v.duration) && v.duration > 5;
    }, videoSel, { timeout: 4000 })
    .then(() => true)
    .catch(() => false);
  await env.page.evaluate((q) => {
    const w = window as unknown as { __seeks: number[] };
    w.__seeks = [];
    for (const v of document.querySelectorAll<HTMLVideoElement>(q)) {
      const real = !v.error && Number.isFinite(v.duration) && v.duration > 5;
      let t = 0;
      if (!real) {
        Object.defineProperty(v, 'duration', { configurable: true, get: () => 600 });
        Object.defineProperty(v, 'error', { configurable: true, get: () => null });
        Object.defineProperty(v, 'currentTime', { configurable: true, get: () => t, set: (x: number) => { t = x; w.__seeks.push(x); } });
        v.fastSeek = (x: number): void => { t = x; w.__seeks.push(x); };
        // The labels fill as they do once a real video knows its length.
        v.dispatchEvent(new Event('loadedmetadata'));
        v.dispatchEvent(new Event('timeupdate'));
      } else {
        const fs = v.fastSeek?.bind(v);
        v.fastSeek = (x: number): void => { w.__seeks.push(x); fs?.(x); };
        const proto = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
        Object.defineProperty(v, 'currentTime', { configurable: true, get: () => proto?.get?.call(v) as number, set: (x: number) => { w.__seeks.push(x); proto?.set?.call(v, x); } });
      }
    }
  }, videoSel);
  return real ? 'real' : 'simulated';
}

/** Presses 20 pt above the line at 20 % of the band, drags to 75 %, lets go; returns the seek made (seconds) and the length. */
async function dragBand(env: CrawlEnv, g: Geometry, bandSel: string, videoSel: string, held?: () => Promise<void>): Promise<{ seek: number | undefined; duration: number; want: number; all: number[] }> {
  const band = await env.page.locator(bandSel).filter({ visible: true }).first().boundingBox();
  if (!band) throw new Error('no band');
  const y = g.lineY - 20;
  await env.page.mouse.move(band.x + band.width * 0.2, y);
  await env.page.mouse.down();
  for (let k = 1; k <= 6; k++) await env.page.mouse.move(band.x + band.width * (0.2 + (0.55 * k) / 6), y);
  await env.page.waitForTimeout(150);
  await held?.();
  await env.page.mouse.up();
  await env.page.waitForTimeout(300);
  return env.page.evaluate((q) => {
    const v = [...document.querySelectorAll<HTMLVideoElement>(q)].at(-1);
    const w = window as unknown as { __seeks: number[] };
    return { seek: w.__seeks.at(-1), duration: v?.duration ?? 0, want: 0.75, all: [...w.__seeks] };
  }, videoSel);
}

/** The last TachiNative.setImmersive call's `on`. */
const lastImmersive = (env: CrawlEnv): unknown =>
  env.pluginCalls.filter((c) => c.plugin === 'TachiNative' && c.method === 'setImmersive').at(-1)?.options.on;

function expectBand(g: Geometry, d: Device): void {
  // The line: clear of the home indicator (inset + ~20 pt).
  expect(g.lineFromBottom, `line ${g.lineFromBottom.toFixed(1)} pt from the bottom`).toBeGreaterThanOrEqual(d.safe.bottom + 18);
  // The band never reaches into the home-indicator inset, and stays a comfortable 44+ pt.
  expect(g.bandBottom, 'band bottom').toBeLessThanOrEqual(d.viewport.height - d.safe.bottom);
  expect(g.bandBottom - g.bandTop, 'band height').toBeGreaterThanOrEqual(44);
  // 10 / 20 / 30 pt above the line and just below it all grab it.
  const missed = Object.entries(g.hits).filter(([, ok]) => !ok).map(([k]) => k);
  expect(missed, 'probes (pt above the line @ width fraction) that missed the timeline').toEqual([]);
  expect(g.covered, 'controls that lost their touches').toEqual([]);
  expect(g.overlapping, 'controls overlapping the timeline band').toEqual([]);
}

for (const [name, device] of Object.entries(DEVICES)) {
  describe(`ERO timelines clear of the home indicator (${name} ${device.viewport.width}×${device.viewport.height})`, () => {
    let env: CrawlEnv;
    const shot = async (n: string): Promise<void> => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await env.page.waitForTimeout(400);
      await env.page.screenshot({ path: path.join(shots, `${name}-${n}.png`) });
    };

    beforeAll(async () => {
      if (name === 'portrait') await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
      env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1, device, startSection: 'ero' });
      await env.prepare();
      await env.launch();
      await env.reset();
      const play = env.page.locator('.tn-ero-pane.is-active [data-testid="ero-home-play"]');
      await play.waitFor({ timeout: 20_000 });
      // One-time sheets (what's new and the like) close first.
      for (let k = 0; k < 6; k++) {
        await env.page.waitForTimeout(600);
        if ((await env.page.locator('#overlay-root > *').count()) === 0) break;
        await env.page.keyboard.press('Escape');
      }
    });

    afterAll(async () => {
      await env?.close();
    });

    it('Watch feed: the timeline band sits above the home indicator and takes touches above the line', async () => {
      await env.page.locator('.tn-ero-pane.is-active [data-testid="ero-home-play"]').click();
      await env.page.locator('.tn-m-feedv.is-open [data-slide] [data-scrub]').first().waitFor({ timeout: 15_000 });
      await env.page.waitForTimeout(1500);
      const mode = await ensurePlayable(env, '.tn-m-feedv.is-open [data-slide] > video');
      // The slide on screen (the feed scrolls in whole screens).
      const idx = await env.page.evaluate(() => {
        const f = document.querySelector<HTMLElement>('.tn-m-feedv.is-open [data-feed]');
        return f ? Math.round(f.scrollTop / Math.max(1, f.clientHeight)) : -1;
      });
      const cur = `.tn-m-feedv.is-open [data-slide="${idx}"]`;
      await shot('feed');
      const g = await geometry(env, {
        line: `${cur} .tn-m-sprog`,
        band: `${cur} [data-scrub]`,
        controls: '.tn-m-feedv.is-open .tn-m-fbar button, .tn-m-feedv.is-open .tn-m-frail button',
        label: `${cur} .tn-m-stime`,
      });
      console.log(`[${name}] feed (${mode} video):`, JSON.stringify({ ...g, hits: undefined }));
      expectBand(g, device);
      // The time label: on screen, readable, just above the line, clear of the bookmarks column.
      expect(g.label?.opacity ?? 0).toBeGreaterThan(0.9);
      expect(g.label?.text ?? '').toMatch(/\d:\d\d/);
      expect(g.label?.bottom ?? 1e9).toBeLessThanOrEqual(g.lineY);
      expect(g.label?.top ?? -1).toBeGreaterThanOrEqual(0);
      // The feed is full screen the whole time: the home indicator auto-hides.
      await expect.poll(() => lastImmersive(env), { timeout: 3000 }).toBe(true);
      // A drag on the band (20 pt above the line) seeks.
      const d = await dragBand(env, g, `${cur} [data-scrub]`, `${cur} > video`, () => shot('feed-dragging'));
      expect(d.seek, 'seek after the drag').toBeDefined();
      expect(Math.abs((d.seek ?? 0) / d.duration - d.want), `seek ${d.seek} of ${d.duration} (all ${d.all.join(', ')})`).toBeLessThan(0.06);
      // Scrubbing state shows the big time + preview while held; on release it is gone.
      expect(await env.page.locator(`${cur}.is-scrubbing`).count()).toBe(0);
      await env.page.locator('.tn-m-feedv.is-open [data-fclose]').click();
      await env.page.waitForTimeout(900);
      await expect.poll(() => lastImmersive(env), { timeout: 3000 }).toBe(false);
    });

    it('post player in full screen: the same lifted band, every button keeps its touches, a drag seeks', async () => {
      // ERO › Recent › the part-watched video post (p5). (A feed left open by a failed step closes first.)
      await env.page.locator('.tn-m-feedv.is-open [data-fclose]').click({ timeout: 1000 }).catch(() => undefined);
      await env.page.getByTestId('ero-tab-recent').click();
      await env.page.waitForTimeout(1200);
      const pane = env.page.locator('.tn-ero-pane.is-active');
      const row = pane.locator('[data-hidx]').filter({ hasText: ' 5' }).first();
      await row.waitFor({ timeout: 10_000 });
      await row.click();
      const player = env.page.locator('.tn-v.is-open [data-player]').last();
      await player.locator('.tn-m-pctl').waitFor({ timeout: 15_000 });
      const mode = await ensurePlayable(env, '.tn-v.is-open [data-player] > video');
      // Controls up (they hide 3 s into playback), then full screen.
      await env.page.evaluate(() => {
        const p = [...document.querySelectorAll('.tn-v.is-open [data-player]')].at(-1);
        p?.querySelector('video')?.pause();
        p?.classList.remove('is-bare');
      });
      await shot('player-inline');
      await player.locator('[data-pfull]').click();
      await env.page.locator('.tn-m-player.is-full').waitFor({ timeout: 5000 });
      // Paused, so the controls stay up for the measurement.
      await env.page.evaluate(() => document.querySelector<HTMLVideoElement>('.tn-m-player.is-full video')?.pause());
      await env.page.waitForTimeout(500);
      await env.page.evaluate(() => document.querySelector('.tn-m-player.is-full')?.classList.remove('is-bare'));
      await shot('player-full');
      const g = await geometry(env, {
        line: '.tn-m-player.is-full [data-pseek]',
        band: '.tn-m-player.is-full [data-pseekw]',
        controls: '.tn-m-player.is-full .tn-m-pctl button',
        label: '.tn-m-player.is-full [data-ptime]',
      });
      console.log(`[${name}] player (${mode} video):`, JSON.stringify({ ...g, hits: undefined }));
      expectBand(g, device);
      expect(g.label?.opacity ?? 0).toBeGreaterThan(0.9);
      expect(g.label?.right ?? 1e9).toBeLessThanOrEqual(device.viewport.width - device.safe.right);
      // Full screen = the home indicator auto-hides, controls showing or not.
      await expect.poll(() => lastImmersive(env), { timeout: 3000 }).toBe(true);
      const d = await dragBand(env, g, '.tn-m-player.is-full [data-pseekw]', '.tn-m-player.is-full > video', () => shot('player-full-dragging'));
      expect(d.seek, 'seek after the drag').toBeDefined();
      expect(Math.abs((d.seek ?? 0) / d.duration - d.want), `seek ${d.seek} of ${d.duration} (all ${d.all.join(', ')})`).toBeLessThan(0.06);
      // A press on the band never also toggles play/pause or hides the controls.
      expect(await env.page.locator('.tn-m-player.is-full.is-bare').count()).toBe(0);
      // Exit full screen: the status bar and home indicator come back.
      await env.page.locator('.tn-m-player.is-full [data-pfull]').click();
      await expect.poll(() => lastImmersive(env), { timeout: 3000 }).toBe(false);
    });
  });
}
