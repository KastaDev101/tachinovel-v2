# Downloads speed round (2026-12-12, on build 435)

Goal from Kasta: downloads 100x faster, or prove the floor. Result: every kind now finishes close to
its floor (1.01x-1.30x) on the test sites below. 100x is not possible without breaking a site's own limits. The floor is the
site's bandwidth per connection times the connections it allows, plus one latency per request. Before this round,
most kinds used 1 of the 6 connections a site allows.

Rerun: `npm run bench:downloads` (`--quick` for half sizes). Raw numbers: `downloads-bench.json` next to this file.

## What the test sites simulate (tools/dlbench/server.ts, 127.0.0.1 only, made-up files)

| Site | Per connection | Latency per request | Open at once (503 + Retry-After past it) | Faults |
|---|---|---|---|---|
| CDN | 4 MB/s | 150 ms | 6 | 1% 429 + Retry-After 1 s, 1% connections cut mid-file |
| Strict site | 3 MB/s | 300 ms | 2 (and the site declares 2 + 250 ms between requests) | 2% 429 |
| Old server | 4 MB/s | 150 ms | 6 | no byte ranges (always the whole file) |
| Novel sites (x3) | 1 MB/s | 250 ms | 3 | 1% 429 |

The server counts open connections at the moment it checks its limit. The "503s for the limit" column below is 0
in every run, so the client never went past a site's limit.

## Before / after (Measured on the PC bench; the Swift side is a model, see "How it was measured")

| Kind | Before | After | x faster | Floor | After vs floor | Max open (limit) | 503s for the limit |
|---|---|---|---|---|---|---|---|
| ERO video, one 64 MB MP4 | 16.24 s | 3.21 s | 5.1x | 2.97 s | 1.08x | 6 (6) | 0 |
| ERO video, 32 MB MP4, server without byte ranges | 8.22 s | 8.22 s | 1.0x | 8.15 s | 1.01x | 1 (6) | 0 |
| ERO photo set, 30 x 400 KB | 7.83 s | 1.32 s | 5.9x | 1.25 s | 1.06x | 6 (6) | 0 |
| ERO HLS stream, 90 pieces x 600 KB | 7.34 s | 5.08 s | 1.4x | 4.65 s | 1.09x | 6 (6) | 0 |
| ERO Download All, 6 photo posts x 15, one site | 8.21 s | 4.18 s | 2.0x | 3.75 s | 1.12x | 6 (6) | 0 |
| ERO post on the strict site: 24 MB video + 10 photos | 12.52 s | 7.32 s | 1.7x | 6.60 s | 1.11x | 2 (2) | 0 |
| Manhwa chapter, 50 pages x 350 KB (native) | 12.64 s | 2.23 s | 5.7x | 2.14 s | 1.04x | 6 (6) | 0 |
| Manhwa, 3 chapters at once x 50 pages | 13.42 s | 6.56 s | 2.0x | 5.94 s | 1.11x | 6 (6) | 0 |
| Manhwa pages through the core, 40 x 350 KB | 10.02 s | 2.78 s | 3.6x | 2.38 s | 1.17x | 4 (6) | 0 |
| Web Novels, 30 chapters of one novel | 8.70 s | 2.90 s | 3.0x | 2.80 s | 1.04x | 3 (3) | 0 |
| Web Novels, 30 chapters of 3 novels on 3 sites | 8.66 s | 1.45 s | 6.0x | 1.12 s | 1.30x | 3 (3) | 0 |

Web Novels while the owner reads the same site (he opens a chapter 1 s in and the next 2 s in; Measured):
- **His chapters:** 288 + 276 ms before, 442 + 290 ms after (280 ms on an idle site). Only the first open after a
  quiet spell waits for one running download to finish; from then on a slot stays free for him.
- **The downloads meanwhile:** 8.65 s -> 3.77 s.

Time to the first saved file, before -> after (Measured):
- Strict-site post: 8.35 s -> 0.68 s. Photos no longer wait behind the video.
- Photo sets and chapters: about 0.25 s both ways. The first file was never the slow part.

Floor reasons by row:
- **One big MP4:** 2 latencies (the 1 MB probe, then the chunks) + 64 MB / (6 x 4 MB/s).
- **Server without byte ranges:** one connection is all such a server gives a single file. That row is the floor
  already; the bench shows the client falls back to the whole file on its first request, with no wasted request.
