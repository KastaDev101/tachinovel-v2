/**
 * Manhwa global search: one query on every manga source at once. Library matches first, then a carousel per source
 * that fills in as that source answers (each with its own loading, empty and error state).
 */
import type { VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { toUiError, type UiError } from '@v1/ui/bridge/client.ts';
import { Button, SearchField } from '@v1/ui/components/controls.tsx';
import { Cover } from '@v1/ui/components/cover.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { Screen } from '@v1/ui/components/screen.tsx';
import { pushV2 } from '../shell/routes.tsx';
import { DemoNote, NsfwMark, SourceBadge } from './common.tsx';
import { loadMangaLibrary, loadMangaSources, mangaCall, mangaLibrary, mangaLibraryKeys, mangaSources } from './data.ts';
import type { MangaListPage, MangaSource, MangaSummary } from './types.ts';

type Result = { status: 'loading' } | { status: 'ok'; items: MangaSummary[] } | { status: 'error'; error: UiError };

function Carousel({ items, inLib }: { items: readonly MangaSummary[]; inLib: ReadonlySet<string> }): VNode {
  return (
    <div class="gs-row hscroll">
      {items.map((m) => {
        const lib = inLib.has(`${m.sourceId}:${m.key}`);
        return (
          <button type="button" key={`${m.sourceId}:${m.key}`} class={`gs-item tap tap-scale${lib ? ' is-in-library' : ''}`} onClick={() => pushV2({ name: 'mangaSeries', sourceId: m.sourceId, key: m.key, preview: m })} aria-label={lib ? `${m.title}, in library` : m.title} data-testid="manga-gs-item">
            <span class="grid-cover-wrap">
              <Cover src={m.cover} title={m.title} />
              {lib && (
                <span class="badges">
                  <span class="badge badge-library">In library</span>
                </span>
              )}
            </span>
            <span class="gs-name clamp-2">{m.title}</span>
          </button>
        );
      })}
    </div>
  );
}

export function MangaGlobalSearchScreen(props: { query?: string }): VNode {
  const [text, setText] = useState(props.query ?? '');
  const [query, setQuery] = useState(props.query ?? '');
  const [sources, setSources] = useState<MangaSource[] | null>(mangaSources.peek());
  const [results, setResults] = useState<Map<string, Result>>(new Map());
  const gen = useRef(0);
  const inLib = mangaLibraryKeys.value;

  useEffect(() => {
    if (!sources) void loadMangaSources().then(setSources).catch(() => setSources([]));
    if (!mangaLibrary.peek()) void loadMangaLibrary().catch(() => undefined);
  }, []);

  async function searchOne(g: number, s: MangaSource, q: string): Promise<void> {
    setResults((m) => new Map(m).set(s.id, { status: 'loading' }));
    let r: Result;
    try {
      const page = await mangaCall<MangaListPage>('manga.list', { sourceId: s.id, query: q, page: 1 });
      r = { status: 'ok', items: page.items };
    } catch (err) {
      r = { status: 'error', error: toUiError(err) };
    }
    if (g === gen.current) setResults((m) => new Map(m).set(s.id, r));
  }

  useEffect(() => {
    if (!sources || !query) return;
    const g = ++gen.current;
    setResults(new Map(sources.map((s) => [s.id, { status: 'loading' }])));
    for (const s of sources) void searchOne(g, s, query);
  }, [query, sources]);

  const q = query.toLowerCase();
  const libMatches = q ? (mangaLibrary.value?.entries ?? []).filter((e) => e.title.toLowerCase().includes(q)) : [];
  const done = [...results.values()].filter((r) => r.status !== 'loading').length;
  const allDone = sources !== null && done === sources.length;
  const any = [...results.values()].some((r) => r.status === 'ok' && r.items.length > 0);
  // Sources with results first, then loading, then empty / failed.
  const rank = (r: Result | undefined): number => (!r ? 3 : r.status === 'ok' ? (r.items.length ? 0 : 2) : r.status === 'loading' ? 1 : 2);
  const rows = (sources ?? []).slice().sort((a, b) => rank(results.get(a.id)) - rank(results.get(b.id)));

  return (
    <Screen
      title="Search"
      back
      testId="screen-manga-search"
      accessory={<SearchField value={text} onInput={setText} onSubmit={(v) => setQuery(v.trim())} placeholder="Search all manga sources" autoFocus={!props.query} testId="manga-gs-field" />}
    >
      <DemoNote />
      {!query && <EmptyState icon="magnifyingglass" title="Search Every Source" message="One search runs on all your manga sources at once." />}
      {query && !allDone && sources && (
        <p class="gs-progress tabular" aria-live="polite" data-testid="manga-gs-progress">
          Searched {done} of {sources.length} sources
        </p>
      )}
      {libMatches.length > 0 && (
        <section class="gs-section" data-testid="manga-gs-library">
          <h3 class="gs-header gs-h">
            <span class="gs-lib-icon">
              <Icon name="books.vertical.fill" size={15} />
            </span>
            <span class="gs-title">In your library</span>
            <span class="gs-count">{libMatches.length}</span>
          </h3>
          <Carousel items={libMatches} inLib={new Set()} />
        </section>
      )}
      {query && allDone && !any && libMatches.length === 0 && <EmptyState icon="magnifyingglass" title="No Results" message={`Nothing for “${query}” on your sources. Try fewer words, or another spelling.`} testId="manga-gs-empty" />}
      {query &&
        rows.map((s) => {
          const r = results.get(s.id);
          if (!r) return null;
          return (
            <section class="gs-section" key={s.id} data-testid={`manga-gs-${s.id}`} data-status={r.status}>
              <h3 class="gs-h">
                <button type="button" class="gs-header tap tap-dim" onClick={() => pushV2({ name: 'mangaSource', sourceId: s.id, query })}>
                  <SourceBadge name={s.name} icon={s.icon} size={26} />
                  <span class="gs-title">
                    {s.name}
                    {s.nsfw && <NsfwMark />}
                  </span>
                  {r.status === 'ok' && <span class="gs-count">{r.items.length}</span>}
                  <Icon name="chevron.right" size={13} class="row-chevron" />
                </button>
              </h3>
              {r.status === 'loading' ? (
                <div class="gs-row hscroll" aria-busy="true">
                  {Array.from({ length: 4 }, (_, i) => (
                    <div class="gs-item" key={i}>
                      <span class="cover skel" />
                    </div>
                  ))}
                </div>
              ) : r.status === 'error' ? (
                <div class="gs-message mg-gs-error">
                  {r.error.message || 'Couldn’t search this source'}
                  <Button variant="tinted" size="small" onClick={() => void searchOne(gen.current, s, query)}>
                    Retry
                  </Button>
                </div>
              ) : r.items.length === 0 ? (
                <p class="gs-message">No results</p>
              ) : (
                <Carousel items={r.items} inLib={inLib} />
              )}
            </section>
          );
        })}
    </Screen>
  );
}
