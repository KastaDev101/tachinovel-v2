// Gallery performance harness (demo mode, never a real site): the real built UI + core against synthetic
// galleries (tests/crawler/fake-gallery.ts, made bigger here: 480 posts, unique 360×480 covers, site latency
// simulated on the core calls and the image loads). Measures, per engine:
//   - time from tap to first tile / first picture / every on-screen picture (sources, Search All, genre, Saved,
//     Downloads, History);
//   - continuous scrolling of a 360-tile grid with paging: frame times (rAF deltas), long frames, long tasks
//     (Chrome: long-animation-frame with script attribution), waits at the bottom, DOM growth, observer callback
//     cost, innerHTML/insertAdjacentHTML cost, layout/style counts (Chrome CDP), core calls per kind;
//   - the swipe feed opened from that grid: 30 swipes, per-swipe frames, setActive cost, mounted videos/slides;
//   - watcher redraws (a save in the feed with a 360-tile grid behind it, a tile save inside a 300-post Saved).
// Engines: WebKit (the app's engine; no CPU throttling on Windows, no video) and Google Chrome headless with CDP
// CPU throttling (default 4x, a phone proxy; plays the test video). Nothing opens on screen (headless only).
//
//   node tools/gallery-perf.ts [--engine=webkit,chrome] [--cpu=4] [--no-build] [--tiles=360] [--swipes=30]
//                              [--latency=list:700,post:350,image:120,video:150] [--www=<build dir>] [--out=<dir>]
// Results: a table on stdout, JSON per engine in <out> (default .cache/gallery-perf).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import zlib from 'node:zlib';
import { chromium, webkit, type CDPSession, type Page } from 'playwright-core';
import { buildAll } from './build.ts';
import { CrawlEnv, deviceHtml, inlineScript } from '../tests/crawler/env.ts';
import { GALLERY_SITE, galleryAdapter } from '../tests/crawler/fake-gallery.ts';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const engines = arg('engine', 'webkit,chrome').split(',').filter((e): e is 'webkit' | 'chrome' => e === 'webkit' || e === 'chrome');
const cpuRate = Number(arg('cpu', '4'));
const targetTiles = Number(arg('tiles', '360'));
const swipes = Number(arg('swipes', '30'));
/** --feed-only: just the plain grid scroll + the feed (reel start times), for quick before/after runs. */
const feedOnly = args.includes('--feed-only');
const out = path.resolve(root, arg('out', path.join('.cache', 'gallery-perf')));
const latency = { list: 700, post: 350, image: 120, video: 150 };
for (const part of arg('latency', '').split(',').filter(Boolean)) {
  const [k, v] = part.split(':');
  if (k === 'list' || k === 'post' || k === 'image' || k === 'video') latency[k] = Number(v);
}
// --www=<dir>: measure an existing build (e.g. a copy of an older one for a before/after); implies --no-build.
const wwwArg = arg('www', '');
const www = wwwArg ? path.resolve(root, wwwArg) : path.join(root, '.cache', 'galperf-www');
mkdirSync(out, { recursive: true });
if (!args.includes('--no-build') && !wwwArg) await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
const html = deviceHtml(readFileSync(path.join(www, 'index.html'), 'utf8'));
const bundle = inlineScript(html) ?? '';
const htmlLines = html.split('\n');
const TINY_MP4 = readFileSync(path.join(root, 'tests', 'fixtures', 'media', 'tiny.mp4'));

// ---------------------------------------------------------------------------------------------------------------
// Synthetic data: two big sources (plain <img> covers; covers through the core relay = a source with imageHeaders).

const PLAIN = 'qa-perf-plain';
const RELAY = 'qa-perf-relay';
const TOTAL = 480;
const PER_PAGE = 24;

function perfAdapter(id: string, name: string, relay: boolean): string {
  let code = galleryAdapter(id, name, 0);
  const swap = (from: string | RegExp, to: string): void => {
    const next = code.replace(from, to);
    if (next === code) throw new Error(`perf adapter: pattern not found: ${String(from)}`);
    code = next;
  };
  swap('const TOTAL = 60;', `const TOTAL = ${TOTAL};`);
  // Unique covers (a real list never repeats 9 pictures), served at 360×480 below.
  swap("cover: SITE + '/c/' + ((i + V) % 9) + '.png'", `cover: SITE + '/c/' + (${relay ? 2000 : 1000} + i) + '.png'`);
  swap(/list\.slice\(\(page - 1\) \* 12, page \* 12\), hasNext: page \* 12 < list\.length/, `list.slice((page - 1) * ${PER_PAGE}, page * ${PER_PAGE}), hasNext: page * ${PER_PAGE} < list.length`);
  if (relay) swap("icon: SITE + '/i/' + V + '.png',", "icon: SITE + '/i/' + V + '.png', imageHeaders: { Referer: SITE + '/' },");
  return code;
}

/** A 360×480 PNG: gradient + noise on every 8th row (decode cost of a real cover; ~60 KB, like a mid-size JPEG). */
const coverCache = new Map<number, Buffer>();
function coverPng(n: number): Buffer {
  const hit = coverCache.get(n);
  if (hit) return hit;
  const w = 360;
  const h = 480;
  let s = (n * 2654435761) >>> 0;
  const rnd = (): number => ((s = (Math.imul(s, 1103515245) + 12345) >>> 0) >>> 24) & 7;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const a = [40 + ((n * 37) % 160), 40 + ((n * 59) % 160), 40 + ((n * 83) % 160)];
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const o = y * (w * 3 + 1) + 1 + x * 3;
      for (let c = 0; c < 3; c++) raw[o + c] = Math.min(255, ((a[c] as number) + ((y * (c + 1)) >> 3) + ((x >> 4) * 3) + (y % 8 === 0 ? rnd() : 0)) & 255);
    }
  }
  const crc = (buf: Buffer): number => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
  coverCache.set(n, png);
  return png;
}

// ---------------------------------------------------------------------------------------------------------------
// In-page probe (runs before the app): observer/DOM-write wrappers, long tasks, frame recorder, drivers.

