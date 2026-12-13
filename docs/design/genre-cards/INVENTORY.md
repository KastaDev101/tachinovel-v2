# Genre tags as picture cards: inventory (2026-12-12)

Kasta: "every genre tag should have like that rectangle pane preview, there should never just be 'text'".

Every place where a genre or tag is shown as plain text is now a rectangle card. Each card has:
- **Colour:** the genre's own tone from `genreTone()`, the same in every section.
- **Picture:** the cover of a title that really has that genre.
- **Fallback:** if no such title is known, a faint striped pattern. A card is never blank and never shows a broken image.
- **Tap:** does exactly what the old text chip did.
- **VoiceOver:** reads "<genre>, genre" (plus the sub-line, e.g. "3 sources").

Shots are at 393 pt, light and dark:
- `before-*.png` and `after-*.png` in this folder;
- side-by-side pairs in `compare/<place>-<scheme>.png`.

The automated walker is `tests/shell/genre-cards.shell.ts`. It lists every genre it finds that is NOT a card:
- before: `text-check-before.json`, 50 text genres in 12 places (it also lists Anime Browse's 3, which were already cards but lacked the card marker);
- after: `text-check-after.json`, 0 in all 14 places.

## Converted

| Section | Place | Before | After | Picture from |
|---|---|---|---|---|
| Web Novels | Browse › Genres row | text chips | card row (For You first), swipes sideways with snap | novels whose own genres name it (seen on novel pages) |
| Web Novels | Novel page (v1, patched) | text chips | small card row, swipes sideways | this novel's cover, or another novel in that genre |
| Web Novels | Library novel page | text chips | same as the novel page | same |
| Web Novels | Genres sheet › Recent | text chips with × | cards with an × button ("Recent" on the card) | first genre of the search |
| Web Novels | Genres sheet › On the Most Sources | text chips | card row ("N sources") | as above |
| Web Novels | Genres sheet › All Genres | text rows | two-column card grid ("N sources") | as above |
| Manhwa | Browse › Genres row | text chips | card row | Browse's own titles whose tags name it |
| Manhwa | Series page | text chips | small card row | this series, or another series in that genre |
| Anime | Browse › Genres | already cards | unchanged (same card) | — |
| Anime | Series page | text chips | small card row | this show, or another show in that genre |
| ERO | Post page | text chips (genres mixed with people) | genre cards; people stay as name chips | genre's newest post (`media.groupCover`) |
| ERO | Genres screen (On Every Source / per-source buckets) | text chips | three-column card grid ("N sources") | as above |
| ERO | Genres screen › Categories | text rows | two-column card grid ("N genres · M sources") | category's colour |
| ERO | A category's member genres | text chips | card row | genre's newest post |
| ERO | Search All › Genres | text chips | card row ("N sources") | as above |
| Settings › ERO | Your Taste › Genres | text rows with a strength bar | two-column cards, strength bar and − (remove) on the card | genre's newest post |
| Settings › ERO | Hidden › genres | text rows | cards with an Unhide button | **colour only**, on purpose: no picture of something the user chose to hide |

## Left as controls (and why)

| Place | Why it stays |
|---|---|
| Filter sheets' genre pickers (Web Novels source filters, Manhwa and ERO filter sheets: include/exclude, multi-select) | Each one is a tri-state or multi-select control. A pill with a check or × shows "picked or not" at a glance, and you can toggle ten of them in a few seconds. Picture cards would hide that state behind the artwork and take 3-4× the space. |
| Genre results screen: the active-genre tokens with × (the "Romance + Fantasy" bar) | It is a search query you edit, not a tag; × removes a term. |
| Manhwa Browse group pills (General · Romance · Manga · ERO) | They choose which *sources* Browse uses (a segmented control), not a genre. |
| ERO tab filters (All · Videos · Photos · Both) and sorts | These are view modes, not genres. |
| Recent search-text chips (typed queries) | Free text the user typed, not a genre. |
| Caption lines like "Because you read X" | A reason line on a row, not a tappable tag. |
| ERO Home's genre strip (`.tn-eh-gen`) | Already picture cards before this change. |
| ERO source › Genres tab (`.tn-m-gcard`) | Already square cover tiles. |
| People / series chips on an ERO post page | They are people, not genres. They keep their name chip, as asked. |

## How it is built

- **Web Novels and the series pages:**
  - Preact views in the lazy script `www/ui-genre-cards.js` (13.4 / 20 KB; source in `src/ui/genre-cards/`).
  - A placeholder of the same height stands in until that script has run. Its height is checked against the drawn cards by the walker (`waitFits`).
  - v1's novel page and Genres sheet are patched at build time (`tools/v1-genre-cards.ts`) to call `globalThis.__TN_GENRES__`.
- **Card art memory:** `src/ui/discover/genre-art.ts`.
  - Remembers per section which covers belong to which genre; only titles whose own genres match count.
  - Each card on a screen gets a different cover.
  - Stored in localStorage `tachinovel.v2.genreArt`. It is a cache, so it is not backed up.
- **ERO:**
  - `src/ui/genre-cards/ero-card.ts` draws the HTML (main bundle, about 1 KB).
  - `ero-art.ts` (in the lazy script) gives each card its colour and fetches pictures, at most 3 at a time, only as cards near the screen.
  - `src/ui/genre-cards/genre-cards.css` holds the cards' look.
