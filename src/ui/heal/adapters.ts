/**
 * Self-healing sources: how the engine reaches each section (www/ui-heal.js).
 *   Web Novels: v1's bridge calls (browse.list probe, browse.search + novel.get to match, migrate.apply to move, the
 *               old entry put back by Undo); sources.solveChallenge is the visible check.
 *   Manhwa:     its own mangaCall (registered by ui-manga.js: the demo or the core), manga.migrate with an undo
 *               snapshot and manga.migrateUndo; manga.clearCheck is the hidden web view, manga.verify the visible one.
 *   ERO:        health only (galleries have no library series to move): media.latest probe, media.verify.
 * Site checks without a section call of their own go to the core's heal.clearCheck (hidden web view on the source's
 * own page, cookies kept).
 */
import type { LibraryEntry, SourceInfo } from '@v1/shared/contracts/domain.ts';
import type { BrowsePage, NovelPage } from '@v1/shared/contracts/protocol.ts';
import { browsableSources } from '@v1/ui/screens/browse.tsx';
import { push } from '@v1/ui/state/nav.ts';
import { library as novelLibrary, reloadLibrary, settings, sources as novelSources } from '@v1/ui/state/store.ts';
import { callCore } from '../capacitor-client.ts';
import { pushV2 } from '../shell/routes.tsx';
import type { LibItem, SectionAdapter } from './engine.ts';
import type { MatchCandidate } from './match.ts';
import { healHooks } from './state.ts';

const ids = (list: readonly { id: string; name: string }[]): { id: string; name: string }[] => list.map((s) => ({ id: s.id, name: s.name }));

/** What Undo needs for a Web Novels move: the old entry as it was, and whether the target was in the library already. */
interface NovelUndo {
  from: { pluginId: string; path: string; name: string; cover?: string; categoryIds: string[] };
  to: { pluginId: string; path: string };
  toHad: boolean;
}

async function novelEntries(): Promise<LibraryEntry[]> {
  const held = novelLibrary.peek();
  return held.length ? held : await callCore<LibraryEntry[]>('library.list');
}

export const novelsAdapter: SectionAdapter = {
  area: 'novels',
  ready: () => true,
  sources: async () => {
    const held = novelSources.peek();
    const all = held.length ? held : await callCore<SourceInfo[]>('sources.list');
    return { all: ids(all), on: ids(browsableSources(all, settings.peek().languages)) };
  },
  probe: (sourceId) => callCore('heal.probe', { section: 'novels', sourceId }),
  clearCheck: async (sourceId) => ((await callCore<{ ran: boolean }>('heal.clearCheck', { section: 'novels', sourceId })).ran === true),
  verify: async (sourceId) => ((await callCore<{ solved: boolean }>('sources.solveChallenge', { pluginId: sourceId })).solved === true),
  moves: {
    library: async () => (await novelEntries()).map((e): LibItem => ({ sourceId: e.pluginId, key: e.path, title: e.name, author: e.author, cover: e.cover, count: e.chapterCount })),
    search: async (sourceId, title) => (await callCore<BrowsePage>('browse.search', { pluginId: sourceId, query: title, page: 1 })).items.map((i): MatchCandidate => ({ sourceId, key: i.path, title: i.name, cover: i.cover })),
    count: async (c) => (await callCore<NovelPage>('novel.get', { pluginId: c.sourceId, path: c.key })).chapters.length,
    move: async (from, to) => {
      const lib = await novelEntries();
      const e = lib.find((x) => x.pluginId === from.sourceId && x.path === from.key);
      const undo: NovelUndo = {
        from: { pluginId: from.sourceId, path: from.key, name: e?.name ?? from.title, ...((e?.cover ?? from.cover) ? { cover: e?.cover ?? from.cover } : {}), categoryIds: [...(e?.categoryIds ?? [])] },
        to: { pluginId: to.sourceId, path: to.key },
        toHad: lib.some((x) => x.pluginId === to.sourceId && x.path === to.key),
      };
      // Read marks, bookmarks, position, categories, history and stats follow (v1's migrate); the old reading progress
      // stays stored, so Undo finds it again.
      await callCore('migrate.apply', { from: { pluginId: from.sourceId, path: from.key }, to: { pluginId: to.sourceId, path: to.key }, keepOld: false });
      await reloadLibrary().catch(() => undefined);
      return undo;
    },
    undo: async (token) => {
      const t = token as NovelUndo;
      const novel = { pluginId: t.from.pluginId, path: t.from.path, name: t.from.name, ...(t.from.cover ? { cover: t.from.cover } : {}) };
      await callCore('library.add', { novel, categoryIds: t.from.categoryIds }).catch(() => callCore('library.add', { novel }));
      if (!t.toHad) await callCore('library.remove', t.to);
      await reloadLibrary().catch(() => undefined);
    },
    choose: () => push({ name: 'migrate' }),
  },
};

