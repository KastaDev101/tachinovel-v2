# Manhwa reader: clean full screen + scroll speed (2026-12-11)

Harness: `node tools/perf-manga-reader.ts [--fixture=tall|slices] [--plain] [--name=…] [--runs=2]`
(demo sources only, never a real site). It runs the real built UI + core in the PC shell (Playwright WebKit,
393×852, touch, bars hidden) and scrolls the webtoon reader at a steady 2500 pt/s for 24 s (~60 000 pt, 2–3 chapters,
the next chapters append on the way). The demo series' pages are swapped for generated JPEG strips (blob: URLs, no
width/height given, like most real sources):

- **tall**: 6 strips per chapter, 800 × 4 000–20 000 px (24 strips, 63.5 MB of JPEG);
- **slices**: 60 slices per chapter, 800 × 1 400–2 300 px (240 slices, 86.5 MB), the common case.

Per frame, read in the page: the app's own JavaScript (every rAF/timer/listener/IntersectionObserver callback the app
registers, plus the Preact render it queued), the rAF interval, and the "rendering cost" (frame start until a message
posted in that frame runs: script + style + layout + paint + anything in the way). Sampled: `<img>` elements mounted and
their decoded size (naturalWidth × naturalHeight × 4). JSON per run in this folder (`manhwa-reader-*.json`).

## Results (mean of 2 runs each)

| | tall before | tall after | slices before | slices after |
|---|---|---|---|---|
| App JS per frame, p99 | 1 ms | 1.5 ms | 3.5 ms | 2.5 ms |
| App JS per frame, worst | 2.5 ms | 5 ms | 10.5 ms | 17.5 ms (one frame; 9 ms in a 3rd run) |
| Frames with app JS over 8.33 ms (120 Hz budget) | 0 | 0 | 1 | 1.5 |
| `<img>` mounted (max) | 18 | **3** | 120 | **11** |
| Decoded bitmaps mounted (max) | 751 MB | **143 MB** (5.2× less) | 676 MB | **63 MB** (10.7× less) |
| Dropped frames (harness renderer) | 5.5 % | 4.6 % | 1.8 % | 2.2 % |
| Rendering cost p50 / p99 (harness renderer) | 25 / 34 ms | 26 / 33 ms | 30 / 60 ms | 30 / 62 ms |

**Measured floor of this harness:** with the plain demo pages (small SVGs, `--plain`, `manhwa-reader-floor-plain.json`)
the same scroll runs at 32 Hz with 1.9 % dropped frames and a 30 ms rendering cost per frame. Playwright's WebKit on
Windows paints in software on the main thread (and decodes JPEGs there at paint time: the 150–250 ms worst frames in
both "tall" columns, before and after), so its dropped-frame and rendering-cost numbers are a floor of this PC's test
renderer, not of the phone. They cannot show 120 Hz behaviour either way. What carries over to the phone is measured
directly: the app's own JavaScript per frame (p99 ≤ 2.5 ms, well inside 8.33 ms) and the decoded memory the strip
holds (5–11× less).

Not met: the "10× fewer dropped frames" target cannot be shown in this harness (floor above). The real check is the
phone: a 120 Hz ProMotion iPhone, not in Low Power Mode (iOS caps every app at 60 Hz there) and without Settings ›
Accessibility › Motion › Limit Frame Rate.

## What changed

Bars hidden = nothing but the pages (`src/ui/manga/reader.tsx`, `manga.css`, `reader-prefs.ts`):
- page number: "Show Page Number" now defaults to off (only shown with the bars hidden when chosen; subtitle says so);
- the rows between chapters ("Finished …", "Next: …", the previous-chapter row) keep their space but go blank and take
  no tap (a tap there toggles the bars, like anywhere else);
- the reader's error toast is hidden; an error now brings the bars back instead;
- the app's own toasts (`.toast-host`) hidden while the reader is full screen (`html.mg-clean`);
- no scroll indicator (`scrollbar-width: none` + `::-webkit-scrollbar`) on the strip and on paged spreads;
- the hidden bars leave the render tree after their fade (`visibility`), so their blurred glass layers cost nothing;
- status bar + home indicator: unchanged, already wired (`useImmersive` → StatusBar + TachiNative.setImmersive →
  MainViewController's home-indicator proxy); the Live Reload LIVE badge now hides with them (Swift, needs CI).
- Check: `tests/shell/manga-reader-extras.shell.ts` "bars hidden = nothing but the pages" (no visible text or control
  in the reader or toast area, scrollbar none) and the opt-in page number; screenshot
  `.cache/shell-shots/sections/manga-extras-just-the-story-393x852.png`.

Scroll speed (`reader.tsx`, `page-img.tsx`, `manga.css`):
- far pages give up their bitmaps: a loaded page more than 6 screens away becomes an empty box of exactly its height
  (natural size remembered per image), so the strip never shifts; it comes back 6 screens ahead;
- pages are fetched (`loading` → eager) and decoded (`img.decode()`) 3 screens ahead, 1 behind, through one shared
  IntersectionObserver per scroller (rooted on the scroller: the old `rootMargin` on the viewport was clipped away);
  a guard turns decoding ahead off for the run if two decodes block the main thread over 48 ms (WebKit on Windows
  decodes there: 200 ms per 800×20000 strip; WebKit on iOS decodes big images on its decoder threads, Likely);
- per-chapter Memo: a page turn re-renders no page, a joining chapter renders only itself;
- the page being read: binary search on `offsetTop` (≈8 reads per frame instead of a rect per page);
- no permanent `will-change: transform` on the three-chapter strip (a pinch's transform promotes it while it lasts).

Already right (checked): `decoding="async"` on every page, heights reserved from known sizes (`aspect-ratio`), the
scroll handler rAF-throttled with native momentum (no scroll hijacking), auto-scroll is time-based (no 60 Hz
assumption), Info.plist `CADisableMinimumFrameDurationOnPhone` = true, and the WKWebView
`_setPreferPageRenderingUpdatesNear60FPSEnabled:false` preference (MainViewController.swift, in builds since 408).
No 16 ms animation loops in the reader (crop.ts's 16 ms wait only spaces out page scans). Grayscale (off by default)
still uses a CSS filter on the strip.
