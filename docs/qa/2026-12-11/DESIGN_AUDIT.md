# Design, accessibility and copy audit (2026-12-11, QA track 1)

**Scope:** every section (Web Novels, Manhwa, Anime, ERO, Settings): root tabs, pushed screens, sheets, players, readers, empty states. Demo mode only: CrawlEnv seeded store, demo manga and anime sources, synthetic galleries; outside requests refused.

**Build:** the `media-galleries` working tree, built at about 00:30 and again at 01:25. Other agents were editing during the run.

**How it was measured.** A headless WebKit REPL ran the real built UI and core, iPhone 16 Pro profile at @3x, safe areas 62/34. Viewports: 440×956 and 375×667, dark and light. A script in the page measured every visible element:
- **Contrast:** WCAG 2.x ratio of the text colour against the stacked background colours. Text over images is skipped as unknown.
- **Tap targets:** the element box, or its wrapping row or label if larger.
- **Accessible names and roles:** checked per control.
- **Type:** size and weight of every text run.
- **Edges:** left and right x of every text, image and button.
- **Off-grid spacing:** padding, margin and gap values not on the 4 pt grid.
- **Truncation and clipping.**

Back-button labels and `inert` on covered layers were read from the DOM. A source scan lists every SF Symbol the UI uses that is never asked of the native renderer.

**Artifacts:**
- **Screenshots:** `docs/qa/2026-12-11/design/` (229 PNGs, 33 MB).
  - `NN-<screen>-dark|light.png` at 440×956 @3x;
  - `sm375-*` at 375×667;
  - `dt-*` at the largest text size (root 27.2 px, the size `dynamic-type.shell.ts` uses).
- **Raw measurements:** `docs/qa/2026-12-11/design/measurements.json`.

**Direction:** Direction A ("Refined Native", `docs/design/directions/DECISION.md`) arrived mid-audit. Fixes made here are small and objective. Anything at the component or token level is listed under "For the A implementation" and was not restyled here.

## Counts

| Priority | Found | Fixed here | For A implementation / ERO rebuild | Skipped (file mid-change) |
|---|---|---|---|---|
| P0 (broken or unusable) | 0 | 0 | 0 | 0 |
| P1 (wrong on the phone, visible everywhere) | 2 | 2 | 0 | 0 |
| P2 (objective defect: contrast, clipping, alignment, a11y, copy) | 11 | 6 | 3 | 2 |
| P3 (minor: small targets, spelling, polish) | 9 | 3 | 6 | 0 |
| Taste (not changed) | 5 | – | coordinator | – |

## Fixed

### P1

**1. Seven SF Symbols render as an empty circle on the phone.** These names are used by the UI but are in no list sent to `native.symbols`: not v1's `SYMBOL_NAMES`, not `SHELL_SYMBOLS`, not the ERO list. v1 draws an unknown symbol as a circle, and the phone never asks the renderer for them.

| Symbol | Where it shows |
|---|---|
| `bookmark.circle` / `.fill` | the site bookmark on every ERO tile, post and player |
| `arrow.down.right.and.arrow.up.left` | exit full screen |
| `arrow.up.to.line` | ERO downloads |
| `minus.circle.fill` | Manhwa and Anime Sources › remove |
| `sun.max.fill` | Manhwa reader brightness |

- **Measured:** the source scan listed 7 names; after the fix it lists 0 in this group.
- **Screenshot:** `125-ero-source-dark.png` shows the circles; after the fix the glyphs draw.
- **Fix:** `src/ui/shell/icons.ts`. These names are now in `SHELL_SYMBOLS`, which is asked once at start, and each has a drawn fallback. `speaker.wave.2.fill`, `speaker.slash.fill` and `photo.on.rectangle` also got PC fallbacks.

**2. Manhwa reader, Right to Left: page numbers on the wrong side of the slider.**
- **Bug:** the slider runs right to left (page 1 at the right), but the current page "1" sat at the far left and the total at the right. The thumb at the right showed "1 … 8" reversed.
- **Measured x positions before:** prev 16, current 62, slider 96, total 350, next 380.
- **Measured after:** prev 380, current 350, slider 96, total 62, next 16. The chapter icons are mirrored.
- **Fix:** `src/ui/manga/manga.css`: `.mg-bar-row.is-rtl { flex-direction: row-reverse }`, and the chapter glyphs are flipped.
- **Screenshot:** `77-mh-reader-*.png`.

