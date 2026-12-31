# Loading feel: manhwa pages and ERO galleries (2026-12-31)

Goal (Kasta): manhwa pages and ERO grids, previews and videos should feel instant. Everything below is measured in
demo mode on the PC (`node tools/perf-loading.ts`, Playwright WebKit with iPhone touch, made-up sources and a
simulated slow site; no real site is contacted). Raw runs: `loading-*.json` in this folder.

## How it is measured

`node tools/perf-loading.ts [--only=manga|ero] [--plans=...] [--net=slow|fast] [--runs=N] [--name=...]`

- **Manhwa**: the demo webtoon, 14 tall slices per chapter with no size given (like most sources), served like the
  phone's image relay (3 fetches per host, first come first served; a stopped load leaves the queue). `slow` (the
  default): 250-900 ms to first byte, 250-600 KB at 0.8 MB/s. `fast`: 150-450 ms, 180-320 KB at 1.5 MB/s. Each plan
  starts a fresh app with nothing cached and counts, per frame, every page that comes on screen the first time
  without its picture ("empty at entry") and the share of the screen that was empty.
  Plans: normal (a flick every ~1.9 s, ~450 pt/s), skim (2-3 hard flings and a look, ~1400 pt/s), bursts (three
  7000 pt/s flings back to back and a 2.5 s look, ~2100 pt/s), flings (non-stop hard flings, ~3000 pt/s) and the
  reader's own auto-scroll at its top speed (400 pt/s).
- **ERO**: the seeded synthetic galleries behind tools/time-taps.ts's slow site (pages 300-900 ms, video lookups
  1-3 s, every picture 200-600 ms; each post's cover at its own address, nothing cached) and the stand-in video
  decoder (first frame 400 ms after the address). Medians of 3 fresh runs.

## Results

Manhwa, slow host (2 runs per plan; `fast` host: 0 % empty in every plan before and after):

| Plan | Empty at entry, before | after | Screen empty, before | after |
|---|---|---|---|---|
| normal, skim, auto-scroll | 0 % | 0 % | 0 % | 0 % |
| bursts of hard flings | 13.4 % | **1.4 %** | 3.7 % | **0.2 %** |
| non-stop flings (3000 pt/s) | 73.1 % | 68.7 % | 72.4 % | 62.9 % |

Non-stop flinging asks for more than the slow host can deliver: 3 slots at ~1.1 s per 900-pt page carry about
2450 pt/s, so any order of loading leaves pages empty there. Bursts, the realistic "fling to find my place" case, are
now clean.

ERO (medians of 3):

| Measure | Before | After |
|---|---|---|
| Fast scroll down a gallery (3000 pt/s): tiles empty when they came on screen | 49.7 % | **6.8 %** |
| same, share of the tiles' area empty | 15 % | **0.8 %** |
| Hold a video tile (0.6 s after scrolling to it) → preview's first frame | 3162 ms | **2814 ms** |
| Tap a video tile after a 2.5 s look → first frame | 634 ms | 633 ms |
| Fresh launch on ERO → 4 pictures on Home | 1224 ms | 1229 ms |
| Home › a gallery → its first tiles with pictures | 145 ms | 146 ms |

What these say: the gallery grid no longer shows blank tiles on a fast scroll (the few left are the first tiles 2-3
screens down, started by the first scroll event of a flick that starts at full speed). The preview starts its page and
video lookup 340 ms earlier (at 80 ms of the press instead of at 420 ms, when the preview opens); the rest of its
2.8 s is the simulated site (post page 300-900 ms, video lookup 1-3 s) and decoder. A tap and the first screens were
already fast here and are unchanged (in this setup the tap's player did not wait on the simulated video lookup; why
was not looked into. Launch numbers are within noise). Tried and dropped: starting 3 screens of pictures the moment a screen opens (grid 0 % empty, but ERO Home's
first pictures 80 ms later); looking up video addresses during the dwell (no measurable gain, more site requests);
skipping pages a non-stop fling would pass before their picture could arrive (68.7 % vs 69.4 %, noise).

