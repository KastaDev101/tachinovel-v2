/**
 * Web Novels' genres as picture cards (owner, 2026-12-12: "every genre tag should have like that rectangle pane
 * preview, there should never just be 'text'"):
 *  - Browse's genre row (For You first when there is reading history to pick from);
 *  - v1's novel page and its Genres sheet, through `globalThis.__TN_GENRES__` (lazy.tsx; tools/v1-genre-cards.ts
 *    patches v1 to ask it): Recent genre searches, On the Most Sources and every genre (with how many sources can
 *    search it); a tap does what the chip or row did (the same genre search).
 * Covers come only from novels whose own genres name the genre (opened novel pages, genre-art.ts); the others keep
 * their colour and pattern.
 */
import type { VNode } from 'preact';
import { Icon } from '@v1/ui/components/icon.tsx';
import { genreArtCards } from '../discover/genre-art.ts';
import { GenreCard, GenreCardRow } from '../discover/genre-browse.tsx';
import { SeriesGenres } from './series.tsx';

const sources = (n: number): string => `${n} ${n === 1 ? 'source' : 'sources'}`;

export function NovelBrowseRow(p: { genres: readonly string[] | null; onPick: (genre: string) => void; onMore: () => void; onForYou?: (() => void) | undefined }): VNode | null {
  return (
    <GenreCardRow
      genres={p.genres && genreArtCards('novels', p.genres)}
      onPick={p.onPick}
      onMore={p.onMore}
      testId="novel-genres"
      lead={
        p.onForYou ? (
          <button type="button" class="gb-card gb-lead tap tap-dim" onClick={p.onForYou} aria-label="For You, picks from the genres you read" data-testid="novel-browse-foryou">
            <span class="gb-name">For You</span>
            <Icon name="star.fill" size={30} class="gb-lead-icon" />
          </button>
        ) : undefined
      }
    />
  );
}

export function NovelSeries(p: { genres: readonly string[]; pluginId: string; path: string; cover?: string | undefined; onPick: (genre: string) => void }): VNode | null {
  return <SeriesGenres genres={p.genres} section="novels" id={`${p.pluginId}:${p.path}`} cover={p.cover} onPick={p.onPick} cardTestId="novel-genre" />;
}

/** Recent genre searches (one or several genres each): a card per search, with its own remove button. */
export function NovelRecent(p: { searches: readonly (readonly string[])[]; onPick: (i: number) => void; onRemove: (i: number) => void }): VNode {
  const labels = p.searches.map((s) => s.join(' + '));
  // A search's card shows the cover of its first genre.
  const art = genreArtCards('novels', p.searches.map((s) => s[0] ?? ''));
  return (
    <div class="gb-hrow gb-sheet-row hscroll" data-noswipe>
      {labels.map((label, i) => (
        <span class="gb-recent" key={label}>
          <GenreCard genre={{ name: label, art: art[i]?.art, sub: 'Recent' }} small onPick={() => p.onPick(i)} label={`${label}, recent genre search`} testId="genre-recent-chip" />
          <button type="button" class="gb-recent-x tap tap-dim" aria-label={`Remove ${label} from recent genres`} onClick={() => p.onRemove(i)} data-testid="genre-recent-remove">
            <Icon name="xmark" size={10} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** The genres the sources can search: the most shared first (a row), then every genre A–Z (two columns). */
export function NovelAll(p: { popular: readonly string[]; all: readonly { label: string; count: number }[]; onPick: (genre: string) => void }): VNode {
  const counts = new Map(p.all.map((g) => [g.label, g.count] as const));
  const cards = genreArtCards('novels', [...p.popular, ...p.all.map((g) => g.label).filter((l) => !p.popular.includes(l))]);
  const card = (name: string, testId: string): VNode => {
    const c = cards.find((x) => x.name === name) ?? { name };
    const n = counts.get(name);
    return <GenreCard key={name} genre={{ ...c, ...(n !== undefined ? { sub: sources(n) } : {}) }} onPick={p.onPick} testId={testId} />;
  };
  return (
    <>
      <section class="group" data-testid="genres-popular">
        <h3 class="group-header">On the Most Sources</h3>
        <div class="gb-hrow gb-sheet-row hscroll" data-noswipe>
          {p.popular.map((g) => card(g, `genre-popular-${g}`))}
        </div>
      </section>
      <section class="group" data-testid="genres-all">
        <h3 class="group-header">All Genres</h3>
        <div class="gb-grid gb-sheet-grid">{p.all.map((g) => card(g.label, `genre-pick-${g.label}`))}</div>
      </section>
    </>
  );
}
