# UI speed: ui-baseline (2026-12-11 18:08 UTC)

Built UI + core, demo data only (tests/crawler seed), iPhone 16 (393×852 pt, safe 59/34), Playwright WebKit (desktop, unthrottled), headless. Network: synthetic, no latency (network speed is not measured here).
Perceived = first frame with real content after the input event; true = last DOM change/picture before 700 ms of quiet. First = first visit after a launch; warm = median of the revisits.

## Cold start (navigation start → section home)

| Section | Perceived | True | FCP | DOM interactive | Core calls | Bridge ms (sum) | Longest stall |
|---|---|---|---|---|---|---|---|
| novels | 92 ms | 123 ms | 93 ms | 42 ms | 14 | 403 ms | 75 ms |
| manhwa | 206 ms | 217 ms | 98 ms | 44 ms | 14 | 388 ms | 72 ms |
| anime | 196 ms | 196 ms | 104 ms | 50 ms | 14 | 414 ms | 79 ms |
| ero | 265 ms | 279 ms | 113 ms | 53 ms | 28 | 795 ms | 73 ms |
| settings | 106 ms | 130 ms | 106 ms | 48 ms | 14 | 411 ms | 92 ms |

Boot core calls (Web Novels): v2.storage, media.prefs, app.boot, ota.status, backup.v2Prefs, backup.v2Prefs, media.sources, updates.list, native.symbols, updates.list, media.syncAccountSaves, updates.list, native.symbols, app.log

## Section switch

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| novels → manhwa | 52 ms | 365 ms | 10 ms | 40 ms | 0 | 62 ms |
| novels → anime | 41 ms | 41 ms | 9 ms | 27 ms | 0 | 48 ms |
| novels → ero | 93 ms | 217 ms | 11 ms | 117 ms | 14 | 66 ms |
| novels → settings | 28 ms | 55 ms | 9 ms | 28 ms | 0 | 62 ms |
| settings → novels | 12 ms | 41 ms | 10 ms | 42 ms | 1 | 47 ms |

## Inner tab

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| novels: tab-library → tab-browse | 21 ms | 43 ms | 10 ms | 40 ms | 0 | 47 ms |
| novels: tab-browse → tab-downloads | 11 ms | 43 ms | 11 ms | 42 ms | 2 | 48 ms |
| novels: tab-downloads → tab-history | 21 ms | 57 ms | 11 ms | 42 ms | 2 | 48 ms |
| novels: tab-history → tab-more | 20 ms | 42 ms | 11 ms | 41 ms | 1 | 48 ms |
| novels: tab-more → tab-library | 11 ms | 41 ms | 11 ms | 41 ms | 2 | 47 ms |
| manhwa: manga-tab-library → manga-tab-browse | 208 ms | 213 ms | 31 ms | 70 ms | 0 | 108 ms |
| manhwa: manga-tab-browse → manga-tab-downloads | 33 ms | 72 ms | 19 ms | 42 ms | 0 | 69 ms |
| manhwa: manga-tab-downloads → manga-tab-history | 46 ms | 59 ms | 11 ms | 41 ms | 0 | 48 ms |
| manhwa: manga-tab-history → manga-tab-more | 13 ms | 41 ms | 9 ms | 27 ms | 0 | 48 ms |
| manhwa: manga-tab-more → manga-tab-library | 10 ms | 40 ms | 10 ms | 40 ms | 0 | 48 ms |
| anime: anime-tab-library → anime-tab-browse | 163 ms | 183 ms | 17 ms | 45 ms | 0 | 89 ms |
| anime: anime-tab-browse → anime-tab-downloads | 14 ms | 42 ms | 14 ms | 39 ms | 0 | 48 ms |
| anime: anime-tab-downloads → anime-tab-history | 42 ms | 42 ms | 10 ms | 41 ms | 0 | 47 ms |
| anime: anime-tab-history → anime-tab-more | 10 ms | 40 ms | 9 ms | 39 ms | 0 | 47 ms |
| anime: anime-tab-more → anime-tab-library | 10 ms | 41 ms | 8 ms | 39 ms | 0 | 47 ms |
| ero: ero-tab-watch → ero-tab-saved | 118 ms | 119 ms | 9 ms | 41 ms | 4 | 108 ms |
| ero: ero-tab-saved → ero-tab-downloads | 87 ms | 87 ms | 9 ms | 41 ms | 1 | 94 ms |
| ero: ero-tab-downloads → ero-tab-recent | 90 ms | 90 ms | 10 ms | 29 ms | 1 | 77 ms |
| ero: ero-tab-recent → ero-tab-home | 10 ms | 117 ms | 11 ms | 118 ms | 0 | 47 ms |
| ero: ero-tab-home → ero-tab-watch | 10 ms | 212 ms | 11 ms | 213 ms | 13 | 47 ms |

