/**
 * Synthetic photo/video gallery sources for the UI crawler and gallery QA (personal flavor only). Nothing
 * here is a real site: two invented galleries on https://gallery.example.test/ with generated covers and a
 * tiny generated test video, so the ERO tab can be crawled with no network.
 *
 * The data covers every gallery code path: video and photo posts, videos with and without a length on the
 * list (so tiles fetch the missing ones; Gallery Two never states a length, so it is read from the video), several qualities
 * (Gallery Two leaves the 4K one off its list, so tiles ask media.heights and its post page says 2160), views and ratings (most-popular-first), people
 * and genres, an AI-tagged post (hidden by default), long titles, multi-video posts and paging.
 * Variant 2 (tests/shell/reels.shell.ts adds it, the seed doesn't) is a slow site like the owner's "source 2": its lists
 * give no size or length, half its videos are photo+video posts, its post page takes 1.1 s and a video lookup 2.5 s,
 * and its videos (/v2/) are landscape under portrait covers (a post's second and third clips are portrait).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MEDIA_FORMAT } from '../../src/core/media/contract.ts';
import type { Route } from '../helpers/native-mock.ts';
import { gradientPng } from './fake-web.ts';

export const GALLERY_SITE = 'https://gallery.example.test';

const TINY_MP4 = readFileSync(path.resolve(import.meta.dirname, '..', 'fixtures', 'media', 'tiny.mp4'));
const COLORS: [number, number, number][] = [
  [64, 92, 160],
  [150, 70, 110],
  [60, 130, 110],
  [170, 120, 60],
  [90, 70, 150],
];
const covers = new Map<string, Buffer>();

/** Covers (/c/<n>.png, portrait), photos (/p/<n>.png) and the test video (/v/<n>.mp4). */
export function galleryRoute(url: URL): Route | null {
  if (url.origin !== GALLERY_SITE) return null;
  const m = /^\/(c|p|i)\/(\d+)\.png$/.exec(url.pathname);
  if (m) {
    const key = url.pathname;
    let png = covers.get(key);
    if (!png) {
      const n = Number(m[2]);
      const a = COLORS[n % COLORS.length] as [number, number, number];
      const b = COLORS[(n + 2) % COLORS.length] as [number, number, number];
      png = m[1] === 'i' ? gradientPng(64, 64, a, b) : gradientPng(m[1] === 'c' ? 120 : 180, m[1] === 'c' ? 160 : 270, a, b);
      covers.set(key, png);
    }
    return { status: 200, bytes: png, headers: { 'content-type': 'image/png' } };
  }
  if (/^\/v\/\d+\.mp4$/.test(url.pathname)) return { status: 200, bytes: TINY_MP4, headers: { 'content-type': 'video/mp4' } };
  // The "throttled" search's pages: page 1 answers 429 (Retry-After 3 s) to its first two requests, then works.
  const rl = /^\/rl\/(\d+)\.json$/.exec(url.pathname);
  if (rl) {
    const n = Number(rl[1]);
    const hits = (rlHits.get(n) ?? 0) + 1;
    rlHits.set(n, hits);
    if (n === 1 && hits <= 2) return { status: 429, body: '{"error":"slow down"}', headers: { 'content-type': 'application/json', 'retry-after': '3' } };
    return { status: 200, body: JSON.stringify({ page: n }), headers: { 'content-type': 'application/json' } };
  }
  // tools/time-taps.ts's sites (galleryAdapter siteHttp): every site call is one request here, answered after the
  // harness's simulated latency; no-cache like a live list (nothing to keep without asking again).
  if (/^\/api\/(list|post|resolve)\/[^/]+\.json$/.test(url.pathname)) return { status: 200, body: '{"ok":true}', headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } };
  return null;
}
const rlHits = new Map<number, number>();

/**
 * CommonJS gallery adapter source (what media.add installs). `variant` changes names and data a little.
 * `siteHttp`: every site call (list, post, video lookup) first asks the synthetic web (/api/<kind>/<key>.json), so a
 * harness can put a site's latency on it (tools/time-taps.ts); off = answered at once (shell tests, sweep).
 * `distinctCovers`: every post's cover has its own address (the same 9 pictures, a ?p= per post), so each tile loads
 * its own as on a real site (tools/perf-loading.ts); off = the 9 shared addresses.
 */
