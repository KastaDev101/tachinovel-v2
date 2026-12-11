// Manhwa reader scroll speed (demo mode, never a real site): the real built UI + core in the PC shell (Playwright
// WebKit, iPhone 16 size 393×852, touch), the webtoon reader on a demo series whose pages are swapped for very tall
// generated JPEG strips (800 px wide, 4 000–20 000 px tall, blob: URLs made in the page, no width/height given like
// most real sources), bars hidden, then a steady scroll through ~3 chapters (the next chapters append on the way).
//
// Per frame, read in the page (Playwright's round trips never count):
//   - the rAF interval (dropped frames = intervals longer than 1.5× the median, counted as how many frames they ate);
//   - main-thread cost = from the frame's rAF time to the moment a message posted in that frame runs, i.e. the
//     frame's script + style + layout + paint work plus any task that got in the way (image events, renders, effects).
//     Budget: 8.33 ms (120 Hz) and 16.7 ms (60 Hz).
// Also sampled: <img> elements mounted and their decoded size (naturalWidth × naturalHeight × 4 bytes).
//
//   node tools/perf-manga-reader.ts [--no-build] [--fixture=tall|slices] [--plain] [--name=before] [--speed=2500] [--seconds=24] [--runs=2]
// Writes docs/perf/2026-12-11/manhwa-reader-<name>.json and prints a summary.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { buildAll } from './build.ts';
import { startPcShell } from '../tests/helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const name = arg('name', 'run');
const SPEED = Number(arg('speed', '2500'));
const SECONDS = Number(arg('seconds', '24'));
const RUNS = Math.max(1, Number(arg('runs', '2')));
const out = path.join(root, 'docs', 'perf', '2026-12-11');
const www = path.join(root, '.cache', 'perf-manga-www');
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build')) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

/** Page heights per chapter (800 px wide): `tall` = a few very tall strips; `slices` = 60 short slices (most sites). */
const FIXTURE = arg('fixture', 'tall');
const HEIGHTS = FIXTURE === 'slices' ? Array.from({ length: 60 }, (_, i) => 1400 + ((i * 397) % 900)) : [20000, 12000, 16000, 8000, 20000, 6000];

// Before the app: the demo provider asks __TN_PERF__.mangaPages for chapter pages (src/ui/manga/demo.ts), and every
// callback the app registers (rAF, timers, DOM listeners incl. Preact's, IntersectionObserver) is timed, with the
// Preact render its state change queued (a microtask queued after the callback runs after Preact's own).
const PLAIN = args.includes('--plain');
const INIT = `(function () {
  window.__TN_PERF__ = { noDemoDelay: true, mangaPages: function (sourceId, key, n) {
    if (${PLAIN}) return undefined;
    var all = window.__perfStrips; if (!all || sourceId !== 'demo-webtoon' || key !== 's0') return undefined;
    var set = all[n % all.length]; return set.map(function (u, i) { return { index: i, url: u }; });
  } };
  var log = (window.__perfJs = []);
  var now = performance.now.bind(performance);
  window.__perfLong = [];
  function timed(fn, label) {
    if (typeof fn !== 'function' || fn.__perfT) return fn;
    var w = function () {
      var t = now();
      var mid;
      try { return fn.apply(this, arguments); }
      finally { mid = now() - t; queueMicrotask(function () { var d = now() - t; log.push(t, d); if (d > ${Number(arg('long', '40'))}) window.__perfLong.push((label || '') + ' ' + (fn.name || '?') + ' sync=' + mid.toFixed(0) + ' total=' + d.toFixed(0) + ' ' + String(fn).slice(0, 160)); }); }
    };
    w.__perfT = true;
    return w;
  }
  window.__rawRAF = window.requestAnimationFrame.bind(window);
  var raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (cb) { return raf.call(window, timed(cb, 'raf')); };
  var st = window.setTimeout;
  window.setTimeout = function (cb, ms) { var a = Array.prototype.slice.call(arguments, 2); return st.apply(window, [timed(cb, 'to'), ms].concat(a)); };
  var map = new WeakMap();
  var add = EventTarget.prototype.addEventListener, rem = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (typeof fn !== 'function') return add.call(this, type, fn, o);
    var w = map.get(fn); if (!w) { w = timed(fn, 'ev:' + type); map.set(fn, w); }
    return add.call(this, type, w, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) { return rem.call(this, type, (typeof fn === 'function' && map.get(fn)) || fn, o); };
  var IO = window.IntersectionObserver;
  if (IO) window.IntersectionObserver = function (cb, o) { return new IO(timed(cb, 'io'), o); };
  if (IO) window.IntersectionObserver.prototype = IO.prototype;
})();`;

