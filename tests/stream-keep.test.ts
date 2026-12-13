/**
 * Kept video addresses (src/core/media/stream-life.ts + service.ts video { kept }, 2026-12-12 speed pass): a reel
 * starts on the last address looked up while its link is good, never past the expiry the link names (a minute's
 * margin), 10 min for a link that names none; a fresh lookup (downloads, the player's rescue) replaces it; a removed
 * source never answers; Settings › Storage clears it; keyed by adapter version. Invented *.test sites only.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { MediaService } from '../src/core/media/service.ts';
import { keepUntil, linkExpiry, STREAM_EXPIRY_MARGIN_MS, STREAM_KEEP_MAX_MS, STREAM_KEEP_UNKNOWN_MS } from '../src/core/media/stream-life.ts';
import { ResultCache } from '../src/core/net/result-cache.ts';
import type { AnimeSource } from '../src/core/anime/contract.ts';
import { AnimeService, animeKeepUntil } from '../src/core/anime/service.ts';

const NOW = Date.UTC(2026, 11, 12, 10, 0, 0);

describe('link expiry', () => {
  it('reads epoch seconds / ms params, Akamai tokens, AWS SigV4; the soonest wins; junk is not a time', () => {
    const s = Math.floor(NOW / 1000) + 3600;
    expect(linkExpiry(`https://cdn.test/v.mp4?expires=${s}&sig=x`)).toBe(s * 1000);
    expect(linkExpiry(`https://cdn.test/v.mp4?e=${s * 1000}`)).toBe(s * 1000);
    expect(linkExpiry(`https://cdn.test/v.m3u8?hdnts=st=1~exp=${s}~acl=/*~hmac=ab`)).toBe(s * 1000);
    expect(linkExpiry(`https://cdn.test/v.mp4?a=1&validto=${s}&expires=${s - 600}`)).toBe((s - 600) * 1000);
    expect(linkExpiry('https://b.test/v.mp4?X-Amz-Date=20261212T100000Z&X-Amz-Expires=900&X-Amz-Signature=z')).toBe(NOW + 900_000);
    expect(linkExpiry('https://cdn.test/v.mp4?id=12345678901234&e=12')).toBeNull();
    expect(linkExpiry('https://cdn.test/v/1.mp4')).toBeNull();
  });

  it('keeps until a minute before expiry, at most 6 h; 10 min without one; an expired link is not kept', () => {
    const s = (ms: number): string => `https://cdn.test/v.mp4?expires=${Math.floor((NOW + ms) / 1000)}`;
    expect(keepUntil({ url: s(3_600_000) }, NOW)).toBe(NOW + 3_600_000 - STREAM_EXPIRY_MARGIN_MS);
    expect(keepUntil({ url: s(48 * 3_600_000) }, NOW)).toBe(NOW + STREAM_KEEP_MAX_MS);
    expect(keepUntil({ url: 'https://cdn.test/v.mp4' }, NOW)).toBe(NOW + STREAM_KEEP_UNKNOWN_MS);
    expect(keepUntil({ url: s(30_000) }, NOW)).toBeLessThanOrEqual(NOW);
    // An HLS master whose rung expires sooner: the rung decides.
    expect(keepUntil({ url: s(3_600_000), variants: [{ url: s(1_200_000) }] }, NOW)).toBe(NOW + 1_200_000 - STREAM_EXPIRY_MARGIN_MS);
  });
});

function store(): FileStore & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    root: '/mem',
    isSynced: false,
    readText: (p) => Promise.resolve(files.get(p) ?? null),
    writeText: (p, t) => (files.set(p, t), Promise.resolve()),
    readBase64: () => Promise.resolve(null),
    writeBase64: () => Promise.resolve(),
    exists: (p) => files.has(p),
    remove: (p) => void files.delete(p),
    move: (a, b) => (files.set(b, files.get(a) ?? ''), void files.delete(a)),
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** resolveVideo asks the site (/lookup → { url }) so each lookup is counted and its link chosen by the test. */
const SRC = (version = '1.0.0') => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  return { id: 's1', name: 's1', site: 'https://s1.test', version: '${version}',
    async latest() { return { items: [], hasNext: false }; },
    async search() { return { items: [], hasNext: false }; },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts() { return { items: [], hasNext: false }; },
    async post(pid) { await ctx.http.get('https://s1.test/post?id=' + pid); return { id: pid, title: pid, hasVideo: true, photos: [], videos: [{ ref: 'v-' + pid }] }; },
    async resolveVideo(ref) { const r = await ctx.http.get('https://s1.test/lookup?ref=' + ref); return { url: JSON.parse(r.text).url, type: 'mp4' }; },
  }; } };`;

function launch(local: ReturnType<typeof store>, site: { url: string; asked: number; posts?: number; hold?: Promise<void> | null }, clock: { t: number }, level: () => 'none' | 'light' | 'full' = () => 'full'): { svc: MediaService; results: ResultCache } {
  const lib = {
    createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
      createMediaAdapter(code, { ...deps, loadHtml: () => Promise.reject(new Error('unused')), wrapHtml: () => { throw new Error('unused'); }, aesCbcDecrypt: () => new Uint8Array() } as unknown as MediaHostDeps, label),
  };
  const results = new ResultCache({ now: () => clock.t, store: local });
  const svc = new MediaService({
    local,
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: async (url) => {
      if (url.startsWith('https://s1.test/lookup')) site.asked++;
      if (url.startsWith('https://s1.test/post')) site.posts = (site.posts ?? 0) + 1;
      if (site.hold) await site.hold;
      return { status: 200, url, text: JSON.stringify({ url: site.url }), headers: {} };
    },
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => clock.t,
    net: { results, level },
    limits: { callMs: 5000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, results };
}

describe('kept video addresses', () => {
  it('a reopened app starts on the kept link while it is good; never past its expiry; fresh lookups replace it', async () => {
    const local = store();
    const clock = { t: NOW };
    const exp = Math.floor((NOW + 2 * 3_600_000) / 1000);
    const site = { url: `https://cdn.s1.test/a.mp4?expires=${exp}`, asked: 0 };
    const a = launch(local, site, clock);
    await a.svc.add({ code: SRC() }, { silent: true });
    expect((await a.svc.video('s1', 'v-1', { kept: true })).url).toContain('a.mp4');
    expect(site.asked).toBe(1);
    // Reopened an hour later: the link is still good for an hour, the site is not asked.
    clock.t += 3_600_000;
    const b = launch(local, site, clock);
    expect((await b.svc.video('s1', 'v-1', { kept: true })).url).toContain('a.mp4');
    expect(site.asked).toBe(1);
    // A fresh lookup (downloads, the player's rescue) always asks, and replaces the kept link.
    site.url = `https://cdn.s1.test/b.mp4?expires=${exp + 7200}`;
    expect((await b.svc.video('s1', 'v-1')).url).toContain('b.mp4');
    expect(site.asked).toBe(2);
    expect((await b.svc.video('s1', 'v-1', { kept: true })).url).toContain('b.mp4');
    expect(site.asked).toBe(2);
    // Within a minute of its expiry the kept link is never handed out.
    clock.t = (exp + 7200) * 1000 - 30_000;
    site.url = 'https://cdn.s1.test/c.mp4';
    expect((await b.svc.video('s1', 'v-1', { kept: true })).url).toContain('c.mp4');
    expect(site.asked).toBe(3);
    // A link naming no expiry: 10 minutes.
    clock.t += STREAM_KEEP_UNKNOWN_MS - 1000;
    await b.svc.video('s1', 'v-1', { kept: true });
    expect(site.asked).toBe(3);
    clock.t += 2000;
    await b.svc.video('s1', 'v-1', { kept: true });
    expect(site.asked).toBe(4);
  });

  it('keyed by adapter version; Storage › Clear empties it; a removed source never answers', async () => {
    const local = store();
    const clock = { t: NOW };
    const site = { url: 'https://cdn.s1.test/a.mp4', asked: 0 };
    const a = launch(local, site, clock);
    await a.svc.add({ code: SRC() }, { silent: true });
    await a.svc.video('s1', 'v-1', { kept: true });
    await a.svc.add({ code: SRC('1.0.1') }, { silent: true });
    await a.svc.video('s1', 'v-1', { kept: true });
    expect(site.asked).toBe(2);
    await a.results.flush();
    expect([...local.files.keys()].some((k) => k.startsWith('net/results/'))).toBe(true);
    a.results.clear();
    expect(a.results.diskBytes()).toBe(0);
    await a.svc.video('s1', 'v-1', { kept: true });
    expect(site.asked).toBe(3);
    await a.svc.remove('s1');
    await expect(a.svc.video('s1', 'v-1', { kept: true })).rejects.toThrow();
  });

  it('warm-up (ERO Home): the feed’s first reel is looked up in the background, Play then asks the site nothing; a tap during it joins it; off in Low Data / Low Power', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: { url: string; asked: number; posts?: number; hold?: Promise<void> | null } = { url: 'https://cdn.s1.test/a.mp4', asked: 0 };
    const a = launch(local, site, clock);
    await a.svc.add({ code: SRC() }, { silent: true });
    expect(await a.svc.warmVideo('s1', 'p1')).toEqual({ warmed: true });
    expect([site.posts, site.asked]).toEqual([1, 1]);
    // What the feed does on Play: the post page (peek) and the kept address. Nothing goes to the site.
    const d = await a.svc.post('s1', 'p1', true);
    expect((await a.svc.video('s1', d.videos[0]?.ref ?? '', { kept: true })).url).toContain('a.mp4');
    expect([site.posts, site.asked]).toEqual([1, 1]);
    // A tap while the warm-up still waits on the site joins its lookup (one request, not two).
    let release!: () => void;
    site.hold = new Promise<void>((r) => (release = r));
    const warm = a.svc.warmVideo('s1', 'p2');
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
    const tap = a.svc.post('s1', 'p2', true).then((x) => a.svc.video('s1', x.videos[0]?.ref ?? '', { kept: true }));
    release();
    site.hold = null;
    await Promise.all([warm, tap]);
    expect([site.posts, site.asked]).toEqual([2, 2]);
    // Low Data / Low Power Mode: no warm-up at all.
    const off = launch(store(), site, clock, () => 'none');
    await off.svc.add({ code: SRC() }, { silent: true });
    expect(await off.svc.warmVideo('s1', 'p3')).toEqual({ warmed: false });
    expect([site.posts, site.asked]).toEqual([2, 2]);
  });
});

