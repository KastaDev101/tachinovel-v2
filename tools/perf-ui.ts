// App speed baseline (demo mode, never a real site): the real built UI + core (tests/crawler/env.ts: the seeded
// synthetic library, fake web with no latency, so only the app's own work is timed) in Playwright WebKit at the
// owner's iPhone 16 size (393×852, safe areas 59 / 34). Nothing opens on screen (headless).
//
// Every timing starts at the input event the page receives (capture-phase pointerdown/mousedown/keydown, or the
// navigation start for a cold launch) and is read in the page, so Playwright's own round trips never count:
//   perceived = the first animation frame where the screen shows real content (its scope is visible, has text, no
//               skeleton/spinner left, and the scenario's content selector is on screen);
//   true      = the last DOM change or picture load before the page went quiet (700 ms with no change and no core
//               call in flight): everything has finished.
// Also recorded per scenario: core round trips (count + in-page round-trip ms), frames until content, the longest
// main-thread stall. Separate passes: scroll frame times on long lists/grids, input-to-feedback latency (press state),
// back navigation, the parse/compile cost of each script, and the core's boot work on a no-JIT engine
// (tools/perf-core.ts under `node --jitless`, like the app's JavaScriptCore without JIT).
//
//   node tools/perf-ui.ts [--no-build] [--www=<dir>] [--runs=5] [--out=docs/perf/2026-12-11] [--name=ui-baseline]
//                         [--only=<regex on scenario ids>]
// Writes <out>/<name>.json and <out>/<name>.md.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as esbuild from 'esbuild';
import type { Page } from 'playwright-core';
import { buildAll } from './build.ts';
import { CrawlEnv } from '../tests/crawler/env.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const RUNS = Math.max(2, Number(arg('runs', '5')));
const out = path.resolve(root, arg('out', path.join('docs', 'perf', '2026-12-11')));
const name = arg('name', 'ui-baseline');
const only = arg('only', '') ? new RegExp(arg('only', '')) : null;
const wwwArg = arg('www', '');
const www = wwwArg ? path.resolve(root, wwwArg) : path.join(root, '.cache', 'perf-www');
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build') && !wwwArg) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

/** iPhone 16: 393×852 pt, Dynamic Island top inset 59, home indicator 34. */
const IPHONE_16 = { viewport: { width: 393, height: 852 }, safe: { top: 59, bottom: 34, left: 0, right: 0 } };

// ---------------------------------------------------------------------------------------------------------------
// In-page probe.

/** What "real content" means for a screen. */
interface Pred {
  /** The screen's container; the last visible match counts. */
  scope: string;
  /** Visible matches inside the scope needed (default: the scope itself having text). */
  sel?: string;
  min?: number;
  /** Exactly this many `.nav-root > .layer` (back navigation). */
  layers?: number;
  /** Skeletons/spinners inside the scope are allowed (screens whose loading state is the content, e.g. a player). */
  allowLoading?: boolean;
}

const PROBE = `(function(){
  window.__TN_PERF__ = { noDemoDelay: true }; // demo Manhwa/Anime sources answer without their made-up network delay
  var P = window.__perf = { lastMut: 0, armed: null, input: 0, hit: 0, frames: [], calls: [], pending: {}, maxGap: 0, lastTick: 0, log: [] };
  var NOISY = '.tn-player, .tn-listen, .tn-open-car, .tn-car, .reader-time-left, .reader-pill';
  var LOADING = '[class*="skel"], .spinner:not(.is-static), .list-loading, .is-loading, [aria-busy="true"], .mg-lazy, .sheet-loading';
  function noisy(n){ var el = n && n.nodeType === 1 ? n : n && n.parentElement; return !!(el && el.closest && el.closest(NOISY)); }
  new MutationObserver(function(list){
    var now = performance.now();
    for (var i = 0; i < list.length; i++) { var m = list[i];
      if (m.type === 'attributes' && /^data-qa-/.test(m.attributeName)) continue;
      if (m.type === 'attributes' && m.attributeName === 'class' && m.target.classList && m.target.classList.contains('is-pressed') !== /\\bis-pressed\\b/.test(m.oldValue || '')) continue;
      if (noisy(m.target)) continue; P.lastMut = now; }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true });
  addEventListener('load', function(e){ var t = e.target; if (t && (t.tagName === 'IMG' || t.tagName === 'SCRIPT')) P.lastMut = performance.now(); }, true);
  ['pointerdown','mousedown','touchstart','keydown'].forEach(function(t){ addEventListener(t, function(){ if (P.armed && !P.input) P.input = performance.now(); }, true); });
  function visible(el){ if (!el || el.closest('[inert]')) return false; var r = el.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= innerHeight) return false; /* x ignored: a pushed screen counts while it slides in (the push is a 350 ms animation by design) */
    var s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; }
  function scopeOf(sel){ var all = document.querySelectorAll(sel); for (var i = all.length - 1; i >= 0; i--) if (visible(all[i])) return all[i]; return null; }
  P.check = function(p){
    if (p.layers !== undefined && document.querySelectorAll('.nav-root > .layer').length !== p.layers) return false;
    var sc = scopeOf(p.scope); if (!sc) return false;
    if (!p.allowLoading) { var ld = sc.querySelectorAll(LOADING); for (var i = 0; i < ld.length; i++) if (visible(ld[i])) return false; }
    if (p.sel) { var n = 0, els = sc.querySelectorAll(p.sel); for (var j = 0; j < els.length; j++) if (visible(els[j])) n++; return n >= (p.min || 1); }
    return (sc.textContent || '').trim().length > 0;
  };
  P.arm = function(p, cold){ P.armed = p; P.input = cold ? 0.0001 : 0; P.hit = 0; P.frames = []; P.maxGap = 0; P.coldArm = !!cold;
    var last = 0;
    function tick(ts){ if (!P.armed) return; if (last && P.input) P.frames.push(ts - last); last = ts;
      if (P.input && !P.hit && P.check(P.armed)) { P.hit = ts; }
      requestAnimationFrame(tick); }
    requestAnimationFrame(tick); };
  P.disarm = function(){ P.armed = null; };
  // Main-thread stall meter: a 0-delay message loop; the biggest gap between ticks while armed.
  var ch = new MessageChannel(); ch.port1.onmessage = function(){ var now = performance.now(); if (P.armed && P.lastTick && P.input) P.maxGap = Math.max(P.maxGap, now - P.lastTick); P.lastTick = now; setTimeout(function(){ ch.port2.postMessage(0); }, 4); };
  ch.port2.postMessage(0);
  // Core round trips as the page sees them (Capacitor's bridge: postMessage out, fromNative back).
  function wrap(){ var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.bridge; if (!h || h.__perf) return; var orig = h.postMessage;
    h.postMessage = function(m){ try { if (m && m.pluginId === 'Core' && m.methodName === 'call') { var j = JSON.parse(m.options.json); P.pending[m.callbackId] = { t: performance.now(), method: j.method, json: m.options.json }; } } catch (e) {} return orig.apply(this, arguments); }; h.__perf = 1; }
  wrap();
  var cap = null; function wrapCap(){ if (cap || !window.Capacitor || !window.Capacitor.fromNative) return; cap = window.Capacitor.fromNative; window.Capacitor.fromNative = function(r){ var p = r && P.pending[r.callbackId]; if (p) { delete P.pending[r.callbackId]; P.calls.push({ method: p.method, t: p.t, ms: performance.now() - p.t, json: p.json.length < 4000 ? p.json : null }); } return cap.apply(this, arguments); }; }
  var iv = setInterval(function(){ wrap(); wrapCap(); if (cap) clearInterval(iv); }, 0);
  document.addEventListener('DOMContentLoaded', function(){ wrap(); wrapCap(); });
  try { var cold = localStorage.getItem('perf.cold'); if (cold) { localStorage.removeItem('perf.cold'); P.arm(JSON.parse(cold), true); } } catch (e) {}
})();`;

