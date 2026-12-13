# Efficiency pass, 2026-12-12 (core CPU, state writes, memory, battery, sizes)

Worktree `tachinovel-v2-media`, branch media-galleries, on top of build 435. Demo data only (invented sources on
`*.test` hosts, built in memory by the bench); no real site was loaded.

## How to measure

```
npm run bench:core                      # after (the working tree)
node tools/bench-core.ts --base=HEAD    # before: every changed src/**/*.ts is read from git HEAD instead
node tools/bench-core.ts --jit          # also with the JIT (PC speed; the phone core has no JIT)
node tools/bench-core.ts --out=docs/perf/2026-12-12/core-after.json
```

`tools/bench-core.ts` bundles `tools/bench/core-hot.ts` with esbuild and runs it under `node --jitless`, the
closest PC stand-in for the phone's JavaScriptCore core (Swift-owned context, no JIT). Each row is the median of
the runs shown in the JSON. Writes are counted on an in-memory store (path + bytes per write).

Synthetic library (scaled up on purpose, a heavy user):

- ERO: 3 sources, 500-post pages with 6 tags each, 15,000 genres per source; 5,000 likes + 3,000 taste signals,
  a 2,000-post For You pool, 5,000 Saved posts.
- Manhwa: a 300-series library, 3,000 chapters per series, 200 chapters read in each.

## Results (Measured, jitless, PC; the phone is slower in absolute terms, the ratios are what carries over)

| What | Before | After | Better | Note |
|---|---|---|---|---|
| For You row (Home, 2,000 pool) | 173 ms | 10.7 ms | 16x | floor: scoring 2,000 posts once per open |
| Watch batch lean (200 posts) | 88.9 ms | 1.6 ms | 55x | |
| Your Taste summary | 117 ms | 0.7 ms | 160x | |
| Like tap | 7.1 ms + 2.7 MB written | 0.7 ms, 0 bytes | 10x CPU; 1 write per 1.5 s burst | one 2.7 MB write per burst or on background |
| Watch swipe signal | 6.7 ms + 2.7 MB written | 0.45 ms, 0 bytes | 15x CPU | same batching |
| Save tap (Saved 5,000) | 9.5 ms + 3.5 MB written (2 files) | 2.9 ms + 0.8 MB (1 file) | 3.3x CPU, 4.4x bytes | floor: the Saved file itself is written |
| Genres screen, first build (45,000 names) | 360 ms | 218 ms | 1.7x | floor: one pass over 45,000 names + sort |
| Genres rebuild after a merge | 346 ms | 107 ms | 3.2x | floor: same pass, names already normalised |
| Latest page (500 posts, filtered) | 35.7 ms | 9.0 ms | 4x | |
| Manhwa: open a library series (3,000 ch) | 24.5 ms + 10.8 MB written per open | 5.4 ms, 0 bytes on a reopen | 4.5x CPU, all bytes | first open after a new chapter still writes |
| Manhwa: reader saves its place | 14.9 ms + 3.9 MB written (3 files) per save | 0.25 ms, 0 bytes | 60x CPU | one 3.9 MB write per 2 s burst, at once when a chapter turns read, and on background |

The PC was in use while measuring (Kasta may be gaming), so single runs move by +-30 %. Before/after pairs were run
back to back.

Floors (why some rows are under 100x):

- **For You**: the remaining 10 ms is scoring each pool post once against the cached taste model (Measured: the
  model build that used to be ~160 ms of it is gone). Going lower needs a smaller pool, which would change results.
- **Genres**: the remaining cost is mergeGenres' own pass over 45,000 names (bucket, tidy, sort). Each step was
  measured at ~25-60 ms; normalising (Unicode + regex) is now memoised, which was the 2-3x. A 100x here would need
  the merged list cached across source changes, which the load-time helper's result cache owns.
- **Save tap**: Saved is one file and a tap has to land in it; the second (old-format) write is gone.

## What changed and how each was proven

1. **Taste model cached, decayed in place** (`src/core/media/taste.ts`, `service.ts`). Decay is a uniform scale
   over time (sum of w*0.5^((now-at)/H) = 0.5^((now-t0)/H) * the same sum at t0), so the learned base is built
   once per taste change and scaled to "now" per call (`buildBase` + `modelAt`). Features per post are memoised per
   feature context (WeakMap). Proof: `tests/efficiency-core.test.ts` compares `modelAt` with a fresh `buildModel`
   at a later time (equal to 12 digits, hidden people/genres still -5, muted features absent, the half-life still
   halves weights); the existing taste/like tests pass unchanged.
2. **Taste writes batched** (`TasteStore`, `TASTE_WRITE_MS` 1.5 s). Likes and swipe signals change memory at once;
   the file is written once per burst, and `media.flush` (already called on app.background, before a backup and
   before/after a restore) writes it now. A restore drops a waiting write. Proof: unit test (40 changes = 0
   writes and 1 timer; firing = 1 write holding all 40; flush writes; reload drops it).