const GENERATE = async (heights: number[]): Promise<number> => {
  const sets: string[][] = [];
  const canvas = (w: number, h: number): HTMLCanvasElement => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const noise = canvas(256, 256);
  const nctx = noise.getContext('2d') as CanvasRenderingContext2D;
  const id = nctx.createImageData(256, 256);
  let seed = 7;
  for (let i = 0; i < id.data.length; i += 4) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    const v = seed % 255;
    id.data[i] = v;
    id.data[i + 1] = (v * 7) % 255;
    id.data[i + 2] = (v * 13) % 255;
    id.data[i + 3] = 40;
  }
  nctx.putImageData(id, 0, 0);
  let bytes = 0;
  for (let c = 0; c < 4; c++) {
    const set: string[] = [];
    for (let p = 0; p < heights.length; p++) {
      const h = heights[p] as number;
      const cv = canvas(800, h);
      const ctx = cv.getContext('2d') as CanvasRenderingContext2D;
      const hue = (c * 90 + p * 37) % 360;
      for (let y = 0; y < h; y += 400) {
        ctx.fillStyle = `hsl(${(hue + y / 200) % 360},45%,${30 + ((y / 400) % 5) * 9}%)`;
        ctx.fillRect(0, y, 800, 400);
        ctx.fillStyle = `hsl(${(hue + 180) % 360},60%,70%)`;
        ctx.beginPath();
        ctx.arc(200 + ((y * 7) % 400), y + 200, 120, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.font = 'bold 48px sans-serif';
        ctx.fillText(`Ch ${c} · p${p + 1} · ${y}`, 40, y + 80);
      }
      for (let y = 0; y < h; y += 256) for (let x = 0; x < 800; x += 256) ctx.drawImage(noise, x, y);
      const blob = await new Promise<Blob>((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error(`canvas 800x${h} gave no JPEG`))), 'image/jpeg', 0.85));
      cv.width = 0;
      bytes += blob.size;
      set.push(URL.createObjectURL(blob));
    }
    sets.push(set);
  }
  (window as unknown as { __perfStrips: string[][] }).__perfStrips = sets;
  return bytes;
};

interface RunResult {
  intervals: number[];
  /** App JavaScript per frame (ms), and its longest single callback (ms). */
  jsPerFrame: number[];
  jsLongest: number;
  costs: number[];
  imgsMounted: number[];
  decodedMB: number[];
  scrolled: number;
  chaptersSeen: string[];
}

const DRIVE = ([speed, seconds]: [number, number]): Promise<RunResult> =>
  new Promise((resolve) => {
    const sc = [...document.querySelectorAll<HTMLElement>('[data-testid="manga-webtoon"]')].at(-1) as HTMLElement;
    const intervals: number[] = [];
    const costs: number[] = [];
    const imgsMounted: number[] = [];
    const decodedMB: number[] = [];
    const seen = new Set<string>();
    const w = window as unknown as { __perfJs: number[]; __rawRAF: (cb: FrameRequestCallback) => number };
    w.__perfJs.length = 0;
    const stamps: number[] = [];
    const ch = new MessageChannel();
    let frameStart = 0;
    ch.port1.onmessage = () => costs.push(performance.now() - frameStart);
    let last = 0;
    let acc = 0;
    let start = 0;
    const startTop = sc.scrollTop;
    let frames = 0;
    const tick = (ts: number): void => {
      frameStart = ts;
      stamps.push(ts);
      ch.port2.postMessage(0);
      if (last) intervals.push(ts - last);
      else start = ts;
      const dt = last ? ts - last : 0;
      last = ts;
      acc += (speed * dt) / 1000;
      const step = Math.floor(acc);
      acc -= step;
      sc.scrollTop += step;
      if (++frames % 30 === 0) {
        const imgs = [...sc.querySelectorAll<HTMLImageElement>('img.mg-page')];
        imgsMounted.push(imgs.length);
        decodedMB.push(imgs.reduce((s, i) => s + (i.complete ? i.naturalWidth * i.naturalHeight * 4 : 0), 0) / 1048576);
        for (const s of sc.querySelectorAll<HTMLElement>('[data-section]')) seen.add(s.dataset['section'] ?? '');
      }
      if (ts - start < seconds * 1000) w.__rawRAF(tick);
      else {
        // App JS bucketed into the frame it started in.
        const js = new Array<number>(stamps.length).fill(0);
        let longest = 0;
        const log = w.__perfJs;
        for (let i = 0; i < log.length; i += 2) {
          const t = log[i] as number;
          const d = log[i + 1] as number;
          if (t < (stamps[0] as number)) continue;
          let lo = 0;
          let hi = stamps.length - 1;
          while (lo < hi) {
            const m = (lo + hi + 1) >> 1;
            if ((stamps[m] as number) <= t) lo = m;
            else hi = m - 1;
          }
          js[lo] = (js[lo] as number) + d;
          longest = Math.max(longest, d);
        }
        resolve({ intervals, jsPerFrame: js, jsLongest: longest, costs, imgsMounted, decodedMB, scrolled: sc.scrollTop - startTop, chaptersSeen: [...seen] });
      }
    };
    w.__rawRAF(tick);
  });

const pct = (a: number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] as number) : 0;
};
const r2 = (n: number): number => Math.round(n * 100) / 100;

