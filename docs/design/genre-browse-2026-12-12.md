# Genre browsing (Anime), 2026-12-12

Kasta: "the genres page looks tacky". Before this change, Browse showed genres as a row of grey text pills and the
pills were the only way in; there was no screen that listed every genre.

Screenshots (iPhone size, demo mode): `docs/qa/2026-12-12/anime-genres/`
- before: `before-browse-genres-{dark,light}.png`, `before-genre-grid-dark.png`
- after: `after-browse-genre-row-*.png`, `after-genres-screen-*.png`, `after-genres-filter-*.png`

## What the top apps do

How sure: **Likely** for all rows. This comes from product knowledge of the apps as of 2025-26. I did not open them
for this note (coder role, no live sites), so small details may have moved.

| App | Where genres live | What a genre looks like | Grouping | Search inside genres |
|---|---|---|---|---|
| Spotify (Search tab) | its own Browse All screen | big colour card, 2 per row; bold title top-left; one cover art tilted ~25° in the bottom-right corner | "Start browsing" (personal), then "Browse all" | the search field sits above the cards |
| Apple Music / App Store | Browse / Categories | colour or artwork card with the title on it | featured first, then all | the global search field |
| Apple TV app | Categories / Genres | wide image tile with the genre name on the art | rows by theme | global search |
| Netflix | a "Categories" menu plus genre rows on Home | text menu; on Home, rows named after a genre ("Anime Action") | popular genres first, sub-genres inside | search |
| Crunchyroll | Browse › Genres | image card per genre with the name over it | flat list, popular ones first | search |
| HIDIVE | Browse filters | text chips/filters | none | none |
| AniList | Search with genre + tag filters | text chips; tags grouped by kind (Theme, Setting, Demographic...) | grouped | a filter field inside the tag list |
| MyAnimeList | Anime › Genres page | plain text links with counts | Genres, Explicit Genres, Themes, Demographics | none |
| Letterboxd | Browse by genre / theme | text list; themes as poster rows | genres, then themes/nanogenres | search |

What the best of them share:
1. **A picture or a strong colour per genre, never a grey pill.** Spotify, Crunchyroll and Apple TV make the genre
   look like a place you go, not a filter.
2. **One title's art stands for the genre**, so you see what the genre holds before you tap.
3. **Personal first, then popular, then the rest.** Spotify's "Start browsing", Netflix's rows.
4. **The long tail is grouped**, not dumped in one list: MAL and AniList split genres, themes and demographics.
5. **A filter field** once the list gets long (AniList tags, Spotify).

## Chosen design

One reusable component in `src/ui/discover/genre-browse.tsx` (+ `genre-browse.css`, colours in `genre-tones.ts`):

- **`GenreCard`**: a rounded card in a deep colour picked per genre, the genre's name in bold white top-left, and the
  cover of a real title in that genre, tilted in the bottom-right corner (the Spotify card).
  - Card colours: every tone passes 4.5:1 contrast with white text (unit test).
  - Neighbouring cards in the anime sections never share a colour (unit test).
  - When no loaded title has that genre, the card shows the colour alone. It never borrows another genre's cover.
- **`GenreCardRow`**: the Browse row, one swipe of cards. The "Genres" header opens the full screen.
- **`GenreBrowse`**: the full Genres screen. A "Find a genre" field, then sections of 2-wide cards.

Anime sections (`src/ui/anime/genre-sections.ts`). Each genre appears once:
1. **For You**: up to 6 genres from what you watch (library and history; demo order: Action, Fantasy, School,
   Thriller, Horror, Psychological).
2. **Popular**: Action, Adventure, Fantasy, Comedy, Drama, Romance, Sci-Fi, Slice of Life (the big anime genres,
   minus those already in For You).
3. **Moods & Themes**: Mystery, Thriller, Psychological, Horror, Supernatural, Isekai, School, Mecha, Sports, Music, Historical...
4. **Audience**: Shounen, Shoujo, Seinen, Josei, Kids.
5. **Mature**: only with 18+ on.
6. **More Genres**: whatever else the sources list.

Browse shows For You + Popular (10 cards) in the row.

Why this design:
- It fixes the actual complaint: grey pills were the "tacky" part. Every top app that does genres well uses big
  coloured or picture cards.
- **Covers are real:** each comes from a title whose own genre list contains that genre. Titles are checked against
  their own data, the standing "everything real and wired" rule. If the titles already on screen don't cover a genre,
  the screen loads page 1 of that genre once, using only the source's verified genre filter.
- **Only genres a source can really filter by** are shown (the same verified list the genre grid already used). So
  tapping a card always gives a correct grid.
- **The colour fallback** keeps the screen calm while covers load, and on sources without art.

## Not done, and why
- **Themes and tags beyond the sources' own genre lists** (AniList-style "Time Travel", "Found Family"): left out.
  Each one would need a live audit per source to prove the filter returns only matching titles, and this pass could
  not contact sites.
- **The Manhwa and Web Novels genre screens** are other helpers' areas. The component is shared and ready for them
  (`GenreBrowse`, `GenreCardRow`).
