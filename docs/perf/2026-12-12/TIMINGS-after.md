# Tap timings: TIMINGS-after (2026-12-13 02:16 UTC)

`node tools/time-taps.ts`: built UI + core, demo data only, Playwright WebKit 393×852, headless. Simulated site: pages/lists/posts 300-900 ms, video stream lookups 1000-3000 ms, pictures 200-600 ms (fixed per address; the first time only, like the phone's picture caches). 5 runs each; ms from the input event to the first frame with real content (Measured on this PC; phone numbers differ).

First = right after a fresh install launch; warm = again in the same session; relaunch = app killed and reopened an hour later (files kept).

| Tap | First median | First p90 | Warm median | Warm p90 | Relaunch median | Relaunch p90 | Core calls (first) |
|---|---|---|---|---|---|---|---|
| Cold launch → Web Novels Library | 133 | 177 | – | – | 134 | 179 | 14 |
| Cold launch → ERO Home (grid of newest posts) | 1242 | 1517 | – | – | 343 | 418 | 27 |
| Cold launch → Manhwa Library | 235 | 260 | – | – | 233 | 253 | 15 |
| Section switch novels → manhwa | 113 | 141 | 15 | 27 | – | – | 0 |
| Section switch manhwa → anime | 128 | 172 | 12 | 16 | – | – | 0 |
| Section switch anime → ero | 1185 | 1394 | 18 | 22 | 227 | 408 | 12 |
| Section switch ero → settings | 22 | 41 | 17 | 18 | – | – | 0 |
| Section switch settings → novels | 19 | 20 | 13 | 16 | – | – | 1 |
| ERO: Saved tab → Home tab | 15 | 52 | 12 | 13 | – | – | 0 |
| ERO: Home › source page (grid) | 543 | 614 | 505 | 553 | 534 | 1696 | 7 |
| ERO: source page › photo post (photos) | 1176 | 2267 | 931 | 937 | 935 | 958 | 5 |
| ERO: post page › photo viewer | 166 | 194 | 146 | 162 | – | – | 0 |
| ERO: Home › Play (Watch feed, first video ready) | 2580 | 4724 | 151 | 166 | 165 | 166 | 22 |
| ERO: Watch feed › swipe to the next video (ready) | 171 | 184 | 16 | 17 | – | – | 1 |
| ERO: Search All "night" (results) | 642 | 878 | 89 | 92 | – | – | 5 |
| ERO: Home › genre page (grid) | 358 | 445 | 87 | 133 | 722 | 752 | 2 |
| ERO: Home → saved tab (grid) | 61 | 109 | 12 | 104 | – | – | 4 |
| ERO: Home → recent tab (grid) | 47 | 108 | 11 | 102 | – | – | 1 |
| ERO: Saved › Liked (grid) | 12 | 13 | 11 | 11 | – | – | 1 |
| ERO: source page → back to Home | 68 | 71 | 15 | 70 | – | – | 1 |
| Web Novels: Library tile → series page (chapters) ⚠ Error: content never showed | – | – | – | – | – | – | 0 |
| Web Novels: series page → chapter (text) | 961 | 978 | 83 | 98 | 112 | 130 | 2 |
| Web Novels: reader → next chapter (button) | 9 | 11 | 11 | 79 | – | – | 1 |
| Web Novels: Browse › search all sources (results) | 603 | 624 | 603 | 611 | – | – | 3 |
| Web Novels: Browse › source page (grid) | 566 | 640 | 31 | 37 | 567 | 580 | 2 |
| Web Novels: series page → back to Library | 16 | 349 | 13 | 14 | – | – | 1 |
| Manhwa: Library tile → series page (chapters) | 983 | 1069 | 1058 | 1103 | – | – | 0 |
| Manhwa: series → reader (first page image) | 1861 | 1892 | 1343 | 1393 | – | – | 1 |
| Manhwa: reader → next chapter (first page image) | 1315 | 1341 | 1043 | 1051 | – | – | 1 |
| Manhwa: series page → back to Library | 17 | 17 | 17 | 20 | – | – | 0 |
| Anime: Browse tile → series page (episodes) | 928 | 935 | 802 | 847 | – | – | 0 |
| Anime: series page › Play (player with stream) | 2423 | 2425 | 19 | 20 | – | – | 0 |
