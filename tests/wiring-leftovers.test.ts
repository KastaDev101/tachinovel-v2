/**
 * The wiring audit's leftovers (docs/qa/WIRING_2026-12-11.md), the parts that run without a page (the built UI's
 * part is tests/shell/wiring-leftovers.shell.ts):
 * - an anime show's own auto-skip: saved and cleared by the core, used by the player over the settings, moved by
 *   Migrate, carried by backups, labelled on the series ⋯ row;
 * - the Browse Everything note counts the sources filling the grid, not the group's;
 * - Web Novels' background check settings: defaults, the store, when iOS is asked for the next run, the footer, and
 *   the file in backups.
 */
// player.ts reaches screens that import CSS; the UI context declares those modules, the Node one does not.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- an ambient-only .d.ts (no exports to import)
/// <reference path="../vendor/v1/src/ui/env.d.ts" />
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import type { AnimeSettings } from '../src/core/anime/contract.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';
import {
  afterNovelRun,
  DEFAULT_UPDATE_SETTINGS,
  emptyRunState,
  IDLE_REFRESH_HOURS,
  isSettingsSection,
  NOVEL_UPDATE_SETTINGS,
  refreshHours,
  SectionUpdateStore,
} from '../src/core/updates/section-updates.ts';
import { everythingNote } from '../src/ui/manga/browse-header.ts';
import { intervalPhrase, novelUpdatesFooter } from '../src/ui/shell/update-intervals.ts';

vi.mock('../src/ui/native/prelude.ts', () => ({ TachiNative: {} }));
vi.mock('../src/ui/shell/routes.tsx', () => ({ pushV2: () => undefined }));
vi.mock('../src/ui/anime/common.tsx', () => ({ animeUiError: (e: unknown) => ({ message: String(e) }) }));
vi.mock('../src/ui/native/video-fit.ts', () => ({ adoptNativeFit: () => undefined, videoFit: () => 'fit' }));
vi.mock('@v1/ui/state/toast.ts', () => ({ errorToast: () => undefined, showToast: () => undefined }));
vi.mock('@v1/ui/state/actions.ts', () => ({ actionSheet: () => Promise.resolve(-1) }));
vi.mock('../src/ui/anime/data.ts', () => ({ animeChanged: () => undefined, animeDemo: { peek: () => false }, animeCall: () => Promise.reject(new Error('not here')) }));

const { PlayerSession } = await import('../src/ui/anime/player.ts');
const { showSkipLabel, skipSettingLabel } = await import('../src/ui/anime/show-skip.ts');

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

const ADAPTER = readFileSync(path.join(import.meta.dirname, 'fixtures', 'anime-demo', 'demo-site.js'), 'utf8');
const site = (url: string): { status: number; text: string } => {
  const u = new URL(url);
  const m = /^\/show\/([^/]+)(\/episodes)?$/.exec(u.pathname);
  if (u.host !== 'anime.test' || !m) return { status: 404, text: '' };
  if (!m[2]) return { status: 200, text: JSON.stringify({ key: m[1], title: { english: `Show ${m[1]}` }, ids: {}, episodes: 3, status: 'FINISHED' }) };
  return { status: 200, text: JSON.stringify({ items: [1, 2, 3].map((n) => ({ number: n, title: `Ep ${n}`, duration: 1440 })) }) };
};

