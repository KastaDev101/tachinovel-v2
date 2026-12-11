/**
 * Anime › Migrate (ui-anime-migrate.js): move a show (from its page, the library's select mode, or a "Source removed"
 * entry) to the same show on another source. The screen is src/ui/migrate's; this is the Anime side: search
 * (anime.list with a query), episode counts (anime.episodes), what carries (anime.migrate dryRun) and the move.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo } from 'preact/hooks';
import { Spinner } from '@v1/ui/components/controls.tsx';
import { showToast } from '@v1/ui/state/toast.ts';
import type { AnimeEntry, AnimeEpisodeWithState, AnimeMigrateResult, AnimePage } from '../../core/anime/contract.ts';
import { displayTitle } from '../../core/anime/playback.ts';
import { animeMigrateLines } from '../migrate/lines.ts';
import { MigrateAll, MigrateSearch, openMigrated, type MigrateAdapter, type MigrateCandidate, type MigrateFrom } from '../migrate/migrate-screen.tsx';
import { animeCall, animeChanged, animeEnabledSources, animeLibrary, animeLibraryKeys, animeSources, loadAnimeLibrary, loadAnimeSources } from './data.ts';

export function AnimeMigrateScreen(props: { sourceId: string; animeKey: string; title?: string; keys?: string[] }): VNode {
  const enabled = animeEnabledSources.value;
  const lib = animeLibrary.value;
  useEffect(() => {
    if (!animeSources.value) void loadAnimeSources().catch(() => undefined);
    if (!animeLibrary.value) void loadAnimeLibrary().catch(() => undefined);
  }, []);
  // The search results as the source returned them (anime.migrate needs the whole entry), and their episode counts.
  const found = useMemo(() => new Map<string, AnimeEntry>(), []);
  const counts = useMemo(() => new Map<string, number>(), []);
  if (!enabled || !lib) {
    return (
      <div class="mg-lazy" aria-busy="true" data-testid="migrate-loading">
        <Spinner size={28} />
      </div>
    );
  }
  const names = new Map((animeSources.value ?? []).map((s) => [s.id, s.name]));
  const id = (c: Pick<MigrateCandidate, 'sourceId' | 'key'>): string => `${c.sourceId}\u0001${c.key}`;
  const e = lib.find((x) => x.sourceId === props.sourceId && x.key === props.animeKey);
  const gone = !names.has(props.sourceId);
  const from: MigrateFrom = {
    sourceId: props.sourceId,
    key: props.animeKey,
    title: e?.name ?? props.title ?? '',
    ...(e?.cover ? { cover: e.cover } : {}),
    sourceName: names.get(props.sourceId) ?? props.sourceId,
    ...(e?.episodes ? { count: e.episodes } : {}),
    ...(gone ? { gone: true } : {}),
  };
  const entryOf = (c: MigrateCandidate): AnimeEntry => found.get(id(c)) ?? { key: c.key, title: { english: c.title }, ids: {}, ...(c.cover ? { cover: c.cover } : {}) };
  const adapter: MigrateAdapter = {
    noun: 'show',
    unit: 'episode',
    targets: enabled.filter((s) => s.id !== props.sourceId).map((s) => ({ id: s.id, name: s.name })),
    search: async (sourceId, query) => {
      const page = await animeCall<AnimePage<AnimeEntry>>('anime.list', { sourceId, query, next: '', filters: {} });
      return page.items.map((x) => {
        found.set(id({ sourceId, key: x.key }), x);
        return { sourceId, key: x.key, title: displayTitle(x.title) || x.key, ...(x.cover ? { cover: x.cover } : {}) };
      });
    },
    count: async (c) => {
      const n = (await animeCall<AnimeEpisodeWithState[]>('anime.episodes', { sourceId: c.sourceId, key: c.key })).length;
      counts.set(id(c), n);
      return n;
    },
    preview: async (f, to) =>
      animeMigrateLines(
        await animeCall<AnimeMigrateResult>('anime.migrate', { from: { sourceId: f.sourceId, key: f.key }, to: { sourceId: to.sourceId, entry: entryOf(to) }, dryRun: true }),
        names.get(to.sourceId) ?? to.sourceId,
        counts.get(id(to)),
      ),
    apply: async (f, to) => {
      await animeCall<AnimeMigrateResult>('anime.migrate', { from: { sourceId: f.sourceId, key: f.key }, to: { sourceId: to.sourceId, entry: entryOf(to) } });
      animeChanged();
    },
    inLibrary: (c) => animeLibraryKeys.value.has(id(c)),
  };
  if (props.keys) {
    const want = new Set(props.keys);
    const entries = lib
      .filter((x) => want.has(id(x)))
      .map((x): MigrateFrom => ({ sourceId: x.sourceId, key: x.key, title: x.name, ...(x.cover ? { cover: x.cover } : {}), sourceName: names.get(x.sourceId) ?? x.sourceId, ...(x.episodes ? { count: x.episodes } : {}), ...(names.has(x.sourceId) ? {} : { gone: true }) }));
    return <MigrateAll adapter={{ ...adapter, targets: enabled.map((s) => ({ id: s.id, name: s.name })) }} entries={entries} onFinished={() => animeChanged()} />;
  }
  return (
    <MigrateSearch
      adapter={adapter}
      from={from}
      onDone={(to) => {
        showToast(`Migrated to ${names.get(to.sourceId) ?? to.sourceId}`);
        openMigrated(from, { name: 'anime', to: { screen: 'series', sourceId: to.sourceId, key: to.key, preview: entryOf(to) } });
      }}
    />
  );
}
