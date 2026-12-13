// Tap timing with a realistic network (demo mode only, never a real site): the built UI + core (tests/crawler/env.ts:
// the seeded synthetic library, fake galleries, demo Manhwa/Anime) in Playwright WebKit at iPhone 16 size (393×852),
// headless. Unlike tools/perf-ui.ts (no latency: the app's own work only), every site answer here takes as long as a
// real one would, so a cache that saves a trip to the site shows what it saves:
//
//   site page / list / post (galleries, Web Novels pages, Manhwa/Anime calls)   300-900 ms
//   video stream lookup (gallery resolveVideo, anime episode streams)            1000-3000 ms
//   picture (covers, photos, chapter images)                                     200-600 ms, the first time only:
//     a picture already shown comes at once afterwards, also after a relaunch, like the phone's picture caches
//     (WebKit's disk cache, the tile relay's): Playwright's routing turns the page's own cache off; --no-image-cache
//     makes every picture wait (a fresh install's first launch starts with none kept either way)
//   app-local calls (library, history, settings)                                 no delay
// Delays are fixed per address (a hash), so before/after runs see the same site.
//
// Each tap is timed from the input event to "usable" (the first animation frame where the screen shows its real
// content: tools/perf-probe.ts), in three states:
//   first    = right after a fresh launch on a fresh install (nothing kept: the first visit ever);
//   warm     = again in the same session (median of the repeats);
//   relaunch = the app killed and reopened an hour later (memory gone, files kept), then the same tap.
//
//   node tools/time-taps.ts [--no-build] [--www=<dir>] [--runs=5] [--only=<regex>] [--out=docs/perf/2026-12-12]
//                           [--name=TIMINGS] [--no-image-cache] [--debug]
// Writes <out>/<name>.md and <out>/<name>.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { buildAll } from './build.ts';
import { CrawlEnv } from '../tests/crawler/env.ts';
import { perfProbe } from './perf-probe.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const RUNS = Math.max(2, Number(arg('runs', '5')));
const out = path.resolve(root, arg('out', path.join('docs', 'perf', '2026-12-12')));
const name = arg('name', 'TIMINGS');
const only = arg('only', '') ? new RegExp(arg('only', '')) : null;
const wwwArg = arg('www', '');
const www = wwwArg ? path.resolve(root, wwwArg) : path.join(root, '.cache', 'time-taps-www');
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build') && !wwwArg) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

// ---------------------------------------------------------------------------------------------------------------
// The simulated network.

/** 0..1, fixed per text (FNV-1a). */
function unit(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0) / 4294967296;
}
export const LATENCY = { page: [300, 900], stream: [1000, 3000], image: [200, 600] } as const;
const span = (k: keyof typeof LATENCY, key: string): number => Math.round(LATENCY[k][0] + unit(key) * (LATENCY[k][1] - LATENCY[k][0]));
function latency(url: string): number {
  if (/^https?:\/\/(127\.0\.0\.1|localhost)/.test(url)) return 0;
  if (/\/api\/resolve\//.test(url)) return span('stream', url);
  if (/\.(png|jpe?g|webp|gif|svg|avif)(\?|$)/i.test(url)) return span('image', url);
  return span('page', url);
}
/** The demo Manhwa/Anime sources answer in the page: their site calls get the same delays (by call, per run order). */
const DEMO_DELAY = `function (what, ms) {
  var site = /^manga\\.(list|search|details|chapters|pages|chapterCount|home|genre|discover|latest|popular)/.test(what) || what === 'anime.page';
  var n = (window.__ttN = (window.__ttN || 0) + 1);
  var u = ((n * 2654435761) >>> 0) / 4294967296;
  if (what === 'anime.stream') return Math.round(${LATENCY.stream[0]} + u * ${LATENCY.stream[1] - LATENCY.stream[0]});
  return site ? Math.round(${LATENCY.page[0]} + u * ${LATENCY.page[1] - LATENCY.page[0]}) : 0;
}`;

const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 7, device: { viewport: { width: 393, height: 852 }, safe: { top: 59, bottom: 34, left: 0, right: 0 } }, latency, siteHttp: true, imageCache: !args.includes('--no-image-cache') });
await env.prepare();
await env.launch();
await env.page.addInitScript(perfProbe(`{ demoDelay: ${DEMO_DELAY} }`));
const page: Page = env.page;