const PROBE = String.raw`(() => {
  const now = () => performance.now();
  const P = window.__perf = { io: {}, mo: {}, dw: { innerHTML: { n: 0, ms: 0 }, insertAdjacentHTML: { n: 0, ms: 0 } }, big: [], gbcr: 0, lt: [], loaf: [], hasLT: false, hasLoAF: false };
  const label = (fn) => String(fn).replace(/\s+/g, ' ').slice(0, 110);
  const RealIO = window.IntersectionObserver;
  function IO(cb, opts) {
    const key = 'IO[' + ((opts && opts.rootMargin) || '0px') + (opts && opts.threshold != null ? ' t' + opts.threshold : '') + '] ' + label(cb);
    const st = P.io[key] || (P.io[key] = { n: 0, ms: 0, max: 0, entries: 0 });
    return new RealIO(function (entries, obs) { const t = now(); try { return cb.call(this, entries, obs); } finally { const d = now() - t; st.n++; st.ms += d; st.entries += entries.length; if (d > st.max) st.max = d; } }, opts);
  }
  IO.prototype = RealIO.prototype;
  window.IntersectionObserver = IO;
  const RealMO = window.MutationObserver;
  function MO(cb) {
    const key = 'MO ' + label(cb);
    const st = P.mo[key] || (P.mo[key] = { n: 0, ms: 0, max: 0, records: 0 });
    return new RealMO(function (recs, obs) { const t = now(); try { return cb.call(this, recs, obs); } finally { const d = now() - t; st.n++; st.ms += d; st.records += recs.length; if (d > st.max) st.max = d; } });
  }
  MO.prototype = RealMO.prototype;
  window.MutationObserver = MO;
  const big = (key, ms, len) => { if (P.big.length < 400) P.big.push({ key, ms, len, t: now(), stack: String(new Error().stack || '').split('\n').slice(2, 6).join(' | ') }); };
  const d = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  Object.defineProperty(Element.prototype, 'innerHTML', { configurable: true, enumerable: d.enumerable, get: d.get, set(v) { const t = now(); d.set.call(this, v); const ms = now() - t; P.dw.innerHTML.n++; P.dw.innerHTML.ms += ms; if (ms > 4) big('innerHTML', ms, String(v).length); } });
  const iah = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function (pos, text) { const t = now(); const r = iah.call(this, pos, text); const ms = now() - t; P.dw.insertAdjacentHTML.n++; P.dw.insertAdjacentHTML.ms += ms; if (ms > 4) big('insertAdjacentHTML', ms, String(text).length); return r; };
  const gb = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () { P.gbcr++; return gb.call(this); };
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) P.lt.push({ t: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true }); P.hasLT = true; } catch (e) {}
  try {
    new PerformanceObserver((l) => { for (const e of l.getEntries()) P.loaf.push({ t: e.startTime, d: e.duration, block: e.blockingDuration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0, style: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0, scripts: (e.scripts || []).map((s) => ({ d: s.duration, inv: String(s.invoker || '').slice(0, 80), type: s.invokerType, fn: s.sourceFunctionName, pos: s.sourceCharPosition, forced: s.forcedStyleAndLayoutDuration })) }); }).observe({ type: 'long-animation-frame', buffered: true });
    P.hasLoAF = PerformanceObserver.supportedEntryTypes.includes('long-animation-frame');
  } catch (e) {}
  const clone = (o) => JSON.parse(JSON.stringify(o));
  // A pushed gallery screen, else the list in the shown ERO tab (Saved, Downloads, History are tabs).
  const top = () => { const v = document.querySelectorAll('.tn-v.is-open, .tn-ero-pane.is-active .tn-v.is-embedded'); return v[v.length - 1] || null; };
  P.top = top;
  P.snap = () => ({ t: now(), nodes: document.getElementsByTagName('*').length, imgs: document.images.length, blobImgs: document.querySelectorAll('img[src^="blob:"]').length, videos: document.getElementsByTagName('video').length, slides: document.querySelectorAll('[data-slide]').length, tiles: document.querySelectorAll('.tn-m-tile[data-post],.tn-m-tile[data-x]').length, mut: (window.__qaProbe || {}).mutations || 0, heap: performance.memory ? performance.memory.usedJSHeapSize : null, io: clone(P.io), mo: clone(P.mo), dw: clone(P.dw), gbcr: P.gbcr, lt: P.lt.length, loaf: P.loaf.length, big: P.big.length });
  const vis = (el) => { const r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth && r.width > 0; };
  P.open = (clickSel, o) => new Promise((resolve) => {
    o = o || {};
    const el = typeof clickSel === 'string' ? (top() || document).querySelector(clickSel) || document.querySelector(clickSel) : clickSel;
    if (!el) return resolve({ error: 'missing ' + clickSel });
    const before = top();
    const tileSel = o.tileSel || '.tn-m-tile[data-post],.tn-m-tile[data-x],[data-hidx]';
    const t0 = now();
    let tScreen = null, tTile = null, tImg = null, tAll = null, nVis = 0;
    const frames = []; let last = 0;
    el.click();
    const check = (t) => {
      if (last) frames.push(t - last); last = t;
      const v = top();
      if (v && v !== before && tScreen === null) tScreen = now() - t0;
      const scope = o.sameScreen ? (before || document) : (v !== before ? v : null);
      if (scope) {
        const tiles = [...scope.querySelectorAll(tileSel)].filter(vis);
        if (tiles.length && tTile === null) tTile = now() - t0;
        const imgs = tiles.map((x) => x.querySelector('img')).filter(Boolean);
        if (tImg === null && imgs.some((im) => im.complete && im.naturalWidth > 0)) tImg = now() - t0;
        if (tImg !== null && tAll === null && imgs.length >= Math.min(tiles.length, 4) && imgs.every((im) => im.complete && im.naturalWidth > 0)) { tAll = now() - t0; nVis = tiles.length; }
      }
      if (tAll !== null || now() - t0 > (o.timeout || 15000)) return resolve({ tScreen, tTile, tImg, tAll, nVis, frames });
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  /** Search All: type a query and press Search; first tile / picture in a source row, and every row filled. */
  P.searchAll = (q) => new Promise((resolve) => {
    const v = top(); const input = v.querySelector('[data-search]');
    input.value = q;
    const t0 = now(); let tTile = null, tImg = null, tRows = null; const frames = []; let last = 0;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const check = (t) => {
      if (last) frames.push(t - last); last = t;
      const tile = [...v.querySelectorAll('[data-row] .tn-m-tile[data-post]')].filter(vis);
      if (tile.length && tTile === null) tTile = now() - t0;
      if (tImg === null && tile.some((x) => { const im = x.querySelector('img'); return im && im.complete && im.naturalWidth > 0; })) tImg = now() - t0;
      if (tRows === null && v.querySelectorAll('[data-row]').length && !v.querySelector('[data-row] .skel')) tRows = now() - t0;
      if ((tRows !== null && tImg !== null) || now() - t0 > 15000) return resolve({ tTile, tImg, tRows, frames, rows: v.querySelectorAll('[data-row]').length });
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  });
  /** Continuous scroll of the top screen's body at speed px/s until 'target' tiles (or the list ends / maxMs). */
  P.scroll = (o) => new Promise((resolve) => {
    const v = top(); const sc = v.querySelector('.body');
    const count = () => v.querySelectorAll(o.tileSel || '.tn-m-grid .tn-m-tile[data-post],.tn-m-grid .tn-m-tile[data-x]').length;
    const frames = []; let last = 0; const t0 = now();
    let bottomMs = 0, stalls = 0, prevBottom = false, endedAt = null, longest = 0, cur = 0;
    sc.scrollTop = 0;
    let still = 0;
    const step = (t) => {
      const n = count();
      const atEnd = sc.scrollTop >= sc.scrollHeight - sc.clientHeight - 2;
      // A whole list already on screen (Saved): scroll it to the end. A list that stops growing for 8 s: done.
      const ended = (o.toEnd && n >= o.target && atEnd) || still > 8000;
      if (last) {
        const dt = t - last; frames.push(dt);
        const max = sc.scrollHeight - sc.clientHeight;
        const atBottom = sc.scrollTop >= max - 2;
        if (atBottom && n < o.target) { bottomMs += dt; cur += dt; if (!prevBottom) stalls++; if (cur > longest) longest = cur; } else cur = 0;
        still = atBottom ? still + dt : 0;
        prevBottom = atBottom && n < o.target;
        sc.scrollTop = Math.min(max, sc.scrollTop + (o.speed * dt) / 1000);
      }
      last = t;
      if ((n >= o.target && !o.toEnd) || now() - t0 > o.maxMs || ended) return resolve({ frames, ms: now() - t0, tiles: n, bottomMs, stalls, longestStall: longest, scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  /** Scrolls an already loaded list by px at speed px/s (no paging involved): pure scroll/paint cost. */
  P.scrollFixed = (o) => new Promise((resolve) => {
    const v = top(); const sc = v.querySelector('.body');
    sc.scrollTop = o.from || 0;
    const end = Math.min(sc.scrollHeight - sc.clientHeight, (o.from || 0) + o.px);
    const frames = []; let last = 0; const t0 = now();
    const step = (t) => {
      if (last) { const dt = t - last; frames.push(dt); sc.scrollTop = Math.min(end, sc.scrollTop + (o.speed * dt) / 1000); }
      last = t;
      if (sc.scrollTop >= end - 1 || now() - t0 > 30000) return resolve({ frames, ms: now() - t0, px: sc.scrollTop - (o.from || 0) });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
  P.variant = (css) => { let el = document.getElementById('perf-variant'); if (!el) { el = document.createElement('style'); el.id = 'perf-variant'; document.head.append(el); } el.textContent = css; };
  /** Swipes the feed n times (smooth scroll to the next slide), 'gap' ms apart; per swipe frames and state. */
  P.feedSwipes = async (n, gap) => {
    const v = top(); const feed = v.querySelector('[data-feed]'); const h = feed.clientHeight;
    const res = [];
    // 'playing' and the first presented frame per slide (media events don't bubble: capture on the feed).
    const plays = {}; const firsts = {};
    feed.addEventListener('playing', (e) => {
      const vid = e.target; const s = vid.closest && vid.closest('[data-slide]'); if (!s) return;
      const idx = s.dataset.slide; (plays[idx] = plays[idx] || []).push(now());
      if (vid.requestVideoFrameCallback) vid.requestVideoFrameCallback(() => { (firsts[idx] = firsts[idx] || []).push(now()); });
    }, true);
    for (let k = 0; k < n; k++) {
      const from = Math.round(feed.scrollTop / h);
      const target = feed.querySelector('[data-slide="' + (from + 1) + '"]');
      const warmAtSwipe = !!(target && target.querySelector('video'));
      const warmReady = warmAtSwipe ? target.querySelector('video').readyState : -1;
      let tActive = null;
      const aio = target ? new RealIO((es) => { for (const e of es) if (e.isIntersecting && e.intersectionRatio >= 0.6 && tActive === null) tActive = now(); }, { root: feed, threshold: [0.6] }) : null;
      if (aio) aio.observe(target);
      const t0 = now();
      const a = P.snap();
      const frames = []; let last = 0; let go = true;
      const rec = (t) => { if (!go) return; if (last) frames.push(t - last); last = t; requestAnimationFrame(rec); };
      requestAnimationFrame(rec);
      const ltA = P.lt.length, loafA = P.loaf.length;
      feed.scrollTo({ top: (from + 1) * h, behavior: 'smooth' });
      await new Promise((r) => setTimeout(r, gap));
      go = false;
      const b = P.snap();
      const ioMs = Object.keys(b.io).reduce((s, key) => s + b.io[key].ms - ((a.io[key] || {}).ms || 0), 0);
      const moMs = Object.keys(b.mo).reduce((s, key) => s + b.mo[key].ms - ((a.mo[key] || {}).ms || 0), 0);
      if (aio) aio.disconnect();
      const key = String(from + 1);
      const tPlay = (plays[key] || []).find((x) => x >= t0);
      const tFrame = (firsts[key] || []).find((x) => x >= t0);
      res.push({ warmAtSwipe, warmReady, tActive: tActive === null ? null : tActive - t0, tPlaying: tPlay === undefined ? null : tPlay - t0, tFirstFrame: tFrame === undefined ? null : tFrame - t0, playingAfterActive: tPlay === undefined || tActive === null ? null : tPlay - tActive, from, to: Math.round(feed.scrollTop / h), frames, ioMs, moMs, html: b.dw.innerHTML.ms - a.dw.innerHTML.ms + b.dw.insertAdjacentHTML.ms - a.dw.insertAdjacentHTML.ms, videos: b.videos, slides: b.slides, nodes: b.nodes, heap: b.heap, lt: P.lt.slice(ltA).map((x) => x.d), loaf: P.loaf.slice(loafA).map((x) => x.d) });
    }
    return res;
  };
  /** Frames for ms after clicking an element (watcher redraw cost). */
  P.clickCost = (sel, ms) => new Promise((resolve) => {
    const el = (top() || document).querySelector(sel);
    if (!el) return resolve({ error: 'missing ' + sel });
    const a = P.snap(); const frames = []; let last = 0; const t0 = now();
    const rec = (t) => { if (last) frames.push(t - last); last = t; if (now() - t0 < ms) requestAnimationFrame(rec); else { const b = P.snap(); resolve({ frames, writeMs: b.dw.innerHTML.ms - a.dw.innerHTML.ms, writeN: b.dw.innerHTML.n - a.dw.innerHTML.n, mut: b.mut - a.mut, lt: P.lt.length - a.lt }); } };
    el.click();
    requestAnimationFrame(rec);
  });
})();`;

