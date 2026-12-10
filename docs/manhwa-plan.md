# Manhwa / manga section: technical plan

Status: plan only, 2026-12-10. Personal flavor only; the store flavor stays an empty shell (roadmap D3).
Tags: **Measured** = I checked it today (command or file), **Likely** = strong evidence but not run, **Guess** = judgement.

## 0. The answer in five lines

1. **Primary route: Aidoku sources** (Rust compiled to WASM, built for iOS with no JIT). One host inside our core runs them. There are 209 sources in the community list, 117 of them English, Apache-2.0/MIT, updated yesterday (Measured).
2. **Gap filler, needed from day one: our own JS manga adapters** (`tachinovel-manga/1`). They run in the same sandbox and rate limiter as the gallery adapters and stay private like them. Aidoku covers only 6 of the 18 sources Kasta actually reads from (76 of 152 known series). **All 12 missing sources are adult sites** (Measured, domain match against his backup).
3. **Optional PC companion: Suwayomi-Server** (MPL-2.0) on the 4090 PC runs his exact 75 Tachiyomi extensions. It is a bonus for 100% coverage and bulk downloads; the phone never needs it.
4. **Tachimanga backup import** reads its SQLite database natively and maps it into our model. Discovery then learns from his 152 known series and the 11.8k browse-cache rows.
5. **Biggest unknown:** whether JavaScriptCore runs WebAssembly without JIT. The cheapest test is a 30-line device probe (§5). If it fails, the same host runs on WasmKit (MIT) in Swift and our TypeScript code stays the same.

## 1. Sources: how Tachimanga does it, and what we can run

**Tachimanga (Measured from his backup):** the `.tmb` holds `extensions/*.jar` (75 Tachiyomi APKs converted to JAR, R8-obfuscated) and `prefs/suwayomi.tachidesk.source_<id>.plist`. So it embeds the Suwayomi/Tachidesk server (JVM) on iOS and runs Kotlin extension bytecode. How it gets a JVM onto iOS without JIT is undocumented: closed source, Guess = an interpreter JVM. **We can't copy this:** we have no Mac, there is no open-source iOS JVM to start from, and Kotlin extensions also need Android/OkHttp/Jsoup stand-ins. Also, the main Keiyoushi index lists 2 entries today (Measured, `keiyoushi/extensions@repo/index.min.json`; see the FAKKU DMCA in app-store-risk.md).