// ---------------------------------------------------------------------------------------------------------------
// Probe glue.

interface Pred {
  scope: string;
  sel?: string;
  min?: number;
  layers?: number;
  allowLoading?: boolean;
  /** `sel` matches count anywhere in the scope, also below the fold (a list under a header). */
  anywhere?: boolean;
}
type P = { input: number; hit: number; calls: { method: string; t: number; ms: number }[] };
const perf = <T>(f: (p: P & { arm(p: Pred, cold?: boolean): void; disarm(): void }) => T): Promise<T> =>
  page.evaluate<T>(`(${f.toString()})(window.__perf)`);

async function arm(pred: Pred): Promise<void> {
  await page.evaluate((p) => {
    const w = window as unknown as { __perf: { calls: unknown[]; arm(p: unknown): void } };
    w.__perf.calls = [];
    w.__perf.arm(p);
  }, pred);
}
interface Sample {
  ms: number | null;
  calls: string[];
}
async function collect(timeoutMs = 20_000): Promise<Sample> {
  const t0 = Date.now();
  let s = await perf((p) => ({ input: p.input, hit: p.hit }));
  while (!s.hit && Date.now() - t0 < timeoutMs) {
    await sleep(20);
    s = await perf((p) => ({ input: p.input, hit: p.hit }));
  }
  const calls = await perf((p) => p.calls.filter((c) => c.t >= p.input - 1).map((c) => `${c.method} ${Math.round(c.ms)}ms`));
  await perf((p) => p.disarm());
  return { ms: s.hit && s.input ? Math.round((s.hit - s.input) * 10) / 10 : null, calls };
}

const tid = (id: string): string => `[data-testid="${id}"]`;
const TOP = '.nav-root > .layer:last-child';
const PANE = '.section-pane.is-active > .tab-pane.is-active, .section-pane.is-active .tn-ero-pane.is-active';
const PANEL = '.tn-v.is-open:not(.is-embedded)';
const EHOME = `.section-pane.is-active ${tid('screen-ero')}`;
const FEED = '.tn-m-feedv.is-open';
const layers = (): Promise<number> => page.locator('.nav-root > .layer').count();
async function settle(ms = 300): Promise<void> {
  await page.waitForFunction(() => !document.querySelector('.nav-root.is-animating'), undefined, { timeout: 5000 }).catch(() => undefined);
  await sleep(ms);
}
async function closeSheets(): Promise<void> {
  for (let k = 0; k < 3; k++) {
    const close = page.locator(`${tid('sheet-close')}:visible, ${tid('onboarding-skip')}:visible`).first();
    if (!(await close.count())) break;
    await close.click({ timeout: 2000 }).catch(() => undefined);
    await sleep(300);
  }
}
async function closePanels(): Promise<void> {
  for (let k = 0; k < 6; k++) {
    const close = page.locator(`${FEED} [data-fclose], .tn-pv.is-open [data-pvclose], .tn-pv.is-open [data-act="close"], .tn-v.is-open:not(.is-embedded) .hd [data-act="close"]`).last();
    if (!(await close.count())) break;
    await close.click({ timeout: 2000 }).catch(() => undefined);
    await sleep(350);
  }
  for (let k = 0; k < 3 && (await page.locator('.tn-v.is-open:not(.is-embedded), .tn-pv.is-open').count()); k++) {
    await page.keyboard.press('Escape');
    await sleep(300);
  }
}
async function back(): Promise<void> {
  if ((await layers()) <= 1) return;
  for (const [btn, body] of [['reader-back', 'reader-scroll'], ['manga-reader-back', 'manga-reader']] as const) {
    if ((await page.locator(`${TOP} ${tid(btn)}`).count()) && !(await page.locator(`${TOP} ${tid(btn)}`).isVisible().catch(() => false)))
      await page.locator(`${TOP} ${tid(body)}`).first().click({ position: { x: 196, y: 420 }, timeout: 2000 }).catch(() => undefined);
  }
  await page.locator(`${TOP} ${tid('nav-back')}, ${TOP} ${tid('reader-back')}, ${TOP} ${tid('manga-reader-back')}, ${TOP} ${tid('anime-player-close')}, ${TOP} [data-act="close"]`).first().click({ timeout: 3000 }).catch(() => undefined);
  await settle();
}
async function toRoot(): Promise<void> {
  await closeSheets();
  await closePanels();
  for (let k = 0; k < 6 && (await layers()) > 1; k++) await back();
  await closePanels();
}
async function section(id: string): Promise<void> {
  await toRoot();
  if ((await page.locator(`.section-pane.is-active[data-section="${id}"]`).count()) === 0) {
    if (await page.locator('.sb-sections.is-off').count()) await page.locator(tid('section-switcher')).click();
    await sleep(150);
    await page.locator(tid(`section-${id}`)).click();
    await page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
  }
  await settle(300);
}
const click = (sel: string, nth = 0) => async (): Promise<void> => {
  await page.locator(sel).nth(nth).click({ timeout: 10_000 });
};