### P2

**3. Information drawn in `--label-3` fails WCAG AA.** Direction A rule: `--label-3` is decoration only.

| Text | Before: dark / light | Fix |
|---|---|---|
| Anime episode dates `.an-ep-sub` | 2.78 / 2.24 | `--label-2` (6.8 / 4.8) |
| Anime shelf source `.an-shelf-src` | 2.98 / 2.21 | `--label-2` |
| Chapter-count sheet note `.cs-note` | 2.98 / 2.21 | `--label-2` |
| Manhwa reader top bar source `.mg-top-source` | 3.42 | 0.62 alpha (≥ 6) |
| Diagnostics "No problems logged" | 2.98 / 2.21 | `--label-2` (shell.css) |
| ERO footnotes `.tn-m-fnote`, end-of-list `.tn-m-endl` | about 2.98 | `--label-2` |

- **Files:** `src/ui/anime/anime.css`, `src/ui/discover/count-sheet.css`, `src/ui/manga/manga.css`, `src/ui/media/media-ui.ts`, `src/ui/shell/shell.css`.

**4. Anime episode dates in ISO format.**
- **Before:** "2022-04-05". Manhwa and Novels show "Sep 23".
- **Now:** "Apr 5, 2022", with no year in the current year.
- **Fix:** `airDateLabel()` in `src/ui/anime/series.tsx`. Strings that aren't dates are shown as given.

**5. Switch-row explanations cut off.**
- **Bug:** "Show 18+ Titles" (Settings › Manhwa, and the same row in Anime) held 476 px of explanation in 313 px. The ellipsis removed the important half ("…left out of Browse, search, genres, Also On and Migrate").
- **Fix:** `.row-switch .row-subtitle` wraps (`shell.css`).
- **Measured after:** scrollWidth 313 = clientWidth, height 34 (2 lines).

**6. ERO source page: section headers 16 pt off the content edge.**
- **Bug:** "Recently Viewed" and "Popular" started at x = 32. The tiles, chips and search field start at x = 16. The panel `.sec` header is inset for grouped cards; shelves have no card.
- **Fix:** `.tn-v [data-shelves]>.sec` gets no side padding (`media-ui.ts`). The ERO rebuild agent should keep this or replace it.

**7. Reduce Motion is ignored by v2's own UI.**
- **Bug:** v1 honours it (`--dur-push`), but v2 stylesheets have transitions and animations with no reduced-motion rule:

  | Stylesheet | Transitions / animations | Reduced-motion rules |
  |---|---|---|
  | `media-ui.ts` | 28 | 0 |
  | `anime.css` | 6 | 0 |
  | `manga.css` | 9 | 0 |
  | `discover.css` | 3 | 0 |
  | `panel.ts` (sheets/overlays) | 5 | 0 |

- **Fix:** one rule in `shell.css` under `prefers-reduced-motion: reduce`. Transitions finish in 1 ms. One-shot animations finish at once. Spinners, skeletons and counting pulses keep moving so loading still reads as loading.

### P3

**8. Tap targets under 44 pt now get a 44 pt hit area.** The look is unchanged; this uses the existing `::after` rule in `shell.css`.

| Control | Size (pt) |
|---|---|
| Search "Cancel" | 61×22 |
| Anime player "Speed" / "Next Episode" | 32 tall |
| Listen speed and sleep chips (used in the car) | 58×33 |
| ERO filter button | 40×36 |
| Watch feed Close / Sound | 38×38 |

**9. Spelling:** "Colour" → "Color" (Anime › Subtitles). The rest of the app is US English ("Demo Full Color", "Gray").

## Not fixed (needs another owner)

**P2: Backup copy says "share".**
- **Where:** Settings › Web Novels › Backup › Export footer: "A list of your novels to keep or share…". The app has no sharing.
- **Proposed:** "A list of your novels to keep: a spreadsheet (CSV) or plain text. It isn't a backup and can't be restored."
- **Why not fixed:** it is v1 text, so it needs a `tools/v1-wording.ts` patch. Another agent (QA user tests) is editing that file now.

**P2: ERO "Recent" tab, but the screen is titled "History".** Every other section uses "History" for both the tab and the title. Decide with the ERO rebuild (DECISION §6 keeps the tab name "Recent").

