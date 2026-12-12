/**
 * Genre browsing as large picture cards (docs/design/genre-browse-2026-12-12.md): the look Spotify, Apple TV and
 * Crunchyroll use instead of a wall of text pills. A card is a deep colour field named for the genre with one
 * representative cover tilted in its corner; the home gets one swipeable row of them (header taps to every genre), the
 * Genres screen gets titled sections of a two-column grid with a filter field on top.
 *
 * Reusable: no section imports. The caller passes the genre names (already checked against its sources), the cover to
 * show for each (a title whose own genres include it) and what a tap does; cards with no cover yet keep their colour.
 */
import './genre-browse.css';
import type { VNode } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { SearchField } from '@v1/ui/components/controls.tsx';
import { EmptyState } from '@v1/ui/components/feedback.tsx';
import { Icon } from '@v1/ui/components/icon.tsx';
import { genreNameKey as key, genreTone } from './genre-tones.ts';

export { genreTone } from './genre-tones.ts';

export interface GenreCardData {
  name: string;
  /** A cover of a title that has this genre (its own list genres), or none yet. */
  art?: string | undefined;
}

export interface GenreSection {
  title: string;
  genres: readonly GenreCardData[];
}

function CardArt({ src }: { src: string }): VNode {
  const [failed, setFailed] = useState(false);
  if (failed) return <span class="gb-art is-empty" aria-hidden="true" />;
  return (
    <span class="gb-art" aria-hidden="true">
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        onLoad={(e) => e.currentTarget.classList.add('is-loaded')}
        ref={(img) => {
          if (img?.complete && img.naturalWidth > 0) img.classList.add('is-loaded', 'no-fade');
        }}
        onError={() => setFailed(true)}
      />
    </span>
  );
}

/** One genre card: the colour field, the name top-left, the cover tilted in the bottom-right corner. */
export function GenreCard(props: { genre: GenreCardData; onPick: (genre: string) => void; testId?: string }): VNode {
  const g = props.genre;
  return (
    <button type="button" class="gb-card tap tap-dim" style={{ backgroundColor: genreTone(g.name) }} onClick={() => props.onPick(g.name)} data-testid={props.testId ?? 'genre-card'} data-genre={g.name} data-art={g.art ? '1' : '0'}>
      <span class="gb-name">{g.name}</span>
      {g.art && <CardArt key={g.art} src={g.art} />}
    </button>
  );
}

/** The home's genre row: a titled, swipeable row of cards; the header opens every genre. `null` = loading. */
export function GenreCardRow(props: { genres: readonly GenreCardData[] | null; onPick: (genre: string) => void; onMore?: () => void; title?: string; testId?: string }): VNode | null {
  if (props.genres && props.genres.length === 0) return null;
  const title = props.title ?? 'Genres';
  const testId = props.testId ?? 'genre-row';
  return (
    <section class="dc-row gb-row" data-testid={testId} aria-busy={props.genres ? undefined : 'true'}>
      <div class="dc-row-head">
        {props.onMore && props.genres ? (
          <h2 class="dc-row-title">
            <button type="button" class="dc-row-more tap tap-dim" onClick={props.onMore} aria-label={`${title}, See All`} data-testid={`${testId}-more`}>
              {title}
              <Icon name="chevron.right" size={18} class="dc-row-chev" />
            </button>
          </h2>
        ) : (
          <h2 class="dc-row-title">{title}</h2>
        )}
      </div>
      <div class="gb-hrow hscroll" data-noswipe>
        {props.genres
          ? props.genres.map((g) => <GenreCard key={g.name} genre={g} onPick={props.onPick} />)
          : Array.from({ length: 3 }, (_, i) => <span key={i} class="gb-card is-skel skel" aria-hidden="true" />)}
      </div>
    </section>
  );
}

/**
 * Every genre: a filter field, then titled sections of cards (two columns). Filtering drops the section titles and
 * lists every match in one grid; nothing matching says so. `null` = loading.
 */
export function GenreBrowse(props: { sections: readonly GenreSection[] | null; onPick: (genre: string) => void; placeholder?: string; testId?: string }): VNode {
  const [q, setQ] = useState('');
  const needle = key(q);
  const matches = useMemo(() => {
    if (!needle || !props.sections) return null;
    const seen = new Set<string>();
    const out: GenreCardData[] = [];
    for (const s of props.sections)
      for (const g of s.genres) {
        if (seen.has(g.name) || !key(g.name).includes(needle)) continue;
        seen.add(g.name);
        out.push(g);
      }
    return out;
  }, [needle, props.sections]);
  const testId = props.testId ?? 'genre-browse';
  return (
    <div class="gb" data-testid={testId}>
      <div class="gb-search">
        <SearchField value={q} onInput={setQ} onSubmit={() => undefined} placeholder={props.placeholder ?? 'Find a genre'} testId={`${testId}-search`} />
      </div>
      {!props.sections ? (
        <div class="gb-grid" aria-busy="true">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} class="gb-card is-skel skel" aria-hidden="true" />
          ))}
        </div>
      ) : matches ? (
        matches.length === 0 ? (
          <EmptyState icon="magnifyingglass" title="No Genres" message={`No genre matches “${q.trim()}”.`} testId={`${testId}-empty`} />
        ) : (
          <div class="gb-grid" data-testid={`${testId}-matches`}>
            {matches.map((g) => (
              <GenreCard key={g.name} genre={g} onPick={props.onPick} />
            ))}
          </div>
        )
      ) : (
        props.sections
          .filter((s) => s.genres.length > 0)
          .map((s) => (
            <section class="gb-section" key={s.title} data-testid={`${testId}-section`}>
              <h2 class="gb-section-title">{s.title}</h2>
              <div class="gb-grid">
                {s.genres.map((g) => (
                  <GenreCard key={g.name} genre={g} onPick={props.onPick} />
                ))}
              </div>
            </section>
          ))
      )}
    </div>
  );
}