// ---------------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
interface Snap {
  t: number;
  nodes: number;
  imgs: number;
  blobImgs: number;
  videos: number;
  slides: number;
  tiles: number;
  mut: number;
  heap: number | null;
  io: Record<string, { n: number; ms: number; max: number; entries: number }>;
  mo: Record<string, { n: number; ms: number; max: number; records: number }>;
  dw: Record<string, { n: number; ms: number }>;
  gbcr: number;
  lt: number;
  loaf: number;
  big: number;
}
interface CoreRec {
  m: string;
  t: number;
  ms: number;
  delay: number;
}

const pct = (a: number[], p: number): number => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] as number;
};
const r1 = (n: number | null | undefined): string => (n === null || n === undefined || !Number.isFinite(n) ? '—' : n >= 100 ? String(Math.round(n)) : n.toFixed(1));
function frameStats(f: number[]): Json {
  const sum = f.reduce((a, b) => a + b, 0);
  return {
    n: f.length,
    fps: f.length ? Math.round((1000 * f.length) / sum) : 0,
    p50: pct(f, 50),
    p95: pct(f, 95),
    p99: pct(f, 99),
    max: f.length ? Math.max(...f) : 0,
    over17: f.filter((x) => x > 17.5).length,
    over34: f.filter((x) => x > 34).length,
    over50: f.filter((x) => x > 50).length,
    pctOver17: f.length ? Math.round((100 * f.filter((x) => x > 17.5).length) / f.length) : 0,
  };
}