## Screen open

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Web Novels: Library tile → series page (chapter list) | 287 ms | 289 ms | 271 ms | 273 ms | 3 | 63 ms |
| Web Novels: series page → reader (chapter text) | 95 ms | 673 ms | 89 ms | 640 ms | 6 | 61 ms |
| Web Novels: reader → next chapter (button) ⚠ content never showed | – | – | 14 ms | 570 ms | 3 | 51 ms |
| Web Novels: Browse › source page (grid) | 71 ms | 80 ms | 23 ms | 27 ms | 2 | 49 ms |
| Web Novels: Browse › Search All (screen) | 12 ms | 12 ms | 13 ms | 13 ms | 0 | 48 ms |
| Web Novels: Browse › Genres | 10 ms | 40 ms | 9 ms | 33 ms | 1 | 48 ms |
| Manhwa: Library tile → series page | 289 ms | 292 ms | 287 ms | 290 ms | 0 | 143 ms |
| Manhwa: series → reader (first page image) | 79 ms | 91 ms | 88 ms | 88 ms | 1 | 52 ms |
| Anime: Browse tile → series page | 105 ms | 105 ms | 90 ms | 90 ms | 0 | 63 ms |
| ERO: Home › source page (grid) ⚠ content never showed | – | – | – | – | 7 | 109 ms |
| ERO: source page › post page | 2 ms | 137 ms | 126 ms | 145 ms | 2 | 55 ms |
| ERO: Home › Play (swipe feed first frame) | 215 ms | 215 ms | 210 ms | 210 ms | 13 | 53 ms |
| ERO: Home › Search All | 149 ms | 149 ms | 134 ms | 134 ms | 0 | 47 ms |
| ERO: Home › Following (all) | 146 ms | 146 ms | 134 ms | 134 ms | 4 | 47 ms |

## Back navigation

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Web Novels: series page → back to Library | 255 ms | 255 ms | 48 ms | 48 ms | 1 | 64 ms |
| Manhwa: series page → back to Library | 74 ms | 74 ms | 66 ms | 66 ms | 0 | 94 ms |

## Settings page

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Settings › settings-novels | 13 ms | 13 ms | 13 ms | 13 ms | 0 | 48 ms |
| Settings › settings-manhwa | 23 ms | 30 ms | 17 ms | 29 ms | 1 | 48 ms |
| Settings › settings-anime | 58 ms | 76 ms | 57 ms | 76 ms | 1 | 47 ms |
| Settings › settings-ero | 12 ms | 30 ms | 11 ms | 28 ms | 1 | 47 ms |
| Settings › more-general | 13 ms | 13 ms | 12 ms | 12 ms | 0 | 47 ms |
| Settings › more-appearance | 13 ms | 13 ms | 12 ms | 12 ms | 0 | 47 ms |
| Settings › more-storage | 57 ms | 75 ms | 57 ms | 74 ms | 1 | 48 ms |
| Settings › more-backup | 13 ms | 16 ms | 15 ms | 15 ms | 1 | 47 ms |

## Input → visual feedback (press state)

| Target | Median | Runs |
|---|---|---|
| Library tile | 1 ms | 14, 1, 1 |
| Manhwa library tile | 2 ms | 2, 13, 2 |
| ERO source card | – |  |

## Scroll frame times (1.5 s programmatic scroll, 24 px/frame)

| List | Frames | p50 | p95 | Max | > 16.7 ms | > 8.3 ms |
|---|---|---|---|---|---|---|
| Web Novels series chapter list (1842 px) | 7 | 233 | 277 | 277 | 7 | 7 |
| Web Novels reader (10449 px) | 24 | 62 | 64 | 78 | 24 | 24 |
| ERO source grid (4538 px) | 19 | 78 | 89 | 89 | 19 | 19 |
| ERO Home (1931 px) | 14 | 108 | 124 | 124 | 14 | 14 |
| Manhwa Browse (3149 px) | 29 | 46 | 76 | 92 | 29 | 29 |

