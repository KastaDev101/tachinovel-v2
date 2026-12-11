/**
 * Manhwa › Migrate (ui-manga-migrate.js): one series (from its page, the library's select mode, or a "Source removed" /
 * "Source missing" entry) or every series of one source (Settings › Manhwa › Sources). The screens are
 * src/ui/migrate; this file is the Manhwa side: search (manga.list with a query), chapter counts (manga.chapters),
 * what carries (manga.migrate dryRun) and the move (manga.migrate; old downloads deleted on request).
 */
import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { showToast } from '@v1/ui/state/toast.ts';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { migrateLines } from '../migrate/lines.ts';
import { MigrateAll, MigrateSearch, openMigrated, type MigrateAdapter, type MigrateCandidate, type MigrateFrom } from '../migrate/migrate-screen.tsx';
import { loadMangaLibrary, loadMangaSources, mangaCall, mangaChanged, mangaEnabledSources, mangaLibrary, mangaLibraryKeys, mangaSources } from './data.ts';
import { deleteDownloads } from './downloads.ts';
import type { MangaChapter, MangaLibraryEntry, MangaListPage, MangaMigrateSummary } from './types.ts';

function fromEntry(e: MangaLibraryEntry, names: ReadonlyMap<string, string>): MigrateFrom {
  const name = names.get(e.sourceId);
  return {
    sourceId: e.sourceId,
    key: e.key,
    title: e.title,
    ...(e.cover ? { cover: e.cover } : {}),
    ...(e.author ? { author: e.author } : {}),
    sourceName: name ?? (e.sourceId.startsWith('tm-') ? 'Tachimanga source' : e.sourceId),
    ...(e.chapterCount ? { count: e.chapterCount } : {}),
    ...(name === undefined ? { gone: true } : {}),
    ...(e.downloaded ? { downloads: e.downloaded } : {}),
  };
}

function useMangaAdapter(excludeId: string): MigrateAdapter | null {
  const all = mangaSources.value;
  const enabled = mangaEnabledSources.value;
  useEffect(() => {
    if (!all) void loadMangaSources().catch(() => undefined);
    if (!mangaLibrary.value) void loadMangaLibrary().catch(() => undefined);
  }, []);
  if (!enabled) return null;
  const names = new Map(enabled.map((s) => [s.id, s.name]));
  return {
    noun: 'series',
    unit: 'chapter',
    targets: enabled.filter((s) => s.id !== excludeId).map((s) => ({ id: s.id, name: s.name })),
    search: async (sourceId, query) => (await mangaCall<MangaListPage>('manga.list', { sourceId, page: 1, query, filters: {} })).items,
    count: async (c) => (await mangaCall<MangaChapter[]>('manga.chapters', { sourceId: c.sourceId, key: c.key, title: c.title })).length,
    preview: async (from, to) => migrateLines(await mangaCall<MangaMigrateSummary>('manga.migrate', { from: pick(from), to: pick(to), dryRun: true }), names.get(to.sourceId) ?? to.sourceId),
    apply: async (from, to, opts) => {
      await mangaCall<MangaMigrateSummary>('manga.migrate', { from: pick(from), to: pick(to) });
      if (opts.deleteDownloads && from.downloads) await deleteDownloads({ sourceId: from.sourceId, key: from.key }).catch(() => 0);
      mangaChanged();
    },
    verify: async (sourceId) => (await mangaCall<{ passed: boolean }>('manga.verify', { sourceId }).catch(() => ({ passed: false }))).passed,
    inLibrary: (c) => mangaLibraryKeys.value.has(`${c.sourceId}:${c.key}`),
  };
}

const pick = (c: MigrateCandidate): MigrateCandidate => ({ sourceId: c.sourceId, key: c.key, title: c.title, ...(c.cover ? { cover: c.cover } : {}), ...(c.author ? { author: c.author } : {}) });

function Loading(): VNode {
  return (
    <div class="mg-lazy" aria-busy="true" data-testid="migrate-loading">
      <Spinner size={28} />
    </div>
  );
}

export function MangaMigrateScreen(props: { sourceId: string; mangaKey: string; title?: string }): VNode {
  const adapter = useMangaAdapter(props.sourceId);
  const lib = mangaLibrary.value;
  if (!adapter || !lib) return <Loading />;
  const names = new Map((mangaSources.value ?? []).map((s) => [s.id, s.name]));
  const e = lib.entries.find((x) => x.sourceId === props.sourceId && x.key === props.mangaKey);
  const from: MigrateFrom = e
    ? fromEntry(e, names)
    : { sourceId: props.sourceId, key: props.mangaKey, title: props.title ?? '', sourceName: names.get(props.sourceId) ?? props.sourceId, ...(names.has(props.sourceId) ? {} : { gone: true }) };
  return (
    <MigrateSearch
      adapter={adapter}
      from={from}
      onDone={(to) => {
        showToast(`Migrated to ${names.get(to.sourceId) ?? to.sourceId}`);
        openMigrated(from, { name: 'mangaSeries', sourceId: to.sourceId, key: to.key, preview: pick(to) });
      }}
    />
  );
}

/** Every series of one source (`sourceId`), or the library's selection (`keys`: "sourceId:key"). */
export function MangaMigrateAllScreen(props: { sourceId: string; keys?: string[] }): VNode {
  const adapter = useMangaAdapter(props.keys ? '' : props.sourceId);
  const lib = mangaLibrary.value;
  if (!adapter || !lib) return <Loading />;
  const names = new Map((mangaSources.value ?? []).map((s) => [s.id, s.name]));
  const keys = props.keys ? new Set(props.keys) : null;
  const entries = lib.entries.filter((e) => (keys ? keys.has(`${e.sourceId}:${e.key}`) : e.sourceId === props.sourceId)).map((e) => fromEntry(e, names));
  return <MigrateAll adapter={adapter} {...(keys ? {} : { source: { id: props.sourceId, name: names.get(props.sourceId) ?? props.sourceId } })} entries={entries} onFinished={() => mangaChanged()} />;
}
