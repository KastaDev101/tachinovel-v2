/**
 * Self-healing sources (src/ui/heal, src/core/heal): the health / backoff state machine, what an error says about its
 * source, the confident-match rule, the "Fixed for You" notes, the engine (hide → quiet re-test → back, site checks,
 * moving a dead series with Undo, never twice), the move and its Undo on the Manhwa demo provider (progress kept), and
 * the core's pieces (update-check skip lists, gone-series signals, manga.migrate undoable + manga.migrateUndo,
 * manga.probe, manga.clearCheck, the update check's onUnitError). Demo and in-memory fake sources only, never a site.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { FileStore } from '@v1/shared/contracts/platform.ts';
import * as lib from '../src/core/lazy/manga-host.ts';
import { HealStore, seriesGoneError } from '../src/core/heal/store.ts';
import { MangaService, type MangaServiceDeps } from '../src/core/manga/service.ts';
import { HealEngine, RETRY_MOVE_MS, type LibItem, type SectionAdapter, type SourceRefs } from '../src/ui/heal/engine.ts';
import { brokenForDays, classifyError, EPISODE_MS, HIDE_EPISODES, MOVE_AFTER_MS, recordOutcome, RETEST_MS, retestDelay, retestDue, seriesGone, type SourceHealth } from '../src/ui/heal/health.ts';
import { confidentMatch, type MatchCandidate } from '../src/ui/heal/match.ts';
import { addNote, type HealNote, markUndone, noteAction, noteText, unseenCount } from '../src/ui/heal/notes.ts';
import type { SeenCall } from '../src/ui/heal/state.ts';
import { DEMO_HEALTH_KEY, demoCall, resetDemo } from '../src/ui/manga/demo.ts';
import type { MangaChapter, MangaLibrary, MangaListPage } from '../src/ui/manga/types.ts';

const T0 = Date.UTC(2026, 11, 31, 12);
const fail = (reason?: string) => ({ ok: false as const, kind: 'source' as const, ...(reason ? { reason } : {}) });
const tick = (): Promise<void> => new Promise((res) => setTimeout(res, 0));

// ---------------------------------------------------------------- health.ts

describe('health: failures, hiding, backoff, back', () => {
  it('failures close together are one episode; the second episode hides the source', () => {
    let { rec, event } = recordOutcome(undefined, fail(), T0);
    expect(event).toBeNull();
    expect(rec).toMatchObject({ episodes: 1, firstFailAt: T0, nextCheckAt: T0 + RETEST_MS[0]! });
    // A Browse load asks several times: still one episode.
    ({ rec, event } = recordOutcome(rec, fail(), T0 + 5_000));
    expect(rec?.episodes).toBe(1);
    expect(event).toBeNull();
    ({ rec, event } = recordOutcome(rec, fail(), T0 + 5_000 + EPISODE_MS + 1));
    expect(HIDE_EPISODES).toBe(2);
    expect(event).toBe('hidden');
    expect(rec).toMatchObject({ episodes: 2, hiddenAt: T0 + 5_000 + EPISODE_MS + 1, firstFailAt: T0 });
  });

  it('a site that says it is gone (site-gone, parked, tls) hides at once; one that works again comes back', () => {
    const { rec, event } = recordOutcome(undefined, fail('site-gone'), T0);
    expect(event).toBe('hidden');
    expect(recordOutcome(rec, { ok: true }, T0 + 1)).toEqual({ rec: undefined, event: 'back' });
    // Not hidden yet: a success just clears it.
    expect(recordOutcome(recordOutcome(undefined, fail(), T0).rec, { ok: true }, T0 + 1)).toEqual({ rec: undefined, event: null });
  });

  it('re-tests back off and are due from the last failure; days hidden = move its series', () => {
    expect(RETEST_MS.map((_, i) => retestDelay(i + 1))).toEqual([...RETEST_MS]);
    expect(retestDelay(99)).toBe(RETEST_MS[RETEST_MS.length - 1]);
    for (let i = 1; i < RETEST_MS.length; i++) expect(RETEST_MS[i]!).toBeGreaterThan(RETEST_MS[i - 1]!);
    const rec = recordOutcome(undefined, fail('site-gone'), T0).rec as SourceHealth;
    expect(retestDue(rec, T0 + RETEST_MS[0]! - 1)).toBe(false);
    expect(retestDue(rec, T0 + RETEST_MS[0]!)).toBe(true);
    expect(brokenForDays(rec, T0 + MOVE_AFTER_MS - 1)).toBe(false);
    expect(brokenForDays(rec, T0 + MOVE_AFTER_MS)).toBe(true);
    expect(brokenForDays(recordOutcome(undefined, fail(), T0).rec, T0 + 9 * MOVE_AFTER_MS)).toBe(false);
  });

  it('what an error says about its source', () => {
    expect(classifyError({ code: 'NETWORK', reason: 'site-down', message: 'The site isn’t answering' })).toMatchObject({ ok: false, kind: 'source', reason: 'site-down' });
    expect(classifyError({ code: 'PLUGIN', reason: 'layout-changed' })).toMatchObject({ kind: 'source' });
    expect(classifyError({ code: 'TIMEOUT' })).toMatchObject({ kind: 'source' });
    expect(classifyError({ code: 'CLOUDFLARE', message: 'check' })).toMatchObject({ kind: 'check', reason: 'bot-check' });
    expect(classifyError({ code: 'NETWORK', reason: 'blocked' })).toMatchObject({ kind: 'check' });
    // Never the source's fault.
    expect(classifyError({ code: 'NETWORK', offline: true })).toBeNull();
    expect(classifyError({ code: 'NETWORK', message: 'The Internet connection appears to be offline.' })).toBeNull();
    expect(classifyError({ code: 'NETWORK' }, false)).toBeNull();
    for (const code of ['NOT_FOUND', 'LOCKED', 'INVALID_ARGS', 'UNKNOWN_METHOD', 'STORAGE']) expect(classifyError({ code })).toBeNull();
    expect(classifyError({ code: 'PLUGIN', reason: 'rate-limited' })).toBeNull();
    expect(classifyError({ code: 'LOCKED', reason: 'needs-account' })).toBeNull();
    expect(classifyError(new Error('cancelled'))).toBeNull();
    // A series gone from its source vs the source itself not installed.
    expect(seriesGone({ code: 'NOT_FOUND', message: 'Not on the site anymore' })).toBe(true);
    expect(seriesGone({ code: 'NOT_FOUND', message: 'This manga source is not installed' })).toBe(false);
    expect(seriesGone({ code: 'NETWORK' })).toBe(false);
  });
});

// ---------------------------------------------------------------- match.ts

describe('confident match', () => {
  const from = { title: 'Return of the Hunter', author: 'Author K.', count: 120 };
  const c = (sourceId: string, key: string, title: string, count?: number, author?: string): MatchCandidate => ({ sourceId, key, title, ...(count !== undefined ? { count } : {}), ...(author ? { author } : {}) });

  it('same title and a close chapter count: moved', () => {
    expect(confidentMatch(from, [c('b', 'x', 'Return of the Hunter', 118)])).toMatchObject({ why: 'ok', match: { sourceId: 'b', key: 'x' } });
  });
  it('never without both chapter counts, never with a far count, never a sequel or another author', () => {
    expect(confidentMatch({ ...from, count: undefined }, [c('b', 'x', 'Return of the Hunter', 120)]).why).toBe('no-count');
    expect(confidentMatch(from, [c('b', 'x', 'Return of the Hunter')]).match).toBeNull();
    expect(confidentMatch(from, [c('b', 'x', 'Return of the Hunter', 40)]).match).toBeNull();
    expect(confidentMatch(from, [c('b', 'x', 'Return of the Hunter 2', 120)]).match).toBeNull();
    expect(confidentMatch({ ...from, author: 'Kim Daeho' }, [c('b', 'x', 'Return of the Hunter', 120, 'Park Minsoo')]).match).toBeNull();
  });
  it('two candidates on one source: it can’t tell, that source is out; the best of the clear ones wins', () => {
    const two = [c('b', 'x', 'Return of the Hunter', 120), c('b', 'y', 'Return of the Hunter', 119)];
    expect(confidentMatch(from, two)).toEqual({ match: null, why: 'ambiguous' });
    expect(confidentMatch(from, [...two, c('d', 'z', 'Return of the Hunter', 125), c('e', 'w', 'Return of the Hunter', 120)]).match).toMatchObject({ sourceId: 'e' });
  });
});

// ---------------------------------------------------------------- notes.ts

describe('Fixed for You notes', () => {
  const base = { section: 'manga' as const, sourceId: 'a', sourceName: 'site 1' };
  const note = (kind: HealNote['kind'], at: number, extra: Partial<HealNote> = {}): HealNote => ({ id: `${kind}${at}`, at, kind, ...base, ...extra });

  it('says exactly what happened', () => {
    expect(noteText(note('moved', 1, { title: 'Solo Hunter', to: { sourceId: 'b', sourceName: 'site 2', key: 'k', title: 'Solo Hunter' } }))).toBe('Moved “Solo Hunter” from site 1 to site 2 (progress kept)');
    expect(noteText(note('undone', 1, { title: 'Solo Hunter' }))).toBe('Moved “Solo Hunter” back to site 1');
    expect(noteText(note('unmatched', 1, { title: 'Solo Hunter' }))).toBe('Couldn’t find “Solo Hunter” on another source. Tap to choose one.');
    expect(noteText(note('hidden', 1))).toBe('site 1 is down, hidden from Browse until it’s back');
    expect(noteText(note('back', 1))).toBe('site 1 works again and is back in Browse');
    expect(noteText(note('check', 1))).toBe('site 1 wants a quick site check. Tap to open it.');
  });

  it('one down/back line per source, one choose line per series, newest first; Undo once', () => {
    let list = addNote([], note('hidden', 1));
    list = addNote(list, note('check', 2));
    list = addNote(list, note('back', 3));
    expect(list.map((n) => n.kind)).toEqual(['back', 'check']);
    expect(noteAction(list[1]!)).toBeNull(); // its check went with "back"
    list = addNote(list, note('unmatched', 4, { key: 's1', title: 'T' }));
    expect(noteAction(list[0]!)).toBe('choose');
    list = addNote(list, note('moved', 5, { key: 's1', title: 'T', undo: { x: 1 } }));
    expect(list.filter((n) => n.kind === 'unmatched')).toHaveLength(0);
    expect(noteAction(list[0]!)).toBe('undo');
    list = markUndone(list, list[0]!.id, 6);
    expect(list[0]).toMatchObject({ kind: 'undone', at: 6 });
    expect(list[0]?.undo).toBeUndefined();
    expect(noteAction(list[0]!)).toBeNull();
    expect(unseenCount(list, 2)).toBe(2);
  });
});

// ---------------------------------------------------------------- the engine

interface FakeSection {
  adapter: SectionAdapter;
  calls: string[];
  /** Sources whose probe fails (and how). */
  down: Map<string, unknown>;
  lib: LibItem[];
  /** sourceId -> search results */
  results: Record<string, MatchCandidate[]>;
  moved: { from: LibItem; to: MatchCandidate }[];
  undone: unknown[];
  chosen: string[];
  verifyPasses: boolean;
}