function mangaHooks() {
  const h = healHooks.get('manga');
  if (!h) throw new Error('Manhwa isn’t open yet');
  return h;
}

interface MangaItem {
  sourceId: string;
  key: string;
  title: string;
  author?: string;
  cover?: string;
  chapterCount?: number;
}

export const mangaAdapter: SectionAdapter = {
  area: 'manga',
  ready: () => healHooks.has('manga'),
  sources: async () => {
    const s = await mangaHooks().sources();
    return s.all && s.on ? { all: ids(s.all), on: ids(s.on) } : null;
  },
  probe: (sourceId) => mangaHooks().call('manga.probe', { sourceId }),
  clearCheck: async (sourceId) => ((await mangaHooks().call('manga.clearCheck', { sourceId })) as { ran?: boolean }).ran === true,
  verify: async (sourceId) => ((await mangaHooks().call('manga.verify', { sourceId })) as { passed?: boolean }).passed === true,
  moves: {
    library: async () => ((await mangaHooks().call('manga.library.get')) as { entries: MangaItem[] }).entries.map((e): LibItem => ({ sourceId: e.sourceId, key: e.key, title: e.title, author: e.author, cover: e.cover, count: e.chapterCount })),
    search: async (sourceId, title) =>
      ((await mangaHooks().call('manga.list', { sourceId, page: 1, query: title })) as { items: MangaItem[] }).items.map((i): MatchCandidate => ({ sourceId, key: i.key, title: i.title, author: i.author, cover: i.cover, count: i.chapterCount })),
    count: async (c) => ((await mangaHooks().call('manga.chapterCount', { sourceId: c.sourceId, key: c.key, title: c.title })) as { count?: number }).count,
    move: async (from, to) => {
      const h = mangaHooks();
      const r = (await h.call('manga.migrate', { from: { sourceId: from.sourceId, key: from.key, title: from.title }, to: { sourceId: to.sourceId, key: to.key, title: to.title, ...(to.cover ? { cover: to.cover } : {}) }, undoable: true })) as { undo?: unknown };
      h.changed?.();
      return r.undo;
    },
    undo: async (token) => {
      const h = mangaHooks();
      await h.call('manga.migrateUndo', { undo: token });
      h.changed?.();
    },
    choose: (from) => pushV2({ name: 'mangaMigrate', sourceId: from.sourceId, key: from.key, title: from.title }),
  },
};

export const eroAdapter: SectionAdapter = {
  area: 'ero',
  ready: () => __FLAVOR__ === 'personal',
  sources: async () => {
    const all = await callCore<{ id: string; name: string }[]>('media.sources');
    return { all: ids(all), on: ids(all) };
  },
  probe: (sourceId) => callCore('heal.probe', { section: 'ero', sourceId }),
  clearCheck: async (sourceId) => ((await callCore<{ ran: boolean }>('heal.clearCheck', { section: 'ero', sourceId })).ran === true),
  verify: async (sourceId) => ((await callCore<{ passed: boolean }>('media.verify', { sourceId })).passed === true),
};

export const HEAL_ADAPTERS: readonly SectionAdapter[] = __FLAVOR__ === 'personal' ? [novelsAdapter, mangaAdapter, eroAdapter] : [novelsAdapter];
