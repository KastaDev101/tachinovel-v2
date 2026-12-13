/**
 * A series page's genres (Web Novels, Manhwa, Anime) as one swipeable row of small picture cards. The page's own
 * cover is remembered for its genres (src/ui/discover/genre-art.ts); each card shows another title that has the
 * genre when one was seen, else this one's cover on the first card without one, else the card's pattern.
 */
import type { VNode } from 'preact';
import { useEffect, useMemo } from 'preact/hooks';
import { type ArtSection, genreArtCards, rememberGenreArt } from '../discover/genre-art.ts';
import { GenreCard } from '../discover/genre-browse.tsx';

export interface SeriesGenresProps {
  genres: readonly string[];
  section: ArtSection;
  /** The series' own id (its cover is never shown twice on its own page while another title fits). */
  id: string;
  cover?: string | undefined;
  onPick: (genre: string) => void;
  /** The cards' test id (the sections' tests find them by it). */
  cardTestId?: string;
}

export function SeriesGenres(props: SeriesGenresProps): VNode | null {
  // `sig` stands for the genre list (a new array each render).
  const sig = props.genres.join('\u0000');
  const cards = useMemo(() => genreArtCards(props.section, props.genres, { own: { id: props.id, cover: props.cover } }), [props.section, props.id, props.cover, sig]);
  useEffect(() => rememberGenreArt(props.section, props.genres, props.cover, props.id), [props.section, props.id, props.cover, sig]);
  if (props.genres.length === 0) return null;
  return (
    <div class="genre-row gb-hrow gb-series hscroll" data-noswipe data-testid="series-genres">
      {cards.map((g) => (
        <GenreCard key={g.name} genre={g} small onPick={props.onPick} {...(props.cardTestId ? { testId: props.cardTestId } : {})} />
      ))}
    </div>
  );
}