// ---------------------------------------------------------------------------------------------------------------
// Launch states.

/** A fresh install (the seeded store, nothing kept) opened on `sec`; resolves once the page started loading. */
async function freshLaunch(sec: string, pred?: Pred): Promise<void> {
  await onSection(sec);
  await page.evaluate(({ s, p }) => {
    localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ section: s }));
    if (p) localStorage.setItem('perf.cold', JSON.stringify(p));
  }, { s: sec, p: pred ?? null });
  await env.coldStart();
}
/** The app saves its section as the page goes away, so it is switched there first (else it reopens where it was). */
async function onSection(sec: string): Promise<void> {
  if ((await page.locator('.section-pane.is-active').count()) === 0) return;
  await section(sec).catch(() => undefined);
}
/** The app killed and reopened `advanceMs` later: memory gone, the core's files kept. */
async function relaunch(sec: string, pred?: Pred, advanceMs = 3_600_000): Promise<void> {
  await onSection(sec);
  await sleep(2200); // the core writes its kept results 1.5 s after the last change (result-cache WRITE_DELAY_MS)
  await page.evaluate(({ s, p }) => {
    localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ section: s }));
    if (p) localStorage.setItem('perf.cold', JSON.stringify(p));
  }, { s: sec, p: pred ?? null });
  await env.coldStart({ keepStore: true, advanceMs });
}
async function ready(sec: string): Promise<void> {
  await page.locator(`.section-pane.is-active[data-section="${sec}"]`).first().waitFor({ timeout: 20_000 });
  await settle(400);
  await closeSheets();
}

// ---------------------------------------------------------------------------------------------------------------
// Scenarios.

interface Scenario {
  id: string;
  label: string;
  sec: string;
  /** From the section's home to where the tap starts (unmeasured). */
  setup: () => Promise<void>;
  act: () => Promise<void>;
  until: Pred;
  /** Also time it after a relaunch an hour later. */
  relaunch?: boolean;
}
interface Row {
  id: string;
  label: string;
  first: number[];
  warm: number[];
  relaunch: number[];
  calls: string[];
  error?: string;
}
const rows: Row[] = [];

async function once(sc: Scenario, state: 'first' | 'warm' | 'relaunch', row: Row): Promise<void> {
  if (state === 'first') {
    await freshLaunch(sc.sec);
    await ready(sc.sec);
  } else if (state === 'relaunch') {
    await relaunch(sc.sec);
    await ready(sc.sec);
  } else await section(sc.sec);
  await sc.setup();
  await arm(sc.until);
  await sc.act();
  const s = await collect();
  if (s.ms === null) throw new Error('content never showed');
  row[state].push(s.ms);
  if (state === 'first' && !row.calls.length) row.calls = s.calls;
  await toRoot();
}