function fakeSection(area: 'manga' | 'novels', refs: SourceRefs, withMoves = true): FakeSection {
  const f: FakeSection = { calls: [], down: new Map(), lib: [], results: {}, moved: [], undone: [], chosen: [], verifyPasses: true, adapter: undefined as unknown as SectionAdapter };
  f.adapter = {
    area,
    ready: () => true,
    sources: () => Promise.resolve(refs),
    probe: (id) => {
      f.calls.push(`probe ${id}`);
      const err = f.down.get(id);
      // The app's wire errors are plain objects ({code, reason, message}), like the bridge's.
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
      return err ? Promise.reject(err) : Promise.resolve({ ok: true });
    },
    clearCheck: (id) => {
      f.calls.push(`clear ${id}`);
      return Promise.resolve(true);
    },
    verify: (id) => {
      f.calls.push(`verify ${id}`);
      if (f.verifyPasses) f.down.delete(id);
      return Promise.resolve(f.verifyPasses);
    },
    ...(withMoves
      ? {
          moves: {
            library: () => Promise.resolve(f.lib),
            search: (id, title) => {
              f.calls.push(`search ${id} ${title}`);
              return Promise.resolve(f.results[id] ?? []);
            },
            count: () => Promise.resolve(undefined),
            move: (from, to) => {
              f.moved.push({ from, to });
              return Promise.resolve({ token: from.key });
            },
            undo: (t) => {
              f.undone.push(t);
              return Promise.resolve();
            },
            choose: (from) => f.chosen.push(from.key),
          },
        }
      : {}),
  };
  return f;
}

