# UI speed: ui-now (2026-12-11 18:17 UTC)

Built UI + core, demo data only (tests/crawler seed), iPhone 16 (393×852 pt, safe 59/34), Playwright WebKit (desktop, unthrottled), headless. Network: synthetic, no latency (network speed is not measured here). CSS blur: on (software-painted blur on this PC).
Perceived = first frame with real content after the input event; true = last DOM change/picture before 700 ms of quiet. First = first visit after a launch; warm = median of the revisits.

## Cold start (navigation start → section home)

| Section | Perceived | True | FCP | DOM interactive | Core calls | Bridge ms (sum) | Longest stall |
|---|---|---|---|---|---|---|---|
| novels | 91 ms | 117 ms | 92 ms | 42 ms | 14 | 376 ms | 68 ms |
| manhwa | 175 ms | 183 ms | 108 ms | 43 ms | 14 | 369 ms | 73 ms |
| anime | 163 ms | 163 ms | 91 ms | 44 ms | 14 | 364 ms | 67 ms |
| ero | 221 ms | 223 ms | 113 ms | 44 ms | 28 | 1021 ms | 101 ms |
| settings | 90 ms | 126 ms | 91 ms | 41 ms | 14 | 399 ms | 73 ms |

Boot core calls (Web Novels): v2.storage, media.prefs, app.boot, ota.status, backup.v2Prefs, backup.v2Prefs, media.sources, updates.list, native.symbols, updates.list, media.syncAccountSaves, updates.list, native.symbols, app.log

## Section switch

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| novels → manhwa | 51 ms | 383 ms | 10 ms | 42 ms | 0 | 47 ms |
| novels → anime | 42 ms | 42 ms | 10 ms | 27 ms | 0 | 47 ms |
| novels → ero | 134 ms | 134 ms | 10 ms | 117 ms | 14 | 93 ms |
| novels → settings | 16 ms | 42 ms | 10 ms | 29 ms | 0 | 48 ms |
| settings → novels | 12 ms | 39 ms | 10 ms | 41 ms | 1 | 47 ms |

## Inner tab

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| novels: tab-library → tab-browse | 19 ms | 42 ms | 11 ms | 42 ms | 0 | 47 ms |
| novels: tab-browse → tab-downloads | 12 ms | 43 ms | 10 ms | 41 ms | 2 | 48 ms |
| novels: tab-downloads → tab-history | 42 ms | 43 ms | 11 ms | 41 ms | 2 | 47 ms |
| novels: tab-history → tab-more | 19 ms | 41 ms | 9 ms | 39 ms | 1 | 55 ms |
| novels: tab-more → tab-library | 11 ms | 40 ms | 10 ms | 41 ms | 2 | 47 ms |
| manhwa: manga-tab-library → manga-tab-browse | 241 ms | 241 ms | 31 ms | 70 ms | 0 | 173 ms |
| manhwa: manga-tab-browse → manga-tab-downloads | 23 ms | 56 ms | 21 ms | 42 ms | 0 | 59 ms |
| manhwa: manga-tab-downloads → manga-tab-history | 43 ms | 56 ms | 10 ms | 41 ms | 0 | 47 ms |
| manhwa: manga-tab-history → manga-tab-more | 12 ms | 41 ms | 11 ms | 42 ms | 0 | 47 ms |
| manhwa: manga-tab-more → manga-tab-library | 10 ms | 41 ms | 11 ms | 42 ms | 0 | 47 ms |
| anime: anime-tab-library → anime-tab-browse | 155 ms | 162 ms | 18 ms | 56 ms | 0 | 116 ms |
| anime: anime-tab-browse → anime-tab-downloads | 13 ms | 42 ms | 11 ms | 40 ms | 0 | 47 ms |
| anime: anime-tab-downloads → anime-tab-history | 42 ms | 42 ms | 10 ms | 40 ms | 0 | 48 ms |
| anime: anime-tab-history → anime-tab-more | 11 ms | 41 ms | 9 ms | 39 ms | 0 | 47 ms |
| anime: anime-tab-more → anime-tab-library | 11 ms | 43 ms | 10 ms | 41 ms | 0 | 48 ms |
| ero: ero-tab-watch → ero-tab-saved | 104 ms | 105 ms | 10 ms | 40 ms | 4 | 107 ms |
| ero: ero-tab-saved → ero-tab-downloads | 73 ms | 74 ms | 11 ms | 40 ms | 1 | 79 ms |
| ero: ero-tab-downloads → ero-tab-recent | 53 ms | 88 ms | 10 ms | 41 ms | 1 | 90 ms |
| ero: ero-tab-recent → ero-tab-home | 11 ms | 117 ms | 10 ms | 117 ms | 0 | 47 ms |
| ero: ero-tab-home → ero-tab-watch | 12 ms | 664 ms | 10 ms | 666 ms | 19 | 48 ms |