async function run(sc: Scenario): Promise<void> {
  if (only && !only.test(sc.id)) return;
  const row: Row = { id: sc.id, label: sc.label, first: [], warm: [], relaunch: [], calls: [] };
  rows.push(row);
  try {
    for (let i = 0; i < RUNS; i++) {
      await once(sc, 'first', row);
      // Warm: the same tap again in this session.
      await once(sc, 'warm', row);
      if (sc.relaunch) await once(sc, 'relaunch', row);
    }
  } catch (err) {
    row.error = String(err).split('\n')[0]?.slice(0, 200);
    if (args.includes('--debug'))
      console.log(await page.evaluate(() => [...document.querySelectorAll('.tn-v.is-open, .tn-pv, .tn-m-feedv.is-open, #overlay-root > *, .nav-root > .layer:last-child')].map((e) => (e as HTMLElement).outerHTML.slice(0, 600)).join('\n---\n')));
    await perf((p) => p.disarm()).catch(() => undefined);
    await toRoot().catch(() => undefined);
  }
  console.log(`${sc.id.padEnd(28)} first ${fmt(med(row.first))} warm ${fmt(med(row.warm))} relaunch ${fmt(med(row.relaunch))}${row.error ? `  ! ${row.error}` : ''}`);
}

/** Cold launches: navigation start → usable home, fresh install vs reopened an hour later. */
async function launchRow(id: string, label: string, sec: string, pred: Pred): Promise<void> {
  if (only && !only.test(id)) return;
  const row: Row = { id, label, first: [], warm: [], relaunch: [], calls: [] };
  rows.push(row);
  try {
    for (let i = 0; i < RUNS; i++) {
      await freshLaunch(sec, pred);
      const a = await collect();
      if (a.ms === null) throw new Error('first: content never showed');
      row.first.push(a.ms);
      if (!row.calls.length) row.calls = a.calls;
      await sleep(1500);
      await relaunch(sec, pred);
      const b = await collect();
      if (b.ms === null) throw new Error('relaunch: content never showed');
      row.relaunch.push(b.ms);
      if (args.includes('--debug')) console.log(`  relaunch ${b.ms} ms: ${b.calls.join(', ')}`);
      await closeSheets();
    }
  } catch (err) {
    row.error = String(err).split('\n')[0]?.slice(0, 200);
  }
  console.log(`${id.padEnd(28)} first ${fmt(med(row.first))} relaunch ${fmt(med(row.relaunch))}${row.error ? `  ! ${row.error}` : ''}`);
}

const med = (xs: number[]): number | null => (xs.length ? (xs.slice().sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] as number) : null);
const p90 = (xs: number[]): number | null => (xs.length ? (xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(xs.length * 0.9) - 1)] as number) : null);
const fmt = (n: number | null): string => (n === null ? '    -   ' : `${n.toFixed(0).padStart(6)}ms`);

// First launch: What's New / onboarding dismissed once (their flags stay in localStorage).
await env.reset();
await sleep(1500);
await closeSheets();

const HOME: Record<string, Pred> = {
  novels: { scope: PANE, sel: `${tid('library-grid')} .grid-hit`, min: 1 },
  manhwa: { scope: PANE, sel: `${tid('manga-library-grid')} .grid-hit`, min: 2 },
  anime: { scope: PANE, sel: tid('screen-anime-library') },
  // ERO Home is usable when the Watch card holds the newest video (from the sources' newest posts, like the grid below
  // it), not its placeholder.
  ero: { scope: PANE, sel: '[data-eh="deck"] .c.front:not(.skel) img', min: 1, allowLoading: true },
  settings: { scope: '.section-pane.is-active', sel: tid('settings-novels') },
};

await launchRow('launch-novels', 'Cold launch → Web Novels Library', 'novels', HOME.novels as Pred);
await launchRow('launch-ero', 'Cold launch → ERO Home (grid of newest posts)', 'ero', HOME.ero as Pred);
await launchRow('launch-manhwa', 'Cold launch → Manhwa Library', 'manhwa', HOME.manhwa as Pred);

for (const [from, to] of [['novels', 'manhwa'], ['manhwa', 'anime'], ['anime', 'ero'], ['ero', 'settings'], ['settings', 'novels']] as const)
  await run({
    id: `switch-${to}`,
    label: `Section switch ${from} → ${to}`,
    sec: from,
    setup: async () => {
      if (await page.locator('.sb-sections.is-off').count()) await page.locator(tid('section-switcher')).click();
      await sleep(200);
    },
    act: click(tid(`section-${to}`)),
    until: HOME[to] as Pred,
    // ERO's Home reads the sites: also timed in an app reopened an hour later.
    relaunch: to === 'ero',
  });

