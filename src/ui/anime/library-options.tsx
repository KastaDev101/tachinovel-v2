/**
 * Anime › Library › Sort & Filter sheet's content (in ui-anime-more.js: opened rarely): Filter rows with a footer that
 * says how Unwatched and New Since Last Check differ, the episode-count filter, and Sort (tap the selected one again to
 * reverse it). The view itself is library-view.ts.
 */
import type { VNode } from 'preact';
import { CheckRow, Row, Section } from '@v1/ui/components/controls.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { ANIME_FILTER_LABEL, ANIME_FILTERS, ANIME_SORT_LABEL, animeSortArrow, pickAnimeSort, type AnimeSort, type AnimeView } from './library-view.ts';

export function AnimeLibraryOptions(props: { view: AnimeView; onChange: (patch: Partial<AnimeView>) => void; countLabel: string; onCount: () => void; onNewEpisodes: () => void }): VNode {
  const { view } = props;
  const toggle = (f: AnimeView['filters'][number]): AnimeView['filters'] => (view.filters.includes(f) ? view.filters.filter((x) => x !== f) : [...view.filters, f]);
  return (
    <div class="grouped" data-testid="anime-library-options">
      <Section
        header="Filter"
        footer="Unwatched: an episode left to watch. New Since Last Check: an episode an update check found in the last week that you haven’t watched. Source Missing: shows whose source isn’t installed (select them all, then Migrate). New and Source Missing look through every list."
      >
        {ANIME_FILTERS.map((f) => (
          <CheckRow key={f} variant="checkbox" title={ANIME_FILTER_LABEL[f]} checked={view.filters.includes(f)} onClick={() => props.onChange({ filters: toggle(f) })} testId={`anime-filter-${f}`} />
        ))}
      </Section>
      {view.filters.includes('new') && (
        <Section>
          <Row title="New Episodes by Date" chevron onClick={props.onNewEpisodes} testId="anime-filter-new-list" />
        </Section>
      )}
      <Section header="Episodes">
        <Row title="Episode Count" value={props.countLabel} chevron onClick={props.onCount} testId="anime-filter-episodes" />
      </Section>
      <Section header="Sort" footer="Tap the selected option again to reverse the order.">
        {(Object.keys(ANIME_SORT_LABEL) as AnimeSort[]).map((s) => (
          <CheckRow
            key={s}
            title={ANIME_SORT_LABEL[s]}
            checked={view.sort === s}
            trailing={view.sort === s ? <Icon name={animeSortArrow(view)} size={15} class="sort-dir" /> : null}
            onClick={() => props.onChange(pickAnimeSort(view, s))}
            testId={`anime-sort-${s}`}
          />
        ))}
      </Section>
    </div>
  );
}
