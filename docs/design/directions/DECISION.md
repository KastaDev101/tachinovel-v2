# Decision: Direction A, "Refined Native" (2026-12-11)

**Pick: A.** It raises quality on the base we already have instead of replacing it, follows the iOS 26 rules the app will be judged against, and is the only direction that scores well on every principle. Two ideas are borrowed from the others (listed in §2). B and C stay in `B/` and `C/` in case the owner prefers one; the boards are `compare-01.png` … `compare-08-ero-home-scrolled.png`.

## 1. Scores (1–5, against the principles in RESEARCH.md §1)

| Principle | A Native | B Cinematic | C Dense | Why |
|---|---|---|---|---|
| 1 Content first, neutral chrome | 4 | **5** | 3 | B lets art fill the screen; C shrinks covers under badges |
| 2 HIG structure (large titles, glass on controls only, ≤5 tabs + accessory) | **5** | 3 | 2 | B puts clear glass over busy art (legibility fix needed); C has no glass and a docked Android-style bar |
| 3 Type scale and readability | **5** | 4 | 2 | C runs 10.5–12 pt for real information; B's 44 pt black titles are loud |
| 4 Spacing rhythm, aligned edges | **5** | 4 | 3 | A uses one 20 pt margin and 4 pt steps everywhere; C uses 8/12 mixed |
| 5 Density for a heavy reader | 3 | 2 | **5** | A is 3 columns with captions; C fits 4 columns + badges |
| 6 Consistency across 5 sections incl. ERO | **5** | 4 | 4 | A's pieces repeat unchanged in every section |
| 7 Effort on our base | **5** | 2 | 3 | A = tokens + restyled components; B needs new hero layouts and an ambient-art pipeline |
| 8 Performance in WKWebView | 4 | 2 | **5** | B blurs large images behind many glass layers |
| **Total (of 40)** | **36** | 26 | 27 | |

Self-critique of A (what it gives up): less spectacle than B, less density than C. Both are handled: B's strongest idea (a big art hero) is used where it pays, on Browse/Anime/ERO heroes as a *card*, not full-bleed; C's density stays available as the existing Compact/List library modes (spec §5.1).

Known weaknesses of the mockups themselves (not the direction): fonts are Inter standing in for SF Pro (the app uses the system font); covers and ERO art are procedural placeholders; the PC renderer has no real safe-area insets, so top/bottom offsets were set by hand to iPhone 16 Pro values (status bar 54 pt, home indicator 34 pt).