// ---- ERO
await run({
  id: 'ero-home-tab',
  label: 'ERO: Saved tab → Home tab',
  sec: 'ero',
  setup: async () => {
    await page.locator(tid('ero-tab-saved')).click();
    await settle(400);
  },
  act: click(tid('ero-tab-home')),
  until: HOME.ero as Pred,
});
await run({
  id: 'ero-source',
  label: 'ERO: Home › source page (grid)',
  sec: 'ero',
  setup: () => page.locator(`${EHOME} [data-media-src="qa-gallery-one"]`).waitFor({ timeout: 10_000 }),
  act: click(`${EHOME} [data-media-src="qa-gallery-one"]`),
  until: { scope: PANEL, sel: '.tn-m-tile[data-post]:not(.skel)', min: 4, allowLoading: true, anywhere: true },
  relaunch: true,
});
const openSource = async (): Promise<void> => {
  await page.locator(`${EHOME} [data-media-src="qa-gallery-one"]`).click({ timeout: 10_000 });
  await page.locator(`${PANEL} .tn-m-tile[data-post]`).first().waitFor({ timeout: 15_000 });
  await settle(500);
};
const photoTile = `${PANEL} .tn-m-grid .tn-m-tile[data-post]:not([aria-label*="video"])`;
await run({
  id: 'ero-post',
  label: 'ERO: source page › photo post (photos)',
  sec: 'ero',
  setup: openSource,
  act: click(photoTile),
  until: { scope: '.tn-v.is-open:not(.is-embedded):last-of-type', sel: 'img.is-in, img[data-in]', min: 2, allowLoading: true },
  relaunch: true,
});
await run({
  id: 'ero-photo-viewer',
  label: 'ERO: post page › photo viewer',
  sec: 'ero',
  setup: async () => {
    await openSource();
    await page.locator(photoTile).first().click();
    await page.locator('.tn-v.is-open:not(.is-embedded):last-of-type [data-photos] img.is-in').first().waitFor({ timeout: 15_000 });
    await settle(500);
    await page.evaluate(() => {
      for (const i of document.querySelectorAll('img')) i.setAttribute('data-tt-old', '1');
    });
  },
  act: click('.tn-v.is-open:not(.is-embedded):last-of-type [data-photos] img.is-in', 2),
  // A new full-size picture on screen, decoded.
  until: { scope: 'body', sel: 'img:not([data-tt-old])', min: 1, allowLoading: true },
});
await run({
  id: 'ero-feed',
  label: 'ERO: Home › Play (Watch feed, first video ready)',
  sec: 'ero',
  setup: async () => {
    await page.locator(`${EHOME} ${tid('ero-home-play')}`).waitFor({ timeout: 10_000 });
    await sleep(3000); // he looks at Home a moment before tapping Play (same wait in the before and after runs)
  },
  act: click(`${EHOME} ${tid('ero-home-play')}`),
  // The slide on screen (the feed reopens where it was left) has its video address: the stream lookup is done.
  until: { scope: FEED, sel: '[data-slide] > video[src]', min: 1, allowLoading: true },
  relaunch: true,
});
await run({
  id: 'ero-feed-next',
  label: 'ERO: Watch feed › swipe to the next video (ready)',
  sec: 'ero',
  setup: async () => {
    await page.locator(`${EHOME} ${tid('ero-home-play')}`).click({ timeout: 10_000 });
    await page.waitForFunction((q) => [...document.querySelectorAll(q)].some((v) => { const r = v.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; }), `${FEED} [data-slide] > video[src]`, { timeout: 20_000 });
    await sleep(2500); // a viewer watches a moment before swiping (the next reel is warmed meanwhile)
    // The next slide is marked so only it can satisfy the predicate.
    await page.locator(`${FEED} [data-feed]`).evaluate((f) => {
      const i = Math.round(f.scrollTop / Math.max(1, f.clientHeight));
      for (const s of f.querySelectorAll('[data-slide]')) s.toggleAttribute('data-tt-next', Number(s.getAttribute('data-slide')) === i + 1);
    });
  },
  act: async () => {
    await page.mouse.move(196, 500);
    await page.mouse.down();
    await page.locator(`${FEED} [data-feed]`).evaluate((f) => f.scrollTo({ top: f.scrollTop + f.clientHeight }));
    await page.mouse.up();
  },
  until: { scope: FEED, sel: '[data-tt-next] > video[src]', min: 1, allowLoading: true },
});
await run({
  id: 'ero-search',
  label: 'ERO: Search All "night" (results)',
  sec: 'ero',
  setup: async () => {
    await page.locator(`${EHOME} ${tid('gallery-search')}`).click({ timeout: 10_000 });
    await page.locator(`${PANEL} input`).first().waitFor({ timeout: 5000 });
    await page.locator(`${PANEL} input`).first().fill('night');
  },
  act: () => page.locator(`${PANEL} input`).first().press('Enter'),
  until: { scope: PANEL, sel: '.tn-m-tile[data-post]:not(.skel)', min: 2, allowLoading: true, anywhere: true },
});
await run({
  id: 'ero-genre',
  label: 'ERO: Home › genre page (grid)',
  sec: 'ero',
  setup: () => page.locator(`${EHOME} [data-ehgen]`).first().waitFor({ timeout: 15_000 }),
  act: click(`${EHOME} [data-ehgen]`),
  until: { scope: PANEL, sel: '.tn-m-tile[data-post]:not(.skel)', min: 2, allowLoading: true, anywhere: true },
  relaunch: true,
});
for (const [id, tab, sel] of [
  ['ero-saved', 'ero-tab-saved', '.tn-m-tile, .tn-m-empty'],
  ['ero-history', 'ero-tab-recent', '.tn-m-hrow, .tn-m-tile, .tn-m-empty'],
] as const)
  await run({
    id,
    label: `ERO: Home → ${tab.replace('ero-tab-', '')} tab (grid)`,
    sec: 'ero',
    setup: async () => {
      await page.locator(tid('ero-tab-home')).click();
      await settle(300);
    },
    act: click(tid(tab)),
    until: { scope: PANE, sel, min: 1 },
  });
