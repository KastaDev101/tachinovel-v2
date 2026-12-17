# Cleanup, speed and polish plan (2026-12-14 11:50 PM, waiting on Kasta's go)

Bar: feels like a native iOS app in every section (CLAUDE.md "UI & native feel" rules, look = Direction A).
Audits (read-only, 12-14 night): old code, speed, layout. Findings tagged Measured / Likely / Guess in the audit reports.

## How it ships
- JS/UI changes ship as instant updates round by round (no install).
- Swift changes are batched into ONE cloud build at the end (cable + Refresh in AltStore).
- Each round: typecheck, lint, tests, size budgets, shell tests for touched screens, before/after numbers.
- While the PC is busy (Deadlock content overnight): code edits only, tests run single-threaded at low priority.

## Round 1: clean out old code (about 5,000 lines, no feature change)
1. Stop copying the retired Scriptable app runtime, the replaced v1 screens (old app shell, Updates, More) and the PC-narrator screens out of v1 (`tools/vendor-v1.ts`, so a refresh can't bring them back): ~3,800 lines.
2. Remove ~22 unused exports and 3 unused tools (keep make-icons).
3. Stop committing QA/design screenshots (46 MB in git; gitignore the output folders); archive stale docs (2026-12-10 QA snapshots, retired voice docs); delete the empty `y` folder.
4. KEEP: old saved-state migrations in the gallery core (dropping them could lose your saved data), dev/demo mode code, stonescape plugin (tests use it).
Proof: build output byte-identical or smaller; every test still passes.

## Round 2: speed (biggest measured wins first)
1. Load the ERO gallery code (162 KB) and Settings/voices/car screens (~150-200 KB) only when opened: ~15-20% less script to parse at every launch, frees the page size cap (now 1,103 of 1,110 KB).
2. Cut duplicate launch calls (14 -> ~9; ERO boot sums 1,021 ms of bridge time).
3. ERO Home stops working when you are on another tab (measured: 8,693 page nodes, 913 ms freeze, 341 ms worst frame on open); the page-wide change watcher only watches gallery grids.
4. Core replies sent once instead of double-encoded (faster big lists).
5. Battery: instant-update check backs off when nothing changes and stops rewriting a file every 15 s; idle timers stopped (narration mini-player tick, diagnostics timer, video display link in background/PiP) [Swift parts in the batch build].
6. Genre merge / For You scoring cached so they never block other taps (218 ms on the PC, likely 2-4x on the phone).
Proof: launch timing, bridge ms, gallery stress budget, before/after table.

## Round 3: layout + polish (one look across all 5 sections)
1. One type scale, spacing and colour set everywhere (ERO and car mode have ~400 hardcoded sizes/colours; text there doesn't grow with iPhone text size). A test then blocks new hardcoded values.
2. Shared building blocks instead of 3-5 copies each: cover tile, top bar + large title, pill/segment rows (44 pt tap areas), series header, loading/empty/error states, settings groups, sheets.
3. Same cover shapes, badge position, series page layout and back swipe in Novels, Manhwa, Anime and ERO.
4. Leftover QA items: ERO Recent vs History naming, tile titles cut to ~6 letters, Web Novels tab icon twice, settings header colours, 3 slow-settling screens.
Proof: before/after screenshots of every main screen (demo mode), light + dark, largest text size; button crawl 0 failures.

## Round 4 (later, with the voice work)
- Voice model is 94 MB of the 118 MB app: download it on first use. Decide with the voice/Shadow Slave work.

## Time
Round 1 ~1 h, Round 2 ~3-4 h, Round 3 ~4-6 h of helper time; one cloud build at the end.
