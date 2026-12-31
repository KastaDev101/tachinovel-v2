// Loading feel (demo mode only, never a real site): how often the reader sees a picture that hasn't arrived.
//
//   node tools/perf-loading.ts [--no-build] [--www=<dir>] [--only=manga|ero] [--plans=normal,skim,...] [--net=slow|fast]
//                              [--runs=2] [--name=before]
//
// Manhwa webtoon reader (`manga`): the real built UI + core in the PC shell (Playwright WebKit, iPhone touch), the
// demo series s0 with its pages swapped (`__TN_PERF__.mangaPages`) for 14 slices per chapter (800 × 1400-2300 px, no
// width/height given, like most sources), served by a Playwright route on the shell's own host that behaves like the
// phone's image relay (MangaImageProxy.swift): at most 3 fetches at once per host, first come first served, a stopped
// load leaves the queue; each fetch takes a first-byte wait (150-450 ms) plus its size (180-320 KB) at 1.5 MB/s. A
// chapter's page list takes 600 ms the first time it is asked for and nothing after (the core keeps it). Three ways
// of reading, each from a fresh app (no picture cached), bars hidden:
//   - normal: a flick (1300-1600 pt/s, iOS momentum) every ~1.9 s, about 400 pt/s;
//   - skim: two or three hard flings (4000-6000 pt/s), a look (1.2-1.8 s), again: about 1300 pt/s;
//   - bursts: three hardest flings back to back (7000 pt/s, ~9 screens in 2 s), a 2.5 s look, again;
//   - flings: hard flings (5000-7000 pt/s) one after another, about 3000 pt/s (more than the slow host can carry);
//   - auto: the reader's own auto-scroll at its top speed (400 pt/s).
// Per frame, read in the page: every page that comes onto the screen for the first time either has its picture
// (loaded) or not; how long the ones that didn't stayed empty; the share of the screen that was empty. Also: picture
// requests per page shown (warm-up loads reusing the page's own request = 1.0).
//
// ERO (`ero`): tests/crawler/env.ts's seeded app with the synthetic galleries (tests/crawler/fake-gallery.ts, nothing
// real) behind tools/time-taps.ts's simulated site (pages 300-900 ms, video lookups 1-3 s, every picture 200-600 ms,
// fixed per address; no picture kept, so every tile waits like a new one) and the stand-in video decoder
// (tests/crawler/video-sim.ts: metadata 250 ms after the address, the first frame 150 ms later). Timed in the page:
//   - a fresh install opened on ERO: navigation start → the first 4 pictures on Home's screen;
//   - Home › a source page: the tap → its first 2 tiles with pictures (what its first screen shows);
//   - the page scrolled down at 3000 pt/s for 3 s: grid tiles that came on screen without their picture, blank share;
//   - a video tile scrolled to and held 0.6 s later: press → the preview's first video frame;
//   - another scrolled to, looked at 2.5 s, then a finger-like tap (down, 120 ms, up) → its first video frame.
//
// Writes docs/perf/2026-12-31/loading-<name>.json and prints a summary.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Request, Route } from 'playwright-core';
import { buildAll } from './build.ts';
import { startPcShell } from '../tests/helpers/pc-shell.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const name = arg('name', 'run');
const RUNS = Math.max(1, Number(arg('runs', '2')));
const ONLY = arg('only', '');
const out = path.join(root, 'docs', 'perf', '2026-12-31');
const www = arg('www', path.join(root, '.cache', 'perf-loading-www'));
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build')) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

// ---------------------------------------------------------------- manhwa

const PAGES_PER_CHAPTER = 14;
/** `--net=`: fast = a good image host on Wi-Fi; slow (default) = a slow host or a weak signal. */
const NETS = {
  fast: { slots: 3, ttfb: [150, 450], bytes: [180_000, 320_000], bytesPerSec: 1_500_000, listMs: 600 },
  slow: { slots: 3, ttfb: [250, 900], bytes: [250_000, 600_000], bytesPerSec: 800_000, listMs: 900 },
} as const;
const NET = NETS[arg('net', 'slow') === 'fast' ? 'fast' : 'slow'];
const HASH = `function h(s){var x=2166136261;for(var i=0;i<s.length;i++){x^=s.charCodeAt(i);x=Math.imul(x,16777619);}return x>>>0;}`;
const hash = (s: string): number => {
  let x = 2166136261;
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, 16777619);
  }
  return x >>> 0;
};