function engine(sections: FakeSection[], stored: { text: string | null } = { text: null }) {
  let now = T0;
  const core: { method: string; args: unknown }[] = [];
  const published: { hidden: Record<string, string[]>; unseen: number }[] = [];
  const e = new HealEngine({
    now: () => now,
    read: () => stored.text,
    write: (t) => {
      stored.text = t;
    },
    adapters: sections.map((s) => s.adapter),
    core: (method, args) => {
      core.push({ method, args });
      return Promise.resolve(method === 'heal.signals.take' ? { signals: [] } : {});
    },
    publish: (hidden, unseen) => published.push({ hidden: { ...hidden }, unseen }),
  });
  return { e, core, published, stored, at: (t: number) => (now = t), get now() {
    return now;
  } };
}

const down = { code: 'NETWORK', reason: 'site-down', message: 'The site isn’t answering' };
const seen = (method: string, args: unknown, error: unknown, at: number): SeenCall => ({ method, args, error, online: true, at });

describe('engine: a source that keeps failing', () => {
  const refs = { all: [{ id: 'a', name: 'site 1' }, { id: 'b', name: 'site 2' }], on: [{ id: 'a', name: 'site 1' }, { id: 'b', name: 'site 2' }] };

  it('is hidden (Browse + update checks), re-tested quietly with backoff, and comes back by itself', async () => {
    const s = fakeSection('manga', refs);
    const h = engine([s]);
    s.down.set('a', down);
    h.e.observe(seen('manga.list', { sourceId: 'a', page: 1 }, down, T0));
    h.at(T0 + EPISODE_MS + 1);
    h.e.observe(seen('manga.list', { sourceId: 'a', page: 1 }, down, h.now));
    await tick();
    expect(h.published.at(-1)?.hidden.manga).toEqual(['a']);
    expect(h.core).toContainEqual({ method: 'heal.skip.set', args: { section: 'manga', ids: ['a'] } });
    expect(h.e.notes().map(noteText)).toEqual(['site 1 is down, hidden from Browse until it’s back']);
    expect(h.e.unseen()).toBe(1);
    // Not due yet: no probe.
    await h.e.tick();
    expect(s.calls.filter((c) => c.startsWith('probe'))).toEqual([]);
    // Due: still down, the next one waits longer.
    h.at(h.now + RETEST_MS[1]!);
    await h.e.tick();
    expect(s.calls.filter((c) => c.startsWith('probe'))).toEqual(['probe a']);
    const next = h.e.health('manga', 'a')?.nextCheckAt ?? 0;
    expect(next - h.now).toBeGreaterThan(RETEST_MS[1]!);
    // It works again: back, in Browse and update checks again.
    s.down.delete('a');
    h.at(next);
    await h.e.tick();
    await tick();
    expect(h.e.health('manga', 'a')).toBeUndefined();
    expect(h.published.at(-1)?.hidden.manga).toEqual([]);
    expect(h.core.filter((c) => c.method === 'heal.skip.set').at(-1)).toEqual({ method: 'heal.skip.set', args: { section: 'manga', ids: [] } });
    expect(h.e.notes().map(noteText)).toEqual(['site 1 works again and is back in Browse']);
  });

  it('a screen call that worked doesn’t clear it on its own (a cached answer could): the uncached re-test runs and decides', async () => {
    const s = fakeSection('manga', refs);
    const h = engine([s]);
    s.down.set('a', down);
    h.e.observe(seen('manga.list', { sourceId: 'a' }, down, T0));
    h.e.observe(seen('manga.list', { sourceId: 'a' }, null, T0 + 10));
    await tick();
    expect(s.calls).toEqual(['probe a']);
    expect(h.e.health('manga', 'a')?.episodes).toBe(1);
    s.down.delete('a');
    h.e.observe(seen('manga.list', { sourceId: 'a' }, null, T0 + 20));
    await tick();
    expect(h.e.health('manga', 'a')).toBeUndefined();
  });

  it('offline, rate limits and locked chapters never count', async () => {
    const s = fakeSection('manga', refs);
    const h = engine([s]);
    h.e.observe({ ...seen('manga.list', { sourceId: 'a' }, { code: 'NETWORK' }, T0), online: false });
    h.e.observe(seen('manga.list', { sourceId: 'a' }, { code: 'PLUGIN', reason: 'rate-limited' }, T0 + EPISODE_MS * 2));
    h.e.observe(seen('manga.chapters', { sourceId: 'a', key: 's1' }, { code: 'LOCKED' }, T0 + EPISODE_MS * 4));
    await tick();
    expect(h.e.health('manga', 'a')).toBeUndefined();
  });

  it('a site check: the hidden web view goes first, then the source is asked again; only then one note asks, and its tap opens the check', async () => {
    const s = fakeSection('manga', refs);
    const h = engine([s]);
    const check = { code: 'CLOUDFLARE', reason: 'bot-check', message: 'check' };
    s.down.set('a', check);
    h.e.observe(seen('manga.list', { sourceId: 'a' }, check, T0));
    await tick();
    await tick();
    expect(s.calls.slice(0, 2)).toEqual(['clear a', 'probe a']);
    expect(h.e.notes()).toEqual([]);
    // Still blocked on the next episode: hidden, and asked once.
    h.at(T0 + RETEST_MS[0]!);
    await h.e.tick();
    await tick();
    expect(h.e.notes().map(noteText)).toEqual(['site 1 wants a quick site check. Tap to open it.']);
    h.at(h.now + RETEST_MS[1]! + 1);
    await h.e.tick();
    await tick();
    expect(h.e.notes().filter((n) => n.kind === 'check')).toHaveLength(1);
    // The tap: the visible check passes, the source answers, it's back.
    const id = h.e.notes()[0]!.id;
    expect(await h.e.check('manga', 'a', id)).toBe(true);
    expect(s.calls).toContain('verify a');
    expect(h.e.health('manga', 'a')).toBeUndefined();
  });

  it('kept across launches and restores (the saved state), and the core is told its skip list again', async () => {
    const s = fakeSection('manga', refs);
    const h = engine([s]);
    h.e.outcome('manga', 'a', fail('site-gone'));
    await tick();
    h.e.flush();
    const again = engine([fakeSection('manga', refs)], h.stored);
    expect(again.e.hiddenList().map((x) => [x.area, x.sourceId, x.name])).toEqual([['manga', 'a', 'site 1']]);
    again.e.syncCore();
    expect(again.core).toContainEqual({ method: 'heal.skip.set', args: { section: 'manga', ids: ['a'] } });
  });
});

