# Manhwa Browse: four source groups, the discovery home and the endless grid (design, 2026-12-10)

Status: design only. No app code changed, nothing committed.

**The ask.** Manhwa has four source groups: General (the main one), Romance, Manga, and ERO (only while Show 18+ Titles is on). They are groups of sources, not genres. Browse should let you pick a group and get:
- its own discovery home (hero, rows, genres);
- an endless cover grid you can keep scrolling, like the ERO galleries.

Recommended for You uses General only. The tab bar is Library · Browse · Downloads · History · More.

## Files (view them in order; the board is last)

| # | File | What it shows |
|---|---|---|
| 01 | `01-A-segmented-top.png` | A: top of Browse, General selected |
| 02 | `02-A-segmented-mid.png` | A: scrolled to the "Browse All General" teaser (the search field folds into a bar icon) |
| 03 | `03-A-segmented-grid.png` | A: the pushed "All General" grid with sort chips, scrolled deep |
| 04 | `04-A-segmented-ero18.png` | A: the ERO segment (18+ on) |
| 05 | `05-B-cards-top.png` | B: top of Browse, with the Collections cards |
| 06 | `06-B-cards-group-home-mid.png` | B: the Romance group page in Home mode, scrolled to the end |
| 07 | `07-B-cards-group-grid.png` | B: the Romance group page in Grid mode |
| 08 | `08-B-cards-ero18.png` | B: the ERO group page (18+ on) |
| 09 | `09-C-pills-flow-top.png` | C: top of Browse, General pill selected |
| 10 | `10-C-pills-flow-mid.png` | C: mid-scroll, where the rows end and "Everything in General" begins |
| 11 | `11-C-pills-flow-grid.png` | C: deep in the endless grid. A context bar (sort and filter) joins the pinned pills; back-to-top is in the bar |
| 12 | `12-C-pills-flow-ero18.png` | C: the ERO pill (18+ on) |
| 13 | `13-C-pills-flow-18plus-off.png` | C with Show 18+ off: the ERO pill is gone (A drops the 4th segment and B the 4th card the same way) |
| 14 | `14-board-top-screens.png` | The three top screens side by side |

- **Image size:** every image is 1320×2868 (440×956 pt @3x), dark mode, under 1.2 MB.
- **`gap-pass/`:** the current app as it is today, built from this worktree in demo mode at 440×956 @3x. It holds Manhwa Browse (the `cur-*` files are from the PC shell, which draws no icons; `crawl-manga-browse.png` is from the crawler environment, with icons and safe areas), plus the ERO home and the ERO source grid.
- **`src/`:** the mockup source.
  - `base.html` is the real Manhwa Browse DOM, dumped from the built app.
  - `app.css` is the app's full CSS, dumped the same way.
  - `mock.js` and `mock.css` add the new parts, using the app's own classes (`segmented`, `chip`, `dc-row`, `gs-item`, `novel-grid`, `navbar`, `tabbar`).
  - To re-render: `node src/render.mjs <src dir> <out dir> A-top=01 …`. It runs hidden WebKit at 440×956 @3x, dark. The hash is `<A|B|C>-<top|mid|grid|ero|eroOff>`.

**Limits of the mockups:**
- The fonts are Segoe UI because Windows has no SF Pro. The app's own PC screenshots have the same limit.
- Covers are placeholder art, and series names are invented. Sources are "site N" only.
- The images are static, so they show no motion.
- How it feels in the hand still needs the owner's phone.

## Gap pass: the app today

1. **Browse merges every source into one home** (hero, Continue Reading, Recommended, Popular, Latest, Genres). ERO is the first *genre chip*, which opens a grid of the 18+ sources. Nothing models Romance or Manga as groups. The sources only know `nsfw`, and `source-groups.ts` splits All · General · ERO · Candidates for Settings only.
2. **The endless grid exists, but only behind a genre chip or search** (`MergedGrid` / `useMergedGrid` in `src/ui/manga/discover.tsx`: pages every source in step, dedupes, IntersectionObserver sentinel). There is no "browse everything" entry point.
3. **The ERO galleries' source page already does "a row, then an endless grid"** (a Recently Viewed row, then the Popular 2-column grid that keeps loading), with Popular · People · Genres segments and type chips. Option C reuses that rhythm, so the two sections feel like one app.
4. **The tab bar today is Library · Updates · Browse · History · More.** The mockups show the requested Library · Browse · Downloads · History · More, with the Downloads icon taken from the ERO tab bar.
5. **Small things seen on the way:**
   - Demo covers bake the title into the art and repeat it below the tile, so the title shows twice. This is a demo-only issue.
   - The "large" navbar is a centered title with the search field as its accessory, not the iOS left-aligned large title. The mockups keep the app's style.
   - The PC shell (`tests/helpers/pc-shell.ts`) has no icon stand-ins and no safe-area insets; the crawler env has both. Use the crawler env for visual review.