const MANGA_INIT = `(function(){${HASH}
  var listed = {};
  window.__TN_PERF__ = {
    demoDelay: function (method, ms) { return ms; },
    mangaPages: function (sourceId, key, n) {
      if (sourceId !== 'demo-webtoon' || key !== 's0') return undefined;
      var pages = [];
      for (var i = 0; i < ${PAGES_PER_CHAPTER}; i++) {
        var hgt = 1400 + (h('c' + n + 'p' + i) % 900);
        // "local": the page's own address, not the phone's image relay (which the PC shell doesn't have).
        pages.push({ index: i, url: location.origin + '/perfimg/c' + n + '/' + i + '?h=' + hgt, local: { id: 'perf', name: 'c' + n + '-' + i } });
      }
      // The site's page list: slow the first time, kept after (the core's result cache).
      if (listed[n]) return pages;
      listed[n] = true;
      return new Promise(function (r) { setTimeout(function () { r(pages); }, ${NET.listMs}); });
    },
  };
})();`;

const svg = (h: number, label: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="${h}" viewBox="0 0 800 ${h}"><rect width="800" height="${h}" fill="#7a8ab8"/><rect x="40" y="40" width="720" height="${h - 80}" fill="#c9d2ea"/><text x="400" y="200" text-anchor="middle" font-size="64" fill="#223">${label}</text></svg>`;

/** The phone's image relay, on the shell's own host: `slots` fetches at once, first come first served. */
function slowHost(): { handle: (r: Route) => void; failed: (req: Request) => void; requests: Map<string, number> } {
  interface Job {
    route: Route;
    ms: number;
    body: string;
    req: Request;
    done?: () => void;
  }
  const queue: Job[] = [];
  const running = new Set<Job>();
  const requests = new Map<string, number>();
  const pump = (): void => {
    while (running.size < NET.slots && queue.length) {
      const job = queue.shift() as Job;
      running.add(job);
      const t = setTimeout(() => {
        running.delete(job);
        void job.route.fulfill({ status: 200, contentType: 'image/svg+xml', headers: { 'cache-control': 'max-age=86400' }, body: job.body }).catch(() => undefined);
        pump();
      }, job.ms);
      job.done = () => {
        clearTimeout(t);
        running.delete(job);
        pump();
      };
    }
  };
  return {
    requests,
    handle(route) {
      const u = new URL(route.request().url());
      const id = u.pathname.slice('/perfimg/'.length);
      requests.set(id, (requests.get(id) ?? 0) + 1);
      const k = hash(id);
      const bytes = NET.bytes[0] + (k % (NET.bytes[1] - NET.bytes[0]));
      const ms = NET.ttfb[0] + ((k >>> 8) % (NET.ttfb[1] - NET.ttfb[0])) + (bytes / NET.bytesPerSec) * 1000;
      queue.push({ route, ms, body: svg(Number(u.searchParams.get('h') ?? 1000), id), req: route.request() });
      pump();
    },
    // A load WebKit stopped (the page left): out of the queue, or its fetch ends (the relay cancels the task).
    failed(req) {
      const i = queue.findIndex((j) => j.req === req);
      if (i >= 0) queue.splice(i, 1);
      for (const j of running) if (j.req === req) j.done?.();
    },
  };
}

type Plan = 'normal' | 'skim' | 'bursts' | 'flings' | 'auto';
interface ReadRun {
  ms: number;
  frames: number;
  scrolledPt: number;
  chapters: string[];
  entered: number;
  emptyAtEntry: number;
  /** For the pages that came on screen empty: how long until their picture arrived (ms; still empty at the end = to the end). */
  emptyWaits: number[];
  /** Mean share of the screen showing a page without its picture. */
  blankShare: number;
  /** Frames where at least a tenth of the screen was empty. */
  blankFrames: number;
}

/** In the page: drives the strip (or watches auto-scroll) for `ms` and measures every frame. */
function read([plan, ms]: [Plan, number]): Promise<ReadRun> {
  const sc = [...document.querySelectorAll<HTMLElement>('[data-testid="manga-webtoon"]')].at(-1) as HTMLElement;
  const raf = (): Promise<number> => new Promise((r) => requestAnimationFrame(r));
  const finger = (type: 'touchstart' | 'touchend'): void => {
    const ev = new Event(type, { bubbles: true });
    Object.defineProperty(ev, 'touches', { value: type === 'touchstart' ? [{ clientX: 200, clientY: 500 }] : [] });
    sc.dispatchEvent(ev);
  };
  const seen = new Set<string>();
  const waiting = new Map<string, number>();
  const emptyWaits: number[] = [];
  const chapters: string[] = [];
  let entered = 0;
  let emptyAtEntry = 0;
  let blankSum = 0;
  let blankFrames = 0;
  let frames = 0;
  const t0 = performance.now();
  const top0 = sc.scrollTop;
  let moved = 0;
  const measure = (t: number): void => {
    frames++;
    const vr = sc.getBoundingClientRect();
    let blank = 0;
    for (const el of sc.querySelectorAll<HTMLElement>('section[data-section] > .mg-page')) {
      const r = el.getBoundingClientRect();
      if (r.bottom <= vr.top || r.top >= vr.bottom) continue;
      const id = `${el.dataset['chapter'] ?? ''}:${el.dataset['page'] ?? ''}`;
      const has = el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0;
      if (!seen.has(id)) {
        seen.add(id);
        entered++;
        if (!has) {
          emptyAtEntry++;
          waiting.set(id, t);
        }
        const ch = el.dataset['chapter'] ?? '';
        if (chapters.at(-1) !== ch) chapters.push(ch);
      }
      if (has && waiting.has(id)) {
        emptyWaits.push(t - (waiting.get(id) as number));
        waiting.delete(id);
      }
      if (!has) blank += Math.min(r.bottom, vr.bottom) - Math.max(r.top, vr.top);
    }
    const share = blank / Math.max(1, vr.height);
    blankSum += share;
    if (share >= 0.1) blankFrames++;
  };
  let lastT = 0;
  /** One frame: measure, then move by `v` points per second (manual plans). */
  const step = async (v: number): Promise<void> => {
    const t = await raf();
    measure(t);
    const d = lastT ? (v * Math.min(100, t - lastT)) / 1000 : 0;
    lastT = t;
    if (d) {
      const before = sc.scrollTop;
      sc.scrollTop = before + Math.round(d);
      moved += sc.scrollTop - before;
    }
  };
  const until = async (dur: number, v: (e: number) => number): Promise<void> => {
    const a = performance.now();
    while (performance.now() - a < dur && performance.now() - t0 < ms) await step(v(performance.now() - a));
  };
  /** A finger drag (0.12 s), then iOS-like momentum (deceleration 0.998 per ms) for the rest of `dur`. */
  const fling = async (v0: number, dur: number): Promise<void> => {
    finger('touchstart');
    await until(120, () => v0 * 0.6);
    finger('touchend');
    await until(dur - 120, (e) => v0 * Math.exp(-2 * (e / 1000)));
  };
  return (async () => {
    if (plan === 'auto') while (performance.now() - t0 < ms) await step(0);
    else {
      const cycle: (() => Promise<void>)[] =
        plan === 'normal'
          ? [() => fling(1500, 1900), () => fling(1300, 1700), () => fling(1600, 2100)]
          : plan === 'skim'
            ? [() => fling(6000, 900), () => fling(5000, 800), () => until(1800, () => 0), () => fling(4000, 800), () => until(1200, () => 0)]
            : plan === 'bursts'
              ? [() => fling(7000, 700), () => fling(7000, 700), () => fling(7000, 700), () => until(2500, () => 0)]
              : [() => fling(6000, 900), () => fling(5000, 800), () => fling(7000, 1000), () => until(200, () => 0)];
      let k = 0;
      while (performance.now() - t0 < ms) await (cycle[k++ % cycle.length] as () => Promise<void>)();
    }
    const end = performance.now();
    for (const at of waiting.values()) emptyWaits.push(end - at);
    return { ms: Math.round(end - t0), frames, scrolledPt: plan === 'auto' ? Math.round(sc.scrollTop - top0) : Math.round(moved), chapters, entered, emptyAtEntry, emptyWaits, blankShare: blankSum / Math.max(1, frames), blankFrames };
  })();
}

const pct = (a: readonly number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s.length ? (s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] as number) : 0;
};
const r1 = (n: number): number => Math.round(n * 10) / 10;

async function mangaRun(plan: Plan, ms: number): Promise<Record<string, unknown>> {
  const host = slowHost();
  const shell = await startPcShell({
    wwwDir: www,
    core: { routes: {}, answers: [] },
    initScript: MANGA_INIT,
    initStorage: { 'tachinovel.v2.manga.demoOn': '1', 'tachinovel.v2.readerTips': '1', 'tachinovel.v2.manga.reader': JSON.stringify({ defaults: { autoSpeed: 400 } }) },
  });
  try {
    const page = shell.page;
    await page.route(/\/perfimg\//, (r) => host.handle(r));
    page.on('requestfailed', (req) => host.failed(req));
    await page.getByTestId('screen-library').waitFor({ timeout: 20_000 });
    const skip = page.getByTestId('onboarding-skip');
    if (await skip.isVisible().catch(() => false)) await skip.click();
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
    // The first screen has arrived (opening is not what this measures), then a moment like a reader's first look.
    await page.waitForFunction(() => {
      const sc = [...document.querySelectorAll<HTMLElement>('[data-testid="manga-webtoon"]')].at(-1);
      if (!sc) return false;
      const vr = sc.getBoundingClientRect();
      const on = [...sc.querySelectorAll<HTMLElement>('.mg-page')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.bottom > vr.top && r.top < vr.bottom;
      });
      return on.length > 0 && on.every((e) => e instanceof HTMLImageElement && e.complete && e.naturalWidth > 0);
    }, undefined, { timeout: 15_000, polling: 50 });
    await page.waitForTimeout(1000);
    const bars = async (): Promise<boolean> => reader.evaluate((e) => e.classList.contains('bars-visible'));
    if (plan === 'auto') {
      if (!(await bars())) await page.touchscreen.tap(196, 330);
      await reader.getByTestId('manga-auto').click();
      await page.waitForFunction(() => document.querySelector('[data-testid="screen-manga-reader"]')?.getAttribute('data-auto') === 'running', undefined, { timeout: 3000 });
    } else {
      for (let i = 0; i < 4 && (await bars()); i++) {
        await page.touchscreen.tap(196, 330);
        await page.waitForTimeout(400);
      }
    }
    const r = await page.evaluate(read, [plan, ms] as [Plan, number]);
    const shown = r.entered;
    const reqs = [...host.requests.values()].reduce((a, b) => a + b, 0);
    if (shell.pageErrors.length) console.log('page errors:', shell.pageErrors);
    return {
      plan,
      seconds: r1(r.ms / 1000),
      ptPerSec: Math.round(r.scrolledPt / (r.ms / 1000)),
      chapters: r.chapters.join(' '),
      pagesShown: shown,
      emptyAtEntry: r.emptyAtEntry,
      emptyAtEntryPct: r1((100 * r.emptyAtEntry) / Math.max(1, shown)),
      emptyWaitP50: Math.round(pct(r.emptyWaits, 50)),
      emptyWaitP90: Math.round(pct(r.emptyWaits, 90)),
      blankScreenPct: r1(100 * r.blankShare),
      blankFrames: r.blankFrames,
      frames: r.frames,
      pagesRequested: host.requests.size,
      requestsPerPage: Math.round((100 * reqs) / Math.max(1, host.requests.size)) / 100,
    };
  } finally {
    await shell.close();
  }
}

const results: Record<string, unknown> = { name, net: NET };
if (!ONLY || ONLY === 'manga') {
  const pick = arg('plans', '').split(',').filter(Boolean);
  const plans = (
    [
      ['normal', 40_000],
      ['skim', 30_000],
      ['bursts', 30_000],
      ['flings', 20_000],
      ['auto', 30_000],
    ] as [Plan, number][]
  ).filter(([p]) => !pick.length || pick.includes(p));
  const manga: Record<string, unknown>[] = [];
  for (const [plan, ms] of plans) {
    for (let i = 0; i < RUNS; i++) {
      const s = await mangaRun(plan, ms);
      console.log(`manga ${plan} run ${i + 1}:`, JSON.stringify(s));
      manga.push(s);
    }
  }
  results['manga'] = manga;
  results['net'] = { profile: arg('net', 'slow'), ...NET };
  const sum: Record<string, unknown> = {};
  for (const [plan] of plans) {
    const rs = manga.filter((m) => m['plan'] === plan);
    const tot = (k: string): number => rs.reduce((a, m) => a + (m[k] as number), 0);
    sum[plan] = {
      pagesShown: tot('pagesShown'),
      emptyAtEntryPct: r1((100 * tot('emptyAtEntry')) / Math.max(1, tot('pagesShown'))),
      blankScreenPct: r1(tot('blankScreenPct') / rs.length),
      emptyWaitP90: Math.round(tot('emptyWaitP90') / rs.length),
      ptPerSec: Math.round(tot('ptPerSec') / rs.length),
      requestsPerPage: Math.round((100 * tot('requestsPerPage')) / rs.length) / 100,
    };
  }
  results['mangaSummary'] = sum;
  console.log('manga summary:', JSON.stringify(sum));
}

// ---------------------------------------------------------------- ERO

/** 0..1, fixed per text (FNV-1a): the same delays in the before and after runs. */
const unit = (text: string): number => hash(text) / 4294967296;
/** tools/time-taps.ts's simulated site: pages/lists/posts 300-900 ms, video lookups 1-3 s, every picture 200-600 ms. */
const ERO_LATENCY = { page: [300, 900], stream: [1000, 3000], image: [200, 600] } as const;
function eroLatency(url: string): number {
  if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(url)) return 0;
  const span = (k: keyof typeof ERO_LATENCY): number => Math.round(ERO_LATENCY[k][0] + unit(url) * (ERO_LATENCY[k][1] - ERO_LATENCY[k][0]));
  if (/\/api\/resolve\//.test(url)) return span('stream');
  if (/\.(png|jpe?g|webp|gif|svg|avif)(\?|$)/i.test(url)) return span('image');
  return span('page');
}

/** In the page: ms (performance.now) when `sel` inside `scope` first has `min` visible pictures (40 pt wide or more, not icons) that arrived, polled per frame. */
function picturesShown([scope, sel, min, timeout]: [string, string, number, number]): Promise<number | null> {
  const t0 = performance.now();
  return new Promise((done) => {
    const tick = (): void => {
      const root = [...document.querySelectorAll(scope)].at(-1);
      let n = 0;
      if (root)
        for (const im of root.querySelectorAll<HTMLImageElement>(sel)) {
          const r = im.getBoundingClientRect();
          if (r.bottom > 0 && r.top < innerHeight && r.width >= 40 && im.complete && im.naturalWidth > 0) n++;
        }
      if (n >= min) return done(performance.now());
      if (performance.now() - t0 > timeout) return done(null);
      requestAnimationFrame(tick);
    };
    tick();
  });
}

interface GridRun {
  entered: number;
  emptyAtEntry: number;
  blankShare: number;
  ms: number;
  scrolledPt: number;
}
/** In the page: scrolls the open source page's grid at `speed` pt/s for `ms`, measuring tiles as they come on screen. */
function scrollGrid([speed, ms]: [number, number]): Promise<GridRun> {
  const panel = [...document.querySelectorAll<HTMLElement>('.tn-v.is-open:not(.is-embedded)')].at(-1);
  const sc = panel?.querySelector<HTMLElement>('.body');
  if (!sc) throw new Error('no source page open');
  const seen = new Set<Element>();
  let entered = 0;
  let empty = 0;
  let blank = 0;
  let frames = 0;
  const t0 = performance.now();
  const top0 = sc.scrollTop;
  let last = 0;
  return new Promise((done) => {
    const tick = (t: number): void => {
      frames++;
      const vr = sc.getBoundingClientRect();
      let b = 0;
      let area = 0;
      for (const tile of sc.querySelectorAll<HTMLElement>('.tn-m-grid .tn-m-tile[data-post]')) {
        const r = tile.getBoundingClientRect();
        if (r.bottom <= vr.top || r.top >= vr.bottom) continue;
        const im = tile.querySelector('img');
        const has = !!im && im.complete && im.naturalWidth > 0;
        const vis = (Math.min(r.bottom, vr.bottom) - Math.max(r.top, vr.top)) * r.width;
        area += vis;
        if (!has) b += vis;
        if (!seen.has(tile)) {
          seen.add(tile);
          entered++;
          if (!has) empty++;
        }
      }
      blank += area ? b / area : 0;
      if (last) sc.scrollTop += Math.round((speed * Math.min(100, t - last)) / 1000);
      last = t;
      if (t - t0 < ms) requestAnimationFrame(tick);
      else done({ entered, emptyAtEntry: empty, blankShare: blank / Math.max(1, frames), ms: Math.round(t - t0), scrolledPt: Math.round(sc.scrollTop - top0) });
    };
    requestAnimationFrame(tick);
  });
}

async function eroRun(): Promise<Record<string, unknown>> {
  const { CrawlEnv } = await import('../tests/crawler/env.ts');
  const { installVideoSim } = await import('../tests/crawler/video-sim.ts');
  const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 7, device: { viewport: { width: 393, height: 852 }, safe: { top: 59, bottom: 34, left: 0, right: 0 } }, latency: eroLatency, siteHttp: true, distinctCovers: true, imageCache: false });
  await env.prepare();
  await env.launch();
  const r: Record<string, unknown> = {};
  try {
    await env.reset();
    const page = env.page;
    const pane = '.section-pane.is-active';
    const PANEL = '.tn-v.is-open:not(.is-embedded)';
    const closeSheets = async (): Promise<void> => {
      for (let k = 0; k < 3; k++) {
        const c = page.locator('[data-testid="sheet-close"]:visible, [data-testid="onboarding-skip"]:visible').first();
        if (!(await c.count())) break;
        await c.click({ timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(300);
      }
      await page.waitForFunction(() => !document.querySelector('#overlay-root .sheet-wrap'), undefined, { timeout: 5000 }).catch(() => undefined);
    };
    await page.waitForTimeout(1500);
    await closeSheets();
    // A fresh install opened on ERO: navigation start → 4 pictures on Home's screen.
    await page.evaluate(() => localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ section: 'ero' })));
    await env.coldStart();
    await installVideoSim(page, { metaMs: 250, frameMs: 150 });
    // (What's New opens over it on a fresh install; the pictures under it load all the same.)
    r['homeFirstTilesMs'] = await page.evaluate(picturesShown, [`${pane} [data-testid="screen-ero"]`, 'img', 4, 20_000] as [string, string, number, number]).then((t) => (t === null ? null : Math.round(t)));
    await page.locator('[data-testid="whats-new"]').waitFor({ timeout: 4000 }).catch(() => undefined);
    await closeSheets();
    await page.waitForTimeout(1000);
    // Home › a source page: the tap → its grid's first 4 tiles with pictures.
    const card = page.locator(`${pane} [data-media-src="qa-gallery-one"]`).first();
    await card.waitFor({ timeout: 15_000 });
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    const box = await card.boundingBox();
    if (!box) throw new Error('no source card');
    const t0 = await page.evaluate(() => performance.now());
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // (Its first screen: the shelves' tiles, then the grid below.)
    const t1 = await page.evaluate(picturesShown, [PANEL, '.tn-m-tile img', 2, 20_000] as [string, string, number, number]);
    r['sourceFirstTilesMs'] = t1 === null ? null : Math.round(t1 - t0);
    await page.waitForTimeout(1500);
    // Scrolling down the page fast (it pages in more as it goes): grid tiles that came on screen without their picture.
    const g = await page.evaluate(scrollGrid, [3000, 3000] as [number, number]);
    r['gridScroll'] = { ...g, emptyAtEntryPct: r1((100 * g.emptyAtEntry) / Math.max(1, g.entered)), blankPct: r1(100 * g.blankShare) };
    const vids = page.locator(`${PANEL} .tn-m-grid .tn-m-tile[data-post][aria-label*=", video"]`);
    /** Video tile `i` of the grid scrolled to the middle of the screen; its centre. */
    const tileAt = async (i: number): Promise<{ x: number; y: number }> => {
      await vids.nth(i).evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(50);
      const b = await vids.nth(i).boundingBox();
      if (!b) throw new Error('no video tile');
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    };
    /** When a video matching `sel` (not a closing preview's) is on screen with its first frame; where it is. */
    const firstFrame = (sel: string, timeout: number): Promise<[number, string] | null> =>
      page.evaluate(
        ([q, ms]) =>
          new Promise<[number, string] | null>((done) => {
            const a = performance.now();
            const tick = (): void => {
              const v = [...document.querySelectorAll<HTMLVideoElement>(q)].find((x) => {
                const rr = x.getBoundingClientRect();
                return rr.bottom > 0 && rr.top < innerHeight && x.readyState >= 2 && (q.includes('peek') || !x.closest('.tn-m-peek'));
              });
              if (v) return done([performance.now(), (v.parentElement?.className ?? '') + ' < ' + (v.parentElement?.parentElement?.className ?? '')]);
              if (performance.now() - a > ms) return done(null);
              requestAnimationFrame(tick);
            };
            tick();
          }),
        [sel, timeout] as [string, number],
      );
    // A video tile scrolled to, held at once (0.6 s later: before the dwell's look-ahead, tile-prefetch.ts):
    // press → the preview's video shows its first frame.
    {
      const at = await tileAt(4);
      await page.waitForTimeout(600);
      await page.mouse.move(at.x, at.y);
      const p0 = await page.evaluate(() => performance.now());
      await page.mouse.down();
      const p1 = await firstFrame('.tn-m-peek video', 12_000);
      r['previewFirstFrameMs'] = p1 === null ? null : Math.round(p1[0] - p0);
      // Slide off the card and let go: nothing opens.
      await page.mouse.move(5, 5, { steps: 4 });
      await page.mouse.up();
      await page.waitForTimeout(800);
    }
    // Another video tile scrolled to, a look (2.5 s), then a tap like a finger's (down, 120 ms, up) → its first
    // video frame wherever it opens (the post's player or the feed).
    {
      const at = await tileAt(9);
      await page.waitForTimeout(2500);
      await page.mouse.move(at.x, at.y);
      const p0 = await page.evaluate(() => performance.now());
      await page.mouse.down();
      await page.waitForTimeout(120);
      await page.mouse.up();
      const p1 = await firstFrame('video', 15_000);
      r['tapFirstFrameMs'] = p1 === null ? null : Math.round(p1[0] - p0);
      r['tapOpened'] = p1?.[1] ?? null;
    }
    if (env.pageErrors.length) r['pageErrors'] = env.pageErrors.slice(0, 5);
  } finally {
    await env.close();
  }
  return r;
}

if (!ONLY || ONLY === 'ero') {
  const ero: Record<string, unknown>[] = [];
  for (let i = 0; i < RUNS; i++) {
    const s = await eroRun();
    console.log(`ero run ${i + 1}:`, JSON.stringify(s));
    ero.push(s);
  }
  results['ero'] = ero;
  const med = (k: string): number | null => {
    const xs = ero.map((e) => e[k]).filter((x): x is number => typeof x === 'number');
    return xs.length ? (xs.sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] as number) : null;
  };
  const grids = ero.map((e) => e['gridScroll'] as GridRun & { blankPct: number });
  const tot = (k: 'entered' | 'emptyAtEntry'): number => grids.reduce((a, x) => a + x[k], 0);
  const sum = {
    homeFirstTilesMs: med('homeFirstTilesMs'),
    sourceFirstTilesMs: med('sourceFirstTilesMs'),
    gridTilesEmptyAtEntryPct: r1((100 * tot('emptyAtEntry')) / Math.max(1, tot('entered'))),
    gridBlankPct: r1(grids.reduce((a, x) => a + x.blankPct, 0) / Math.max(1, grids.length)),
    previewFirstFrameMs: med('previewFirstFrameMs'),
    tapFirstFrameMs: med('tapFirstFrameMs'),
  };
  results['eroSummary'] = sum;
  console.log('ero summary (medians):', JSON.stringify(sum));
}

writeFileSync(path.join(out, `loading-${name}.json`), JSON.stringify(results, null, 2));
