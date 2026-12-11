# Competitor gap check (QA track 3, 2026-12-11)

## Scope and sources

**Apps checked:** Mihon (Android), Tachimanga, Aidoku and Paperback (iOS manga), Apple Books (read-aloud and audiobooks), Infuse, Crunchyroll and Webtoon.

**Where the evidence comes from:**
- Official docs, App Store listings and release notes, via web search on 2026-12-11.
- Reddit threads did not come back from search. Complaint evidence is therefore mostly App Store reviews and the apps' own docs.
- A claim without a source is marked *(unverified)*.

**How "Have we got it?" was checked:** by reading this branch's code, with the file named in each row.

## 1. Where we already match or beat them

| Area | Competitor bar | Us |
|---|---|---|
| Anime: skip intro/credits, next episode | Crunchyroll reviewers keep asking for skip intro, skip credits and PiP ([App Store](https://apps.apple.com/au/app/crunchyroll/id329913454)). Infuse lists skip intro as upcoming ([Firecore roadmap](https://community.firecore.com/t/upcoming-features-updated-8-14-26/12345/1)). | **Have.** Native Skip Intro / Skip Credits, with an auto-skip setting and an Up Next countdown (`AnimePlayerControls.swift`, `show-skip.ts`). Also PiP and AirPlay (`AnimePlayerViewController.swift`). |
| Anime downloads | Crunchyroll keeps offline viewing for paid tiers only. Its reviews report downloads that won't open offline (App Store above). | **Have.** Download Next 5 / All Unwatched / All, a quality pick, auto-download and delete-after-watched, Wi-Fi only, and per-show sizes. |
| Backups | Mihon: automatic backups on a schedule; Restore lists missing extensions and trackers ([backups](https://mihon.app/docs/guides/backups)). Paperback reviewers complain they can't export their library ([App Store](https://apps.apple.com/us/app/id1626613373?l=en-us)). | **Mostly have.** Daily backup (newest 10 kept), Export Library List, and Manhwa/Anime/ERO in backups. Missing: a "what's missing" report before a restore (see gap 4). |
| Import from another app | Tachimanga imports Tachiyomi backups ([docs](https://tachimanga.app/help/guides/backups.html)). | **Have:** Tachimanga `.tmb` import, with a matched/unmatched summary. Now also in Settings › Backup & Restore (fixed today). |
| Source migration | Mihon migrates from a series' overflow menu or by source, with "choose which data to transfer" ([guide](https://mihon.app/docs/guides/source-migration)). Downloads don't move. | **Have, and more.** Migrate one series or many from a selection, "Look for them in" one source or all, a review step, a dry run of what carries over, and Delete downloads. |
| Reader | Mihon: 5 modes, tap-zone layouts plus invert, chapter transitions, crop borders, per-series viewer ([reader settings](https://mihon.app/docs/guides/reader-settings)). | **Mostly have.** Webtoon / RTL / LTR / double page, Kindle/edge tap zones plus invert, per-series overrides, crop (`crop.ts`), auto-scroll, preload, keep screen on. |
| Read-aloud | Apple Books audiobooks: speed, sleep timer, skip interval, chapter list ([Apple guide](https://support.apple.com/guide/iphone/listen-to-audiobooks-iphac1971248/14.0)). | **Mostly have.** Speed 0.5–2.5×, voice volume, ±15 s, next chapter, auto-continue, lock screen and CarPlay, and highlighting of the sentence being read. The sleep timer UI was missing and was added today. The skip interval is fixed at 15 s, and the player has no chapter list. |
| Update restrictions | Mihon's global update skips series with unread chapters, series not started, and Completed series ([library FAQ](https://mihon.app/docs/faq/library)). | **Partly.** There is an "ongoing series only" setting, plus interval and Wi-Fi only per section (`section-updates.ts`). There is no "skip not started", no "skip with unread", and no per-category exclusion. |

## 2. Gaps: features they have that we don't, ranked

| # | Feature | Who has it | Value for us | Effort |
|---|---|---|---|---|
| 1 | **By-date new-chapter list** (Updates: chapter rows grouped by day, tap to read, filter by category) | Mihon and Tachimanga (Updates tab; Mihon has category filtering since 0.19.4 per its [release notes](https://newreleases.io/project/github/mihonapp/mihon/release/v0.19.4)). Our own Web Novels used to have one. | High for heavy readers (persona c). The owner removed the Updates tab, so this would live in Manhwa › More like Anime's "New Episodes". Taste call. | M |
| 2 | **Smart update**: skip series that aren't due, based on a predicted release interval (hourglass per series) | Mihon ([smart updates](https://mihon.app/docs/faq/updates/smart)) | High at 300+ series: fewer requests, fewer blocks by sources' anti-bot checks. | M |
| 3 | **Per-category update exclusion**, plus "skip not started" and "skip with unread" | Mihon ([library FAQ](https://mihon.app/docs/faq/library)) | Medium-high: hiatus and dropped shelves stop costing requests. | S |
| 4 | **Restore preview of missing sources**: before restoring, list the series whose source isn't installed | Mihon ([backups](https://mihon.app/docs/guides/backups)) | Medium: fewer "Source missing" surprises after an import or restore. | S |
| 5 | **Library filter "Source missing / removed"**, so Select All → Migrate handles them in one go | *(unverified for others)*. Follows from our import flow (USER_TESTS #14). | Medium-high right after a Tachimanga import. | S |
| 6 | **One search across Novels, Manhwa and Anime** | None of the listed apps. Each is single-medium, but Apple Books searches books and audiobooks together *(unverified)*. | High for an all-in-one app: a user doesn't know whether a title is a novel or a manhwa. Plan exists: docs/crossmedia-plan.md. | M |
| 7 | **Size estimate before downloading** ("6 episodes · ≈ 1.1 GB") | Infuse and Apple TV show sizes in download lists *(unverified)* | Medium (persona d before a flight). | S |
| 8 | **Listen player chapter list and choice of skip length** | Apple Books (chapter list; skip interval in Settings › Books) | Medium for long drives. | S |
| 9 | **One-tap "add source list" deep link** | Aidoku (open a link to add a source list, [README](https://cdn.jsdelivr.net/gh/Skittyblock/aidoku-community-sources@master/README.md)); Mihon repo links | Low for the personal flavor (sources are bundled), high for the store flavor. | S |
| 10 | **Tracking (AniList/MAL)** | Mihon ([tracking](https://mihon.app/docs/guides/tracking)), Aidoku | Deliberately dropped (owner, 2026-12-10). Listed only so the gap is a known choice. | L |
| 11 | **Library sort direction** (ascending/descending) | Mihon | Low-medium. | S |
| 12 | **Self-hosted servers** (Komga / Kavita / Suwayomi) and local CBZ | Aidoku ([GitHub](https://github.com/Aidoku/Aidoku)) | Low for the owner. | L |
| 13 | **"Always show chapter transition"** toggle | Mihon reader settings | Low. | S |
| 14 | **Library display options** (grid size, list, compact) for Manhwa | Mihon, Tachimanga *(unverified for Tachimanga)* | Medium at 300 series: denser grids. | S-M |
| 15 | **Subtitle download / search** for anime | Infuse (OpenSubtitles, [App Store](https://apps.apple.com/us/app/infuse/id1136220934)) | Low (sources supply subtitles). | M |

## 3. Common complaints to avoid

| # | Complaint | App and source | Where we stand |
|---|---|---|---|
| 1 | Downloaded episodes won't open offline, or vanish | Crunchyroll, [App Store](https://apps.apple.com/au/app/crunchyroll/id329913454) | Downloads are app files played through `tnfile://`. Keep an offline playback test in CI and a phone check each build. |
| 2 | The next episode starts on its own after a pause or on reopen | Crunchyroll, [guide](https://www.documentarytube.com/blog/crunchyroll-keeps-unpausing-on-iphone-or-ipad-what-to-try/) | Up Next is a countdown. Check that it never fires while the player is paused or in the background. |
| 3 | No skip intro, skip credits or PiP | Crunchyroll | We have all three. |
| 4 | Can't export the library; progress is lost | Paperback, [App Store](https://apps.apple.com/us/app/id1626613373?l=en-us) | We have Export Library List and daily backups. Keep both covering all sections (they do: Include ERO, Manhwa/Anime in backups). |
| 5 | Updates break sources and the app crashes | Paperback, same page | Retired-source cleanup marks series "Source removed" and keeps them in the library. Keep that. |
| 6 | Sources are hard to find on first run | Paperback, same page; Mihon ships with no sources | Personal flavor: sources are bundled, and the first-run card now names the sections. Store flavor: still the hardest first step. |
| 7 | Migration leaves old downloads behind | Mihon, [guide](https://mihon.app/docs/guides/source-migration) | We offer "Delete downloads" in the migrate sheet. Keep it visible. |
| 8 | Per-folder view settings are forgotten | Infuse, [App Store](https://apps.apple.com/us/app/infuse/id1136220934) | Manhwa per-series reader modes persist. Library view state is kept per section (localStorage, in backups). |
| 9 | Subscription price and paywalls | Infuse; Webtoon ([App Store](https://apps.apple.com/us/app/webtoon-comics/id894546091?l=pt-BR)) | Personal flavor: none. Store flavor: see docs/monetization.md. Never paywall downloads or progress. |
| 10 | Music stops while reading | Webtoon reviewer, [listing](https://apps.apple.com/gb/app/webtoon-comics/id894546091) | Check the audio session: the Manhwa reader must not take audio focus (*not checked here*). |
| 11 | A big global update triggers source blocks | Mihon, [library FAQ](https://mihon.app/docs/faq/library) | The round robin plus "ongoing only" help. Gaps 2 and 3 close the rest. |
| 12 | Duplicate chapters from some sources | Mihon, library FAQ | Not seen in demo. Worth a "hide duplicate chapters" reader option later. |
| 13 | Tap zones fire after a long-strip scroll stops | Mihon, [changelog](https://mihon.app/changelogs) | Our auto-scroll fix (commit f788523) handled one touch bug. Add a real-touch e2e test for webtoon tap-after-fling. |

## 4. Recommended next features (value ÷ effort)

1. **Update restrictions:** per-category exclusion, plus "skip not started" and "skip with unread" (gap 3, S). Cheapest protection at 300 series.
2. **"Source missing" library filter** (gap 5, S). Makes the import → bulk migrate path one flow.
3. **Size before download** (gap 7, S).
4. **Restore preview of missing sources** (gap 4, S).
5. **A Manhwa "New Chapters" list under More**, mirroring Anime's "New Episodes" (gap 1, M; owner's taste call).
6. **Cross-section search** (gap 6, M; already planned).
7. **Smart update intervals** (gap 2, M).