3. **Name normalisers memoised** (`genreKey`, `tidyGenreName`, `isAiTag`, `nameKey`, `isExcludedGenre` with the
   exclude rules indexed by first word); genre sort uses one `Intl.Collator` (same order as `localeCompare`,
   Measured 3x faster jitless). Proof: unit test compares each memoised answer with the plain function over
   multi-word rules, the bundled-map extras and odd Unicode.
4. **Manhwa series open writes nothing when nothing changed** (`src/core/manga/service.ts`, noteChapters).
   known.json (every library series' chapter keys) and library.json were rewritten on every series page open.
   Proof: unit test (3 reopens = 0 writes; counts still right).
5. **Manhwa reader progress batched** (`JsonFile.saveLater`, `PROGRESS_WRITE_MS` 2 s; `MangaService.flush`).
   progress, library and history are written once per 2 s burst, at once when a chapter turns read, and on
   app.background, before a backup is made and before a restore (core.ts). Screens read memory, so nothing
   shows stale. Proof: unit tests (5 page saves = 0 writes, then 1; read = written at once; flush writes progress
   and history; a restore drops the waiting write instead of writing the old copy over the restored file);
   manga-service, library-gaps, robustness, section-updates, migrate-bookmarks, tachimanga-import tests pass.
6. **UI memory caps** (`src/ui/manga/core-adapter.ts`): the per-series entry map is capped at 4,000 (LRU) and
   chapter lists at the 40 most recent series (it kept every series ever opened, 3,000 chapters each).
7. **Your Taste / ERO settings don't redraw on background like-syncs** (`likes.ts` LikeWatcher `learned` flag):
   a like count learned from the core (not a tap) no longer redraws the Your Taste list and Liked grid.
8. **Narration overlay timer idles when hidden** (`src/ui/native/narration-overlay.ts`): the 600 ms render tick
   skips work while the page is hidden and redraws on return.

## Big-list smoothness (WebKit, `node tools/gallery-stress.ts`, before this pass)

Measured on the current tree before any change here: Watch swipes max frame 77 ms, Search All 138 ms, the
15,000-genre screen 116 ms (all pass). Two budgets fail, both from one cause outside this pass's files:

- "3,000-post pages scrolled: DOM under 8,000 nodes" = 8,693; "Saved (5,000) under 3,000 nodes" = 4,303.
- Cause (Measured): since 12-11 the ERO Home stays mounted under every screen (tab state keeping) with ~4,000
  nodes, 691 `<img>` and 1,024 IntersectionObserver targets on the stress pages; the empty-app node count went from
  317 (12-10) to ~4,280. Opening ERO Home: max frame 341 ms, 913 ms blocked, 16 `media.followNew` calls.
- The harness's "unsave the last Saved tile" step throws (no tile matched its selector).

## Sizes (Measured)

- `index.html` 1,089.5 KB of its 1,100 KB cap; `core.js` 708 KB; `ui-anime.js` 181 KB; `ui-manga.js` 130 KB.
  `src/ui/media/media-ui.ts` is ~155 KB of index.html and only used by ERO: a lazy ERO chunk would free ~14 % of
  the cap (not done: several helpers are editing it right now).
- IPA 117.75 MB: the Kokoro voice model is 94.1 MB of it zipped (109 MB raw: vocoder 46 MB, PostAlbert 13.3,
  Prosody 8, Albert 5.4, Noise 4.2; 28 voices x 0.48 MB; us_lexicon_cache.json 10.4 MB raw / 1.7 MB zipped). App
  binary 12.1 MB zipped; manga sources 2.9; core 2.7; pocket voices 2.45. Options (owner's call): download the
  voice model on first use of narration, or 6-bit palettised vocoder weights (Likely ~-30 MB, needs a listening
  check).

## For the other helpers (not changed here)

- Load-time helper: unmount or window the ERO Home grid when another tab is in front (unobserve its 1,024 IO
  targets, drop off-screen `<img>`); ERO Home's `onLikes` should ignore `learned` notifications (it re-runs
  `media.forYou` on every background like-sync); its grid `checkNear` reads `getBoundingClientRect` twice per
  scroll event (rAF-throttle it); cache the merged genre list across opens.
- media-ui.ts: the document-wide MutationObserver (subtree) runs `watchLengths` + `querySelectorAll` on every node
  added anywhere in the app; scope it to the gallery grids.

## Checks run (2026-12-12 evening, one at a time)

- `npx vitest run`: everything passes except tests in other helpers' areas while they edit (downloads / HLS / native
  contracts, and `tachinovel.v2.genreArt` missing from the backup inventory, from the genre-card work).
- `tests/efficiency-core.test.ts`: 10 pass (memo equivalence, the taste model at a later time, batched taste writes,
  Manhwa series-open writes, batched reader progress + flush + restore, UI chapter-list cap).
- Shell: likes 9/9, narration-overlay 20/20, manga 11/11, manga-reader-extras 6/6, sections 10/10, app-flows 9/9,
  a11y 1/1.
- `npm run sweep:galleries`: 221/221, console errors 0.
- `npm run build`: index.html 1100.0 / 1100 KB (at the cap; this pass adds ~0.17 KB to it), ui-ero-home.js 45.6 / 45
  KB OVER (the load-time helper's ERO Home work, not this pass).
- `node tools/ios-project.ts --check`: ok (no Swift changed here).
