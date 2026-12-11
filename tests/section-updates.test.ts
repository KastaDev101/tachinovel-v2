/**
 * Manhwa / Anime update checks (src/core/updates): the round-robin scheduler (concurrency, deadline, resumable cursor),
 * when a background run is due, the notification's running total and wording, the settings file, the Anime engine's
 * new-episode detection on a FAKE site (tests/fixtures/anime-demo, served from memory), the Manhwa units' filters,
 * and the Anime badge rule. Never a real site.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeEntry } from '../src/core/anime/contract.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';
import { MangaService } from '../src/core/manga/service.ts';
import { rotate, runRoundRobin, type RoundRobinResult } from '../src/core/updates/round-robin.ts';
import {
  afterRun,
  cleanRunState,
  cleanUpdateSettings,
  DEFAULT_UPDATE_SETTINGS,
  dueReason,
  emptyRunState,
  SectionUpdateStore,
  updateNotice,
} from '../src/core/updates/section-updates.ts';
import { countNewEpisodes } from '../src/ui/anime/updates-badge.ts';
import { freshKeys, NEW_WINDOW_MS, newSince } from '../src/ui/shell/new-chapters-rule.ts';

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

const units = (n: number): { id: string }[] => Array.from({ length: n }, (_, i) => ({ id: `u${String(i).padStart(2, '0')}` }));
const H = 3_600_000;

describe('round-robin scheduler', () => {
  it('runs in id order from after the cursor, wrapping around', () => {
    expect(rotate(units(4)).map((u) => u.id)).toEqual(['u00', 'u01', 'u02', 'u03']);
    expect(rotate(units(4), 'u01').map((u) => u.id)).toEqual(['u02', 'u03', 'u00', 'u01']);
    expect(rotate(units(4), 'u03').map((u) => u.id)).toEqual(['u00', 'u01', 'u02', 'u03']);
    // A cursor whose unit left the library still finds its place.
    expect(rotate([{ id: 'a' }, { id: 'c' }], 'b').map((u) => u.id)).toEqual(['c', 'a']);
  });

  it('keeps at most `concurrency` checks out at once and counts what it found', async () => {
    let out = 0;
    let peak = 0;
    const r = await runRoundRobin({
      units: units(9),
      concurrency: 3,
      now: () => 0,
      check: async (u) => {
        out++;
        peak = Math.max(peak, out);
        await new Promise((res) => setTimeout(res, 1));
        out--;
        return u.id === 'u04' ? { items: 2, series: ['s4'], names: { s4: 'Four' } } : { items: 0, series: [] };
      },
    });
    expect(peak).toBe(3);
    expect(r).toMatchObject({ checked: 9, failed: 0, newItems: 2, series: ['s4'], names: { s4: 'Four' }, complete: true, cursor: 'u08' });
  });

  it('starts nothing after the deadline and resumes there next run', async () => {
    let clock = 0;
    const seen: string[] = [];
    const run = (cursor?: string): Promise<RoundRobinResult> =>
      runRoundRobin({
        units: units(5),
        cursor,
        concurrency: 1,
        deadline: clock + 25,
        now: () => clock,
        check: (u) => {
          seen.push(u.id);
          clock += 10;
          return Promise.resolve({ items: 0, series: [] });
        },
      });
    const first = await run();
    expect(first).toMatchObject({ checked: 3, complete: false, cursor: 'u02' });
    const second = await run(first.cursor);
    expect(second).toMatchObject({ checked: 3, complete: false, cursor: 'u00' });
    // On from u03, wrapping around to u00 before the deadline stopped it.
    expect(seen).toEqual(['u00', 'u01', 'u02', 'u03', 'u04', 'u00']);
  });

  it('answers at the deadline while a check hangs; a failure never blocks the cursor', async () => {
    const logged: string[] = [];
    const r = await runRoundRobin({
      units: units(4),
      concurrency: 2,
      deadline: Date.now() + 30,
      now: () => Date.now(),
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      check: (u) => {
        if (u.id === 'u00') return Promise.reject(new Error('site down'));
        if (u.id === 'u02') return new Promise(() => undefined);
        return Promise.resolve({ items: 1, series: [u.id] });
      },
      onError: (u) => logged.push(u.id),
    });
    expect(logged).toEqual(['u00']);
    expect(r.failed).toBe(1);
    expect(r.complete).toBe(false);
    // u00 (failed) and u01 are done; u02 never answered, so the next run starts there.
    expect(r.cursor).toBe('u01');
    expect(r.newItems).toBeGreaterThanOrEqual(1);
  });

  it('an empty library is a complete pass with no cursor', async () => {
    expect(await runRoundRobin({ units: [], concurrency: 2, now: () => 0, check: () => Promise.resolve({ items: 0, series: [] }) })).toEqual({
      checked: 0,
      failed: 0,
      newItems: 0,
      series: [],
      names: {},
      complete: true,
    });
  });
});

describe('section update state', () => {
  const on = { ...DEFAULT_UPDATE_SETTINGS, intervalHours: 6 };
  const result = (o: Partial<RoundRobinResult>): RoundRobinResult => ({ checked: 1, failed: 0, newItems: 0, series: [], names: {}, complete: true, ...o });

  it('is due when on, past its interval or mid-pass, and on Wi-Fi when asked', () => {
    const st = emptyRunState();
    expect(dueReason({ ...on, enabled: false }, st, 0)).toBe('off');
    expect(dueReason(on, st, 0)).toBe('due');
    const done = { ...st, passStartedAt: 0, passComplete: true };
    expect(dueReason(on, done, 5 * H)).toBe('not-due');
    expect(dueReason(on, done, 6 * H)).toBe('due');
    expect(dueReason(on, { ...done, passComplete: false }, 1)).toBe('due');
    const wifi = { ...on, wifiOnly: true };
    expect(dueReason(wifi, st, 0, 'cellular')).toBe('needs-wifi');
    expect(dueReason(wifi, st, 0, 'unknown')).toBe('needs-wifi');
    expect(dueReason(wifi, st, 0)).toBe('needs-wifi');
    expect(dueReason(wifi, st, 0, 'wifi')).toBe('due');
  });

  it('keeps an unfinished pass going and adds background finds to the notification total', () => {
    let st = afterRun(emptyRunState(), result({ newItems: 2, series: ['a'], names: { a: 'Alpha' }, complete: false, cursor: 'a' }), 100, { fullPass: false, notify: true });
    expect(st).toMatchObject({ passStartedAt: 100, passComplete: false, cursor: 'a', pending: { items: 2, series: ['a'], names: { a: 'Alpha' } } });
    st = afterRun(st, result({ newItems: 1, series: ['b'], names: { b: 'Beta' }, cursor: 'c' }), 200, { fullPass: false, notify: true });
    // The pass began at 100 and finished now; the total covers both runs.
    expect(st).toMatchObject({ passStartedAt: 100, passComplete: true, cursor: 'c', lastRunAt: 200, pending: { items: 3, series: ['a', 'b'] } });
    // A pull-to-refresh starts a new pass and adds nothing to the notification (the owner is on Updates).
    const manual = afterRun(st, result({ newItems: 5, series: ['z'] }), 300, { fullPass: true, notify: false });
    expect(manual).toMatchObject({ passStartedAt: 300, pending: { items: 3, series: ['a', 'b'] } });
    // Files from elsewhere are cleaned.
    expect(cleanRunState({ schemaVersion: 1, pending: { items: -4, series: ['x', 3], names: { x: 'X', y: 'Y' } }, cursor: 7 })).toEqual({ schemaVersion: 1, pending: { items: 0, series: ['x'], names: { x: 'X' } } });
    expect(cleanRunState('junk')).toEqual(emptyRunState());
  });

  it('words the grouped notification per section', () => {
    expect(updateNotice('manga', { items: 0, series: [], names: {} })).toBeNull();
    expect(updateNotice('manga', { items: 3, series: ['a', 'b'], names: {} })).toEqual({ title: 'Manhwa', body: '3 new chapters in 2 series' });
    expect(updateNotice('manga', { items: 1, series: ['a'], names: { a: 'Alpha' } })).toEqual({ title: 'Manhwa', body: '1 new chapter of Alpha' });
    expect(updateNotice('anime', { items: 2, series: ['a'], names: { a: 'Show A' } })).toEqual({ title: 'Anime', body: '2 new episodes of Show A' });
    expect(updateNotice('anime', { items: 4, series: ['a', 'b', 'c'], names: {} })).toEqual({ title: 'Anime', body: '4 new episodes in 3 shows' });
    expect(updateNotice('anime', { items: 1, series: [], names: {} })).toEqual({ title: 'Anime', body: '1 new episode in your library' });
  });

  it('settings: cleaned, patched, synced; Updates opened clears the total', async () => {
    expect(cleanUpdateSettings({ intervalHours: 5, wifiOnly: 'yes', ongoingOnly: true })).toEqual({ ...DEFAULT_UPDATE_SETTINGS, ongoingOnly: true });
    const synced = store();
    const local = store();
    const s = new SectionUpdateStore({ synced, local });
    expect(await s.settings('manga')).toEqual(DEFAULT_UPDATE_SETTINGS);
    expect(await s.setSettings('manga', { intervalHours: 24, wifiOnly: true })).toEqual({ ...DEFAULT_UPDATE_SETTINGS, intervalHours: 24, wifiOnly: true });
    expect(await s.setSettings('manga', { enabled: false })).toMatchObject({ enabled: false, intervalHours: 24, wifiOnly: true });
    expect([...synced.files.keys()]).toEqual(['manga/update-settings.json']);
    expect(await s.settings('anime')).toEqual(DEFAULT_UPDATE_SETTINGS);
    await s.setState('anime', { ...emptyRunState(), cursor: 'x', pending: { items: 2, series: ['a'], names: { a: 'A' } } });
    await s.seen('anime');
    expect(await s.state('anime')).toEqual({ ...emptyRunState(), cursor: 'x' });
    expect([...local.files.keys()]).toEqual(['anime/update-state.json']);
  });
});

describe('anime update check (FAKE site)', () => {
  const ADAPTER = readFileSync(path.join(import.meta.dirname, 'fixtures', 'anime-demo', 'demo-site.js'), 'utf8');
  const RECENT = `      async recent() {\n        return (await api('/recent')).items;\n      },\n`;
  const NO_FEED = ADAPTER.replace("id: 'demo-site'", "id: 'no-feed'").replace(RECENT, '');
  const T0 = Date.UTC(2026, 11, 10, 12);

  function setup() {
    let now = T0;
    const recent: { key: string; title: { english: string }; episode: number; at: number; audio?: string }[] = [];
    const episodes = { count: 3 };
    const svc = createAnimeService({
      local: store(),
      synced: store(),
      get: (url) => {
        const p = new URL(url).pathname;
        const json = (v: unknown): Promise<{ status: number; url: string; text: string; headers: Record<string, string> }> => Promise.resolve({ status: 200, url, text: JSON.stringify(v), headers: {} });
        if (p === '/recent') return json({ items: recent });
        const m = /^\/show\/([^/]+)\/episodes$/.exec(p);
        if (m) return json({ items: Array.from({ length: episodes.count }, (_, i) => ({ number: i + 1, title: `Ep ${i + 1}` })) });
        return Promise.resolve({ status: 404, url, text: '', headers: {} });
      },
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => now,
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
    });
    return { svc, recent, episodes, tick: (ms: number) => (now += ms) };
  }
  const entry = (k: string, status: AnimeEntry['status'] = 'RELEASING'): AnimeEntry => ({ key: k, title: { english: `Show ${k}` }, ids: { mal: 5 }, status });
  const sec = (ms: number): number => Math.floor(ms / 1000);

  it("a feed's first read is a baseline; episodes that air later are new, listed with foundAt and counted per show", async () => {
    const t = setup();
    await t.svc.add({ code: ADAPTER });
    await t.svc.libraryAdd('demo-site', entry('a'));
    t.recent.push({ key: 'a', title: { english: 'Show a' }, episode: 3, at: sec(T0 - 86_400_000) }, { key: 'other', title: { english: 'X' }, episode: 1, at: sec(T0) });
    t.tick(1000);
    expect(await t.svc.runUpdateCheck()).toMatchObject({ checked: 1, newItems: 0, complete: true });
    const first = await t.svc.updates();
    expect(first.map((u) => [u.key, u.episode, u.foundAt])).toEqual([['a', 3, T0 - 86_400_000]]);

    t.tick(H);
    t.recent.unshift({ key: 'a', title: { english: 'Show a' }, episode: 4, at: sec(T0 + 30 * 60_000) });
    const r = await t.svc.runUpdateCheck();
    expect(r).toMatchObject({ newItems: 1, series: ['demo-site\u0001a'], names: { 'demo-site\u0001a': 'Show a' } });
    const list = await t.svc.updates();
    expect(list.map((u) => `${u.key}#${u.episode}`)).toEqual(['a#4', 'a#3']);
    expect(list[0]?.foundAt).toBe(T0 + 1000 + H);
    // Seen once: the same feed again finds nothing.
    expect((await t.svc.runUpdateCheck()).newItems).toBe(0);
    // A show added later: its episode that aired before it was added is not new.
    t.recent.push({ key: 'b', title: { english: 'Show b' }, episode: 7, at: sec(T0) });
    await t.svc.libraryAdd('demo-site', entry('b'));
    expect((await t.svc.runUpdateCheck()).newItems).toBe(0);
  });

  it('shows on a source without a feed are checked by their episode list (never new on the first look)', async () => {
    const t = setup();
    await t.svc.add({ code: NO_FEED });
    await t.svc.libraryAdd('no-feed', entry('n'));
    expect(await t.svc.runUpdateCheck()).toMatchObject({ checked: 1, newItems: 0 });
    t.episodes.count = 5;
    expect(await t.svc.runUpdateCheck()).toMatchObject({ newItems: 2, series: ['no-feed\u0001n'] });
    expect((await t.svc.updates()).map((u) => u.episode)).toEqual([5, 4]);
    // The 10-minute list read only touches feeds; a source without one waits for a refresh or a background run.
    expect((await t.svc.updateUnits({ feedsOnly: true })).length).toBe(0);
  });

  it('leaves out sources that are off, dropped shows, and finished ones when asked', async () => {
    const t = setup();
    await t.svc.add({ code: ADAPTER });
    await t.svc.add({ code: NO_FEED });
    await t.svc.libraryAdd('demo-site', entry('a'));
    await t.svc.libraryAdd('no-feed', entry('n', 'FINISHED'));
    await t.svc.libraryAdd('no-feed', entry('d'), 'dropped');
    expect((await t.svc.updateUnits()).map((u) => u.id).sort()).toEqual(['no-feed\u0001n', 'src:demo-site']);
    expect((await t.svc.updateUnits({ ongoingOnly: true })).map((u) => u.id)).toEqual(['src:demo-site']);
    expect((await t.svc.updateUnits({ disabled: new Set(['demo-site']) })).map((u) => u.id)).toEqual(['no-feed\u0001n']);
    // A source that is no longer installed is never checked.
    await t.svc.remove('no-feed');
    expect((await t.svc.updateUnits()).map((u) => u.id)).toEqual(['src:demo-site']);
  });
});

describe('manhwa update units', () => {
  it('cover library series on installed sources that are on; completed ones skipped when asked', async () => {
    const local = store();
    const synced = store();
    local.files.set('manga/sources/index.json', JSON.stringify([{ id: 's1', name: 'Site 1', kind: 'js', file: 'manga/sources/s1.js', version: '1', lang: 'en' }, { id: 's2', name: 'Site 2', kind: 'js', file: 'manga/sources/s2.js', version: '1', lang: 'en' }]));
    const row = (sourceId: string, key: string, status?: string) => ({ sourceId, key, title: key.toUpperCase(), categories: [], addedAt: 0, ...(status ? { status } : {}) });
    synced.files.set(
      'manga/library.json',
      JSON.stringify({
        schemaVersion: 1,
        categories: [],
        entries: Object.fromEntries([row('s1', 'a', 'ongoing'), row('s1', 'done', 'completed'), row('s2', 'b'), row('gone', 'c')].map((e) => [`${e.sourceId}\u0001${e.key}`, e])),
      }),
    );
    const svc = new MangaService({
      local,
      synced,
      loadLib: () => Promise.reject(new Error('not needed')),
      get: () => Promise.reject(new Error('no network in this test')),
      getBytes: () => Promise.reject(new Error('no network in this test')),
      pickFile: () => Promise.resolve(null),
      readAbsolute: () => null,
      readAbsoluteBase64: () => null,
      confirm: () => Promise.resolve(true),
      log: () => undefined,
      now: () => 0,
    });
    const ids = async (o?: Parameters<MangaService['updateUnits']>[0]): Promise<string[]> => (await svc.updateUnits(o)).map((u) => u.id.replace('\u0001', '/')).sort();
    expect(await ids()).toEqual(['s1/a', 's1/done', 's2/b']);
    expect(await ids({ ongoingOnly: true })).toEqual(['s1/a', 's2/b']);
    expect(await ids({ disabled: new Set(['s2']) })).toEqual(['s1/a', 's1/done']);
  });
});

describe('anime badge rule', () => {
  it('counts unwatched episodes found since New Episodes was last opened', () => {
    const list = [
      { foundAt: 1500, at: 0, watched: false },
      { foundAt: 50, at: 0, watched: false },
      { foundAt: 900, at: 0, watched: true },
      { at: 1, watched: false },
    ];
    // The last row has no foundAt: it counts by its air time (1 s).
    expect(countNewEpisodes(list, 100)).toBe(2);
    expect(countNewEpisodes(list, 1200)).toBe(1);
    expect(countNewEpisodes(list, 2000)).toBe(0);
    expect(countNewEpisodes(list, 0)).toBe(3);
  });
});

describe('library New Chapters rules (no Updates tab)', () => {
  const now = 100 * 86_400_000;
  const rows = [
    { k: 'a', foundAt: now - 1000, read: false },
    { k: 'a', foundAt: now - 2000, read: true },
    { k: 'b', foundAt: now - NEW_WINDOW_MS - 1, read: false },
    { k: 'c', foundAt: now - 5 * 86_400_000, read: true },
    { k: 'd', foundAt: now - 6 * 86_400_000, read: false },
  ];
  const o = { key: (u: (typeof rows)[number]) => u.k, foundAt: (u: (typeof rows)[number]) => u.foundAt, unread: (u: (typeof rows)[number]) => !u.read };

  it('the filter: series with an unread chapter found this week', () => {
    expect([...freshKeys(rows, { ...o, now })].sort()).toEqual(['a', 'd']);
    expect(freshKeys([], { ...o, now }).size).toBe(0);
  });

  it("the Library tab's dot: something unread found since the Library was last on screen", () => {
    expect(newSince(rows, now - 1500, o)).toBe(true);
    expect(newSince(rows, now - 500, o)).toBe(false);
    // Only read rows after the mark: no dot.
    expect(newSince([{ k: 'x', foundAt: now, read: true }], 0, o)).toBe(false);
  });
});
