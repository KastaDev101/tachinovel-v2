/**
 * Anime auto-download and delete after watched (src/core/anime/downloads.ts autoNew / sweep, the pure rules
 * autoDownloadPick / dueForDeletion, and the settings / per-show prefs that drive them in service.ts). Memory stores,
 * a fake clock, made-up shows; never a real site.
 */
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeDownload, AnimeLibraryEntry, AnimeSeriesPrefs, AnimeSeriesProgress, AnimeSettings, AnimeSources } from '../src/core/anime/contract.ts';
import { AnimeDownloads, autoDownloadPick, dueForDeletion, PLAYING_GRACE_MS, watchedForDelete } from '../src/core/anime/downloads.ts';
import { AnimeService, DEFAULT_SETTINGS } from '../src/core/anime/service.ts';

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

const HOUR = 3_600_000;

function sources(n: number): AnimeSources {
  return { number: n, variants: [{ audio: 'sub', subs: 'hard', provider: 'P', servers: [{ name: 'A', streams: [{ url: `https://cdn.anime.test/${n}.m3u8`, type: 'hls' }] }], subtitles: [] }], skips: [] };
}

function setup(
  opts: {
    settings?: Partial<AnimeSettings>;
    prefs?: Record<string, AnimeSeriesPrefs>;
    progress?: Record<string, AnimeSeriesProgress>;
    library?: Record<string, Pick<AnimeLibraryEntry, 'list' | 'name' | 'ids'>>;
  } = {},
) {
  const local = store();
  const clock = { now: 10_000_000 };
  const settings: AnimeSettings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const prefs = { ...opts.prefs };
  const progress = { ...opts.progress };
  const dl = new AnimeDownloads({
    local,
    now: () => clock.now,
    log: () => undefined,
    settings: () => Promise.resolve(settings),
    prefsGet: (_s, key) => Promise.resolve(prefs[key] ?? {}),
    streams: (a) => Promise.resolve(sources(a.episode)),
    subtitle: () => Promise.resolve({ cues: [] }),
    progressGet: (_s, key) => Promise.resolve(progress[key] ?? { episodes: {} }),
    libraryEntry: (_s, key) => Promise.resolve(opts.library?.[key] ?? null),
  });
  return { dl, local, clock, settings, prefs, progress };
}

const WATCHING = { list: 'watching' as const, name: 'Show', ids: { mal: 7 } };

function item(over: Partial<AnimeDownload>): AnimeDownload {
  return { id: `a${over.episode ?? 1}`, sourceId: 'site', key: 'show', name: 'Show', episode: 1, audio: 'sub', quality: '1080', status: 'done', progress: 1, bytes: 1, addedAt: 1, tries: 0, ...over };
}

describe('autoDownloadPick (the pure rule)', () => {
  it('new, unsaved, unwatched episodes newest first; never ones offered before', () => {
    const r = autoDownloadPick({ items: [item({ episode: 3 })], offered: [2, 3, 4, 5, 5], seen: 2, watched: new Set([4]), keep: 0 });
    expect(r.queue).toEqual([5]);
    expect(r.trim).toEqual([]);
  });

  it('keep N: at most N newest are queued, and older auto ones past N are trimmed (hand-saved ones never)', () => {
    const items = [item({ id: 'h1', episode: 1 }), item({ id: 'a2', episode: 2, auto: true }), item({ id: 'a3', episode: 3, auto: true, status: 'queued' })];
    const r = autoDownloadPick({ items, offered: [4, 5, 6], seen: undefined, watched: new Set(), keep: 2 });
    expect(r.queue).toEqual([6, 5]);
    expect(r.trim.map((x) => x.id).sort()).toEqual(['a2', 'a3']);
  });

  it('failed auto downloads do not count towards the limit', () => {
    const items = [item({ id: 'f', episode: 9, auto: true, status: 'failed' })];
    expect(autoDownloadPick({ items, offered: [10], seen: 9, watched: new Set(), keep: 1 })).toEqual({ queue: [10], trim: [] });
  });
});