describe('kept anime episode streams (anime/service.ts streams { kept })', () => {
  const NOW_A = NOW;
  function animeSetup(link: { url: () => string; asked: number }, clock: { t: number }, local = store(), version = '1.0.0') {
    const results = new ResultCache({ now: () => clock.t, store: local });
    const src = {
      info: { id: 'a1', name: 'a1', site: 'https://a1.test', version, lang: 'en' },
      sources: (_key: string, n: number) => {
        link.asked++;
        return Promise.resolve({ number: n, variants: [{ audio: 'sub', subs: 'hard', provider: 'P', servers: [{ name: 'A', streams: [{ url: link.url(), type: 'hls' }] }], subtitles: [] }], skips: [] });
      },
    } as unknown as AnimeSource;
    const svc = new AnimeService({
      local,
      synced: store(),
      build: () => src,
      get: () => Promise.reject(new Error('offline')),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => clock.t,
      net: { results },
    });
    return { svc, results, local };
  }

  it('kept until a minute before the link’s expiry; a link with no stated lifetime is never kept; Clear and a new adapter version ask again', async () => {
    const clock = { t: NOW_A };
    const exp = Math.floor((NOW_A + 3_600_000) / 1000);
    let url = `https://cdn.a1.test/1.m3u8?expires=${exp}`;
    const link = { url: () => url, asked: 0 };
    const a = animeSetup(link, clock);
    await a.svc.add({ code: '// a1' }, { silent: true });
    const ask = (kept = true) => a.svc.streams({ sourceId: 'a1', key: 'show', episode: 1, kept });
    await ask();
    await ask();
    expect(link.asked).toBe(1);
    // Downloads ask fresh.
    await ask(false);
    expect(link.asked).toBe(2);
    // A minute before expiry: asked again.
    clock.t = exp * 1000 - 30_000;
    url = 'https://cdn.a1.test/1.m3u8';
    await ask();
    expect(link.asked).toBe(3);
    // No stated lifetime: every play asks.
    await ask();
    expect(link.asked).toBe(4);
    expect(animeKeepUntil({ number: 1, variants: [], skips: [] }, clock.t)).toBe(0);
    // Clear (Settings › Storage) and a new adapter version.
    url = `https://cdn.a1.test/1.m3u8?expires=${exp + 7200}`;
    await ask();
    await ask();
    expect(link.asked).toBe(5);
    a.results.clear();
    await ask();
    expect(link.asked).toBe(6);
    const b = animeSetup(link, clock, a.local, '1.0.1');
    await b.svc.add({ code: '// a1' }, { silent: true });
    await b.svc.streams({ sourceId: 'a1', key: 'show', episode: 1, kept: true });
    expect(link.asked).toBe(7);
  });
});
