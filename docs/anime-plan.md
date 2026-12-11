# Anime section: plan

Status: plan only, 2026-12-10. Personal flavor only. Sites are called "anime site N"; the adapters and their recon
notes live in the private repo (`tachinovel-private/anime/`), never here.
Tags: **Measured** = checked today, **Likely** = strong evidence, not run, **Guess** = judgement.

## 0. The answer in five lines

1. **Anime site 1 works over plain HTTP with no DRM** (Measured). Catalogue, search, filters, series, episodes and
   sources all come from the site's server-rendered page data. Streams are HLS with no encryption key, and they need
   only a Referer/Origin header, which our native player already sends. The site's JSON API answers only a real
   browser; we don't need it and don't touch it.
2. **Every title carries AniList and MAL ids** (plus Kitsu, AniDB, TVDB, TMDB and more). Metadata, discovery and
   skip times key on AniList/MAL, the same ids the manhwa engine uses.
3. **The site gives most of the player's data:** sub, hard-sub and dub variants; 30+ subtitle languages;
   1080p/720p/480p/360p; intro/outro skip times; seek-thumbnail sprites; episode stills, titles, air dates and
   filler flags (Measured).
4. **A new private adapter format `tachinovel-anime/1`** runs in the same sandbox and rate limiter as the gallery and
   manga adapters. A working adapter for anime site 1 passed a live check (Measured).
5. **The biggest new work is the player:** a native "mini Crunchyroll" built on AVPlayerLayer with our own controls.
   Next is the downloader: these streams put audio in separate renditions, which today's HLS downloader refuses.

## 1. Sources: one contract, three kinds

Like `src/core/manga/contract.ts`, one `AnimeSource` contract fronts several kinds:
- `js`: the private adapters (`tachinovel-anime/1`; types in `tachinovel-private/anime/contract.d.ts`), loaded and
  paced like gallery adapters (`media/host.ts`, `media/rate.ts`);