/** A snippet of the bundle at a char position (LoAF sourceCharPosition) or an HTML line:col (stack frames). */
function snippetAt(pos: number): string {
  if (pos < 0 || !bundle) return '';
  return bundle.slice(Math.max(0, pos - 30), pos + 70).replace(/\s+/g, ' ');
}
function snippetOfStack(stack: string): string {
  const m = /:(\d+):(\d+)\)?(?:\s|\||$)/.exec(stack);
  if (!m) return stack.slice(0, 120);
  const line = htmlLines[Number(m[1]) - 1] ?? '';
  const col = Number(m[2]);
  return line.slice(Math.max(0, col - 40), col + 80).replace(/\s+/g, ' ');
}

async function runEngine(engine: 'webkit' | 'chrome'): Promise<Json> {
  const realLaunch = webkit.launch.bind(webkit);
  if (engine === 'chrome') {
    webkit.launch = (o) =>
      chromium.launch({ ...(o ?? {}), channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  }
  const env = new CrawlEnv({ wwwDir: www, scheme: 'dark', seed: 1 });
  const result: Json = { engine, cpuThrottle: engine === 'chrome' ? cpuRate : 1, latency, targetTiles };
  try {
    await env.prepare();
    // Big covers for the perf sources (both the page's <img> loads and the core's relay go through web.route).
    const origRoute = env.web.route.bind(env.web);
    env.web.route = (req) => {
      const u = new URL(req.url);
      const m = /^\/c\/(\d{4})\.png$/.exec(u.pathname);
      if (u.origin === GALLERY_SITE && m) return { status: 200, bytes: coverPng(Number(m[1])), headers: { 'content-type': 'image/png' } };
      return origRoute(req);
    };
    await env.launch();
    const page: Page = env.page;
    await page.addInitScript(PROBE);
    // Site images: latency, then the synthetic web; the test video for the feed (Chrome plays it).
    await page.route(
      (url) => url.origin === GALLERY_SITE,
      async (r) => {
        const req = r.request();
        const u = new URL(req.url());
        if (/^\/v\/\d+\.mp4$/.test(u.pathname)) {
          if (latency.video) await sleep(latency.video);
          return r.fulfill({ status: 200, body: TINY_MP4, headers: { 'content-type': 'video/mp4' } });
        }
        if (req.resourceType() === 'image') {
          if (latency.image) await sleep(latency.image);
          const res = env.web.route({ url: u.href, method: 'GET' });
          if (res.bytes) return r.fulfill({ status: res.status ?? 200, body: Buffer.from(res.bytes), headers: res.headers ?? {} });
        }
        return r.fallback();
      },
    );
    await env.reset();
    page.on('pageerror', (e) => console.log(`  [${engine}] pageerror ${String(e).slice(0, 160)}`));

    // Core calls: timed (core work in the PC's Node vm) and delayed by the simulated site latency.
    const coreLog: CoreRec[] = [];
    const wrapCore = (): void => {
      const core = env.core;
      const orig = core.callJson.bind(core);
      core.callJson = async (raw: string): Promise<string> => {
        let m = '?';
        try {
          m = String((JSON.parse(raw) as { method?: string }).method);
        } catch {
          // malformed: counted as '?'
        }
        const t0 = performance.now();
        const res = await orig(raw);
        const ms = performance.now() - t0;
        const delay = /^media\.(latest|search|feed|groupPosts|groups)$/.test(m)
          ? latency.list
          : m === 'media.post' || m === 'media.video'
            ? latency.post
            : m === 'media.lengths'
              ? latency.post * 2
              : m === 'media.image'
                ? latency.image
                : 0;
        if (delay) await sleep(delay);
        coreLog.push({ m, t: t0, ms, delay });
        return res;
      };
    };

    // Seed: two big sources, 300 saved posts, 120 opened posts (History), 120 downloads.
    env.answers.push(0, 0, 0, 0);
    await env.core.call('media.add', { code: perfAdapter(PLAIN, 'Perf Plain', false) });
    await env.core.call('media.add', { code: perfAdapter(RELAY, 'Perf Relay', true) });
    const all: Json[] = [];
    for (let pg = 1; all.length < 300; pg++) {
      const res = await env.core.call<{ items: Json[]; hasNext: boolean }>('media.latest', { sourceId: PLAIN, page: pg, filter: 'all', filters: { sort: 'newest' } });
      all.push(...res.items);
      if (!res.hasNext) break;
    }
    for (const post of all.slice(0, 300)) await env.core.call('media.save', { sourceId: PLAIN, post, on: true });
    for (const post of all.slice(0, 120)) await env.core.call('media.post', { sourceId: PLAIN, postId: post.id });
    for (const post of all.slice(0, 120)) {
      const id = `${PLAIN}_${String(post.id)}`;
      await env.core.call('media.downloadAdd', { sourceId: PLAIN, post, id, files: [{ name: 'cover.png', bytes: 40_000, kind: 'photo' }, { name: 'v01.mp4', bytes: 4_000_000, kind: 'video' }] });
    }
    // Reels loop (the 2 s test video would otherwise end mid-measurement and auto-advance the feed).
    await env.core.call('media.setPrefs', { feedEnd: 'loop' });
    wrapCore();
    await page.reload();
    await page.locator('[data-testid="screen-library"]').waitFor({ timeout: 20_000 });
    await sleep(800);
    for (let k = 0; k < 3 && (await page.locator('#overlay-root .sheet-body').count()) > 0; k++) {
      await page.keyboard.press('Escape');
      await sleep(400);
    }
    let cdp: CDPSession | null = null;
    if (engine === 'chrome') {
      cdp = await env.context.newCDPSession(page);
      await cdp.send('Performance.enable');
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    }
    const cdpMetrics = async (): Promise<Record<string, number>> => {
      if (!cdp) return {};
      const r = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(r.metrics.map((x) => [x.name, x.value]));
    };
    const snap = (): Promise<Snap> => page.evaluate<Snap>('window.__perf.snap()');
    const ev = <T>(expr: string): Promise<T> => page.evaluate<T>(expr);
    const back = async (): Promise<void> => {
      if ((await page.locator('.tn-v.is-open').count()) === 0) {
        // A list in an ERO tab (Saved, Downloads, History): back = the Home tab.
        await page.locator('[data-testid="ero-tab-home"]').click().catch(() => undefined);
        await sleep(700);
        return;
      }
      await page.locator('.tn-v.is-open').last().locator('.hd [data-act="close"]').first().click({ timeout: 3000 }).catch(() => undefined);
      await sleep(700);
    };
    const settle = async (ms = 1500): Promise<void> => {
      // Wait for in-flight core calls (lengths, images) to finish so one phase doesn't bleed into the next.
      const end = Date.now() + 8000;
      await sleep(ms);
      while (env.inFlight > 0 && Date.now() < end) await sleep(200);
    };
    const coreSince = (i: number): Json => {
      const by: Record<string, { n: number; coreMs: number; maxMs: number }> = {};
      for (const c of coreLog.slice(i)) {
        const b = (by[c.m] ??= { n: 0, coreMs: 0, maxMs: 0 });
        b.n++;
        b.coreMs += c.ms;
        b.maxMs = Math.max(b.maxMs, c.ms);
      }
      for (const b of Object.values(by)) {
        b.coreMs = Math.round(b.coreMs * 10) / 10;
        b.maxMs = Math.round(b.maxMs * 10) / 10;
      }
      return by;
    };
    const diffObs = (a: Record<string, { n: number; ms: number; max: number }>, b: Record<string, { n: number; ms: number; max: number }>): Json[] =>
      Object.entries(b)
        .map(([k, v]) => ({ key: k, n: v.n - (a[k]?.n ?? 0), ms: Math.round((v.ms - (a[k]?.ms ?? 0)) * 10) / 10, max: Math.round(v.max * 10) / 10 }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.ms - x.ms);
    const loafSince = async (from: number): Promise<Json> => {
      const loaf = await ev<{ t: number; d: number; block: number; style: number; render: number; scripts: { d: number; inv: string; type: string; fn: string; pos: number; forced: number }[] }[]>(`window.__perf.loaf.slice(${from})`);
      const lt = await ev<{ d: number }[]>(`window.__perf.lt`);
      const agg = new Map<string, { n: number; ms: number; forced: number; snippet: string }>();
      for (const f of loaf)
        for (const s of f.scripts) {
          const snip = snippetAt(s.pos);
          const key = `${s.type}:${s.inv}@${s.pos}`;
          const a = agg.get(key) ?? { n: 0, ms: 0, forced: 0, snippet: snip };
          a.n++;
          a.ms += s.d;
          a.forced += s.forced ?? 0;
          agg.set(key, a);
        }
      return {
        loafN: loaf.length,
        loafMs: Math.round(loaf.reduce((a, f) => a + f.d, 0)),
        loafBlockMs: Math.round(loaf.reduce((a, f) => a + (f.block ?? 0), 0)),
        loafStyleMs: Math.round(loaf.reduce((a, f) => a + (f.style ?? 0), 0)),
        loafRenderMs: Math.round(loaf.reduce((a, f) => a + (f.render ?? 0), 0)),
        ltTotal: lt.length,
        topScripts: [...agg.entries()]
          .sort((x, y) => y[1].ms - x[1].ms)
          .slice(0, 8)
          .map(([k, v]) => ({ where: k, n: v.n, ms: Math.round(v.ms), forcedLayoutMs: Math.round(v.forced), code: v.snippet })),
      };
    };
    const bigSince = async (from: number): Promise<Json[]> => {
      const big = await ev<{ key: string; ms: number; len: number; stack: string }[]>(`window.__perf.big.slice(${from})`);
      const agg = new Map<string, { n: number; ms: number; maxMs: number; len: number; code: string }>();
      for (const b of big) {
        const code = snippetOfStack(b.stack);
        const k = `${b.key} ${code.slice(0, 60)}`;
        const a = agg.get(k) ?? { n: 0, ms: 0, maxMs: 0, len: 0, code };
        a.n++;
        a.ms += b.ms;
        a.maxMs = Math.max(a.maxMs, b.ms);
        a.len = Math.max(a.len, b.len);
        agg.set(k, a);
      }
      return [...agg.values()].sort((x, y) => y.ms - x.ms).slice(0, 6).map((a) => ({ ...a, ms: Math.round(a.ms), maxMs: Math.round(a.maxMs) }));
    };
    const phase = async <T extends Json>(name: string, fn: () => Promise<T>): Promise<Json> => {
      const a = await snap();
      const m0 = await cdpMetrics();
      const c0 = coreLog.length;
      const loaf0 = a.loaf;
      const big0 = a.big;
      let r: Json;
      try {
        r = await fn();
      } catch (err) {
        r = { error: String(err).split('\n')[0] };
      }
      const b = await snap();
      const m1 = await cdpMetrics();
      const cdpd = cdp
        ? {
            layouts: (m1.LayoutCount ?? 0) - (m0.LayoutCount ?? 0),
            styleRecalcs: (m1.RecalcStyleCount ?? 0) - (m0.RecalcStyleCount ?? 0),
            layoutMs: Math.round(((m1.LayoutDuration ?? 0) - (m0.LayoutDuration ?? 0)) * 1000),
            styleMs: Math.round(((m1.RecalcStyleDuration ?? 0) - (m0.RecalcStyleDuration ?? 0)) * 1000),
            scriptMs: Math.round(((m1.ScriptDuration ?? 0) - (m0.ScriptDuration ?? 0)) * 1000),
            taskMs: Math.round(((m1.TaskDuration ?? 0) - (m0.TaskDuration ?? 0)) * 1000),
            heapMB: Math.round(((m1.JSHeapUsedSize ?? 0) / 1e6) * 10) / 10,
            heapDeltaMB: Math.round((((m1.JSHeapUsedSize ?? 0) - (m0.JSHeapUsedSize ?? 0)) / 1e6) * 10) / 10,
            listeners: m1.JSEventListeners ?? 0,
          }
        : null;
      const rec: Json = {
        name,
        ...r,
        dom: { nodes0: a.nodes, nodes1: b.nodes, imgs1: b.imgs, blobImgs1: b.blobImgs, videos1: b.videos, slides1: b.slides, tiles1: b.tiles, mutations: b.mut - a.mut, gbcr: b.gbcr - a.gbcr },
        html: { innerHTML: { n: (b.dw.innerHTML?.n ?? 0) - (a.dw.innerHTML?.n ?? 0), ms: Math.round(((b.dw.innerHTML?.ms ?? 0) - (a.dw.innerHTML?.ms ?? 0)) * 10) / 10 }, insertAdjacentHTML: { n: (b.dw.insertAdjacentHTML?.n ?? 0) - (a.dw.insertAdjacentHTML?.n ?? 0), ms: Math.round(((b.dw.insertAdjacentHTML?.ms ?? 0) - (a.dw.insertAdjacentHTML?.ms ?? 0)) * 10) / 10 }, bigWrites: await bigSince(big0) },
        observers: { io: diffObs(a.io, b.io).slice(0, 6), mo: diffObs(a.mo, b.mo).slice(0, 6) },
        core: coreSince(c0),
        longTasks: b.lt - a.lt,
        loaf: await loafSince(loaf0),
        cdp: cdpd,
      };
      console.log(`  [${engine}] ${name}: ${JSON.stringify(r, (k, v: unknown) => (k === 'frames' ? undefined : v)).slice(0, 220)}`);
      return rec;
    };
    const withFrames = (r: Json): Json => {
      const f = r.frames as number[] | undefined;
      if (!f) return r;
      const { frames: _f, ...rest } = r;
      return { ...rest, frameStats: frameStats(f) };
    };

    const phases: Json[] = [];
    // ERO is a main section (section switcher › ERO) since 2026-12-10.
    if (await page.locator('.sb-sections.is-off').count()) await page.locator('[data-testid="section-switcher"]').click();
    await page.locator('[data-testid="section-ero"]').click();
    await page.locator(`[data-media-src="${PLAIN}"]`).waitFor({ timeout: 10_000 });
    await settle(1000);

    // 1. Open times.
    if (!feedOnly) {
    phases.push(await phase('open: source (plain covers)', async () => withFrames(await ev<Json>(`window.__perf.open('[data-media-src="${PLAIN}"]')`))));
    await settle();
    await back();
    phases.push(await phase('open: source (relayed covers)', async () => withFrames(await ev<Json>(`window.__perf.open('[data-media-src="${RELAY}"]')`))));
    await settle();
    await back();
    phases.push(await phase('open: Search All screen', async () => withFrames(await ev<Json>(`window.__perf.open('[data-media-search]', { tileSel: '[data-search]', timeout: 3000 })`))));
    phases.push(await phase('Search All: query → rows', async () => withFrames(await ev<Json>(`window.__perf.searchAll('night')`))));
    await settle();
    await back();
    await page.locator('[data-media-genres]').click();
    await page.locator('.tn-v.is-open').last().locator('[data-gkey], [data-genre]').first().waitFor({ timeout: 8000 });
    await settle(500);
    phases.push(await phase('open: genre page', async () => withFrames(await ev<Json>(`window.__perf.open('[data-gkey], [data-genre]')`))));
    await settle();
    await back();
    await back();
    phases.push(await phase('open: Saved (300 posts)', async () => withFrames(await ev<Json>(`window.__perf.open('[data-testid="ero-tab-saved"]')`))));
    await settle();
    // 1b. Saved: scroll the whole list, then a tile save (the Saved watcher redraws the list).
    phases.push(await phase('scroll: Saved 300', async () => withFrames(await ev<Json>(`window.__perf.scroll({ target: 1, toEnd: true, speed: 3000, maxMs: 30000 })`))));
    phases.push(await phase('watcher: tile save inside Saved', async () => withFrames(await ev<Json>(`window.__perf.clickCost('.tn-m-grid .tn-m-tile [data-tsave]', 1500)`))));
    await settle();
    await back();
    phases.push(await phase('open: Downloads (120)', async () => withFrames(await ev<Json>(`window.__perf.open('[data-testid="ero-tab-downloads"]', { tileSel: '.tn-m-tile[data-x]' })`))));
    await settle();
    await back();
    phases.push(await phase('open: History (120)', async () => withFrames(await ev<Json>(`window.__perf.open('[data-testid="ero-tab-recent"]', { tileSel: '[data-hidx]' })`))));
    await settle();
    await back();

    }
    // 2. Continuous scroll with paging (both sources), 3000 px/s (a brisk fling, held).
    for (const [sid, label] of [
      [PLAIN, 'plain covers'],
      [RELAY, 'relayed covers'],
    ] as const) {
      if (feedOnly && sid === RELAY) continue;
      await page.locator(`[data-media-src="${sid}"]`).click();
      await page.locator('.tn-v.is-open').last().locator('.tn-m-tile[data-post]').first().waitFor({ timeout: 15_000 });
      await settle(1500);
      phases.push(await phase(`scroll: ${label} → ${targetTiles} tiles`, async () => withFrames(await ev<Json>(`window.__perf.scroll({ target: ${targetTiles}, speed: 3000, maxMs: 90000 })`))));
      await settle(2500);
      if (sid === RELAY) {
        await back();
        continue;
      }
      // 2b. Paint/compositing A/B on the loaded grid (no paging): CSS overrides injected for the run only.
      const variants: [string, string][] = [
        ['base', ''],
        ['no badge backdrop-filter', '.tn-m-badge{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}'],
        ['no tile icon drop-shadow filters', '.tn-m-tsave,.tn-m-tdl{filter:none!important}'],
        ['content-visibility:auto on tiles', '.tn-m-grid>.tn-m-tile{content-visibility:auto;contain-intrinsic-size:auto 240px}'],
        ['all three', '.tn-m-badge{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}.tn-m-tsave,.tn-m-tdl{filter:none!important}.tn-m-grid>.tn-m-tile{content-visibility:auto;contain-intrinsic-size:auto 240px}'],
        ['base (again)', ''],
      ];
      for (const [vname, css] of feedOnly ? [] : variants) {
        await ev(`window.__perf.variant(${JSON.stringify(css)})`);
        await sleep(600);
        phases.push(await phase(`scrollA/B: ${vname}`, async () => withFrames(await ev<Json>(`window.__perf.scrollFixed({ from: 3000, px: 15000, speed: 3000 })`))));
      }
      await ev(`window.__perf.variant('')`);
      // Back near the bottom so the feed opens from a fully loaded grid with a video tile on screen.
      await ev(`(() => { const sc = window.__perf.top().querySelector('.body'); sc.scrollTop = sc.scrollHeight - sc.clientHeight - 1200; })()`);
      await sleep(1500);
      // 3. The feed from a video tile on screen, with every loaded video in it.
      phases.push(
        await phase('open: feed from a tile (grid fully loaded)', async () => {
          const pick = `(() => { const v = window.__perf.top(); const all = [...v.querySelectorAll('.tn-m-grid .tn-m-tile[data-post]')]; const vids = all.filter((x) => (x.getAttribute('aria-label') || '').includes(', video') && !x.querySelector('.tn-m-bsep')); const H = document.documentElement.clientHeight; const t = vids.find((x) => { const r = x.getBoundingClientRect(); return r.top >= 60 && r.bottom <= H - 40; }); if (!t) { const sc = v.querySelector('.body'); return 'none: tiles ' + all.length + ' vids ' + vids.length + ' H ' + H + ' scroll ' + sc.scrollTop + '/' + sc.scrollHeight + ' firstVidTop ' + (vids[vids.length - 1] ? Math.round(vids[vids.length - 1].getBoundingClientRect().top) : '-'); } t.setAttribute('data-perf-tap', '1'); return 'ok'; })()`;
          let ok = await ev<string>(pick);
          for (let k = 0; k < 4 && ok !== 'ok'; k++) {
            await ev(`(() => { const sc = window.__perf.top().querySelector('.body'); sc.scrollTop = Math.max(0, sc.scrollTop - 700); })()`);
            await sleep(700);
            ok = await ev<string>(pick);
          }
          if (ok !== 'ok') return { error: `no video tile on screen (${ok})` };
          return withFrames(await ev<Json>(`window.__perf.open('[data-perf-tap]', { tileSel: '[data-slide]', timeout: 6000 })`));
        }),
      );
      await settle(1500);
      phases.push(
        await phase(`feed: ${swipes} swipes`, async () => {
          const per = await ev<{ warmAtSwipe: boolean; warmReady: number; tActive: number | null; tPlaying: number | null; tFirstFrame: number | null; playingAfterActive: number | null; from: number; to: number; frames: number[]; ioMs: number; moMs: number; html: number; videos: number; slides: number; nodes: number; heap: number | null; lt: number[]; loaf: number[] }[]>(`window.__perf.feedSwipes(${swipes}, 2000)`);
          const all = per.flatMap((x) => x.frames);
          const worst = per.map((x) => (x.frames.length ? Math.max(...x.frames) : 0));
          return {
            swipes: per.length,
            moved: per.filter((x) => x.to === x.from + 1).length,
            frameStats: frameStats(all),
            worstFramePerSwipe: { p50: pct(worst, 50), p95: pct(worst, 95), max: Math.max(...worst) },
            ioMsPerSwipe: { p50: pct(per.map((x) => x.ioMs), 50), max: Math.max(...per.map((x) => x.ioMs)) },
            htmlMsPerSwipe: { p50: pct(per.map((x) => x.html), 50), max: Math.max(...per.map((x) => x.html)) },
            videosMounted: { max: Math.max(...per.map((x) => x.videos)), last: per.at(-1)?.videos },
            slides: per.at(-1)?.slides,
            nodes: { first: per[0]?.nodes, last: per.at(-1)?.nodes },
            heapMB: { first: per[0]?.heap ? Math.round((per[0].heap ?? 0) / 1e5) / 10 : null, last: per.at(-1)?.heap ? Math.round((per.at(-1)?.heap ?? 0) / 1e5) / 10 : null },
            longTasksPerSwipe: per.map((x) => x.lt.length + x.loaf.length),
            perSwipe: per.map(({ frames: _fr, ...x }) => ({ ...x, worstFrame: _fr.length ? Math.round(Math.max(..._fr)) : 0 })),
            start: (() => {
              const nums = (f: (x: (typeof per)[number]) => number | null): number[] => per.map(f).filter((x): x is number => x !== null);
              const st = (a: number[]): Json => ({ n: a.length, p50: pct(a, 50), p90: pct(a, 90), max: a.length ? Math.max(...a) : null });
              return {
                warmAtSwipe: per.filter((x) => x.warmAtSwipe).length,
                neverPlayed: per.filter((x) => x.tPlaying === null).length,
                swipeToActive: st(nums((x) => x.tActive)),
                swipeToPlaying: st(nums((x) => x.tPlaying)),
                swipeToFirstFrame: st(nums((x) => x.tFirstFrame)),
                activeToPlaying: st(nums((x) => x.playingAfterActive)),
              };
            })(),
          };
        }),
      );
      phases.push(await phase('watcher: feed Save with the 360-tile grid behind', async () => withFrames(await ev<Json>(`window.__perf.clickCost('[data-fsave]', 1500)`))));
      await settle();
      phases.push(await phase('watcher: feed Unsave', async () => withFrames(await ev<Json>(`window.__perf.clickCost('[data-fsave]', 1500)`))));
      await settle();
      await page.locator('.tn-v.is-open').last().locator('[data-fclose]').click().catch(() => undefined);
      await sleep(800);
      await back();
    }
    result.phases = phases;
    result.coreTotals = coreSince(0);
    result.lt = { longtaskApi: await ev<boolean>('window.__perf.hasLT'), loafApi: await ev<boolean>('window.__perf.hasLoAF') };
  } finally {
    await env.close().catch(() => undefined);
    webkit.launch = realLaunch;
  }
  return result;
}

// ---------------------------------------------------------------------------------------------------------------

const results: Json[] = [];
for (const e of engines) {
  console.log(`\n== ${e}${e === 'chrome' ? ` (CPU ${cpuRate}x throttled)` : ' (no throttling available)'} ==`);
  const r = await runEngine(e);
  writeFileSync(path.join(out, `results-${e}.json`), JSON.stringify(r, null, 2));
  results.push(r);
}

// Table.
const get = (o: unknown, p: string): unknown => p.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Json)[k] : undefined), o);
const num = (o: unknown, p: string): number | null => {
  const v = get(o, p);
  return typeof v === 'number' ? v : null;
};
for (const r of results) {
  const ph = (r.phases as Json[] | undefined) ?? [];
  console.log(`\n### ${String(r.engine)}  (CPU throttle ${String(r.cpuThrottle)}x; latency list ${latency.list} / post ${latency.post} / image ${latency.image} ms)`);
  console.log('\nOpen (ms from tap)                     screen  1st tile  1st pic  all on-screen pics  worst frame');
  for (const p of ph.filter((x) => String(x.name).startsWith('open') || String(x.name).startsWith('Search'))) {
    console.log(
      `${String(p.name).padEnd(40)} ${r1(num(p, 'tScreen')).padStart(6)} ${r1(num(p, 'tTile')).padStart(9)} ${r1(num(p, 'tImg')).padStart(8)} ${r1(num(p, 'tAll') ?? num(p, 'tRows')).padStart(19)} ${r1(num(p, 'frameStats.max')).padStart(12)}`,
    );
  }
  console.log('\nScroll                       tiles  fps  p50  p95  p99   max  >17ms%  >50ms  LoAF ms  bottom wait ms (n, longest)  nodes→   innerHTML ms  IO ms  MO ms  layouts/styles  core calls');
  for (const p of ph.filter((x) => String(x.name).startsWith('scroll'))) {
    const io = ((get(p, 'observers.io') as Json[] | undefined) ?? []).reduce((a, x) => a + Number(x.ms), 0);
    const mo = ((get(p, 'observers.mo') as Json[] | undefined) ?? []).reduce((a, x) => a + Number(x.ms), 0);
    const core = Object.entries((get(p, 'core') as Record<string, { n: number }> | undefined) ?? {})
      .map(([k, v]) => `${k.replace('media.', '')}:${v.n}`)
      .join(' ');
    console.log(
      `${String(p.name).slice(0, 44).padEnd(44)} ${String(num(p, 'tiles') ?? '—').padStart(5)} ${String(num(p, 'frameStats.fps') ?? '—').padStart(4)} ${r1(num(p, 'frameStats.p50')).padStart(4)} ${r1(num(p, 'frameStats.p95')).padStart(4)} ${r1(num(p, 'frameStats.p99')).padStart(4)} ${r1(num(p, 'frameStats.max')).padStart(5)} ${String(num(p, 'frameStats.pctOver17') ?? '—').padStart(7)} ${String(num(p, 'frameStats.over50') ?? '—').padStart(6)} ${String(num(p, 'loaf.loafMs') ?? '—').padStart(8)}  ${`${r1(num(p, 'bottomMs'))} (${String(num(p, 'stalls') ?? 0)}, ${r1(num(p, 'longestStall'))})`.padStart(26)}  ${`${String(num(p, 'dom.nodes0'))}→${String(num(p, 'dom.nodes1'))}`.padStart(11)} ${r1((num(p, 'html.innerHTML.ms') ?? 0) + (num(p, 'html.insertAdjacentHTML.ms') ?? 0)).padStart(13)} ${r1(io).padStart(6)} ${r1(mo).padStart(6)} ${`${String(num(p, 'cdp.layouts') ?? '—')}/${String(num(p, 'cdp.styleRecalcs') ?? '—')}`.padStart(15)}  ${core}`,
    );
  }
  const feed = ph.find((x) => String(x.name).startsWith('feed:'));
  if (feed) {
    console.log(
      `\nFeed: ${String(num(feed, 'swipes'))} swipes (${String(num(feed, 'moved'))} moved), fps ${String(num(feed, 'frameStats.fps'))}, frame p95 ${r1(num(feed, 'frameStats.p95'))} max ${r1(num(feed, 'frameStats.max'))}; worst frame per swipe p50 ${r1(num(feed, 'worstFramePerSwipe.p50'))} p95 ${r1(num(feed, 'worstFramePerSwipe.p95'))}; IO (setActive) ms/swipe p50 ${r1(num(feed, 'ioMsPerSwipe.p50'))} max ${r1(num(feed, 'ioMsPerSwipe.max'))}; slides ${String(num(feed, 'slides'))}, videos mounted max ${String(num(feed, 'videosMounted.max'))}; nodes ${String(num(feed, 'nodes.first'))}→${String(num(feed, 'nodes.last'))}; heap MB ${String(num(feed, 'heapMB.first'))}→${String(num(feed, 'heapMB.last'))}
      Reel start (ms after the swipe starts): warm at swipe ${String(num(feed, 'start.warmAtSwipe'))}/${String(num(feed, 'swipes'))}, never played ${String(num(feed, 'start.neverPlayed'))}; slide active p50 ${r1(num(feed, 'start.swipeToActive.p50'))}; 'playing' p50 ${r1(num(feed, 'start.swipeToPlaying.p50'))} p90 ${r1(num(feed, 'start.swipeToPlaying.p90'))} max ${r1(num(feed, 'start.swipeToPlaying.max'))}; first frame p50 ${r1(num(feed, 'start.swipeToFirstFrame.p50'))} p90 ${r1(num(feed, 'start.swipeToFirstFrame.p90'))}; active→playing p50 ${r1(num(feed, 'start.activeToPlaying.p50'))} p90 ${r1(num(feed, 'start.activeToPlaying.p90'))}`,
    );
  }
  console.log('\nWatchers                                         worst frame  innerHTML ms (n)  mutations');
  for (const p of ph.filter((x) => String(x.name).startsWith('watcher'))) {
    console.log(`${String(p.name).padEnd(48)} ${r1(num(p, 'frameStats.max')).padStart(11)} ${`${r1(num(p, 'writeMs'))} (${String(num(p, 'writeN'))})`.padStart(17)} ${String(num(p, 'mut')).padStart(10)}`);
  }
}
console.log(`\nJSON: ${out}`);
