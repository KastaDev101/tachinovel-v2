# Robustness, data safety and performance (QA track 4, 2026-12-11)

Scope: every section (Web Novels, Manhwa, Anime, ERO, Settings) under bad conditions and at scale. Fake data only:
demo sources, made-up adapters on `*.test` hosts, the built core in a Node `vm` (`tests/helpers/native-mock.ts`)
and the built UI in hidden Playwright WebKit (`tests/helpers/pc-shell.ts`). No real site was contacted.
PC timings run with a JIT; the phone's core runs without one, so treat core numbers as several times faster than
the phone.

## How it is proven

| Test file | What it covers |
|---|---|
| `tests/robustness.test.ts` | Manhwa and Anime state files: a read that fails right now, other schema versions, junk fields, full disk |
| `tests/robustness-core.test.ts` | Built core: offline, 2 s latency, full disk on a state write, backup → fresh install → restore of every section file, scale latency, background-run cost |
| `tests/robustness-ui.test.ts` | Manhwa category cap message |
| `tests/manga-downloads.test.ts`, `tests/download-queue.test.ts` | Full iPhone (NO_SPACE) for Manhwa and ERO downloads |
| `tests/source-switches.test.ts`, `tests/trial-verdicts.test.ts` | A switch or verdict never overwrites a list that can't be read right now |
| `tests/shell/robustness.shell.ts` | Built UI: 500-series library paint and scroll, 15 s idle cost, reader opened/closed 50 times |

Run: `npx vitest run --maxWorkers=2 tests/robustness*.test.ts` and
`npx vitest run --config vitest.shell.config.ts tests/shell/robustness.shell.ts`.

## Issues found and fixed (each has a test)

| # | Rank | Issue | Before (measured) | After (measured) |
|---|---|---|---|---|
| 1 | P0 | Manhwa and Anime state files: a read that failed (iCloud offline or not downloaded yet, a locked file) was treated as an empty file. The next save then wrote the empty state over the real library, progress and history. | Library with 1 series → read fails → `manga.library.setCategories` → file on disk has 0 series | Read failure answers `STORAGE` (retryable: "Couldn't read … right now. Try again."); nothing is written; the next call after the file reads again works, library intact |
| 2 | P1 | A state file with another `schemaVersion` (a newer build, another device) was silently replaced with an empty one. | schema 2/7 file → replaced, old content gone | Copy kept as `<file>.damaged` before starting fresh |
| 3 | P1 | Offline and transport failures in Manhwa, Anime and ERO came back as `PLUGIN` / `UNKNOWN`, not retryable. The page showed "Something Went Wrong" instead of "You're Offline", and Anime screens hid Retry. | offline `manga.list` → `{"code":"PLUGIN","retryable":false}` | `{"code":"NETWORK","retryable":true,"reason":"offline"}` for manga.list/details/chapters, media.list, anime.list/details; works again once back online |
| 4 | P1 | Manhwa and Anime saves that failed (iPhone full) were silent: the `void save()` callers swallowed the error. | 0 `app.error` events, change lost on restart | Exactly one `app.error` per session (v1 storage alarm); awaited calls answer `STORAGE`; the next save writes everything again |
| 5 | P1 | Manhwa downloads on a full iPhone used up their 3 tries in about 90 s and failed. ERO downloads were skipped after 3 tries. The native gallery downloader reported a full disk as `SAVE_FAILED`. | NO_SPACE → `failed` after 3 tries; ERO post skipped | Native (Swift) maps ENOSPC / out-of-space errors to `NO_SPACE`. Manhwa and ERO then wait 10 min for free space without using a try, like Anime already did (5 waits in a row: still queued, tries 0) |
| 6 | P2 | Source switches (Settings › Manhwa / Anime) and Keep / Drop verdicts: when the file couldn't be read right now, one toggle wrote a list holding only that source. Every other source came back on and other verdicts were erased. | 2 sources off, read fails, turn a 3rd off → file holds 1 id | Toggle answers `STORAGE` (retryable); file unchanged; works once readable (3 ids) |
| 7 | P2 | Manhwa/Anime state files of the right schema but with missing or wrong-typed fields (older builds, hand edits) threw TypeErrors in about 100 call/field combinations. | ~100 failing combos in the probe | 0 (fields healed to their defaults; good data kept) |
| 8 | P2 | The update check (pull to refresh and the background run) rewrote the whole synced `library.json` and `known.json` after every series. That means an iCloud upload per series, a battery and data cost. | 56 series checked → 110 `library.json` writes, 56 `known.json` | 6 and 6 (batched every 20 series and at the end; nothing found is lost: every checked series is in `known.json`) |
| 9 | P2 | A 51st Manhwa category silently disappeared (the core keeps 50). | Added, gone on reload, no message | Toast "You can have up to 50 categories. Delete one to add another." and nothing is saved |

## Passed as built (measured, no change needed)

