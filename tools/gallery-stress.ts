// Gallery stress harness (demo mode, never a real site): the real built UI + core in a headless browser against the
// extreme fake galleries of tests/crawler/stress-gallery.ts (15,000 genres per source, 5,000 people, 3,000-post
// pages, endless same-page lists, 5 s pages, every-other-page failures, a source that throws on load, 500-photo and
// 300-video posts) with a seeded store of 5,000 Saved, 300 History and 1,000 Downloads. Per scenario it records:
// time to the first result, frame gaps (rAF: the longest frame = the longest main-thread block), DOM nodes, images
// and their decoded size, core calls by method, live observers / global listeners / intervals, and (Chrome) heap.
// Core-side costs (payload sizes, genre merge, state writes) are measured straight on the core in Node.
//
//   node tools/gallery-stress.ts [--engine=webkit|chrome] [--cpu=4] [--no-build] [--out=<dir>] [--only=a,b]
// Default engine WebKit (the app's engine; no CPU throttling there). chrome = Google Chrome headless with CDP CPU
// throttling (a phone proxy) and heap numbers. Results: stdout table + <out>/stress-<engine>.json.
// Never run it next to another gallery sweep / perf run (one browser + one core each; they fight for CPU).
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, webkit } from 'playwright-core';
import { buildAll } from './build.ts';
import { CrawlEnv } from '../tests/crawler/env.ts';
import { stressAdapter, stressTile, throwingAdapter, type StressConfig } from '../tests/crawler/stress-gallery.ts';

type Json = Record<string, unknown>;

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const engine = arg('engine', 'webkit') === 'chrome' ? 'chrome' : 'webkit';
const cpuRate = Number(arg('cpu', '4'));
const only = arg('only', '').split(',').filter(Boolean);
const out = path.resolve(root, arg('out', path.join('.cache', 'gallery-stress')));
const www = path.join(root, '.cache', 'galstress-www');
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build') || !existsSync(path.join(www, 'index.html'))) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });

const SOURCES: { id: string; name: string; cfg: StressConfig }[] = [
  { id: 'qa-stress-big', name: 'Stress Big Pages', cfg: { mode: 'big', genres: 15000 } },
  { id: 'qa-stress-normal', name: 'Stress Normal', cfg: { mode: 'normal', genres: 15000, genreShift: 7000, noLengths: true, postMs: 300 } },
  { id: 'qa-stress-loop', name: 'Stress Endless', cfg: { mode: 'loop', genres: 500 } },
  { id: 'qa-stress-dupes', name: 'Stress Dupes', cfg: { mode: 'dupes', genres: 500 } },
  { id: 'qa-stress-slow', name: 'Stress Slow', cfg: { mode: 'slow', genres: 500 } },
  { id: 'qa-stress-flaky', name: 'Stress Flaky', cfg: { mode: 'flaky', genres: 500 } },
  { id: 'qa-stress-broken', name: 'Stress Broken', cfg: { mode: 'normal', genres: 0 } },
];

// ---------------------------------------------------------------------------------------------------------------
// In-page probe: frame recorder, observer / listener / interval accounting, DOM + image snapshot, click-and-wait.