describe('engine: a library series that is gone', () => {
  const refs = { all: [{ id: 'a', name: 'site 1' }, { id: 'b', name: 'site 2' }, { id: 'c', name: 'site 3' }], on: [{ id: 'a', name: 'site 1' }, { id: 'b', name: 'site 2' }, { id: 'c', name: 'site 3' }] };
  const item: LibItem = { sourceId: 'a', key: 's1', title: 'Solo Hunter', author: 'Author K.', count: 80 };

  it('not found on its source → found on another (same title, close count) → moved, noted, Undo puts it back and it is never moved again', async () => {
    const s = fakeSection('manga', refs);
    s.lib = [item];
    s.results = { b: [{ sourceId: 'b', key: 'x', title: 'Solo Hunter', author: 'Author K.', count: 81 }], c: [{ sourceId: 'c', key: 'y', title: 'Solo Hunter: Origins', count: 80 }] };
    const h = engine([s]);
    h.e.observe(seen('manga.details', { sourceId: 'a', key: 's1' }, { code: 'NOT_FOUND', message: 'Not on the site anymore' }, T0));
    // A series gone is not the source failing.
    expect(h.e.health('manga', 'a')).toBeUndefined();
    await h.e.tick(true);
    expect(s.moved).toHaveLength(1);
    expect(s.moved[0]?.from).toEqual(item);
    expect(s.moved[0]?.to).toMatchObject({ sourceId: 'b', key: 'x' });
    const n = h.e.notes()[0]!;
    expect(noteText(n)).toBe('Moved “Solo Hunter” from site 1 to site 2 (progress kept)');
    expect(noteAction(n)).toBe('undo');
    await h.e.undo(n.id);
    expect(s.undone).toEqual([{ token: 's1' }]);
    expect(noteText(h.e.notes()[0]!)).toBe('Moved “Solo Hunter” back to site 1');
    expect(h.e.unseen()).toBe(0);
    // Still not found later: the owner chose to keep it there.
    h.e.observe(seen('manga.chapters', { sourceId: 'a', key: 's1' }, { code: 'NOT_FOUND', message: 'Not on the site anymore' }, T0 + 1));
    h.at(T0 + RETRY_MOVE_MS + 1);
    await h.e.tick(true);
    expect(s.moved).toHaveLength(1);
  });

  it('no confident match: a "tap to choose" note that opens Migrate; tried again only days later', async () => {
    const s = fakeSection('manga', refs);
    s.lib = [item];
    s.results = { b: [{ sourceId: 'b', key: 'x', title: 'Solo Hunter', count: 20 }] };
    const h = engine([s]);
    h.e.observe(seen('manga.details', { sourceId: 'a', key: 's1' }, { code: 'NOT_FOUND', message: 'gone' }, T0));
    await h.e.tick(true);
    expect(s.moved).toEqual([]);
    const n = h.e.notes()[0]!;
    expect(noteText(n)).toBe('Couldn’t find “Solo Hunter” on another source. Tap to choose one.');
    h.e.choose(n.id);
    expect(s.chosen).toEqual(['s1']);
    const searches = s.calls.filter((c) => c.startsWith('search')).length;
    h.e.observe(seen('manga.details', { sourceId: 'a', key: 's1' }, { code: 'NOT_FOUND', message: 'gone' }, T0 + 10));
    h.at(T0 + 60_000 * 20);
    await h.e.tick(true);
    expect(s.calls.filter((c) => c.startsWith('search')).length).toBe(searches);
  });

  it('a source removed, or hidden for days, moves its series too; the broken and the same source are never targets', async () => {
    const s = fakeSection('manga', { all: refs.all.filter((x) => x.id !== 'a'), on: refs.on.filter((x) => x.id !== 'a') });
    s.lib = [item];
    s.results = { b: [{ sourceId: 'b', key: 'x', title: 'Solo Hunter', count: 80 }] };
    const h = engine([s]);
    await h.e.tick(true);
    expect(s.moved.map((m) => m.to.sourceId)).toEqual(['b']);

    const s2 = fakeSection('manga', refs);
    s2.lib = [item];
    s2.results = { b: [{ sourceId: 'b', key: 'x', title: 'Solo Hunter', count: 80 }], c: [{ sourceId: 'c', key: 'z', title: 'Solo Hunter', count: 80 }] };
    const h2 = engine([s2]);
    h2.e.outcome('manga', 'a', fail('site-gone'));
    h2.e.outcome('manga', 'b', fail('site-gone'));
    await tick();
    s2.down.set('a', down);
    s2.down.set('b', down);
    await h2.e.tick(true);
    expect(s2.moved).toEqual([]); // hidden, but not for days yet
    h2.at(T0 + MOVE_AFTER_MS + 1);
    await h2.e.tick(true);
    expect(s2.moved.map((m) => m.to.sourceId)).toEqual(['c']);
    expect(s2.calls.some((c) => c.startsWith('search a') || c.startsWith('search b'))).toBe(false);
  });
});

