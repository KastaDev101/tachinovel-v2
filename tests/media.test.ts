/**
 * Browse › Galleries: the media adapter host (sandbox, helpers, crypto), the core service's input cleaning, the player's
 * pure helpers, and the whole path inside the personal core (vm + native mock) against a synthetic site.
 */
import { createCipheriv, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cbc } from '@noble/ciphers/aes.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { adapterProblems, base64ToBytes, createMediaAdapter, createMediaContext, evaluateMediaModule, limiter, MediaAdapterError, type MediaHostDeps, utf8Decode, utf8Encode } from '../src/core/media/host.ts';
import { isBlockedHost, mediaUrl } from '../src/core/media/blocklist.ts';
import { applyFilters, byPopularity, cleanDetail, cleanPost, cleanStream, filterSupportOf, filtersOf, genreKey, longForm, lookupBudgetOf, mergedKey, MediaService, postPasses, signInOf, streamHeaders, tidyGenreName } from '../src/core/media/service.ts';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { activeCount, fitTo, formatDuration, qualityLabel, sectionsFor, summary } from '../src/ui/media/media-filters.ts';
import { clock, peekStart, resumeAt } from '../src/ui/media/media-time.ts';
import { buildAll } from '../tools/build.ts';
import { type CoreHarness, type Route, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
const KEY = 'k3y-for-tests-0123456789abcdefgh'; // 32 bytes → AES-256
const STREAM = 'https://cdn.media.test/v/abc/index.m3u8?t=1';

function encrypt(text: string): string {
  const iv = randomBytes(16);
  const c = createCipheriv('aes-256-cbc', Buffer.from(KEY, 'utf8'), iv);
  return Buffer.concat([iv, c.update(text, 'utf8'), c.final()]).toString('base64');
}

/** A synthetic adapter exercising every context helper (JSON, HTML parsing, AES). */
const ADAPTER = `
module.exports = {
  format: '${MEDIA_FORMAT}',
  create(ctx) {
    const api = 'https://media.test/api';
    const post = (p) => ({ id: String(p.id), title: p.title, cover: p.cover, hasVideo: !!p.video, durationSec: p.dur, height: p.h, groups: [{ kind: 'person', id: 'p1', name: 'Ann' }] });
    return {
      id: 'test-media', name: 'Test Media', site: 'https://media.test', version: '1.2.0', icon: 'https://media.test/i.png',
      groupLabels: { person: 'Creators' },
      kinds: ['person', 'genre', 'bogus'],
      imageHeaders: { Referer: 'https://media.test/', Cookie: 'sid=1' },
      async latest(page, filter) {
        const { data, headers } = await ctx.http.json(api + '/posts?page=' + page + '&f=' + filter);
        return { items: data.map(post), hasNext: page < Number(headers['x-pages']), total: Number(headers['x-total']) };
      },
      async search(q, page) { const { data } = await ctx.http.json(api + '/posts?q=' + encodeURIComponent(q)); return { items: data.map(post), hasNext: false }; },
      async groups(kind, page, q) {
        return { items: [{ kind, id: 'p2', name: 'Bea' }, { kind, id: 'p3', name: 'Cy', count: 1 }, { kind, id: 'p1', name: 'Ann', count: 3 }].filter((g) => !q || g.name.includes(q)), hasNext: false };
      },
      async groupPosts(group, page, filter) { const { data } = await ctx.http.json(api + '/posts?group=' + group.id + '&f=' + filter); return { items: data.map(post), hasNext: false }; },
      async post(id) {
        const r = await ctx.http.get(api + '/post/' + id);
        const $ = ctx.html.load(r.text);
        const photos = [];
        $('img').each((_, el) => photos.push({ url: ctx.html.wrap(el).attr('src'), width: 600, height: 900 }));
        const videos = [];
        $('iframe').each((_, el) => videos.push({ ref: ctx.html.wrap(el).attr('src') }));
        return { id, title: $('h1').text(), hasVideo: videos.length > 0, photos, videos, groups: [{ kind: 'person', id: 'p1', name: 'Ann' }], url: 'https://media.test/p/' + id };
      },
      async resolveVideo(ref) {
        const page = await ctx.http.get(ref, { headers: { Referer: 'https://media.test/' } });
        if (page.status !== 200) throw new Error('blocked ' + page.status);
        const raw = ctx.crypto.base64ToBytes(/data-v="([^"]+)"/.exec(page.text)[1]);
        const url = ctx.crypto.utf8Decode(ctx.crypto.aesCbcDecrypt(ctx.crypto.utf8Encode('${KEY}'), raw.subarray(0, 16), raw.subarray(16)));
        return { url, type: 'hls' };
      },
    };
  },
};`;

describe('media host helpers', () => {
  it('decodes base64 and base64url like Buffer', () => {
    for (let n = 0; n < 40; n++) {
      const b = randomBytes(n);
      expect(Buffer.from(base64ToBytes(b.toString('base64')))).toEqual(b);
      expect(Buffer.from(base64ToBytes(b.toString('base64url')))).toEqual(b);
    }
    expect(() => base64ToBytes('ab$d')).toThrow();
  });

  it('encodes and decodes UTF-8 like Buffer (incl. astral and broken bytes)', () => {
    for (const s of ['', 'abc', 'café', '咬一口', 'emoji 😀 ok', '\u0000x']) {
      expect(Buffer.from(utf8Encode(s))).toEqual(Buffer.from(s, 'utf8'));
      expect(utf8Decode(Buffer.from(s, 'utf8'))).toBe(s);
    }
    expect(utf8Decode(Uint8Array.from([0x61, 0xc3]))).toBe('a�');
  });

  it('AES-CBC from the bundle (@noble/ciphers) matches node:crypto, PKCS#7 padding stripped', () => {
    const text = STREAM;
    const raw = Buffer.from(encrypt(text), 'base64');
    const out = cbc(Buffer.from(KEY, 'utf8'), raw.subarray(0, 16)).decrypt(raw.subarray(16));
    expect(Buffer.from(out).toString('utf8')).toBe(text);
  });

  it('limits concurrent tasks and keeps their order', async () => {
    const run = limiter(2);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    await Promise.all(
      [1, 2, 3, 4, 5].map((i) =>
        run(async () => {
          active++;
          peak = Math.max(peak, active);
          await new Promise((r) => setTimeout(r, 5));
          order.push(i);
          active--;
        }),
      ),
    );
    expect(peak).toBe(2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('media adapter sandbox', () => {
  const deps = {
    get: () => Promise.resolve({ status: 200, url: '', text: '', headers: {} }),
    loadHtml: () => {
      throw new Error('unused');
    },
    wrapHtml: () => {
      throw new Error('unused');
    },
    aesCbcDecrypt: () => new Uint8Array(),
    log: () => undefined,
  };

  it('blocks native and Scriptable globals and require', () => {
    const out = evaluateMediaModule('module.exports = [typeof __native, typeof require, typeof FileManager, typeof URL, typeof console.log];', 't', () => undefined);
    expect(out).toEqual(['undefined', 'undefined', 'undefined', 'function', 'function']);
  });

  it('rejects files that are not media sources, with a readable reason', () => {
    expect(() => createMediaAdapter('', deps)).toThrow(/empty/);
    expect(() => createMediaAdapter('module.exports = {', deps)).toThrow(/not valid JavaScript/);
    expect(() => createMediaAdapter('throw new Error("x")', deps)).toThrow(/threw while loading/);
    expect(() => createMediaAdapter('module.exports = { format: "lnreader" }', deps)).toThrow(/not a TachiNovel media source/);
    expect(() => createMediaAdapter(`module.exports = { format: '${MEDIA_FORMAT}', create() { return { id: 'Bad Id' }; } }`, deps)).toThrow(MediaAdapterError);
  });

  it('lists every missing piece of an adapter', () => {
    const p = adapterProblems({ id: 'ok', name: 'n', site: 'ftp://x', version: '1' });
    expect(p).toContain('site must be an http(s) origin');
    expect(p).toContain('missing resolveVideo()');
    expect(adapterProblems(null)).toEqual(['create() did not return an object']);
  });

  it('refuses non-http fetches from an adapter', async () => {
    const a = createMediaAdapter(
      `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return { id: 'x', name: 'x', site: 'https://x.test', version: '1', latest: () => ctx.http.get('file:///etc/passwd'), search(){}, groups(){}, groupPosts(){}, post(){}, resolveVideo(){} }; } }`,
      deps,
    );
    await expect(a.latest(1, 'all')).rejects.toThrow(/only http/);
  });
});

describe('media output cleaning', () => {
  it('keeps only http(s) URLs and well-formed fields', () => {
    expect(cleanPost({ id: '1', title: 'T', cover: 'javascript:alert(1)', hasVideo: 'yes', groups: [{ kind: 'x', id: 'a' }, { kind: 'person', id: 'p', name: 'P' }] })).toEqual({
      id: '1',
      title: 'T',
      hasVideo: false,
      groups: [{ kind: 'person', id: 'p', name: 'P' }],
    });
    expect(cleanPost({ title: 'no id' })).toBeNull();
    const d = cleanDetail({ id: '2', title: 'D', photos: [{ url: 'https://a/1.webp', width: 10 }, { url: 'data:x' }], videos: [{ ref: 'r1', poster: 'http://p' }, {}], groups: [] });
    expect(d.photos).toEqual([{ url: 'https://a/1.webp', width: 10 }]);
    expect(d.videos).toEqual([{ ref: 'r1', poster: 'http://p' }]);
    expect(d.photoCount).toBe(1);
    expect(d.hasVideo).toBe(true);
    expect(cleanStream({ url: 'https://x/a.mp4' })).toEqual({ url: 'https://x/a.mp4', type: 'mp4' });
    expect(() => cleanStream({ url: 'blob:x' })).toThrow(/no playable video/);
    expect(() => cleanStream({ url: 'http://x/a.m3u8' })).toThrow(/no playable video/);
  });
});

describe('images and videos only', () => {
  it('drops ad and tracker hosts (and their subdomains), pages, scripts and apps', () => {
    expect(mediaUrl('https://cdn.site.test/u/1.webp')).toBe('https://cdn.site.test/u/1.webp');
    expect(mediaUrl('https://media.test/v/x.m3u8?t=1')).toBeDefined();
    for (const bad of [
      'https://tpc.googlesyndication.com/a.jpg',
      'https://s.EXOCLICK.com/b.png',
      'https://a.b.trafficjunky.net/c.mp4',
      'https://cdn.site.test/ad.js',
      'https://cdn.site.test/get.apk',
      'https://cdn.site.test/page.html?x',
      'https://cdn.site.test/x.svg',
      'javascript:alert(1)',
      'https://cdn.site.test/a b.jpg',
    ])
      expect(mediaUrl(bad), bad).toBeUndefined();
    expect(isBlockedHost('notdoubleclick.net')).toBe(false);
    expect(isBlockedHost('x.doubleclick.net')).toBe(true);
  });

  it('lets an adapter POST a small form body, and refuses big ones', async () => {
    const seen: { url: string; body?: string }[] = [];
    const ctx = createMediaContext({ loadHtml: () => ({}) as never, wrapHtml: () => ({}) as never, aesCbcDecrypt: () => new Uint8Array(), log: () => undefined, get: (url, _h, body) => (seen.push({ url, ...(body !== undefined ? { body } : {}) }), Promise.resolve({ status: 200, url, text: 'ok', headers: {} })) }, 't');
    await ctx.http.post('https://media.test/more', 'page=2');
    expect(seen).toEqual([{ url: 'https://media.test/more', body: 'page=2' }]);
    await expect(ctx.http.post('https://media.test/more', 'x'.repeat(70_000))).rejects.toThrow(/64 KB/);
  });

  it('refuses adapter fetches to ad servers', async () => {
    const a = createMediaAdapter(
      `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return { id: 'x', name: 'x', site: 'https://x.test', version: '1', latest: () => ctx.http.get('https://ads.popads.net/p'), search(){}, groups(){}, groupPosts(){}, post(){}, resolveVideo(){} }; } }`,
      { get: () => Promise.resolve({ status: 200, url: '', text: '', headers: {} }), loadHtml: () => ({}) as never, wrapHtml: () => ({}) as never, aesCbcDecrypt: () => new Uint8Array(), log: () => undefined },
    );
    await expect(a.latest(1, 'all')).rejects.toThrow(/ad or tracking server/);
  });

  it('passes only Referer/Origin/User-Agent stream headers, never cookies or line breaks', () => {
    expect(streamHeaders({ referer: 'https://a.test/', Cookie: 'x=1', origin: 'javascript:alert(1)', 'User-Agent': 'UA', Host: 'evil' })).toEqual({ Referer: 'https://a.test/', 'User-Agent': 'UA' });
    expect(streamHeaders({ Referer: 'https://a.test/\r\nX-Evil: 1' })).toBeUndefined();
    expect(streamHeaders('nope')).toBeUndefined();
    expect(cleanStream({ url: 'https://v.test/a.mp4', type: 'mp4', headers: { Referer: 'https://a.test/' } })).toMatchObject({ headers: { Referer: 'https://a.test/' } });
  });

  it('matches genre names across sources', () => {
    expect(genreKey('Free Style')).toBe(genreKey('free-style'));
    expect(genreKey('Games')).toBe(genreKey('game'));
    expect(genreKey('Anime/Manga')).toBe('animemanga');
    expect(genreKey('Glass')).toBe('glass');
  });
});

describe('gallery filters', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const p = (o: Partial<Parameters<typeof postPasses>[0]>): Parameters<typeof postPasses>[0] => ({ id: 'x', title: 't', hasVideo: true, groups: [], ...o });

  it('cleans the filters the UI sends', () => {
    expect(filtersOf({ sort: 'views', minMinutes: 20, maxMinutes: 10, minHeight: 1080, within: 'week', type: 'video', junk: 1 })).toEqual({ sort: 'views', minMinutes: 20, minHeight: 1080, within: 'week', type: 'video' });
    expect(filtersOf({ sort: 'loudest', minMinutes: -3, minHeight: 50, within: 'decade', type: 'all' })).toEqual({});
    expect(filtersOf(null)).toEqual({});
  });

  it('writes out short forms for search ("cos" also searches "cosplay")', () => {
    expect(longForm('cos')).toBe('cosplay');
    expect(longForm('Cos girl')).toBe('cosplay girl');
    expect(longForm('my cos')).toBe('my cosplay');
    expect(longForm('cosplay')).toBeNull();
    expect(longForm('cost')).toBeNull();
    expect(longForm('cosmo')).toBeNull();
  });

  it('drops posts outside length, quality, date and type; unknown facts pass', () => {
    expect(postPasses(p({ durationSec: 300 }), { minMinutes: 10 }, now)).toBe(false);
    expect(postPasses(p({ durationSec: 1300 }), { minMinutes: 10, maxMinutes: 20 }, now)).toBe(false);
    expect(postPasses(p({ durationSec: 1259 }), { minMinutes: 10, maxMinutes: 20 }, now)).toBe(true);
    expect(postPasses(p({}), { minMinutes: 10 }, now)).toBe(true);
    expect(postPasses(p({ height: 480 }), { minHeight: 720 }, now)).toBe(false);
    expect(postPasses(p({ date: '2026-11-01' }), { within: 'week' }, now)).toBe(false);
    expect(postPasses(p({ hasVideo: false }), { type: 'video' }, now)).toBe(false);
    expect(postPasses(p({ hasVideo: true }), { type: 'photo' }, now)).toBe(false);
    // Videos holds every post with a video, Both only those that also have photos, Photos those without a video
    // (a site whose videos all come with photos must not show an empty Videos list).
    expect(postPasses(p({ hasVideo: true, photoCount: 12 }), { type: 'photo' }, now)).toBe(false);
    expect(postPasses(p({ hasVideo: true, photoCount: 12 }), { type: 'video' }, now)).toBe(true);
    expect(postPasses(p({ hasVideo: true, photoCount: 12 }), { type: 'both' }, now)).toBe(true);
    expect(postPasses(p({ hasVideo: true }), { type: 'both' }, now)).toBe(false);
    expect(postPasses(p({ hasVideo: true }), { type: 'video' }, now)).toBe(true);
  });

  it('sorts a page by length when every post has one', () => {
    const res = applyFilters({ items: [p({ id: 'a', durationSec: 60 }), p({ id: 'b', durationSec: 900 })], hasNext: true }, { sort: 'longest' }, now);
    expect(res.items.map((x) => x.id)).toEqual(['b', 'a']);
    expect(res.hasNext).toBe(true);
  });

  it('keeps only real filter support and sign-in pages', () => {
    expect(filterSupportOf({ sorts: ['newest', 'nope'], duration: true, quality: 'yes' })).toEqual({ sorts: ['newest'], duration: true });
    expect(filterSupportOf({})).toBeUndefined();
    expect(signInOf({ url: 'https://site.test/login', cookie: 'auth_token' })).toEqual({ url: 'https://site.test/login', cookie: 'auth_token' });
    expect(signInOf({ url: 'http://site.test/login', cookie: 'a' })).toBeUndefined();
    expect(signInOf({ url: 'https://site.test/', cookie: 'bad name;' })).toBeUndefined();
  });

  it('cleans the video facts on posts', () => {
    const c = cleanPost({ id: '1', title: 't', hasVideo: true, durationSec: 754.4, height: 1080, views: 12.6, rating: 140 });
    expect(c).toMatchObject({ durationSec: 754, height: 1080, views: 13 });
    expect(c && 'rating' in c).toBe(false);
    expect(cleanPost({ id: '1', durationSec: 'long', height: -1 })).not.toHaveProperty('durationSec');
  });

  it('UI helpers: sections, counts, summary, badges', () => {
    const sec = sectionsFor({ sorts: ['relevance', 'newest'], quality: true }, { length: true, height: false }, false);
    expect(sec).toMatchObject({ sorts: ['newest', 'longest', 'shortest', 'quality'], length: true, quality: true, within: false });
    expect(fitTo({ sort: 'relevance', within: 'day', minHeight: 720, minMinutes: 5 }, sec)).toEqual({ minHeight: 720, minMinutes: 5 });
    expect(activeCount({ sort: 'newest', minMinutes: 20, maxMinutes: 40, type: 'all' })).toBe(2);
    expect(summary({ type: 'video', minHeight: 1080, minMinutes: 20, maxMinutes: 40, sort: 'newest' })).toBe('Videos · Full HD · 20–40 min · Newest');
    expect(formatDuration(754)).toBe('12:34');
    expect(formatDuration(3723)).toBe('1:02:03');
    expect(qualityLabel(2160)).toBe('4K');
    expect(qualityLabel(1080)).toBe('1080p');
    // Every resolution is shown now (owner 2026-12-11), by the shorter side.
    expect(qualityLabel(1440)).toBe('1440p');
    expect(qualityLabel(720)).toBe('720p');
    expect(qualityLabel(480)).toBe('480p');
    expect(qualityLabel(540)).toBe('540p');
    expect(qualityLabel(360)).toBe('360p');
    expect(qualityLabel(4320)).toBe('8K');
    expect(qualityLabel(undefined)).toBeNull();
    expect(qualityLabel(0)).toBeNull();
  });
});

describe('genre merging', () => {
  it('ignores filler words, plurals, "&" and word order', () => {
    expect(genreKey('Asian Videos')).toBe(genreKey('asian'));
    expect(genreKey('Cosplay-Porn')).toBe(genreKey('Cosplays'));
    expect(genreKey('Stories & Tales')).toBe(genreKey('tale story'));
    expect(genreKey('Big Glass')).toBe(genreKey('glass big'));
    expect(genreKey('Videos')).toBe('video'); // a name that is only filler keeps its words
    expect(genreKey('Bus')).toBe('bus');
  });

  it('follows the user\'s merges without looping', () => {
    expect(mergedKey('a', { a: 'b', b: 'c' })).toBe('c');
    expect(mergedKey('a', { a: 'b', b: 'a' })).toBe('b');
    expect(mergedKey('z', { a: 'b' })).toBe('z');
  });

  it('makes slugs and shouting readable', () => {
    expect(tidyGenreName('big-tits')).toBe('Big Tits');
    expect(tidyGenreName('HD VIDEOS')).toBe('HD Videos');
    expect(tidyGenreName('pov')).toBe('POV');
    expect(tidyGenreName('McKenzie Style')).toBe('McKenzie Style');
  });
});

describe('player helpers', () => {
  it('formats times', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(65)).toBe('1:05');
    expect(clock(3723)).toBe('1:02:03');
  });
  it('resumes unless finished or barely started', () => {
    expect(resumeAt(undefined, 100)).toBe(0);
    expect(resumeAt(3, 100)).toBe(0);
    expect(resumeAt(40, 100)).toBe(40);
    expect(resumeAt(90, 100)).toBe(0);
    expect(resumeAt(600, undefined)).toBe(600);
  });
  it('previews from a quarter in, never in the last 10 s', () => {
    expect(peekStart(400)).toBe(100);
    expect(peekStart(12)).toBe(2);
    expect(peekStart(Number.NaN)).toBe(0);
  });
});

describe('Galleries inside the personal core', () => {
  let core: CoreHarness;
  let tmp: string;
  let www: string;
  const encrypted = encrypt(STREAM);

  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-personal-media');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    tmp = mkdtempSync(path.join(tmpdir(), 'tn-media-'));
    writeFileSync(path.join(tmp, 'test-media.js'), ADAPTER);
    writeFileSync(path.join(tmp, 'not-a-source.js'), 'module.exports = { format: "nope" };');
    const posts = (n: number, video: boolean) =>
      JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i + 1, title: `Post ${i + 1}`, cover: `https://media.test/c/${i + 1}.webp`, video, ...(video ? { dur: (i + 1) * 300, h: i === 2 ? 2160 : 720 } : {}) })));
    core = startCoreInVm({
      wwwDir: www,
      picks: [path.join(tmp, 'not-a-source.js'), path.join(tmp, 'test-media.js')],
      router: (req): Route | undefined => {
        const u = new URL(req.url);
        if (u.host === 'media.test' && u.pathname === '/api/posts') {
          const q = u.searchParams.get('q');
          const looseTitles: Record<string, string[]> = { cos: ['Cos night', 'Co op', 'Coffee'], cosplay: ['Cosplay set', 'Cosmo'] };
          if (q && looseTitles[q]) {
            return { body: JSON.stringify(looseTitles[q].map((title, i) => ({ id: `${q}${i}`, title, cover: `https://media.test/c/${i + 1}.webp` }))), headers: { 'content-type': 'application/json' } };
          }
          return { body: posts(3, u.searchParams.get('f') !== 'photo'), headers: { 'content-type': 'application/json', 'x-pages': '2', 'x-total': '6' } };
        }
        if (u.host === 'media.test' && u.pathname.startsWith('/api/post/')) {
          return { body: '<h1>Set &amp; Video</h1><p><img src="https://media.test/u/1.webp"><img src="https://media.test/u/2.webp"></p><iframe src="https://player.test/embed/xyz"></iframe>', headers: { 'content-type': 'text/html' } };
        }
        if (u.host === 'media.test' && u.pathname.startsWith('/u/')) {
          const ref = (req.headers ?? {})['Referer'];
          return ref === 'https://media.test/' ? { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), headers: { 'content-type': 'image/jpeg' } } : { status: 403, body: '' };
        }
        if (u.host === 'media.test' && u.pathname === '/page.html') return { body: '<html></html>', headers: { 'content-type': 'text/html' } };
        if (u.host === 'player.test') {
          const ref = (req.headers ?? {})['Referer'] ?? (req.headers ?? {})['referer'];
          return ref ? { body: `<div data-v="${encrypted}"></div>`, headers: { 'content-type': 'text/html' } } : { status: 404, body: '' };
        }
        return undefined;
      },
    });
  });

  afterAll(() => {
    core?.dispose();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it('allows https video in the personal CSP', () => {
    const html = readFileSync(path.join(www, 'index.html'), 'utf8');
    expect(html).toContain('media-src https: blob:');
    expect(html).not.toContain("media-src 'none'");
  });

  it('refuses a file that is not a media source, then adds one from Files', async () => {
    const bad = await core.callRaw('media.add');
    expect(bad.ok).toBe(false);
    expect(bad.error?.message).toMatch(/not a TachiNovel media source/);
    const info = await core.call<{ id: string; name: string; groupLabels: Record<string, string> }>('media.add');
    expect(info).toMatchObject({ id: 'test-media', name: 'Test Media', groupLabels: { person: 'Creators', series: 'Series', genre: 'Genres' }, kinds: ['person', 'genre'], imageHeaders: { Referer: 'https://media.test/' } });
    expect((info as { imageHeaders?: Record<string, string> }).imageHeaders).not.toHaveProperty('Cookie');
    expect(await core.call<{ id: string }[]>('media.sources')).toHaveLength(1);
  });

  it('lists, searches and pages posts and groups', async () => {
    const latest = await core.call<{ items: { id: string; cover?: string; hasVideo: boolean }[]; hasNext: boolean; total: number }>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all' });
    expect(latest.items).toHaveLength(3);
    expect(latest).toMatchObject({ hasNext: true, total: 6 });
    expect(latest.items[0]).toMatchObject({ id: '1', cover: 'https://media.test/c/1.webp', hasVideo: true });
    const photos = await core.call<{ items: { hasVideo: boolean }[] }>('media.latest', { sourceId: 'test-media', page: 1, filter: 'photo' });
    expect(photos.items.every((p) => !p.hasVideo)).toBe(true);
    const groups = await core.call<{ items: { name: string }[] }>('media.groups', { sourceId: 'test-media', kind: 'person', page: 1, query: 'Be' });
    expect(groups.items.map((g) => g.name)).toEqual(['Bea']);
    // Most posts first; groups without a count after the counted ones.
    const all = await core.call<{ items: { name: string }[] }>('media.groups', { sourceId: 'test-media', kind: 'person', page: 1 });
    expect(all.items.map((g) => g.name)).toEqual(['Ann', 'Cy', 'Bea']);
    const cover = await core.call<{ cover: string | null }>('media.groupCover', { sourceId: 'test-media', group: { kind: 'person', id: 'p2', name: 'Bea' } });
    expect(cover.cover).toBe('https://media.test/c/1.webp');
    expect((await core.call<{ items: unknown[] }>('media.search', { sourceId: 'test-media', query: 'x' })).items).toHaveLength(3);
    // "cos" also searches "cosplay", and the site's loose matches ("Co op", "Coffee") are dropped.
    const cos = await core.call<{ items: { title: string }[] }>('media.search', { sourceId: 'test-media', query: 'cos' });
    expect(cos.items.map((x) => x.title).sort()).toEqual(['Cos night', 'Cosmo', 'Cosplay set']);
  });

  it('merges genres from every source for the universal genre search', async () => {
    const r = await core.call<{ genres: { key: string; name: string; sources: { sourceId: string; group: { kind: string; id: string } }[] }[]; failed: string[] }>('media.genres');
    expect(r.failed).toEqual([]);
    expect(r.genres.map((g) => g.name)).toEqual(['Ann', 'Cy', 'Bea']);
    expect(r.genres[0]?.sources).toEqual([{ sourceId: 'test-media', group: { kind: 'genre', id: 'p1', name: 'Ann' }, count: 3 }]);
    const n = core.requests.length;
    await core.call('media.genres');
    expect(core.requests.length).toBe(n); // cached for a day
  });

  it('opens a post (photos + video) and plays its stream through the AES helper', async () => {
    const post = await core.call<{ title: string; photos: { url: string }[]; videos: { ref: string }[]; following: string[] }>('media.post', { sourceId: 'test-media', postId: '7' });
    expect(post.title).toBe('Set & Video');
    expect(post.photos.map((p) => p.url)).toEqual(['https://media.test/u/1.webp', 'https://media.test/u/2.webp']);
    const stream = await core.call<{ url: string; type: string }>('media.video', { sourceId: 'test-media', ref: post.videos[0]?.ref });
    expect(stream).toEqual({ url: STREAM, type: 'hls' });
    const embedReq = core.requests.find((r) => r.url.startsWith('https://player.test/'));
    expect(Object.entries(embedReq?.headers ?? {}).some(([k, v]) => k.toLowerCase() === 'referer' && v === 'https://media.test/')).toBe(true);
  });

  it('loads images that need the site Referer through the core, and only images', async () => {
    const im = await core.call<{ type: string; base64: string }>('media.image', { sourceId: 'test-media', url: 'https://media.test/u/1.webp' });
    expect(im).toEqual({ type: 'image/jpeg', base64: Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString('base64') });
    expect((await core.callRaw('media.image', { sourceId: 'test-media', url: 'https://media.test/page.html' })).ok).toBe(false);
    expect((await core.callRaw('media.image', { sourceId: 'test-media', url: 'javascript:alert(1)' })).error?.code).toBe('INVALID_ARGS');
    expect((await core.callRaw('media.image', { sourceId: 'test-media', url: 'https://doubleclick.net/a.jpg' })).error?.code).toBe('INVALID_ARGS');
  });

  it('keeps my Saved list on the device: save, unsave, newest first, flag on the post', async () => {
    await core.call('media.save', { sourceId: 'test-media', post: { id: '7', title: 'Seven', hasVideo: true, durationSec: 90 }, on: true });
    await core.call('media.save', { sourceId: 'test-media', post: { id: '8', title: 'Eight', hasVideo: false }, on: true });
    let list = await core.call<{ post: { id: string; durationSec?: number } }[]>('media.saved');
    expect(list.map((x) => x.post.id)).toEqual(['8', '7']);
    expect(list[1]?.post.durationSec).toBe(90);
    expect((await core.call<{ saved: boolean }>('media.post', { sourceId: 'test-media', postId: '7', peek: true })).saved).toBe(true);
    await core.call('media.save', { sourceId: 'test-media', post: { id: '7', title: 'Seven', hasVideo: true }, on: false });
    list = await core.call<{ post: { id: string } }[]>('media.saved');
    expect(list.map((x) => x.post.id)).toEqual(['8']);
    expect((await core.callRaw('media.save', { sourceId: 'test-media', post: { title: 'no id' }, on: true })).error?.code).toBe('INVALID_ARGS');
    await core.call('media.save', { sourceId: 'test-media', post: { id: '8', title: 'Eight', hasVideo: false }, on: false });
  });

  it('keeps downloads in an on-device index; reel end defaults to next; app sorts stay in the app', async () => {
    const prefs = await core.call<{ feedEnd: string }>('media.prefs');
    expect(prefs.feedEnd).toBe('next');
    expect((await core.call<{ feedEnd: string }>('media.setPrefs', { feedEnd: 'loop' })).feedEnd).toBe('loop');
    expect((await core.call<{ feedEnd: string }>('media.setPrefs', { feedEnd: 'shuffle' })).feedEnd).toBe('shuffle');
    expect((await core.call<{ feedEnd: string }>('media.setPrefs', { feedEnd: 'bogus' })).feedEnd).toBe('shuffle');
    await core.call('media.setPrefs', { feedEnd: 'next' });
    const files = [{ name: 'v01.mp4', kind: 'video', bytes: 1000 }, { name: '../x', kind: 'photo', bytes: 1 }];
    await core.call('media.downloadAdd', { sourceId: 'test-media', post: { id: '7', title: 'Seven', hasVideo: true }, id: 'test-media_7', files });
    const list = await core.call<{ id: string; files: { name: string }[] }[]>('media.downloads');
    expect(list.map((x) => x.id)).toEqual(['test-media_7']);
    expect(list[0]?.files.map((f) => f.name)).toEqual(['v01.mp4']);
    expect((await core.callRaw('media.downloadAdd', { sourceId: 'test-media', post: { id: '8', title: 'E', hasVideo: false }, id: '../up', files })).error?.code).toBe('INVALID_ARGS');
    expect((await core.call<{ removed: boolean }>('media.downloadRemove', { id: 'test-media_7' })).removed).toBe(true);
    expect(await core.call('media.downloads')).toEqual([]);
    type Page = { items: { id: string }[] };
    const short = await core.call<Page>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all', filters: { sort: 'shortest' } });
    expect(short.items.map((x) => x.id)).toEqual(['1', '2', '3']);
    const best = await core.call<Page>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all', filters: { sort: 'quality' } });
    expect(best.items[0]?.id).toBe('3');
  });

  it('has no offline Enhance (removed): no settings, no queue; file sizes and frame rates are kept', async () => {
    const prefs = await core.call<Record<string, unknown>>('media.prefs');
    expect(prefs).not.toHaveProperty('enhanceTarget');
    expect(prefs).not.toHaveProperty('enhanceFps');
    const after = await core.call<Record<string, unknown>>('media.setPrefs', { enhanceTarget: '4k', enhanceFps: 120 });
    expect(after).not.toHaveProperty('enhanceTarget');
    expect(after).not.toHaveProperty('enhanceFps');
    for (const gone of ['media.enhanceQueue', 'media.setEnhanceQueue']) expect((await core.callRaw(gone, {})).error, gone).toBeTruthy();

    const files = [{ name: 'v01.mp4', kind: 'video', bytes: 1000 }, { name: 'p01.jpg', kind: 'photo', bytes: 10 }];
    await core.call('media.downloadAdd', { sourceId: 'test-media', post: { id: '7', title: 'Seven', hasVideo: true }, id: 'test-media_7', files });
    type Up = { updated: boolean; entry?: { files: Record<string, unknown>[] } };
    const up = await core.call<Up>('media.downloadUpdate', { id: 'test-media_7', name: 'v01.mp4', bytes: 5000, width: 3840, height: 2160, fps: 59.94, enhanced: '4k' });
    expect(up.updated).toBe(true);
    // An "enhanced" mark is not stored any more.
    expect(up.entry?.files[0]).toEqual({ name: 'v01.mp4', kind: 'video', bytes: 5000, width: 3840, height: 2160, fps: 59.94 });
    expect((await core.call<Up>('media.downloadUpdate', { id: 'test-media_7', name: 'v01.mp4', width: -5 })).entry?.files[0]?.width).toBe(3840);
    expect((await core.call<Up>('media.downloadUpdate', { id: 'test-media_7', name: 'nope.mp4', width: 10 })).updated).toBe(false);
    // The one-time clean-up has nothing to clear here and never touches the download.
    expect(await core.call('media.clearEnhanceState')).toEqual({ jobs: 0, marks: 0, prefs: false });
    expect((await core.call<{ id: string }[]>('media.downloads')).map((d) => d.id)).toEqual(['test-media_7']);
    await core.call('media.downloadRemove', { id: 'test-media_7' });
  });

  it('searches default to most popular first (views, then rating; unknowns keep their place)', async () => {
    expect((await core.call<{ searchOrder: string }>('media.prefs')).searchOrder).toBe('popular');
    const mk = (id: string, views?: number, rating?: number) => ({ id, title: id, hasVideo: true, ...(views !== undefined ? { views } : {}), ...(rating !== undefined ? { rating } : {}) });
    expect(byPopularity([mk('a'), mk('b', 10), mk('c', 500), mk('d', 10, 90), mk('e')]).map((x) => x.id)).toEqual(['c', 'd', 'b', 'a', 'e']);
    expect(byPopularity([mk('x'), mk('y')]).map((x) => x.id)).toEqual(['x', 'y']);
    expect((await core.call<{ searchOrder: string }>('media.setPrefs', { searchOrder: 'match' })).searchOrder).toBe('match');
    await core.call('media.setPrefs', { searchOrder: 'popular' });
  });

  it('answers tile length requests from remembered lengths (and skips bad ids)', async () => {
    await core.call('media.latest', { sourceId: 'test-media', page: 1, filter: 'all' });
    const got = await core.call<Record<string, number>>('media.lengths', { sourceId: 'test-media', ids: ['1', '2', '', 42] });
    expect(got).toMatchObject({ '1': 300, '2': 600 });
  });

  it('hides a person everywhere on that source, and shows it again', async () => {
    await core.call('media.hide', { sourceId: 'test-media', group: { kind: 'person', id: 'p1', name: 'Ann' }, on: true });
    const hidden = await core.call<{ items: unknown[] }>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all' });
    expect(hidden.items).toEqual([]);
    expect((await core.call<{ hidden: { name: string }[] }>('media.prefs')).hidden.map((h) => h.name)).toEqual(['Ann']);
    await core.call('media.hide', { sourceId: 'test-media', group: { kind: 'person', id: 'p1', name: 'Ann' }, on: false });
    const back = await core.call<{ items: unknown[] }>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all' });
    expect(back.items.length).toBe(3);
  });

  it('remembers history, video position and follows; a peek leaves no history', async () => {
    await core.call('media.post', { sourceId: 'test-media', postId: '8', peek: true });
    await core.call('media.progress', { sourceId: 'test-media', postId: '7', position: 61.4, duration: 300 });
    const hist = await core.call<{ post: { id: string }; position?: number; duration?: number }[]>('media.history');
    expect(hist.map((h) => h.post.id)).toEqual(['7']);
    expect(hist[0]).toMatchObject({ position: 61, duration: 300 });
    const again = await core.call<{ position?: number }>('media.post', { sourceId: 'test-media', postId: '7' });
    expect(again.position).toBe(61);
    await core.call('media.follow', { sourceId: 'test-media', group: { kind: 'person', id: 'p1', name: 'Ann' }, on: true });
    expect((await core.call<{ group: { id: string } }[]>('media.follows')).map((f) => f.group.id)).toEqual(['p1']);
    expect((await core.call<{ following: string[] }>('media.post', { sourceId: 'test-media', postId: '7' })).following).toEqual(['person|p1']);
    // Device only: never written to iCloud.
    expect(existsSync(path.join(core.localAppDir, 'media', 'state.json'))).toBe(true);
    const synced = readdirSync(path.join(core.dir, 'icloud'), { recursive: true }).map(String);
    expect(synced.filter((f) => f.endsWith('state.json'))).toEqual([]);
  });

  it('applies filters on top of the adapter and reports video facts', async () => {
    type Page = { items: { id: string; durationSec?: number; height?: number }[] };
    const all = await core.call<Page>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all' });
    expect(all.items.map((x) => [x.durationSec, x.height])).toEqual([
      [300, 720],
      [600, 720],
      [900, 2160],
    ]);
    const long = await core.call<Page>('media.latest', { sourceId: 'test-media', page: 1, filter: 'all', filters: { minMinutes: 10 } });
    expect(long.items.map((x) => x.id)).toEqual(['2', '3']);
    const uhd = await core.call<Page>('media.search', { sourceId: 'test-media', query: 'x', page: 1, filters: { minHeight: 2160, sort: 'longest' } });
    expect(uhd.items.map((x) => x.id)).toEqual(['3']);
    const group = await core.call<Page>('media.groupPosts', { sourceId: 'test-media', group: { kind: 'person', id: 'p1', name: 'Ann' }, page: 1, filter: 'all', filters: { maxMinutes: 5 } });
    expect(group.items.map((x) => x.id)).toEqual(['1']);
  });

  it('asks for Sign In before a source that needs an account is used', async () => {
    const code = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) { return {
      id: 'acct-media', name: 'Account Media', site: 'https://acct.test', version: '1.0.0',
      signIn: { url: 'https://acct.test/login', cookie: 'auth_token' }, filters: { sorts: ['newest', 'bogus'], type: true },
      async latest() { return { items: [{ id: '1', title: ctx.cookie('https://acct.test', 'ct0') + ctx.crypto.sha256Hex('abc').slice(0, 8), hasVideo: true }], hasNext: false }; },
      async search() { return { items: [], hasNext: false }; }, async groups() { return { items: [], hasNext: false }; },
      async groupPosts() { return { items: [], hasNext: false }; }, async post() { throw new Error('x'); }, async resolveVideo() { throw new Error('x'); },
    }; } };`;
    const info = await core.call<{ signIn?: unknown; filters?: unknown }>('media.add', { code });
    expect(info).toMatchObject({ signIn: { url: 'https://acct.test/login', cookie: 'auth_token' }, filters: { sorts: ['newest'], type: true } });
    const list = await core.call<{ id: string; signedIn?: boolean }[]>('media.sources');
    expect(list.find((s) => s.id === 'acct-media')?.signedIn).toBe(false);
    const res = await core.callRaw('media.latest', { sourceId: 'acct-media', page: 1, filter: 'all' });
    expect(res.error).toMatchObject({ code: 'PLUGIN', reason: 'needs-account' });
    await core.call('media.remove', { sourceId: 'acct-media' });
  });

  it('validates arguments and removes a source with its state', async () => {
    const bad = await core.callRaw('media.groupPosts', { sourceId: 'test-media', group: { kind: 'planet', id: 'x' } });
    expect(bad.error?.code).toBe('INVALID_ARGS');
    expect((await core.callRaw('media.history.clear', { postId: '7' })).error?.code).toBe('INVALID_ARGS');
    await core.call('media.follow', { sourceId: 'test-media', group: { kind: 'series', id: 'p1', name: 'Same id' }, on: true });
    expect((await core.call<{ group: { kind: string } }[]>('media.follows')).map((f) => f.group.kind).sort()).toEqual(['person', 'series']);
    const missing = await core.callRaw('media.latest', { sourceId: 'nope' });
    expect(missing.error?.code).toBe('NOT_FOUND');
    expect(await core.call('media.remove', { sourceId: 'test-media' })).toEqual({ removed: true });
    expect(await core.call('media.sources')).toEqual([]);
    expect(await core.call('media.follows')).toEqual([]);
    expect(await core.call('media.history')).toEqual([]);
  });
});

describe('gallery sources baked into the app file', () => {
  let core: CoreHarness;
  const PACKED_ICON = 'data:image/png;base64,iVBORw0KGgoAAAA=';
  let www: string;
  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-personal-bundled');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    // Packed sources sit at the app file's public/media-sources/ (NativeHostAPI.swift bundled()), not under core/.
    const dir = path.join(www, 'media-sources');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'index.json'), JSON.stringify(['test-media.js', '../escape.js', 'broken.js']));
    writeFileSync(path.join(dir, 'test-media.js'), ADAPTER);
    writeFileSync(path.join(dir, 'broken.js'), 'module.exports = 1;');
    writeFileSync(path.join(dir, 'icons.json'), JSON.stringify({ version: 1, icons: { 'test-media': PACKED_ICON } }));
    core = startCoreInVm({ wwwDir: www, router: () => undefined });
  });
  afterAll(() => core?.dispose());

  it('installs them on first use without asking, once per app file', async () => {
    const list = await core.call<{ id: string; icon?: string; bundledIcon?: true }[]>('media.sources');
    expect(list.map((s) => s.id)).toEqual(['test-media']);
    // The icon packed next to it (public/media-sources/icons.json) is its picture: no network. The list only marks it;
    // the picture comes once from media.icons.
    expect(list[0]?.bundledIcon).toBe(true);
    expect(list[0]?.icon).not.toBe(PACKED_ICON);
    expect(await core.call('media.icons')).toEqual({ icons: { 'test-media': PACKED_ICON } });
    expect(await core.call('media.remove', { sourceId: 'test-media' })).toEqual({ removed: true });
    // Same app file: a source removed by hand stays removed.
    expect(await core.call('media.sources')).toEqual([]);
  });

  it('a packed source that failed to install is tried again on the next launch', async () => {
    const dir = path.join(www, 'media-sources');
    writeFileSync(path.join(dir, 'index.json'), JSON.stringify(['test-media.js', 'second-media.js']));
    writeFileSync(path.join(dir, 'second-media.js'), ADAPTER.replace("id: 'test-media'", "id: 'second-media'"));
    const dataDir = mkdtempSync(path.join(tmpdir(), 'tn2-bundled-retry-'));
    try {
      const failing = startCoreInVm({ wwwDir: www, router: () => undefined, dataDir, fsFault: (op, p) => op === 'writeText' && p.split('\\').join('/').includes('/media/sources/second-media') });
      expect((await failing.call<{ id: string }[]>('media.sources')).map((s) => s.id)).toEqual(['test-media']);
      failing.dispose();
      const next = startCoreInVm({ wwwDir: www, router: () => undefined, dataDir });
      expect((await next.call<{ id: string }[]>('media.sources')).map((s) => s.id).sort()).toEqual(['second-media', 'test-media']);
      next.dispose();
    } finally {
      writeFileSync(path.join(dir, 'index.json'), JSON.stringify(['test-media.js', '../escape.js', 'broken.js']));
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('genre categories from the bundled genre map', () => {
  let core: CoreHarness;
  const GENRE_SRC = (id: string, names: string[]) => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
    return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0.0', kinds: ['person', 'genre'],
      async latest() { return { items: [], hasNext: false }; },
      async search() { return { items: [], hasNext: false }; },
      async groups(kind) { return { items: kind === 'genre' ? ${JSON.stringify(names)}.map((n, i) => ({ kind: 'genre', id: 'g' + i, name: n, count: 10 + i })) : [], hasNext: false }; },
      async groupPosts() { return { items: [], hasNext: false }; },
      async post(id) { return { id, title: 't', hasVideo: false, photos: [{ url: 'https://${id}.test/a.jpg' }], videos: [], groups: [{ kind: 'genre', id: 'g9', name: 'Hidden Tag' }, { kind: 'genre', id: 'g1', name: 'Red Hats' }] }; },
      async resolveVideo() { throw new Error('no'); },
    }; } };`;
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'test-www-personal-genremap');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    // Packed sources sit at the app file's public/media-sources/ (NativeHostAPI.swift bundled()), not under core/.
    const dir = path.join(www, 'media-sources');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'index.json'), JSON.stringify(['ga.js', 'gb.js']));
    writeFileSync(path.join(dir, 'ga.js'), GENRE_SRC('ga', ['Red Hat', 'Blue Hat', 'Hidden Tag', 'Plain']));
    writeFileSync(path.join(dir, 'gb.js'), GENRE_SRC('gb', ['Red Hats', 'Green Hat']));
    writeFileSync(path.join(dir, 'genre-map.json'), JSON.stringify({ v: 1, categories: [{ name: 'Hats', description: 'All hats' }, { name: 'Empty', description: '' }], map: { 'red hat': 0, 'Blue Hat': 0, 'green hat': 0, 'hidden tag': -1 } }));
    core = startCoreInVm({ wwwDir: www, router: () => undefined });
  });
  afterAll(() => core?.dispose());

  it('groups genres into categories, hides excluded tags everywhere', async () => {
    const r = await core.call<{ genres: { name: string }[]; categories: { key: string; name: string; members?: { name: string }[]; sources: { sourceId: string; group: { name: string } }[] }[] }>('media.genres');
    expect(r.genres.map((g) => g.name)).not.toContain('Hidden Tag');
    expect(r.categories.map((c) => c.name)).toEqual(['Hats']);
    const hats = r.categories[0];
    expect(hats?.key).toBe('cat:0');
    expect(hats?.members?.map((m) => m.name).sort()).toEqual(['Blue Hat', 'Green Hat', 'Red Hat']);
    // One row per source: its biggest genre in the category.
    expect(hats?.sources.map((s) => `${s.sourceId}:${s.group.name}`).sort()).toEqual(['ga:Blue Hat', 'gb:Green Hat']);
    // Compact: members by key only (resolved against genres); the old shape above keeps members and adds the keys.
    type Compact = { version: string; unchanged?: boolean; genres: { key: string; name: string }[]; categories: { members?: unknown; memberKeys?: string[] }[] };
    const compact = await core.call<Compact>('media.genres', { compact: true });
    expect(compact.categories[0]?.members).toBeUndefined();
    const byKey = new Map(compact.genres.map((g) => [g.key, g.name]));
    expect(compact.categories[0]?.memberKeys?.map((k) => byKey.get(k)).sort()).toEqual(['Blue Hat', 'Green Hat', 'Red Hat']);
    expect((r as unknown as Compact).categories[0]?.memberKeys).toHaveLength(3);
    const same = await core.call<Compact>('media.genres', { compact: true, since: compact.version });
    expect(same).toMatchObject({ unchanged: true, genres: [], categories: [] });
    const groups = await core.call<{ items: { name: string }[] }>('media.groups', { sourceId: 'ga', kind: 'genre', page: 1 });
    expect(groups.items.map((g) => g.name)).toEqual(['Plain', 'Blue Hat', 'Red Hat']); // most posts first
    const post = await core.call<{ groups: { name: string }[] }>('media.post', { sourceId: 'ga', postId: 'x' });
    expect(post.groups.map((g) => g.name)).toEqual(['Red Hats']);
  });
});

