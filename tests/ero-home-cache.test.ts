/**
 * ERO Home's kept pages (src/core/media/service.ts homeCached over net/result-cache.ts, 2026-12-12 speed pass): a
 * launch shows the last copy at once from the device and reads the site again underneath (net.refreshed when it
 * changed); the copy is raw, so hide rules, Hide AI-made and removed sources apply to every answer; keyed by adapter
 * version; Settings › Storage counts and clears it; capped with the oldest evicted; never in a backup; pull to refresh
 * waits for the site. Every site here is invented (*.test hosts).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import { MEDIA_FORMAT } from '../src/core/media/contract.ts';
import { createMediaAdapter, type MediaHostDeps } from '../src/core/media/host.ts';
import { HOME_STALE_MS, HOME_TTL_MS, MediaService } from '../src/core/media/service.ts';
import { collectBackup } from '../src/core/backup/sections.ts';
import { RESULTS, ResultCache } from '../src/core/net/result-cache.ts';

const NOW = Date.UTC(2026, 9, 6, 12);
const HOUR = 3_600_000;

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

/** A source whose newest post number comes from the site's answer ({ top }), 10 a page; post 3 is AI-made. */
const SRC = (id: string, version = '1.0.0') => `module.exports = { format: '${MEDIA_FORMAT}', create(ctx) {
  const NOW = ${NOW}, HOUR = ${HOUR};
  const mk = (i) => ({ id: 'p' + i, title: (i === 3 ? 'AI generated ' : 'Clip ') + i, cover: 'https://${id}.test/c/' + i + '.png', hasVideo: true,
    date: new Date(NOW - (40 - i) * HOUR).toISOString(), groups: [{ kind: 'person', id: 'a' + (i % 4), name: 'Person ' + (i % 4) }] });
  const top = async () => JSON.parse((await ctx.http.get('https://${id}.test/top')).text).top;
  const page = (t, n) => { const all = []; for (let i = t; i > 0; i--) all.push(mk(i)); return { items: all.slice((n - 1) * 10, n * 10), hasNext: n * 10 < all.length }; };
  return { id: '${id}', name: '${id}', site: 'https://${id}.test', version: '${version}', kinds: ['person'], filters: { sorts: ['newest'], type: true },
    async latest(n) { return page(await top(), n); },
    async search() { return { items: [], hasNext: false }; },
    async groups() { return { items: [], hasNext: false }; },
    async groupPosts(g, n) { return page(await top(), n); },
    async post(pid) { return { ...mk(Number(pid.slice(1))), photos: [], videos: [{ ref: 'v' }] }; },
    async resolveVideo() { return { url: 'https://${id}.test/v.mp4', type: 'mp4' }; },
  }; } };`;

interface Site {
  top: number;
  asked: number;
  /** Set: requests wait until it is called (a slow site). */
  hold: Promise<void> | null;
}