- `local`: downloaded episodes;
- `pc`: the companion, later (enhanced files, and Kasta's own files if he wants).

The contract:
- `catalogue/search(cursor, filters)`, `home`, `schedule`, `recent`;
- `details` (AniList id, seasons, related, recommendations);
- `episodes` (number, title, still, air date, length, filler);
- `sources(key, ep)`: variants `{audio: sub|dub, subs: soft|hard|none, provider, servers[streams], subtitles,
  thumbnailsVtt, rewrite}` plus skip times;
- `findByIds` (AniList/MAL id → site key).

Error prefixes: `NEEDS_BROWSER`, `NOT_FOUND`, `REMOVED`. A taken-down title shows as removed and is never worked around.

**Facts the app must handle (Measured):**
- subtitle files named `.vtt` are often SRT inside, with ASS override tags (`{\an8}`, `<i>`): sniff, then convert;
- one provider needs playlist rewriting (segment host + query), done in the tnvid relay; such providers rank last;
- embed-only providers are dropped;
- segments use disguised `.jpg` names (the first device smoke must confirm AVPlayer plays them).

## 2. Section and tabs

The bar already exists (`src/ui/anime/section.tsx`, placeholders) and keeps the Manhwa layout:

| Tab | Content |
|---|---|
| **Library** | Watching / Plan to watch / Completed / On hold / Dropped as category tabs. Cover grid with an "Ep 5 · 12 left" badge and a progress line. Continue-watching row on top |
| **Updates** | New episodes for library series, grouped by day, with sub/dub tags. Fed by the site's weekly schedule page (one request covers the week) plus each series' next airing time |
| **Browse** | First pane **For You** (§4), then Browse (filters), Seasonal (this/next season), Schedule (week grid), Search |
| **History** | Recently watched episodes with stills, position and time; resume, remove, clear |
| **More** | Downloads, sources, anime settings (default audio, subtitle style, auto-skip, auto-next, quality on Wi-Fi/cellular), Insights (watch time) |

**Browse quality:** everything the manhwa/novel sections have, using the site's own filters (Measured):
- genre (multi), AniList tags, format (TV/short/movie/OVA/ONA/special), status, season, year range, score range,
  audio (dub available), country, source material, adult (only with the adult setting on);
- 13 sorts: popular, score, newest/oldest, A–Z, episodes, length, started, ended, updated;
- endless lists by cursor (24 per page) inside the rate limiter (2 at once, 350 ms apart);
- in-library markers;
- saved filter presets;
- global search across anime sources.

**Series page (Crunchyroll grade):**
- hero backdrop with the clear logo, the trailer as a sheet, score, studios, genres;
- a sticky Resume "S2 · E5" button;
- a season picker (the site's season chain);
- the episode list: 16:9 stills, a watched-progress bar, a filler tag, air dates, and a download state per row;
- related and recommendations rows;
- **no share button** (app-wide rule).

## 3. The player (native, "mini Crunchyroll")

`Native/Anime/AnimePlayerViewController.swift`: AVPlayerLayer, our own UIKit controls, `AVPictureInPictureController`
and `AVRoutePickerView`. It is a new player, separate from the gallery player. AVPlayerViewController can't host
skip buttons on iOS.

- **Subtitles:**
  - the relay (tnvid://) adds a `TYPE=SUBTITLES` rendition to the master playlist, which points at a WebVTT playlist
    it builds from the converted file. AVPlayer then draws the subtitles itself, so they work in PiP, AirPlay and
    full screen.
  - Style (size, font, colour, background, outline) through `AVTextStyleRule`. Controls: on/off, language, forced.
  - **ASS:** tier 1 converts override tags to WebVTT positions and styles, which covers everything anime site 1
    serves. Tier 2 is libass (ISC; fribidi is LGPL, fine for the sideloaded personal build) drawing an overlay in
    full screen, with tier 1 used in PiP/AirPlay. Tier 2 lands only once a source actually serves `.ass`.
- **Sub/dub:** starts on sub, then remembers the last choice per series. The switch keeps the position.
- **Quality:** Auto, or a cap (1080/720/480) through `preferredMaximumResolution`. Separate defaults on Wi-Fi and cellular.
- **Skip intro/outro:**
  - times come from the site (Measured, intro + outro). The fallback is the AniSkip API by MAL id + episode + length
    (Likely: public, no key; credit in About).
  - A "Skip Intro" pill appears for the length of the range. Auto-skip is a per-series option.
- **Auto next episode:** a card with a 5 s countdown at the outro start (or 20 s before the end); cancel stays on
  the credits. The next episode's sources (one page-data request) load at 80%.
- **Resume:** position saved every 5 s and on pause/background. An episode counts as watched at 90% or at the outro
  start. Progress bars appear on tiles everywhere.
- **Seek preview:** the site's thumbnail sprite VTT. Also double-tap ±10 s, speeds 0.5–2×, rotation lock, and a
  brightness/volume swipe.
- **Now Playing / lock screen:** `MPNowPlayingInfoCenter` (series art, episode title) and remote commands
  (play/pause, ±10 s, next). Audio keeps playing in the background.
- **PiP and AirPlay:** on (no DRM). Picture-in-Picture starts automatically when the app goes to the background.

## 4. Metadata and discovery (shared with manhwa)

- **Shared profile:** one taste profile and scorer in `src/core/discover/` (manhwa-plan §3), used by both sections.
  Manga and anime AniList tags share one vocabulary, so a finished manhwa feeds anime picks and the other way round.
  Owner taste:
  - boost: action fantasy (leveling, regression, system), academy, mature/ecchi (adults only, behind the adult
    setting), thriller/horror;
  - hard-exclude: villainess and pure romance (romance as a subplot passes).
- **Catalogue:** the [anime-offline-database](https://github.com/manami-project/anime-offline-database) weekly JSON
  (about 40k entries, cross-ids and tags, ODbL; Likely). It is trimmed on the weekly power + Wi-Fi task (or prebuilt
  by the companion).
- **Enrichment:** AniList GraphQL for the top candidates only: ranked tags, recommendations graph, relations, airing,
  studios. Limit 30/min, batched with `Page(media(id_in))`, cached for days.
- **For You rows:**
  - "Because you finished X";
  - "Top in regression/system";
  - "Hidden gems";
  - "Airing this season for you";
  - "Short binges" (12–13 episodes);
  - "Your manhwa got an anime" (manhwa library ∩ AniList adaptation relations).

  Each tile carries a reason chip. Long-press offers Not interested / Already seen.
- **Availability:** `findByIds` searches the site by title and confirms by AniList id, only for visible tiles, then
  caches the result.

## 5. Downloads

- **Reused:** the existing downloader (`GalleryHLS`/`GalleryDownloader`, one at a time, app storage only, excluded
  from backup).
- **What's new:**
  1. Separate audio renditions: fetch the video variant plus the chosen audio playlist (Japanese for sub, English for
     dub) and mux them into one MP4 (`GalleryTSDemux` + `GalleryMP4Mux` already exist). Today these streams are
     refused as unsupported (Measured in `GalleryHLS.pickVariant`).
  2. Subtitles saved as converted WebVTT files next to the MP4. The local player injects them the same way.
  3. Playlist rewrite support for the one provider that needs it.
  4. "Download next N / whole season / auto-download new episodes of Watching series", with a quality pick.
- **Encrypted streams:** the downloader keeps refusing them (the PROTECTED code). No source today has any keys.
- **Fallback if muxing two TS streams is too fragile:** `AVAssetDownloadURLSession` with media selections (Likely
  works with header-only HLS). Its catch: it stores `.movpkg`, which Enhance can't read.

## 6. Enhance and the PC companion

- **Phone (2026-12-10):** no offline re-encoding (the gallery Enhance feature was removed by owner decision). Live
  only: Smooth Motion (60 fps) in the anime player (iOS 26 low-latency frame interpolation, Picture menu; same
  setting as Settings › ERO; ios/App/App/Native/Shell/SuperRes.swift, FrameSmoother.swift, VideoOverlay.swift).
- **Phone playback toggle:** an optional "Sharpen lines" switch using Anime4K-style Metal shaders (MIT). It ships
  only if a device test shows no heat/battery problem over a 24-minute episode (Guess).
- **PC 4090:** the companion takes downloaded episodes and runs Real-ESRGAN anime-video or Real-CUGAN (ncnn-vulkan,
  BSD/MIT) to 1440p/4K, then sends them back over the existing USB/LAN path. It respects the "no GPU while gaming"
  rule (it runs only while the game is closed).
- **Sync:** `pc-sync.ts` gains an `anime` block: Watching series, next episodes to fetch and enhance, finished
  episodes to delete. Library, progress and history sync through the iCloud store like manhwa.

## 7. QA (demo mode only)

- **Fake anime site:** a demo adapter in the public repo (`tests/fixtures/anime-demo/`): made-up titles, the same
  page-data shapes (devalue + streamed chunks), cursor paging, filters, a takedown error case, NEEDS_BROWSER case.
- **Fake HLS:** generated with ffmpeg testsrc (a few seconds each): 1080/480 variants, 2 separate audio renditions,
  no keys, plus one keyed stream to prove PROTECTED. Also SRT-inside-`.vtt` subtitles with `{\an8}`, and skip times.
  Served by the local test server.
- **Checks:**
  - unit tests: devalue hydrate, entry/source mapping, SRT/ASS→WebVTT, skip/next logic, progress rules, taste scoring;
  - e2e plus `npm run sweep:anime` screenshots of every screen;
  - a simulator smoke of the player and downloader on the fake HLS in CI.
- **Real sites:** a few polite manual requests only (`tachinovel-private/anime/validate.mjs`, manifest text only),
  never automated.

## 8. Phases (focused weeks, Claude typing)

| Phase | Scope | Size |
|---|---|---|
| **A0** | `src/core/anime/{contract,service,store,host}.ts`, `anime.*` in core.ts, Browse/Search/Schedule/series page/Library/History UI, demo adapter + sweep | 2–3 |
| **A1** | Native player: relay subtitle injection + SRT/ASS→VTT, styles, sub/dub, quality, skip, auto-next, resume, seek sprites, PiP, Now Playing, AirPlay | 3–4 |
| **A2** | Updates + notifications, downloads (audio rendition mux, subtitles, rewrite, auto rules) | 2–3 |
| **A3** | Shared discovery (`src/core/discover/`, offline DB, AniList, For You) | 2 (after manhwa P2, or built first and shared) |
| **A4** | Enhance (phone + companion job), pc-sync anime block, optional libass tier 2, Anime4K toggle | 2 |

## 9. Risks

| Risk | Plan |
|---|---|
| The site extends its browser-only block to page data | The adapter throws NEEDS_BROWSER. The core then reads the same pages in the hidden WKWebView (a real browser, no challenge solving) and stops if a CAPTCHA appears |
| Rotating CDN hosts, disguised `.jpg` segments | Hosts come fresh with every sources call. Confirm segment playback in the first device smoke; if AVPlayer refuses them, the relay can pass bytes with a video content type |
| Providers or page shapes change | `validate.mjs` manual check; the adapter keeps fallbacks across providers and mirrors; contract tests run on the demo site |
| Separate audio + injected subtitle playlists in AVPlayer | Prototype first in A1 week 1 on the fake HLS in the simulator |
| Takedowns | Shown as removed; nothing re-routed |
| AniList 30/min limit | Batch, cache for days, enrich only top candidates |
| Heat/battery of live upscaling | Off by default, device test before shipping |
| Legal exposure | Personal flavor only; the adapter, site names and URLs stay in the private repo; no share buttons |
