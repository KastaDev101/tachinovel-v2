/**
 * The metadata handlers in the built core (src/core/core.ts wiring of src/core/meta): personal flavor only. AniList is
 * answered from hand-written fixtures by the native mock (tests/helpers/meta-fixtures.ts), so nothing leaves the PC.
 * Proves: meta.top / meta.lookup / meta.genres answer parsed data through the app's networking layer (a POST with
 * the app's user agent and a timeout), the second ask of the same list within the day sends no request, a 429 is the
 * plain retryable NETWORK error, and the store flavor has no such methods.
 */
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MetaMatch, MetaPage } from '../src/core/meta/contract.ts';
import { buildAll } from '../tools/build.ts';
import { META_FIXTURE, metaAsks, metaRouter } from './helpers/meta-fixtures.ts';
import { type CoreHarness, startCoreInVm } from './helpers/native-mock.ts';

const root = path.resolve(import.meta.dirname, '..');
const anilist = (core: CoreHarness) => core.requests.filter((r) => r.url.startsWith('https://graphql.anilist.co'));

describe('meta.* in the built core (personal flavor)', () => {
  let www: string;
  let core: CoreHarness;

  beforeAll(async () => {
    www = path.join(root, '.cache', 'test-www-meta-personal');
    await buildAll({ flavor: 'personal', ads: false, dev: false, outDir: www });
    core = startCoreInVm({ wwwDir: www, routes: {}, router: metaRouter() });
  }, 240_000);

  afterAll(() => core?.dispose());

  it('meta.top: Top Rated novels, parsed, through one POST with a timeout', async () => {
    const pg = await core.call<MetaPage>('meta.top', { kind: 'novel' });
    expect(pg.items.map((m) => m.title)).toEqual(['The Clockwork Heir', 'Signal From Europa', 'Pale Harbor', 'Moonlit Cartographer', 'A Story No Source Lists', 'Glass Garden Murders']);
    expect(pg.hasMore).toBe(true);
    const sent = anilist(core);
    expect(sent.length).toBe(1);
    expect(sent[0]?.method).toBe('POST');
    expect(sent[0]?.timeoutMs).toBe(20_000);
    expect(sent[0]?.headers?.['User-Agent']).toMatch(/iPhone/);
    expect(metaAsks(sent)[0]?.query).toContain('format: NOVEL');
  });

  it('the same list again within the day: answered from the cache, no request', async () => {
    const before = anilist(core).length;
    const pg = await core.call<MetaPage>('meta.top', { kind: 'novel', page: 1 });
    expect(pg.items[0]?.title).toBe('The Clockwork Heir');
    expect(anilist(core).length).toBe(before);
    // Page 2 is another ask.
    const p2 = await core.call<MetaPage>('meta.top', { kind: 'novel', page: 2 });
    expect(p2.items.map((m) => m.title)).toEqual(['Starfall Academy', 'Library of Lost Doors']);
    expect(p2.hasMore).toBe(false);
    expect(anilist(core).length).toBe(before + 1);
  });

  it('Korean manhwa with origin, lookups with recommendations, genres', async () => {
    const kr = await core.call<MetaPage>('meta.top', { kind: 'manga', origin: 'KR' });
    expect(kr.items[0]).toMatchObject({ title: 'Iron Duke', origin: 'KR', score: 90 });
    expect(metaAsks(anilist(core)).at(-1)?.variables.country).toBe('KR');
    const look = await core.call<{ candidates: MetaMatch[] }>('meta.lookup', { kind: 'manga', title: 'Crimson Blacksmith' });
    expect(look.candidates[1]?.recommendations[0]?.title).toBe('The Last Necromancer');
    const genres = await core.call<string[]>('meta.genres');
    expect(genres).toContain('Romance');
    const bad = await core.callRaw('meta.top', { kind: 'manga', origin: 'XX' });
    expect(bad.ok).toBe(false);
    expect(bad.error?.code).toBe('INVALID_ARGS');
  });

  it('a busy AniList (429): retryable NETWORK error in plain words', async () => {
    const busy = startCoreInVm({ wwwDir: www, routes: {}, router: metaRouter({ fail: { status: 429, fixture: META_FIXTURE.error429 } }) });
    try {
      const r = await busy.callRaw('meta.top', { kind: 'manga', origin: 'JP' });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('NETWORK');
      expect(r.error?.message).toBe('AniList is busy right now (too many requests). Try again in a minute.');
      expect((r.error as { reason?: string } | undefined)?.reason).toBe('rate-limited');
    } finally {
      busy.dispose();
    }
  });
});

describe('meta.* in the store flavor', () => {
  it('does not exist (no AniList requests from the store build)', async () => {
    const www = path.join(root, '.cache', 'test-www-meta-store');
    await buildAll({ flavor: 'store', ads: false, dev: false, outDir: www });
    const core = startCoreInVm({ wwwDir: www, routes: {}, router: metaRouter() });
    try {
      const r = await core.callRaw('meta.top', { kind: 'novel' });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('UNKNOWN_METHOD');
      expect(anilist(core).length).toBe(0);
    } finally {
      core.dispose();
    }
  }, 240_000);
});