| Area | Result |
|---|---|
| Backup → wipe → restore, every section | Every file in the Manhwa, Anime and ERO backup specs plus app settings came back byte-for-byte equal after a fresh install restored with Replace. That covers library, categories, progress, reads, bookmarks, history, source switches, verdicts, update and download settings, Anime lists and progress, and ERO saved/hidden/history/prefs. The guard list of expected files is all present. |
| ERO state loader | A read error starts from a temporary empty state that is never saved; a bad file is kept as `.bad-<time>.json` |
| Slow network | With 2 s latency every call answers after the delay with no error; screens show their skeletons |
| Killed mid-write | v1 FileStore writes atomically (tmp → move, temp recovery). Manhwa downloads requeue chapters marked running at launch, clean partial folders and rename `.part` files (existing tests) |
| Scale, core call latency (500 series, 50 categories, 100 reads per series = 2.5 MB progress.json, 300 history rows, 3,000-chapter list) | library.get cold 4.1 ms, warm 1.1 ms; chapters (3,000, in library) 39 ms; progress.set (page turn) 18 ms; history.list 0.3 ms; anime.library.get (500) 0.4 ms. All under the 400 ms test limit. The reader saves progress at most every 800 ms. |
| Scale, UI (500 series in one category) | First tile 1.4–1.8 s after the section tap (includes loading the Manhwa script). Scroll top to bottom in 400 px steps: ~100 frames, p95 41–61 ms, 1–6 frames over 50 ms on a quiet PC (24 on a busy run, so the test only fails on a stuck frame, p95 ≥ 250 ms). Headless WebKit's frame clock is ~33–40 ms, so this is close to its floor. Adding `content-visibility` to the tiles made no measurable difference, so it was not shipped. |
| Reader opened and closed 50 times | DOM nodes 537 → 537, live intervals 2 → 2, window/document listeners 49 → 49, live timeouts 1. 2 animation frames in 3 s of idle afterwards. No leak. |
| Idle cost | 15 s idle on Manhwa › Library: 0 core calls, 0 animation frames |
| Background run (200 series, 300 ms per request, 10 s budget) | Finishes in 8.8 s, inside the budget. One chapter-list request per series (plus the weekly details). The next run continues from the cursor (28 → 54 series). |
| Bundle sizes | The build enforces per-file budgets (`tools/build.ts`). index.html 1,063 KB, ui-anime.js 173 KB, ui-manga.js 149 KB, other section chunks 20–62 KB, all lazy-loaded per section. |

## Open (not fixed, ranked)

| Rank | Item | Why it is left |
|---|---|---|
| P3 | Library grids (v1 `NovelGrid`) mount every tile (500 tiles for 500 series). Browse and chapter lists are virtualized. | Measured scroll is at headless WebKit's frame floor, and `content-visibility` gave no gain. Needs a phone measurement before a virtualized library grid is worth the risk. |
| P3 | Anime's update check writes the local (not synced) `known.json` once per show. | Local file, no iCloud upload; small |
| P3 | `update-settings.json`: a save while the file can't be read merges the patch onto defaults | The Settings sheet sends the full settings, so nothing is lost in practice |
| P3 | Manhwa/Anime adapters have no JS-side deadline per call | Every request already has native 15 s URLSession timeouts, and the error path is now `TIMEOUT` / retryable |

## Swift changes (need a CI build)

- `ios/App/App/Native/Shell/GalleryDownloads.swift`: `GalleryDownloadFailure.saveFailed(_:_:)` and `isOutOfSpace(_:)` (NSFileWriteOutOfSpaceError, ENOSPC, underlying errors); the file move uses it.
- `ios/App/App/Native/Shell/GalleryDownloader.swift`: folder creation and file placing use `saveFailed`.
- `ios/App/App/Native/Shell/GalleryHLS.swift`: the three save failures use `saveFailed`.

These follow the existing `AnimeAssetDownloads.isOutOfSpace` pattern: Foundation only, no new concurrency, lines under 160. Not compiled here (no Mac).

## Files changed

- Core: `src/core/manga/service.ts`, `src/core/anime/service.ts`, `src/core/core.ts`, `src/core/manga/contract.ts`, `src/core/manga/downloads.ts`, `src/core/source-switches.ts`, `src/core/trial-verdicts.ts`
- UI: `src/ui/manga/category-cap.ts` (new), `src/ui/manga/categories.tsx`, `src/ui/media/download-queue.ts`
- Tests and helpers: `tests/robustness.test.ts`, `tests/robustness-core.test.ts`, `tests/robustness-ui.test.ts`, `tests/shell/robustness.shell.ts` (new), `tests/manga-downloads.test.ts`, `tests/download-queue.test.ts`, `tests/source-switches.test.ts`, `tests/trial-verdicts.test.ts`, `tests/helpers/native-mock.ts` (`network: { offline, latencyMs }`), `tests/helpers/pc-shell.ts` (`initScript`)

## Checks at hand-off

- Typecheck: `core` ok. `ui`/`node` fail only in files other agents are changing mid-task: `src/ui/media/ero-home.ts` (new, untracked) and `src/ui/manga/browse.tsx`.
- ESLint: clean on every file this track changed.
- `npm run build`: `www/index.html` is 1,103.8 / 1,100 KB, over its budget. It was 1,063 KB at this track's first build today. The growth comes from other agents' in-progress UI work (e.g. the new `src/ui/media/ero-home.ts`); this track's index.html change (the ERO NO_SPACE wait) is a few hundred bytes. Every other file is inside its budget.
- Shell (1 worker): manga, robustness, recovery-sections, anime, sections: 38 passed.
- Vitest (2 workers): 1,150 passed, 1 failed. The failure is `tests/sections-manga-ui.test.ts` "a renamed category keeps its series", which now sees an extra `updates.sections.get` call from another agent's in-progress `src/ui/manga/core-adapter.ts`. It is not from this track.