// ---------------------------------------------------------------- the move on the Manhwa demo provider

describe('the move and its Undo on the Manhwa demo (progress kept)', () => {
  const mem = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
  beforeEach(() => {
    mem.clear();
    resetDemo();
  });

  it('a gone demo series moves to the demo source that has it, reads and categories kept; Undo brings everything back', async () => {
    const before = (await demoCall<MangaLibrary>('manga.library.get')).entries.find((e) => e.sourceId === 'demo-webtoon' && e.key === 's0')!;
    const readBefore = (await demoCall<MangaChapter[]>('manga.chapters', { sourceId: 'demo-webtoon', key: 's0' })).filter((c) => c.read).map((c) => c.number);
    expect(readBefore.length).toBeGreaterThan(0);
    mem.set(DEMO_HEALTH_KEY, JSON.stringify({ gone: ['demo-webtoon:s0'] }));
    await expect(demoCall('manga.details', { sourceId: 'demo-webtoon', key: 's0' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // The same series turns up on Demo Manga's search (the call the engine makes), with its chapter count.
    const found = await demoCall<MangaListPage>('manga.list', { sourceId: 'demo-manga', page: 1, query: before.title });
    const twin = found.items.find((i) => i.key === 'm-demo-webtoon-s0')!;
    expect(confidentMatch({ title: before.title, author: before.author, count: before.chapterCount }, [{ sourceId: 'demo-manga', key: twin.key, title: twin.title, author: twin.author, count: twin.chapterCount }]).why).toBe('ok');
    // A down source fails every call like a site that stopped answering.
    mem.set(DEMO_HEALTH_KEY, JSON.stringify({ gone: ['demo-webtoon:s0'], down: ['demo-color'] }));
    await expect(demoCall('manga.probe', { sourceId: 'demo-color' })).rejects.toMatchObject({ code: 'NETWORK', reason: 'site-down' });

    const r = await demoCall<{ undo?: unknown; entry?: { categoryIds: string[] } }>('manga.migrate', { from: { sourceId: 'demo-webtoon', key: 's0', title: before.title }, to: { sourceId: 'demo-manga', key: twin.key, title: twin.title }, undoable: true });
    expect(r.entry?.categoryIds).toEqual(before.categoryIds);
    expect(r.undo).toBeDefined();
    const moved = await demoCall<MangaChapter[]>('manga.chapters', { sourceId: 'demo-manga', key: twin.key });
    expect(moved.filter((c) => c.read).map((c) => c.number)).toEqual(readBefore);
    const lib = (await demoCall<MangaLibrary>('manga.library.get')).entries.map((e) => `${e.sourceId}:${e.key}`);
    expect(lib).toContain('demo-manga:m-demo-webtoon-s0');
    expect(lib).not.toContain('demo-webtoon:s0');

    await demoCall('manga.migrateUndo', { undo: r.undo });
    const back = (await demoCall<MangaLibrary>('manga.library.get')).entries;
    expect(back.find((e) => e.sourceId === 'demo-webtoon' && e.key === 's0')?.categoryIds).toEqual(before.categoryIds);
    expect(back.some((e) => e.sourceId === 'demo-manga' && e.key === twin.key)).toBe(false);
    mem.set(DEMO_HEALTH_KEY, '{}');
    const readAfter = (await demoCall<MangaChapter[]>('manga.chapters', { sourceId: 'demo-webtoon', key: 's0' })).filter((c) => c.read).map((c) => c.number);
    expect(readAfter).toEqual(readBefore);
  });
});

// ---------------------------------------------------------------- the core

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
    remove: (p) => {
      files.delete(p);
    },
    move: () => undefined,
    list: (dir) => [...files.keys()].filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes('/')).map((k) => k.slice(dir.length + 1)),
    size: () => 0,
    modifiedAt: () => 0,
    mkdirp: () => undefined,
    absolute: (p) => `/mem/${p}`,
  };
}

