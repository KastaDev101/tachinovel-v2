# Tap timings, before vs after the 2026-12-12 speed pass

How it was measured (`npm run time:taps`, tools/time-taps.ts): the built app (UI + core), personal flavour, PC shell, Playwright WebKit at 393×852, headless, **demo/fake sources only, never a real site**. Every simulated site answer waits: lists/pages/posts **300-900 ms**, video stream lookups **1-3 s**, pictures **200-600 ms** (fixed per address, first time only, like the phone's picture cache). 5 runs per row; ms from the tap's input event to the first frame with real content. First = right after a fresh install; warm = again in the same session; relaunch = app killed and reopened an hour later with its files kept.

- Before = build of base 1970d1d (`.cache/tt-before-www`). After = this worktree at the end of the pass.
- Rows marked "recheck" ran before and after back to back. The PC was shared with other helpers' test runs, so ±100-400 ms on a single row is noise. **All numbers are Measured on this PC; phone numbers will differ.**
- Before p90s are missing for the first 14 rows: that run was stopped after them, and only its medians were kept.

| Tap | When | Before median (ms) | After median (ms) | After p90 | Faster | Tag · floor / note |
|---|---|---|---|---|---|---|
| Cold launch → Web Novels Library | first | 126 | 133 | 177 | 0.9x | Measured · floor: the app's own boot (index.html + core start), no site call |
| Cold launch → Web Novels Library | relaunch | 118 | 134 | 179 | 0.9x | Measured · floor: the app's own boot (index.html + core start), no site call |
| Cold launch → ERO Home (grid of newest posts) | first | 1235 | 1242 | 1517 | 1.0x | Measured · floor: a fresh install has nothing kept, so the site's pages (300-900 ms) and the cover pictures |
| Cold launch → ERO Home (grid of newest posts) | relaunch | 777 | 343 | 418 | 2.3x | Measured · Home pages kept on the device for 2 days (net/results), shown at once, refreshed quietly underneath |
| Cold launch → Manhwa Library | first | 256 | 235 | 260 | 1.1x | Measured · demo answers in the page; no change here |
| Cold launch → Manhwa Library | relaunch | 195 | 233 | 253 | 0.8x | Measured · demo answers in the page; no change here |
| Section switch novels → manhwa | first | 115 | 113 | 141 | 1.0x | Measured · floor: section paint |
| Section switch novels → manhwa | warm | 11 | 15 | 27 | 0.7x | Measured · floor: section paint |
| Section switch manhwa → anime | first | 104 | 128 | 172 | 0.8x | Measured · floor: section paint |
| Section switch manhwa → anime | warm | 10 | 12 | 16 | 0.8x | Measured · floor: section paint |
| Section switch anime → ero | first | 1140 | 1185 | 1394 | 1.0x | Measured · first visit reads the site (nothing kept yet) |
| Section switch anime → ero | warm | 12 | 18 | 22 | 0.7x |  |
| Section switch anime → ero | relaunch | 732 | 227 | 408 | 3.2x | Measured · same kept Home pages as launch-ero |
| Section switch ero → settings | first | 17 | 22 | 41 | 0.8x | Measured · floor: section paint |
| Section switch ero → settings | warm | 14 | 17 | 18 | 0.8x | Measured · floor: section paint |
| Section switch settings → novels | first | 18 | 19 | 20 | 0.9x | Measured · floor: section paint |
| Section switch settings → novels | warm | 12 | 13 | 16 | 0.9x | Measured · floor: section paint |
| ERO: Saved tab → Home tab | first | 15 | 15 | 52 | 1.0x | Measured · Home content comes back from memory in the same frame (parked while away) |
| ERO: Saved tab → Home tab | warm | 12 | 12 | 13 | 1.0x | Measured · Home content comes back from memory in the same frame (parked while away) |
| ERO: Home › source page (grid) | first | 599 | 543 | 614 | 1.1x | Measured · floor: the source's list page (300-900 ms) + covers; its list keeps the 15-min stale window (gap) |
| ERO: Home › source page (grid) | warm | 516 | 505 | 553 | 1.0x | Measured · floor: the source's list page (300-900 ms) + covers; its list keeps the 15-min stale window (gap) |
| ERO: Home › source page (grid) | relaunch | 594 | 534 | 1696 | 1.1x | Measured · floor: the source's list page (300-900 ms) + covers; its list keeps the 15-min stale window (gap) |
| ERO: source page › photo post (photos) | first | 1212 | 1176 | 2267 | 1.0x | Measured · floor: the post page + its photos (pictures 200-600 ms each, first time) |
| ERO: source page › photo post (photos) | warm | 984 | 931 | 937 | 1.1x | Measured · floor: the post page + its photos (pictures 200-600 ms each, first time) |
| ERO: source page › photo post (photos) | relaunch | 1055 | 935 | 958 | 1.1x | Measured · floor: the post page + its photos (pictures 200-600 ms each, first time) |
| ERO: post page › photo viewer | first | 206 | 166 | 194 | 1.2x | Measured · floor: the full-size photo download |
| ERO: post page › photo viewer | warm | 176 | 146 | 162 | 1.2x | Measured · floor: the full-size photo download |
| ERO: Home › Play (Watch feed, first video ready) | first | 4748 | 2580 | 4724 | 1.8x | Measured · the first reel's stream is looked up while Home is on screen (media.warmVideo); left = the poster/first frame download |
| ERO: Home › Play (Watch feed, first video ready) | warm | 179 | 151 | 166 | 1.2x | Measured · stream already known |
| ERO: Home › Play (Watch feed, first video ready) | relaunch | 4742 | 165 | 166 | 29x | Measured · the stream link is kept on the device until its own expiry (minus 60 s; 10 min when the link names none) |
| ERO: Watch feed › swipe to the next video (ready) | first | 838 | 171 | 184 | 4.9x | Measured · Guess on the cause: not only this pass (the reels helper's video pooling landed in the same tree) |
| ERO: Watch feed › swipe to the next video (ready) | warm | 456 | 16 | 17 | 29x | Measured · Guess on the cause: not only this pass (the reels helper's video pooling landed in the same tree) |
| ERO: Search All "night" (results) | first | 768 | 642 | 878 | 1.2x | Measured · floor: one site search page per source |
| ERO: Search All "night" (results) | warm | 92 | 89 | 92 | 1.0x | Measured · floor: one site search page per source |
| ERO: Home › genre page (grid) | first | 247 | 220 | 353 | 1.1x | Measured (back-to-back recheck) · floor: the genre's site page |
| ERO: Home › genre page (grid) | warm | 102 | 116 | 133 | 0.9x |  |
| ERO: Home › genre page (grid) | relaunch | 729 | 741 | 747 | 1.0x | Measured · genre grids keep the 15-min stale window (gap: needs a quiet in-place refresh like Home) |
| ERO: Home → saved tab (grid) | first | 59 | 61 | 109 | 1.0x | Measured · floor: device read + covers |
| ERO: Home → saved tab (grid) | warm | 11 | 12 | 104 | 0.9x | Measured · floor: device read + covers |
| ERO: Home → recent tab (grid) | first | 66 | 47 | 108 | 1.4x | Measured · floor: device read |
| ERO: Home → recent tab (grid) | warm | 9 | 11 | 102 | 0.8x | Measured · floor: device read |
| ERO: Saved › Liked (grid) | first | 15 | 12 | 13 | 1.3x | Measured · floor: device read |
| ERO: Saved › Liked (grid) | warm | 11 | 11 | 11 | 1.0x | Measured · floor: device read |
| ERO: source page → back to Home | first | 16 | 16 | 99 | 1.0x | Measured · floor: panel pop |
| ERO: source page → back to Home | warm | 16 | 18 | 20 | 0.9x | Measured · floor: panel pop |
| Web Novels: Library tile → series page (chapters) | first | 291 | 301 | 329 | 1.0x | Measured · floor: the push animation (~300 ms); the warm drop is not from this pass (Guess: another helper's series-page work) |
| Web Novels: Library tile → series page (chapters) | warm | 272 | 40 | 365 | 6.8x | Measured · floor: the push animation (~300 ms); the warm drop is not from this pass (Guess: another helper's series-page work) |
| Web Novels: Library tile → series page (chapters) | relaunch | 285 | 299 | 301 | 1.0x | Measured · floor: the push animation (~300 ms); the warm drop is not from this pass (Guess: another helper's series-page work) |
| Web Novels: series page → chapter (text) | first | 951 | 961 | 978 | 1.0x | Measured · floor: the site's chapter page (300-900 ms) + parse |
| Web Novels: series page → chapter (text) | warm | 83 | 83 | 98 | 1.0x |  |
| Web Novels: series page → chapter (text) | relaunch | 84 | 112 | 130 | 0.8x |  |
| Web Novels: reader → next chapter (button) | first | 10 | 9 | 11 | 1.1x | Measured · already read ahead |
| Web Novels: reader → next chapter (button) | warm | 10 | 11 | 79 | 0.9x | Measured · already read ahead |
| Web Novels: Browse › search all sources (results) | first | 606 | 603 | 624 | 1.0x | Measured · floor: the slowest source's search page |
| Web Novels: Browse › search all sources (results) | warm | 598 | 603 | 611 | 1.0x | Measured · floor: the slowest source's search page |
| Web Novels: Browse › source page (grid) | first | 575 | 566 | 640 | 1.0x | Measured · floor: the source's list page (first); warm is memory |
| Web Novels: Browse › source page (grid) | warm | 32 | 31 | 37 | 1.0x | Measured · floor: the source's list page (first); warm is memory |
| Web Novels: Browse › source page (grid) | relaunch | 564 | 567 | 580 | 1.0x | Measured · floor: the source's list page (first); warm is memory |
| Web Novels: series page → back to Library | first | 14 | 16 | 349 | 0.9x | Measured · floor: pop animation |
| Web Novels: series page → back to Library | warm | 14 | 13 | 14 | 1.1x | Measured · floor: pop animation |
| Manhwa: Library tile → series page (chapters) | first | 939 | 944 | 1021 | 1.0x | Measured (back-to-back recheck) · demo answers in the page, so the core caches are not in this path on the PC; floor here: the series page + covers |
| Manhwa: Library tile → series page (chapters) | warm | 1007 | 1038 | 1054 | 1.0x | Measured (back-to-back recheck) · demo answers in the page, so the core caches are not in this path on the PC; floor here: the series page + covers |
| Manhwa: series → reader (first page image) | first | 1424 | 1442 | 1825 | 1.0x | Measured (back-to-back recheck) · floor: the chapter page + first page image (200-600 ms) |
| Manhwa: series → reader (first page image) | warm | 1326 | 1328 | 1334 | 1.0x | Measured (back-to-back recheck) · floor: the chapter page + first page image (200-600 ms) |
| Manhwa: reader → next chapter (first page image) | first | 1341 | 1315 | 1341 | 1.0x | Measured · demo answers in the page |
| Manhwa: reader → next chapter (first page image) | warm | 1048 | 1043 | 1051 | 1.0x | Measured · demo answers in the page |
| Manhwa: series page → back to Library | first | 18 | 17 | 17 | 1.1x | Measured · floor: pop animation |
| Manhwa: series page → back to Library | warm | 18 | 17 | 20 | 1.1x | Measured · floor: pop animation |
| Anime: Browse tile → series page (episodes) | first | 898 | 928 | 935 | 1.0x | Measured · demo answers in the page |
| Anime: Browse tile → series page (episodes) | warm | 803 | 802 | 847 | 1.0x | Measured · demo answers in the page |
| Anime: series page › Play (player with stream) | first | 2424 | 2423 | 2425 | 1.0x | Measured · floor: the stream lookup (1-3 s); on the phone a kept stream (expiry-named links only) answers a replay at once (Likely) |
| Anime: series page › Play (player with stream) | warm | 20 | 19 | 20 | 1.1x | Measured · stream kept |

## Biggest wins (Measured)
- **ERO Home on relaunch: 777 → 343 ms (2.3x).** Its pages are kept on the device for 2 days and shown at once; the site is read underneath and the grid is redrawn in place only while at the top, so nothing jumps.
- **Switch to ERO after a relaunch: 732 → 227 ms (3.2x).** Same kept pages.
- **Play on Home: 4,748 → 2,580 ms first (1.8x), 4,742 → 165 ms on relaunch (29x).** The first reel's stream is looked up while Home is on screen. Stream links are kept until their own expiry minus 60 s (10 min when the link names no expiry).
- **Next reel: 838 → 171 ms first, 456 → 16 ms warm.** The cause is mixed. The reels helper's video pooling landed in the same tree, so the share that comes from this pass is a Guess.

## Floors (why the rest can't be 10x on the PC)
- A first-ever visit has nothing kept: the site's own page time (300-900 ms) plus picture downloads is the floor.
- Manhwa and Anime demos answer inside the page, so the core caches aren't on their PC path. On the phone, the real adapters go through the same core caches (Likely).
- Web Novels series is ~300 ms = the push animation.
- Reader next chapter is already 9-10 ms (read ahead).