- **Photos, pages, HLS:** ceil(files / 6) rounds of (latency + transfer). HLS adds one more round for the playlist.
- **Strict site:** 2 connections x 3 MB/s, and 13 requests at 300 ms each, 2 at a time.
- **Core page fill:** src/core/media/rate.ts (the network helper's code, not this lane's) starts a site at 4 at once
  and grows only after fast answers. The floor here uses 4.
- **Web Novels:** 3 requests per site at once (Kasta 2026-12-12: "allow 2-3 for novels"), each one latency + its
  page. The 3-site row is 1.30x off its floor from the order the 9 lanes take chapters in (no waits, no retries).

## What changed

1. **ERO + Manhwa native downloads (Swift, GalleryDownloader):**
   - **Before:** files of a post or chapter downloaded one at a time.
   - **Site budget:** every download now names its site (`site`) and the site's allowance (`connections`, `gapMs`).
     All running downloads of a site share it. GalleryDownloader.pumpSite counts open requests across them,
     request by request, gives the next request to the download with the fewest open, and keeps the site's gap
     between request starts.
   - **Big videos (MP4/M4V/MOV):** fetched as byte-range chunks. A 1 MB probe goes first; the rest is cut into whole
     rounds, so no connection sits idle at the end.
   - **Resume:** chunks are saved as hidden `.chunk` files. A cut-off download resumes from them.
   - **No byte ranges:** the probe's reply is the whole file.
   - **HLS:** a stream takes the site's free connections (at most 64 MB held in memory).
   - **Rules:** GalleryDownloadPlan.swift holds them, mirrored in src/core/download-plan.ts, pinned by
     tests/download-plan.test.ts, and run by swiftc on CI (ci/download-plan-check.sh).
2. **Site allowance (TS):** `media.downloadPace` sends min(6, the site's declared limit), lowered when rate.ts saw the
   site push back. Manhwa carries the same in its download plan (`manga.downloadPace`).
3. **Manhwa pages fetched by the core:** pages run in a pool of the site's connections, as background requests. The
   owner's own reading goes first (RateGroup.background); before, the core fetched one page at a time.
4. **Page queue:** measuring a saved video no longer holds the download lane (it runs after, then redraws).
5. **Web Novels** (build-time patches of v1, tools/v1-novel-download-pool.ts):
   - DownloadService runs 9 chapters at once; a free lane takes a chapter of the source with the fewest lanes on it.
   - v1's net (script/services/net.ts, lib/async.ts): background requests per site (downloads, read-ahead, update
     checks) go from 1 to 3, never past the site's 3 requests in all.
   - 2 while Kasta uses that site (an interactive request in the last 5 minutes): one slot always stays free, and
     his requests still go ahead of every waiting download.
   - 2 on a site that answered 429/503 in the last 10 minutes or answers slowly (over 4 s on average); 1 when that
     site is also the one he is using.
   - A Retry-After holds the site's background requests until it has passed (his own requests still go); v1's own
     per-request 429 retry is unchanged.
   - Proven by tests/novel-download-pool.test.ts, which bundles the real patched v1 code: 3 at once, 2 after a 429
     with the Retry-After held, his chapter ahead of the queue and the next one instant with downloads at 2, back
     to 3 after 5 minutes, 1 on a pushed-back site he is using.

## How it was measured

These paths run for real in the bench:
- the Manhwa core engine (MangaDownloads.fill through the real RateGroup);
- the Web Novels v1 DownloadService and v1 net (its per-site limits), bundled with and without the patches;
- the site allowance rules.

The Swift downloader can't run here (no Mac). tools/dlbench/client.ts is a model of it, built from the same rule code
(src/core/download-plan.ts, pinned to the Swift) and the same scheduling loop (pumpSite).

Labels for the Swift-side gains:
- **On the PC:** Measured against the model.
- **On the phone:** Likely. The phone must confirm:
  - each URLSession background task's own overhead;
  - chunked downloads while the app is suspended (pending chunks merge into one request when the app goes to the
    background);
  - Range support on the real CDNs;
  - HLS memory use with a bigger window.

"Before" is build 435's way:
- the native downloader: one file at a time; HLS 4 pieces at once;
- the page queue: up to 3 posts of a site at once;
- Manhwa core: one page at a time;
- novels: one chapter at a time, 1 background request per site.