export function galleryAdapter(id: string, name: string, variant: number, opts?: { siteHttp?: boolean; distinctCovers?: boolean }): string {
  return `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const SITE = '${GALLERY_SITE}';
  const V = ${variant};
  const SITE_HTTP = ${opts?.siteHttp === true};
  const COVER_Q = ${opts?.distinctCovers === true};
  const hit = async (kind, key) => {
    if (!SITE_HTTP) return;
    const r = await ctx.http.get(SITE + '/api/' + kind + '/' + encodeURIComponent(String(key)).replace(/[^A-Za-z0-9_.-]/g, '_') + '.json');
    if (r.status !== 200) throw new Error('The site answered ' + r.status);
  };
  const titles = ['Golden hour on the dunes', 'Studio set in deep red', 'Night city walk', 'Garden shoot with a very long title that wraps onto a second line and keeps going', 'Rooftop clips', 'Morning cafe', 'Lake house weekend', 'Neon arcade'];
  const people = ['Ari Vale', 'Bea Lorne', 'Cy Marsh', 'Dee Hollow', 'Eli Strand', 'Fen Rowe', 'Gia Holt', 'Hal Quill'];
  const genres = ['Beach', 'Studio', 'Outdoor', 'Night', 'Portrait', 'Cosplay'];
  const TOTAL = 60;
  const DAY = 86400000;
  const NOW = Date.UTC(2026, 9, 6, 12);
  const mk = (i) => {
    const video = i % 3 !== 0;
    const p = { id: 'p' + i, title: (i === 7 ? 'AI generated ' : '') + titles[(i + V) % titles.length] + ' ' + i, cover: SITE + '/c/' + ((i + V) % 9) + '.png' + (COVER_Q ? '?p=' + V + '-' + i : ''), hasVideo: video,
      date: new Date(NOW - i * DAY * 2).toISOString(), views: ((i * 7919 + V * 31) % 997) * 113, rating: 40 + ((i * 37 + V) % 60),
      groups: [{ kind: 'person', id: 'a' + (i % 8), name: people[i % 8] }, { kind: 'genre', id: 'g' + (i % 6), name: genres[i % 6] }] };
    if (V === 0 && i % 5 === 2) p.accountSaved = true;
    if (video && V === 2) { if (i % 2) p.photoCount = 5; }
    else if (video) { if (V === 0 && i % 4 !== 1) p.durationSec = 45 + ((i * 53) % 1500); if (V === 0 || i % 4 !== 3) p.height = [480, 720, 1080, 2160][i % 4]; }
    else p.photoCount = 8 + (i % 20);
    return p;
  };
  const bookmarkCalls = [];
  const all = Array.from({ length: TOTAL }, (_, k) => mk(k + 1));
  const pageOf = (list, page) => ({ items: list.slice((page - 1) * 12, page * 12), hasNext: page * 12 < list.length });
  const byFilter = (list, f) => list.filter((p) => f === 'video' ? p.hasVideo : f === 'photo' ? !p.hasVideo : true);
  // A post's real length (the list leaves some out; the post page always has it). The site applies length filters.
  const trueLen = (p) => (p.hasVideo && V === 0 ? 45 + ((Number(String(p.id).slice(1)) * 53) % 1500) : undefined);
  const byLength = (list, filters) => {
    const lo = filters && filters.minMinutes !== undefined ? filters.minMinutes * 60 : undefined;
    const hi = filters && filters.maxMinutes !== undefined ? filters.maxMinutes * 60 + 59 : undefined;
    if (lo === undefined && hi === undefined) return list;
    return list.filter((p) => { const d = trueLen(p); return d !== undefined && (lo === undefined || d >= lo) && (hi === undefined || d <= hi); });
  };
  // Search "endless": a list that never ends (unique posts, lengths all over, 250 ms a page; the site applies length
  // filters), for reading on while scrolling, the progress line and frozen sort positions.
  const endless = async (page, filters) => {
    if (ctx.sleep) await ctx.sleep(250);
    const items = Array.from({ length: 12 }, (_, k) => {
      const n = (page - 1) * 12 + k + 1;
      return { id: 'e' + n, title: 'Endless reel ' + n, cover: SITE + '/c/' + (n % 9) + '.png', hasVideo: true, durationSec: 60 + ((n * 7919) % 1700), height: 720, date: new Date(NOW - n * 3600000).toISOString(), views: (n * 31) % 997 };
    });
    const lo = filters && filters.minMinutes !== undefined ? filters.minMinutes * 60 : undefined;
    const hi = filters && filters.maxMinutes !== undefined ? filters.maxMinutes * 60 + 59 : undefined;
    return { items: items.filter((p) => (lo === undefined || p.durationSec >= lo) && (hi === undefined || p.durationSec <= hi)), hasNext: true };
  };
  // Search "throttled": 6 pages read over HTTP (/rl/<page>.json); the site rate-limits page 1 at first (429).
  // Video-recovery searches (12 reels a page, 4 pages): "flaky403" (the first address answers 403, a fresh one
  // plays), "relayonly" (plays only through the relay), "stall" (the first address never sends a frame),
  // "slowres" (every address takes 800 ms to look up). Their videos live under /vx/<ok|403|stall>/ (the sweep's
  // stand-in decoder plays /vx/ok/ and relay addresses, fails /vx/403/, never starts /vx/stall/).
  const RESCUE = { flaky403: 'f', relayonly: 'q', stall: 's', slowres: 'w' };
  const rescueList = (letter, page) => ({
    items: Array.from({ length: 12 }, (_, k) => {
      const n = (page - 1) * 12 + k + 1;
      return { id: letter + n, title: 'Rescue reel ' + letter + n, cover: SITE + '/c/' + (n % 9) + '.png', hasVideo: true, durationSec: 40 + n, height: 1080, date: new Date(NOW - n * 3600000).toISOString() };
    }),
    hasNext: page < 4,
  });
  const resolves = new Map();
  const synthPost = (pid) => ({ id: pid, title: 'Reel ' + pid, cover: SITE + '/c/1.png', hasVideo: true, photos: [], videos: [{ ref: pid + '-0', title: 'Clip 1', durationSec: 60 }], groups: [], url: SITE + '/post/' + pid });
  const throttled = async (page) => {
    const r = await ctx.http.get(SITE + '/rl/' + page + '.json');
    if (r.status !== 200) throw new Error('The site answered ' + r.status);
    const items = Array.from({ length: 12 }, (_, k) => {
      const n = (page - 1) * 12 + k + 1;
      return { id: 't' + n, title: 'Throttled clip ' + n, cover: SITE + '/c/' + (n % 9) + '.png', hasVideo: true, durationSec: 90 + n * 7, height: 1080, date: new Date(NOW - n * 3600000).toISOString() };
    });
    return { items, hasNext: page < 6 };
  };
  const sorted = (list, filters) => {
    const s = filters && filters.sort;
    if (s === 'views') return list.slice().sort((a, b) => b.views - a.views);
    if (s === 'rating') return list.slice().sort((a, b) => b.rating - a.rating);
    if (s === 'longest') return list.slice().sort((a, b) => (b.durationSec || 0) - (a.durationSec || 0));
    return list;
  };
  return { id: '${id}', name: '${name}', site: SITE, version: '1.0.0', icon: SITE + '/i/' + V + '.png',
    kinds: ['person', 'genre'], groupLabels: { person: 'People', genre: 'Genres' },
    // Gallery One sorts by length only on a person's/genre's page: on Latest and in search the app sorts (media.list).
    filters: { sorts: ['newest', 'views', 'rating', 'longest'], ...(V === 0 ? { sortsOn: { latest: ['newest', 'views', 'rating'], search: ['newest', 'views', 'rating'] } } : {}), duration: true, quality: true, type: true },
    async latest(page, filter, filters) { await hit('list', 'latest-' + page + '-' + filter + '-' + JSON.stringify(filters || {})); return pageOf(sorted(byLength(byFilter(all, filter), filters), filters), page); },
    async search(q, page, filters) { await hit('list', 'search-' + q + '-' + page); const t = String(q).toLowerCase(); if (t === 'endless') return endless(page, filters); if (t === 'throttled') return throttled(page); if (RESCUE[t]) return rescueList(RESCUE[t], page); return pageOf(sorted(byLength(all.filter((p) => p.title.toLowerCase().includes(t) || p.groups.some((g) => g.name.toLowerCase().includes(t))), filters), filters), page); },
    async groups(kind, page, query) {
      await hit('list', 'groups-' + kind + '-' + page + '-' + (query || ''));
      const list = kind === 'genre' ? genres.map((n, i) => ({ kind: 'genre', id: 'g' + i, name: n, count: 10 })) : people.map((n, i) => ({ kind: 'person', id: 'a' + i, name: n, count: 7 + (i % 2), cover: SITE + '/c/' + i + '.png' }));
      const t = query ? String(query).toLowerCase() : '';
      return { items: list.filter((g) => !t || g.name.toLowerCase().includes(t)), hasNext: false };
    },
    async groupPosts(g, page, filter, filters) { await hit('list', 'group-' + g.kind + g.id + '-' + page + '-' + filter); return pageOf(sorted(byLength(byFilter(all.filter((p) => p.groups.some((x) => x.kind === g.kind && x.id === g.id)), filter), filters), filters), page); },
    async post(pid) {
      await hit('post', pid);
      if (V === 2 && ctx.sleep) await ctx.sleep(1100);
      const p = all.find((x) => x.id === pid);
      if (!p && /^[efqswt]\\d+$/.test(String(pid))) return synthPost(String(pid));
      if (!p) throw new Error('No such post');
      const n = Number(pid.slice(1));
      const photos = p.hasVideo ? (n % 2 ? Array.from({ length: 5 }, (_, k) => ({ url: SITE + '/p/' + (n * 10 + k) + '.png', width: 180, height: 270 })) : []) : Array.from({ length: p.photoCount }, (_, k) => ({ url: SITE + '/p/' + (n * 10 + k) + '.png', width: 180, height: 270 }));
      const videos = p.hasVideo ? Array.from({ length: n % 2 ? 3 : 1 }, (_, k) => ({ ref: 'v' + n + '-' + k, title: 'Clip ' + (k + 1), durationSec: 30 + k * 47 })) : [];
      if (V === 2) return { ...p, photos: p.photoCount ? photos.slice(0, p.photoCount) : photos, videos, url: SITE + '/post/' + pid };
      return { ...p, durationSec: p.hasVideo && V === 0 ? 45 + ((n * 53) % 1500) : undefined, ...(p.hasVideo ? { height: [480, 720, 1080, 2160][n % 4] } : {}), photos, videos, url: SITE + '/post/' + pid };
    },
    ...(V === 0 ? { async bookmark(pid, on) { bookmarkCalls.push(pid + ':' + (on ? 'on' : 'off')); const p = all.find((x) => x.id === pid); if (p) p.accountSaved = !!on; } } : {}),
    async resolveVideo(ref) {
      await hit('resolve', ref);
      const r = String(ref);
      const kind = r[0];
      const id = r.split('-')[0];
      if ('efqswt'.includes(kind) && /^[a-z]\\d+-\\d+$/.test(r)) {
        const n = (resolves.get(r) || 0) + 1;
        resolves.set(r, n);
        if (kind === 'w' && ctx.sleep) await ctx.sleep(800);
        const how = kind === 'f' ? (n === 1 ? '403' : 'ok') : kind === 'q' ? '403' : kind === 's' ? (n === 1 ? 'stall' : 'ok') : 'ok';
        return { url: SITE + '/vx/' + how + '/' + id + '.mp4?try=' + n, type: 'mp4' };
      }
      if (V === 2) { if (ctx.sleep) await ctx.sleep(2500); const [n, k] = r.slice(1).split('-'); return { url: SITE + '/v2/' + n + (k && k !== '0' ? 'p' : '') + '.mp4', type: 'mp4' }; }
      return { url: SITE + '/v/' + (Number(String(ref).slice(1).split('-')[0]) % 3) + '.mp4', type: 'mp4' }; },
  }; } };`;
}