describe('dueForDeletion (the pure rule)', () => {
  const now = 100 * HOUR;
  const prog = (watched: boolean, position: number, at: number): AnimeSeriesProgress => ({ episodes: { '1': { position, duration: 1000, watched, at } } });

  it('watched or 90% played, after the delay; a just-played one waits unless settled', () => {
    const d = [item({ episode: 1 })];
    const base = { now, delayMs: 0, settled: false, enabled: () => true };
    expect(dueForDeletion(d, { ...base, progress: () => prog(true, 0, now - HOUR) })).toHaveLength(1);
    expect(dueForDeletion(d, { ...base, progress: () => prog(false, 900, now - HOUR) })).toHaveLength(1);
    expect(dueForDeletion(d, { ...base, progress: () => prog(false, 899, now - HOUR) })).toHaveLength(0);
    // Played a minute ago (it may still be on screen or in Picture in Picture): settled only.
    expect(dueForDeletion(d, { ...base, progress: () => prog(true, 0, now - 60_000) })).toHaveLength(0);
    expect(dueForDeletion(d, { ...base, settled: true, progress: () => prog(true, 0, now - 60_000) })).toHaveLength(1);
    expect(PLAYING_GRACE_MS).toBe(600_000);
  });

  it('the delay runs from the last play or mark; off shows and unsaved items are left alone', () => {
    const base = { now, settled: true, progress: () => prog(true, 0, now - 23 * HOUR) };
    expect(dueForDeletion([item({})], { ...base, delayMs: 24 * HOUR, enabled: () => true })).toHaveLength(0);
    expect(dueForDeletion([item({})], { ...base, delayMs: 22 * HOUR, enabled: () => true })).toHaveLength(1);
    expect(dueForDeletion([item({})], { ...base, delayMs: 0, enabled: () => false })).toHaveLength(0);
    expect(dueForDeletion([item({ status: 'queued' })], { ...base, delayMs: 0, enabled: () => true })).toHaveLength(0);
  });

  it('watchedForDelete', () => {
    expect(watchedForDelete(undefined)).toBe(false);
    expect(watchedForDelete({ position: 0, duration: 0, watched: true })).toBe(true);
    expect(watchedForDelete({ position: 95, duration: 100, watched: false })).toBe(true);
    expect(watchedForDelete({ position: 5, duration: 0, watched: false })).toBe(false);
  });
});

describe('AnimeDownloads.autoNew', () => {
  it('off by default; the setting covers Watching shows; a show’s own choice wins either way', async () => {
    const off = setup({ library: { show: WATCHING } });
    expect(await off.dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [1] })).toEqual({ queued: [], removed: [], reason: 'off' });

    const on = setup({ settings: { autoDownload: true }, library: { show: WATCHING, later: { ...WATCHING, list: 'planning' } } });
    expect((await on.dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [1] })).queued).toEqual([1]);
    expect((await on.dl.autoNew({ sourceId: 'site', key: 'later', newEpisodes: [1] })).reason).toBe('off');

    const own = setup({ settings: { autoDownload: true }, prefs: { show: { autoDownload: false }, other: { autoDownload: true } }, library: { show: WATCHING } });
    expect((await own.dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [1] })).reason).toBe('off');
    // Not even in the library: its own "on" still counts.
    expect((await own.dl.autoNew({ seriesId: 'site\u0001other', newEpisodes: [{ number: 4, title: 'Four', duration: 1400 }] })).queued).toEqual([4]);
  });

  it('queues in the show’s sub/dub at the download quality, marked auto, with the library name and MAL id', async () => {
    const { dl } = setup({ settings: { downloadQuality: '720' }, prefs: { show: { autoDownload: true, audio: 'dub' } }, library: { show: WATCHING } });
    await dl.autoNew({ seriesId: 'site\u0001show', newEpisodes: [{ number: 2, title: 'Two' }, 3] });
    const items = (await dl.list()).items;
    expect(items.map((x) => [x.episode, x.audio, x.quality, x.auto, x.name, x.mal])).toEqual([
      [3, 'dub', '720', true, 'Show', 7],
      [2, 'dub', '720', true, 'Show', 7],
    ]);
    expect(items.find((x) => x.episode === 2)?.episodeTitle).toBe('Two');
  });

  it('each number is offered once: a deleted auto episode is not fetched again; watched ones are skipped', async () => {
    const { dl } = setup({ prefs: { show: { autoDownload: true } }, progress: { show: { episodes: { '6': { position: 0, duration: 0, watched: true, at: 1 } } } } });
    const first = await dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [5, 6] });
    expect(first.queued).toEqual([5]);
    const id = (await dl.list()).items[0]?.id ?? '';
    await dl.remove([id]);
    const again = await dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [5, 6] });
    expect(again).toEqual({ queued: [], removed: [], reason: 'nothing-new' });
    expect((await dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [7] })).queued).toEqual([7]);
  });

  it('keep N: older auto-downloaded episodes are dropped and handed to the page by the next sweep', async () => {
    const { dl, local } = setup({ settings: { autoDownloadKeep: 2 }, prefs: { show: { autoDownload: true } } });
    await dl.add({ sourceId: 'site', key: 'show', name: 'Show', episodes: [{ number: 1 }] }); // saved by hand
    await dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [2, 3] });
    const r = await dl.autoNew({ sourceId: 'site', key: 'show', newEpisodes: [4] });
    expect(r.queued).toEqual([4]);
    expect(r.removed).toHaveLength(1);
    expect((await dl.list()).items.map((x) => x.episode).sort()).toEqual([1, 3, 4]);
    // Remembered for the page (a background check has no page to delete files).
    expect((JSON.parse(local.files.get('anime/downloads.json') ?? '{}') as { purge?: string[] }).purge).toEqual(r.removed);
    expect((await dl.sweep()).removed).toEqual(r.removed);
    expect((await dl.sweep()).removed).toEqual([]);
  });

  it('needs a show', async () => {
    const { dl } = setup();
    await expect(dl.autoNew({ newEpisodes: [1] })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });
});

