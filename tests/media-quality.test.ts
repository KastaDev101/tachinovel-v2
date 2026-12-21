/**
 * Highest quality + an honest resolution badge (owner 2026-12-12: "sometimes this 1440p doesn't actually feel like
 * 1440p"). Covers:
 *   - which HLS version the players start on (variants.ts topRung): most pixels first, never VP8/VP9, AV1 only where
 *     the phone decodes it, never a version whose sound is a separate rendition (it would play silent alone);
 *   - the "1440p in name only" check (detailCheck): normal files from real ladders are never flagged, an upscaled
 *     low-bitrate file is;
 *   - the proven size replacing the site's claim (truth.ts + media.measured) on lists, Search, Saved, Recent,
 *     Downloads, the quality sort and the quality filter; media.video reading the stream's versions (time-limited).
 * Local fixtures only (tests/fixtures/media/hls/variants/ladder4, mixed-ladder, fmp4-master); every site is *.test.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { MediaService, type MediaServiceDeps } from '../src/core/media/service.ts';
import { cleanTruth, fileBitrate, mergeTruth, truthOf } from '../src/core/media/truth.ts';
import { codecName, DETAIL_FLOOR, detailCheck } from '../src/core/media/detail.ts';
import { parseMultivariant, playableCodecs, topRung } from '../src/core/media/variants.ts';
import { qualityBadge } from '../src/ui/media/media-filters.ts';

const FIX = path.resolve(import.meta.dirname, 'fixtures', 'media', 'hls');
const LADDER4 = readFileSync(path.join(FIX, 'variants', 'ladder4', 'master.m3u8'), 'utf8');
const MIXED = readFileSync(path.join(FIX, 'mixed-ladder.m3u8'), 'utf8');
const SEP = readFileSync(path.join(FIX, 'fmp4-master.m3u8'), 'utf8');
const UPSCALED = path.join(FIX, 'variants', 'upscaled-1440.mp4');

describe('HLS versions: which one the players start on', () => {
  it('reads every rung of the 4-rung ladder, absolute, with size, bitrates, fps and codecs', () => {
    const r = parseMultivariant(LADDER4, 'https://cdn.test/v/master.m3u8?t=1', URL);
    expect(r?.map((x) => `${x.width}x${x.height}`)).toEqual(['640x360', '1280x720', '1920x1080', '2560x1440']);
    expect(r?.[3]).toMatchObject({ url: 'https://cdn.test/v/r1440/index.m3u8', bandwidth: 12_000_000, avgBandwidth: 9_600_000, fps: 30, codecs: 'avc1.640032,mp4a.40.2' });
    expect(r?.some((x) => x.separateAudio)).toBe(false);
    expect(parseMultivariant('#EXTM3U\n#EXTINF:4,\na.ts\n', 'https://cdn.test/a.m3u8', URL)).toBeNull();
  });
  it('picks the most pixels even when listed last (sites list the lowest first)', () => {
    const r = parseMultivariant(LADDER4, 'https://cdn.test/v/master.m3u8', URL) ?? [];
    expect(topRung(r)?.height).toBe(1440);
    expect(topRung([...r].reverse())?.height).toBe(1440);
  });
  it('never VP9; AV1 only when the phone can decode it', () => {
    const r = parseMultivariant(MIXED, 'https://cdn.test/m/master.m3u8', URL) ?? [];
    expect(topRung(r, () => false)).toMatchObject({ width: 1920, height: 1080, codecs: 'avc1.640028,mp4a.40.2' });
    expect(topRung(r, (c) => c.startsWith('av01'))).toMatchObject({ width: 2560, codecs: 'av01.0.12m.08,mp4a.40.2' });
    expect(playableCodecs('vp09.00.50.08')).toBe(false);
    expect(playableCodecs('hvc1.2.4.l153.b0')).toBe(true);
    expect(playableCodecs(undefined)).toBe(true);
  });
  it('marks a rung whose sound is a separate rendition (it plays silent alone)', () => {
    const r = parseMultivariant(SEP, 'https://cdn.test/s/master.m3u8', URL) ?? [];
    expect(r[0]?.separateAudio).toBe(true);
  });
  it('ties: higher frame rate, then higher peak, then higher average', () => {
    const a = { url: 'https://a.test/a', width: 1920, height: 1080, bandwidth: 5e6, fps: 30 };
    const b = { url: 'https://a.test/b', width: 1920, height: 1080, bandwidth: 4e6, fps: 60 };
    const c = { url: 'https://a.test/c', width: 1920, height: 1080, bandwidth: 6e6, fps: 30 };
    expect(topRung([a, b, c])?.url).toBe('https://a.test/b');
    expect(topRung([a, c])?.url).toBe('https://a.test/c');
  });
  it('names codecs', () => {
    expect(codecName('hvc1.1.6.L150.90')).toBe('HEVC');
    expect(codecName('avc1.640028,mp4a.40.2')).toBe('H.264');
    expect(codecName('av01.0.08M.08')).toBe('AV1');
    expect(codecName(undefined)).toBeUndefined();
  });
});

describe('"1440p in name only": bits per pixel', () => {
  // Real ladders (Apple's HLS authoring spec, YouTube's H.264 targets) and common site encodes: never flagged.
  const normal: [string, { width: number; height: number; bitrate: number; fps?: number; codecs?: string }][] = [
    ['Apple 1080p30 H.264 7.8 Mb/s', { width: 1920, height: 1080, bitrate: 7.8e6, fps: 30, codecs: 'avc1.640028' }],
    ['YouTube-like 1080p30 H.264 3.5 Mb/s', { width: 1920, height: 1080, bitrate: 3.5e6, fps: 30, codecs: 'avc1.640028' }],
    ['Apple 2160p30 HEVC 11.6 Mb/s', { width: 3840, height: 2160, bitrate: 11.6e6, fps: 30, codecs: 'hvc1.2.4.L153.b0' }],
    ['1440p30 HEVC 6 Mb/s', { width: 2560, height: 1440, bitrate: 6e6, fps: 30, codecs: 'hvc1.1.6.L150.90' }],
    ['vertical 1080x1920 H.264 4 Mb/s', { width: 1080, height: 1920, bitrate: 4e6, fps: 30, codecs: 'avc1.640028' }],
    ['Apple bottom rung 416x234 145 kb/s', { width: 416, height: 234, bitrate: 145e3, fps: 30, codecs: 'avc1.42e00a' }],
    ['1080p, unknown codec and fps, 2.5 Mb/s', { width: 1920, height: 1080, bitrate: 2.5e6 }],
    ['ladder4 top as declared', { width: 2560, height: 1440, bitrate: 9.6e6, fps: 30, codecs: 'avc1.640032' }],
  ];
  for (const [name, v] of normal)
    it(`not flagged: ${name}`, () => {
      const c = detailCheck(v);
      expect(c?.low).toBe(false);
      expect(qualityBadge(Math.min(v.width, v.height), undefined)).not.toMatch(/^~/);
    });
  it('flags the upscaled fixture (640x360 blown up to 2560x1440 at 165 kb/s) as ~360p', () => {
    const size = readFileSync(UPSCALED).length;
    const c = detailCheck({ width: 2560, height: 1440, bitrate: (size * 8) / 2 });
    expect(c?.low).toBe(true);
    expect(c?.detailSide).toBeLessThan(400);
    expect(qualityBadge(1440, c?.detailSide)).toBe('~360p');
  });
  it('flags a 1440p H.264 file carrying a 720p bitrate, not a soft-but-real 1080p', () => {
    expect(detailCheck({ width: 2560, height: 1440, bitrate: 2e6, fps: 30, codecs: 'avc1.640032' })?.low).toBe(true);
    expect(detailCheck({ width: 1920, height: 1080, bitrate: 2.2e6, fps: 24, codecs: 'avc1.640028' })?.low).toBe(false);
  });
  it('floors are the documented ones', () => {
    expect(DETAIL_FLOOR).toEqual({ h264: 0.05, efficient: 0.03 });
  });
});

describe('truth rules', () => {
  const play = truthOf({ width: 640, height: 360, how: 'play', index: 0 });
  const stream = truthOf({ width: 2560, height: 1440, how: 'stream', index: 0 });
  it('a decoded size beats the stream claim; the stream never overrides a decode', () => {
    expect(mergeTruth(stream ?? undefined, play as NonNullable<typeof play>, 0)?.h).toBe(360);
    expect(mergeTruth(play ?? undefined, stream as NonNullable<typeof stream>, 0)).toBeUndefined();
  });
  it("a post's later video only raises it", () => {
    const big = truthOf({ width: 1920, height: 1080, how: 'play', index: 2 });
    expect(mergeTruth(play ?? undefined, big as NonNullable<typeof big>, 2)?.h).toBe(1080);
    expect(mergeTruth(big ?? undefined, play as NonNullable<typeof play>, 2)).toBeUndefined();
  });
  it('drops junk', () => {
    expect(cleanTruth({ h: 5, how: 'play' })).toBeNull();
    expect(cleanTruth({ h: 1080, how: 'guess' })).toBeNull();
    expect(truthOf({ width: 0, height: 1080, how: 'play', index: 0 })).toBeNull();
  });
  it("reads a file's bitrate from one 2-byte range", async () => {
    let asked = '';
    const br = await fileBitrate('https://f.test/v.mp4', { Referer: 'https://f.test/' }, 10, (_u, h) => {
      asked = h.Range ?? '';
      return Promise.resolve({ status: 206, headers: { 'Content-Range': 'bytes 0-1/12500000' } });
    });
    expect(asked).toBe('bytes=0-1');
    expect(br).toBe(10_000_000);
    expect(await fileBitrate('https://f.test/v.mp4', {}, 10, () => Promise.resolve({ status: 200, headers: {} }))).toBeUndefined();
  });
});

// ------------------------------------------------------------------------------------------- the core, end to end

function store(): FileStore {
  const files = new Map<string, string>();
  return {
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
    remove: (p) => void files.delete(p),
    move: (from, to) => {
      files.set(to, files.get(from) ?? '');
      files.delete(from);
    },
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`)).map((k) => k.slice(dir.length + 1)),
    size: (p) => files.get(p)?.length ?? 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

function timer(): NonNullable<MediaServiceDeps['timer']> {
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  let next = 1;
  return {
    set(ms, cb) {
      const id = next++;
      handles.set(id, setTimeout(() => (handles.delete(id), cb()), ms));
      return id;
    },
    clear(id) {
      clearTimeout(handles.get(id));
      handles.delete(id);
    },
  };
}

/** Posts a, b, c claim 1440p, 1080p, 720p; a's stream is the ladder, b's an MP4, slow's master answers late. */
const ADAPTER = `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const posts = [{ id: 'a', title: 'A', hasVideo: true, height: 1440 }, { id: 'b', title: 'B', hasVideo: true, height: 1080 }, { id: 'c', title: 'C', hasVideo: true, height: 720 }];
  return { id: 'q', name: 'Q', site: 'https://q.test', version: '1.0.0', kinds: ['person'], filters: { sorts: ['newest'] },
    async latest() { return { items: posts, hasNext: false }; },
    async search() { return { items: posts, hasNext: false }; },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts() { return { items: posts, hasNext: false }; },
    async post(id) { return { ...posts.find((p) => p.id === id), photos: [], videos: [{ ref: id }], groups: [] }; },
    async resolveVideo(ref) {
      if (ref === 'a') return { url: 'https://cdn.q.test/a/master.m3u8', type: 'hls' };
      if (ref === 'slow') return { url: 'https://cdn.q.test/slow/master.m3u8', type: 'hls' };
      return { url: 'https://cdn.q.test/' + ref + '.mp4', type: 'mp4' };
    },
  }; } };`;