function launch(local: ReturnType<typeof store>, site: Site, clock: { t: number }, refreshed: string[]): { svc: MediaService; results: ResultCache } {
  const lib = {
    createMediaAdapter: (code: string, deps: Omit<MediaHostDeps, 'loadHtml' | 'wrapHtml' | 'aesCbcDecrypt'>, label?: string) =>
      createMediaAdapter(code, { ...deps, loadHtml: () => Promise.reject(new Error('unused')), wrapHtml: () => { throw new Error('unused'); }, aesCbcDecrypt: () => new Uint8Array() } as unknown as MediaHostDeps, label),
  };
  // No timer: kept results are written at once (the app writes them 1.5 s later).
  const results = new ResultCache({ now: () => clock.t, store: local, onRefreshed: (k) => refreshed.push(k) });
  const svc = new MediaService({
    local,
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: async (url) => {
      site.asked++;
      if (site.hold) await site.hold;
      return { status: 200, url, text: JSON.stringify({ top: site.top }), headers: {} };
    },
    getBytes: () => Promise.resolve({ status: 404, headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => clock.t,
    net: { results },
    limits: { callMs: 5000, lookupMs: 150, progressMs: 10_000, batchMs: 20 },
  });
  return { svc, results };
}

const ids = (items: { id: string }[]): string[] => items.map((x) => x.id);
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('ERO Home kept pages (launch shows the last copy, then the site)', () => {
  const keepMax = RESULTS.MAX_DISK_CHARS;
  afterEach(() => {
    RESULTS.MAX_DISK_CHARS = keepMax;
  });

  it('a relaunch answers from the device before the site does, reads it again underneath and reports the change', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 20, asked: 0, hold: null };
    const refreshed: string[] = [];
    const a = launch(local, site, clock, refreshed);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    const first = await a.svc.homeFeed('s1', 'all', 1);
    expect(ids(first.items)[0]).toBe('p20');
    expect(site.asked).toBeGreaterThan(0);
    // Within the fresh window a revisit never asks the site.
    const asked = site.asked;
    clock.t += HOME_TTL_MS - 1000;
    await a.svc.homeFeed('s1', 'all', 1);
    expect(site.asked).toBe(asked);

    // Killed and reopened an hour later; the site has a new post and is slow.
    clock.t += HOUR;
    site.top = 21;
    let release!: () => void;
    site.hold = new Promise<void>((r) => (release = r));
    const b = launch(local, site, clock, refreshed);
    const shown = await b.svc.homeFeed('s1', 'all', 1); // resolves while every site request still waits
    expect(ids(shown.items)[0]).toBe('p20');
    expect(site.asked).toBeGreaterThan(asked); // ...and the site is being read again underneath
    release();
    site.hold = null;
    for (let i = 0; i < 20 && !refreshed.length; i++) await flush();
    expect(refreshed.some((k) => k.startsWith('media:s1@1.0.0|home|'))).toBe(true);
    expect(ids((await b.svc.homeFeed('s1', 'all', 1)).items)[0]).toBe('p21');
  });

  it('older than the stale window, or after pull to refresh: the site is awaited, the copy never shown', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 20, asked: 0, hold: null };
    const a = launch(local, site, clock, []);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    await a.svc.homeFeed('s1', 'all', 1);
    clock.t += HOME_STALE_MS + 1000;
    site.top = 25;
    const b = launch(local, site, clock, []);
    expect(ids((await b.svc.homeFeed('s1', 'all', 1)).items)[0]).toBe('p25');
    site.top = 26;
    clock.t += 1000;
    expect(ids((await b.svc.homeFeed('s1', 'all', 1, { refresh: true })).items)[0]).toBe('p26');
  });

  it('hide rules and Hide AI-made apply to the kept copy at every answer; a removed source never answers', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 20, asked: 0, hold: null };
    const a = launch(local, site, clock, []);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    await a.svc.setPrefs({ hideAi: false });
    const all = await a.svc.homeFeed('s1', 'all', 2);
    expect(ids(all.items)).toContain('p3');
    const asked = site.asked;
    await a.svc.setPrefs({ hideAi: true });
    await a.svc.hide('s1', { kind: 'person', id: 'a1', name: 'Person 1' }, true);
    const kept = await a.svc.homeFeed('s1', 'all', 2);
    expect(site.asked).toBe(asked); // the same kept page...
    expect(ids(kept.items)).not.toContain('p3'); // ...without the AI-made post
    expect(kept.items.some((x) => (x.groups ?? []).some((g) => g.id === 'a1'))).toBe(false); // ...or the hidden person
    // A relaunch reads the same rules.
    clock.t += HOUR;
    const b = launch(local, site, clock, []);
    const again = await b.svc.homeFeed('s1', 'all', 1);
    expect(again.items.some((x) => (x.groups ?? []).some((g) => g.id === 'a1'))).toBe(false);
    await b.svc.remove('s1');
    await expect(b.svc.homeFeed('s1', 'all', 1)).rejects.toThrow();
  });

  it('keyed by adapter version: an updated source reads its site again', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 20, asked: 0, hold: null };
    const a = launch(local, site, clock, []);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    await a.svc.homeFeed('s1', 'all', 1);
    await a.svc.add({ code: SRC('s1', '1.0.1') }, { silent: true });
    site.top = 30;
    let release!: () => void;
    site.hold = new Promise<void>((r) => (release = r));
    let done = false;
    const p = a.svc.homeFeed('s1', 'all', 1).then((r) => ((done = true), r));
    for (let i = 0; i < 10; i++) await flush();
    expect(done).toBe(false); // the 1.0.0 copy is not answered for 1.0.1
    release();
    expect(ids((await p).items)[0]).toBe('p30');
  });

  it('counted and emptied by Settings › Storage (the result cache), capped with the oldest evicted, never in a backup', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 20, asked: 0, hold: null };
    const a = launch(local, site, clock, []);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    await a.svc.homeFeed('s1', 'all', 1);
    await a.results.flush();
    const files = [...local.files.keys()].filter((k) => k.startsWith('net/results/'));
    expect(files.length).toBeGreaterThan(0);
    expect(a.results.diskBytes()).toBeGreaterThan(0);
    const backup = JSON.stringify(await collectBackup({ local, synced: store() }, { ero: true, novels: true, manga: true, anime: true } as never));
    expect(backup).not.toContain('net/results');
    expect(backup).not.toContain('|home|');
    // Clear: nothing kept, the next launch asks the site before answering.
    a.results.clear();
    expect(a.results.diskBytes()).toBe(0);
    expect([...local.files.keys()].some((k) => k.startsWith('net/results/'))).toBe(false);
    const b = launch(local, site, { t: clock.t + HOUR }, []);
    const asked = site.asked;
    await b.svc.homeFeed('s1', 'all', 1);
    expect(site.asked).toBeGreaterThan(asked);
    // Cap: with room for about one page, writing more pages evicts the oldest.
    RESULTS.MAX_DISK_CHARS = Math.ceil(b.results.diskBytes() * 1.5) || 4000;
    const before = new Set([...local.files.keys()].filter((k) => k.startsWith('net/results/')));
    await b.svc.homeFeed('s1', 'video', 1);
    await b.svc.homeFeed('s1', 'all', 2);
    await b.results.flush();
    expect(b.results.diskBytes()).toBeLessThanOrEqual(RESULTS.MAX_DISK_CHARS);
    const after = [...local.files.keys()].filter((k) => k.startsWith('net/results/'));
    expect(after.some((k) => before.has(k))).toBe(false);
  });

  it('the Watch feed’s pages (counts: false) read only page 1: no "new" count, no visit mark', async () => {
    const local = store();
    const clock = { t: NOW };
    const site: Site = { top: 30, asked: 0, hold: null };
    const a = launch(local, site, clock, []);
    await a.svc.add({ code: SRC('s1') }, { silent: true });
    const r = await a.svc.homeFeed('s1', 'video', 1, { counts: false });
    expect(r.items.length).toBe(10);
    expect(r.fresh).toBeUndefined();
    expect(site.asked).toBe(1);
    expect(local.files.get('media/seen.json') ?? '').not.toContain('s1');
    // The grid's ask (counts on) still counts and marks.
    clock.t += 1000;
    expect((await a.svc.homeFeed('s1', 'all', 1)).fresh).toEqual({ count: 0, more: false });
  });
});

