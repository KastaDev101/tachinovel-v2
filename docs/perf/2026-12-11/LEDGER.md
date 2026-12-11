# UI speed ledger, 2026-12-11

Harness: `npm run perf:ui` (tools/perf-ui.ts + tools/perf-core.ts). Built UI and core, demo data only (tests/crawler
seed, fake galleries, demo Manhwa/Anime sources with their made-up delay switched off by `__TN_PERF__`), Playwright
WebKit 393×852 (iPhone 16 insets), headless on this PC. Medians of 3 runs. Reports: `ui-baseline.{json,md}` (before),
`ui-now.{json,md}` (after). Options: `--runs=N`, `--only=<regex>`, `--www=<dir>`, `--no-build`, `--no-filters`.

## Changes

| # | Change | Metric | Before | After | Ratio |
|---|---|---|---|---|---|
| 1 | The section the app reopens on loads its screens' script with the boot call, not 1.5-2.5 s later / after first paint (src/ui/shell/app.tsx); ERO Home's script prefetched when idle (3.5 s) | Cold start → Manhwa home | 206 ms | 175 ms | 1.18× |
| 1 | | Cold start → Anime home | 196 ms | 163 ms | 1.20× |
| 1 | | Cold start → ERO home | 265 ms | 221 ms | 1.20× |
| 1 | | ERO first visit, true (all settled) | 217 ms | 134 ms | 1.62× |
| 2 | ERO Saved / Downloads / Recent built in a layout effect (same frame as the tap, core calls sent at once) instead of after the next paint (src/ui/media/ero-host.tsx). Home/Watch stay after-paint so the tab switch shows first | ERO › Saved first visit | 118 ms | 104 ms | 1.13× |
| 2 | | ERO › Downloads first visit | 87 ms | 73 ms | 1.19× |
| 2 | | ERO › Recent first visit | 90 ms | 53 ms | 1.70× |
| 3 | More › Developer and its voice screens (Voice Models, Voice Test, voice packs, scene/mood tests) moved out of index.html into `ui-voice-lab.js` (src/ui/voice-lab, both flavors, prefetched when the Settings screen shows with Developer on). The build fails if a voice-lab file lands in index.html too | index.html size | 1100.5 KB | 1052.6 KB | −47.9 KB |
| 3 | | Inline script compile (index.html) | 16 ms | 16 ms | ≈ (measurement resolution 1 ms; −5 % bytes) |

Row 2's numbers come from the build with every ERO tab in a layout effect (run `ui-now`); the final split (Home/Watch
after paint) was made because that version painted the whole Home in the tap's frame (first visit 93 → 134 ms
perceived). Re-run `npm run perf:ui -- --only=ero` to confirm.

## Metrics already at their floor

| Metric | Now | Floor | Proof |
|---|---|---|---|
| Every warm section switch, warm inner tab (Web Novels/Manhwa/Anime/ERO/Settings) | 9-11 ms | 1 frame (16.7 ms at this harness's 60 Hz rAF; 8.3 ms at 120 Hz) | Perceived = the first rAF after the input event; screens stay mounted, no core call |
| First visits: Web Novels Library/Browse/Downloads/More, Manhwa Library/More, Anime Library/More/Downloads, Settings pages without core calls | 10-21 ms | 1-2 frames | Same |
| Press feedback (Library tiles) | 1-14 ms | 1 frame | `.is-pressed` on pointerdown, first frame |
| Core boot (JavaScriptCore stand-in, node --jitless) | evaluate 20 ms, app.boot 6.4 ms, all 14 boot calls 23.8 ms | JIT gives the same (19.1 / 6.6 ms) | The work is parse + one-time setup, not hot loops: JIT cannot help; v2.storage 9.6 ms is the first file read |
| Cold start, Web Novels | 91 ms (DOM interactive 42 ms) | ≈ DOMContentLoaded + one render | HTML parse + inline script compile (16 ms measured) + eval ≈ 42 ms before any app code runs; the first render (layout of the shell) follows. The core answers app.boot in 6 ms |

## Harness findings (read before trusting a number)

- **CSS blur is painted in software here.** On this PC headless WebKit paints `filter` / `backdrop-filter` on the CPU;
  the iPhone does it on the GPU. Example: Web Novels series page open = 272 ms with blur, 84 ms with blur off
  (`--no-filters`, same build). The series page, Manhwa series, ERO post/search/following panels and every scroll
  frame-time row (p50 60-230 ms) are dominated by this. Their absolute numbers are not phone numbers; compare runs only
  against each other. `--no-filters` estimates JS + layout alone.
- **Timers are clamped (~15 ms per setTimeout(0), ~30 ms per MessageChannel hop) in headless WebKit here.** Code that
  waits for "after paint" (Preact `useEffect`: rAF + setTimeout) looks 15-30 ms slower than on the phone.
- Bridge round trip in the harness: 2-3 ms (vm core, no JSC hop).
- Not measured (open): Web Novels reader → next chapter (the predicate never matches: the next chapter is appended
  below the viewport), ERO › source page (content shows; the predicate fails, needs a look).

## Remaining ideas (not done)

1. Manhwa › Browse first visit (208-241 ms, 0 core calls) and Anime › Browse (155-163 ms): Preact render of the
   discovery home (~46 ms of 60 ms busy in Chrome's profiler) plus software blur. Mounting Browse when the page is idle
   after the section opens would make the first tap a warm one (31 / 17 ms), but on the phone it fetches every
   source's home at that moment: a network/product decision for the owner and the network helper.
2. Web Novels series page: a 250 ms paint task with blur on (84 ms off). On the phone check the blurred-cover header in
   Instruments; a pre-blurred small cover image would make it one cheap layer.
3. index.html: media-ui.ts is 155 KB of index.html (ERO only). Moving it into the ERO script would save ~150 KB more,
   but src/ui/media is being edited by other helpers today.
4. A boot snapshot (stale-while-revalidate app.boot payload) saves only the boot round trip (6 ms core + bridge); not
   worth the risk until the phone shows a slow bridge.