## 2. Borrowed from B and C
- From **B**: the blurred **ambient cover** behind the series header (already in A's series mock), and the **Up Next deck** idea on the ERO Watch hero (two tilted 9:16 cards).
- From **C**: **dim read chapters** (already in A), the **source tag** on mixed ERO grid tiles (`S1`), and the per-source **new count**.

## 3. Design tokens

Put these in a v2 override layer loaded after `vendor/v1/src/ui/styles/tokens.css` (suggested `src/ui/shell/tokens-a.css`), so the vendored v1 file stays untouched. Names reuse the existing variables where they exist.

### 3.1 Spacing (4 pt base)
| Token | Value | Use |
|---|---|---|
| `--sp-1` … `--sp-8` | 4, 8, 12, 16, 20, 24, 32, 40 px | every gap/padding comes from this list |
| `--gutter` | **20px** (was 16) | screen side margin, every root screen, every grid edge, every row inset |
| `--sec-gap` | 26px | space above a section header |
| `--head-gap` | 10–12px | header to its row |
| `--row-gap` | 12px | gap between cards in a horizontal row |
| `--grid-gap` | 22px 12px | 3-col cover grid (row, column) |

Rule: grids get **no extra side padding** (today 10 px, G3). The first cover's left edge = the title's left edge = 20 pt.

### 3.2 Type (system font; values = Dynamic Type Large, keep the existing `--fs-*` rem tokens)
| Role | Size/line | Weight | Tracking | Token |
|---|---|---|---|---|
| Large title (root screens) | 34/41 | 700 | -0.028em | `--fs-large-title` |
| Inline nav title (scrolled, pushed) | 17/22 | 600 | -0.02em | `--fs-headline` |
| Hero title (cards) | 26/30 | 700 | -0.025em | new `--fs-hero` = 1.53rem |
| Section header | 22/28 | 700 | -0.022em | `--fs-title-2` |
| Series title | 24/29 | 700 | -0.024em | between title-2/title-1 |
| Row title | 17/22 | 500 | -0.02em | `--fs-body` |
| Pill / button label | 15/20 | 600 | -0.015em | `--fs-subhead` |
| Tile title | 13/16 | 600 | -0.01em | `--fs-footnote` |
| Tile caption, row meta | 12–13/16–18 | 400 | 0 | `--fs-caption`/`--fs-footnote` |
| Eyebrow | 12/16 | 600–700 | +0.04–0.06em, UPPERCASE | `--fs-caption` |
| Tab label | 10/12 | 600 | 0 | fixed (system tab bars don't scale) |
Never below 11 pt for information. Numbers use `font-variant-numeric: tabular-nums`.

### 3.3 Colour
Dark (default): `--bg #000`, `--bg-2 #1c1c1e`, `--bg-3 #2c2c2e`, `--label #fff`, `--label-2 rgba(235,235,245,.62)`, `--label-3 rgba(235,235,245,.32)` (**decoration only, never information**, G11), `--separator rgba(84,84,88,.55)`, `--fill rgba(120,120,128,.24)`, `--fill-2 rgba(120,120,128,.16)`, `--tint #a8b4ff` (kept), `--on-tint #0f1650`.
Light: `--bg #fff`, `--bg-2 #f2f2f7`, `--label #000`, `--label-2 rgba(60,60,67,.66)`, `--separator rgba(60,60,67,.2)`, `--fill rgba(120,120,128,.14)`, `--tint #4552b0`, `--on-tint #fff`.
Accent use is limited to: selected tab, unread badge, the primary "Continue" button, progress fills in rows, new-dots, links. Covers/art provide all other colour. Status green `#4fd17c` only for "Ongoing"/"Out now".

### 3.4 Materials
| Material | Recipe | Where |
|---|---|---|
| `--glass` (regular) | dark `rgba(30,30,34,.56)` / light `rgba(255,255,255,.62)`; `backdrop-filter: blur(22px) saturate(190%)`; shadow `0 8px 28px rgba(0,0,0,.42)` (light `rgba(0,0,40,.13)`); inner highlight `inset 0 .5px 0 rgba(255,255,255,.16)` + hairline `inset 0 0 0 .5px rgba(255,255,255,.08)` | tab bar, section circle, nav button capsules, reader bars, sheets' grabber bar |
| `--glass-on-art` | `rgba(255,255,255,.18)` + `blur(20px) saturate(180%)` + `inset 0 1px 0 rgba(255,255,255,.25)` | round buttons sitting on hero art |
| Scroll-edge fade | top: `linear-gradient(var(--bg), 78% bg at 46%, transparent)`, 112 px; bottom: transparent → 82% bg at 55% → bg, 150 px | every scrolling root screen, so content softens under the status bar and behind the tab bar (fixes G10) |
| Content cards | solid `--bg-2` / `--fill-2`, **no blur** | action tiles, source cards, chips |
Rule: never put glass on content (tiles, rows, cards).

### 3.5 Radii
`--radius-cover 10px` (was 12), `--radius-s 8`, `--radius-m 14` (genre tiles, 16:9 cards 12), `--radius-l 22` (hero cards, buttons-as-tiles 16), capsules = height/2. Grid photo tiles 6 with 14 on the grid's outer top corners (ERO).

### 3.6 Motion (unchanged, now applied consistently)
`--ease-ios cubic-bezier(.32,.72,0,1)`, push/pop 350 ms, fades 180 ms. Large title collapses into the inline title between 0–44 px of scroll (opacity + 0.9 scale on the large title, inline title fades in over the last 12 px).

## 4. Components

**Nav bar (root screens).** No bar background at rest. Row at top = safe-top + 4: left empty (or back), right a **glass capsule** 44 tall holding 1–3 icon buttons (42×44 each, 21 pt glyphs): e.g. Library = select, search, filter. Below it the **large title** (34/41 bold, left at 20) and an optional **subtitle** (15/20, `--label-2`, one line, e.g. "Manhwa · 47 series · 23 new chapters"). On scroll: title collapses to a centred 17 pt semibold inline title; the capsule stays. Pushed screens (series, settings): a 44 glass **circle** back button left, actions as glass circles right, inline title only.

**Tab bar.** Two floating glass pieces, 22 pt above the home indicator, 20 pt side margins, gap 10: (1) **section circle** 62×62 (current section's glyph; tap opens the existing sections row, same behaviour as today's switcher); (2) **tab capsule** 62 tall, 5 tabs, each a column (23 pt filled glyph + 10/12 semibold label), selected tab = `--fill-2` pill (radius 27) + `--tint` glyph/label; others `--label`. Replaces the single 6-item capsule (G2). Badge: 9 pt red dot at glyph top-right.

**Pills (filters/categories/groups).** 36 tall, padding 0 15, radius 18, 15/20 semibold, `--fill` background; selected = `--label` background with `--bg` text (monochrome, per HIG tab advice); count after the label in `--label-2` regular. 8 pt gap, scroll horizontally, first pill at the 20 pt margin. 18+ marker = 11 pt bold `#ff8a80` on `rgba(255,90,90,.2)`, radius 5.

**Cover tiles (grid + rows).** 2:3, radius 10, 0.5 px inner hairline; title 13/16 semibold 2 lines, caption 12/16 `--label-2` 1 line (e.g. "Ch. 46 of 120", "Up to date", "Site 3"). Unread badge **top-right**, 22 tall pill, `--tint`/`--on-tint` 12 bold (smaller than today's, G4). Reading progress as a 3 pt white bar inside the cover bottom (inset 6). In Browse, tiles already in the library get a small glass check top-left. Rows: tile width 118, gap 12.

**Hero card** (Browse, Anime, ERO). Inset 20, height 236–248, radius 22, art + bottom gradient (transparent 30% → 78% black). Eyebrow, 26/30 bold title, 13/18 meta (one line), buttons: white capsule 40–44 tall ("Read Chapter 1", "Watch E1", "Play") + glass-on-art circles. Page dots under it (6 pt, active 18 pt wide). Max 5 slides.

**Section header.** 22/28 bold + 18 pt chevron in `--label-3`; whole header taps to "See All". 26 above, 10–12 below.

**Rows (chapters, episodes, settings).** 62 tall, inset left 20, separators inset (start at the text, not full width, G6), title 17/22 medium, meta 13/18 `--label-2`; read rows: title `--label-3` regular; new = 8 pt tint dot after the title; in-progress = 64×3 tint bar under the meta; trailing download glyph 23 pt `--label-3`, done = filled check.

**Buttons.** Primary: full-width capsule 52 tall, `--tint` fill, 17 semibold "Continue" + 15 regular secondary text in the same button ("Chapter 7 · 40%"). Secondary actions: tonal tiles 58 tall, radius 16, `--fill-2`, 20 pt tint glyph over a 12 semibold label (In Library / Download / Track). On art: white capsule + glass circles.

**Sheets.** iOS detents (medium/large), radius 22 top, `--bg-2` solid (glass only for the grabber area), 36×5 grabber, title row 17 semibold centred, content in grouped inset lists (radius 12).

**Reader bars.** Floating, never page-coloured (G7). Top: glass circle back (44), glass capsule centre (title 15 semibold + chapter 12 `--label-2`, 2 lines), glass circle "⋯". Bottom (22 above home indicator): (1) **slider capsule** 56 tall: prev-chapter glyph, page number, track (4 pt, white fill, 26 pt white thumb), total, next-chapter glyph; (2) **tool capsule** 56 tall, 5 tools max: reading mode (selected = fill circle), download, bookmark, comments, "Aa" (opens the settings sheet). Anything else moves into "⋯" or the Aa sheet. Bars fade/slide 180 ms on tap.

## 5. Screen by screen

1. **Library (all sections).** Large title + subtitle; pills for categories with counts; 3-col grid at 20 pt margins, gap 22/12; tile badges/progress per §4. The glass capsule holds select/search/filter. Compact and List modes stay as options (C's density for those who want it).
2. **Browse (manhwa, novels).** Large title; search field (40 tall, radius 20, `--fill`, 17 pt placeholder) at 20 pt; group pills (General/Romance/Manga/ERO 18+); hero carousel card ("Featured in General"); sections Popular / Latest Updates as cover rows with source captions.
3. **Series page.** Ambient blurred cover (blur 46, 62% opacity, masked fade) behind the header; 128×192 cover left + title 24 bold + author + status dot line + chapter/update line; primary Continue capsule; 3 tonal action tiles; 3-line description with "more"; genre chips (30 tall, `--fill-2`); "147 Chapters" header with download-all + sort glyphs; chapter rows per §4.
4. **Reader.** Bars per §4; page content untouched.
5. **Anime home.** Large title "Browse"; search field; 16:9 hero card; **Continue Watching** as 16:9 cards (262 wide, play glass circle, progress bar, "E5 · 12 min left"); Trending as poster row; calendar glass button (schedule).
6. **ERO Home**: full redesign, §6.
7. **Settings / More.** Large title; grouped inset lists (radius 12, `--bg-2`), 44 min row height, 29 pt rounded-square icon tiles.

## 6. ERO Home redesign (A take: `A/07-ero-home.png`, `A/08-ero-home-scrolled.png`)

Today (cur-07) it is a menu: 4 shortcut tiles, Library rows that duplicate the tabs, a source list. New structure, top to bottom:

| # | Block | Content | Data (must be real; hide the block when empty) |
|---|---|---|---|
| 0 | Nav | Large title "ERO" + subtitle "4 sources · 86 new today"; glass capsule: Search (Search All), ⋯ (Add Source, Gallery Settings, Hidden) | source count; "new today" = posts newer than the last visit summed across sources (omit the clause if no source reports dates) |
| 1 | **Type pills** | All · Videos · Photos · Cosplay | filter the whole Home (hero, rows, grid). Cosplay = today's Cosplay route |
| 2 | **Watch hero** | 408×236 card, radius 22: eyebrow "WATCH", title "Every video, one swipe", meta "1,240 videos · newest first", white **Play** (opens the Watch feed at the newest) + glass **Shuffle** (feed in random order). Right side: a **deck** of two tilted 9:16 cards (96×170, radius 14, -8° and +4°) showing the next two videos' posters, front card with its duration | Watch feed's own list; card art = poster of the feed's first video (blurred to fill the card) |
| 3 | **Continue Watching** | 16:9 cards 220×124, radius 12, white progress bar, title (post title or "Clip NNNN · Site N") + "6 min left" | union of every source's Continue Watching shelf, newest first |
| 4 | **Following** | round avatars 64, name 12 semibold, sub 11 ("3 new" in tint, else "Up to date"); a 2 pt tint ring when there is something new | union of followed people across sources; new = posts since last opened that person |
| 5 | **Genres** | 2×2 grid of 92 tall tiles, radius 14, art + bottom gradient, genre name 17 bold left, post count right; header → full Genres screen | existing genres map; art = first post of the genre; counts only if the source reports them |
| 6 | **Sources** | horizontal cards 132 wide, radius 16, `--bg-2`: 36 pt rounded source icon, name, "32 new" in tint or "Up to date"; last card **Add Source** (outlined) | source list + per-source new count |
| 7 | **New Today** (catalogue) | 3-col grid, 4 pt gaps, tiles 3:4 radius 6 (outer top corners 14), endless | merged latest across sources, filtered by the pills |

Removed from Home: the Saved / History / Downloads rows (they are tabs: Saved, Downloads, Recent). The Watch tab stays the full-screen feed.

**Tile styles (photo vs video), every ERO grid and row:**
- Same tile shape for both so grids stay even: 3:4 in grids, 16:9 in Continue Watching, 9:16 only in the Watch deck/feed.
- **Video:** duration pill bottom-right (20 tall, radius 10, `rgba(0,0,0,.55)` + blur 10, 11.5 bold tabular white, "8:12"); in rows a progress bar replaces it.
- **Photo set:** count pill bottom-right with a stack glyph ("⧉ 36"); no play glyph.
- **Source tag** bottom-left ("S1", 10.5 bold on black 55%) in merged grids only.
- **Saved:** 26 pt dark glass circle top-right with a filled bookmark in `#ffd166`; unsaved tiles show no bookmark at rest (long-press menu saves). This replaces today's bookmark on every tile.
- Hidden/AI-hidden posts never render; nothing shows the private-content placeholder blur.

## 7. Build order (suggested, each step shippable)
1. Tokens layer (§3) + scroll-edge fades + 20 pt gutter + grid padding fix.
2. Nav title pattern (large → inline) and glass action capsule.
3. Tab bar split (section circle + 5-tab capsule).
4. Tiles, pills, section headers, rows.
5. Series page and reader bars.
6. Browse/Anime hero cards + Anime 16:9 Continue Watching.
7. ERO Home (§6) incl. any core aggregation it needs (cross-source Continue Watching, Following, new counts).

## 8. Checks for "done" (per the everything-wired rule)
- Every number on a screen comes from data (counts, "new", minutes left); blocks with no data are hidden, never shown with placeholders.
- Screenshot every root screen in dark and light at 440×956 and compare against `A/0N-*.png`; 20 pt edge alignment measured on the PNG (first cover x = title x).
- Scroll at 120 Hz on device: no dropped frames with the glass tab bar over the grid (WKWebView blur cost); if frames drop, lower blur radius to 16 before removing glass.
- Contrast: `--label-2` on `#000` ≥ 4.5:1; no information in `--label-3`.
- Demo mode and the gallery sweep still pass (`npm run sweep:galleries`), with new testids for the ERO Home blocks.