await run({
  id: 'ero-liked',
  label: 'ERO: Saved › Liked (grid)',
  sec: 'ero',
  setup: async () => {
    await page.locator(tid('ero-tab-saved')).click();
    await settle(400);
  },
  act: click(tid('saved-liked')),
  until: { scope: PANE, sel: '.tn-m-tile, .tn-m-empty, [data-testid="taste-liked"]', min: 1 },
});
await run({
  id: 'ero-back',
  label: 'ERO: source page → back to Home',
  sec: 'ero',
  setup: openSource,
  act: click(`${PANEL} .hd [data-act="close"]`),
  until: { scope: EHOME, sel: '.tn-eh-grid .tn-eh-tile[data-skey]', min: 3, allowLoading: true },
});

// ---- Web Novels
const novelLib = `.section-pane.is-active ${tid('library-grid')} .grid-hit`;
await run({
  id: 'novel-series',
  label: 'Web Novels: Library tile → series page (chapters)',
  sec: 'novels',
  setup: () => Promise.resolve(),
  act: click(novelLib),
  until: { scope: TOP, sel: tid('chapter-row'), min: 2, anywhere: true },
  relaunch: true,
});
const openNovel = async (): Promise<void> => {
  await page.locator(novelLib).first().click();
  await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor({ timeout: 15_000 });
  await settle();
};
await run({
  id: 'novel-chapter',
  label: 'Web Novels: series page → chapter (text)',
  sec: 'novels',
  setup: openNovel,
  act: click(`${TOP} ${tid('chapter-row')}`, 5),
  until: { scope: TOP, sel: `${tid('reader-body')} p`, min: 2 },
  relaunch: true,
});
await run({
  id: 'novel-next',
  label: 'Web Novels: reader → next chapter (button)',
  sec: 'novels',
  setup: async () => {
    await openNovel();
    await page.locator(`${TOP} ${tid('chapter-row')}`).nth(5).click();
    await page.locator(`${TOP} ${tid('reader-body')} p`).first().waitFor({ timeout: 15_000 });
    await sleep(1500);
    // Only the chapter on screen is marked: a next chapter already read ahead and mounted counts as soon as it shows.
    await page.evaluate(() => {
      for (const c of document.querySelectorAll('.nav-root > .layer:last-child .rd-chapter')) {
        const r = c.getBoundingClientRect();
        if (r.top < innerHeight && r.bottom > 0) c.setAttribute('data-perf-old', '1');
      }
    });
    if (!(await page.locator(`${TOP} ${tid('reader-next')}`).isVisible().catch(() => false))) await page.locator(`${TOP} ${tid('reader-scroll')}`).click({ position: { x: 196, y: 400 } }).catch(() => undefined);
    await sleep(300);
  },
  act: click(`${TOP} ${tid('reader-next')}`),
  until: { scope: TOP, sel: `.rd-chapter:not([data-perf-old]) ${tid('reader-body')} p`, min: 2, allowLoading: true },
});
await run({
  id: 'novel-search',
  label: 'Web Novels: Browse › search all sources (results)',
  sec: 'novels',
  setup: async () => {
    await page.locator(tid('tab-browse')).click();
    await settle();
    await page.locator(`.section-pane.is-active ${tid('novel-browse-search')}`).fill('the');
  },
  act: () => page.locator(`.section-pane.is-active ${tid('novel-browse-search')}`).press('Enter'),
  // A source's row has answered with results (library matches show first, from the phone).
  until: { scope: TOP, sel: '.gs-section[data-status="ok"]', min: 1, allowLoading: true },
});
await run({
  id: 'novel-source',
  label: 'Web Novels: Browse › source page (grid)',
  sec: 'novels',
  setup: async () => {
    await page.locator(tid('tab-browse')).click();
    await settle();
  },
  act: click(`.section-pane.is-active ${tid('source-demo-library')}`),
  until: { scope: TOP, sel: '.grid-hit', min: 4 },
  relaunch: true,
});
await run({
  id: 'novel-back',
  label: 'Web Novels: series page → back to Library',
  sec: 'novels',
  setup: openNovel,
  act: click(`${TOP} ${tid('nav-back')}`),
  until: { ...(HOME.novels as Pred), layers: 1 },
});