## How polished apps solve "sections inside Browse" and "discovery vs grid"

These are from knowledge of the apps, not fresh screenshots. I copied no assets.

- **App Store / Apple Music.** Each peer area (Today, Games, Apps) is its own discovery home of rows. Every row has **See All**, which pushes a dedicated list or grid. Segmented controls are kept for 2–4 *views of the same thing* (e.g. Charts: Paid | Free), not for navigation. This is pattern A/B's "row → See All → grid".
- **Netflix (iOS).** Category pills (TV Shows · Movies · Categories ▾) sit under the logo. A pill swaps the whole home for a filtered home with the *same* row layout. The pill bar slides away when you scroll down and returns when you scroll up. The home never turns into a grid. This is the closest to C's pills.
- **Spotify / YouTube home.** Sticky filter chips at the top (All · Music · Podcasts / topic chips) re-filter one feed, so there is no second screen. Chips used as a group switcher read as lightweight and swap instantly.
- **Mihon / Tachimanga.** Browse is a source list. A source opens a single endless cover grid with Popular / Latest / Filter at the top, and there are no discovery rows at all. For manhwa readers the grid *is* the core idiom, so it must be one gesture away.
- **Pinterest.** The home is one endless masonry feed, with top tabs that switch feeds. Scrolling is the only gesture, and discovery and "everything" are the same surface. This is C's "no toggle" idea.

**Takeaways:**
- Group = a top-level switch that swaps the entire home, and it must be instant (cached per group).
- The rows should lead *into* the grid rather than compete with it.
- Never put a horizontal-swipe page switch on top of horizontal carousels.

## Option A: segmented control + "Browse All"

- **Layout:** a segmented control (General · Romance · Manga · ERO 18+) is pinned under the search field. Each segment is a full discovery home for that group. Near the end, a "Browse All <group>" teaser (6 covers plus "Open the full grid") pushes the endless grid screen with sort chips. Every row's See All opens the same grid with that sort.
- **Pros:**
  - The most iOS-native look.
  - The four groups are obvious.
  - The grid is a clean, separate screen that is easy to virtualize, and swipe-back returns to the home.
- **Cons:**
  - The segmented control is at about y=220 pt on a 956-pt-tall phone, which is a stretch for one hand.
  - Four equal segments leave little room. "ERO 18+" only just fits, and a fifth group would not.
  - A segmented control is HIG-correct for views of one thing, but here it is navigation.
  - The grid is a *second* screen. It is found at the bottom of the home or through See All, and the teaser makes the home longer.
  - If the planned horizontal swipe between groups is put on the content, it fights the hero carousel and every row. It could only live on the control itself.

## Option B: group cards, then a group page with Home | Grid

- **Layout:** Browse becomes a hub: search, then four Collections cards (cover fan, name, source count, an 18+ mark on ERO), then Continue Reading and Recommended for You (General) and New This Week. A card pushes the group page, which has a Home | Grid segmented control. Home holds that group's hero and rows, and its end has an "Everything in <group> (Grid)" button. Grid is the endless grid with sort chips.
- **Pros:**
  - The prettiest first screen, and the groups feel like destinations.
  - The Home | Grid toggle is explicit, so nobody wonders where "everything" is.
  - Each group page is self-contained, which makes it easy to keep its state.
- **Cons:**
  - One extra level: every group, including the main one (General), is a tap plus a toggle away.
  - The root shows General rows while General is also a card, which is redundant and confusing.
  - The cards push the real content down about 420 pt.
  - The toggle is a mode switch that hides half the content. People stay in whichever mode they landed in.
  - Group pages are pushed, so the tab bar hides there (app rule), and Downloads/History are a back-swipe away.
  - The toggle is again at the top of the screen.

## Option C: pinned pills, rows flow into the endless grid (no toggle)

- **Layout:** the pills (General · Romance · Manga · ERO 18+) sit under the bar and stay pinned while you scroll. The group's discovery home comes first: hero, Continue Reading and Recommended (General only), Popular, Latest, Genres. Then the same scroll continues straight into **"Everything in <group>"**, an endless 3-column grid with a sort pill (Popular ▾).
- **While scrolling:**
  - Once you are in the grid, a thin context bar joins the pinned header: "Everything in General · Popular ▾ · filter".
  - The search field folds into a bar icon.
  - Back-to-top appears in the bar, like the ERO source page.