// ---------------------------------------------------------------------------------------------------------------
// Harness.

const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 7, device: IPHONE_16 });
await env.prepare();
await env.launch();
await env.page.addInitScript(PROBE);
// --no-filters: this PC's headless WebKit paints CSS blur (filter / backdrop-filter) in software, which the iPhone does
// on the GPU; turning them off estimates the JS + layout cost alone (docs/perf/2026-12-11/LEDGER.md, "harness").
const noFilters = args.includes('--no-filters');
if (noFilters)
  await env.page.addInitScript(`document.addEventListener('DOMContentLoaded', function () { var s = document.createElement('style'); s.textContent = '*, *::before, *::after { filter: none !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }'; document.head.appendChild(s); });`);
const page: Page = env.page;

interface Sample {
  perceived: number | null;
  true: number | null;
  calls: number;
  callMs: number;
  frames: number;
  maxStall: number;
  methods: string[];
}
interface Result {
  id: string;
  group: string;
  label: string;
  first: Sample | null;
  warm: Sample[];
  error?: string;
}
const results: Result[] = [];

type ProbeState = { input: number; hit: number; lastMut: number; frames: number[]; maxGap: number; calls: { method: string; t: number; ms: number }[]; pending: number };
const probe = (): Promise<ProbeState> =>
  page.evaluate(() => {
    const P = (window as unknown as { __perf: ProbeState & { pending: Record<string, unknown> } }).__perf;
    return { input: P.input, hit: P.hit, lastMut: P.lastMut, frames: P.frames.slice(), maxGap: P.maxGap, calls: P.calls.map((c) => ({ method: c.method, t: c.t, ms: c.ms })), pending: Object.keys(P.pending).length };
  });

async function arm(pred: Pred): Promise<void> {
  await page.evaluate((p) => {
    const P = (window as unknown as { __perf: { calls: unknown[]; arm(p: unknown, cold?: boolean): void } }).__perf;
    P.calls = [];
    P.arm(p);
  }, pred);
}

/** Waits for the hit, then for quiet; returns the sample. */
async function collect(timeoutMs = 8_000): Promise<Sample> {
  const t0 = Date.now();
  let s = await probe();
  while (!s.hit && Date.now() - t0 < timeoutMs) {
    await sleep(25);
    s = await probe();
  }
  const hit = s.hit;
  // Quiet: 700 ms with no DOM change, no picture load, no core call pending (capped at 10 s after the hit).
  const qStart = Date.now();
  let quietSince = Date.now();
  let lastSeen = s.lastMut;
  while (Date.now() - qStart < 6_000) {
    await sleep(50);
    s = await probe();
    if (s.lastMut !== lastSeen || s.pending > 0 || env.inFlight > 0) {
      lastSeen = s.lastMut;
      quietSince = Date.now();
    } else if (Date.now() - quietSince >= 700) break;
  }
  await page.evaluate(() => (window as unknown as { __perf: { disarm(): void } }).__perf.disarm());
  const base = s.input;
  const calls = s.calls.filter((c) => c.t >= base - 1);
  const firstFrames = hit ? s.frames.filter((_f, i, a) => a.slice(0, i + 1).reduce((x, y) => x + y, 0) <= hit - base + 1).length : 0;
  return {
    perceived: hit && base ? round(hit - base) : null,
    true: hit && base ? round(Math.max(hit, s.lastMut) - base) : null,
    calls: calls.length,
    callMs: round(calls.reduce((a, c) => a + c.ms, 0)),
    frames: firstFrames,
    maxStall: round(s.maxGap),
    methods: calls.map((c) => c.method),
  };
}

const round = (n: number): number => Math.round(n * 10) / 10;
const median = (xs: number[]): number => {
  const s = xs.slice().sort((a, b) => a - b);
  return s.length === 0 ? NaN : (s[Math.floor((s.length - 1) / 2)] as number);
};

