# Visual direction research (2026-12-11)

Goal: make TachiNovel v2 *feel* high quality without a rewrite. This file holds what the pros do, which of those principles our current UI breaks, and the sources. Tags: **Measured** = read off a source page or our own screenshot/CSS; **Likely** = well-known practice I could not confirm on a page today.

Current-app screenshots used for the gap list: `current/cur-01-manhwa-library.png`, `cur-02-manhwa-browse.png`, `cur-05-anime-home.png`, `cur-06-switcher.png` (PC shell, demo mode), `cur-07-ero-home.png` (gallery sweep, demo galleries). Current tokens: `vendor/v1/src/ui/styles/tokens.css`, nav title `vendor/v1/src/ui/styles/components.css` (`.navbar-title`), bar `src/ui/shell/shell.css`.

## 1. What the pros do

### Apple platform rules (iOS 26, Liquid Glass)
- **Glass is for the control layer only.** "Don't use Liquid Glass in the content layer"; use it sparingly for navigation and controls that float above content. Regular glass is the default; clear glass over bright media needs a dimming layer (Apple suggests ~35% dark). Content-layer surfaces use the standard materials (ultraThin…thick). *Measured (HIG Materials).*
- **Tab bars float on glass**, hold a short list ("aim for … five or fewer"), single-word labels, filled symbols, and keep labels monochrome when the content is colourful. A search tab sits at the trailing end. Minimise-on-scroll is reserved for bars with an accessory. *Measured (HIG Tab bars).*
- **Type:** default body 17 pt, minimum 11 pt, avoid light weights. Dynamic Type (Large): Large Title 34/41, Title 1 28/34, Title 2 22/28, Title 3 20/25, Headline 17/22 semibold, Body 17/22, Callout 16/21, Subhead 15/20, Footnote 13/18, Caption 1 12/16, Caption 2 11/13. *Measured (HIG Typography).*
- **Large titles are left-aligned and bold**, collapsing to a centred inline title on scroll (standard UINavigationBar behaviour). *Likely (platform behaviour).*
- **8-pt rhythm, 16–20 pt margins**: iOS layout margins are 16 pt (compact) / 20 pt (regular-width phones in many Apple apps); spacing steps 4/8/12/16/20/24/32. *Likely.*