describe('AnimeDownloads.sweep (delete after watched)', () => {
  async function saved(s: ReturnType<typeof setup>, key: string, episode: number): Promise<string> {
    const { items } = await s.dl.add({ sourceId: 'site', key, name: key, episodes: [{ number: episode }] });
    const id = items[0]?.id ?? '';
    await s.dl.start(id);
    await s.dl.finish({ id, ok: true, file: `file:///dl/${id}/e.movpkg`, bytes: 100 });
    return id;
  }

  it('drops watched saved episodes of shows where it is on (setting or the show’s own), after the delay', async () => {
    const s = setup({ settings: { deleteAfterWatched: true, deleteDelayHours: 24 }, prefs: { keepme: { deleteAfterWatched: false }, mine: { deleteAfterWatched: true } } });
    const a = await saved(s, 'show', 1);
    const b = await saved(s, 'keepme', 1);
    const c = await saved(s, 'show', 2);
    const t = s.clock.now;
    s.progress['show'] = { episodes: { '1': { position: 1000, duration: 1000, watched: true, at: t }, '2': { position: 10, duration: 1000, watched: false, at: t } } };
    s.progress['keepme'] = { episodes: { '1': { position: 1000, duration: 1000, watched: true, at: t } } };
    expect((await s.dl.sweep({ settled: true })).removed).toEqual([]); // within 24 h
    s.clock.now = t + 25 * HOUR;
    expect((await s.dl.sweep({ settled: true })).removed).toEqual([a]);
    const left = (await s.dl.list()).items.map((x) => x.id).sort();
    expect(left).toEqual([b, c].sort());
  });

  it('off by default; on with no delay, an episode played minutes ago waits until nothing plays', async () => {
    const s = setup();
    const id = await saved(s, 'show', 1);
    s.progress['show'] = { episodes: { '1': { position: 950, duration: 1000, watched: true, at: s.clock.now } } };
    expect((await s.dl.sweep({ settled: true })).removed).toEqual([]);
    s.settings.deleteAfterWatched = true;
    expect((await s.dl.sweep()).removed).toEqual([]); // maybe still on screen
    expect((await s.dl.sweep({ settled: true })).removed).toEqual([id]);
  });
});

describe('AnimeService: the settings and per-show prefs behind them', () => {
  function service() {
    return new AnimeService({
      local: store(),
      synced: store(),
      build: () => {
        throw new Error('no sources here');
      },
      get: () => Promise.reject(new Error('offline')),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => 1_000_000,
    });
  }

  it('defaults, and only sane values are kept', async () => {
    const a = service();
    const s = await a.settings();
    expect([s.seekStep, s.autoPip, s.autoDownload, s.autoDownloadKeep, s.deleteAfterWatched, s.deleteDelayHours]).toEqual([10, true, false, 0, false, 0]);
    const t = await a.setSettings({ seekStep: 15, autoPip: false, autoDownload: true, autoDownloadKeep: 3.4, deleteAfterWatched: true, deleteDelayHours: 24 });
    expect([t.seekStep, t.autoPip, t.autoDownload, t.autoDownloadKeep, t.deleteAfterWatched, t.deleteDelayHours]).toEqual([15, false, true, 3, true, 24]);
    const u = await a.setSettings({ seekStep: 7, autoDownloadKeep: -2, deleteDelayHours: 5, autoPip: 'yes' });
    expect([u.seekStep, u.autoDownloadKeep, u.deleteDelayHours, u.autoPip]).toEqual([15, 0, 24, false]);
  });

  it('a show’s download rules: true / false for it, null = back to the setting', async () => {
    const a = service();
    expect(await a.prefsSet('site', 'show', { autoDownload: true, deleteAfterWatched: false })).toEqual({ autoDownload: true, deleteAfterWatched: false });
    expect(await a.prefsSet('site', 'show', { autoDownload: null, deleteAfterWatched: 'x' })).toEqual({ deleteAfterWatched: false });
  });

  it('animeAutoDownloadNew: the update-check hook queues through the same rules', async () => {
    const a = service();
    await a.prefsSet('site', 'show', { autoDownload: true });
    const r = await a.animeAutoDownloadNew('site\u0001show', [3, { number: 4, title: 'Four' }], { name: 'Show' });
    expect(r.queued).toEqual([4, 3]);
    expect((await a.downloads.list()).items.every((x) => x.auto === true && x.name === 'Show')).toBe(true);
  });
});