const tid = (id: string): string => `[data-testid="${id}"]`;
const TOP = '.nav-root > .layer:last-child';
const PANE = '.section-pane.is-active > .tab-pane.is-active, .section-pane.is-active .tn-ero-pane.is-active';
const layers = (): Promise<number> => page.locator('.nav-root > .layer').count();
async function settle(ms = 250): Promise<void> {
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
async function back(): Promise<void> {
  const n = await layers();
  if (n <= 1) return;
  // A reader hides its bars: a tap in the middle of the page shows them (and the back button).
  for (const [btn, body] of [['reader-back', 'reader-scroll'], ['manga-reader-back', 'manga-reader']] as const) {
    if ((await page.locator(`${TOP} ${tid(btn)}`).count()) && !(await page.locator(`${TOP} ${tid(btn)}`).isVisible().catch(() => false)))
      await page.locator(`${TOP} ${tid(body)}`).first().click({ position: { x: 196, y: 420 }, timeout: 2000 }).catch(() => undefined);
  }
  await page.locator(`${TOP} ${tid('nav-back')}, ${TOP} ${tid('reader-back')}, ${TOP} ${tid('manga-reader-back')}, ${TOP} [data-act="close"]`).first().click({ timeout: 3000 }).catch(() => undefined);
  await settle();
}
async function closePanels(): Promise<void> {
  for (let k = 0; k < 4; k++) {
    const close = page.locator('.tn-v.is-open:not(.is-embedded) .hd [data-act="close"], [data-fclose]').last();
    if (!(await close.count())) break;
    await close.click({ timeout: 2000 }).catch(() => undefined);
    await sleep(300);
  }
}
async function toRoot(): Promise<void> {
  await closeSheets();
  await closePanels();
  for (let k = 0; k < 6 && (await layers()) > 1; k++) await back();
}
async function openSwitcher(): Promise<void> {
  if (await page.locator('.sb-sections.is-off').count()) await page.locator(tid('section-switcher')).click();
  await sleep(150);
}
async function section(id: string): Promise<void> {
  await toRoot();
  await openSwitcher();
  await page.locator(tid(`section-${id}`)).click();
  await page.locator(`.section-pane.is-active[data-section="${id}"]`).waitFor({ timeout: 5000 });
  await settle(400);
}
const click = (sel: string, nth = 0) => async (): Promise<void> => {
  await page.locator(sel).nth(nth).click({ timeout: 8000 });
};

interface Scenario {
  id: string;
  group: string;
  label: string;
  /** Brings the app to where the tap starts (unmeasured). */
  setup: () => Promise<void>;
  act: () => Promise<void>;
  until: Pred;
  /** Undo after each run (back, close); default: none (a tab or section switch is undone by the next setup). */
  undo?: () => Promise<void>;
  /** Only the first visit counts (no warm runs). */
  once?: boolean;
}

async function run(sc: Scenario): Promise<void> {
  if (only && !only.test(sc.id)) return;
  const r: Result = { id: sc.id, group: sc.group, label: sc.label, first: null, warm: [] };
  results.push(r);
  const n = sc.once ? 1 : RUNS;
  for (let i = 0; i < n; i++) {
    try {
      await sc.setup();
      await arm(sc.until);
      await sc.act();
      const s = await collect();
      if (i === 0) r.first = s;
      else r.warm.push(s);
      if (s.perceived === null) r.error = 'content never showed';
      if (sc.undo) await sc.undo();
    } catch (err) {
      r.error = String(err).split('\n')[0]?.slice(0, 200);
      await page.evaluate(() => (window as unknown as { __perf: { disarm(): void } }).__perf.disarm()).catch(() => undefined);
      await toRoot().catch(() => undefined);
      break;
    }
  }
  const w = r.warm.map((s) => s.perceived).filter((x): x is number => x !== null);
  console.log(`${sc.id.padEnd(34)} first ${fmt(r.first?.perceived)} / ${fmt(r.first?.true)}  warm ${fmt(w.length ? median(w) : null)}  calls ${r.first?.calls ?? '-'}${r.error ? `  ! ${r.error}` : ''}`);
}
const fmt = (n: number | null | undefined): string => (n === null || n === undefined ? '   -  ' : `${n.toFixed(0).padStart(5)}ms`);

// ---------------------------------------------------------------------------------------------------------------
// Cold start.

async function coldRun(sectionId: string, pred: Pred): Promise<Sample & { fcp: number | null; domInteractive: number; dcl: number }> {
  await page.evaluate(
    ({ p, s }) => {
      localStorage.setItem('perf.cold', JSON.stringify(p));
      let v: Record<string, unknown>;
      try {
        v = JSON.parse(localStorage.getItem('tachinovel.v2.sections') ?? '{}') as Record<string, unknown>;
      } catch {
        v = {};
      }
      localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ ...v, section: s }));
    },
    { p: pred, s: sectionId },
  );
  await env.coldStart();
  const s = await collect(15_000);
  const nav = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    return { fcp: fcp ? fcp.startTime : null, domInteractive: n ? n.domInteractive : 0, dcl: n ? n.domContentLoadedEventEnd : 0, responseEnd: n ? n.responseEnd : 0 };
  });
  return { ...s, fcp: nav.fcp === null ? null : round(nav.fcp), domInteractive: round(nav.domInteractive), dcl: round(nav.dcl) };
}

// First launch: dismiss What's New / onboarding once (their flags stay in localStorage for the cold runs).
await env.reset();
await sleep(1500);
await closeSheets();