## Script compile (WebKit, compile only)

| Script | KB | Compile |
|---|---|---|
| index.html (inline script) | 978.7 | 16 ms |
| ui-anime-demo.js | 64.3 | 1 ms |
| ui-anime-migrate.js | 19.8 | 1 ms |
| ui-anime-more.js | 30.8 | 1 ms |
| ui-anime.js | 179.9 | 3 ms |
| ui-ero-home.js | 43.3 | 1 ms |
| ui-manga-browse.js | 62 | 1 ms |
| ui-manga-demo.js | 37.6 | 1 ms |
| ui-manga-migrate.js | 20.3 | 1 ms |
| ui-manga-more.js | 39 | 1 ms |
| ui-manga.js | 155.2 | 3 ms |

## Core boot (no JIT vs JIT)

```json
{
  "jitless": {
    "jitless": true,
    "coreJsKB": 648.2,
    "evaluateMs": 20,
    "appBootFirstMs": 6.4,
    "appBootWarmMs": 0.5,
    "appBootBytes": 13081,
    "bootCallsMs": 23.8,
    "calls": [
      {
        "method": "v2.storage",
        "ms": 9.6,
        "bytes": 58
      },
      {
        "method": "media.prefs",
        "ms": 0.3,
        "bytes": 134
      },
      {
        "method": "app.boot",
        "ms": 6.4,
        "bytes": 6080
      },
      {
        "method": "ota.status",
        "ms": 0.1,
        "bytes": 213
      },
      {
        "method": "backup.v2Prefs",
        "ms": 0.2,
        "bytes": 53
      },
      {
        "method": "backup.v2Prefs",
        "ms": 1.4,
        "bytes": 53
      },
      {
        "method": "media.sources",
        "ms": 1.3,
        "bytes": 883
      },
      {
        "method": "updates.list",
        "ms": 2.1,
        "bytes": 2127
      },
      {
        "method": "native.symbols",
        "ms": 0.6,
        "bytes": 5540
      },
      {
        "method": "updates.list",
        "ms": 0.4,
        "bytes": 2128
      },
      {
        "method": "media.syncAccountSaves",
        "ms": 0.7,
        "bytes": 53
      },
      {
        "method": "updates.list",
        "ms": 0.3,
        "bytes": 2128
      },
      {
        "method": "native.symbols",
        "ms": 0.1,
        "bytes": 2466
      },
      {
        "method": "app.log",
        "ms": 0.3,
        "bytes": 46
      }
    ]
  },
  "jit": {
    "jitless": false,
    "coreJsKB": 648.2,
    "evaluateMs": 19.1,
    "appBootFirstMs": 6.6,
    "appBootWarmMs": 0.4,
    "appBootBytes": 13081,
    "bootCallsMs": 23.1,
    "calls": [
      {
        "method": "v2.storage",
        "ms": 9.3,
        "bytes": 58
      },
      {
        "method": "media.prefs",
        "ms": 0.2,
        "bytes": 134
      },
      {
        "method": "app.boot",
        "ms": 6.6,
        "bytes": 6080
      },
      {
        "method": "ota.status",
        "ms": 0.1,
        "bytes": 213
      },
      {
        "method": "backup.v2Prefs",
        "ms": 0.2,
        "bytes": 53
      },
      {
        "method": "backup.v2Prefs",
        "ms": 1.1,
        "bytes": 53
      },
      {
        "method": "media.sources",
        "ms": 1.2,
        "bytes": 883
      },
      {
        "method": "updates.list",
        "ms": 2.1,
        "bytes": 2127
      },
      {
        "method": "native.symbols",
        "ms": 0.6,
        "bytes": 5540
      },
      {
        "method": "updates.list",
        "ms": 0.3,
        "bytes": 2128
      },
      {
        "method": "media.syncAccountSaves",
        "ms": 0.7,
        "bytes": 53
      },
      {
        "method": "updates.list",
        "ms": 0.3,
        "bytes": 2128
      },
      {
        "method": "native.symbols",
        "ms": 0.1,
        "bytes": 2466
      },
      {
        "method": "app.log",
        "ms": 0.3,
        "bytes": 46
      }
    ]
  }
}
```
