# TachiNovel v2: three visual directions

Mockups only (HTML/CSS, rendered hidden in Playwright WebKit at 440×956 pt @3x). Demo art is procedural; titles are invented; sources are "Site N"; ERO uses abstract colour-field placeholders and "Creator NN" names only. No app source was changed.

- Research and gap list: `RESEARCH.md`
- The pick and the build spec: `DECISION.md`
- Side-by-side boards: `compare-01.png` Library, `compare-02.png` Browse, `compare-03.png` Series, `compare-04.png` Reader, `compare-05.png` Anime home, `compare-06-light.png` light mode, `compare-07-ero-home.png` + `compare-08-ero-home-scrolled.png` ERO Home
- Per direction: `A/`, `B/`, `C/` with `01-library` … `08-ero-home-scrolled`
- Today's app for reference: `current/`
- Mockup sources: `src/` (`index.html#A-library-dark` etc.; `node render.mjs index.html ../A A-library-dark=01-library`; boards with `BOARD=1 node render.mjs board.html .. n=01-library=compare-01`)

## A · Refined Native
**Feel:** today's app, done the way Apple would ship it on iOS 26: left-aligned bold large titles, one 20-pt margin everywhere, quiet neutral chrome, Liquid Glass only on the floating controls (nav buttons, tab bar, reader bars), covers carry the colour. The section switcher becomes its own glass circle beside a 5-tab capsule. **Pros:** biggest quality jump per hour of work, follows the HIG so it ages well, keeps everything users already know, works the same in all five sections and in light mode. **Cons:** the least "wow" of the three; relies on good spacing discipline rather than one big idea. **Effort:** low–medium: mostly tokens (type, spacing, radii, materials) plus a new nav-title pattern, a split tab bar and restyled tiles/rows/reader bars; layouts stay. **Performance risk:** low: blur only on a few small floating surfaces; no full-bleed art.

## B · Cover-forward Cinematic
**Feel:** Apple TV / Infuse. Full-bleed art behind the status bar, huge black-weight titles, a white primary capsule, clear glass everywhere, a Top-10 row with outline numerals, a chapter sheet over a blurred backdrop, a reader with a page filmstrip, an ERO Home that opens on a live "Tonight's Feed" hero. **Pros:** the most striking first impression; screens look like a streaming app. **Cons:** lives or dies on artwork quality (many source covers are small, so blurred full-bleed upscales will look soft *(Likely)*); clear glass over busy art fights legibility (had to strengthen the bottom fade); fewer items per screen; heavy titles get tiring in a reader you open 20 times a day. **Effort:** high: new hero layouts on every root screen, ambient art pipeline, new sheet-over-backdrop series page. **Performance risk:** high: large blurred images + many backdrop-filters in WKWebView cost frames on scroll.

## C · Dense Power-Reader
**Feel:** Mihon on iOS. Solid opaque bars, inline titles with a section icon, underline category tabs with counts, a 4-column compact grid with titles on the cover, unread + downloaded badges, a metadata table on the series page, a FAB "Resume", a reader with labelled tools, an airing schedule for anime, a dense ERO Home with source rows and a genre chip cloud. **Pros:** the most information per screen; cheap to render; power users feel at home. **Cons:** looks like an Android port on iOS 26 (no glass, docked tab bar); 11–12 pt text everywhere; covers become small; little delight. **Effort:** medium: new compact components, but simple ones. **Performance risk:** lowest: no blur, small images.

## ERO Home (all three)
Today's ERO Home is a menu (cur-07). All three redesigns turn it into a discovery home: something to play first, then personal rows, then browse paths, then the catalogue. A: a Watch hero card with a two-card vertical "deck", Continue Watching, Following avatars with a tint ring for new posts, then Genres tiles, Source cards and a New Today grid. B: a full-bleed "Tonight's Feed" hero with feed progress segments and an Up Next strip, story-ring people, big genre posters, source capsules and a masonry "Fresh for You". C: quick-action tiles, compact rows, a dense grid with source tags, then source rows and a genre chip cloud.