## Screen open

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Web Novels: Library tile → series page (chapter list) | 288 ms | 290 ms | 274 ms | 276 ms | 3 | 63 ms |
| Web Novels: series page → reader (chapter text) | 85 ms | 643 ms | 72 ms | 632 ms | 5 | 58 ms |
| Web Novels: reader → next chapter (button) ⚠ content never showed | – | – | 12 ms | 570 ms | 3 | 48 ms |
| Web Novels: Browse › source page (grid) | 72 ms | 80 ms | 17 ms | 21 ms | 2 | 47 ms |
| Web Novels: Browse › Search All (screen) | 13 ms | 13 ms | 14 ms | 14 ms | 0 | 47 ms |
| Web Novels: Browse › Genres | 10 ms | 38 ms | 10 ms | 33 ms | 1 | 48 ms |
| Manhwa: Library tile → series page | 273 ms | 276 ms | 288 ms | 291 ms | 0 | 126 ms |
| Manhwa: series → reader (first page image) | 86 ms | 86 ms | 75 ms | 84 ms | 1 | 47 ms |
| Anime: Browse tile → series page | 105 ms | 105 ms | 116 ms | 116 ms | 0 | 58 ms |
| ERO: Home › source page (grid) ⚠ content never showed | – | – | – | – | 7 | 137 ms |
| ERO: source page › post page | 2 ms | 138 ms | 126 ms | 145 ms | 2 | 50 ms |
| ERO: Home › Play (swipe feed first frame) | 273 ms | 618 ms | 214 ms | 613 ms | 19 | 62 ms |
| ERO: Home › Search All | 148 ms | 148 ms | 132 ms | 132 ms | 0 | 48 ms |
| ERO: Home › Following (all) | 150 ms | 150 ms | 149 ms | 149 ms | 4 | 47 ms |

## Back navigation

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Web Novels: series page → back to Library | 61 ms | 61 ms | 253 ms | 253 ms | 1 | 79 ms |
| Manhwa: series page → back to Library | 66 ms | 66 ms | 71 ms | 71 ms | 0 | 78 ms |

## Settings page

| Scenario | First perceived | First true | Warm perceived | Warm true | Core calls (first) | Longest stall (first) |
|---|---|---|---|---|---|---|
| Settings › settings-novels | 13 ms | 13 ms | 13 ms | 13 ms | 0 | 47 ms |
| Settings › settings-manhwa | 27 ms | 44 ms | 18 ms | 28 ms | 1 | 62 ms |
| Settings › settings-anime | 57 ms | 77 ms | 57 ms | 76 ms | 1 | 47 ms |
| Settings › settings-ero | 15 ms | 30 ms | 12 ms | 30 ms | 1 | 47 ms |
| Settings › more-general | 13 ms | 13 ms | 12 ms | 12 ms | 0 | 47 ms |
| Settings › more-appearance | 13 ms | 13 ms | 12 ms | 12 ms | 0 | 47 ms |
| Settings › more-storage | 56 ms | 74 ms | 58 ms | 75 ms | 1 | 47 ms |
| Settings › more-backup | 13 ms | 16 ms | 13 ms | 15 ms | 1 | 48 ms |

