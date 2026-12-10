# Cross-media links (one story, every format)

Mockups: https://claude.ai/artifact/3Ff2u7XLW7SLzvRb37fwm4 (6 screens; sample data).

## Phase 1 (owner-approved scope, 2026-12-10): screens 1 + 4 (+ a minimal 6)
- **Screen 1, series page format switcher:** a Novel · Manhwa · Anime chip row under the title, each chip with your progress; tapping one opens that format's page or reader at your position. Formats with no linked entry are hidden, or greyed out when known to exist.
- **Screen 4, library format badges:** small format icons on covers, plus a Titles | Stories toggle that groups the linked entries of one story into a single cover.
- **Screen 6, minimal:** long-press → "Linked formats" with Unlink and Link to… (search). Automatic matches can be wrong, so this ships with phase 1. Manual links win over automatic ones and sync through backup.
- **Data:** a `story` record joins entries by AniList id (manhwa, anime) plus alternate-title matching for novels; each link carries a confidence level (sure: same AniList entry or relation; check: title only).

## Later (not approved yet)
- Screen 2: bridge card when an anime season ends.
- Screen 3: "this arc is animated" card in the reader.
- Screen 5: story map (needs chapter↔episode ranges).

Starts after the manhwa and anime first phases (it needs both).