const SECTION_HOME: Record<string, Pred> = {
  novels: { scope: `${PANE}`, sel: `${tid('library-grid')} .grid-hit`, min: 1 },
  manhwa: { scope: `${PANE}`, sel: `${tid('manga-library-grid')} .grid-hit`, min: 2 },
  anime: { scope: `${PANE}`, sel: `${tid('screen-anime-library')}` },
  // Above the fold: the Watch card and the first data rows (Continue Watching / Following, from media.home).
  ero: { scope: `${PANE}`, sel: '[data-eh="watching"]:not([hidden]) [data-ehcw], [data-eh="following"]:not([hidden]) [data-ehfo]', min: 1 },
  settings: { scope: '.section-pane.is-active', sel: tid('settings-novels') },
};
const coldResults: Record<string, { runs: (Sample & { fcp: number | null; domInteractive: number; dcl: number })[] }> = {};
for (const [sec, pred] of Object.entries(SECTION_HOME)) {
  if (only && !only.test(`cold-${sec}`)) continue;
  const runs: (Sample & { fcp: number | null; domInteractive: number; dcl: number })[] = [];
  for (let i = 0; i < RUNS; i++) {
    try {
      runs.push(await coldRun(sec, pred));
    } catch (err) {
      console.log(`cold ${sec}: ${String(err).split('\n')[0]}`);
    }
  }
  coldResults[sec] = { runs };
  const p = runs.map((r) => r.perceived).filter((x): x is number => x !== null);
  const t = runs.map((r) => r.true).filter((x): x is number => x !== null);
  console.log(`cold-${sec.padEnd(29)} perceived ${fmt(median(p))}  true ${fmt(median(t))}  fcp ${fmt(median(runs.map((r) => r.fcp ?? NaN)))}  domInteractive ${fmt(median(runs.map((r) => r.domInteractive)))}  calls ${runs[0]?.calls}`);
}
// Back on Web Novels for the rest.
await page.evaluate(() => localStorage.setItem('tachinovel.v2.sections', JSON.stringify({ section: 'novels' })));
await env.coldStart();
await page.locator(tid('screen-library')).first().waitFor({ timeout: 20_000 });
await settle(800);
await closeSheets();
// The boot's core calls (replayed on the no-JIT core below).
const bootCalls = await page.evaluate(() => (window as unknown as { __perf: { calls: { method: string; json: string | null }[] } }).__perf.calls.map((c) => ({ method: c.method, json: c.json })));

// ---------------------------------------------------------------------------------------------------------------
// Section switches and inner tabs (first visit = the cold pass right after a launch; warm = revisits).

const SECTIONS = ['manhwa', 'anime', 'ero', 'settings', 'novels'];
for (const sec of SECTIONS) {
  const from = sec === 'novels' ? 'settings' : 'novels';
  await run({
    id: `section-${sec}`,
    group: 'Section switch',
    label: `${from} → ${sec}`,
    setup: async () => {
      await section(from);
      await openSwitcher();
    },
    act: click(tid(`section-${sec}`)),
    until: SECTION_HOME[sec] as Pred,
  });
}