## Input → visual feedback (press state)

| Target | Median | Runs |
|---|---|---|
| Library tile | 13 ms | 14, 1, 13 |
| Manhwa library tile | 13 ms | 1, 14, 13 |
| ERO source card | – |  |

## Scroll frame times (1.5 s programmatic scroll, 24 px/frame)

| List | Frames | p50 | p95 | Max | > 16.7 ms | > 8.3 ms |
|---|---|---|---|---|---|---|
| Web Novels series chapter list (1842 px) | 7 | 232 | 248 | 248 | 7 | 7 |
| Web Novels reader (10449 px) | 24 | 62 | 63 | 76 | 24 | 24 |
| ERO source grid (4538 px) | 18 | 91 | 94 | 94 | 18 | 18 |
| ERO Home (1931 px) | 14 | 108 | 109 | 109 | 14 | 14 |
| Manhwa Browse (3149 px) | 32 | 46 | 63 | 63 | 32 | 32 |

## Script compile (WebKit, compile only)

| Script | KB | Compile |
|---|---|---|
| index.html (inline script) | 930.2 | 15 ms |
| ui-anime-demo.js | 65.3 | 1 ms |
| ui-anime-migrate.js | 19.8 | 0 ms |
| ui-anime-more.js | 30.8 | 1 ms |
| ui-anime.js | 179.9 | 3 ms |
| ui-ero-home.js | 43.3 | 0 ms |
| ui-manga-browse.js | 62 | 1 ms |
| ui-manga-demo.js | 37.6 | 1 ms |
| ui-manga-migrate.js | 20.3 | 0 ms |
| ui-manga-more.js | 39 | 0 ms |
| ui-manga.js | 157.7 | 3 ms |
| ui-voice-lab.js | 58.3 | 0 ms |

## Core boot (no JIT vs JIT)

```json
{
  "jitless": {
    "jitless": true,
    "coreJsKB": 652.4,
    "evaluateMs": 20.6,
    "appBootFirstMs": 6.6,
    "appBootWarmMs": 0.4,
    "appBootBytes": 13081,
    "bootCallsMs": 27.1,
    "calls": [
      {
        "method": "v2.storage",
        "ms": 13.4,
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
        "ms": 1,
        "bytes": 53
      },
      {
        "method": "media.sources",
        "ms": 1.2,
        "bytes": 883
      },
      {
        "method": "updates.list",
        "ms": 2.2,
        "bytes": 2127
      },
      {
        "method": "native.symbols",
        "ms": 0.5,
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
  },
  "jit": {
    "jitless": false,
    "coreJsKB": 652.4,
    "evaluateMs": 19.7,
    "appBootFirstMs": 6.5,
    "appBootWarmMs": 0.5,
    "appBootBytes": 13081,
    "bootCallsMs": 27.1,
    "calls": [
      {
        "method": "v2.storage",
        "ms": 9.5,
        "bytes": 58
      },
      {
        "method": "media.prefs",
        "ms": 0.3,
        "bytes": 134
      },
      {
        "method": "app.boot",
        "ms": 6.5,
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
        "ms": 1.6,
        "bytes": 883
      },
      {
        "method": "updates.list",
        "ms": 4.8,
        "bytes": 2127
      },
      {
        "method": "native.symbols",
        "ms": 0.5,
        "bytes": 5540
      },
      {
        "method": "updates.list",
        "ms": 0.4,
        "bytes": 2128
      },
      {
        "method": "media.syncAccountSaves",
        "ms": 0.8,
        "bytes": 53
      },
      {
        "method": "updates.list",
        "ms": 0.4,
        "bytes": 2128
      },
      {
        "method": "native.symbols",
        "ms": 0.2,
        "bytes": 2466
      },
      {
        "method": "app.log",
        "ms": 0.4,
        "bytes": 46
      }
    ]
  }
}
```