| Ecosystem | Runs in our app? | Size / health | Licence | Verdict |
|---|---|---|---|---|
| **Aidoku** ([app](https://github.com/Aidoku/Aidoku), [aidoku-rs](https://github.com/Aidoku/aidoku-rs), [community sources](https://github.com/Aidoku-Community/sources), list `https://aidoku-community.github.io/sources/index.min.json`) | Yes: one WASM module per source, `.aix` package (`Payload/main.wasm` + `source.json`). The host provides imports `net`, `html`, `std`, `env`, `defaults`, `canvas`, `js`; data crosses as [postcard](https://docs.rs/postcard) bytes (aidoku-rs `Cargo.toml`) | 209 sources (117 en; content rating 0/1/2 = 51/101/57) plus 34 legacy (Measured). The iOS app interprets WASM with [Wasm3](https://github.com/Skittyblock/Wasm3) (Measured, Package.resolved), so interpreted speed is proven on iPhones | aidoku-rs MIT; sources Apache-2.0/MIT; **[AidokuRunner](https://github.com/Aidoku/AidokuRunner) is source-available, NOT licensed for reuse (README); the app is GPL-3.0.** Don't copy either. Reimplement the host from the aidoku-rs import declarations (MIT), its test-runner (wasmer + scraper + boa), and [Sumidoku](https://github.com/Sumidoku/Sumidoku) (MIT Rust server that already runs Aidoku WASM: imports, JS, canvas, partial results, `.tachibk` import) | **Primary** |
| Own JS adapters (`tachinovel-manga/1`) | Yes: same pattern as `src/core/media/host.ts` (plugin scope, cheerio, cookies, `rate.ts`) | As many as we write. 8 of his 18 used sources are known Tachiyomi themes (Measured from JAR class refs, 7 theme families: madara, mangathemesia (2 sites), heancms, iken, ezmanhwa, vinetheme, kemono). Port each theme once from [keiyoushi multisrc](https://github.com/keiyoushi/extensions-source) (Apache-2.0, keep NOTICE) or [HaruNeko](https://github.com/manga-download/haruneko) (Unlicense, ~1,000 site modules as reference) | ours | **Gap filler** (adult sites, private repo) |
| Paperback 0.9 (JS) | Possible (async JS fits JSC) but needs a shim of the whole `Application.*` runtime | Spread over dozens of small repos, many GPL-3.0 ([compilation list](https://github.com/PaperbackExtensionRepo/Paperback-Extension-Repo-Compilation-List)); [extensions-common](https://github.com/Paperback-iOS/extensions-common) MIT, last touched 2023 | mixed | Later, only if a needed site exists only there |
| Mihon/Keiyoushi (Kotlin APK) | No (JVM + Android APIs) | — | Apache-2.0 | Only through the PC companion |
| Suwayomi-Server ([repo](https://github.com/Suwayomi/Suwayomi-Server)) on the PC | Phone calls its GraphQL API over LAN/Tailscale | Runs his 75 JARs + repo unchanged | MPL-2.0 | **Optional companion** |
| LNReader JS | Already in v1 (novels only) | — | MIT | n/a |

**Host design (Aidoku):**
- **Contract:** one `MangaSource` contract in `src/core/manga/contract.ts`: home, listings, search + filters, details, chapters, pages, image request. Two hosts implement it (Aidoku, JS adapter); the companion becomes a third.
- **Imports in TypeScript:**
  - `html` on cheerio (already bundled);
  - `net` on our HTTP;
  - `std`/`defaults`/`env`, plus a postcard codec matching the aidoku-rs serde structs;
  - `js` evaluated in a fresh sandbox scope;
  - `canvas` (image descrambling, few sources) as a later native helper (CoreGraphics).
  - All of it can be unit-tested on the PC with Node's WebAssembly.
- **Sync imports:** `net.send` is called synchronously from WASM. Run Aidoku sources in a **second JSContext on its own serial queue** (`Native/Manga/MangaWorker.swift`) with a blocking `httpSync` (semaphore around URLSession; never on the main or core queue). TS-only fallback for the probe stage: restart-on-miss, i.e. trap on an uncached request, fetch it async, re-run the call with the cache.
- **Engine:** JSC `WebAssembly` if the device probe passes; otherwise [WasmKit](https://github.com/swiftwasm/WasmKit) (MIT, pure Swift interpreter) on the worker queue. Its host functions call the same TS imports synchronously in the worker JSContext.
- **Cloudflare:** `net` spots challenge pages (403/503, cf markers) and returns "needs browser check". The core opens the existing `BrowserFetcher`/`ChallengeViewController` sheet, copies the cookies, then retries.
- **Rules:**
  - never touch logins or paywalls;
  - a source setting that needs an account is used only after Kasta signs in himself in the visible sheet (gallery rule);
  - locked chapters are shown locked.
- **Repos:** user-added URLs only, nothing bundled. Respect `minAppVersion`; support the 0.7+ ABI only (skip the 34 legacy sources).

## 2. Tachimanga backup import (P1, exact design)

**Format (Measured):** `.tmb` = zip { `meta.json` (version 565), `contents.zip` }. `contents.zip` = { `tachimanga.db` (SQLite), `extensions/*.jar` (75), `prefs/*.plist`, `pref.json`, `pref-all.json` }. Mihon's `.tachibk` = gzip + protobuf ([Backup.kt / BackupManga.kt](https://github.com/mihonapp/mihon/tree/main/app/src/main/java/eu/kanade/tachiyomi/data/backup/models); `BackupCreator.kt` uses `sink().gzip()`). Mihon import is a second reader feeding the same model (P1 stretch).

**His data (counts only, Measured):**
- Manga: 11,976 rows; 112 in the library.
- Known set (library + read + history): 152 series from 18 sources (13 of them adult).
- Chapters: 2,519 read, in 72 series.
- History 106, Stats 231, Category 1 (36 links), TrackRecord 0.
- 239 sources, 75 installed extensions, 1 repo.
- Genre field: comma-separated, 221 distinct tags in the known set.

**Pipeline:**
1. **Pick the file:** More › Backup › Import from Tachimanga… (document picker, the same as v1 restore).
2. **Swift `Native/Manga/TachimangaImport.swift`:**
   - unzip with [ZIPFoundation](https://github.com/weichsel/ZIPFoundation) (MIT);
   - open the DB read-only with the system `SQLite3`;
   - write `TachimangaDump v1` JSON to `imports/`: the tables below, chapters only for known series, and the browse cache trimmed to `{title, source, genre}`.
   - JARs and plists are skipped on the phone; they are copied to the companion only if one is set up.
3. **Core `manga.importTachimanga {dumpPath, dryRun}`** (`src/core/manga/import/tachimanga.ts`, pure TS):
   - a dry-run report first ("152 known: 76 linked, 76 unlinked from 12 missing sources; 112 in library; 2,519 read"), then commit;
   - idempotent: the key is `origin = {tmSourceId, url}`, a re-import never lowers progress, and read sets are unioned.
4. **Linking:**
   - Source: `Extension.base_url` domain stem + name → an installed Aidoku/JS source.
   - Manga key: try `url` → that host's key rule, verify on first open, else search the source by normalized title + author.
   - If nothing matches, the series stays **Unlinked**: its title, cover, genres and progress are kept, and the migration screen finishes the link.

| Tachimanga table / column | Our model |
|---|---|
| `Source(id,name,lang,extension,is_nsfw)` + `Extension(pkg_name,base_url,lang,is_nsfw)` | source resolution table `tmSourceId → ourSourceId \| null`; adult flag |
| `Manga` where `in_library=1` (`url,title,author,artist,description,genre,status,thumbnail_url,in_library_at,real_url`) | library entry `{sourceId}:{key}` + `origin`. `genre` split on `,`. `status`: 0 unknown, 1 ongoing, 2 completed, 3 licensed, 4 publishing finished, 5 cancelled, 6 hiatus (Tachiyomi SManga) |
| `Manga` with read chapters or history, not in library | known/finished set (discovery exclusion + taste), not library |
| other `Manga` rows (~11.8k browse cache) | "seen, not added": a weak negative for discovery only |
| `Category(name,order)` + `CategoryManga` | categories + membership; unassigned → Default |
| `Chapter(read,bookmark,last_page_read,last_read_at,chapter_number,name,scanlator,url)` | read marks keyed by **chapter number** (name fallback), because chapter keys differ between engines; page position of the chapter in progress; bookmarks |
| `History(manga_id,last_chapter_id,last_read_at,read_duration,last_chapter_name)` | history rows |
| `Stats(day,manga_id,read_duration)` | reading time per day (Insights) |
| `TrackRecord(sync_id,remote_id,status,score,last_chapter_read,…)` | tracker links. `sync_id` = Tachiyomi tracker id (Likely: 1 MAL, 2 AniList, 3 Kitsu, 7 MangaUpdates; check each tracker class) |
| `Repo`, `pref*.json`, `prefs/*.plist` | repo URL shown as info; reader defaults (viewer mode) if readable; per-source prefs ignored |
| `Page`, `UpdateRecord`, `Sync*`, `*Meta` (empty), `SourceMeta`, `Setting` | ignored |

**Tests:** a fixture DB generated in the test with Node 24's built-in `node:sqlite`, using the exact columns above and fake titles. The private `.tmb`/`.db` stay in `tachinovel-private`; a local-only script there prints counts from the real file and never runs in CI.

## 3. Discovery ("find new series with great art")

**Catalog:** [MangaBaka](https://mangabaka.org/data/database) daily SQLite dump: 309,327 series, zip 260 MB / tar.zst 195 MB. It merges AniList, MAL, MangaDex and MangaUpdates ids, alt titles, tags/genres, content rating, type, status, artists, and per-provider normalized ratings (Measured).
- **Licence:** free for personal, non-commercial use with visible credit to MangaBaka and the providers ([licence](https://mangabaka.org/about/data-license)); bulk use must go through the dump, not the API.
- **On the phone:** a weekly `BGProcessingTask` (Wi-Fi + power, like DrivePrep) trims the dump to manhwa/manhua/manga into `catalog.sqlite` (Guess: under 40 MB). The companion can prebuild it.

**Live enrichment, only for the top candidates (cached for days):**
- [AniList GraphQL](https://docs.anilist.co): recommendations graph, ranked tags, popularity, favourites, `isAdult`, `countryOfOrigin`. Limit **30 requests/min** (Measured `x-ratelimit-limit: 30`), so batch with `Page(media(id_in:…))`.
- [MangaUpdates v1](https://api.mangaupdates.com/): public `/series/search` and `/series/{id}` with `bayesian_rating`, voted `categories`, `recommendations`, `category_recommendations`, `completed`, `latest_chapter`. Its terms ask for credit and spaced requests. Its user-voted categories are the best fit for "regression", "murim", "system", "academy".
- MAL API v2 (free client id) and Kitsu: fallbacks.

**Taste profile:**
- **Weights:** finished +3, reading +2, in library but unread +1, dropped (under 20% read, untouched for 60 days) −1 per tag, browse-cache seen-not-added −0.1. Tags are folded through an alias map into a canonical vocabulary.
- **Hard excludes:** known/read series; villainess; pure romance (romance/shoujo/josei with no action/fantasy/thriller tag). Romance as a subplot passes.
- **Adult:** shown only with the adult setting on.

**Score:** tag cosine to the profile + recommendation-graph votes from his finished series + quality (Bayesian rating with vote counts) + art + freshness − penalties, then MMR diversity so each shelf isn't ten clones. The top two contributing terms become the reason chip.

**Art quality, in order of practicality:**
1. Scan quality: the image size of 3 pages in chapter 1 on his best source (ImageIO, header bytes only). A webtoon under 720 px wide counts as low.
2. Colour detection: mean chroma of those thumbnails, plus the "Full Color" tag.
3. His own art thumbs on tiles: learns per-artist weights; artists of series he finished get a boost.
4. An aesthetic model on the PC companion (LAION predictor, Apache-2.0, or deepghs anime aesthetic, OpenRAIL). Use it only after it separates his finished vs dropped covers (validate the judge first). Its value for manhwa panels is a Guess.
5. Community score: a story/popularity proxy, used in quality, not art.

**Availability:** normalize titles (NFKD, case, punctuation, season markers, romanization variants) against catalog alt titles. Then search his installed sources lazily for visible tiles only, and confirm by fuzzy title + author/artist match. The tile shows a badge "on 2 of your sources" or "not on your sources".

**UI** (Discover pane in the Manga tab):
- **For You:** rows "Because you finished X", "Top art in regression", "Hidden gems" (high Bayesian rating, low popularity percentile, at least N votes), "Completed binges" (80+ chapters), "New and rising".
- **Genre shelves** per his genres.
- **Filter sheet:** completed/ongoing, chapter min/max, colour webtoon only, type, adult, only on my sources.
- **Long-press:** Not interested (−tags), Already read, Hide.
- **Attribution:** MangaBaka/AniList/MangaUpdates credits in About.

## 4. Phases (size = focused weeks with Claude doing the typing)

| Phase | Files and areas | QA | Size |
|---|---|---|---|
| **P0** sources + browse + reader + library | core `src/core/manga/{contract,service,store}.ts`, `aidoku/{abi(postcard),imports-*,runner,repo(.aix)}.ts`, `js/host.ts`, `src/core/lazy/manga-host.ts`, `manga.*` in `core.ts`. Swift `Native/Manga/{MangaWorker,MangaImageScheme (tnimg://: per-source headers, ImageIO downscale, disk LRU, serves downloads too),WasmProbe}.swift`. UI `src/ui/manga/{manga-tab.ts (like ero-tab), library, browse, source, series}.tsx`, `reader/{webtoon (virtualized strip, preload 3 screens), paged LTR/RTL, double page (aspect-based spreads), zoom (pinch transform), settings sheet}` | typecheck, eslint, vitest: postcard round trips vs aidoku-rs layouts, each import, a **demo Aidoku source** (Rust on aidoku-rs, built on the CI ubuntu runner, binary + source checked in) talking only to a fake manga site, a demo JS adapter, library/progress. `core-vm` with manga. `npm run sweep:manga` in demo mode with screenshots of every reader mode; swift-quality, ios-project, simulator smoke | 4–5 |
| **P1** backup import + updates + downloads + history | `src/core/manga/import/{tachimanga,tachibk}.ts`, `Native/Manga/TachimangaImport.swift`, updates (BGAppRefreshTask path already exists), downloads via the gallery downloader pattern (`GalleryDownloader.swift`) into app storage, history/updates screens | fixture DB via `node:sqlite`, protobuf fixture, idempotent re-import, download queue tests (pattern of `download-queue.test.ts`), sweep | 2–3 |
| **P2** discovery | `src/core/manga/discover/{catalog,profile,score,match,anilist,mangaupdates}.ts`, `Native/Manga/CatalogImport.swift`, `src/ui/manga/discover/*` | scoring/exclusion/reason unit tests on a synthetic catalog; matcher tests with alt-title fixtures; API clients against recorded synthetic responses only; sweep of For You | 3 |
| **P3** trackers + migration (+ optional companion) | trackers (AniList implicit OAuth, MangaUpdates session, MAL PKCE), migration (source → source by title/author/chapter-number map, keeps reads), `companion/` Suwayomi GraphQL host | OAuth flows against mocks, migration mapping tests, sweep | 2 (+1) |

## 5. Risks, unknowns, and the cheapest feasibility test

| Risk | Plan |
|---|---|
| **JSC WebAssembly without JIT** (WebKit bugs [261403](https://bugs.webkit.org/show_bug.cgi?id=261403), [265151](https://bugs.webkit.org/show_bug.cgi?id=265151): historically impossible in a JSC API client; IPInt work since 2023). v1's CP0 only showed that the global exists | Device probe first. Fallback is WasmKit in Swift with the same TS imports. Note: `node --jitless` turns WASM off, so the PC can't emulate this |
| Aidoku ABI churn (aidoku-rs said the 0.7 API "not final") | Pin to an aidoku-rs commit; the demo source is a contract test; refuse unknown `minAppVersion` |
| Coverage: 76 of 152 known series; the uncovered are all adult | JS adapters for 12 sites, several via the 7 theme templates; companion for the rest |
| Takedowns of community repos | Nothing bundled, repo URLs added by Kasta, adult adapters private |
| Swift is tested only in CI (no Mac) | Keep Swift thin (worker, sync HTTP, image scheme, SQLite dump); all logic in TS |
| Webtoon memory in WKWebView | Virtualize, downscale in `tnimg://`, cap decoded images, no base64 over the bridge (galleries' `media.image` path is too slow for readers) |
| MangaBaka dump weight / beta schema | Weekly trimmed import on power + Wi-Fi; column check with a clear error; companion prebuild |

**Cheapest test (about half a day + one CI build):**
1. **Device probe** (Developer menu, one build): a fresh JSContext reports `typeof WebAssembly`, then validates and instantiates a 40-byte `add` module, calls it, and times it. It also compiles (no calls, no site traffic) one community `main.wasm` and lists its imports. Results go to the diagnostics folder. That decides JSC vs WasmKit.
2. **PC harness** (Node WebAssembly): TS `std`/`net`/`html`/`defaults` imports + postcard drive the demo Aidoku source's search/details/chapters/pages against the fake site, which proves the ABI work.
3. **One manual live smoke** of a real community source on the phone, run by hand. It is not part of automated QA.

Licences to record in `THIRD_PARTY_NOTICES.md` when code lands: aidoku-rs (MIT, ABI types), WasmKit (MIT), ZIPFoundation (MIT), keiyoushi multisrc ports (Apache-2.0 + NOTICE), HaruNeko references (Unlicense, credit anyway), MangaBaka (CC BY-NC-SA 4.0 + provider credit), MangaUpdates credit.

## 6. Tachimanga parity checklist

Baseline (owner, 2026-12-10): everything Tachimanga does, plus Mihon's feature set, adapted to our app and UI standards (iOS grouped lists, floating pill tab bar, sheets, no browser tells). Phase = when it lands (P0 sources/browse/reader/library, P1 import/updates/downloads/history, P2 discovery, P3 trackers/migration/companion). "Have" = the app already does it for novels or galleries and the manhwa section reuses it. Engine status today: `manga.*` contract in `src/core/manga/contract.ts`; Aidoku host + JS adapters (incl. gallery bridge) + PC slot in `src/core/manga/**`.

| Area | Feature (Tachimanga / Mihon) | Phase | Our adaptation |
|---|---|---|---|
| Library | Cover grid, title on gradient, unread + downloaded badges | P0 | Same 2:3 cover tiles as the novel library; unread from `MangaLibraryEntry.unread`, downloaded badge in P1 |
| Library | Display modes: compact / comfortable / cover-only / list, columns per orientation | P0 | Reuse the novel library's display-mode sheet; per-category override in P1 |
| Library | Categories as tabs, count pills, drag reorder, per-category sort, hide/lock | P0 (tabs, assign) / P1 (reorder, per-category sort) | `manga.library.setCategory/setCategories`; Default category implicit (never stored) |
| Library | Sort: A–Z, last read, last updated, unread count, total chapters, date added, latest chapter | P0 | Client-side sorts over `manga.library.get` (fields: lastReadAt, latestChapterAt, chapterCount, unread, addedAt) |
| Library | Filters: unread, downloaded, started, completed, bookmarked, tracked, by source, by tracker; saved filters | P0 (unread, completed, source) / P1 (downloaded, saved) / P3 (tracker) | Filter sheet like Galleries' filter sheet; saved filter presets in synced prefs |
| Library | Search in library (title, author, tag, source) | P0 | In-memory search over library entries |
| Library | Pull to refresh = update check; update one category | P0 | `manga.updates.check` (concurrency 3); per-category later |
| Library | Long-press multi-select: mark read/unread, move category, download, delete, migrate | P0 (read, category, remove) / P1 (download) / P3 (migrate) | Same selection bar as the novel library |
| Library | Continue-reading button on covers; random pick | P1 | Resume = `manga.progress.get` lastChapterKey; random from the filtered set |
| Library | Custom cover, entry notes, refresh cover/metadata | P1 | Local override fields on the library entry; refresh = `manga.details` (it already refreshes title/cover) |
| Library | Incognito mode (no history/progress writes) | P1 | Session flag in the core; history/progress calls become no-ops |
| Updates | Feed of new chapters grouped by day, tap to read, mark read, download | P1 | `manga.updates.list`; rows grouped by `foundAt` day; never floods on first add (`known.json`) |
| Updates | Background / smart / scheduled updates (only ongoing, skip completed, skip unread>N, Wi-Fi/charging) | P1 | Existing BGAppRefreshTask path; rules in prefs; BG run uses the same `checkUpdates` |
| Updates | Notifications for new chapters | P1 | Local notification from the background run (novels already do this) |
| History | Recently read with chapter, page, time of day; resume; remove one; clear all | P0 | `manga.history.list/remove`; resume opens the reader at `page` |
| History | Reading duration per entry, search, multi-select | P1 | Reader reports time in `manga.progress.set` (added field); search client-side |
| Browse | Source list: icon, name, language, pinned, last used, NSFW tag | P0 | `manga.sources` (kind, languages, contentRating, icon); pin/last-used in prefs |
| Browse | Popular / Latest / Search per source, infinite scroll, in-library marker | P0 | `manga.list` with listing ids (`popular`, `latest`, Aidoku listings) and `query`; `hasNextPage` paging |
| Browse | Source filters (sort, select, multi/tri-state genre, text, range, check) | P0 | `manga.filters` → MangaFilter union (Aidoku filters.json + JS `filters/filterData`); values back via `manga.list.filters` |
| Browse | Source settings / preferences (language, quality, domain) | P1 | Aidoku `settings.json` defaults already stored per source (`manga/settings/<id>.json`); a settings screen generated from it |
| Browse | Open source / series in WebView with cookies; bot checks | P0 | `manga.verify` (visible check screen, cookies shared); hidden web view warm-up runs automatically on NEEDS_BROWSER |
| Browse | Browse a site without an extension (paste a URL) | P2 | Resolve the URL against installed sources' `site`; else open in the in-app browser |
| Extensions / repos | Add repo URL, list extensions, install / update / uninstall, bulk update, trust prompt | P0 (add .aix / JS from Files or https URL) / P1 (repo index + updates) | `manga.add {code \| aixBase64 \| url}`, `manga.remove`; repo = Aidoku `index.min.json`; nothing bundled in the public build |
| Extensions / repos | Built-in private sources | P0 | `public/manga-sources/index.json` + `*.js` / `*.aix.b64` packed by pack_ipa.py (personal file only), installed once per app file |
| Extensions / repos | Legacy / incompatible extension detection | P0 | Aidoku pre-0.7 modules refused with a plain message; newer `minAppVersion` refused |
| Global search | One query across all sources, results stream per source, library matches first | P0 | UI fans out `manga.list {query}` per source (like novel global search) |
| Global search | Pinned-only / language filters, search from series page by alt title | P1 | Source subset from prefs; `altTitles` (JS adapters) |
| Manga page | Header: cover, title, author/artist, status, source, description (expand), genre chips | P0 | `manga.details` (authors, artists, status, tags, description, url, altTitles, viewer) |
| Manga page | Add to library with category pick; open in browser; share | P0 (add, browser) | Share is off app-wide (no-share guard); "Open in Safari" uses `url` |
| Manga page | Chapter list: read dimmed, locked shown, scanlator, date, number; sort; filters (unread, downloaded, bookmarked); scanlator filter / priority / dedupe | P0 (list, sort, unread) / P1 (scanlator tools, bookmarks, downloaded) | `manga.chapters` → MangaChapterWithState (read, page); locked never opened |
| Manga page | Range select → mark read/unread, download, bookmark | P0 (mark) / P1 (download, bookmark) | `manga.progress.mark` |
| Manga page | Sticky Start / Resume button | P0 | From progress lastChapterKey + page |
| Manga page | Tracking button, migration button | P3 | Trackers and migration sheets |
| Reader | Modes: paged LTR / RTL, vertical paged, webtoon (continuous), continuous vertical with gaps, double page / wide-page spreads | P0 | Default from `viewer` (webtoon for manhwa/manhua), per-series override; virtualized strip |
| Reader | Tap zones per mode (L/R, kindle, edge, off), invert; volume keys n/a on iPhone | P0 | Same tap-zone sheet as the novel reader |
| Reader | Page curl / slide / none transitions | P1 | CSS transforms only |
| Reader | Zoom: pinch, double-tap, fit width/height/screen, crop borders, zoom start position | P0 (pinch, double-tap, fit) / P1 (crop borders) | Transform-based zoom; border crop by sampling edge pixels |
| Reader | Progress bar / page counter / slider, chapter transitions, seamless next chapter | P0 | Infinite reader like the novel one: prefetch next chapter's page list at ~2 screens |
| Reader | Background colour (black/white/grey/auto), keep screen on, fullscreen, hide notch, rotation lock | P0 | Reader settings sheet; wake lock and rotation hold already exist |
| Reader | Auto-scroll (speed, timer), press-and-hold scroll | P1 | Reuse the novel reader's auto-scroll (touch-pause fixed already) |
| Reader | Save / copy page image, set as cover | P1 | Save to Photos only (no share sheet); set as custom cover |
| Reader | Image fallbacks, retry failed page, open page in browser | P0 | `MangaPage.fallback` tried by `manga.image`; reader-only chapters return one `web` page |
| Reader | Custom toolbar, keyboard shortcuts, Apple Pencil, Dynamic Island progress, OCR copy text | P2 | Toolbar config in prefs; Live Activity optional; OCR with Vision (native) later |
| Reader | Tag-based auto webtoon, wide-page detection | P0 | Viewer from source + aspect ratio check on first pages |
| Reader | Image decoding / memory (large strips) | P0 | Planned `tnimg://` native scheme (headers, ImageIO downscale, disk LRU); `manga.image` data URLs are the interim path |
| Downloads | Queue, pause/resume, retry, skip failed images, concurrent threads | P1 | Gallery downloader pattern into app storage (never Photos, excluded from backup) |
| Downloads | Download next 1/5/10/unread/all, auto-download new chapters, delete after reading, keep N | P1 | Rules per series and global |
| Downloads | Background downloads, Recently Downloaded, storage per series | P1 | Background URLSession (galleries already); Storage screen rows |
| Local / self-hosted | Local source (ZIP/CBZ/EPUB/AVIF/JXL folders), Komga / Kavita / Suwayomi | P1 (CBZ/ZIP via our inflate) / P3 (Komga/Kavita, Suwayomi = `pc` kind) | `src/core/manga/zip.ts` already reads archives; `pc` source kind slot exists |
| Backup / restore | Create, restore, auto backup, iCloud Drive location | P1 | Library/progress/history already live in iCloud (synced store); explicit .tnbackup export adds settings + sources |
| Backup / restore | Import Tachimanga / Tachiyomi / Mihon backups (library, categories, read chapters, history, tracking) | P1 | `import/{tachimanga,tachibk}.ts` (§2); JS adapters' `fromTachimanga` map rows to keys |
| Sync | Library, history, bookmarks, repos, extensions across devices | P0 (library, progress, history via iCloud) / P1 (sources list) | Synced store; sources stay device-only by design (packages are large) |
| Trackers | MAL, AniList, MangaUpdates, Kitsu, Shikimori, Bangumi, MangaBaka, Comick: search, link, status, score, progress, dates | P3 | AniList + MangaUpdates + MAL first; forward-only progress sync |
| Trackers | Enhanced trackers (Komga/Kavita/Suwayomi auto-match), auto-track on add, bulk tracking | P3 | With the `pc` kind |
| Migration | Single and bulk migrate between sources (keep categories, reads, tracking), similarity search | P3 | Match by title/alt titles/author, map reads by chapter number |
| Categories | Create, rename, delete, reorder, default category, per-category update rules | P0 (create/assign/delete) / P1 (reorder, rules) | `manga.library.setCategories` keeps order |
| Stats | Reading time charts, streaks, heatmap, most read, yearly recap, totals | P1 | Reuse Insights (novel stats screen) with manga history + durations |
| Settings | General (start tab, date format), appearance (theme, pure black, accent), reader defaults, library, downloads, tracking, browse (NSFW toggle), advanced (clear cache, cookies, user agent, DoH) | P0 (reader, NSFW) / P1 (rest) | Settings › Manhwa group in the existing Settings; clear cookies already exists |
| Security | App lock (Face ID / passcode) with timeout, hide in app switcher, secure screen, disable sharing | P1 | No-share is already app-wide; add an app-switcher cover (blur on resign-active); Face ID lock optional (owner chose no Face ID for private downloads) |
| iOS extras | Home-screen widget (updates / continue reading), Shortcuts / URL scheme deep links, Live Activity, iPad/Mac layouts, custom app icons | P2 | Widget exists for novels: add a manga row; `tachinovel://manga/...` routes; iPad split view later |
| Developer | WebAssembly probe, source logs, network log | P0 | More › Developer › WebAssembly Probe (`diagnostics.wasmProbe`, `logs/wasm-probe.json`); source `print` goes to the core log |