// ---- Manhwa (demo sources answer in the page: the core's caches don't apply to them)
const mangaLib = `.section-pane.is-active ${tid('manga-library-grid')} .grid-hit`;
await run({
  id: 'manga-series',
  label: 'Manhwa: Library tile → series page (chapters)',
  sec: 'manhwa',
  setup: async () => {
    await page.locator(tid('manga-tab-library')).click();
    await settle();
  },
  act: click(mangaLib),
  until: { scope: TOP, sel: tid('manga-chapter-row'), min: 2 },
});
const openManga = async (): Promise<void> => {
  await page.locator(tid('manga-tab-library')).click();
  await settle();
  await page.locator(mangaLib).first().click();
  await page.locator(`${TOP} ${tid('manga-resume')}`).waitFor({ timeout: 15_000 });
  await settle();
};
await run({
  id: 'manga-chapter',
  label: 'Manhwa: series → reader (first page image)',
  sec: 'manhwa',
  setup: openManga,
  act: click(`${TOP} ${tid('manga-resume')}`),
  until: { scope: TOP, sel: 'img', min: 1 },
});
await run({
  id: 'manga-next',
  label: 'Manhwa: reader → next chapter (first page image)',
  sec: 'manhwa',
  setup: async () => {
    await openManga();
    await page.locator(`${TOP} ${tid('manga-resume')}`).click();
    await page.locator(`${TOP} img`).first().waitFor({ timeout: 15_000 });
    await sleep(1500);
    await page.evaluate(() => {
      for (const i of document.querySelectorAll('.nav-root > .layer:last-child img')) i.setAttribute('data-perf-old', '1');
    });
    if (!(await page.locator(`${TOP} ${tid('manga-reader-next')}`).isVisible().catch(() => false))) await page.locator(`${TOP} ${tid('manga-reader')}`).first().click({ position: { x: 196, y: 420 } }).catch(() => undefined);
    await sleep(300);
  },
  act: click(`${TOP} ${tid('manga-reader-next')}`),
  until: { scope: TOP, sel: 'img:not([data-perf-old])', min: 1 },
});
await run({
  id: 'manga-back',
  label: 'Manhwa: series page → back to Library',
  sec: 'manhwa',
  setup: openManga,
  act: click(`${TOP} ${tid('nav-back')}`),
  until: { ...(HOME.manhwa as Pred), layers: 1 },
});