**P2: ERO Recently Viewed tiles cut titles to about 6 characters.** "Morning c…" and "Garden s…": three caption icons (download, site bookmark, Saved) take the caption row. The ERO rebuild (§6, no bookmark on a tile at rest) removes the cause. Screenshot: `125-ero-source-dark.png`.

## For the A implementation (component and token level; not changed here)

| # | Pri | Finding (measured) | A spec it maps to |
|---|---|---|---|
| A1 | P2 | **Grid side padding 10 pt vs content 16 pt.** The first cover is at x = 10 while section titles, pills and notes are at 16. This happens in every Library grid and in Manhwa Browse "Everything in General", where the grid at x = 10 sits under a header at x = 16 (`11-manhwa-browse-*.png`). The novel-grid `.mg-vrow` has `padding: 0 10px`. | §3.1: 20 pt gutter, grids get no extra padding |
| A2 | P2 | **Text doesn't scale at the largest Dynamic Type size** (root 27.2 px, `dt-*.png`). The text stays at its px size: `mrow-title` 17 (every More and Settings row in v2), `navbar-title` 21, Discover hero and rows (`dc-kicker` 11.5, `dc-slide-title` 24, `dc-row-note` 13), Manhwa pills 15 and sort 14, Anime tiles (`an-tile-title` 13, `an-tile-sub` 11.5), ERO Home (`src-name` 17, `src-sub` 15, `list-header` 14), `tn-m-badge` 12. v1 screens scale. | §3.2: use the `--fs-*` rem tokens |
| A3 | P2 | **Light-mode status colours fail AA.** `--red #d93a32` on grouped white is 4.09:1 ("Delete All Downloads"). `--green #2f9e57` is 3.06:1 (Insights "Daily average"). Suggested: red `#c4302b` (4.95:1), green `#1f7a40` (4.81:1). | §3.3 colours (token values) |
| A4 | P2 | **Two nav-bar components.** Nav-stack screens: inline title 21/400. `.tn-v` overlays (Developer, Voices, Narration Audio, ERO Search, Genres, source page): `h1` 20/400 with a 32×44 back button. ERO tab headers: `h1` 20/400 with their own header. | §4 nav bar (one component; back = 44 glass circle) |
| A5 | P2 | **Series pages disagree on type.** Anime title 22/800 vs 20/700 (Novels, Manhwa). Count header "12 Episodes" 20/700 vs "30 Chapters" 17/600. Episode title 14.5/600 vs chapter title 15/500. Episode length badge 10.5 pt (under the 11 pt minimum). | §3.2 series title 24/700, rows 17/22 |
| A6 | P3 | **Segmented controls: items 28 tall** (control 32), no 44 hit area: Library options, Reader appearance and settings, Insights ranges, Manhwa reader sheet, ERO source page, chapter-count sheet. The `.is-seg` 44-pt pattern in `shell.css` already exists; apply it to the shared component. `overflow:hidden` on `.segmented-item` rules out an `::after`. | §4 components |
| A7 | P3 | **Pills 34–36 tall.** Manhwa group pills 36: `.mg-pill::after` adds only 4 pt, so 44 is reached. ERO chips 34 sit in a scrolling row, so an `::after` is clipped. The A spec sets pills at 36, so keep a 44 hit area. | §4 pills |
| A8 | P3 | **Off-grid spacing is everywhere** (`measurements.json` › `grid`): 7 (category counts, row padding, history meta gaps), 14 (chips, tabs, sheet header), 10/11 (browse tiles), 9.68 (`mg-pill` clamp), 18/22 (`mrow`), 3/5 (anime tile gaps), 34 and 62 (safe-area-driven, fine). | §3.1 `--sp-*` |
| A9 | P3 | **Tile titles differ per section.** Novels: title over the cover, 14/500. Manhwa: below the cover, 13.5/500. Anime: 13/600. Discover rows: 13/500. The unread badge is top-left 13 bold. | §4 cover tiles (13/16 semibold, badge top-right) |
| A10 | P3 | **ERO History "Clear" sits 14 pt from the right edge** (others 16). | §4 nav bar capsule |
| A11 | P3 | **Copy: Web Novels settings use sentence case; the rest of the app uses Title Case, sometimes on the same screen.** Downloads: "Delete after reading" above "Delete Audio After Listening". Storage: "Read-ahead cache" above "Narration Audio". General: "Incognito mode" above "Swipe Between Tabs". Also "Grid columns", "Text size", "Line spacing", "Mark chapter read at", "Cover cache" and others (about 60 v1 labels; `w31` list in this audit's notes). Fix: one `v1-wording.ts` patch table for Title Case. HIG settings use title-style capitalisation. | copy |

## Checks that passed

- **No share option is visible anywhere.** Every audited screen was scanned for controls named, labelled or test-id'd "share". The only hit is v1's novel-page `share` button, which is `hidden` (`display:none`), plus the Backup copy above.
- **Gallery video controls are within the allowed set:**
  - **Inline post player:** sound, timeline ("Position"), site bookmark, Save (bookmark), full screen.
  - **Watch feed:** Close, sound, site bookmark, Save, scrub bar.
  - Download is only in the post's header, not on the video.
- **VoiceOver back labels name the parent:** "Back to Settings" on every Settings page, "Back to Library" on the Manhwa series page, "Back to More" on Anime › Lists. Covered layers are `inert`. Both issues from QA 2026-12-10 are fixed.
- **Small screen (375×667):** no clipped or off-screen text on any root tab of the five sections; the tab-bar labels fit. Category tabs scroll as designed. The ERO Home tile subtitle "Cos videos, every site" is truncated; the ERO Home is being rebuilt.
- **Accessible names:** every visible control has a name. The only `click-no-role` hit is the ERO Downloads empty-state container, a delegation root and not a control.

## Taste (for the coordinator; not changed)

1. **ERO posts show two bookmark controls twice**: site bookmark and Saved, in the header and again under the video. The two kinds look alike (`bookmark.circle` vs `bookmark`). Consider one Save control with a menu, or clearly different glyphs and labels.
2. **Series headers differ by section.** Anime uses a full-bleed banner with a full-width Start button. Novels and Manhwa use a plain header with a floating Start pill. Direction A §5.3 unifies them.
3. **Settings group headers** are tinted in Manhwa, Anime and ERO, but grey in v1 Web Novels screens.
4. **Library tile title** sits over the cover (Novels) or under it (Manhwa).
5. **Manhwa demo cover art** has the title baked in, so with the caption the title appears twice on demo tiles (demo-only).

## Files changed by this track

- `src/ui/shell/icons.ts`: 9 symbols asked at start, plus drawn fallbacks.
- `src/ui/shell/shell.css`: hit areas (5 more control kinds), switch-row subtitle wrap, Diagnostics contrast, Reduce Motion rule.
- `src/ui/manga/manga.css`: R-to-L scrub row mirror; reader source label contrast.
- `src/ui/anime/anime.css`: two `--label-3` → `--label-2`.
- `src/ui/anime/series.tsx`: `airDateLabel()`.
- `src/ui/anime/settings.tsx`: "Color".
- `src/ui/discover/count-sheet.css`: `.cs-note` contrast.
- `src/ui/media/media-ui.ts`: shelf header alignment; footnote and end-of-list contrast.

**Verification:**
- `eslint --max-warnings=0` on the changed TS files: clean.
- Shell suites a11y, dynamic-type, sections, manga and anime: 35/35 pass.
- `npx vitest run --maxWorkers=2`: 1135 pass, 1 fail. The failure is `backup-ui-inventory`, about the new `tachinovel.v2.anime.libraryView` key from the anime-lists agent.
- `node tools/typecheck.ts`: fails in `src/ui/manga/library.tsx` (`mangaUpdates` route, another agent mid-change) and `tests/shell/robustness.shell.ts`; none of this track's files.
- `npm run build`: over budget on `ui-manga-more.js` (37.6/34 KB); none of this track's CSS is in that chunk.
- `npm run sweep:galleries` (demo mode) at about 01:35: 6 failures:
  - download-post, video post in history, history-clear, saved: these steps reach Saved and History from the ERO Home rows;
  - "ERO home has the Cosplay tile";
  - cosplay: page crashed.

  All six are on the ERO Home, which the rebuild agent was replacing at the time (`ero-home.ts` and `ero-home-model.ts` untracked, `ero-section.ts` and `ero-host.tsx` modified). Under DECISION §6 those rows and the Cosplay tile leave the Home. This track's only ERO changes are a header padding, two text colours, and a 44 pt hit area on the 38 pt Watch-feed buttons and the 40x36 filter button. Re-run the sweep once the rebuild lands.
