# QA 2026-12-10: new and changed sections (demo mode)

**Tester:** QA agent (report only, no app source edited).
**Build:** working tree of `media-galleries` at 7c55173-dirty, built 18:3x with `buildAll({ flavor: 'personal' })` into `.cache/qa-www-1210`. Other agents were editing during the run, so this is a snapshot of a moving tree.

**How it was driven:**
- the real built UI and core in headless Playwright WebKit;
- `tests/crawler/env.ts` (CrawlEnv): seeded store, synthetic galleries, emulated safe areas of 62/34, touch, iPhone UA;
- resized to **440x956**;
- Manhwa and Anime Demo Sources on;
- every screen in light and dark.

No real site was loaded: the page's outside requests are refused, and galleries are `tests/crawler/fake-gallery.ts`.

The driver is a small REPL kept out of the repo, so `npm test` and lint never see it: `C:\Users\pokem\AppData\Local\Temp\claude\s\064493014163\scratchpad\qa\repl.ts`. Run `node repl.ts [--no-build]`, then POST JS to `127.0.0.1:47811`.

**Screenshots:** `C:\Users\pokem\AppData\Local\Temp\claude\s\064493014163\scratchpad\qa\` (`NN-name[-light|-dark].png`, 440x956 CSS px).

## Counts

| Severity | Count |
|---|---|
| Blocker | 0 |
| Major | 0 |
| Minor | 9 |
| Polish | 14 |
| Can't test in demo mode (gaps) | 5 |
| Test-suite findings | see the end |

## Issues, most severe first

### Minor

**1. Back buttons name the wrong parent, or none, on Settings screens.**
- **Steps:** Settings (section switcher) › open each row; read `nav-back`'s `aria-label`. The chevron is icon-only, so the label is what VoiceOver says.
- **Expected:** "Back to Settings" on every Settings page, and "Back to Web Novels" one level down.
- **Actual:**

  | Screen | Label |
  |---|---|
  | Web Novels, Manhwa, Anime, ERO, PC Sync | "Back" (no parent) |
  | Storage, About, Developer | "Back to More" |
  | Settings › Web Novels › Library, Reader, Extensions, Downloads | "Back to More" |
  | General, Appearance, Backup & Restore, Help & Tips | "Back to Settings" (correct) |

  The new Manhwa screens (genre, Search, series, Downloads, source page) and the anime series also say only "Back".
- **Suspected files:**
  - `src/ui/shell/settings-screens.tsx:144,170,212`, `src/ui/manga/more.tsx:103`, `src/ui/anime/more.tsx:150`: they use `back` (true), not `back="Settings"`;
  - `vendor/v1/src/ui/screens/settings.tsx:253,316,420,501,586,596,663`: `back="More"`.
- **Screenshot:** `07-settings-home-*.png` (labels only; nothing visual).

**2. Screens under the top one are not inert.**
- **Steps:** Settings › Web Novels › Reader; read the `.nav-root > .layer` attributes.
- **Expected:** covered layers have `inert` or `aria-hidden`, so VoiceOver can't reach the screens underneath.
- **Actual:** all three layers (root, Web Novels, Reader) have neither, so two back buttons are in the accessibility tree at once.
- **Suspected:** the shell nav stack (`src/ui/shell/app.tsx` / v1 `state/nav.ts`).

**3. ERO home always shows "Back to top", even at the top.**
- **Steps:** switch to ERO (Home tab) without scrolling.
- **Expected:** the arrow fades in only after about 1.5 screens (`src/ui/media/back-to-top.ts`).
- **Actual:** opacity is 1 with `scrollTop` 0. The gallery screens use `.tn-m-top`, which has fade CSS (`media-ui.ts:443-446`); the ERO home button is `.tn-ero-top`, and no CSS hides it.
- **Suspected:** `src/ui/media/ero-section.ts:82`, plus the missing CSS for `.tn-ero-top` / `.is-on`.
- **Screenshot:** `49-ero-home-dark.png` (top right).

**4. Touch targets under 44 pt on the new screens.** Measured bounding boxes (W x H, CSS px = pt):
- Anime series:
  - "Download episodes" icon button (`anime-episode-download-menu`) **17x17**;
  - episode sort `anime-episode-sort` 59x18;
  - Sub/Dub segments 124x28;
  - genre chips 28 tall;
  - Add to Library 143x38.
- Manhwa:
  - select bar Cancel 58x22 and Select All 77x22 (`chapter-downloads.tsx:226-233`);
  - Sources segments All/General/ERO/Candidates 93-124x28;
  - Keep/Drop 57x32;
  - series genre chips 28 tall.
- Browse homes (both sections): Discover genre chips 28 tall, hero Read Now / Watch Now / Details 36 tall (`src/ui/discover/home.tsx`).
- Sheets: Close 30x30.

The worst is the 17 pt anime download icon. **Screenshots:** `34-anime-series-ok-light.png`, `15-manhwa-select-mode-dark.png`, `27-settings-manhwa-candidates-light.png`, `05-manhwa-browse-bottom.png`.

**5. An anime title the site removed is offered at the top of Browse › Recommended, then fails with a generic error twice.**
- **Steps:** Anime › Browse › Recommended › first tile (Hunter Rank Zero, the demo's `removed` title).
- **Expected:** removed titles are kept off the home rows, or the page shows one clear "Removed by the site" state with a way out (Find in other sources / Remove).
- **Actual:**
  - "Something Went Wrong / The site removed this title." shows twice, once for details and once for episodes;
  - there's no action;
  - "Add to Library" is still offered.
- **Suspected:** `src/ui/anime/series.tsx:188,265` (generic ErrorState for `REMOVED`) and the discover rows (`src/ui/anime/discover.tsx`).
- **Screenshot:** `33-anime-series-dark.png`.

**6. The Manhwa Updates badge comes back for the same chapters.**
- **Steps:**
  1. Manhwa: the badge shows 8.
  2. Open Updates: the badge clears.
  3. Relaunch or refresh: the badge is 8 again, with no new chapters.
- **Cause:** `markUpdatesSeen` zeroes the signal, but `countNew` counts every *unread* update whenever the engine knows read state (`src/ui/manga/data.ts:120-137`).
- **Expected:** one rule. Either the badge = unread new chapters (don't clear on open), or it = found since last opened.
- **Screenshots:** `02-manhwa-library-dark.png`, `30-manhwa-library-source-removed-light.png`.

**7. Anime downloads: quality and version can't be picked when downloading, and the player's quality list doesn't match the file.**
- **Steps:**
  1. Series › Download episodes › any action: a native sheet with Next 5 / All Unwatched / All Episodes and "In Sub (this show's audio)". No quality choice; it uses Settings › Anime › Downloads › Quality (1080p).
  2. Play the downloaded E1 › Quality and speed.
- **Actual:** the menu offers "Auto | 720p" for a file listed as "Sub · 1080p".
- **Expected:** the quality list matches what was downloaded. Also say in the sheet which quality will be used, or let it be picked; the brief asks for "download (sub/dub, quality)".
- **Suspected:** `src/ui/anime/series.tsx` download menu, `src/ui/anime/web-player.tsx`, `src/ui/anime/demo.ts`.
- **Screenshots:** `36-anime-ep-download.png`, `41-anime-player-quality-menu.png`.

**8. Library category counts ignore the active filter.**
- **Steps:** Manhwa › Library › Sort and filter › Downloaded.
- **Actual:**
  - Default shows "Nothing Here – No series match these filters" while its pill still says **2**;
  - Plan to Read says **1** and is empty.
- **Expected:** the pills count what the filter shows (Tachiyomi behaviour), or say which filter is on.
- **Suspected:** `src/ui/manga/library.tsx`.
- **Screenshot:** `23-manhwa-library-downloaded-filter-*.png`.

**9. The ERO inline (post page) video bar has more than the allowed controls.**
- **Rule:** fullscreen/exit, volume and bookmark only.
- **Actual:** the inline bar has Sound, a **Position slider**, a **time label**, site Bookmark, Save and Full screen (`src/ui/media/media-ui.ts:3243`, documented there as "a thin timeline").
- The Watch feed itself is compliant: Close, Sound, Bookmark on site, Save.
- Severity is minor, pending the owner: confirm whether the thin timeline counts as allowed. No share control anywhere (see Passed).

### Polish

| # | Where | What (expected vs actual) | Suspected file | Screenshot |
|---|---|---|---|---|
| P1 | Manhwa › More › Downloads, Pause All | Items still read "Waiting" while the whole queue is paused (only the footer says paused); a single paused item reads "Paused". Expected "Paused" on every item while paused | `src/ui/manga/downloads-screen.tsx:36-44` | `19-manhwa-queue-paused-light.png` |
| P2 | Downloads queue rows | "Eternal Archmage · Chapter 83: Chapter 83": the number is repeated when the chapter title is just "Chapter N". The row icon is a generic book: covers that are `data:` URLs are dropped (`core/manga/downloads.ts:~390`), which hits every demo source | `downloads-screen.tsx`, `core/manga/downloads.ts` | `19-…png` |
| P3 | Queue item action sheet | "Move to Top" is offered for the item already on top | `downloads-screen.tsx:56` | – |
| P4 | Settings › Manhwa › Candidates | Explanation cut off: "Keep or Drop each one. Dropped sources are turned off: Browse a…" | `sources-settings.tsx:176` | `27-settings-manhwa-candidates-light.png` |
| P5 | Settings › Manhwa › All | After verdicts, Dropped "Demo Candidate B" sorts above Kept "A" | `source-groups.ts` / `sources-settings.tsx` | `28-settings-manhwa-after-verdicts.png` |
| P6 | Source rows (All / General / ERO) | Each row has a chevron **and** a switch side by side; tapping the row opens the catalogue, which isn't obvious | `sources-settings.tsx:129-131` | `09-settings-manhwa-sources-light.png` |
| P7 | Reader, Double | The spread of pages 4-5 reads "Page 5 of 9"; expected "Pages 4-5 of 9" | `src/ui/manga/reader.tsx` | `25-manhwa-reader-double.png` |
| P8 | Select Chapters mode | Selected rows get only a faint tint (no checkmark); hard to see in dark | `chapter-downloads.tsx` | `15-manhwa-select-mode-dark.png` |
| P9 | Anime series, episode sort | The button shows "Oldest" while the list is already oldest-first, and its aria-label says "Newest first". Show the current order or the action, not both | `src/ui/anime/series.tsx` | `34-anime-series-ok-light.png` |
| P10 | ERO Watch feed | Length shown twice ("14:53 · 9.6K views" and another "14:53"); a cut-off round control peeks at the bottom right edge of the video (y≈770) | `media-ui.ts` feed info | `52-ero-watch-dark.png` |
| P11 | Anime demo note | Lower contrast than the Manhwa demo note (same text role) | `src/ui/anime/anime.css` | `32-anime-browse-light.png` |
| P12 | Manhwa reader | Chapter 7 reads "Page 4 of 8" in the list but "Page 4 of 9" in the reader. Demo seed only: `demo.ts` seeds `pageCount: 8` | `src/ui/manga/demo.ts:~155` | `14-…`, `24-…` |
| P13 | Demo only: "All Chapters" order | The demo engine queues newest → oldest (147→1) because `demo.ts:448-452` rebuilds the list from `chapterList` (newest first). The real path keeps the order (`core-adapter.ts:337` maps keys in order). Demo runs don't show the true order | `src/ui/manga/demo.ts` | `18-manhwa-queue-running-*.png` |
| P14 | Removed-source library tile | The cover becomes a grey placeholder. Demo covers are `data:` URLs; check that a real source's cached cover survives the removal | `src/ui/manga/library.tsx` | `30-manhwa-library-source-removed-light.png` |

PC shell only, not an app bug: `speaker.wave.2.fill`, `bookmark.circle` and the photo-count glyph render as empty circles because the crawler answers `symbol()` with null and these have no bundled SVG fallback. On the phone SF Symbols draw them. Worth adding fallbacks so QA screenshots are readable.

## Can't test in demo mode (gaps)

1. **Manhwa "Open site to verify"** (`src/ui/manga/verify.ts`): demo sources never return `CLOUDFLARE`. Only unit-level coverage.
2. **Manhwa offline reading after download:** demo pages are generated in the page (`data:` SVG), so `context.setOffline(true)` changes nothing; a not-downloaded chapter also opened offline. Needs a fixture source with network pages.
3. **Downloads › Retry / Retry Failed:** the demo engine never fails. A failure-injection switch in `demo-downloads.ts` would make it testable.
4. **Layout shift:** WebKit has no `layout-shift` PerformanceObserver entries. Checked by eye only: skeletons and fixed cover boxes held; no jumps seen.
5. **Sharpen Low-Res / Smooth Motion rows** only show when native `videoCaps` says `upscale` / `smooth`. The crawler answers `{ upscale: false }`, so they are hidden in every PC run. Checked by overriding the answer (see Passed).

## Passed

**Shell-wide**
- 5-section switcher: Web Novels · Manhwa · Anime · ERO · Settings in order, no label clipping at 440 pt.
- Each section has its own bar.
- Safe areas: bars at y 62 and the tab bar ends 22 pt above the 34 pt home area.
- No console errors or page errors in the whole session (0 / 0).

**Manhwa**
- Browse is a discovery home (no source list):
  - hero, Continue Reading, Recommended, Popular, Latest Updates, genres;
  - the ERO chip is first while Show 18+ is on, and disappears when it's off;
  - search with 18+ off returns only general sources (checked by `data-key`);
  - the ERO chip grid works.
- **Series page:**
  - chapter list (virtualised, 147 rows);
  - Download sheet with Next 1/5/10, All Unread, All, Select…, counts correct, footer about locked chapters;
  - downloaded marks on rows;
  - Resume FAB;
  - no share control.
- **Select mode:** count updates ("Download 2"); the last row stays above the bar (810 < 850).
- **Downloads queue:**
  - Pause All / Resume All;
  - per-item Pause and Move to Top (native sheet; Pause gives "Paused");
  - drag reorder via the grip (44x48 target);
  - per-series sizes, Delete All present.
- **Library:**
  - cover badges (unread + downloaded count);
  - Downloaded filter;
  - "Source removed" tile with a native sheet: Find in Other Sources / Remove from Library.
- **Reader:**
  - webtoon strip plus previous/next chapter cards;
  - R to L, L to R and Double modes (one page, one page, two pages);
  - bars toggle.
- **Settings › Manhwa:**
  - Reader, Show 18+, Downloads (Wi-Fi Only, auto, Delete After Reading, badges, Manage);
  - sources with All · General · ERO, plus Candidates when trial sources exist;
  - Keep/Drop with "n of m reviewed", Kept/Dropped marks;
  - Dropped turns the source off;
  - letter-fallback logos.

**Anime**
- Tabs Library · Browse · Downloads · History · More.
- Browse is a discovery home with no source list.
- Series page with Sub/Dub and seasons.
- Episode download from the row (progress %), and Download Episodes (native sheet).
- Downloads tab: Downloading section with pause/cancel; per-show list with size, quality, subtitles; delete.
- History with remove and clear.
- **Web player:**
  - Fill (cover, 440x956) / Fit (contain, 440x248) from Quality › Picture;
  - pinch in → Fit and pinch out → Fill (gesture events);
  - the choice is app-wide (`tachinovel.v2.videoFit`) and shared with ERO.
- Settings › Anime: player, subtitles, quality, 18+, download quality, sources on/off, Edit, demo.

**ERO**
- **Settings › ERO:**
  - no Enhance text anywhere;
  - with iOS 26 caps (`videoCaps` → upscale + smooth), "Sharpen Low-Res Videos" and "Smooth Motion (60 fps)" are present;
  - Full-Screen Videos follows the app-wide Fill/Fit.
- **Feed:** fill (cover, full height) vs fit (contain) by pinch, both ways.
- **Downloads:** post Download → "Downloaded"; the Downloads tab lists it with its size, and has the Wi-Fi only control.
- **No share controls**, checked on every screen visited (novel page, manhwa series/reader/downloads, anime series/player, ERO home/gallery/post/feed/downloads). The novel page's v1 Share is hidden, and its action sheet has no Share entry.

## Test suites

- **Unit, run 1** (`npx vitest run`, default workers, 18:26): 11 files / 7 tests failed of 829.
  - Six suites hit the 120 s `beforeAll` timeout while running `buildAll`: backup-import, build, media, personal-flavor, source-switches, third-party.
  - core-vm x2, security and diagnostics hit the 60 s test timeout.
  - `delivery` "under 1 ms per sentence" measured 2.46 ms.
  - `media-list` "Videos / Photos / Both" and "media.cancel stops the gather" failed (4 vs 5 pages read).
- **Unit, run 2** (`--maxWorkers=2`, below-normal priority, 18:52): 821 passed, 6 failed, all in `tests/revendor.test.ts`.
  - That run was launched from `cmd.exe`, where the test's `shell: 'bash'` (`tools/vendor-v1.ts:71`) resolves to WSL `bash.exe`, and git reports "not a git repository".
  - Rerun from Git Bash: revendor 6/6 and media-list pass.
- **Verdict:** every run-1 failure passed on the same code under lower load, so they are **load flakes**, not regressions.
  - Builds and perf budgets time out when ~70 workers each build in parallel.
  - The media-list cancel test races its page count.
  - Two robustness notes:
    - `tests/source-switches.test.ts:163` `afterAll` throws `rmSync(undefined)` when `beforeAll` timed out (a second, misleading error);
    - `revendor` depends on Git Bash being the `bash` on PATH.
- **Shell suites** (`npx vitest run --config vitest.shell.config.ts --maxWorkers=1`, 18:53, 540 s): **28/28 files, 131/131 tests pass.**
- **`npm run sweep:galleries`** (19:0x): **132/136 pass, 0 console errors, exit 1.** All four failures are in the video-shape block:
  - "a 9:16 / 2:3 / 3:4 video shows its whole frame": got `cover` at 402x874 (crop 18 / 31 / 39 %), want `contain`;
  - "a late-sized stream with a 16:9 poster ends in its own vertical box": video `cover` 402x874, poster 402x226.

  Probably **stale expectations, not an app regression**:
  - Fill is now the app-wide default (`src/ui/native/video-fit.ts`);
  - Fill crops up to `FILL_MAX_CROP` = 50 %, so cropping 18-39 % is what Fill should do.

  `tools/gallery-sweep.ts` needs to assert per mode (Fit gives the whole frame, Fill covers ≤ 50 %). Keep the late-sized-stream check open until someone confirms in Fit mode that the box takes the video's own shape. Not counted as app issues above.