// ---- Anime (demo sources answer in the page)
await run({
  id: 'anime-series',
  label: 'Anime: Browse tile → series page (episodes)',
  sec: 'anime',
  setup: async () => {
    await page.locator(tid('anime-tab-browse')).click();
    await page.locator('.section-pane.is-active .tab-pane.is-active .grid-hit, .section-pane.is-active .tab-pane.is-active [data-testid^="discover-hero-info"]').first().waitFor({ timeout: 15_000 });
    await settle(400);
  },
  act: click('.section-pane.is-active .tab-pane.is-active .grid-hit, .section-pane.is-active .tab-pane.is-active [data-testid^="discover-hero-info"]'),
  until: { scope: TOP, sel: tid('anime-episode-row'), min: 1 },
});
await run({
  id: 'anime-episode',
  label: 'Anime: series page › Play (player with stream)',
  sec: 'anime',
  setup: async () => {
    await page.locator(tid('anime-tab-browse')).click();
    await page.locator('.section-pane.is-active .tab-pane.is-active .grid-hit, .section-pane.is-active .tab-pane.is-active [data-testid^="discover-hero-info"]').first().click({ timeout: 15_000 });
    await page.locator(`${TOP} ${tid('anime-play')}`).waitFor({ timeout: 15_000 });
    await settle(400);
  },
  act: click(`${TOP} ${tid('anime-play')}`),
  until: { scope: tid('anime-player'), sel: 'video[src], [data-testid="anime-play-toggle"]', min: 1, allowLoading: true },
});

await env.close();

// ---------------------------------------------------------------------------------------------------------------
// Report.

const report = { when: new Date().toISOString(), runs: RUNS, latency: LATENCY, rows: rows.map((r) => ({ ...r, med: { first: med(r.first), warm: med(r.warm), relaunch: med(r.relaunch) }, p90: { first: p90(r.first), warm: p90(r.warm), relaunch: p90(r.relaunch) } })) };
writeFileSync(path.join(out, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);
const ms = (n: number | null): string => (n === null ? '–' : `${Math.round(n)}`);
const md = [
  `# Tap timings: ${name} (${report.when.slice(0, 16).replace('T', ' ')} UTC)`,
  '',
  `\`node tools/time-taps.ts\`: built UI + core, demo data only, Playwright WebKit 393×852, headless. Simulated site: pages/lists/posts ${LATENCY.page.join('-')} ms, video stream lookups ${LATENCY.stream.join('-')} ms, pictures ${LATENCY.image.join('-')} ms (fixed per address; ${args.includes('--no-image-cache') ? 'every time' : 'the first time only, like the phone\'s picture caches'}). ${RUNS} runs each; ms from the input event to the first frame with real content (Measured on this PC; phone numbers differ).`,
  '',
  'First = right after a fresh install launch; warm = again in the same session; relaunch = app killed and reopened an hour later (files kept).',
  '',
  '| Tap | First median | First p90 | Warm median | Warm p90 | Relaunch median | Relaunch p90 | Core calls (first) |',
  '|---|---|---|---|---|---|---|---|',
  ...report.rows.map((r) => `| ${r.label}${r.error ? ` ⚠ ${r.error}` : ''} | ${ms(r.med.first)} | ${ms(r.p90.first)} | ${ms(r.med.warm)} | ${ms(r.p90.warm)} | ${ms(r.med.relaunch)} | ${ms(r.p90.relaunch)} | ${r.calls.length} |`),
  '',
];
writeFileSync(path.join(out, `${name}.md`), md.join('\n'));
console.log(`\nwrote ${path.relative(root, path.join(out, `${name}.md`))}`);