function setup(): { svc: MediaService; asked: string[] } {
  const asked: string[] = [];
  const lib = {
    createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
      createMediaAdapter(code, { ...deps, loadHtml: () => Promise.reject(new Error('unused')), wrapHtml: () => Promise.reject(new Error('unused')), aesCbcDecrypt: () => new Uint8Array() } as unknown as MediaHostDeps, label),
  };
  const svc = new MediaService({
    local: store(),
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: async (url) => {
      asked.push(url);
      if (url === 'https://cdn.q.test/a/master.m3u8') return { status: 200, url, text: LADDER4, headers: {} };
      if (url === 'https://cdn.q.test/slow/master.m3u8') {
        await new Promise((r) => setTimeout(r, 4000));
        return { status: 200, url, text: LADDER4, headers: {} };
      }
      return { status: 404, url, text: '', headers: {} };
    },
    getBytes: (url, h): Promise<{ status: number; headers: Record<string, string>; base64: string }> => {
      asked.push(`${url} ${h.Range ?? ''}`);
      // b.mp4: 2 MB over 10 s = 1.6 Mb/s.
      const headers: Record<string, string> = url.endsWith('/b.mp4') ? { 'content-range': 'bytes 0-1/2000000' } : {};
      return Promise.resolve({ status: url.endsWith('/b.mp4') ? 206 : 404, headers, base64: url.endsWith('/b.mp4') ? 'AAA=' : '' });
    },
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.now(),
    timer: timer(),
    limits: { callMs: 6000, lookupMs: 500, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, asked };
}

const heightsOf = (items: { id: string; height?: number; soft?: number }[]): Record<string, string> => Object.fromEntries(items.map((x) => [x.id, `${x.height ?? '-'}${x.soft !== undefined ? `~${x.soft}` : ''}`]));

describe('media.video + media.measured (core)', () => {
  it('media.video reads an HLS stream’s versions; an MP4 gets none', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const s = await svc.video('q', 'a');
    expect(s.url).toBe('https://cdn.q.test/a/master.m3u8');
    expect(s.variants?.map((x) => x.height)).toEqual([360, 720, 1080, 1440]);
    expect(topRung(s.variants ?? [])?.url).toBe('https://cdn.q.test/a/r1440/index.m3u8');
    expect((await svc.video('q', 'b')).variants).toBeUndefined();
  });
  it('a slow master read is given up after 2.5 s (the player then picks as before)', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const t0 = Date.now();
    const s = await svc.video('q', 'slow');
    expect(Date.now() - t0).toBeLessThan(3800);
    expect(s.variants).toBeUndefined();
  }, 10_000);
  it('a decoded size replaces the claim on lists, Saved, Recent, Downloads, the sort and the filter', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const before = await svc.latest('q', 1, 'all');
    expect(heightsOf(before.items)).toEqual({ a: '1440', b: '1080', c: '720' });
    await svc.save('q', before.items[0], true);
    await svc.post('q', 'a');
    await svc.downloadAdd('q', before.items[0], 'q_a', [{ name: 'v.mp4', kind: 'video', bytes: 1 }]);
    // Post a's site says 1440p; its player decoded 640x360.
    const r = await svc.measured('q', 'a', { how: 'play', width: 640, height: 360, index: 0 });
    expect(r).toMatchObject({ height: 360, changed: true });
    expect(heightsOf((await svc.latest('q', 1, 'all')).items)).toEqual({ a: '360', b: '1080', c: '720' });
    expect((await svc.saved())[0]?.post.height).toBe(360);
    expect((await svc.history())[0]?.post.height).toBe(360);
    expect((await svc.downloads())[0]?.post.height).toBe(360);
    expect((await svc.post('q', 'a')).height).toBe(360);
    const sorted = await svc.latest('q', 1, 'all', { sort: 'quality' });
    expect(sorted.items.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    expect((await svc.latest('q', 1, 'all', { minHeight: 720 })).items.map((x) => x.id)).toEqual(['b', 'c']);
    // The stream's declared size never undoes a decode.
    expect((await svc.measured('q', 'a', { how: 'stream', width: 2560, height: 1440 })).height).toBe(360);
  });
  it('a 1440p whose bitrate fills only ~360p shows "~360p" and sorts as it looks', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const size = readFileSync(UPSCALED).length;
    const r = await svc.measured('q', 'a', { how: 'play', width: 2560, height: 1440, bitrate: (size * 8) / 2 });
    expect(r.height).toBe(1440);
    expect(r.soft).toBeLessThan(400);
    const items = (await svc.latest('q', 1, 'all', { sort: 'quality' })).items;
    expect(items.map((x) => x.id)).toEqual(['b', 'c', 'a']);
    const a = items.find((x) => x.id === 'a');
    expect(qualityBadge(a?.height, a?.soft)).toBe('~360p');
    expect((await svc.latest('q', 1, 'all', { minHeight: 1080 })).items.map((x) => x.id)).toEqual(['b']);
  });
  it('an MP4 played in the page: its bitrate is read once from its size (one 2-byte range)', async () => {
    const { svc, asked } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    // b.mp4 claims 1080p, decodes 1920x1080, 2 MB over 10 s = 1.6 Mb/s: real, a bit soft, not flagged.
    const r = await svc.measured('q', 'b', { how: 'play', width: 1920, height: 1080, probe: { url: 'https://cdn.q.test/b.mp4' }, duration: 10 });
    expect(r).toMatchObject({ height: 1080 });
    expect(asked.filter((x) => x.includes('b.mp4 bytes=0-1'))).toHaveLength(1);
    await svc.measured('q', 'b', { how: 'play', width: 1920, height: 1080, probe: { url: 'https://cdn.q.test/b.mp4' }, duration: 10 });
    expect(asked.filter((x) => x.includes('b.mp4 bytes=0-1'))).toHaveLength(1);
  });
  it('a saved file’s measured size becomes the post’s truth', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const post = (await svc.latest('q', 1, 'all')).items[2];
    await svc.downloadAdd('q', post, 'q_c', [{ name: 'v.mp4', kind: 'video', bytes: 1 }]);
    await svc.downloadUpdate('q_c', 'v.mp4', { width: 1920, height: 1080, fps: 30 });
    expect(heightsOf((await svc.latest('q', 1, 'all')).items).c).toBe('1080');
  });
  it('a 60 fps copy made on the phone keeps its mark and never becomes the post’s truth; prefs keep Save Videos at 60 fps', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const post = (await svc.latest('q', 1, 'all')).items[2];
    await svc.downloadAdd('q', post, 'q_c', [{ name: 'v.mp4', kind: 'video', bytes: 1 }]);
    await svc.downloadUpdate('q_c', 'v.mp4', { width: 640, height: 360, fps: 60, bytes: 9, made60: true });
    expect((await svc.downloads()).find((x) => x.id === 'q_c')?.files[0]).toMatchObject({ fps: 60, made60: true, bytes: 9 });
    expect(heightsOf((await svc.latest('q', 1, 'all')).items).c).toBe('720'); // the site's claim stands
    // The site's own 60 fps copy downloaded again: the mark goes, and its facts are the post's.
    await svc.downloadUpdate('q_c', 'v.mp4', { width: 1280, height: 720, fps: 60, made60: false });
    expect((await svc.downloads()).find((x) => x.id === 'q_c')?.files[0]?.made60).toBeUndefined();
    expect((await svc.prefs()).saveAt60).toBe(true);
    expect((await svc.setPrefs({ saveAt60: false })).saveAt60).toBe(false);
    expect((await svc.prefs()).saveAt60).toBe(false);
  });
  it('rejects junk reports', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    await expect(svc.measured('q', 'a', { how: 'guess', width: 1, height: 1 })).rejects.toThrow();
    await expect(svc.measured('q', 'a', { how: 'play', width: 0, height: 1080 })).rejects.toThrow();
  });
});