async function animeEngine(synced = store()) {
  const svc = createAnimeService({
    local: store(),
    synced,
    get: (url) => Promise.resolve({ ...site(url), url, headers: {} }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => Date.UTC(2026, 11, 11, 12),
    sha256Hex: (t) => String(t.length),
    cookie: () => '',
    warmBrowser: () => Promise.resolve(),
    sleep: () => Promise.resolve(),
    timer: { set: (ms, cb) => setTimeout(cb, ms) as unknown as number, clear: (id) => clearTimeout(id) },
  });
  await svc.add({ code: ADAPTER });
  return { svc, synced };
}

describe('anime: a show’s own auto-skip (series ⋯ › Skip Intros & Credits)', () => {
  it('the core saves On / Off and clears it with null (back to the settings); other prefs stay', async () => {
    const { svc } = await animeEngine();
    await svc.prefsSet('demo-site', 'a', { audio: 'dub' });
    expect(await svc.prefsSet('demo-site', 'a', { autoSkip: true })).toEqual({ audio: 'dub', autoSkip: true });
    expect(await svc.prefsSet('demo-site', 'a', { autoSkip: false })).toEqual({ audio: 'dub', autoSkip: false });
    expect(await svc.prefsSet('demo-site', 'a', { autoSkip: 'yes' })).toEqual({ audio: 'dub', autoSkip: false });
    expect(await svc.prefsSet('demo-site', 'a', { autoSkip: null })).toEqual({ audio: 'dub' });
    expect(await svc.prefsGet('demo-site', 'a')).toEqual({ audio: 'dub' });
  });

  it('the player follows the show’s choice over Settings › Anime › Player, and the settings without one', () => {
    const s = new PlayerSession({ sourceId: 'demo', key: 'show', episode: 1, name: 'Show' });
    s.settings = { autoSkipIntro: true, autoSkipOutro: false } as AnimeSettings;
    expect([s.autoSkip('intro'), s.autoSkip('outro')]).toEqual([true, false]);
    s.prefs = { autoSkip: false };
    expect([s.autoSkip('intro'), s.autoSkip('outro')]).toEqual([false, false]);
    s.prefs = { autoSkip: true };
    expect([s.autoSkip('intro'), s.autoSkip('outro')]).toEqual([true, true]);
  });

  it('Migrate moves it to the new show; a backup carries it to a fresh phone', async () => {
    const { svc, synced } = await animeEngine();
    await svc.libraryAdd('demo-site', { key: 'a', title: { english: 'Show a' }, ids: {}, status: 'FINISHED', episodes: 3 }, 'watching');
    await svc.prefsSet('demo-site', 'a', { autoSkip: false });
    await svc.migrate({ from: { sourceId: 'demo-site', key: 'a' }, to: { sourceId: 'demo-site', entry: { key: 'b', title: { english: 'Show b' }, ids: {}, episodes: 3 } } });
    expect(await svc.prefsGet('demo-site', 'b')).toEqual({ autoSkip: false });
    expect(await svc.prefsGet('demo-site', 'a')).toEqual({});
    await new Promise((r) => setTimeout(r, 20)); // the prefs file is saved without waiting
    const data = await collectBackup({ synced, local: store() }, { ero: false });
    const fresh = { synced: store(), local: store() };
    await restoreBackup(fresh, JSON.parse(JSON.stringify(data)), 'replace');
    const back = await animeEngine(fresh.synced);
    expect(await back.svc.prefsGet('demo-site', 'b')).toEqual({ autoSkip: false });
  });

  it('the ⋯ row says the show’s choice, or what the two settings do', () => {
    expect(skipSettingLabel({ autoSkipIntro: false, autoSkipOutro: false })).toBe('Off');
    expect(skipSettingLabel({ autoSkipIntro: true, autoSkipOutro: true })).toBe('On');
    expect(skipSettingLabel({ autoSkipIntro: true, autoSkipOutro: false })).toBe('Intros On · Credits Off');
    expect(showSkipLabel({}, { autoSkipIntro: true, autoSkipOutro: false })).toBe('Setting (Intros On · Credits Off)');
    expect(showSkipLabel({ autoSkip: false }, { autoSkipIntro: true, autoSkipOutro: true })).toBe('Off');
    expect(showSkipLabel(undefined, null)).toBe('Setting (Off)');
  });
});

describe('Browse Everything note', () => {
  const tile = (...sources: string[]) => ({ items: sources.map((sourceId) => ({ sourceId })) });

  it('counts the distinct sources of the tiles shown (a merged tile counts each), not the group', () => {
    expect(everythingNote([tile('a'), tile('a', 'b'), tile('a')], 7, false)).toBe('From 2 sources · keeps going as you scroll');
    expect(everythingNote([tile('c')], 7, true)).toBe('From 1 source · keeps going as you scroll');
  });

  it('nothing shown yet: how many are asked while loading, else nothing', () => {
    expect(everythingNote(null, 3, true)).toBe('Asking 3 sources…');
    expect(everythingNote([], 1, true)).toBe('Asking 1 source…');
    expect(everythingNote([], 3, false)).toBeNull();
    expect(everythingNote(null, 0, true)).toBeNull();
  });
});

describe('Web Novels background check settings', () => {
  const H = 3_600_000;
  const now = Date.UTC(2026, 11, 11, 12);

  it('defaults to every background run (4 h, on); its own file, separate from Manhwa and Anime', async () => {
    const synced = store();
    const s = new SectionUpdateStore({ synced, local: store() });
    expect(await s.settings('novels')).toEqual(NOVEL_UPDATE_SETTINGS);
    expect(NOVEL_UPDATE_SETTINGS).toMatchObject({ enabled: true, intervalHours: 4 });
    expect(await s.setSettings('novels', { enabled: false, intervalHours: 24, wifiOnly: true })).toMatchObject({ enabled: false, intervalHours: 24, wifiOnly: true });
    expect(await s.setSettings('novels', { intervalHours: 5 })).toMatchObject({ intervalHours: 24 }); // not a step
    expect(JSON.parse(synced.files.get('novels/update-settings.json') ?? '{}')).toMatchObject({ enabled: false, intervalHours: 24 });
    expect(await s.settings('manga')).toEqual(DEFAULT_UPDATE_SETTINGS);
    expect(isSettingsSection('novels')).toBe(true);
    expect(isSettingsSection('ero')).toBe(false);
  });

  it('when iOS is asked for the next run: the soonest section that is on, floored at 1 h; a day when all are off', () => {
    const ran = (hoursAgo: number, complete = true) => ({ ...emptyRunState(), passStartedAt: now - hoursAgo * H, passComplete: complete });
    const on = (intervalHours: number) => ({ ...DEFAULT_UPDATE_SETTINGS, intervalHours });
    expect(refreshHours([{ settings: on(12), state: ran(2) }], now)).toBe(10);
    expect(refreshHours([{ settings: on(12), state: ran(2) }, { settings: on(6), state: ran(1) }], now)).toBe(5);
    expect(refreshHours([{ settings: on(4), state: emptyRunState() }], now)).toBe(1); // never ran: due now
    expect(refreshHours([{ settings: on(24), state: ran(1, false) }], now)).toBe(1); // cut short: goes on next run
    expect(refreshHours([{ settings: { ...on(4), enabled: false }, state: ran(9) }, { settings: on(48), state: ran(12) }], now)).toBe(36);
    expect(refreshHours([{ settings: { ...on(4), enabled: false }, state: ran(9) }], now)).toBe(IDLE_REFRESH_HOURS);
    expect(refreshHours([], now)).toBe(IDLE_REFRESH_HOURS);
  });

  it('a run records when it began and whether it finished; the pending total is left alone', () => {
    const st = { ...emptyRunState(), pending: { items: 2, series: ['x'], names: {} } };
    expect(afterNovelRun(st, now - 5000, true, now)).toMatchObject({ passStartedAt: now - 5000, passComplete: true, lastRunAt: now, pending: st.pending });
    expect(afterNovelRun(st, now, false, now).passComplete).toBe(false);
  });

  it('the footer says what runs when', () => {
    expect(intervalPhrase(24)).toBe('daily');
    expect(novelUpdatesFooter({ enabled: true, intervalHours: 6, wifiOnly: true })).toContain('checked every 6 hours at most, on Wi-Fi only');
    expect(novelUpdatesFooter({ enabled: true, intervalHours: 168, wifiOnly: false })).toContain('checked weekly at most (iOS');
    expect(novelUpdatesFooter({ enabled: false, intervalHours: 6, wifiOnly: false })).toContain('Background checks are off');
    expect(novelUpdatesFooter(null)).not.toContain('background');
  });

  it('travels in backups (the app section) and comes back on a fresh phone', async () => {
    const synced = store();
    await new SectionUpdateStore({ synced, local: store() }).setSettings('novels', { enabled: false, intervalHours: 48 });
    const data = await collectBackup({ synced, local: store() }, { ero: false });
    expect(Object.keys(data.app ?? {})).toContain('synced/novels/update-settings.json');
    const fresh = { synced: store(), local: store() };
    expect((await restoreBackup(fresh, JSON.parse(JSON.stringify(data)), 'replace')).sections).toContain('app');
    expect(await new SectionUpdateStore(fresh).settings('novels')).toMatchObject({ enabled: false, intervalHours: 48 });
  });
});