const INNER: { sec: string; tabs: { id: string; testId: string; pred: Pred }[] }[] = [
  {
    sec: 'novels',
    tabs: [
      { id: 'browse', testId: 'tab-browse', pred: { scope: PANE, sel: `${tid('novel-browse-sources')} [data-testid^="source-"]`, min: 2 } },
      { id: 'downloads', testId: 'tab-downloads', pred: { scope: PANE } },
      { id: 'history', testId: 'tab-history', pred: { scope: PANE } },
      { id: 'more', testId: 'tab-more', pred: { scope: PANE } },
      { id: 'library', testId: 'tab-library', pred: SECTION_HOME.novels as Pred },
    ],
  },
  {
    sec: 'manhwa',
    tabs: [
      { id: 'browse', testId: 'manga-tab-browse', pred: { scope: PANE, sel: '[data-testid^="discover-hero-slide"], .grid-hit', min: 1 } },
      { id: 'downloads', testId: 'manga-tab-downloads', pred: { scope: PANE } },
      { id: 'history', testId: 'manga-tab-history', pred: { scope: PANE } },
      { id: 'more', testId: 'manga-tab-more', pred: { scope: PANE } },
      { id: 'library', testId: 'manga-tab-library', pred: SECTION_HOME.manhwa as Pred },
    ],
  },
  {
    sec: 'anime',
    tabs: [
      { id: 'browse', testId: 'anime-tab-browse', pred: { scope: PANE, sel: '[data-testid^="discover-hero-slide"], .grid-hit, [data-testid^="anime-row"]', min: 1 } },
      { id: 'downloads', testId: 'anime-tab-downloads', pred: { scope: PANE } },
      { id: 'history', testId: 'anime-tab-history', pred: { scope: PANE } },
      { id: 'more', testId: 'anime-tab-more', pred: { scope: PANE } },
      { id: 'library', testId: 'anime-tab-library', pred: SECTION_HOME.anime as Pred },
    ],
  },
  {
    sec: 'ero',
    tabs: [
      { id: 'saved', testId: 'ero-tab-saved', pred: { scope: PANE, sel: '.tn-m-tile, .tn-m-empty', min: 1 } },
      { id: 'downloads', testId: 'ero-tab-downloads', pred: { scope: PANE } },
      { id: 'recent', testId: 'ero-tab-recent', pred: { scope: PANE, sel: '.tn-m-hrow', min: 1 } },
      { id: 'home', testId: 'ero-tab-home', pred: SECTION_HOME.ero as Pred },
      // Last: a tap on Watch also starts the feed of every video (closed again before the next run).
      { id: 'watch', testId: 'ero-tab-watch', pred: { scope: tid('screen-ero-watch'), allowLoading: true } },
    ],
  },
];
for (const { sec, tabs } of INNER) {
  for (const t of tabs) {
    const prev = tabs[(tabs.indexOf(t) + tabs.length - 1) % tabs.length] as { testId: string };
    await run({
      id: `tab-${sec}-${t.id}`,
      group: 'Inner tab',
      label: `${sec}: ${prev.testId} → ${t.testId}`,
      setup: async () => {
        if ((await page.locator(`.section-pane.is-active[data-section="${sec}"]`).count()) === 0) await section(sec);
        await closePanels();
        await page.locator(tid(prev.testId)).click({ timeout: 5000 }).catch(() => undefined);
        await settle(300);
        await closePanels();
      },
      act: click(tid(t.testId)),
      until: t.pred,
      ...(t.id === 'watch' ? { undo: closePanels } : {}),
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Main screens.

const novelLib = `.section-pane.is-active ${tid('library-grid')} .grid-hit`;
await run({
  id: 'novel-series',
  group: 'Screen open',
  label: 'Web Novels: Library tile → series page (chapter list)',
  setup: () => section('novels'),
  act: click(novelLib),
  until: { scope: TOP, sel: tid('chapter-row'), min: 2 },
  undo: back,
});
await run({
  id: 'novel-reader',
  group: 'Screen open',
  label: 'Web Novels: series page → reader (chapter text)',
  setup: async () => {
    if ((await layers()) !== 2) {
      await section('novels');
      await page.locator(novelLib).first().click();
      await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor();
      await settle();
    }
  },
  act: click(`${TOP} ${tid('chapter-row')}`, 2),
  until: { scope: TOP, sel: `${tid('reader-body')} p`, min: 2 },
  undo: back,
});
await run({
  id: 'novel-reader-next',
  group: 'Screen open',
  label: 'Web Novels: reader → next chapter (button)',
  setup: async () => {
    if ((await layers()) !== 3) {
      await section('novels');
      await page.locator(novelLib).first().click();
      await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor();
      await settle();
      await page.locator(`${TOP} ${tid('chapter-row')}`).nth(2).click();
      await page.locator(`${TOP} ${tid('reader-body')} p`).first().waitFor();
      await settle(500);
    }
    // Remember the chapter shown, so the hit is the NEXT one.
    await page.evaluate(() => {
      for (const p of document.querySelectorAll('.nav-root > .layer:last-child [data-testid="reader-body"] p')) p.setAttribute('data-perf-old', '1');
    });
    const bar = page.locator(`${TOP} ${tid('reader-next')}`);
    if (!(await bar.isVisible().catch(() => false))) await page.locator(`${TOP} ${tid('reader-scroll')}`).click({ position: { x: 196, y: 400 } }).catch(() => undefined);
    await sleep(300);
  },
  act: click(`${TOP} ${tid('reader-next')}`),
  until: { scope: TOP, sel: `${tid('reader-body')} p:not([data-perf-old])`, min: 2 },
});
await toRoot();
await run({
  id: 'novel-source',
  group: 'Screen open',
  label: 'Web Novels: Browse › source page (grid)',
  setup: async () => {
    await section('novels');
    await page.locator(tid('tab-browse')).click();
    await settle();
  },
  act: click(`.section-pane.is-active ${tid('source-demo-library')}`),
  until: { scope: TOP, sel: '.grid-hit', min: 4 },
  undo: back,
});
await run({
  id: 'novel-global-search',
  group: 'Screen open',
  label: 'Web Novels: Browse › Search All (screen)',
  setup: async () => {
    await section('novels');
    await page.locator(tid('tab-browse')).click();
    await settle();
  },
  // Browse's search field searches every source (Web Novels Browse redesign, 2026-12-12).
  act: async () => {
    const field = page.locator(`.section-pane.is-active ${tid('novel-browse-search')}`);
    await field.fill('alpha');
    await field.press('Enter');
  },
  until: { scope: TOP, sel: tid('global-search-field') },
  undo: back,
});
await run({
  id: 'novel-genre',
  group: 'Screen open',
  label: 'Web Novels: Browse › Genres',
  setup: async () => {
    await section('novels');
    await page.locator(tid('tab-browse')).click();
    await settle();
  },
  act: click(`.section-pane.is-active ${tid('novel-genres-more')}`),
  until: { scope: TOP },
  undo: back,
});
await run({
  id: 'novel-history-back',
  group: 'Back navigation',
  label: 'Web Novels: series page → back to Library',
  setup: async () => {
    await section('novels');
    await page.locator(tid('tab-library')).click();
    await settle();
    await page.locator(novelLib).first().click();
    await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor();
    await settle();
  },
  act: click(`${TOP} ${tid('nav-back')}`),
  until: { ...(SECTION_HOME.novels as Pred), layers: 1 },
});

const mangaLib = `.section-pane.is-active ${tid('manga-library-grid')} .grid-hit`;
await run({
  id: 'manga-series',
  group: 'Screen open',
  label: 'Manhwa: Library tile → series page',
  setup: async () => {
    await section('manhwa');
    await page.locator(tid('manga-tab-library')).click();
    await settle();
  },
  act: click(mangaLib),
  until: { scope: TOP, sel: tid('manga-chapter-row'), min: 2 },
  undo: back,
});
await run({
  id: 'manga-reader',
  group: 'Screen open',
  label: 'Manhwa: series → reader (first page image)',
  setup: async () => {
    if ((await layers()) !== 2) {
      await section('manhwa');
      await page.locator(tid('manga-tab-library')).click();
      await settle();
      await page.locator(mangaLib).first().click();
      await page.locator(`${TOP} ${tid('manga-resume')}`).waitFor();
      await settle();
    }
  },
  act: click(`${TOP} ${tid('manga-resume')}`),
  until: { scope: TOP, sel: 'img', min: 1 },
  undo: back,
});
await run({
  id: 'manga-back',
  group: 'Back navigation',
  label: 'Manhwa: series page → back to Library',
  setup: async () => {
    await toRoot();
    await section('manhwa');
    await page.locator(tid('manga-tab-library')).click();
    await settle();
    await page.locator(mangaLib).first().click();
    await page.locator(`${TOP} ${tid('manga-resume')}`).waitFor();
    await settle();
  },
  act: click(`${TOP} ${tid('nav-back')}`),
  until: { ...(SECTION_HOME.manhwa as Pred), layers: 1 },
});
await run({
  id: 'anime-series',
  group: 'Screen open',
  label: 'Anime: Browse tile → series page',
  setup: async () => {
    await section('anime');
    await page.locator(tid('anime-tab-browse')).click();
    await settle(600);
  },
  act: async () => {
    await page.locator('.section-pane.is-active .tab-pane.is-active .grid-hit, .section-pane.is-active .tab-pane.is-active [data-testid^="discover-hero-info"]').first().click({ timeout: 8000 });
  },
  until: { scope: TOP, sel: '[data-testid^="anime-episode"], [data-testid="screen-anime-series"] li, [data-testid="screen-anime-series"] .row', min: 1 },
  undo: back,
});

// ERO.
const EHOME = `.section-pane.is-active ${tid('screen-ero')}`;
const PANEL = '.tn-v.is-open:not(.is-embedded)';
await run({
  id: 'ero-source',
  group: 'Screen open',
  label: 'ERO: Home › source page (grid)',
  setup: async () => {
    await section('ero');
    await closePanels();
    await page.locator(tid('ero-tab-home')).click();
    await settle(400);
  },
  act: click(`${EHOME} [data-media-src="qa-gallery-one"]`),
  until: { scope: PANEL, sel: '.tn-m-tile:not(.skel)', min: 4, allowLoading: true },
  undo: closePanels,
});
await run({
  id: 'ero-post',
  group: 'Screen open',
  label: 'ERO: source page › post page',
  setup: async () => {
    if ((await page.locator(PANEL).count()) !== 1) {
      await section('ero');
      await closePanels();
      await page.locator(tid('ero-tab-home')).click();
      await settle(300);
      await page.locator(`${EHOME} [data-media-src="qa-gallery-one"]`).click();
      await page.locator(`${PANEL} .tn-m-tile[data-post]`).first().waitFor();
      await settle(400);
    }
  },
  act: async () => {
    await page.locator(`${PANEL} .tn-m-grid .tn-m-tile[data-post]:not([aria-label*="video"])`).first().click({ timeout: 8000 });
  },
  until: { scope: '.tn-v.is-open:last-of-type, [data-testid="media-feed"], .tn-pv.is-open', allowLoading: true },
  undo: async () => {
    await closePanels();
  },
});
await run({
  id: 'ero-feed',
  group: 'Screen open',
  label: 'ERO: Home › Play (swipe feed first frame)',
  setup: async () => {
    await section('ero');
    await closePanels();
    await page.locator(tid('ero-tab-home')).click();
    await settle(400);
  },
  act: click(`${EHOME} ${tid('ero-home-play')}`),
  until: { scope: tid('media-feed'), sel: '[data-slide] video, [data-slide] img', min: 1, allowLoading: true },
  undo: closePanels,
});
await run({
  id: 'ero-search',
  group: 'Screen open',
  label: 'ERO: Home › Search All',
  setup: async () => {
    await section('ero');
    await closePanels();
    await page.locator(tid('ero-tab-home')).click();
    await settle(400);
  },
  act: click(`${EHOME} ${tid('gallery-search')}`),
  until: { scope: PANEL, allowLoading: true },
  undo: closePanels,
});
await run({
  id: 'ero-following',
  group: 'Screen open',
  label: 'ERO: Home › Following (all)',
  setup: async () => {
    await section('ero');
    await closePanels();
    await page.locator(tid('ero-tab-home')).click();
    await settle(400);
  },
  act: click(`${EHOME} ${tid('ero-home-following-all')}`),
  until: { scope: PANEL, sel: '[data-ehl]', min: 2 },
  undo: closePanels,
});

// Settings pages.
for (const [id, testId] of [
  ['settings-novels', 'settings-novels'],
  ['settings-manhwa', 'settings-manhwa'],
  ['settings-anime', 'settings-anime'],
  ['settings-ero', 'settings-ero'],
  ['settings-general', 'more-general'],
  ['settings-appearance', 'more-appearance'],
  ['settings-storage', 'more-storage'],
  ['settings-backup', 'more-backup'],
] as const) {
  await run({
    id,
    group: 'Settings page',
    label: `Settings › ${testId}`,
    setup: () => section('settings'),
    act: click(`.section-pane.is-active ${tid(testId)}`),
    until: { scope: TOP },
    undo: back,
  });
}
await toRoot();

// ---------------------------------------------------------------------------------------------------------------
// Interaction: input-to-feedback (press state) and scroll frame times.

const pressResults: { label: string; ms: number[] }[] = [];
async function pressLatency(label: string, setup: () => Promise<void>, sel: string): Promise<void> {
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    await setup();
    const box = await page.locator(sel).first().boundingBox();
    if (!box) break;
    await page.evaluate((s) => {
      const P = (window as unknown as { __perf: Record<string, unknown> }).__perf;
      P.pressHit = 0;
      P.pressIn = 0;
      const on = (): void => {
        P.pressIn = performance.now();
        const tick = (ts: number): void => {
          const el = document.querySelector(s);
          if (el && (el.classList.contains('is-pressed') || el.closest('.is-pressed'))) P.pressHit = ts;
          else if (performance.now() - (P.pressIn as number) < 1000) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      };
      addEventListener('pointerdown', on, { capture: true, once: true });
    }, sel);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sleep(200);
    const r = await page.evaluate(() => {
      const P = (window as unknown as { __perf: { pressHit: number; pressIn: number } }).__perf;
      return P.pressHit && P.pressIn ? P.pressHit - P.pressIn : -1;
    });
    // Move away before releasing so nothing opens.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + 60);
    await page.mouse.up();
    await sleep(200);
    if (r >= 0) ms.push(round(r));
  }
  pressResults.push({ label, ms });
  console.log(`press ${label.padEnd(30)} ${ms.join(', ')}`);
}
if (!only || only.test('press')) {
  await pressLatency('Library tile', () => section('novels'), novelLib);
  await pressLatency('Manhwa library tile', () => section('manhwa'), mangaLib);
  await pressLatency('ERO source card', () => section('ero'), `${EHOME} [data-media-src="qa-gallery-one"]`);
}

interface ScrollStats {
  label: string;
  frames: number;
  p50: number;
  p95: number;
  max: number;
  over16: number;
  over8: number;
  error?: string;
}
const scrollResults: ScrollStats[] = [];
async function scrollTest(label: string, setup: () => Promise<void>, scroller: string): Promise<void> {
  try {
    await setup();
    const r = await page.evaluate(async (sel) => {
      const all = [...document.querySelectorAll<HTMLElement>(sel)].filter((e) => !e.closest('[inert]') && e.getBoundingClientRect().height > 0);
      const sc = all[all.length - 1];
      if (!sc) return { error: 'no scroller' };
      // A long list to scroll: stretch short demo lists by repeating their own rows' height in a spacer is not real
      // content, so scroll whatever height the screen has, down and back up, 1.5 s, 24 px per frame.
      const deltas: number[] = [];
      let last = 0;
      let dir = 1;
      const t0 = performance.now();
      await new Promise<void>((resolve) => {
        const step = (ts: number): void => {
          if (last) deltas.push(ts - last);
          last = ts;
          const max = sc.scrollHeight - sc.clientHeight;
          if (sc.scrollTop >= max - 1) dir = -1;
          else if (sc.scrollTop <= 0) dir = 1;
          sc.scrollTop += 24 * dir;
          if (performance.now() - t0 < 1500) requestAnimationFrame(step);
          else resolve();
        };
        requestAnimationFrame(step);
      });
      return { deltas, height: sc.scrollHeight - sc.clientHeight };
    }, scroller);
    if ('error' in r) throw new Error(r.error);
    const d = (r.deltas ?? []).slice().sort((a, b) => a - b);
    const s: ScrollStats = {
      label: `${label} (${Math.round(r.height ?? 0)} px)`,
      frames: d.length,
      p50: round(d[Math.floor(d.length * 0.5)] ?? 0),
      p95: round(d[Math.floor(d.length * 0.95)] ?? 0),
      max: round(d[d.length - 1] ?? 0),
      over16: d.filter((x) => x > 17.5).length,
      over8: d.filter((x) => x > 9.2).length,
    };
    scrollResults.push(s);
    console.log(`scroll ${s.label.padEnd(40)} p50 ${s.p50} p95 ${s.p95} max ${s.max} >16.7: ${s.over16}/${s.frames}`);
  } catch (err) {
    scrollResults.push({ label, frames: 0, p50: 0, p95: 0, max: 0, over16: 0, over8: 0, error: String(err).split('\n')[0] });
  }
}
if (!only || only.test('scroll')) {
  await scrollTest('Web Novels series chapter list', async () => {
    await section('novels');
    await page.locator(novelLib).first().click();
    await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor();
    await settle(500);
  }, `${TOP} .screen-scroll`);
  await back();
  await scrollTest('Web Novels reader', async () => {
    await section('novels');
    await page.locator(novelLib).first().click();
    await page.locator(`${TOP} ${tid('chapter-row')}`).first().waitFor();
    await settle();
    await page.locator(`${TOP} ${tid('chapter-row')}`).nth(2).click();
    await page.locator(`${TOP} ${tid('reader-body')} p`).first().waitFor();
    await settle(500);
  }, `${TOP} ${tid('reader-scroll')}`);
  await toRoot();
  await scrollTest('ERO source grid', async () => {
    await section('ero');
    await page.locator(`${EHOME} [data-media-src="qa-gallery-one"]`).click();
    await page.locator(`${PANEL} .tn-m-tile[data-post]`).first().waitFor();
    await settle(500);
  }, `${PANEL} .body`);
  await closePanels();
  await scrollTest('ERO Home', () => section('ero'), `${PANE.split(',')[1]} .body, .section-pane.is-active .screen-scroll`);
  await scrollTest('Manhwa Browse', async () => {
    await section('manhwa');
    await page.locator(tid('manga-tab-browse')).click();
    await settle(600);
  }, '.section-pane.is-active .tab-pane.is-active .screen-scroll');
}

// ---------------------------------------------------------------------------------------------------------------
// Script parse/compile cost (WebKit, in a blank page: compile only, nothing runs) and the boot's script phases.

const scripts: { file: string; kb: number; compileMs: number }[] = [];
if (!only || only.test('scripts')) {
  const blank = await env.context.newPage();
  await blank.goto('about:blank');
  const html = readFileSync(path.join(www, 'index.html'), 'utf8');
  const inline = html.slice(html.indexOf('<script>') + 8, html.lastIndexOf('</script>'));
  const files: [string, string][] = [['index.html (inline script)', inline], ...readdirSync(www).filter((f) => /^ui-.*\.js$/.test(f)).map((f): [string, string] => [f, readFileSync(path.join(www, f), 'utf8')])];
  for (const [file, code] of files) {
    const ms: number[] = [];
    for (let i = 0; i < 5; i++) {
      // A unique comment defeats WebKit's code cache between runs.
      ms.push(await blank.evaluate((c) => {
        const t = performance.now();
        // eslint-disable-next-line @typescript-eslint/no-implied-eval -- compile-only timing of our own built script.
        new Function(c);
        return performance.now() - t;
      }, `/*${i}-${Math.random()}*/${code}`));
    }
    scripts.push({ file, kb: round(Buffer.byteLength(code) / 1024), compileMs: round(median(ms)) });
    console.log(`compile ${file.padEnd(30)} ${round(Buffer.byteLength(code) / 1024)} KB  ${round(median(ms))} ms`);
  }
  await blank.close();
}

// ---------------------------------------------------------------------------------------------------------------
// The core's boot work on a no-JIT engine (node --jitless ≈ JavaScriptCore without JIT): evaluate core.js, then the
// calls the UI made during the cold launch above, in order.

let coreBoot: unknown = null;
if (!only || only.test('core')) {
  const callsFile = path.join(root, '.cache', 'perf', 'boot-calls.json');
  mkdirSync(path.dirname(callsFile), { recursive: true });
  writeFileSync(callsFile, JSON.stringify(bootCalls));
  // Bundled first: Node's TypeScript stripping needs WebAssembly, which --jitless turns off.
  const coreScript = path.join(root, '.cache', 'perf', 'perf-core.mjs');
  await esbuild.build({ entryPoints: [path.join(root, 'tools', 'perf-core.ts')], bundle: true, platform: 'node', format: 'esm', target: 'node24', outfile: coreScript, logLevel: 'error', define: { 'import.meta.dirname': JSON.stringify(path.join(root, 'tests', 'crawler')) } });
  for (const mode of ['--jitless', '']) {
    const r = spawnSync(process.execPath, [...(mode ? [mode] : []), coreScript, `--www=${www}`, `--store=${env.seedSnapshot}`, `--calls=${callsFile}`], { encoding: 'utf8', windowsHide: true, timeout: 300_000 });
    const line = r.stdout.split('\n').find((l) => l.startsWith('{'));
    const parsed: unknown = line ? JSON.parse(line) : { error: r.stderr.slice(0, 400) };
    if (mode) coreBoot = { jitless: parsed };
    else (coreBoot as Record<string, unknown>).jit = parsed;
    console.log(`core ${mode || 'jit'}: ${line ?? r.stderr.slice(0, 300)}`);
  }
}

await env.close();

// ---------------------------------------------------------------------------------------------------------------
// Report.

const report = {
  when: new Date().toISOString(),
  device: { name: 'iPhone 16 (393×852 pt, safe 59/34)', engine: 'Playwright WebKit (desktop, unthrottled), headless', core: 'node vm (JIT) in the UI pass; node --jitless for core boot', network: 'synthetic, no latency (network speed is not measured here)', cssFilters: noFilters ? 'off (--no-filters: blur cost removed, approximating GPU compositing)' : 'on (software-painted blur on this PC)' },
  runs: RUNS,
  cold: Object.fromEntries(
    Object.entries(coldResults).map(([k, v]) => [
      k,
      {
        perceived: median(v.runs.map((r) => r.perceived ?? NaN).filter((x) => !Number.isNaN(x))),
        true: median(v.runs.map((r) => r.true ?? NaN).filter((x) => !Number.isNaN(x))),
        fcp: median(v.runs.map((r) => r.fcp ?? NaN).filter((x) => !Number.isNaN(x))),
        domInteractive: median(v.runs.map((r) => r.domInteractive)),
        dcl: median(v.runs.map((r) => r.dcl)),
        calls: v.runs[0]?.calls ?? 0,
        callMs: median(v.runs.map((r) => r.callMs)),
        maxStall: median(v.runs.map((r) => r.maxStall)),
        methods: v.runs[0]?.methods ?? [],
        runs: v.runs.map((r) => ({ perceived: r.perceived, true: r.true, fcp: r.fcp })),
      },
    ]),
  ),
  scenarios: results.map((r) => {
    const w = r.warm.filter((s) => s.perceived !== null);
    return {
      id: r.id,
      group: r.group,
      label: r.label,
      first: r.first,
      warm: w.length ? { perceived: median(w.map((s) => s.perceived as number)), true: median(w.map((s) => s.true as number)), calls: median(w.map((s) => s.calls)), maxStall: median(w.map((s) => s.maxStall)) } : null,
      ...(r.error ? { error: r.error } : {}),
    };
  }),
  press: pressResults.map((p) => ({ label: p.label, median: median(p.ms), runs: p.ms })),
  scroll: scrollResults,
  scripts,
  coreBoot,
};
writeFileSync(path.join(out, `${name}.json`), `${JSON.stringify(report, null, 2)}\n`);

const md: string[] = [];
const ms = (n: number | null | undefined): string => (n === null || n === undefined || Number.isNaN(n) ? '–' : `${Math.round(n)} ms`);
md.push(`# UI speed: ${name} (${report.when.slice(0, 16).replace('T', ' ')} UTC)`, '');
md.push(`Built UI + core, demo data only (tests/crawler seed), ${report.device.name}, ${report.device.engine}. Network: ${report.device.network}. CSS blur: ${report.device.cssFilters}.`);
md.push('Perceived = first frame with real content after the input event; true = last DOM change/picture before 700 ms of quiet. First = first visit after a launch; warm = median of the revisits.', '');
md.push('## Cold start (navigation start → section home)', '', '| Section | Perceived | True | FCP | DOM interactive | Core calls | Bridge ms (sum) | Longest stall |', '|---|---|---|---|---|---|---|---|');
for (const [k, v] of Object.entries(report.cold)) md.push(`| ${k} | ${ms(v.perceived)} | ${ms(v.true)} | ${ms(v.fcp)} | ${ms(v.domInteractive)} | ${v.calls} | ${ms(v.callMs)} | ${ms(v.maxStall)} |`);
md.push('', 'Boot core calls (Web Novels): ' + (report.cold.novels?.methods ?? []).join(', '), '');
for (const g of [...new Set(report.scenarios.map((s) => s.group))]) {
  md.push(`## ${g}`, '', '| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |', '|---|---|---|---|---|---|---|');
  for (const s of report.scenarios.filter((x) => x.group === g)) md.push(`| ${s.label}${s.error ? ` ⚠ ${s.error}` : ''} | ${ms(s.first?.perceived)} | ${ms(s.first?.true)} | ${ms(s.warm?.perceived)} | ${ms(s.warm?.true)} | ${s.first?.calls ?? '–'} | ${ms(s.first?.maxStall)} |`);
  md.push('');
}
md.push('## Input → visual feedback (press state)', '', '| Target | Median | Runs |', '|---|---|---|');
for (const p of report.press) md.push(`| ${p.label} | ${ms(p.median)} | ${p.runs.join(', ')} |`);
md.push('', '## Scroll frame times (1.5 s programmatic scroll, 24 px/frame)', '', '| List | Frames | p50 | p95 | Max | > 16.7 ms | > 8.3 ms |', '|---|---|---|---|---|---|---|');
for (const s of report.scroll) md.push(`| ${s.label}${s.error ? ` ⚠ ${s.error}` : ''} | ${s.frames} | ${s.p50} | ${s.p95} | ${s.max} | ${s.over16} | ${s.over8} |`);
md.push('', '## Script compile (WebKit, compile only)', '', '| Script | KB | Compile |', '|---|---|---|');
for (const s of report.scripts) md.push(`| ${s.file} | ${s.kb} | ${s.compileMs} ms |`);
md.push('', '## Core boot (no JIT vs JIT)', '', '```json', JSON.stringify(report.coreBoot, null, 2), '```', '');
writeFileSync(path.join(out, `${name}.md`), md.join('\n'));
console.log(`\nwrote ${path.relative(root, path.join(out, `${name}.md`))}`);