const PROBE = String.raw`(() => {
  const P = window.__st = { io: { made: 0, observe: 0, unobserve: 0, disconnect: 0 }, mo: { made: 0, disconnect: 0 }, ls: 0, iv: new Set(), frames: [], rec: false };
  const RIO = window.IntersectionObserver;
  function IO(cb, o) { P.io.made++; return new RIO(cb, o); }
  IO.prototype = RIO.prototype; window.IntersectionObserver = IO;
  const po = RIO.prototype.observe, pu = RIO.prototype.unobserve, pd = RIO.prototype.disconnect;
  RIO.prototype.observe = function (t) { P.io.observe++; return po.call(this, t); };
  RIO.prototype.unobserve = function (t) { P.io.unobserve++; return pu.call(this, t); };
  RIO.prototype.disconnect = function () { P.io.disconnect++; return pd.call(this); };
  const RMO = window.MutationObserver;
  function MO(cb) { P.mo.made++; return new RMO(cb); }
  MO.prototype = RMO.prototype; window.MutationObserver = MO;
  const md = RMO.prototype.disconnect; RMO.prototype.disconnect = function () { P.mo.disconnect++; return md.call(this); };
  const ael = EventTarget.prototype.addEventListener, rel = EventTarget.prototype.removeEventListener;
  EventTarget.prototype.addEventListener = function (t, f, o) { if (this === window || this === document || this === document.documentElement) P.ls++; return ael.call(this, t, f, o); };
  EventTarget.prototype.removeEventListener = function (t, f, o) { if (this === window || this === document || this === document.documentElement) P.ls--; return rel.call(this, t, f, o); };
  const si = window.setInterval, ci = window.clearInterval;
  window.setInterval = function (f, ms, ...a) { const id = si(f, ms, ...a); P.iv.add(id); return id; };
  window.clearInterval = function (id) { P.iv.delete(id); return ci(id); };
  let last = 0;
  const loop = (t) => { if (P.rec && last) P.frames.push(t - last); last = t; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  P.start = () => { P.frames = []; P.rec = true; };
  P.stop = () => { P.rec = false; const f = P.frames.slice().sort((a, b) => a - b); const sum = f.reduce((a, b) => a + b, 0);
    return { n: f.length, max: Math.round(f[f.length - 1] || 0), p95: Math.round(f[Math.floor(f.length * 0.95)] || 0), over34: f.filter((x) => x > 34).length, over50: f.filter((x) => x > 50).length, over100: f.filter((x) => x > 100).length, blockedMs: Math.round(f.filter((x) => x > 50).reduce((a, b) => a + b - 16.7, 0)), spanMs: Math.round(sum) }; };
  // A pushed gallery screen, else the list in the shown ERO tab (Saved, Downloads, History are tabs).
  const top = () => { const v = document.querySelectorAll('.tn-v.is-open, .tn-ero-pane.is-active .tn-v.is-embedded'); return v[v.length - 1] || null; };
  P.top = top;
  P.snap = () => { let dec = 0, loaded = 0; for (const im of document.images) if (im.complete && im.naturalWidth) { loaded++; dec += im.naturalWidth * im.naturalHeight * 4; }
    const ids = [...((top() || document).querySelectorAll('.tn-m-tile[data-post],.tn-m-tile[data-x]'))].map((e) => e.dataset.post || e.dataset.x);
    return { nodes: document.getElementsByTagName('*').length, imgs: document.images.length, loaded, decodedMB: +(dec / 1048576).toFixed(1), blobImgs: document.querySelectorAll('img[src^="blob:"]').length,
      tiles: ids.length, dupTiles: ids.length - new Set(ids).size, slides: document.querySelectorAll('[data-slide]').length, videos: document.getElementsByTagName('video').length, screens: document.querySelectorAll('.tn-v').length,
      io: { ...P.io }, mo: { ...P.mo }, listeners: P.ls, intervals: P.iv.size, heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(1) : null, ls: localStorage.length }; };
  /** Click (optional) then wait (rAF polling) until the scope holds >= min matches of sel. */
  P.run = (click, until, timeout) => new Promise((resolve) => {
    const before = top();
    const t0 = performance.now();
    if (click) { const el = (top() || document).querySelector(click) || document.querySelector(click); if (!el) return resolve({ error: 'missing ' + click }); el.click(); }
    const check = () => {
      const v = top();
      const scope = until.doc ? document : v;
      const ok = scope && (!until.newScreen || v !== before);
      const n = ok ? scope.querySelectorAll(until.sel).length : 0;
      const ms = Math.round(performance.now() - t0);
      if (n >= (until.min || 1)) return resolve({ ms, n });
      if (ms > timeout) return resolve({ ms, n, timeout: true });
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  /** Type into the top screen's [data-search] one key at a time: sync handler time + time to the next painted frame. */
  P.type = async (text, gapMs) => {
    const input = top().querySelector('[data-search]');
    const res = [];
    for (const ch of text) {
      input.value += ch;
      const t = performance.now();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const sync = performance.now() - t;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      res.push({ ch, syncMs: Math.round(sync), paintMs: Math.round(performance.now() - t) });
      await new Promise((r) => setTimeout(r, gapMs));
    }
    return res;
  };
})();`;

let budgetFailed = false;
interface Row { name: string; ms?: number | string; frames?: Json; snap?: Json; calls?: Record<string, number>; note?: string; extra?: Json }