### Media apps
- **Apple TV (iOS 26):** redesigned around vertical poster art with Liquid Glass controls, more titles on screen at once; the art carries the brand, chrome stays neutral. *Measured (Apple Newsroom, 9to5Mac).*
- **Infuse 8:** minimalist redesign, artwork-led, few colours, metadata in quiet secondary text. *Measured (Firecore blog).*
- **Netflix iPhone redesign (spring 2026):** cleaner interface, overhauled navigation and a full-screen vertical "Clips" feed as a discovery entry point. *Measured (9to5Mac, Tom's Guide; sources disagree on rollout timing).*
- **Plex (2025):** Home is a personal page (continue watching first), Discover is separate; artwork used throughout; photo libraries moved to their own app. *Measured (TechCrunch, MacRumors).*
- **Apple Photos (iOS 18):** one scrolling page; the library grid on top, then **Collections** (Recent Days, People & Pets, Memories, Trips, Pinned Collections the user chooses); the "Pinned" shortcut row was the best-received part. Critics: too many overlapping collection types. *Measured (Tom's Guide, MacRumors, MacStories).*
- **Pinterest-style grids:** masonry columns keep each image's own ratio; works for photos, hurts scanning when every tile needs a badge. *Likely.*

### Readers
- **Mihon / Tachiyomi:** library modes Compact grid, Comfortable grid, Cover-only grid, List; per-category tabs with counts; unread + download badges on the cover; solid Material bars; reader with page slider + chapter prev/next. *Likely (docs page fetched covers reader settings only).*
- **Tachimanga / Aidoku / Paperback:** iOS ports of that model; little written design review exists. Aidoku is open source (GitHub). *Measured that reviews are scarce.*
- **Apple Books / Kindle:** reader chrome is minimal and appears on tap; a single progress slider; settings in a sheet ("Aa"). *Likely.*
- **Apple Design Awards 2025 winners** (CapWords, Balatro, Play, PBJ, Taobao, DREDGE, Speechify, Art of Fauna, Watch Duty, Neva, Feather, Infinity Nikki): common thread is a single strong visual idea, generous spacing and consistent motion, not more chrome. *Measured (winner list), Likely (the common thread is my read).*

### Principles distilled (used for scoring in DECISION.md)
1. **Content first:** covers/art carry colour; chrome is neutral (white/grey + one accent).
2. **HIG structure:** left-aligned large titles, glass only on controls, ≤5 tabs + one accessory.
3. **Type scale:** Dynamic Type sizes, ≥11 pt, semibold for emphasis, no long secondary lines.
4. **Spacing rhythm:** one margin (20 pt), 4-pt steps, every edge aligned to the margin.
5. **Density that fits a heavy reader:** enough per screen without cramping.
6. **Consistency across sections** (novels, manhwa, anime, ERO, settings).
7. **Effort on our base** (Preact/DOM + CSS in a WKWebView).
8. **Performance** (backdrop blur and big images cost frames in WKWebView).

## 2. Where our current UI breaks them (gap list)

| # | Gap | Principle | Evidence |
|---|---|---|---|
| G1 | Nav title is **centred, 21 px regular** on root screens instead of a left-aligned bold large title. Root screens read as web pages, not iOS. | 2, 3 | Measured: `.navbar-title { font-size: 21px; font-weight: 400; left: 50% }` |
| G2 | The bottom bar packs **6 targets** (section switcher + 5 tabs) into one capsule; labels crowd, the switcher reads as a tab. | 2 | Measured: shell.css comment "6 items: the switcher + 5 tabs"; cur-01/02 |
| G3 | **Edges don't line up:** grids use 10 px side padding, headers 16 px, cards 16 px. | 4 | Measured: novel-grid padding 4px 10px vs `--gutter: 16px` |
| G4 | Tiles show **heavy count badges** top-left in accent fill on every cover; progress is not shown. | 1 | Measured: cur-01 |
| G5 | Hero subtitles run **2 lines of small grey text**; sections have no rhythm (gaps 10–28 px). | 3, 4 | Measured: cur-02 |
| G6 | Series page: **56–60 pt buttons**, low-contrast "In Library", full-width separators, heavy download glyphs. | 3, 4 | Measured: earlier series-page screenshots in docs/design/series-page |
| G7 | Reader bars take **colour from the page** (muddy), bottom bar is **2 rows / 7 controls**, top bar full-width opaque while bottom is a floating capsule. | 1, 6 | Measured: docs/design/reader-bars |
| G8 | Anime home reuses **portrait poster rows**; no 16:9 continue-watching, no schedule. | 1 | Measured: cur-05 |
| G9 | **ERO Home has no content at all**: four shortcut tiles, then list rows (Saved/History/Downloads duplicate the bottom tabs), then a source list. Nothing to look at, nothing to resume. | 1, 5 | Measured: cur-07 |
| G10 | ERO tab bar glass is so thin the rows underneath read through it ("Gallery Settings" text under the tab labels). | 2 | Measured: cur-07 |
| G11 | Secondary text at 0.66 alpha on pure black is fine, but **tertiary 0.36** is used for real information (dates, counts). | 3 | Measured: tokens.css `--label-3` |

What already works (keep): pure black dark mode, the periwinkle accent, 2:3 cover boxes with fixed ratio (no layout shift), the floating bar idea, SF Symbols, iOS easing curve and push timing.

## 3. ERO Home: discovery-home research summary
- Every premium media home leads with **something to play** (Netflix Clips, Plex continue watching, Apple TV hero) and then **personal rows** (continue, people/following), then **browse paths** (genres/collections), then **the catalogue** (grid). Our ERO Home starts with navigation and has no media.
- Apple Photos shows people as **round avatars**; Pinned Collections are user-chosen shortcuts. That maps to our Following people and to genres/cosplay.
- Library places (Saved, Downloads, Recent) belong in the tab bar only once; duplicating them as rows on Home is what makes ours feel like a settings page.
- Photo sets vs videos need a **different badge, not a different tile shape**, so a grid stays even: videos show a duration pill, photo sets show a count pill with a stack glyph (Photos/Instagram convention, *Likely*).

## Sources
- [HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars)
- [HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials)
- [HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography)
- [WWDC25 session 284: Build a UIKit app with the new design](https://developer.apple.com/videos/play/wwdc2025/284/) and [session 323: Build a SwiftUI app with the new design](https://developer.apple.com/videos/play/wwdc2025/323/)
- Apple Newsroom, June 2025: the new software design (Liquid Glass) and the Apple TV app redesign, apple.com/newsroom (exact article URLs not kept from the fetch)
- [Apple Design Awards 2025](https://developer.apple.com/design/awards/2025/)
- 9to5Mac, 2025: Apple TV app redesign in iOS 26 (vertical poster art), 9to5mac.com (exact article URL not kept)
- [Firecore: Infuse 8](https://firecore.com/blog/infuse-8-now-available)
- [Mihon reader settings](https://mihon.app/docs/guides/reader-settings)
- [Aidoku on GitHub](https://github.com/Aidoku/Aidoku)
- [9to5Mac: Netflix launches iPhone app redesign](https://9to5mac.com/2026/04/30/netflix-launches-iphone-app-redesign-heres-whats-new/)
- [Tom's Guide: Netflix embraces vertical video](https://www.tomsguide.com/entertainment/netflix/netflix-finally-embraces-vertical-video-with-redesigned-iphone-app-heres-what-it-looks-like-now)
- [TechCrunch: Plex revamped mobile app](https://techcrunch.com/2025/03/31/streaming-service-plex-rolls-out-a-revamped-mobile-app)
- [MacRumors: new Plex mobile app](https://www.macrumors.com/2025/04/02/new-plex-mobile-app-now-rolling-out/)
- [Tom's Guide: iOS 18 Photos redesign](https://www.tomsguide.com/phones/iphones/its-time-to-admit-it-the-photos-app-redesign-in-ios-18-delivers-a-better-experience)
- [MacRumors: iOS 18 Photos guide](https://www.macrumors.com/guide/ios-18-photos/)
- [MacStories iOS 18 review (Photos)](https://www.macstories.net/stories/ios-and-ipados-18-the-macstories-review/9)
