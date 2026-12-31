/**
 * Anime's series page keeps its episode list's order (Newest first) and the Bookmarked filter per show, in the show's
 * own prefs (core anime/prefs.json), like the chapter lists of Manhwa and Web Novels: reopening the show, relaunching
 * the app, migrating it or restoring a backup brings them back. Found by the whole-app crawler's persistence check
 * (docs/qa/2026-12-11/BUTTONS.md).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { collectBackup, restoreBackup } from '../src/core/backup/sections.ts';
import { createAnimeService } from '../src/core/lazy/anime-host.ts';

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

describe('Anime episode list view per show', () => {
  it('the core keeps order and Bookmarked only while on; off removes them; other prefs stay', async () => {
    const { svc } = await animeEngine();
    await svc.prefsSet('demo-site', 'a', { audio: 'dub' });
    expect(await svc.prefsSet('demo-site', 'a', { episodesDesc: true })).toEqual({ audio: 'dub', episodesDesc: true });
    expect(await svc.prefsSet('demo-site', 'a', { bookmarkedOnly: true })).toEqual({ audio: 'dub', episodesDesc: true, bookmarkedOnly: true });
    expect(await svc.prefsSet('demo-site', 'a', { episodesDesc: 'yes' })).toEqual({ audio: 'dub', episodesDesc: true, bookmarkedOnly: true });
    expect(await svc.prefsSet('demo-site', 'a', { episodesDesc: false, bookmarkedOnly: null })).toEqual({ audio: 'dub' });
    expect(await svc.prefsGet('demo-site', 'b')).toEqual({});
  });

  it('Migrate moves it to the new show; a backup carries it to a fresh phone', async () => {
    const { svc, synced } = await animeEngine();
    await svc.libraryAdd('demo-site', { key: 'a', title: { english: 'Show a' }, ids: {}, status: 'FINISHED', episodes: 3 }, 'watching');
    await svc.prefsSet('demo-site', 'a', { episodesDesc: true, bookmarkedOnly: true });
    await svc.migrate({ from: { sourceId: 'demo-site', key: 'a' }, to: { sourceId: 'demo-site', entry: { key: 'b', title: { english: 'Show b' }, ids: {}, episodes: 3 } } });
    expect(await svc.prefsGet('demo-site', 'b')).toEqual({ episodesDesc: true, bookmarkedOnly: true });
    expect(await svc.prefsGet('demo-site', 'a')).toEqual({});
    await new Promise((r) => setTimeout(r, 20)); // the prefs file is saved without waiting
    const data = await collectBackup({ synced, local: store() }, { ero: false });
    const fresh = { synced: store(), local: store() };
    await restoreBackup(fresh, JSON.parse(JSON.stringify(data)), 'replace');
    const back = await animeEngine(fresh.synced);
    expect(await back.svc.prefsGet('demo-site', 'b')).toEqual({ episodesDesc: true, bookmarkedOnly: true });
  });

  it('the series page starts from the show’s prefs and saves each change', () => {
    const src = readFileSync(path.resolve(import.meta.dirname, '../src/ui/anime/series.tsx'), 'utf8');
    expect(src).toContain('setDesc(prefs.data.episodesDesc === true);');
    expect(src).toContain('setBookmarkedOnly(prefs.data.bookmarkedOnly === true);');
    expect(src).toContain('keepView({ episodesDesc: !desc });');
    expect(src).toContain('keepView({ bookmarkedOnly: !bookmarkedOnly });');
  });
});

describe('Anime library adult flag per season (home-server scope)', () => {
  it('is saved from the entry when added, read without a lookup, and unknown stays unknown', async () => {
    const { svc } = await animeEngine();
    await svc.libraryAdd('demo-site', { key: 'a', title: { english: 'Show a' }, ids: {}, episodes: 3, adult: false }, 'watching');
    await svc.libraryAdd('demo-site', { key: 'c', title: { english: 'Show c' }, ids: {}, episodes: 3 }, 'watching');
    expect(await svc.adultOf('demo-site', 'a', false)).toBe(false);
    expect((await svc.libraryGet()).entries.find((e) => e.key === 'a')?.adultKeys).toEqual({ a: false });
    expect(await svc.adultOf('demo-site', 'c', false)).toBeUndefined(); // never guessed without a lookup
    expect(await svc.adultOf('demo-site', 'c', true)).toBeUndefined(); // the demo site's details carry no flag
    expect(await svc.adultOf('demo-site', 'zz', true)).toBeUndefined(); // not in the library
  });
});
