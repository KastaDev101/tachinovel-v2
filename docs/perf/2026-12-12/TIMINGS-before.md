# Tap timings: TIMINGS-before (2026-12-13 01:06 UTC)

`node tools/time-taps.ts`: built UI + core, demo data only, Playwright WebKit 393×852, headless. Simulated site: pages/lists/posts 300-900 ms, video stream lookups 1000-3000 ms, pictures 200-600 ms (fixed per address). 5 runs each; ms from the input event to the first frame with real content (Measured on this PC; phone numbers differ).

First = right after a fresh install launch; warm = again in the same session; relaunch = app killed and reopened an hour later (files kept).

| Tap | First median | First p90 | Warm median | Warm p90 | Relaunch median | Relaunch p90 | Core calls (first) |
|---|---|---|---|---|---|---|---|
| Cold launch → Web Novels Library | 110 | 131 | – | – | 135 | 165 | 14 |
| Cold launch → ERO Home (grid of newest posts) | 1248 | 1595 | – | – | 817 | 968 | 27 |
| Cold launch → Manhwa Library | 228 | 252 | – | – | 200 | 255 | 15 |
| Section switch novels → manhwa ⚠ TimeoutError: locator.waitFor: Timeout 20000ms exceeded. | 121 | 121 | 27 | 27 | – | – | 0 |
| Section switch manhwa → anime ⚠ TimeoutError: locator.waitFor: Timeout 20000ms exceeded. | 116 | 116 | 13 | 13 | – | – | 0 |
| Section switch anime → ero ⚠ TimeoutError: locator.waitFor: Timeout 20000ms exceeded. | 1040 | 1040 | 14 | 14 | – | – | 8 |
| Section switch ero → settings ⚠ TimeoutError: locator.waitFor: Timeout 20000ms exceeded. | 19 | 133 | 11 | 14 | – | – | 0 |
| Section switch settings → novels ⚠ TimeoutError: locator.waitFor: Timeout 20000ms exceeded. | 21 | 21 | 13 | 13 | – | – | 1 |
| ERO: Saved tab → Home tab | 14 | 19 | 10 | 11 | – | – | 1 |
| ERO: Home › source page (grid) | 536 | 544 | 511 | 522 | 593 | 618 | 5 |
| ERO: source page › photo post (photos) | 1198 | 1238 | 949 | 960 | 1300 | 1311 | 4 |
| ERO: post page › photo viewer | 179 | 227 | 180 | 196 | – | – | 0 |
| ERO: Home › Play (Watch feed, first video ready) | 4839 | 5049 | 168 | 226 | 4754 | 4771 | 21 |
| ERO: Watch feed › swipe to the next video (ready) | 857 | 892 | 434 | 545 | – | – | 3 |
| ERO: Search All "night" (results) | 541 | 703 | 118 | 133 | – | – | 4 |
| ERO: Home › genre page (grid) | 249 | 742 | 105 | 162 | 748 | 1014 | 2 |
| ERO: Home → saved tab (grid) | 76 | 101 | 10 | 13 | – | – | 4 |
| ERO: Home → recent tab (grid) ⚠ Error: content never showed | 116 | 116 | 12 | 12 | – | – | 1 |
| ERO: Saved › Liked (grid) | 15 | 19 | 11 | 12 | – | – | 1 |
| ERO: source page → back to Home ⚠ Error: content never showed | – | – | – | – | – | – | 0 |
| Web Novels: Library tile → series page (chapters) | 340 | 395 | 334 | 457 | 365 | 411 | 2 |
| Web Novels: series page → chapter (text) | 998 | 1342 | 99 | 188 | 128 | 295 | 2 |
| Web Novels: reader → next chapter (button) ⚠ Error: content never showed | – | – | – | – | – | – | 0 |
| Web Novels: Browse › search all sources (results) ⚠ Error: content never showed | – | – | – | – | – | – | 0 |
| Web Novels: Browse › source page (grid) | 582 | 625 | 29 | 49 | 572 | 574 | 2 |
| Web Novels: series page → back to Library | 14 | 14 | 14 | 14 | – | – | 1 |
| Manhwa: Library tile → series page (chapters) | 871 | 1021 | 963 | 992 | – | – | 0 |
| Manhwa: series → reader (first page image) | 1802 | 1813 | 1349 | 1366 | – | – | 1 |
| Manhwa: reader → next chapter (first page image) | 1316 | 1329 | 1573 | 1815 | – | – | 1 |
| Manhwa: series page → back to Library | 19 | 24 | 26 | 490 | – | – | 0 |
| Anime: Browse tile → series page (episodes) | 991 | 1051 | 868 | 886 | – | – | 0 |
| Anime: series page › Play (player with stream) ⚠ TimeoutError: locator.click: Timeout 30000ms exceeded. | 1224 | 1224 | – | – | – | – | 0 |