/** A fake JS manga source (no site: everything answered in memory). `gone`: series keys it no longer has. */
const jsSource = (id: string, keys: Record<string, string>, gone: string[] = []): string => `module.exports = { format: 'tachinovel-manga/1', create(ctx) { var calls = 0; return {
  id: '${id}', name: '${id}', site: 'https://${id}.test', version: '1.0', lang: 'en', adult: false,
  async popular() { calls++; return { items: [{ key: 'p' + calls, title: 'P' }], hasNext: false }; },
  async latest() { return { items: [], hasNext: false }; },
  async search(q) { return { items: [], hasNext: false }; },
  async details(key) { if (${JSON.stringify(gone)}.indexOf(key) >= 0) throw new Error('NOT_FOUND: gone'); return { key, title: ${JSON.stringify(keys)}[key] || key, genres: [], status: 'ongoing' }; },
  async chapters(key) { if (${JSON.stringify(gone)}.indexOf(key) >= 0) throw new Error('NOT_FOUND: gone'); return [{ key: key + '-3', name: 'Chapter 3', number: 3 }, { key: key + '-2', name: 'Chapter 2', number: 2 }, { key: key + '-1', name: 'Chapter 1', number: 1 }]; },
  async pages() { return []; },
}; } };`;

function mangaCore() {
  const warmed: string[] = [];
  let now = T0;
  const deps = {
    local: store(),
    synced: store(),
    loadLib: () => Promise.resolve(lib),
    get: () => Promise.resolve({ status: 404, url: '', text: '', headers: {} }),
    getBytes: () => Promise.resolve({ status: 404, url: '', headers: {}, base64: '' }),
    pickFile: () => Promise.resolve(null),
    readAbsolute: () => null,
    readAbsoluteBase64: () => null,
    confirm: () => Promise.resolve(true),
    log: () => undefined,
    now: () => (now += 1000),
    cookie: () => '',
    warmBrowser: (url: string) => {
      warmed.push(url);
      return Promise.resolve();
    },
    solveChallenge: () => Promise.resolve(true),
  } as unknown as MangaServiceDeps;
  return { svc: new MangaService(deps), warmed };
}