function summarize(r: RunResult): Record<string, number | string[]> {
  const med = pct(r.intervals, 50);
  let dropped = 0;
  for (const d of r.intervals) if (d > med * 1.5) dropped += Math.round(d / med) - 1;
  const frames = r.intervals.length;
  return {
    frames,
    refreshHz: r2(1000 / med),
    droppedFrames: dropped,
    droppedPct: r2((100 * dropped) / Math.max(1, frames + dropped)),
    jsP50: r2(pct(r.jsPerFrame, 50)),
    jsP95: r2(pct(r.jsPerFrame, 95)),
    jsP99: r2(pct(r.jsPerFrame, 99)),
    jsMax: r2(Math.max(0, ...r.jsPerFrame)),
    jsFramesOver8ms: r.jsPerFrame.filter((c) => c > 8.33).length,
    jsFramesOver4ms: r.jsPerFrame.filter((c) => c > 4).length,
    jsLongestTask: r2(r.jsLongest),
    jsTotalMs: r2(r.jsPerFrame.reduce((a, b) => a + b, 0)),
    costP50: r2(pct(r.costs, 50)),
    costP95: r2(pct(r.costs, 95)),
    costP99: r2(pct(r.costs, 99)),
    costMax: r2(Math.max(0, ...r.costs)),
    over8ms: r.costs.filter((c) => c > 8.33).length,
    over16ms: r.costs.filter((c) => c > 16.7).length,
    over50ms: r.costs.filter((c) => c > 50).length,
    imgsMountedMax: Math.max(0, ...r.imgsMounted),
    decodedMBMax: r2(Math.max(0, ...r.decodedMB)),
    scrolledPt: Math.round(r.scrolled),
    chaptersSeen: r.chaptersSeen,
  };
}

const results: Record<string, number | string[]>[] = [];
for (let run = 0; run < RUNS; run++) {
  const shell = await startPcShell({
    wwwDir: www,
    core: { routes: {}, answers: [] },
    initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1' },
    initScript: INIT,
  });
  try {
    const page = shell.page;
    await page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
    const bytes = await page.evaluate(GENERATE, HEIGHTS);
    if (run === 0) console.log(`fixtures: ${4 * HEIGHTS.length} strips, ${(bytes / 1048576).toFixed(1)} MB of JPEG`);
    await page.getByTestId('section-switcher').click();
    await page.getByTestId('section-manhwa').click();
    const lib = page.locator('.section-pane.is-active .tab-pane.is-active[data-tab="manga-library"]');
    await lib.getByTestId('screen-manga-library').waitFor({ timeout: 10_000 });
    await lib.getByTestId('manga-category-reading').click();
    await lib.locator('[data-testid="manga-library-grid"] .grid-hit[data-key="demo-webtoon:s0"]').click();
    const top = page.locator('.nav-root > .layer').last();
    await top.getByTestId('manga-resume').click();
    const reader = top.getByTestId('screen-manga-reader');
    await reader.getByTestId('manga-webtoon').waitFor({ timeout: 5000 });
    await reader.locator('img.mg-page').first().waitFor({ timeout: 5000 });
    await page.waitForTimeout(1200);
    // Bars hidden, like reading.
    if (await reader.evaluate((e) => e.classList.contains('bars-visible'))) await page.touchscreen.tap(196, 426);
    await page.waitForTimeout(800);
    const r = await page.evaluate(DRIVE, [SPEED, SECONDS] as [number, number]);
    const s = summarize(r);
    console.log(`run ${run + 1}:`, JSON.stringify(s));
    results.push(s);
    // App callbacks (with the work they queued) over 40 ms, for finding what blocked.
    const long = await page.evaluate(() => (window as unknown as { __perfLong: string[] }).__perfLong);
    if (long.length) console.log(`${long.length} app callbacks over the --long limit:\n  ${long.slice(0, 8).join('\n  ')}`);
    if (shell.pageErrors.length) console.log('page errors:', shell.pageErrors);
  } finally {
    await shell.close();
  }
}

const num = (k: string): number => Math.round((results.reduce((a, r) => a + (r[k] as number), 0) / results.length) * 100) / 100;
const mean = Object.fromEntries(['frames', 'refreshHz', 'droppedFrames', 'droppedPct', 'jsP50', 'jsP95', 'jsP99', 'jsMax', 'jsFramesOver8ms', 'jsFramesOver4ms', 'jsLongestTask', 'jsTotalMs', 'costP50', 'costP95', 'costP99', 'costMax', 'over8ms', 'over16ms', 'over50ms', 'imgsMountedMax', 'decodedMBMax', 'scrolledPt'].map((k) => [k, num(k)]));
console.log('mean:', JSON.stringify(mean));
writeFileSync(path.join(out, `manhwa-reader-${name}.json`), JSON.stringify({ name, fixture: FIXTURE, speed: SPEED, seconds: SECONDS, heights: HEIGHTS, runs: results, mean }, null, 2));
