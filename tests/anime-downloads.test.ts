/**
 * Anime downloads in the core (src/core/anime/downloads.ts): the queue and its states, the stream / audio / quality
 * picked for the native downloader, the subtitle and skip times saved for offline playback, retries, pause / resume,
 * remove, and the saved copy the player opens first. Fake streams and subtitles, memory stores, a fake clock.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeCue, AnimeSettings, AnimeSources } from '../src/core/anime/contract.ts';
import { AnimeDownloads, isDownloadId, MAX_TRIES } from '../src/core/anime/downloads.ts';
import { DEFAULT_SETTINGS } from '../src/core/anime/service.ts';

function store(): FileStore & { files: Map<string, string> } {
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
    remove: (p) => void files.delete(p),
    move: () => undefined,
    list: () => [],
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

const SUB = 'https://cdn.anime.test/sub/en.vtt';
const CUE: AnimeCue = { start: 1, end: 2, text: 'Hi', line: 'bottom', align: 'center' };
const SIGNS = 'https://cdn.anime.test/sub/en-signs.vtt';

function sources(episode: number): AnimeSources {
  return {
    number: episode,
    variants: [
      { audio: 'sub', subs: 'hard', provider: 'Hard', servers: [{ name: 'H', streams: [{ url: 'https://cdn.anime.test/hard.m3u8', type: 'hls' }] }], subtitles: [] },
      {
        audio: 'sub',
        subs: 'soft',
        provider: 'Main',
        servers: [{ name: 'A', streams: [{ url: 'https://cdn.anime.test/sub.m3u8', type: 'hls', headers: { Referer: 'https://anime.test/' } }] }],
        subtitles: [
          { url: 'https://cdn.anime.test/sub/es.vtt', label: 'Español', lang: 'es', format: 'vtt' },
          { url: SUB, label: 'English', lang: 'en', format: 'vtt' },
        ],
      },
      { audio: 'dub', subs: 'soft', provider: 'Main', servers: [{ name: 'A', streams: [{ url: 'https://cdn.anime.test/dub.m3u8', type: 'hls' }] }], subtitles: [{ url: SIGNS, label: 'English (signs)', lang: 'en', format: 'vtt', forced: true }] },
    ],
    skips: [
      { kind: 'outro', start: 1300, end: 1390 },
      { kind: 'intro', start: 60, end: 150 },
    ],
    skipsFrom: 'site',
  };
}

function setup(opts: { settings?: Partial<AnimeSettings>; streams?: (ep: number) => Promise<AnimeSources>; subtitle?: () => Promise<{ cues: AnimeCue[] }> } = {}) {
  const local = store();
  const clock = { now: 1_000_000 };
  const calls: string[] = [];
  const settings: AnimeSettings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const dl = new AnimeDownloads({
    local,
    now: () => clock.now,
    log: () => undefined,
    settings: () => Promise.resolve(settings),
    prefsGet: (_s, key) => Promise.resolve(key === 'dubbed' ? { audio: 'dub' } : {}),
    streams: (a) => {
      calls.push(`streams:${a.episode}`);
      return opts.streams ? opts.streams(a.episode) : Promise.resolve(sources(a.episode));
    },
    subtitle: (_s, url) => {
      calls.push(`subtitle:${url}`);
      return opts.subtitle ? opts.subtitle() : Promise.resolve({ cues: [CUE] });
    },
  });
  return { dl, local, clock, calls };
}

const ADD = { sourceId: 'site', key: 'show', name: 'Show', cover: 'https://img.anime.test/c.jpg', mal: 99, episodes: [{ number: 1, title: 'One', duration: 1420 }, { number: 2 }, { number: 3 }] };

describe('anime downloads: the queue', () => {
  it('queues episodes once, in order, with folder-safe ids, the show audio and the download quality', async () => {
    const { dl } = setup({ settings: { downloadQuality: '720' } });
    const r = await dl.add(ADD);
    expect(r.added).toBe(3);
    expect(r.items.every((x) => isDownloadId(x.id) && x.status === 'queued' && x.audio === 'sub' && x.quality === '720')).toBe(true);
    expect(new Set(r.items.map((x) => x.id)).size).toBe(3);
    expect((await dl.add(ADD)).added).toBe(0); // already queued
    const dub = await dl.add({ ...ADD, key: 'dubbed', episodes: [{ number: 1 }] });
    expect(dub.items[0]?.audio).toBe('dub'); // the show's remembered audio
    const list = await dl.list();
    expect(list.items).toHaveLength(4);
    expect(list.wifiOnly).toBe(true);
    await expect(dl.add({ sourceId: 'site', key: 'show', episodes: [] })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('a quality picked at download time wins over the setting; an unknown one falls back to it', async () => {
    const { dl } = setup({ settings: { downloadQuality: '720' } });
    const picked = await dl.add({ ...ADD, episodes: [{ number: 1 }], quality: '480' });
    expect(picked.items[0]?.quality).toBe('480');
    const odd = await dl.add({ ...ADD, episodes: [{ number: 2 }], quality: '4k' as never });
    expect(odd.items.find((x) => x.episode === 2)?.quality).toBe('720');
  });

  it('start: the oldest queued one, its stream picked like the player (soft subs, wanted audio), subtitle + skips saved', async () => {
    const { dl, local, calls } = setup({ settings: { downloadQuality: '1080' } });
    await dl.add(ADD);
    const s = await dl.start();
    expect(s?.item.episode).toBe(1);
    expect(s?.item.status).toBe('running');
    expect(s?.plan).toEqual({ id: s?.item.id, url: 'https://cdn.anime.test/sub.m3u8', headers: { Referer: 'https://anime.test/' }, audio: 'sub', maxHeight: 1080, title: 'Show · E1' });
    expect(calls).toEqual(['streams:1', `subtitle:${SUB}`]); // English, the subtitle language setting
    expect(s?.item.sub).toEqual({ label: 'English', lang: 'en' });
    expect(s?.item.skips).toEqual([
      { kind: 'intro', start: 60, end: 150 },
      { kind: 'outro', start: 1300, end: 1390 },
    ]);
    expect(JSON.parse(local.files.get(`anime/downloads/${s?.item.id}.json`) ?? '{}')).toEqual({ schemaVersion: 1, cues: [CUE] });
    // One at a time is the page's rule; the core hands out the next queued one when asked.
    expect((await dl.start())?.item.episode).toBe(2);
  });

  it('a dub keeps its signs-only track; auto quality has no cap', async () => {
    const { dl, calls } = setup({ settings: { downloadQuality: 'auto' } });
    await dl.add({ ...ADD, key: 'dubbed', episodes: [{ number: 5 }] });
    const s = await dl.start();
    expect(s?.plan).toMatchObject({ url: 'https://cdn.anime.test/dub.m3u8', audio: 'dub', maxHeight: null });
    expect(calls).toContain(`subtitle:${SIGNS}`);
    expect(s?.item.sub).toEqual({ label: 'English (signs)', lang: 'en', forced: true });
  });

  it('saves without subtitles when the subtitle file fails; refuses mp4-only and rewrite-only streams', async () => {
    const a = setup({ subtitle: () => Promise.reject(new Error('boom')) });
    await a.dl.add(ADD);
    const s = await a.dl.start();
    expect(s?.plan.url).toBe('https://cdn.anime.test/sub.m3u8');
    expect(s?.item.sub).toBeUndefined();

    const b = setup({ streams: (ep) => Promise.resolve({ number: ep, variants: [{ audio: 'sub', subs: 'hard', provider: 'X', servers: [{ name: 'X', streams: [{ url: 'https://cdn.anime.test/a.mp4', type: 'mp4' }] }], subtitles: [] }], skips: [] }) });
    await b.dl.add({ ...ADD, episodes: [{ number: 1 }] });
    await expect(b.dl.start()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect((await b.dl.list()).items[0]).toMatchObject({ status: 'failed', tries: 1 });
  });

  it('a network failure goes back in the queue (with a pause), at most 3 tries; other failures stop', async () => {
    const { dl, clock } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    for (let i = 1; i <= MAX_TRIES; i++) {
      const s = await dl.start();
      expect(s).not.toBeNull();
      const item = await dl.finish({ id: s?.item.id, ok: false, error: 'No connection', code: 'NETWORK' });
      if (i < MAX_TRIES) {
        expect(item).toMatchObject({ status: 'queued', tries: i, error: 'No connection' });
        expect(await dl.start()).toBeNull(); // waiting out the pause
        clock.now += 60_000 * i;
      } else expect(item).toMatchObject({ status: 'failed', tries: MAX_TRIES });
    }
    await dl.add({ ...ADD, episodes: [{ number: 2 }] });
    const s = await dl.start();
    expect(await dl.finish({ id: s?.item.id, ok: false, error: 'Protected', code: 'UNSUPPORTED' })).toMatchObject({ status: 'failed', tries: 1 });
  });

  it('finish ok: saved with its file and size; progress is kept between saves', async () => {
    const { dl, local, clock } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    const s = await dl.start();
    const id = s?.item.id as string;
    await dl.progress(id, 0.5, 1000);
    expect((await dl.list()).items[0]).toMatchObject({ progress: 0.5, bytes: 1000 });
    await expect(dl.finish({ id, ok: true, file: 'https://evil' })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    clock.now += 5;
    const done = await dl.finish({ id, ok: true, file: 'file:///x/AnimeDownloads/a/episode.movpkg', bytes: 123_456 });
    expect(done).toMatchObject({ status: 'done', progress: 1, bytes: 123_456, file: 'file:///x/AnimeDownloads/a/episode.movpkg', doneAt: clock.now });
    expect((await dl.list()).bytes).toBe(123_456);
    // Survives a restart (a new engine on the same store).
    const again = new AnimeDownloads({ ...setupDeps(local), now: () => clock.now });
    expect((await again.list()).items[0]?.status).toBe('done');
    expect(await dl.finish({ id: 'nope', ok: true, file: 'file:///a' })).toBeNull();
  });

  it('pause / resume / remove; a paused transfer that carried on comes back as running', async () => {
    const { dl, local } = setup();
    await dl.add(ADD);
    const s = await dl.start();
    const id = s?.item.id as string;
    const [, second, third] = (await dl.list()).items.sort((a, b) => a.episode - b.episode).map((x) => x.id);
    expect(await dl.pause([id, second, 'nope'])).toEqual({ changed: 2 });
    // A failure report for a paused one (the transfer was suspended) doesn't fail it.
    expect(await dl.finish({ id, ok: false, code: 'NETWORK' })).toMatchObject({ status: 'paused', tries: 0 });
    expect(await dl.resume([id, second], [id])).toEqual({ changed: 2 });
    const items = new Map((await dl.list()).items.map((x) => [x.id, x]));
    expect(items.get(id)?.status).toBe('running');
    expect(items.get(second as string)?.status).toBe('queued');
    expect(local.files.has(`anime/downloads/${id}.json`)).toBe(true);
    expect(await dl.remove([id, third])).toEqual({ removed: [id, third] });
    expect(local.files.has(`anime/downloads/${id}.json`)).toBe(false);
    expect((await dl.list()).items.map((x) => x.id)).toEqual([second]);
    // Removed while its stream was looked up: no plan.
    expect(await dl.remove(['nope'])).toEqual({ removed: [] });
  });

  it('a late failure report never undoes a saved episode or touches a queued one (audit M1)', async () => {
    const { dl } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }, { number: 2 }] });
    const s = await dl.start();
    const id = s?.item.id as string;
    await dl.finish({ id, ok: true, file: 'file:///x/AnimeDownloads/a/episode.movpkg', bytes: 100 });
    // A replaced or earlier transfer of the same episode reports after the real one succeeded.
    const late = await dl.finish({ id, ok: false, code: 'INTERRUPTED', error: 'late delegate error' });
    expect(late).toMatchObject({ status: 'done', file: 'file:///x/AnimeDownloads/a/episode.movpkg', tries: 0 });
    expect(late?.error).toBeUndefined();
    const queued = (await dl.list()).items.find((x) => x.episode === 2);
    expect(await dl.finish({ id: queued?.id, ok: false, code: 'UNKNOWN' })).toMatchObject({ status: 'queued', tries: 0 });
  });

  it('a full iPhone (NO_SPACE) waits for free space and tries again, without using up a try (audit L1)', async () => {
    const { dl, clock } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    for (let i = 0; i < MAX_TRIES + 2; i++) {
      const s = await dl.start();
      expect(s).not.toBeNull();
      const item = await dl.finish({ id: s?.item.id, ok: false, code: 'NO_SPACE', error: 'Waiting for free space on the iPhone.' });
      expect(item).toMatchObject({ status: 'queued', tries: 0, error: 'Waiting for free space on the iPhone' });
      expect(item?.retryAt).toBe(clock.now + 10 * 60_000);
      expect(await dl.start()).toBeNull(); // waits for space
      clock.now += 10 * 60_000;
    }
    // The old code nobody sent is gone; STORAGE (a save that failed for another reason) still stops.
    const s = await dl.start();
    expect(await dl.finish({ id: s?.item.id, ok: false, code: 'STORAGE' })).toMatchObject({ status: 'failed', tries: 1 });
  });

  it('a failed one asked for again starts over', async () => {
    const { dl } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    const s = await dl.start();
    await dl.finish({ id: s?.item.id, ok: false, code: 'UNSUPPORTED', error: 'x' });
    const again = await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    expect(again).toMatchObject({ added: 1, items: [{ status: 'queued', tries: 0 }] });
  });

  it('local: a saved episode with its subtitle cues and skip times, for the player to open first', async () => {
    const { dl } = setup();
    await dl.add({ ...ADD, episodes: [{ number: 1 }] });
    expect(await dl.local('site', 'show', 1)).toBeNull(); // queued, not saved
    const s = await dl.start();
    await dl.finish({ id: s?.item.id, ok: true, file: 'file:///x/AnimeDownloads/a/episode.movpkg', bytes: 1 });
    const l = await dl.local('site', 'show', 1);
    expect(l?.item).toMatchObject({ file: 'file:///x/AnimeDownloads/a/episode.movpkg', subs: 'soft', skipsFrom: 'site' });
    expect(l?.cues).toEqual([CUE]);
    expect(await dl.local('site', 'show', 2)).toBeNull();
  });
});

function setupDeps(local: FileStore) {
  return {
    local,
    now: () => 0,
    log: () => undefined,
    settings: () => Promise.resolve(DEFAULT_SETTINGS),
    prefsGet: () => Promise.resolve({}),
    streams: () => Promise.reject(new Error('offline')),
    subtitle: () => Promise.reject(new Error('offline')),
  };
}

describe('anime downloads: screen-off reports (deps.busy)', () => {
  it('active while episodes wait or download; idle when paused, saved or removed; a leftover queue reports at load', async () => {
    const local = store();
    const seen: boolean[] = [];
    const dl = new AnimeDownloads({ ...setupDeps(local), streams: (a) => Promise.resolve(sources(a.episode)), subtitle: () => Promise.resolve({ cues: [CUE] }), busy: (on) => void seen.push(on) });
    await dl.list();
    expect(seen).toEqual([]);
    const { items } = await dl.add({ ...ADD, episodes: [{ number: 1 }, { number: 2 }] });
    expect(seen).toEqual([true]);
    const [one, two] = items.map((x) => x.id);
    await dl.pause([one, two]);
    expect(seen).toEqual([true, false]);
    await dl.resume([one]);
    expect(seen).toEqual([true, false, true]);
    const s = await dl.start(one);
    expect(s?.item.id).toBe(one);
    await dl.finish({ id: one, ok: true, file: 'file:///x/AnimeDownloads/a/episode.movpkg', bytes: 100 });
    expect(seen).toEqual([true, false, true, false]); // episode 2 is still paused: nothing to do
    await dl.resume([two]);
    expect(seen.at(-1)).toBe(true);
    const later: boolean[] = [];
    const again = new AnimeDownloads({ ...setupDeps(local), busy: (on) => void later.push(on) });
    await again.list();
    expect(later).toEqual([true]);
    await dl.remove([two]);
    expect(seen.at(-1)).toBe(false);
  });
});