describe('a download is also in Saved (owner, 2026-12-20)', () => {
  it('downloadAdd saves the post once; an unsave stays; a later download of it saves it again', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const items = (await svc.latest('q', 1, 'all')).items;
    await svc.downloadAdd('q', items[1], 'q_b', [{ name: 'v.mp4', kind: 'video', bytes: 1 }]);
    expect((await svc.savedKeys()).keys).toEqual(['q|b']);
    // already saved: a second download keeps its place, no duplicate
    await svc.save('q', items[0], true);
    await svc.downloadAdd('q', items[1], 'q_b', [{ name: 'v.mp4', kind: 'video', bytes: 1 }]);
    expect((await svc.savedKeys()).keys).toEqual(['q|a', 'q|b']);
    // unsaved by hand: stays out (the one-time copy of old downloads never brings it back)
    await svc.save('q', items[1], false);
    expect((await svc.savedKeys()).keys).toEqual(['q|a']);
    expect(await svc.savedHas(['q|b'])).toEqual([]);
  });

  it('downloads made before this change are copied into Saved once, by download time', async () => {
    const { svc } = setup();
    await svc.add({ code: ADAPTER }, { silent: true });
    const items = (await svc.latest('q', 1, 'all')).items;
    // Old install: downloads recorded without Saved (written straight into the state, as builds before this did).
    const st = await (svc as unknown as { loadState(): Promise<{ downloads?: unknown[]; saved?: unknown[] }> }).loadState();
    st.downloads = [
      { sourceId: 'q', post: { id: 'c', title: 'c', hasVideo: true }, at: 3000, id: 'q_c', files: [{ name: 'v.mp4', kind: 'video', bytes: 1 }] },
      { sourceId: 'q', post: { id: 'b', title: 'b', hasVideo: true }, at: 1000, id: 'q_b', files: [{ name: 'v.mp4', kind: 'video', bytes: 1 }] },
    ];
    st.saved = [{ sourceId: 'q', post: { id: items[0]!.id, title: 'a', hasVideo: true }, at: 2000 }];
    expect((await svc.savedKeys()).keys).toEqual(['q|c', 'q|a', 'q|b']);
    // once: unsaving one afterwards sticks
    await svc.save('q', items[2], false);
    expect((await svc.savedKeys()).keys).toEqual(['q|a', 'q|b']);
  });
});