## What changed

Manhwa (src/ui/manga/strip-loader.ts, new; page-img.tsx, reader.tsx):

- One loader per strip decides which pages ask for their picture, in reading order: on-screen pages first, then the
  pages ahead nearest first, then a screen behind. At most 5 asked at once, so a fling no longer piles ten pages into
  the relay's first-come queue ahead of the one about to come on screen.
- Look-ahead follows the speed on Wi-Fi: 4 screens when reading, up to 8 while flinging (1.5 s of travel at the last
  fling's speed, decaying over a few seconds). Cellular, Low Data and Low Power Mode keep 3 screens, as before.
- A page scrolled more than 1.5 screens past before its picture arrived gives up its request (asks again if it comes
  back), so the queue serves pages ahead.
- Loaded pictures are decoded ahead (img.decode()) nearest first, 2 at once, within 2 screens; the old guard that
  turns this off when decoding blocks the main thread is kept.
- The next chapter's page list is fetched at 30 % of a chapter (was 50 %), and on Wi-Fi the next chapter joins the
  strip as far ahead as the loader reads (up to 6 screens before the end instead of 2), still at most 3 chapters.
- Unchanged: page boxes and the scroll position (no layout shift, no scroll writes mid-fling), the 6-screen far swap,
  the Preload setting (now a minimum count of pages the loader asks for).
- The demo source now returns a chapter's pages from `manga.prefetch`, like the core does.

ERO (src/ui/media/load-ahead.ts, new; tile-prefetch.ts, media-ui.ts, ero-home.ts):

- Gallery pictures start loading 3 screens below a panel's view on Wi-Fi (1.5 on cellular, the browser's own lazy
  loading in Low Data / Low Power Mode). WebKit's lazy loading starts about a screen ahead, too late for a fast
  scroll. The observer is rooted on the panel: the old window-rooted observer for relayed pictures was clipped by the
  panel and started them only on screen. Nothing changes until the panel's first scroll, so a screen that just opened
  never queues pictures it isn't showing. The page's added nodes are scanned after the frame has painted.
- A finger resting 80 ms on a gallery tile starts the post's page and, for a video, its address lookup in the
  background (not in Low Data / Low Power Mode). The preview (hold) and the tap join that lookup instead of starting
  their own; the preview now accepts a kept video address.

## Tests

- `tests/manga-strip-loader.test.ts`: the look-ahead policy (Wi-Fi depth by speed, cellular/saving 3 screens, limits).
- `tests/shell/manga-reader-jump.shell.ts`: the auto-scroll case's bound fixed (see below); both cases still check
  every frame that the page under the reading line never moves.
- `tests/manga-image-relay.test.ts`: its source check of page-img's error path allows the loader's two lines.
- `tools/perf-loading.ts` reruns all of the above numbers. The synthetic galleries got an opt-in `distinctCovers`
  (tests/crawler: each post's cover at its own address; off everywhere else).

Flaky auto-scroll test: not a real jump. In every failing frame the content moved by exactly the scroll step
(drift = minus the scroll delta), all forward. The test's frame callback runs before the auto-scroll's in each
frame, so it sees the previous frame's step; with uneven frames (57 ms, then 38 ms) that step was larger than the
old bound (10 pt per 16.7 ms of the current frame). The bound is now the auto-scroll's real speed times the longer of
the two frames, plus 3 pt, tighter than before; a backward move of more than 2 pt still fails.

## Limits of this measurement

- Desktop WebKit decodes on its main thread and has no 120 Hz screen or iOS memory pressure; decode-ahead and the
  deeper Wi-Fi window (up to 8 screens of pages loaded ahead) should be checked on the phone for memory while flinging.
- The relay's queue and the site's speeds are simulated; real sites vary more. The video decoder is a stand-in with a
  fixed 400 ms to the first frame.