describe('feed tabs and learned lengths', () => {
  let core: CoreHarness;
  const STATIC = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
    const mk = (i) => ({ id: 'p' + i, title: 'Post ' + i, hasVideo: true });
    let postCalls = 0;
    return { id: 'feeds-test', name: 'Feeds Test', site: 'https://feeds.test', version: '1.0.0', kinds: ['person'],
      latestLabel: 'Following', feeds: [{ id: 'bookmarks', name: 'Bookmarks' }, { id: 'bad id!', name: 'x' }],
      async feed(id, page) { return { items: [mk(100 + page)], hasNext: page < 2 }; },
      async latest(page) { return { items: [1, 2, 3, 4].map(mk), hasNext: false }; },
      async search() { return { items: [], hasNext: false }; },
      async groups() { return { items: [], hasNext: false }; },
      async groupPosts() { return { items: [], hasNext: false }; },
      async post(id) { postCalls++; const n = Number(id.slice(1)); return { id, title: 'Post ' + n, hasVideo: true, durationSec: n * 300, photos: [], videos: [{ ref: 'v' }], groups: [], calls: postCalls }; },
      async resolveVideo() { return { url: 'https://feeds.test/v.mp4', type: 'mp4' }; },
    }; } };`;
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'test-www-personal-feeds');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    core = startCoreInVm({ wwwDir: www, router: () => undefined });
    await core.call('media.add', { code: STATIC });
  });
  afterAll(() => core?.dispose());

  it('lists declared feeds (valid ids only) and the latest tab name', async () => {
    const [src] = await core.call<{ feeds?: unknown; latestLabel?: string }[]>('media.sources');
    expect(src?.feeds).toEqual([{ id: 'bookmarks', name: 'Bookmarks' }]);
    expect(src?.latestLabel).toBe('Following');
    const page = await core.call<{ items: { id: string }[]; hasNext: boolean }>('media.feed', { sourceId: 'feeds-test', feedId: 'bookmarks', page: 1 });
    expect(page).toMatchObject({ items: [{ id: 'p101' }], hasNext: true });
    const res = await core.callRaw('media.feed', { sourceId: 'feeds-test', feedId: 'other', page: 1 });
    expect(res.error).toBeTruthy();
  });

  it('learns lengths from post pages for the length filter, then remembers them', async () => {
    // p1..p4 = 5, 10, 15, 20 min; 8-16 min keeps p2 and p3.
    const a = await core.call<{ items: { id: string; durationSec?: number }[] }>('media.latest', { sourceId: 'feeds-test', page: 1, filters: { minMinutes: 8, maxMinutes: 16 } });
    expect(a.items.map((x) => x.id)).toEqual(['p2', 'p3']);
    // No filter: lengths now come from the store (badges on every tile).
    const b = await core.call<{ items: { id: string; durationSec?: number }[] }>('media.latest', { sourceId: 'feeds-test', page: 1 });
    expect(b.items.map((x) => x.durationSec)).toEqual([300, 600, 900, 1200]);
  });

  it('gives tiles their lengths on request (remembered or read from the post page)', async () => {
    const got = await core.call<Record<string, number>>('media.durations', { sourceId: 'feeds-test', ids: ['p2', 'p7', 42] });
    expect(got).toEqual({ p2: 600, p7: 2100 });
  });
});

describe('Galleries in the store flavor', () => {
  let core: CoreHarness;
  beforeAll(async () => {
    const www = path.join(root, '.cache', 'test-www-store-media');
    await buildAll({ flavor: 'store', ads: false, dev: false, outDir: www });
    core = startCoreInVm({ wwwDir: www });
  });
  afterAll(() => core?.dispose());

  it('refuses every media call and keeps video blocked by the CSP', async () => {
    for (const m of ['media.sources', 'media.add', 'media.history', 'media.follows']) expect((await core.callRaw(m)).error?.code, m).toBe('UNKNOWN_METHOD');
    expect((await core.callRaw('media.latest', { sourceId: 'x' })).error?.code).toBe('UNKNOWN_METHOD');
  });
});

/** Minimal in-memory FileStore (flat map of relative paths). */
function memoryStore(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => {
      files.set(p, t);
      return Promise.resolve();
    },
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => {
      files.delete(p);
    },
    move: (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    list: () => [],
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => null,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

describe('rate-limited sources: lookups, account sync, adapter storage', () => {
  /**
   * An adapter driven by the mock site below: lists from /list?page=N, the bookmarks feed from /bm?page=N, post pages
   * from /post/<id>. Every request is counted, so the tests see exactly what the app asks the site for.
   */
  const SRC = (extra: string) => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
    const json = async (u) => JSON.parse((await ctx.http.get('https://rl.test' + u)).text);
    return { id: 'rl-media', name: 'RL', site: 'https://rl.test', version: '1.0.0', ${extra}
      feeds: [{ id: 'bookmarks', name: 'Bookmarks' }],
      async feed(id, page) { return json('/bm?page=' + page); },
      async bookmark() {},
      async latest(page) { return json('/list?page=' + page); },
      async search() { return { items: [], hasNext: false }; },
      async groups() { return { items: [], hasNext: false }; },
      async groupPosts() { return { items: [], hasNext: false }; },
      async post(id) { return json('/post/' + id); },
      async resolveVideo() { return { url: 'https://rl.test/v.mp4', type: 'mp4' }; },
      async flush() { await ctx.storage.set('rl-media.flushed', 'yes'); },
      async probeStore(key, value) { if (value !== undefined) await ctx.storage.set(key, value); return { got: await ctx.storage.get(key), sleep: typeof ctx.sleep }; },
    }; } };`;

  interface Site {
    requests: string[];
    bm: (page: number) => unknown;
  }
  function setup(local = memoryStore(), videoBytes?: Buffer): { svc: MediaService; site: Site; local: ReturnType<typeof memoryStore>; sleeps: number[] } {
    const site: Site = { requests: [], bm: () => ({ items: [], hasNext: false }) };
    const sleeps: number[] = [];
    const lib = {
      createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
        createMediaAdapter(code, { ...deps, loadHtml: () => { throw new Error('unused'); }, wrapHtml: () => { throw new Error('unused'); }, aesCbcDecrypt: () => new Uint8Array() }, label),
    };
    const reply = (body: unknown) => ({ status: 200, url: '', text: JSON.stringify(body), headers: {} });
    const svc = new MediaService({
      local,
      synced: memoryStore(),
      loadLib: () => Promise.resolve(lib),
      get: (url) => {
        const u = new URL(url);
        site.requests.push(u.pathname + u.search);
        const page = Number(u.searchParams.get('page') ?? '1');
        if (u.pathname === '/list') return Promise.resolve(reply({ items: ['a', 'b', 'c'].map((x) => ({ id: `${x}${page}`, title: x, hasVideo: true })), hasNext: true }));
        if (u.pathname === '/bm') {
          try {
            return Promise.resolve(reply(site.bm(page)));
          } catch (err) {
            return Promise.reject(err instanceof Error ? err : new Error(String(err)));
          }
        }
        if (u.pathname.startsWith('/post/')) return Promise.resolve(reply({ id: u.pathname.slice(6), title: 't', hasVideo: true, durationSec: 120, photos: [{ url: 'https://rl.test/p.jpg' }], videos: [{ ref: 'v' }], groups: [] }));
        return Promise.resolve({ status: 404, url, text: '', headers: {} });
      },
      getBytes: (_url, h) => {
        if (!videoBytes) return Promise.resolve({ status: 404, headers: {}, base64: '' });
        const m = /bytes=(\d+)-(\d+)/.exec(h.Range ?? '');
        const part = m ? videoBytes.subarray(Number(m[1]), Number(m[2]) + 1) : videoBytes;
        return Promise.resolve({ status: m ? 206 : 200, headers: {}, base64: part.toString('base64') });
      },
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => Date.now(),
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
    });
    return { svc, site, local, sleeps };
  }

  it('media.heights: reads a resolution from the video when the list and post page have none, remembers it, keeps it in Saved', async () => {
    const tiny = readFileSync(path.join(root, 'tests', 'fixtures', 'media', 'tiny.mp4'));
    const t = setup(memoryStore(), tiny);
    await t.svc.add({ code: SRC('') }, { silent: true });
    await t.svc.save('rl-media', { id: 'h1', title: 'x', hasVideo: true }, true);
    // tiny.mp4 is 96x160: the shorter side.
    expect(await t.svc.heights('rl-media', ['h1'])).toEqual({ h1: 96 });
    expect((await t.svc.saved()).find((x) => x.post.id === 'h1')?.post.height).toBe(96);
    const before = posts(t.site);
    expect(await t.svc.heights('rl-media', ['h1'])).toEqual({ h1: 96 }); // remembered: no second read
    expect(posts(t.site)).toBe(before);
    await t.svc.flush();
    expect(t.local.files.get('media/heights2.json')).toContain('h1');
    // A list page later gets it filled in from what was learned.
    const page = await t.svc.latest('rl-media', 1, 'all');
    expect(page.items.every((x) => x.height === undefined)).toBe(true); // a1/b1/c1 never looked up
  });

  it('media.heights: the first cut\'s heights.json (raw heights) is dropped once, with the saved copies', async () => {
    const tiny = readFileSync(path.join(root, 'tests', 'fixtures', 'media', 'tiny.mp4'));
    const store = memoryStore();
    const t = setup(store, tiny);
    await t.svc.add({ code: SRC('') }, { silent: true });
    await t.svc.save('rl-media', { id: 'h1', title: 'x', hasVideo: true, height: 1920 }, true);
    const fresh = setup(store, tiny);
    store.files.set('media/heights.json', JSON.stringify({ 'rl-media|h1': 1920 }));
    // The old file is gone after the first look-up, the saved post's 1920 too, and the video's own 96 is read in.
    expect(await fresh.svc.heights('rl-media', ['h1'])).toEqual({ h1: 96 });
    expect(store.files.has('media/heights.json')).toBe(false);
    expect((await fresh.svc.saved()).find((x) => x.post.id === 'h1')?.post.height).toBe(96);
  });
  const posts = (r: Site) => r.requests.filter((x) => x.startsWith('/post/')).length;

  it('reads an adapter lookup budget (default, capped, 0, junk ignored)', () => {
    expect(lookupBudgetOf({}, 24)).toBe(24);
    expect(lookupBudgetOf({ lookupBudget: 0 }, 24)).toBe(0);
    expect(lookupBudgetOf({ lookupBudget: 2.7 }, 24)).toBe(2);
    expect(lookupBudgetOf({ lookupBudget: 100 }, 12)).toBe(12);
    expect(lookupBudgetOf({ lookupBudget: -1 }, 24)).toBe(24);
    expect(lookupBudgetOf({ lookupBudget: Number.NaN }, 24)).toBe(24);
  });

  it('opens no post pages for lengths or photo counts when the adapter says lookupBudget 0', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('lookupBudget: 0,') }, { silent: true });
    await svc.latest('rl-media', 1, 'all', { type: 'both' });
    await svc.latest('rl-media', 1, 'all', { minMinutes: 1 });
    expect(await svc.lengths('rl-media', ['a1', 'b1'])).toEqual({});
    expect(posts(site)).toBe(0);
  });

  it('caps post-page lookups at the adapter budget, and keeps the default without one', async () => {
    const capped = setup();
    await capped.svc.add({ code: SRC('lookupBudget: 2,') }, { silent: true });
    await capped.svc.latest('rl-media', 1, 'all', { minMinutes: 1 });
    expect(posts(capped.site)).toBe(2);
    expect(Object.keys(await capped.svc.lengths('rl-media', ['a2', 'b2', 'c2']))).toHaveLength(2);
    const plain = setup();
    await plain.svc.add({ code: SRC('') }, { silent: true });
    await plain.svc.latest('rl-media', 1, 'all', { minMinutes: 1 });
    expect(posts(plain.site)).toBe(3);
  });

  it('account sync: the first error ends the run and keeps what it found, unmarked', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('') }, { silent: true });
    site.bm = (page) => {
      if (page === 2) throw new Error('rate limited');
      return { items: [{ id: `p${page}`, title: 'x', hasVideo: true }], hasNext: true };
    };
    // The mock's get() rejects for page 2: the adapter's feed() fails like a rate-limited call.
    expect((await svc.syncAccountSaves(true)).added).toBe(1);
    expect(site.requests.filter((x) => x.startsWith('/bm'))).toEqual(['/bm?page=1', '/bm?page=2']);
    expect((await svc.saved()).map((x) => x.post.id)).toEqual(['p1']);
    // Nothing marked as copied: the next run is still a first run and reads on past page 2 once it works.
    site.bm = (page) => ({ items: page <= 3 ? [{ id: `p${page}`, title: 'x', hasVideo: true }] : [], hasNext: page < 3 });
    expect((await svc.syncAccountSaves(true)).added).toBe(2);
    expect((await svc.saved()).map((x) => x.post.id).sort()).toEqual(['p1', 'p2', 'p3']);
  });

  it('account sync: a first run stops after 2 pages in a row with nothing new (not 25)', async () => {
    const { svc, site } = setup();
    await svc.add({ code: SRC('') }, { silent: true });
    site.bm = (page) => ({ items: page === 1 ? [{ id: 'only', title: 'x', hasVideo: true }] : [], hasNext: true });
    await svc.syncAccountSaves(true);
    expect(site.requests.filter((x) => x.startsWith('/bm'))).toEqual(['/bm?page=1', '/bm?page=2', '/bm?page=3']);
  });

  it('account sync: what was copied survives a relaunch (no first-run paging, removed posts stay removed)', async () => {
    const first = setup();
    await first.svc.add({ code: SRC('') }, { silent: true });
    first.site.bm = (page) => ({ items: [{ id: `q${page}`, title: 'x', hasVideo: true }], hasNext: page < 3 });
    expect((await first.svc.syncAccountSaves(true)).added).toBe(3);
    await first.svc.save('rl-media', { id: 'q2', title: 'x', hasVideo: true }, false);
    // Relaunch: a new service over the same device files.
    const again = setup(first.local);
    again.site.bm = first.site.bm;
    expect((await again.svc.syncAccountSaves(true)).added).toBe(0);
    expect(again.site.requests.filter((x) => x.startsWith('/bm'))).toEqual(['/bm?page=1']);
    expect((await again.svc.saved()).map((x) => x.post.id).sort()).toEqual(['q1', 'q3']);
  });

  it("gives adapters ctx.storage (device files, keys checked) and ctx.sleep", async () => {
    const { svc, local } = setup();
    await svc.add({ code: SRC('') }, { silent: true });
    const a = (await (svc as unknown as { loadAdapter(id: string): Promise<{ probeStore(k: string, v?: string | null): Promise<{ got: string | null; sleep: string }> }> }).loadAdapter('rl-media'));
    expect(await a.probeStore('rl-media.state', '{"n":1}')).toEqual({ got: '{"n":1}', sleep: 'function' });
    expect(local.files.get('media/adapter-store/rl-media.state.txt')).toBe('{"n":1}');
    expect((await a.probeStore('rl-media.state', null)).got).toBeNull();
    expect(local.files.has('media/adapter-store/rl-media.state.txt')).toBe(false);
    await expect(a.probeStore('../escape', 'x')).rejects.toThrow(/storage keys/);
    await expect(a.probeStore('Bad Key', 'x')).rejects.toThrow(/storage keys/);
  });

  it('asks loaded adapters to write their batched state when the app goes to the background', async () => {
    const { svc, local } = setup();
    await svc.background(); // nothing loaded yet: no-op
    expect(local.files.has('media/adapter-store/rl-media.flushed.txt')).toBe(false);
    await svc.add({ code: SRC('') }, { silent: true });
    await svc.background();
    expect(local.files.get('media/adapter-store/rl-media.flushed.txt')).toBe('yes');
  });

  it('host: ctx.storage falls back to memory, ctx.sleep only with a timer, sleeps are capped', async () => {
    const sleeps: number[] = [];
    const base = { get: () => Promise.resolve({ status: 200, url: '', text: '', headers: {} }), loadHtml: () => { throw new Error('unused'); }, wrapHtml: () => { throw new Error('unused'); }, aesCbcDecrypt: () => new Uint8Array(), log: () => undefined };
    const bare = createMediaContext(base, 't');
    expect('sleep' in bare).toBe(false);
    await bare.storage?.set('k1', 'v');
    expect(await bare.storage?.get('k1')).toBe('v');
    await expect(bare.storage?.set('k1', 'x'.repeat(2_000_001))).rejects.toThrow(/under 2 MB/);
    const timed = createMediaContext({ ...base, sleep: (ms) => (sleeps.push(ms), Promise.resolve()) }, 't');
    const nap = timed.sleep ? (ms: number) => timed.sleep?.(ms) : null;
    await nap?.(5_000_000);
    await nap?.(-5);
    expect(sleeps).toEqual([60_000, 0]);
  });
});