- **Shortcuts:** a grid icon in the bar jumps straight to Everything, and rows' See All also jump there with that sort applied.
- **Pros:**
  - It answers the owner's "both, and it flows": there is no mode to pick, discovery is the opening of the grid, and you keep scrolling.
  - It matches the ERO galleries' row-then-grid page, so the app feels like one product.
  - Pills are lighter than a segmented control, scroll sideways if a group is ever added, and read as "switch the whole feed" (Netflix, Spotify).
  - There are no pushed screens, so the tab bar stays visible.
- **Cons:**
  - **Header height in the grid:** title + pills + context bar is about 140 pt below the status bar. The fix is the Netflix/YouTube move: hide pills and context on scroll-down and bring them back on scroll-up. It is not drawn, because the owner asked for pinned pills.
  - **Scroll performance:** the hero, five rows and an unbounded grid share one scroller. This needs `content-visibility: auto` on grid items and a page cap or windowing after about 300 items, or the WKWebView's memory grows. `NovelGrid` is not virtualized today.
  - **State per group:** each pill must remember its own scroll offset and loaded grid pages. Without that, switching groups and coming back drops you at the top, and that would feel broken.
  - **Discoverability of the grid:** it is "below the fold". Mitigated by the grid icon, See All jumping down, and the ERO precedent.
  - **Thumb reach:** the pills are at the top too. Mitigations: tapping the Browse tab again scrolls to top, and the pills reappear on scroll-up.
  - **Gestures:** none added. The planned horizontal swipe between sections must not be bound to the content area: the hero and rows already scroll sideways, and the hero track has `overscroll-behavior-x: contain`. If swipe-to-switch-group is wanted, bind it to the pill bar only.

## Recommendation: C

C is the only option where the discovery home and the endless grid are one continuous surface. That is what the owner described ("browse one of those 4" + "an endless gallery-format scroll" that "looks good and flows"). It also reuses the pattern the ERO galleries already ship.

Keep these refinements when building:
1. Per-group cache of the home plus grid pages and scroll offset, so switching is instant.
2. Hide pills and context on scroll-down, show them on scroll-up (Netflix/YouTube), if the pinned header feels heavy on the phone.
3. Rows' See All scroll to Everything with that sort; no second grid screen.
4. Tapping the active pill scrolls to the top of that group. The grid icon jumps to Everything.
5. ERO pill only while Show 18+ Titles is on and an 18+ source is on. If it is turned off while ERO is selected, fall back to General. The "18+ sources only" banner tops the ERO home.
6. Recommended for You appears on General only. Continue Reading is General-only too, or filtered to the group's sources; owner's call.
7. No content swipe between groups.

Fallback if the owner prefers explicit screens: A. B is the weakest for daily use, because General is buried one level down.

## Effort estimate (agent work, tested through `npm run check` and a CI build)

| Piece | C | A | B |
|---|---|---|---|
| Group on each source: `group: 'general' \| 'romance' \| 'manga' \| 'ero'` in the private adapters plus an override in Settings › Manhwa › Sources (ERO = nsfw stays). This adds a "Group" picker next to All · General · ERO · Candidates in `source-groups.ts` | 0.5 d | 0.5 d | 0.5 d |
| `loadHome` per group (`homeSources` filtered), per-group cache and state, prefetch on idle | 0.75 d | 0.75 d | 0.75 d |
| Grid: `useMergedGrid` for "everything" (Popular/Latest listings of the group's sources), sort pill, filter; `content-visibility` + page cap | 0.75 d | 0.5 d (own screen) | 0.5 d |
| Header: pills / segmented / cards in the navbar accessory; search folds on scroll (small `Screen` prop in the vendored v1 component); context bar via an IntersectionObserver on the Everything header; back-to-top | 0.75 d | 0.5 d | 1 d (hub + cards + group page + toggle) |
| Tab bar change (Updates → Downloads), if not already done elsewhere | 0.25 d | 0.25 d | 0.25 d |
| Shell test (`tests/shell/manga.shell.ts`), unit tests for group rules, crawler sweep, screenshots | 0.5 d | 0.5 d | 0.5 d |
| **Total** | **≈ 3.5 d** | **≈ 3 d** | **≈ 3.5 d** |

All three need one CI build for the phone check, with no Swift changes. Open question for the owner: is the Romance/Manga split decided per source by us (adapter metadata) or by him (picker in Settings)? The estimate covers both.
