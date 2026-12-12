/**
 * Anime genres as picture cards (owner, 2026-12-12: the wall of pills "looks tacky"; design and research in
 * docs/design/genre-browse-2026-12-12.md). Browse shows one row of cards (For You and the popular ones); its header
 * opens this screen: a filter field and sections, For You first, then Popular, Moods & Themes, Audience, Mature (18+
 * setting only) and the rest. The genre names come from the enabled sources' own genre filters; a card's cover is a
 * title whose OWN list genres include the genre (taken from what Browse already loaded, else page 1 of that genre).
 */
import type { VNode } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { Screen } from '@v1/ui/components/screen.tsx';
import type { AnimeSettings } from '../../core/anime/contract.ts';
import { GenreBrowse, type GenreSection } from '../discover/genre-browse.tsx';
import { animeGenreSections, genreCards as cardsOf } from './genre-sections.ts';
import { listedWithGenres } from '../discover/genre-match.ts';
import { createFanout } from '../discover/fanout.ts';
import { normGenre, orderGenres } from '../discover/taste.ts';
import { pushV2 } from '../shell/routes.tsx';
import { animeImage, DemoNote } from './common.tsx';
import { animeCall, animeEnabledSources, animeSources, loadAnimeSources } from './data.ts';
import { genreFilter, genreValue, listOf, type Hit } from './discover.tsx';

export { animeGenreSections, homeGenreNames } from './genre-sections.ts';
/** Cards with covers through the source's image relay when it needs headers (common.tsx animeImage). */
export const genreCards = (names: readonly string[], pool: readonly Hit[]): ReturnType<typeof cardsOf> => cardsOf(names, pool, (h) => animeImage(h.sourceId, h.entry.cover));

/** What Browse has loaded (its rows), for the Genres screen's covers without asking the sites again. */
let lastPool: readonly Hit[] = [];
export function setGenrePool(pool: readonly Hit[]): void {
  if (pool.length) lastPool = pool;
}

/** Every genre as picture cards (Browse › Genres › See All). */
export function AnimeGenresScreen(): VNode {
  const sources = animeEnabledSources.value;
  const [adult, setAdult] = useState<boolean | null>(null);
  const [fetched, setFetched] = useState<Hit[]>([]);
  useEffect(() => {
    if (!animeSources.peek()) void loadAnimeSources().catch(() => undefined);
    void animeCall<AnimeSettings>('anime.settings.get')
      .then((s) => setAdult(s.adult ?? true))
      .catch(() => setAdult(true));
  }, []);
  const names = useMemo(() => (sources && adult !== null ? orderGenres(sources.flatMap((s) => genreFilter(s)?.options?.map((o) => o.name) ?? []), undefined, adult) : null), [sources, adult]);
  const sections = useMemo(() => (names && adult !== null ? animeGenreSections(names, adult) : null), [names, adult]);
  const pool = useMemo(() => [...lastPool, ...fetched], [fetched]);
  const cards: GenreSection[] | null = useMemo(() => {
    if (!sections) return null;
    // Covers are unique across the whole screen, in screen order.
    const all = genreCards(sections.flatMap((s) => s.genres), pool);
    const by = new Map(all.map((c) => [c.name, c] as const));
    return sections.map((s) => ({ title: s.title, genres: s.genres.map((g) => by.get(g) ?? { name: g }) }));
  }, [sections, pool]);

  // Genres Browse never showed: page 1 of that genre (two at a time), only from a filter that passed the live genre
  // audit, each title checked against its own genres. Answers are cached by the engine (the genre grid opens warm).
  useEffect(() => {
    if (!sources || !sections) return;
    // Once per screen: the genres Browse's titles gave no cover.
    const missing = genreCards(sections.flatMap((x) => x.genres), lastPool).filter((c) => !c.art).map((c) => c.name);
    if (missing.length === 0) return;
    let live = true;
    const fan = createFanout(2, 1);
    void (async () => {
      for (const genre of missing.slice(0, 24)) {
        if (!live) return;
        const s = sources.find((x) => {
          const def = genreFilter(x);
          return def?.verified && def.options?.some((o) => normGenre(o.name) === normGenre(genre));
        });
        const def = s ? genreFilter(s) : null;
        const opt = def?.options?.find((o) => normGenre(o.name) === normGenre(genre));
        if (!s || !def || !opt) continue;
        const page = await fan.run(s.id, () => listOf(s.id, { [def.id]: genreValue(def, [opt.id]) })).catch(() => null);
        if (!live || !page) continue;
        const hits = page.items.filter((e) => e.cover && listedWithGenres(e.genres, [genre], true)).map((entry) => ({ sourceId: s.id, entry }));
        if (hits.length) setFetched((f) => [...f, ...hits]);
      }
    })();
    return () => {
      live = false;
      fan.stop();
    };
  }, [sources, sections]);

  return (
    <Screen title="Genres" back testId="screen-anime-genres">
      <DemoNote />
      <GenreBrowse sections={cards} onPick={(g) => pushV2({ name: 'anime', to: { screen: 'genre', genre: g } })} placeholder="Find a genre" testId="anime-genres-browse" />
      <div class="list-bottom-pad" />
    </Screen>
  );
}