async function main(): Promise<void> {
  const realLaunch = webkit.launch.bind(webkit);
  if (engine === 'chrome') {
    webkit.launch = ((o?: Parameters<typeof webkit.launch>[0]) => chromium.launch({ ...(o ?? {}), channel: 'chrome', headless: true, args: ['--mute-audio', '--enable-precise-memory-info'] }));
  }
  const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
  const rows: Row[] = [];
  const core: Json = {};
  try {
    await env.prepare();
    await env.launch();
    webkit.launch = realLaunch;
    await env.reset();
    // Stress sources + the extreme store go into the seed snapshot, so every reset() starts from them.
    for (const s of SOURCES) await env.core.call('media.add', { code: stressAdapter(s.id, s.name, s.cfg) });
    // The core batches its state writes: write them now, so the snapshot holds a state file to seed.
    await env.core.call('media.flush').catch(() => undefined);
    const snapshotDir = (env as unknown as { snapshotDir: string }).snapshotDir;
    const rel = path.relative(env.core.dir, env.core.localAppDir);
    for (const name of readdirSync(env.core.dir)) {
      rmSync(path.join(snapshotDir, name), { recursive: true, force: true });
      cpSync(path.join(env.core.dir, name), path.join(snapshotDir, name), { recursive: true });
    }
    const appDir = path.join(snapshotDir, rel);
    writeFileSync(path.join(appDir, 'media', 'sources', 'qa-stress-broken.js'), throwingAdapter('qa-stress-broken', 'Stress Broken'));
    const statePath = path.join(appDir, 'media', 'state.json');
    mkdirSync(path.dirname(statePath), { recursive: true });
    const state = (existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { history: [], follows: [] }) as Json & { saved?: Json[]; history: Json[]; downloads?: Json[]; follows: Json[] };
    const now = Date.UTC(2026, 9, 6, 10);
    const srcs = ['qa-stress-normal', 'qa-stress-big', 'qa-gallery-one'];
    state.saved = Array.from({ length: 5000 }, (_, k) => ({ sourceId: srcs[k % 3], post: stressTile(k + 1), at: now - k * 60_000 }));
    state.history = Array.from({ length: 300 }, (_, k) => ({ sourceId: srcs[k % 3], post: stressTile(k + 1), at: now - k * 90_000, ...(k % 2 ? { position: 30, duration: 600 } : {}) }));
    state.downloads = Array.from({ length: 1000 }, (_, k) => ({ sourceId: srcs[k % 3], post: stressTile(k + 1), at: now - k * 120_000, id: `dl${k}`, files: [{ name: 'cover.png', kind: 'photo', bytes: 40_000 }, { name: 'v01.mp4', kind: 'video', bytes: 4_000_000 }] }));
    state.follows = Array.from({ length: 200 }, (_, k) => ({ sourceId: srcs[k % 2], group: { kind: k % 2 ? 'person' : 'genre', id: (k % 2 ? 'a' : 'g') + k, name: `Followed ${k}` }, at: now - k * 1000 }));
    writeFileSync(statePath, JSON.stringify(state));
    core.stateJsonKB = Math.round(statSync(statePath).size / 1024);
    await env.reset();

    const page = env.page;
    await page.addInitScript(PROBE);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push('PAGEERROR ' + String(e).slice(0, 200)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
    if (engine === 'chrome') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    }
    await page.reload();
    await page.locator('[data-testid="screen-library"]').waitFor({ timeout: 30_000 });
    await sleep(800);
    for (let k = 0; k < 3 && (await page.locator('#overlay-root .sheet-body').count()) > 0; k++) { await page.keyboard.press('Escape'); await sleep(400); }

    const ev = <T,>(fn: string): Promise<T> => page.evaluate<T>(fn);
    const snap = (): Promise<Json> => ev<Json>('window.__st.snap()');
    const calls = (from: number): Record<string, number> => {
      const c: Record<string, number> = {};
      for (const m of env.coreCalls.slice(from)) c[m] = (c[m] ?? 0) + 1;
      return c;
    };
    const run = (click: string | null, until: Json, timeout = 20_000): Promise<{ ms: number; n: number; timeout?: boolean; error?: string }> =>
      page.evaluate(([c, u, t]) => (window as unknown as { __st: { run(a: unknown, b: unknown, c: unknown): Promise<{ ms: number; n: number; timeout?: boolean; error?: string }> } }).__st.run(c, u, t), [click, until, timeout] as const);
    const want = (n: string): boolean => only.length === 0 || only.includes(n);
    const scenario = async (name: string, fn: (r: Row) => Promise<void>): Promise<void> => {
      if (!want(name.split(':')[0] as string)) return;
      const r: Row = { name };
      const c0 = env.coreCalls.length;
      await ev('window.__st.start()');
      try {
        await fn(r);
      } catch (e) {
        r.note = `threw: ${String(e).split('\n')[0]?.slice(0, 200)}`;
      }
      r.frames = await ev<Json>('window.__st.stop()');
      r.snap = await snap();
      r.calls = calls(c0);
      rows.push(r);
      console.log(`${name.padEnd(34)} ${String(r.ms ?? '').padStart(7)} ms  maxFrame ${String(r.frames.max).padStart(5)}  >50ms ${String(r.frames.over50).padStart(3)}  nodes ${String(r.snap.nodes).padStart(6)}  imgs ${String(r.snap.imgs).padStart(5)} (${String(r.snap.decodedMB)} MB)  ${r.note ?? ''}`);
    };
    const back = async (): Promise<void> => {
      await page.locator('.tn-v.is-open').last().locator('.hd [data-act="close"]').first().click({ timeout: 3000 }).catch(() => undefined);
      await sleep(700);
    };
    const toHome = async (): Promise<void> => {
      for (let k = 0; k < 6 && (await page.locator('.tn-v.is-open').count()) > 0; k++) {
        // JS click: the feed hides its bar (and its close button) while a video plays.
        const closed = await ev<boolean>(`(() => { const b = window.__st.top()?.querySelector('[data-fclose], .hd [data-act="close"]'); if (b) b.click(); return !!b; })()`);
        if (!closed) await page.keyboard.press('Escape');
        await sleep(600);
      }
      // ERO › Home tab (Saved, Downloads and History are tabs beside it).
      if ((await page.locator('[data-testid="ero-tab-home"][aria-selected="true"]').count()) === 0) await page.locator('[data-testid="ero-tab-home"]').click().catch(() => undefined);
      await sleep(300);
    };
    const scrollBottom = async (times: number, gap = 700): Promise<number[]> => {
      const tiles: number[] = [];
      for (let k = 0; k < times; k++) {
        await ev(`(() => { const b = window.__st.top().querySelector('.body'); b.scrollTop = b.scrollHeight; })()`);
        await sleep(gap);
        tiles.push(await ev<number>(`window.__st.top().querySelectorAll('.tn-m-tile[data-post]').length`));
      }
      return tiles;
    };
    const TILE = '.tn-m-grid .tn-m-tile[data-post]';

    // 1. ERO home
    await scenario('ero-home', async (r) => {
      // ERO is a main section: open the section switcher, then time the tap on ERO.
      await page.locator('[data-testid="section-switcher"]').click();
      const res = await run('[data-testid="section-ero"]', { sel: '[data-media-src]', min: 9, doc: true });
      r.ms = res.ms;
      await sleep(1500);
      r.extra = { sources: await page.locator('[data-media-src]').count() };
    });

    // 2. Genres: 15,000 + 15,000 (+5 x 500) genres, cold (no genres.json yet), then typing.
    await scenario('genres:open-cold', async (r) => {
      const res = await run('[data-media-genres]', { sel: '[data-genre]', min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(1000);
      r.extra = { chips: await page.locator('[data-genre]').count(), cats: await page.locator('[data-cat]').count() };
    });
    await scenario('genres:type-6-keys', async (r) => {
      const keys = await page.evaluate(() => (window as unknown as { __st: { type(t: string, g: number): Promise<{ ch: string; syncMs: number; paintMs: number }[]> } }).__st.type('asian ', 60));
      r.ms = Math.max(...keys.map((k) => k.paintMs));
      r.extra = { keys, chipsAfter: await page.locator('[data-genre]').count() };
      await ev(`(() => { const i = window.__st.top().querySelector('[data-search]'); i.value = ''; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await sleep(500);
    });
    await scenario('genres:close-reopen-warm', async (r) => {
      await back();
      const res = await run('[data-media-genres]', { sel: '[data-genre]', min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(600);
      await back();
    });

    // 3. A source with 3,000-post pages.
    await scenario('big-page:open', async (r) => {
      const res = await run('[data-media-src="qa-stress-big"]', { sel: TILE, min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(2500);
    });
    await scenario('big-page:scroll-2-pages', async (r) => {
      const t0 = Date.now();
      r.extra = { tilesPerStep: await scrollBottom(4, 1500) };
      r.ms = Date.now() - t0;
    });
    await scenario('big-page:close', async (r) => {
      const t0 = Date.now();
      await back();
      r.ms = Date.now() - t0;
      await sleep(1500);
    });

    // 4. Endless same page (hasNext forever) and half-repeating pages.
    await scenario('loop:open-scroll-12', async (r) => {
      const res = await run('[data-media-src="qa-stress-loop"]', { sel: TILE, min: 1, newScreen: true });
      r.ms = res.ms;
      await sleep(800);
      r.extra = { tilesPerStep: await scrollBottom(12) };
      await sleep(3000);
      r.extra.peak = await snap();
      await back();
    });
    await scenario('dupes:open-scroll-8', async (r) => {
      const res = await run('[data-media-src="qa-stress-dupes"]', { sel: TILE, min: 1, newScreen: true });
      r.ms = res.ms;
      await sleep(800);
      r.extra = { tilesPerStep: await scrollBottom(8) };
    });
    await scenario('dupes:back', async () => { await back(); });

    // 5. Slow (5 s pages), flaky (every other page throws), broken (create() throws).
    await scenario('slow:open', async (r) => {
      const res = await run('[data-media-src="qa-stress-slow"]', { sel: TILE, min: 1, newScreen: true }, 15_000);
      r.ms = res.ms;
      r.extra = { skeletonFirst: true };
    });
    await scenario('slow:back-then-normal', async (r) => {
      // Leave while page 2 loads, open another source at once: does the stale request delay it?
      await ev(`(() => { const b = window.__st.top().querySelector('.body'); b.scrollTop = b.scrollHeight; })()`);
      await sleep(300);
      await back();
      const res = await run('[data-media-src="qa-stress-dupes"]', { sel: TILE, min: 1, newScreen: true });
      r.ms = res.ms;
      r.extra = { inFlightAfter: env.inFlight };
      await back();
    });
    await scenario('flaky:open-scroll-6', async (r) => {
      const res = await run('[data-media-src="qa-stress-flaky"]', { sel: TILE, min: 1, newScreen: true });
      r.ms = res.ms;
      await sleep(500);
      const tiles = await scrollBottom(6);
      r.extra = { tilesPerStep: tiles, errorRows: await page.locator('.tn-v.is-open [data-err], .tn-v.is-open [data-retry]').count(), peak: await snap() };
      await back();
    });
    await scenario('broken:open', async (r) => {
      const res = await run('[data-media-src="qa-stress-broken"]', { sel: '[data-err], [data-retry], .tn-m-empty, .empty', min: 1, newScreen: true });
      r.ms = res.ms;
      r.extra = { text: (await page.locator('.tn-v.is-open').last().locator('.body').innerText().catch(() => '')).slice(0, 160) };
      await back();
    });

    // 6. Lookups that block a list: Both (post() per tile, 300 ms each) and Longest (length per tile).
    await scenario('normal:open', async (r) => {
      const res = await run('[data-media-src="qa-stress-normal"]', { sel: TILE, min: 1, newScreen: true });
      r.ms = res.ms;
      await sleep(4000);
    });
    await scenario('normal:chip-both', async (r) => {
      const res = await run('[data-filter="both"]', { sel: `${TILE} .tn-m-bsep`, min: 1 }, 60_000);
      r.ms = res.ms;
      r.note = res.timeout ? 'no Both tile within 60 s' : '';
    });
    await scenario('normal:chip-all-then-video', async (r) => {
      await page.locator('.tn-v.is-open').last().locator('[data-filter="all"]').click();
      await sleep(300);
      const t0 = Date.now();
      await page.locator('.tn-v.is-open').last().locator('[data-filter="video"]').click();
      const res = await run(null, { sel: TILE, min: 6 }, 60_000);
      r.ms = Date.now() - t0;
      r.extra = { tiles: res.n, inFlight: env.inFlight };
    });
    await scenario('normal:filter-longest', async (r) => {
      await page.locator('.tn-v.is-open').last().locator('[data-filter="all"]').click();
      await sleep(400);
      await page.locator('.tn-v.is-open').last().locator('[data-filters]').first().click();
      await sleep(700);
      await page.locator('#overlay-root button', { hasText: /^Longest$/ }).first().click();
      const t0 = Date.now();
      await page.locator('[data-testid="gallery-filters-done"]').click();
      await sleep(150);
      const res = await run(null, { sel: TILE, min: 1 }, 90_000);
      r.ms = Date.now() - t0;
      r.extra = { tiles: res.n };
    });

    // 7. 500-photo and 300-video posts (from the source's search).
    await scenario('post:photos500', async (r) => {
      await toHome();
      await page.locator('[data-media-src="qa-stress-normal"]').click();
      await page.locator('.tn-v.is-open').last().locator(TILE).first().waitFor({ timeout: 20_000 });
      const input = page.locator('.tn-v.is-open').last().locator('[data-search]').first();
      await input.fill('specials');
      await input.press('Enter');
      await page.locator('.tn-v.is-open').last().locator('[data-post="p-photos500"]').waitFor({ timeout: 20_000 });
      await sleep(500);
      const res = await run('[data-post="p-photos500"]', { sel: '.tn-m-ph[data-photo]', min: 1, newScreen: true });
      r.ms = res.ms;
      for (let k = 0; k < 12; k++) {
        await ev(`(() => { const b = window.__st.top().querySelector('.body'); b.scrollTop = b.scrollHeight; })()`);
        await sleep(600);
      }
      await sleep(1500);
      r.extra = { photoTiles: await page.locator('.tn-v.is-open').last().locator('.tn-m-ph[data-photo]').count(), peak: await snap() };
      await back();
      await sleep(800);
    });
    await scenario('post:videos300', async (r) => {
      const res = await run('[data-post="p-videos300"]', { sel: '[data-big-title]', min: 1, newScreen: true });
      r.ms = res.ms;
      await sleep(2500);
      r.extra = { screen: await page.locator('.tn-v.is-open').last().getAttribute('data-testid'), videoTiles: await page.locator('.tn-v.is-open').last().locator('[data-vtiles] > *').count(), peak: await snap() };
      await back();
    });

    // 8. Saved 5,000, Downloads 1,000, History 300.
    await scenario('saved:open', async (r) => {
      await toHome();
      const res = await run('[data-testid="ero-tab-saved"]', { sel: '.tn-m-tile[data-x]', min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(2000);
    });
    await scenario('saved:unsave-first-tile', async (r) => {
      // tilePosts keeps the last 3,000 tiles drawn: the first tile of a 5,000 list was evicted.
      const before = (await env.core.call<unknown[]>('media.saved')).length;
      await ev(`window.__st.top().querySelector('.tn-m-tile [data-tsave]').click()`);
      await sleep(2500);
      const after = (await env.core.call<unknown[]>('media.saved')).length;
      r.extra = { before, after, worked: after === before - 1 };
      r.note = after === before - 1 ? '' : 'corner bookmark did nothing';
    });
    await scenario('saved:unsave-last-tile', async (r) => {
      const before = (await env.core.call<unknown[]>('media.saved')).length;
      await ev(`(() => { const t = window.__st.top().querySelectorAll('.tn-m-tile [data-tsave]'); t[t.length - 1].click(); })()`);
      await sleep(2500);
      const after = (await env.core.call<unknown[]>('media.saved')).length;
      r.extra = { before, after, worked: after === before - 1 };
    });
    await scenario('downloads:open', async (r) => {
      await toHome();
      const res = await run('[data-testid="ero-tab-downloads"]', { sel: '.tn-m-tile', min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(2000);
    });
    await scenario('history:open', async (r) => {
      await toHome();
      const res = await run('[data-testid="ero-tab-recent"]', { sel: 'img, .tn-m-tile, [data-post]', min: 1, newScreen: true }, 30_000);
      r.ms = res.ms;
      await sleep(1500);
    });

    // 9. Watch (mixed feed over every source; ids collide across sources) and swipes.
    await scenario('watch:open', async (r) => {
      await toHome();
      const res = await run('[data-testid="ero-tab-watch"]', { sel: '[data-slide]', min: 1, newScreen: true }, 60_000);
      r.ms = res.ms;
      await sleep(2000);
    });
    await scenario('watch:swipe-12', async (r) => {
      const s0 = await ev<number>(`document.querySelectorAll('[data-slide]').length`);
      const per: number[] = [];
      for (let k = 0; k < 12; k++) {
        const t = await ev<number>(`(() => { const f = document.querySelector('[data-feed]'); const t = performance.now(); f.scrollTop += f.clientHeight; return t; })()`);
        await sleep(700);
        per.push(Math.round((await ev<number>('performance.now()')) - t));
      }
      r.extra = { slidesBefore: s0, slidesAfter: await ev<number>(`document.querySelectorAll('[data-slide]').length`) };
    });
    await scenario('watch:jump-to-end-page2', async (r) => {
      // Reach the end of the first mixed page so page 2 loads; count how many page-2 videos arrive.
      const s0 = await ev<number>(`document.querySelectorAll('[data-slide]').length`);
      await ev(`(() => { const f = document.querySelector('[data-feed]'); f.scrollTop = f.scrollHeight - f.clientHeight * 2; })()`);
      await sleep(1500);
      // Videos loaded = the feed's scroll length in screens (only a few slides are in the page at a time).
      const loaded = `(() => { const f = document.querySelector('[data-feed]'); return Math.round(f.scrollHeight / Math.max(1, f.clientHeight)); })()`;
      const v0 = await ev<number>(loaded);
      await ev(`(() => { const f = document.querySelector('[data-feed]'); f.scrollTop = f.scrollHeight; })()`);
      await sleep(4000);
      const s1 = await ev<number>(`document.querySelectorAll('[data-slide]').length`);
      const v1 = await ev<number>(loaded);
      r.extra = { slidesBefore: s0, slidesAfter: s1, videosBefore: v0, videosAfter: v1, added: v1 - v0 };
    });

    // 10. Search All with 30,000 genres in the "did you mean" / genre matching.
    await scenario('search-all:big-tits', async (r) => {
      await toHome();
      await page.locator('[data-media-search]').click();
      await sleep(1200);
      const input = page.locator('.tn-v.is-open').last().locator('[data-search]').first();
      await input.fill('big tits');
      const t0 = Date.now();
      await input.press('Enter');
      const res = await run(null, { sel: '[data-row] .tn-m-tile[data-post]', min: 1 }, 60_000);
      r.ms = Date.now() - t0;
      await sleep(3000);
      r.extra = { rows: await page.locator('.tn-v.is-open').last().locator('[data-row]').count(), first: res };
    });
    await scenario('search-all:typo', async (r) => {
      const input = page.locator('.tn-v.is-open').last().locator('[data-search]').first();
      await input.fill('asain lingeri');
      const t0 = Date.now();
      await input.press('Enter');
      await sleep(4000);
      r.ms = Date.now() - t0;
    });

    // 11. Leaks: open + close the big source 5 times; what stays behind.
    await scenario('leak:big-source-x5', async (r) => {
      await toHome();
      const s0 = await snap();
      for (let k = 0; k < 5; k++) {
        await run('[data-media-src="qa-stress-big"]', { sel: TILE, min: 1, newScreen: true }, 60_000);
        await sleep(1500);
        await back();
        await sleep(500);
      }
      await sleep(2000);
      r.extra = { before: s0 };
    });

    // Core-side costs, measured on the core directly (Node JIT: on the phone's JSC expect several times slower).
    const time = async <T,>(fn: () => Promise<T>): Promise<[T, number]> => { const t = performance.now(); const v = await fn(); return [v, Math.round(performance.now() - t)]; };
    const [g, gMs] = await time(() => env.core.call<{ genres: { aka?: string[]; sources: string[] }[]; categories: { members?: unknown[] }[] }>('media.genres', { refresh: true }));
    const gJson = JSON.stringify(g);
    core.genres = { ms: gMs, count: g.genres.length, categories: g.categories.length, memberCopies: g.categories.reduce((a, c) => a + (c.members?.length ?? 0), 0), payloadKB: Math.round(gJson.length / 1024) };
    const [, gWarm] = await time(() => env.core.call('media.genres', {}));
    (core.genres as Json).warmMs = gWarm;
    const [big, bigMs] = await time(() => env.core.call<{ items: unknown[] }>('media.latest', { sourceId: 'qa-stress-big', page: 1, filter: 'all' }));
    core.bigPage = { ms: bigMs, items: big.items.length, payloadKB: Math.round(JSON.stringify(big).length / 1024) };
    const [, bothMs] = await time(() => env.core.call('media.latest', { sourceId: 'qa-stress-normal', page: 3, filter: 'both' }));
    core.bothPageMs = bothMs;
    const [, longMs] = await time(() => env.core.call('media.latest', { sourceId: 'qa-stress-normal', page: 5, filter: 'all', filters: { sort: 'longest' } }));
    core.longestPageMs = longMs;
    const progress: number[] = [];
    for (let k = 0; k < 10; k++) progress.push((await time(() => env.core.call('media.progress', { sourceId: 'qa-stress-normal', postId: 'p5', position: k * 5, duration: 600 })))[1]);
    core.progressWriteMs = { min: Math.min(...progress), max: Math.max(...progress), avg: Math.round(progress.reduce((a, b) => a + b, 0) / progress.length) };
    const [, saveMs] = await time(() => env.core.call('media.save', { sourceId: 'qa-stress-normal', post: stressTile(9001), on: true }));
    core.saveOneMs = saveMs;
    const [ph, phMs] = await time(() => env.core.call<{ photos: unknown[] }>('media.post', { sourceId: 'qa-stress-normal', postId: 'p-photos500' }));
    core.post500 = { ms: phMs, photos: ph.photos.length, payloadKB: Math.round(JSON.stringify(ph).length / 1024) };
    const [sv, svMs] = await time(() => env.core.call<unknown[]>('media.saved'));
    core.savedList = { ms: svMs, items: sv.length, payloadKB: Math.round(JSON.stringify(sv).length / 1024) };
    core.stateJsonKBAfter = Math.round(statSync(path.join(env.core.localAppDir, 'media', 'state.json')).size / 1024);
    const gFile = path.join(env.core.localAppDir, 'media', 'genres.json');
    if (existsSync(gFile)) core.genresJsonKB = Math.round(statSync(gFile).size / 1024);
    core.adapterStats = {};
    for (const s of ['qa-stress-normal', 'qa-stress-big', 'qa-stress-loop']) {
      const st = await env.core.call<{ items: { title: string }[] }>('media.search', { sourceId: s, query: '__stats', page: 1 }).catch(() => null);
      (core.adapterStats as Json)[s] = st?.items[0]?.title ?? null;
    }
    core.coreErrors = env.coreErrors.slice(0, 30);
    // Budgets that lock in the speed work (WebKit, the app's engine; a full run only). A miss fails the run.
    if (engine === 'webkit' && only.length === 0) {
      const row = (n: string): Row | undefined => rows.find((x) => x.name === n);
      const num = (v: unknown): number => (typeof v === 'number' ? v : Number.NaN);
      const budgets: [string, boolean, string][] = [];
      const want = (name: string, ok: boolean, detail: string): void => void budgets.push([name, ok, detail]);
      const g = row('genres:open-cold');
      want('15,000-genre screen opens under 1.5 s, no frame over 300 ms', num(g?.ms) < 1500 && num(g?.frames?.max) < 300, `${String(g?.ms)} ms, max frame ${String(g?.frames?.max)}`);
      const bp = row('big-page:open');
      want('3,000-post page: no frame over 400 ms', num(bp?.frames?.max) < 400, `max frame ${String(bp?.frames?.max)}`);
      const bs = row('big-page:scroll-2-pages');
      want('3,000-post pages scrolled: DOM stays under 8,000 nodes', num(bs?.snap?.nodes) < 8000, `${String(bs?.snap?.nodes)} nodes`);
      const bc = row('big-page:close');
      want('closing a long list takes under 1.5 s', num(bc?.ms) < 1500, `${String(bc?.ms)} ms`);
      const lp = row('loop:open-scroll-12');
      want('a site repeating one page: no duplicate tiles, paging stops', num((lp?.extra?.peak as Json | undefined)?.dupTiles) === 0 && num(lp?.calls?.['media.latest']) <= 12, `dup ${String((lp?.extra?.peak as Json | undefined)?.dupTiles)}, ${String(lp?.calls?.['media.latest'])} page calls`);
      const dp = row('dupes:open-scroll-8');
      want('pages with repeats: no duplicate tiles', num(dp?.snap?.dupTiles) === 0, `dup ${String(dp?.snap?.dupTiles)}`);
      const so = row('saved:open');
      want('Saved (5,000) opens with no frame over 300 ms and under 3,000 nodes', num(so?.frames?.max) < 300 && num(so?.snap?.nodes) < 3000, `max frame ${String(so?.frames?.max)}, ${String(so?.snap?.nodes)} nodes`);
      want('Saved first-tile bookmark works past 3,000 tiles', row('saved:unsave-first-tile')?.extra?.worked === true, String(row('saved:unsave-first-tile')?.extra?.worked));
      const dl = row('downloads:open');
      want('Downloads (1,000) opens with no frame over 300 ms', num(dl?.frames?.max) < 300, `max frame ${String(dl?.frames?.max)}`);
      const wo = row('watch:open');
      want('Watch shows its first video under 2.5 s (a 5 s source does not hold it)', num(wo?.ms) < 2500, `${String(wo?.ms)} ms`);
      const ws = row('watch:swipe-12');
      want('12 swipes keep at most 9 slides in the page', num(ws?.extra?.slidesAfter) <= 9, `${String(ws?.extra?.slidesAfter)} slides`);
      // WebKit here paints in software at 3x (a plain grid scroll frame is ~100 ms): this guards against the old
      // multi-second swipe stalls; the per-swipe script cost is measured in tools/gallery-perf.ts (Chrome long tasks).
      // Measured 186-330 ms over three runs (paint-bound, noisy), against 6,122 ms before the windowed feed.
      want('12 swipes: no frame over 500 ms (WebKit, software paint)', num(ws?.frames?.max) < 500, `max frame ${String(ws?.frames?.max)}`);
      const sa = row('search-all:big-tits');
      want('Search All over 30,000 genres: no frame over 300 ms', num(sa?.frames?.max) < 300, `max frame ${String(sa?.frames?.max)}`);
      core.budgets = budgets.map(([name, ok, detail]) => ({ name, ok, detail }));
      console.log('\nbudgets:');
      for (const [name, ok, detail] of budgets) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${detail})`);
      budgetFailed = budgets.some(([, ok]) => !ok);
    }
    core.pageErrors = errors.slice(0, 30);
    console.log('\ncore:', JSON.stringify(core, null, 1));
  } finally {
    webkit.launch = realLaunch;
    writeFileSync(path.join(out, `stress-${engine}.json`), JSON.stringify({ engine, cpuThrottle: engine === 'chrome' ? cpuRate : 1, rows, core }, null, 1));
    console.log(`\nwrote ${path.join(out, `stress-${engine}.json`)}`);
    await env.close().catch(() => undefined);
  }
}

await main();
process.exit(budgetFailed ? 1 : 0);