describe('core: skip lists, gone signals, undoable moves, probe, hidden check', () => {
  it('HealStore keeps the update checks’ skip lists and hands the gone signals over once', async () => {
    const local = store();
    const h = new HealStore(local);
    expect(await h.skipped('manga')).toEqual([]);
    expect(await h.setSkipped('manga', ['b', 'a', 'a', 7])).toEqual({ section: 'manga', ids: ['a', 'b'] });
    await expect(h.setSkipped('anime', [])).rejects.toMatchObject({ code: 'INVALID_ARGS' });
    expect(await new HealStore(local).skipped('manga')).toEqual(['a', 'b']);
    await h.signal({ section: 'manga', sourceId: 'a', key: 's1' }, T0);
    await h.signal({ section: 'manga', sourceId: 'a', key: 's1' }, T0 + 1);
    expect((await h.take()).signals).toEqual([{ section: 'manga', sourceId: 'a', key: 's1', at: T0 }]);
    expect((await h.take()).signals).toEqual([]);
    expect(seriesGoneError({ code: 'NOT_FOUND', reason: 'not-found', message: 'Not on the site anymore' })).toBe(true);
    expect(seriesGoneError({ code: 'NOT_FOUND', message: 'This manga source is not installed' })).toBe(false);
  });

  it('manga.migrate undoable → manga.migrateUndo: progress, read marks, bookmarks, categories, history back; the target out again', async () => {
    const { svc } = mangaCore();
    await svc.add({ code: jsSource('test.old', { s1: 'Moon Tower' }) });
    await svc.add({ code: jsSource('test.new', { t1: 'Moon Tower' }) });
    const s1 = { key: 's1', title: 'Moon Tower' };
    await svc.libraryAdd('test.old', s1, ['Reading']);
    const list = await svc.chapters('test.old', s1);
    await svc.progressMark('test.old', 's1', [list[2]!], true);
    await svc.bookmarksSet('test.old', 's1', [list[1]!.key], true);
    await svc.progressSet({ sourceId: 'test.old', key: 's1', chapter: list[1]!, page: 4, pages: 10 });
    const progBefore = await svc.progressGet('test.old', 's1');
    const histBefore = await svc.historyList();

    const r = await svc.migrate({ from: { sourceId: 'test.old', key: 's1', title: 'Moon Tower' }, to: { sourceId: 'test.new', manga: { key: 't1', title: 'Moon Tower' } }, undoable: true });
    expect(r.undo).toBeDefined();
    expect((await svc.libraryGet()).entries.map((e) => `${e.sourceId}:${e.key}`)).toEqual(['test.new:t1']);
    const moved = await svc.chapters('test.new', { key: 't1', title: 'Moon Tower' });
    expect(moved.filter((c) => c.read).map((c) => c.number)).toEqual([1]);
    expect(moved.filter((c) => c.bookmarked).map((c) => c.number)).toEqual([2]);

    expect(await svc.migrateUndo({ undo: JSON.parse(JSON.stringify(r.undo)) })).toEqual({ restored: true });
    const after = await svc.libraryGet();
    expect(after.entries.map((e) => `${e.sourceId}:${e.key}`)).toEqual(['test.old:s1']);
    expect(after.entries[0]?.categories).toEqual(['Reading']);
    expect(await svc.progressGet('test.old', 's1')).toEqual(progBefore);
    expect(await svc.progressGet('test.new', 't1')).toEqual({ chapters: {} });
    expect((await svc.historyList()).map((x) => `${x.sourceId}:${x.key}:${x.chapterKey}`)).toEqual(histBefore.map((x) => `${x.sourceId}:${x.key}:${x.chapterKey}`));
    await expect(svc.migrateUndo({ undo: { nope: 1 } })).rejects.toMatchObject({ code: 'INVALID_ARGS' });
  });

  it('Undo carries back chapters read on the new source after the move (by chapter number), even while the old source is gone', async () => {
    for (const oldStaysInstalled of [true, false]) {
      const { svc } = mangaCore();
      await svc.add({ code: jsSource('test.old', { s1: 'Moon Tower' }) });
      await svc.add({ code: jsSource('test.new', { t1: 'Moon Tower' }) });
      const s1 = { key: 's1', title: 'Moon Tower' };
      await svc.libraryAdd('test.old', s1, []);
      await svc.progressMark('test.old', 's1', [(await svc.chapters('test.old', s1))[2]!], true);
      const r = await svc.migrate({ from: { sourceId: 'test.old', key: 's1', title: 'Moon Tower' }, to: { sourceId: 'test.new', manga: { key: 't1', title: 'Moon Tower' } }, undoable: true });
      // Read on the new source after the move: chapter 2 (key t1-2 there, s1-2 back home).
      const moved = await svc.chapters('test.new', { key: 't1', title: 'Moon Tower' });
      await svc.progressMark('test.new', 't1', [moved.find((c) => c.number === 2)!], true);
      const code = jsSource('test.old', { s1: 'Moon Tower' });
      if (!oldStaysInstalled) await svc.remove('test.old');
      await svc.migrateUndo({ undo: JSON.parse(JSON.stringify(r.undo)) });
      if (!oldStaysInstalled) await svc.add({ code });
      const back = await svc.chapters('test.old', s1);
      expect(back.filter((c) => c.read).map((c) => c.number).sort()).toEqual([1, 2]);
      expect(Object.keys((await svc.progressGet('test.old', 's1')).chapters).sort()).toEqual(['s1-1', 's1-2']);
      expect(await svc.progressGet('test.new', 't1')).toEqual({ chapters: {} });
    }
  });

  it('manga.probe asks the source itself; manga.clearCheck loads its page in the hidden web view', async () => {
    const { svc, warmed } = mangaCore();
    await svc.add({ code: jsSource('test.old', {}) });
    expect(await svc.probe('test.old')).toEqual({ ok: true });
    expect(await svc.clearCheck('test.old')).toEqual({ ran: true });
    expect(warmed).toEqual(['https://test.old.test']);
    expect(await svc.clearCheck('test.unknown')).toEqual({ ran: false });
  });

  it('the update check reports a series its source no longer has (onUnitError), for the UI to move', async () => {
    const { svc } = mangaCore();
    await svc.add({ code: jsSource('test.old', { s1: 'A', s2: 'B' }, ['s2']) });
    await svc.libraryAdd('test.old', { key: 's1', title: 'A' }, []);
    await svc.libraryAdd('test.old', { key: 's2', title: 'B' }, []);
    const errs: { key: string; code: unknown }[] = [];
    const r = await svc.runUpdateCheck({ onUnitError: (_sid, key, err) => errs.push({ key, code: (err as { code?: unknown }).code }) });
    expect(r.failed).toBe(1);
    expect(errs).toEqual([{ key: 's2', code: 'NOT_FOUND' }]);
    expect(seriesGoneError(errs[0] && { code: errs[0].code, message: 'Not on the site anymore (gone)' })).toBe(true);
    // Sources the UI found broken are skipped like the ones turned off.
    const skipped = await svc.runUpdateCheck({ disabled: new Set(['test.old']) });
    expect(skipped.checked).toBe(0);
  });
});
