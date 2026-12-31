/**
 * The v2 core: v1's script-side app (services + handlers, unchanged) on the native platform, plus a
 * direct request dispatcher (no long-poll: the native bridge allows concurrent calls) and a few v2-only
 * methods used by native code (narration, background refresh).
 *
 * Who calls the dispatcher:
 *  - the UI, through the Capacitor `Core` plugin (CorePlugin.swift → CoreHost.call);
 *  - native code directly (NarrationController asks for the next chapter's text while the screen is
 *    locked; the BGAppRefreshTask runs updates.backgroundCheck). The WebView is not involved, which is
 *    why the core lives in a native-owned JSContext instead of the WebView (docs/architecture.md).
 */
import { type App, createApp } from '@v1/script/app.ts';
import { challengeProvider } from '@v1/plugin-host/cloudflare.ts';
import { IPHONE_SAFARI_UA, toNetworkError } from '@v1/plugin-host/net.ts';
import { errorMessage, toBridgeError } from '@v1/script/lib/errors.ts';
import { novelKeyString, type ChapterMeta } from '@v1/shared/contracts/domain.ts';
import type { MethodHandlers, RequestEnvelope, ResponseEnvelope } from '@v1/shared/contracts/protocol.ts';
import { reportAutoDownloads } from './auto-audio.ts';
import { deepLinkProblem } from './deep-link.ts';
import { lanSourceLabel, lanSourceProblem, readPackedPrivateId } from './ota/lan.ts';
import { createDownloadActivity, type DownloadKind, isDownloadKind, watchNovelDownloads } from './download-activity.ts';
import { createAnimeTransfers, createTransfers } from './downloads/transfers.ts';
import { createForegroundGuard } from './downloads/foreground.ts';
import { createCoreRunners, type CoreRunners } from './downloads/core-runners.ts';
import { clearReports, type DiagnosticSummary, exportReports, listReports, recordPayload, unsentReports } from './diagnostics/metrickit.ts';
import { voiceEndEntry, type VoiceEndLevel } from './diagnostics/voice-end.ts';
import type { NativeHost, NativeHttpResponse } from './native-api.ts';
import { htmlToBlocks, validateLexicon, type Lexicon } from '@v1tts/frontend.ts';
import { emptyLexiconStore, lexiconsFor, paragraphMapper, speechScript, type LexiconStore, type SpeechScript } from './narration/speech-script.ts';
import { htmlEmphasis, narrationScript, type NarrationParagraph } from './narration/text.ts';
import { pcImport, validatePcDrop, type PcImportResult } from './narration/pc-voice.ts';
import { pcSyncState, type PcSyncState } from './pc-sync.ts';
import { type BrowserRenderResult, call as nativeCall, createNativePlatform, type NativePlatform } from './platform.ts';
import { createGatedLoader, jsPluginsAllowed } from './sources/gate.ts';
import { createLanPoller } from './ota/lan-poller.ts';
import { type ApplyResult, type CheckResult, Ota } from './ota/ota.ts';
import type { LikeEntry } from './media/taste.ts';
import type { GroupKind, MediaFilters, MediaGroupRef, MediaPage, MediaPost, MediaPostDetail, MediaStream, PostFilter } from './media/contract.ts';
import type { HomeKinds } from './media/home.ts';
import type { MangaDownloadSettings, MangaMethods } from './manga/contract.ts';
import { MangaService, mangaWireError } from './manga/service.ts';
import type { MangaDownloads } from './manga/downloads.ts';
import { cleanSettings } from './manga/download-settings.ts';
import { galleryFolder, storeSlot } from './manga/download-folder.ts';
import { fps60Folder, NEEDS_BUILD, type Fps60Status } from './media/fps60.ts';
import { bytesToBase64 } from './manga/aidoku/package.ts';
import { base64ToBytes as b64Bytes, type RenderOptions, utf8Decode, utf8Encode } from './media/host.ts';
import { wasmProbeReport } from './manga/wasm-probe.ts';
import type { MangaHostLib } from './lazy/manga-host.ts';
import type { AnimeMethods } from './anime/contract.ts';
import type { AnimeService } from './anime/service.ts';
import type { AnimeHostLib } from './lazy/anime-host.ts';
import type { VaultHostLib } from './lazy/vault-host.ts';
import { createVaultShim, type VaultShim } from './vault/shim.ts';
import { createSigningCalls } from './signing.ts';
import { animeWireError } from './anime/wire.ts';
import { readExtras, restoredList, withExtras, type BackupExtras } from './backup-extras.ts';
import { ALL_BACKUP_UI_KEYS } from './backup/ui-keys.ts';
import { SourceSwitches } from './source-switches.ts';
import { HealStore, seriesGoneError } from './heal/store.ts';
import { TrialVerdicts, type TrialVerdict } from './trial-verdicts.ts';
import { BrowseTabs, type BrowseTab, type TabOverrides } from './browse-tabs.ts';
import { type FollowEntry, type GenresResult, type HistoryEntry, type MediaHostLib, type MediaListPage, type ListPage, type MixPage, type MixPart, type MediaPrefs, type SavedEntry, type HiddenEntry, type DownloadEntry, type EnhanceCleanup, MediaService, type MediaSourceInfo, type HomeFeedPage, type HomeFollow, type HomeWatch } from './media/service.ts';
import { createRenderQueue } from './render-queue.ts';
import { HttpCache } from './net/http-cache.ts';
import { StoredRateMemory } from './net/rate-memory.ts';
import { ResultCache } from './net/result-cache.ts';
import { Prefetcher } from './net/prefetch.ts';
import { ChallengeGate, RateGroup } from './media/rate.ts';
import { META_RATE, MetaService } from './meta/service.ts';
import type { RoundRobinResult } from './updates/round-robin.ts';
import {
  afterNovelRun,
  afterRun,
  dueReason,
  isSettingsSection,
  isUpdateSection,
  refreshHours,
  SectionUpdateStore,
  type SectionUpdateSettings,
  type SettingsSection,
  UPDATE_SECTIONS,
  updateNotice,
  type UpdateSection,
  type UpdateSkipRules,
} from './updates/section-updates.ts';

/** v2-only methods (not in v1's BridgeMethods). Same envelope format. */
export interface V2Methods extends MangaMethods, AnimeMethods {
  'v2.info': { args: void; result: V2Info };
  /**
   * Narration script for a chapter (fetched/cached like chapter.get). `script` is the sentence script for
   * the speech engine (v1 narration front-end + the novel's pronunciation lexicon); `paragraphs` is the
   * older paragraph/sentence form, kept for callers that don't know `script`.
   */
  'narration.chapterText': {
    args: { pluginId: string; novelPath: string; chapterPath: string };
    result: { chapterPath: string; title: string; paragraphs: NarrationParagraph[]; script: SpeechScript; next?: ChapterMeta; prev?: ChapterMeta };
  };
  /** Pronunciation lexicons (Settings › Voices › Pronunciations): the global one, and a novel's own. */
  'narration.lexicon.get': { args: { novelKey?: string }; result: { global: Lexicon; novel: Lexicon | null } };
  /** Replace the global lexicon (no novelKey) or a novel's. Validated like the PC narrator's lexicons. */
  'narration.lexicon.set': { args: { novelKey?: string; lexicon: Lexicon }; result: { entries: number } };
  /**
   * Where narration should resume for a novel (CarPlay "Continue listening", lock-screen resume): the
   * last chapter read and its saved paragraph; if that chapter was finished, the start of the next one.
   * null when the novel has no reading progress.
   */
  'narration.resumePoint': {
    args: { pluginId: string; novelPath: string };
    result: { chapterPath: string; chapterName?: string; paragraph: number } | null;
  };
  /**
   * PC voice (PCVoiceSync.swift): check a descriptor the PC dropped into the inbox and make its timestamp manifest,
   * timed onto the chapter's own sentence script when its text can be had (narration/pc-voice.ts).
   */
  'narration.pcImport': { args: { descriptor: unknown }; result: PcImportResult };
  /** PC sync: reading positions and the next chapters per recently read library novel (pc-sync.ts). */
  'pcsync.state': { args: void; result: PcSyncState };
  /**
   * BGAppRefreshTask: check library updates within the time budget, then flush. Web Novels, Manhwa and Anime each
   * when on and due (src/core/updates/section-updates.ts; `network` from native for their Wi-Fi-only setting).
   * `notices`: one local notification per section that found something (its running total since Updates was opened).
   * `refreshHours`: when to ask iOS for the next run (updates.refreshPlan).
   */
  'updates.backgroundCheck': {
    args: { budgetMs?: number; network?: string };
    result: { newChapters: number; checked: boolean; notices?: { section: UpdateSection; title: string; body: string }[]; refreshHours: number };
  };
  /** When BackgroundRefresh.swift asks iOS for the next background run: the soonest a section that is on is due (refreshHours). */
  'updates.refreshPlan': { args: void; result: { refreshHours: number } };
  /** Settings › Manhwa / Anime › Update Checks (personal flavor) and Settings › Library › Updates (Web Novels, both flavors). */
  'updates.sections.get': { args: { section: SettingsSection }; result: SectionUpdateSettings };
  'updates.sections.set': { args: { section: SettingsSection; settings: Partial<SectionUpdateSettings> }; result: SectionUpdateSettings };
  /** The section's new chapters / episodes were seen (Library's New Chapters, New Episodes): the notification total starts over. */
  'updates.sections.seen': { args: { section: UpdateSection }; result: void };
  /** App moved to background: flush debounced state now (native holds a background task assertion). */
  'app.background': { args: void; result: void };
  /**
   * A page-run download queue (ERO › Downloads) has work or none: the app keeps running with the screen off while any
   * queue does (src/core/download-activity.ts → __native.downloads.setActive, DownloadKeepAlive.swift).
   */
  'downloads.active': { args: { kind: DownloadKind; active: boolean }; result: void };
  /**
   * How much idle read-ahead the phone allows (src/ui/net-policy.ts: 'none' = Low Data / Low Power Mode or in the
   * background, 'light' = cellular, 'full' = Wi-Fi): the core reads the next list page ahead only on 'full'.
   */
  'net.policy': { args: { level: 'none' | 'light' | 'full' }; result: void };
  /** tachinovel://open?… deep link while running → v1's `app.deepLink` event (installed sources only). */
  'app.openLink': { args: { pluginId: string; novelPath: string; chapterPath?: string }; result: { delivered: boolean } };
  /** MetricKit payload JSON from MetricDiagnostics.swift: stored on the device and logged (diagnostics/metrickit.ts). */
  'diagnostics.metricPayload': { args: { json: string }; result: { added: number } };
  /** How the last run ended, in plain words (VoiceRun.swift, the voices' crash sentinels): one log line (diagnostics/voice-end.ts). */
  'diagnostics.voiceEnd': { args: { message: string; level?: VoiceEndLevel }; result: void };
  /** One line from the native players' live video effects (SuperRes.swift: smoothing on, or why it was skipped). */
  'diagnostics.videoEffects': { args: { message: string }; result: void };
  /** Stored crash/hang reports, newest first. */
  'diagnostics.reports': { args: void; result: DiagnosticSummary[] };
  /** Share every stored report as one JSON file through the share sheet (nothing is uploaded). */
  'diagnostics.shareReports': { args: void; result: { shared: number } };
  'diagnostics.clearReports': { args: void; result: { removed: number } };
  /** Where the synced store lives, for v2's wording (src/ui/native/v2-text.ts). */
  'v2.storage': { args: void; result: { kind: StorageKind } };
  /** Web updates (personal flavor; ota/ota.ts): what runs, what is staged for the next launch. */
  'ota.status': { args: void; result: ReturnType<Ota['status']> | null };
  /** Check now (force skips the 6-hour pacing); stages a newer signed bundle for the next launch. */
  'ota.check': { args: { force?: boolean } | undefined; result: CheckResult };
  /** Restart Now: the app closes itself (the next launch opens the staged update); false when native can't. */
  'ota.restart': { args: void; result: { quitting: boolean } };
  /**
   * tachinovel://update-source?url=… (SceneDelegate.swift): after the owner confirms, the PC's update manifest becomes
   * the private update source (ota/lan.ts; device-only, never in backups). Refused unless it is a home-network address.
   */
  'ota.setSource': { args: { url: string }; result: { on: boolean } };
  /** Private updates off (App Update › Turn Off Private Updates). */
  'ota.lan': { args: { on: false }; result: { on: boolean } };
  /** Update Now: switch to the staged update without a relaunch (WebBundle.swift), else it applies at the next launch. */
  'ota.apply': { args: void; result: ApplyResult };
  /** Browse › Galleries (personal flavor, media/service.ts): installed media sources. */
  'media.sources': { args: void; result: MediaSourceInfo[] };
  /** The packed source pictures by source id (data: URLs), asked once per page load (sources carry `bundledIcon`). */
  'media.icons': { args: void; result: { icons: Record<string, string> } };
  /** Add a media source from Files (or `code`); null when cancelled. */
  'media.add': { args: { code?: string } | undefined; result: MediaSourceInfo | null };
  'media.remove': { args: { sourceId: string }; result: { removed: boolean } };
  /**
   * Post lists. `lane`: a name for the list on screen (e.g. "<sourceId>:latest"); a newer call in the same lane, or
   * media.cancel, stops the older call's post-page lookups. `pending` (MediaListPage): posts whose check ran out of time.
   */
  'media.latest': { args: { sourceId: string; page?: number; filter?: PostFilter; filters?: MediaFilters; lane?: string }; result: MediaListPage };
  'media.feed': { args: { sourceId: string; feedId: string; page?: number; filter?: PostFilter; filters?: MediaFilters; lane?: string }; result: MediaListPage };
  'media.search': { args: { sourceId: string; query: string; page?: number; filters?: MediaFilters; lane?: string }; result: MediaListPage };
  /** One page of a feed over several sources (Watch, Cosplay, a genre everywhere): interleaved, each post once by source + id. */
  'media.mix': { args: { parts: MixPart[]; page?: number; videoOnly?: boolean; lane?: string; skip?: string[] }; result: MixPage };
  /**
   * The one entry for a filtered or sorted post list (one stable order across pages; see MediaService.list).
   * `list`: latest | search | group | feed | mix (with `parts`). Page by offset/limit (limit ≤ 200, default 60).
   * `waitMs` (default 15 s) caps how long a call waits for the gather; `refresh` drops the kept buffer.
   */
  'media.list': {
    args: {
      list: 'latest' | 'search' | 'group' | 'feed' | 'mix';
      sourceId?: string;
      parts?: MixPart[];
      query?: string;
      group?: { kind: 'person' | 'series' | 'genre'; id: string; name?: string };
      feedId?: string;
      filter?: PostFilter;
      filters?: MediaFilters;
      lane?: string;
      offset?: number;
      limit?: number;
      waitMs?: number;
      refresh?: boolean;
    };
    result: ListPage;
  };
  /** Same as media.list (the first name it had). */
  'media.sorted': { args: V2Methods['media.list']['args']; result: ListPage };
  /** Read another budget (25 pages / 1,000 posts / 20 s) of the lane's list and re-sort; answers like media.list. */
  'media.more': { args: { lane: string; offset?: number; limit?: number; waitMs?: number }; result: ListPage };
  'media.sortedMore': { args: V2Methods['media.more']['args']; result: ListPage };
  /** Stop a lane's post-page lookups and its media.list gather (the UI left the list). */
  'media.cancel': { args: { lane: string }; result: { cancelled: boolean } };
  /** Photo counts of video posts (a page's `pending` posts under "Both"), at most 12 a call. */
  'media.photoCounts': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  /** Write batched state now (positions, learned lengths, covers), e.g. when the player closes. */
  'media.flush': { args: void; result: void };
  'media.groups': { args: { sourceId: string; kind: GroupKind; page?: number; query?: string }; result: MediaPage<MediaGroupRef & { count?: number; cover?: string }> };
  'media.groupPosts': { args: { sourceId: string; group: MediaGroupRef; page?: number; filter?: PostFilter; filters?: MediaFilters; lane?: string }; result: MediaListPage };
  'media.signIn': { args: { sourceId: string }; result: { signedIn: boolean } };
  'media.genreMerge': { args: { from: string; into: string | null }; result: { ok: true } };
  'media.genreMerged': { args: { key: string }; result: string[] };
  'media.signOut': { args: { sourceId: string }; result: void };
  'media.groupCover': { args: { sourceId: string; group: MediaGroupRef }; result: { cover: string | null } };
  /** A post's photos and videos (also records it in history); `position` = saved video resume point. */
  'media.post': { args: { sourceId: string; postId: string; peek?: boolean }; result: MediaPostDetail & { position?: number; duration?: number; following: string[]; saved: boolean; liked: boolean } };
  /** My Saved list; with offset/limit one page of it (no args = all of it, as before). */
  'media.saved': { args: { offset?: number; limit?: number } | undefined; result: SavedEntry[] };
  /** Saved as "sourceId|postId" keys + count (no post data): ~8x smaller than media.saved. */
  'media.savedKeys': { args: void; result: { keys: string[]; count: number } };
  /** Which of these "sourceId|postId" keys are saved (tiles on screen, at most 2000). */
  'media.savedHas': { args: { keys: string[] }; result: string[] };
  'media.lengths': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  /** Video resolutions (shorter side) a list showed none for: the tile's "1080p" badge. */
  'media.heights': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  /**
   * What a video really is (media/truth.ts): the player's decoded size, the stream's best version or a saved file.
   * It replaces the site's claimed resolution on every tile; bitrate (bits/s) runs the "1440p in name only" check.
   */
  'media.measured': {
    args: {
      sourceId: string;
      postId: string;
      how: 'stream' | 'play' | 'file';
      width: number;
      height: number;
      index?: number;
      bitrate?: number;
      fps?: number;
      codecs?: string;
      /** A single file played in the page: its address (+ headers) and length, to read its size once for the bitrate. */
      probe?: { url: string; headers?: Record<string, string> };
      duration?: number;
    };
    result: { height: number; soft?: number; changed: boolean };
  };
  'media.downloads': { args: void; result: DownloadEntry[] };
  'media.downloadAdd': { args: { sourceId: string; post: MediaPost; id: string; files: { name: string; kind: 'photo' | 'video'; bytes: number }[] }; result: DownloadEntry };
  'media.downloadRemove': { args: { id: string }; result: { removed: boolean } };
  'media.downloadUpdate': {
    args: { id: string; name: string; bytes?: number; width?: number; height?: number; fps?: number; made60?: boolean };
    result: { updated: boolean; entry?: DownloadEntry };
  };
  /** Save Videos at 60 fps (media/fps60.ts): the line of 60 fps jobs (null: not loaded on this build). */
  'media.fps60Status': { args: void; result: Fps60Status | null };
  /** Upgrade to 60 fps: queues these downloaded videos (those under 50 fps). */
  'media.fps60Queue': { args: { items: { id: string; name: string }[] }; result: { queued: number; status: Fps60Status } };
  /** One time: drops what the removed offline Enhance feature left (queue, file marks, settings); downloads stay.
   *  REMOVE AFTER 2027-03-01 (added 2026-12-10) (see MediaService.clearEnhanceState). */
  'media.clearEnhanceState': { args: void; result: EnhanceCleanup };
  /** A source's download allowance: connections shared by its downloads, the gap between requests, a pushback wait. */
  'media.downloadPace': { args: { sourceId: string }; result: { connections: number; gapMs: number; waitMs?: number } };
  /** The source's declared request pacing (its adapter's `rate`), for the download queue's per-host lanes. */
  'media.sourceRate': { args: { sourceId: string }; result: { maxConcurrent?: number; minGapMs?: number } };
  /** count = Saved's size after it, key = the post's "sourceId|postId" (no need to re-read media.saved). */
  'media.save': { args: { sourceId: string; post: MediaPost; on: boolean }; result: { saved: boolean; count: number; key: string } };
  /** ERO › Likes (media/taste.ts): ♥ a post or take it off; `count` = likes afterwards, `key` = its postKey(). */
  'media.like': { args: { sourceId: string; post: MediaPost; on: boolean }; result: { liked: boolean; count: number; key: string } };
  /** Which of these postKey()s are liked (hearts on screen). */
  'media.likedHas': { args: { keys: string[] }; result: string[] };
  /** The Liked grid, newest first, paged (`total` = every like of an installed source). */
  'media.liked': { args: { offset?: number; limit?: number } | undefined; result: { items: LikeEntry[]; total: number } };
  /** A taste signal the UI sees: only `skip` (left the post within ~3 s in the Watch feed). */
  'media.tasteSignal': { args: { kind: 'skip'; sourceId: string; post: MediaPost }; result: { ok: true } };
  /** Settings › ERO › Your Taste: learned features grouped, removed ones, counts. */
  'media.taste': { args: void; result: Awaited<ReturnType<MediaService['tasteSummary']>> };
  /** Remove a learned feature (on) or put it back (off: the Undo). */
  'media.tasteMute': { args: { key: string; on: boolean }; result: { muted: boolean } };
  'media.tasteReset': { args: void; result: { removed: number } };
  /** ERO Home › For You: best matches among recently listed posts, with why (ready: 3+ likes). */
  'media.forYou': { args: { type?: string; limit?: number } | undefined; result: Awaited<ReturnType<MediaService['forYou']>> };
  /** The Watch feed's lean: an order over `items` (~75 % best matches, 25 % exploration; nothing dropped) + why per item. */
  'media.tasteLean': { args: { items: { sourceId: string; post: MediaPost }[] }; result: { ready: boolean; order: number[]; why: string[] } };
  'media.accountBookmark': { args: { sourceId: string; postId: string; on: boolean }; result: { saved: boolean } };
  'media.syncAccountSaves': { args: { force?: boolean }; result: { added: number } };
  'media.video': { args: { sourceId: string; ref: string; kept?: boolean }; result: MediaStream };
  /** A video position; written batched. quiet: true = no other screen changed (don't broadcast a state refresh). */
  'media.progress': { args: { sourceId: string; postId: string; position: number; duration?: number }; result: { quiet: true } };
  'media.history': { args: void; result: HistoryEntry[] };
  'media.history.clear': { args: { sourceId?: string; postId?: string } | undefined; result: { removed: number } };
  'media.follows': { args: void; result: FollowEntry[] };
  'media.verify': { args: { sourceId: string }; result: { passed: boolean } };
  /** Idle prefetch of the post pages of the tiles on screen (at most 4; net/prefetch.ts, lowest priority). */
  'media.prefetch': { args: { sourceId: string; scope?: string; kind: 'posts'; ids: string[] }; result: { queued: number } };
  'media.warmVideo': { args: { sourceId: string; postId: string; index?: number }; result: { warmed: boolean } };
  'media.image': { args: { sourceId: string; url: string }; result: { type: string; base64: string } };
  'media.prefs': { args: void; result: MediaPrefs };
  'media.hide': { args: { sourceId: string; group: MediaGroupRef; on: boolean }; result: HiddenEntry[] };
  'media.setPrefs': { args: Partial<MediaPrefs>; result: MediaPrefs };
  /** Settings › ERO › Home Feed: which kinds of a source's posts go into ERO › Home's merged grid (prefs home, by id; over the adapter's homeFeed). */
  'media.setHomeFeed': { args: { sourceId: string; videos?: boolean; photos?: boolean; on?: boolean }; result: { sourceId: string; homeFeed: HomeKinds } };
  'media.durations': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  /** compact: categories carry memberKeys only; since: the version held (unchanged → { unchanged: true }, empty lists). */
  'media.genres': { args: { refresh?: boolean; compact?: boolean; since?: string } | undefined; result: GenresResult };
  'media.follow': { args: { sourceId: string; group: MediaGroupRef; on: boolean }; result: { following: boolean } };
  /** ERO › Home (media/home.ts): Continue Watching + Following across every source, filtered by the type pill. */
  'media.home': { args: { type?: string; all?: boolean } | undefined; result: { watching: HomeWatch[]; following: HomeFollow[] } };
  /** ERO › Home: a source's newest posts behind the pill; page 1 carries its "new since the last visit" count. */
  'media.homeFeed': { args: { sourceId: string; type?: string; page?: number; lane?: string; refresh?: boolean; grid?: boolean; counts?: boolean }; result: HomeFeedPage };
  /** ERO › Home › Following: new posts of one followed group since it was last opened (null = no dates). */
  'media.followNew': { args: { sourceId: string; group: MediaGroupRef; type?: string }; result: { count: number | null; more: boolean; cover?: string } };
  /** A source (no group) or a followed group was opened: its posts stop counting as new on ERO Home. */
  'media.markSeen': { args: { sourceId: string; group?: MediaGroupRef }; result: { at: number | null } };
  /** Sources turned off in Settings › Manhwa (kept installed; Browse skips them). Synced, and in backups. */
  'manga.sources.disabled': { args: void; result: string[] };
  'manga.sources.setEnabled': { args: { sourceId: string; on: boolean }; result: string[] };
  /** The owner's Keep / Drop verdicts on candidate sources (id -> verdict). Synced; each change is a log line. */
  'manga.trial.verdicts': { args: void; result: Record<string, TrialVerdict> };
  /** Keep (turns the source on) / Drop (turns it off: Browse and search skip it) / null (undecided, switch unchanged). */
  'manga.trial.set': { args: { sourceId: string; verdict: TrialVerdict | null }; result: { verdicts: Record<string, TrialVerdict>; disabled: string[] } };
  /** Settings › Manhwa › Browse Tabs: the owner's changes to which sources feed which Browse tab (tab → source id → in/out). Synced, in backups. */
  'manga.browseTabs.get': { args: void; result: TabOverrides };
  /** One source in one tab (on: true / false = in / out, null = its default), or `reset` a whole tab to its defaults. */
  'manga.browseTabs.set': { args: { tab: BrowseTab; sourceId?: string; on?: boolean | null; reset?: boolean }; result: TabOverrides };
}

/** iCloud (entitled builds), the app's Documents folder (free sideload, shown in Files), or device-only. */
export type StorageKind = 'icloud' | 'documents' | 'device';

export interface V2Info {
  flavor: 'personal' | 'store';
  build: string;
  jsPlugins: boolean;
  ads: boolean;
  platform: string;
  launchReason: string;
}

export interface Core {
  readonly app: App;
  readonly platform: NativePlatform;
  /** Handle one RequestEnvelope JSON; always resolves with a ResponseEnvelope JSON. */
  handle(requestJson: string): Promise<string>;
}

type AnyHandler = (args: never) => Promise<unknown>;

/** Pronunciation lexicons (synced store). */
const LEXICON_FILE = 'narration-lexicons.json';
/** How long the hidden web view waits after a manga site's page loads for its session cookie (native caps it at 5 s). */
const MANGA_COOKIE_SETTLE_MS = 3000;

/** A chapter counts as finished for resume purposes from this scroll/listen fraction on. */
const FINISHED_AT = 0.98;

function respond(id: number, result: unknown): string {
  return JSON.stringify({ kind: 'res', id, ok: true, result: result === undefined ? null : result } satisfies ResponseEnvelope);
}

function fail(id: number, err: unknown): string {
  return JSON.stringify({ kind: 'res', id, ok: false, error: toBridgeError(err) } satisfies ResponseEnvelope);
}

/** Personal flavor: copy bundled built-in plugins into synced app/ when the build changes (v1 deploy parity). */
async function installBundledApp(platform: NativePlatform, build: string): Promise<void> {
  if (__FLAVOR__ !== 'personal') return;
  const stampPath = 'app/build.txt';
  if ((await platform.synced.readText(stampPath)) === build) return;
  const list = platform.host.bundle.read('app/manifest.json');
  const files = list ? (JSON.parse(list) as string[]) : [];
  for (const rel of files) {
    const code = platform.host.bundle.read(`app/${rel}`);
    if (code !== null) await platform.synced.writeText(`app/${rel}`, code);
  }
  await platform.synced.writeText(stampPath, build);
}

export async function startCore(host: NativeHost, opts: { build: string }): Promise<Core> {
  const platform = createNativePlatform(host);
  await installBundledApp(platform, opts.build).catch((err: unknown) => platform.log('warn', `Bundled app files: ${errorMessage(err)}`));
  // Every backup file v1 writes (Create Backup and the daily one) gets v2's block (backup-extras.ts) on its way to disk.
  let addBackupExtras: ((text: string) => Promise<string>) | null = null;
  if (__FLAVOR__ === 'personal') {
    const write = platform.synced.writeText.bind(platform.synced);
    platform.synced.writeText = async (path, text) => write(path, addBackupExtras && /^backups\/tachinovel-backup-[\w.-]+\.json$/.test(path) ? await addBackupExtras(text) : text);
  }
  const app = await createApp({
    platform,
    buildVersion: opts.build,
    loadPluginHost: createGatedLoader(platform),
    solveChallenge: (url) => platform.solveChallenge(url),
    flushLogs: () => platform.flushLogs({ mirror: false }),
  });
  // Screen-off downloads: every queue says when it has work, so native keeps the app running in the background then
  // (download-activity.ts); the keep-alive's stall check hears each item that moves (Web Novels: v1's progress event).
  const downloadActivity = createDownloadActivity(host, (line) => platform.log('warn', line));
  app.attachEvents((event, payload) => {
    if (event === 'downloads.progress') downloadActivity.moved();
    host.emit(event, JSON.stringify(payload ?? null));
  });
  // "Include Audio in Auto-Download": native hears which chapters v1's smart downloads queued (auto-audio.ts).
  reportAutoDownloads(app, (event, payload) => host.emit(event, JSON.stringify(payload)));
  // Web Novels' queue runs right here in the core; so do the ERO, Manhwa and Anime queues when the app can drive the
  // native downloaders from the core (downloads/core-runners.ts; older app builds: the page runs them).
  watchNovelDownloads(app.services.downloads, (on) => downloadActivity.set('novels', on));
  const transfers = __FLAVOR__ === 'personal' ? createTransfers(host) : null;
  const animeNative = __FLAVOR__ === 'personal' ? createAnimeTransfers(host) : null;
  // A site's own page render or the hidden browser can't run while the app is in the background (iOS freezes web
  // views): refused at once there while downloads have work, so the queues keep that item for the app's return.
  const foreground = createForegroundGuard({ inForeground: () => transfers?.inForeground() ?? true, downloadsBusy: () => downloadActivity.any() });
  if (transfers) {
    if (platform.browserFetch) platform.browserFetch = foreground.wrap(platform.browserFetch);
    if (platform.browserRender) platform.browserRender = foreground.wrap(platform.browserRender);
  }
  let runners: CoreRunners | null = null;

  // Web updates: personal flavor only; the store flavor compiles all of it out (App Store rules).
  const ota =
    __FLAVOR__ === 'personal'
      ? new Ota(host, platform, {
          flavor: __FLAVOR__,
          version: __BUILD_VERSION__,
          builtAt: __BUILD_TIME__,
          now: Date.now(),
          sourceId: typeof __BUILD_SOURCE__ === 'string' ? __BUILD_SOURCE__ : '',
          privateId: readPackedPrivateId((rel) => host.bundle.read(rel)),
        })
      : null;
  // Private updates from the paired home server, else the owner's PC (ota/lan-poller.ts): at launch, on every return to
  // the app, every 15 s on screen.
  const lanPoller =
    __FLAVOR__ === 'personal' && ota
    ? createLanPoller({
        ota,
        timers: host.timers,
        inForeground: () => transfers?.inForeground() ?? true,
        busy: () => downloadActivity.any(),
        now: () => Date.now(),
        emit: (event, payload) => host.emit(event, JSON.stringify(payload)),
      })
    : null;
  if (ota && lanPoller) {
    try {
      ota.reconcile();
    } catch (err) {
      platform.log('warn', `Web update state: ${errorMessage(err)}`);
    }
    if (host.info.launchReason === 'ui') lanPoller.start();
    transfers?.on('foreground', () => lanPoller.foreground());
    // A quiet check once the app has settled (paced to every 6 h; a launch for background work skips it).
    if (host.info.launchReason === 'ui') host.timers.set(20_000, () => void ota.check({ now: Date.now() }));
  }
  // Crash / hang reports (MetricKit, delivered on the next launch) also go to the owner's PC, once each, so a crash
  // on the phone can be read and fixed without him exporting anything.
  const forwardCrashReports = async (): Promise<void> => {
    if (!ota) return;
    try {
      const { lines, mark } = await unsentReports(platform.local, `${__BUILD_VERSION__} ${__BUILD_TIME__}`);
      if (lines.length === 0) return;
      // Marked sent only when the PC took every line (it is off or the phone is away: tried again next launch).
      let all = true;
      for (const line of lines) if (!(await ota.sendDiag(line))) all = false;
      if (all) await mark();
    } catch (err) {
      platform.log('warn', `Crash report forward: ${errorMessage(err)}`);
    }
  };
  if (ota && host.info.launchReason === 'ui') host.timers.set(8_000, () => void forwardCrashReports());

  const v1 = app.handlers as unknown as Record<string, AnyHandler>;

  // Browse › Galleries: personal flavor only (the store flavor refuses every media.* call).
  let mediaChallenge: { url: string; at: number } | null = null;
  // Sites behind a bot check: the hidden browser passes automatic checks (and copies its cookies so later
  // requests pass directly); a check that needs a person throws CLOUDFLARE and media.verify shows it.
  const siteGet = async (url: string, headers: Record<string, string>, body?: string): Promise<{ status: number; url: string; text: string; headers: Record<string, string> }> => {
    const req = { url, headers: { 'User-Agent': IPHONE_SAFARI_UA, ...headers }, ...(body !== undefined ? { method: 'POST' as const, body } : {}) };
    let r = await platform.http.request(req).catch((err: unknown) => {
      throw toNetworkError(err, url);
    });
    let provider = challengeProvider({ status: r.status, headers: r.headers, body: r.body });
    // The hidden browser only repeats GETs; a challenged POST goes straight to Verify Site.
    if (provider && body === undefined) {
      try {
        if (!platform.browserFetch) throw new Error('no browser fetch');
        const b = await platform.browserFetch(url);
        r = { ...r, status: b.status, url: b.url, headers: b.headers, body: b.body };
        provider = challengeProvider({ status: b.status, headers: b.headers, body: b.body });
      } catch (err) {
        platform.log('warn', `media: browser fetch failed: ${errorMessage(err)}`);
      }
    }
    if (provider) {
      mediaChallenge = { url, at: Date.now() };
      throw Object.assign(new Error(`${provider} check: open the site once in the app to continue`), { code: 'CLOUDFLARE', retryable: true });
    }
    return { status: r.status, url: r.url, text: r.body, headers: r.headers };
  };
  // Every adapter GET (galleries, manhwa, anime) shares one response cache and one learned-pace memory (src/core/net).
  // Read-ahead allowance, reported by the page (net.policy); until then only what a screen asks for.
  let netLevel: 'none' | 'light' | 'full' = 'light';
  const net = {
    level: () => netLevel,
    cache: new HttpCache({ now: () => platform.now(), store: platform.local, timer: host.timers, log: (level, message) => platform.log(level, message) }),
    memory: StoredRateMemory.start(platform.local, () => platform.now(), host.timers),
    gate: new ChallengeGate(() => platform.now()),
    // Parsed results; a stale one shown while the fresh one loads tells the UI when it changed (net.refreshed:
    // { section, sourceId, call, args }), and the screen showing it reads again.
    // Idle prefetch: one job at a time, spread out, only while its source is idle (net/prefetch.ts).
    prefetch: new Prefetcher(() => platform.now(), host.timers),
    results: new ResultCache({
      now: () => platform.now(),
      store: platform.local,
      timer: host.timers,
      log: (level, message) => platform.log(level, message),
      onRefreshed: (key) => {
        const m = /^(\w+):(.*?)@[^|]*\|(\w+)\|(.*)$/s.exec(key);
        if (!m) return;
        let args: unknown = null;
        try {
          args = JSON.parse(m[4] ?? 'null');
        } catch {
          // keep null
        }
        host.emit('net.refreshed', JSON.stringify({ section: m[1], sourceId: m[2], call: m[3], args }));
      },
    }),
  };
  const media = new MediaService({
    net,
    local: platform.local,
    synced: platform.synced,
    loadLib: () => platform.importLazyModule<MediaHostLib>('media-host'),
    get: siteGet,
    getBytes: async (url, headers) => {
      const r = await platform.http.requestBytes({ url, headers: { 'User-Agent': IPHONE_SAFARI_UA, ...headers } }).catch((err: unknown) => {
        throw toNetworkError(err, url);
      });
      return { status: r.status, headers: r.headers, base64: r.base64 };
    },
    pickFile: (types) => platform.native.pickFile(types),
    readAbsolute: (abs) => host.fs.readText(abs),
    confirm: async (title, message, action) => (await platform.native.alert({ title, message, actions: [{ title: action }], cancel: 'Cancel' })) === 0,
    log: (level, message) => platform.log(level, message),
    now: () => platform.now(),
    sha256Hex: (t) => host.crypto.sha256Hex(t),
    cookie: (u, n) => platform.cookie(u, n),
    // Personal app files packed on Kasta's PC carry his gallery sources (public/media-sources/, never in this repo).
    readBundled: (rel) => host.bundle.read(`media-sources/${rel}`),
    // Adapters wait out a site's short rate-limit window with this (ctx.sleep).
    sleep: (ms) => platform.sleep(ms),
    // The service's own cancellable timer: 20 s adapter call deadline, ~1.2 s lookup budget, batched writes.
    timer: host.timers,
  });
  // Home server ("vault", src/core/vault): personal flavor only; its bundle loads once this iPhone is paired.
  const vault: VaultShim | null = __FLAVOR__ === 'personal' ? createVaultHost() : null;
  // Manhwa: personal flavor only. Sources of every kind (Aidoku WASM packages, our JS adapters; PC later) run in the
  // lazy manga-host bundle; library/progress/history follow iCloud like the novel library.
  const manga = new MangaService({
    net,
    local: platform.local,
    synced: platform.synced,
    // A library / progress save that failed (a full iPhone): one notice per session, like the novels' (v1 storage alarm).
    writeFailed: (err) => app.services.storageAlarm.stateWriteFailed(err),
    loadLib: () => platform.importLazyModule<MangaHostLib>('manga-host'),
    get: siteGet,
    getBytes: async (req) => {
      const method = req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'HEAD' ? req.method : 'GET';
      const r = await platform.http
        .requestBytes({
          url: req.url,
          method,
          headers: { 'User-Agent': IPHONE_SAFARI_UA, ...req.headers },
          ...(req.body !== undefined ? { body: req.body } : {}),
          ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}),
        })
        .catch((err: unknown) => {
          throw toNetworkError(err, req.url);
        });
      // A site that answers plain HTTP on the PC can still challenge the phone: GETs retry in the hidden browser.
      if ((r.status === 403 || r.status === 503 || r.status === 429) && method === 'GET' && platform.browserFetch) {
        const head = utf8Decode(b64Bytes(r.base64.slice(0, 8000)));
        if (challengeProvider({ status: r.status, headers: r.headers, body: head })) {
          try {
            const b = await platform.browserFetch(req.url);
            if (!challengeProvider({ status: b.status, headers: b.headers, body: b.body })) return { status: b.status, url: b.url, headers: b.headers, base64: bytesToBase64(utf8Encode(b.body)) };
          } catch (err) {
            platform.log('warn', `manga: browser fetch failed: ${errorMessage(err)}`);
          }
        }
      }
      return { status: r.status, url: r.url, headers: r.headers, base64: r.base64 };
    },
    // The page script may set its session cookie a moment after load: the hidden view waits for the adapter's named
    // cookie (else until the site's cookies stop changing), up to MANGA_COOKIE_SETTLE_MS, before copying cookies.
    // App builds before this option ignore it (they copy at load, as before).
    warmBrowser: async (url, opts) => {
      if (!platform.browserFetch) throw new Error('no browser fetch');
      await platform.browserFetch(url, { settleMs: MANGA_COOKIE_SETTLE_MS, ...(opts?.cookie ? { waitCookie: opts.cookie } : {}) });
    },
    solveChallenge: (url) => platform.solveChallenge(url),
    // Adapters' ctx.browser.render: the hidden web view builds the page with the site's own script (none up to 415).
    // One queue for every render: user renders first, Browse's in the background lane, stale ones dropped.
    ...(platform.browserRender ? { render: createRenderQueue<RenderOptions, BrowserRenderResult>(platform.browserRender, { now: () => platform.now() }) } : {}),
    pickFile: (types) => platform.native.pickFile(types),
    readAbsolute: (abs) => host.fs.readText(abs),
    readAbsoluteBase64: (abs) => host.fs.readBase64(abs),
    confirm: async (title, message, action) => (await platform.native.alert({ title, message, actions: [{ title: action }], cancel: 'Cancel' })) === 0,
    log: (level, message) => platform.log(level, message),
    now: () => platform.now(),
    sha256Hex: (t) => host.crypto.sha256Hex(t),
    cookie: (u, n) => platform.cookie(u, n),
    // Personal app files packed on Kasta's PC may carry manga sources (public/manga-sources/, never in this repo).
    readBundled: (rel) => host.bundle.read(`manga-sources/${rel}`),
    sleep: (ms) => platform.sleep(ms),
    timer: host.timers,
    ...(vault ? { vault: vault.manga } : {}),
  });
  // Manhwa › Downloads: the queue + saved chapters (device only), settings (synced, in backups); the page runs the
  // transfers natively into GalleryDownloads/mg-<hash>/. The engine (manga/downloads.ts) is in the lazy manga-host
  // bundle: loaded on the first downloads call, or for chapter marks and library counts once a queue file exists
  // (someone who never downloads never loads it for this).
  const DL_STATE = 'manga/downloads.json';
  const DL_SETTINGS = 'manga/download-settings.json';
  let dlEngine: Promise<MangaDownloads> | null = null;
  const mangaDl = (): Promise<MangaDownloads> =>
    (dlEngine ??= platform
      .importLazyModule<MangaHostLib>('manga-host')
      .then((lib) =>
        lib.createMangaDownloads({
          state: storeSlot(platform.local, DL_STATE),
          settings: storeSlot(platform.synced, DL_SETTINGS),
          folder: galleryFolder(host.fs, host.info.localRoot),
          now: () => platform.now(),
          log: (level, message) => platform.log(level, message),
          chapter: (sourceId, m, chapterKey) => manga.currentChapter(sourceId, m, chapterKey),
          pages: (sourceId, m, chapter) => manga.pages(sourceId, m, chapter),
          // Each page the core saves itself is a sign of life for the screen-off keep-alive's stall check.
          image: (sourceId, url, headers) => manga.downloadImage(sourceId, url, headers).then((r) => (downloadActivity.moved(), r)),
          cap: (sourceId) => manga.downloadCap(sourceId),
          pace: (sourceId) => manga.downloadPace(sourceId),
          busy: (on) => {
            downloadActivity.set('manga', on);
            runners?.mangaBusy(on);
          },
          foreground,
        }),
      )
      .catch((err: unknown) => {
        dlEngine = null;
        throw err;
      }));
  const dlIdle = (): boolean => dlEngine === null && !platform.local.exists(DL_STATE);
  manga.attachDownloads({
    savedKeys: async (s, k) => (dlIdle() ? new Set<string>() : (await mangaDl()).hooks().savedKeys(s, k)),
    counts: async () => (dlIdle() ? new Map<string, number>() : (await mangaDl()).hooks().counts()),
    offlineChapters: async (s, k) => (dlIdle() ? [] : (await mangaDl()).hooks().offlineChapters(s, k)),
    chaptersRead: async (s, k, p, r) => {
      if (!dlIdle()) await (await mangaDl()).hooks().chaptersRead(s, k, p, r);
    },
    // Download New Chapters is off by default: the engine loads only when it is on.
    newChapters: async (e, c) => {
      if (c.length && (await dlSettings()).autoNew) await (await mangaDl()).hooks().newChapters(e, c);
    },
  });
  /** The download settings without loading the engine (backups). */
  const dlSettings = async (): Promise<MangaDownloadSettings> => {
    if (dlEngine) return (await dlEngine).settings();
    const text = await platform.synced.readText(DL_SETTINGS).catch(() => null);
    try {
      return cleanSettings(text ? JSON.parse(text) : null);
    } catch {
      return cleanSettings(null);
    }
  };
  /** The home server's view of the app (src/core/vault/service.ts deps): Manhwa, Web Novels, ERO's saved list. */
  function createVaultHost(): VaultShim {
    let adultIds: { at: number; ids: Promise<Set<string>> } | null = null;
    const adultSources = (): Promise<Set<string>> => {
      if (!adultIds || platform.now() - adultIds.at > 10 * 60_000) {
        adultIds = { at: platform.now(), ids: manga.sources().then((l) => new Set(l.filter((x) => x.contentRating === 2).map((x) => x.id))) };
      }
      return adultIds.ids;
    };
    const novelServices = app.services;
    return createVaultShim({
      local: platform.local,
      load: () => platform.importLazyModule<VaultHostLib>('vault-host'),
      http: async (req) => {
        const json = await nativeCall<string>((cb) => host.http(JSON.stringify(req), cb));
        const r = JSON.parse(json) as NativeHttpResponse;
        return { status: r.status, headers: r.headers ?? {}, ...(r.body !== undefined ? { body: r.body } : {}), ...(r.base64 !== undefined ? { base64: r.base64 } : {}) };
      },
      binaryBodies: host.info.httpBodyBase64 === true,
      timers: { set: (ms, fn) => host.timers.set(ms, fn), clear: (id) => host.timers.clear(id) },
      power: () => (transfers ? transfers.power() : Promise.resolve({})),
      inForeground: () => transfers?.inForeground() ?? true,
      confirm: async (title, message, action, destructive) => (await platform.native.alert({ title, message, actions: [{ title: action, ...(destructive ? { destructive: true } : {}) }], cancel: 'Cancel' })) === 0,
      notice: (title, message) => void platform.native.alert({ title, message, actions: [{ title: 'OK' }] }).catch(() => undefined),
      emit: (event, payload) => host.emit(event, JSON.stringify(payload)),
      log: (level, message) => platform.log(level, message),
      now: () => platform.now(),
      deviceName: 'iPhone',
      ...(typeof host.crypto.sha256Base64 === 'function' ? { hashBase64: (b64: string) => host.crypto.sha256Base64!(b64) } : {}),
      manga: {
        library: async () => {
          const l = await manga.libraryGet();
          return { categories: l.categories, entries: l.entries.map((e) => ({ sourceId: e.sourceId, key: e.key, title: e.title, ...(e.cover ? { cover: e.cover } : {}), categories: e.categories, addedAt: e.addedAt })) };
        },
        adult: async (sourceId) => (await adultSources()).has(sourceId),
        progress: () => manga.progressAll(),
        applyProgress: (sourceId, key, chapterKey, p) => manga.progressMerge(sourceId, key, chapterKey, p),
        downloads: async () => (dlIdle() ? [] : (await mangaDl()).doneChapters()),
        readFile: (id, name) => galleryFolder(host.fs, host.info.localRoot).readBase64(id, name),
        adopt: async (a) => {
          const ok = await (await mangaDl()).adopt(a);
          if (ok) host.emit('vault.pulled', JSON.stringify({ section: 'manga', sourceId: a.sourceId, key: a.manga.key }));
          return ok;
        },
        queueSite: async (sourceId, m, chapters) => (await (await mangaDl()).add({ sourceId, manga: m, chapters })).added,
        chapters: (sourceId, m) => manga.chapters(sourceId, m),
      },
      novels: {
        library: () => Promise.resolve(novelServices.library.all().map((e) => ({ key: e.key, name: e.name, ...(e.cover ? { cover: e.cover } : {}), categoryIds: e.categoryIds, addedAt: e.addedAt }))),
        progress: async (key) => {
          const p = await novelServices.progress.get(key);
          const path = p.value.lastChapterPath;
          if (!path || !p.value.lastReadAt) return null;
          const pos = p.position(path) ?? { percent: 0, paragraph: 0 };
          return { chapterPath: path, ...(p.value.lastChapterName ? { chapterName: p.value.lastChapterName } : {}), position: pos, read: p.read.has(path), at: p.value.lastReadAt };
        },
        applyProgress: async (key, r) => {
          const p = await novelServices.progress.get(key);
          if ((p.value.lastReadAt ?? 0) >= r.at) return false;
          p.setPosition(r.chapterPath, r.position);
          if (r.read) p.setRead([r.chapterPath], true);
          p.touch(r.chapterPath, undefined, r.at);
          novelServices.library.update(key, (e) => {
            e.lastReadAt = r.at;
            e.lastChapterPath = r.chapterPath;
          });
          return true;
        },
        downloaded: async (key) => [...(await novelServices.downloads.downloadedSet(key))],
        read: async (key, path) => (await novelServices.downloads.read(key, path))?.html ?? null,
        store: async (key, items) => {
          const i = key.indexOf(':');
          if (i <= 0 || !novelServices.library.has(key)) return [];
          novelServices.downloads.enqueue({ pluginId: key.slice(0, i), path: key.slice(i + 1) }, items.map((x) => x.chapterPath));
          await novelServices.downloads.idle();
          const have = await novelServices.downloads.downloadedSet(key);
          return items.map((x) => x.chapterPath).filter((p) => have.has(p));
        },
        ready: () => !novelServices.library.onDefaults,
        categoryNames: () => Object.fromEntries(novelServices.library.categories().map((c) => [c.id, c.name])),
      },
      anime: {
        // Never opened (no library file): nothing to keep, and the anime engine is not loaded for it.
        library: async () => {
          if (!platform.synced.exists('anime/library.json')) return [];
          return (await (await anime()).libraryGet()).entries.map((e) => ({ sourceId: e.sourceId, key: e.key, keys: [e.key, ...(e.members ?? [])], title: e.name, ...(e.cover ? { cover: e.cover } : {}), ...(e.list ? { list: e.list } : {}), addedAt: e.addedAt }));
        },
        adult: async (sourceId, key, lookup) => (await anime()).adultOf(sourceId, key, lookup),
      },
      ero: {
        saved: async () => (await media.saved({ offset: 0, limit: 5000 })).map((x) => ({ sourceId: x.sourceId, id: x.post.id, ...(x.post.title ? { title: x.post.title } : {}), ...(x.post.cover ? { cover: x.post.cover } : {}), at: x.at })),
      },
    });
  }
  /** A manga.downloads.* call: personal flavor only, errors on the wire like the other manga.* calls. */
  const md = <T,>(f: (d: MangaDownloads) => Promise<T>): Promise<T> =>
    mw(async () => {
      personal();
      return f(await mangaDl());
    });
  // Anime: personal flavor only. The whole engine (service, adapter host, subtitle conversion) lives in the lazy
  // anime-host bundle, built on first use; library/progress/history/prefs/settings follow iCloud like manga.
  let animeService: Promise<AnimeService> | null = null;
  const anime = (): Promise<AnimeService> => {
    animeService ??= platform.importLazyModule<AnimeHostLib>('anime-host').then((lib) =>
      lib.createAnimeService({
        net,
        local: platform.local,
        synced: platform.synced,
        writeFailed: (err) => app.services.storageAlarm.stateWriteFailed(err),
        get: siteGet,
        // A page the site only serves to its own script: the hidden web view loads it once (no challenge solving).
        warmBrowser: async (url) => {
          if (!platform.browserFetch) throw new Error('no browser fetch');
          await platform.browserFetch(url);
        },
        pickFile: (types) => platform.native.pickFile(types),
        readAbsolute: (abs) => host.fs.readText(abs),
        confirm: async (title, message, action) => (await platform.native.alert({ title, message, actions: [{ title: action }], cancel: 'Cancel' })) === 0,
        log: (level, message) => platform.log(level, message),
        now: () => platform.now(),
        sha256Hex: (t) => host.crypto.sha256Hex(t),
        cookie: (u, n) => platform.cookie(u, n),
        // Personal app files packed on Kasta's PC may carry anime sources (public/anime-sources/, never in this repo).
        readBundled: (rel) => host.bundle.read(`anime-sources/${rel}`),
        sleep: (ms) => platform.sleep(ms),
        timer: host.timers,
        downloadsBusy: (on) => {
          downloadActivity.set('anime', on);
          runners?.animeBusy(on);
        },
        downloadsForeground: foreground,
      }),
    );
    animeService.catch(() => (animeService = null));
    return animeService;
  };
  /** anime.* calls: personal flavor, the engine loaded, errors in the bridge's vocabulary. */
  const aw = async <T,>(call: (a: AnimeService) => Promise<T>): Promise<T> => {
    try {
      personal();
      return await call(await anime());
    } catch (err) {
      throw animeWireError(err);
    }
  };
  /** manga.* errors in the bridge's vocabulary (codes + reasons the UI knows). */
  const mw = async <T,>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (err) {
      const wire = mangaWireError(err);
      reportMangaError(wire);
      throw wire;
    }
  };
  // Manga errors also go to the owner's PC (ota.sendDiag, paired build server), URLs masked, so a source that fails
  // only on the phone can be fixed without guessing. The first one per launch carries the installed sources and the
  // running build (which copy of a source the phone really runs).
  let diagSnapshotSent = false;
  const maskUrls = (s: string): string => s.replace(/https?:\/\/[^\s"')]+/g, '<url>').slice(0, 600);
  const reportMangaError = (err: unknown): void => {
    if (!ota) return;
    const e = (err ?? {}) as { message?: unknown; code?: unknown; reason?: unknown; kind?: unknown; stack?: unknown };
    void (async () => {
      const entry: Record<string, unknown> = {
        kind: 'manga-error',
        build: `${__BUILD_VERSION__} ${__BUILD_TIME__}`,
        code: e.code,
        reason: e.reason,
        sourceErrorKind: e.kind,
        message: maskUrls(String(e.message ?? err)),
        stack: maskUrls(typeof e.stack === 'string' ? e.stack : '').split('\n').slice(0, 4).join(' | '),
      };
      if (!diagSnapshotSent) {
        diagSnapshotSent = true;
        entry.sources = await manga
          .sources()
          .then((list) => list.map((s) => `${s.id}@${s.version ?? '?'}`))
          .catch((x: unknown) => `sources failed: ${maskUrls(String(x))}`);
      }
      await ota.sendDiag(entry);
    })();
  };
  const personal = (): void => {
    if (__FLAVOR__ !== 'personal') throw Object.assign(new Error('Galleries are not part of this build'), { code: 'UNKNOWN_METHOD' });
  };
  const sid = (a: { sourceId?: unknown } | undefined): string => {
    personal();
    if (!a || typeof a.sourceId !== 'string' || !a.sourceId) throw Object.assign(new Error('sourceId is required'), { code: 'INVALID_ARGS' });
    return a.sourceId;
  };
  const text = (v: unknown, name: string): string => {
    if (typeof v !== 'string' || !v) throw Object.assign(new Error(`${name} is required`), { code: 'INVALID_ARGS' });
    return v;
  };
  // Settings › Anime / Manhwa source switches: synced (iCloud), in backups (backup-extras.ts), outside the lazy engines
  // so a backup never has to load them.
  const animeOff = new SourceSwitches(platform.synced, 'anime/sources-off.json');
  const mangaOff = new SourceSwitches(platform.synced, 'manga/sources-off.json');
  // Manhwa / Anime update checks (src/core/updates/section-updates.ts): one runner for the pull-to-refresh and the
  // background run; the sources turned off and the ongoing-only setting apply to both.
  const sectionUpdates = new SectionUpdateStore({ synced: platform.synced, local: platform.local });
  // Self-healing sources (src/core/heal, src/ui/heal): sources the app found broken are skipped by the update checks
  // until they work again; series a check found gone are handed to the UI, which moves them to another source.
  const heal = new HealStore(platform.local);
  // Web Novels: a library novel the update check found gone from its source (tools/v1-heal.ts patches v1 to say which).
  (app.services.novels as unknown as { onSeriesGone?: (key: string, err: unknown) => void }).onSeriesGone = (ks, err) => {
    const e = toBridgeError(err);
    const at = ks.indexOf(':');
    if (at <= 0 || !seriesGoneError(e)) return;
    void heal.signal({ section: 'novels', sourceId: ks.slice(0, at), key: ks.slice(at + 1) }, platform.now()).catch(() => undefined);
  };
  const sectionRunOpts = async (
    section: UpdateSection,
  ): Promise<{ disabled: ReadonlySet<string>; ongoingOnly: boolean; skip: UpdateSkipRules; onUnitError?: (sourceId: string, key: string, err: unknown) => void }> => {
    const s = await sectionUpdates.settings(section);
    const broken = section === 'manga' ? await heal.skipped('manga').catch(() => []) : [];
    return {
      disabled: new Set([...(await (section === 'manga' ? mangaOff : animeOff).disabled()), ...broken]),
      ongoingOnly: s.ongoingOnly,
      skip: { skipUnstarted: s.skipUnstarted, skipUnread: s.skipUnread, skipCategories: s.skipCategories },
      ...(section === 'manga'
        ? {
            onUnitError: (sourceId: string, key: string, err: unknown) => {
              if (seriesGoneError(err)) void heal.signal({ section: 'manga', sourceId, key }, platform.now()).catch(() => undefined);
            },
          }
        : {}),
    };
  };
  /** A finished check: round-robin state (+ the notification total for background runs). */
  const recordRun = async (section: UpdateSection, r: RoundRobinResult, o: { fullPass: boolean; notify: boolean }): Promise<void> => {
    await sectionUpdates.setState(section, afterRun(await sectionUpdates.state(section), r, platform.now(), o)).catch((err: unknown) => platform.log('warn', `${section} update check: state not saved: ${errorMessage(err)}`));
  };
  /** The background run of one section: when on, due and allowed on this network; the notice when it found something. */
  const backgroundSection = async (section: UpdateSection, deadline: number, network: string | undefined): Promise<{ section: UpdateSection; title: string; body: string } | null> => {
    // Never opened (no library file): nothing to check, and the engine is never loaded for it.
    if (!platform.synced.exists(`${section}/library.json`)) return null;
    const settings = await sectionUpdates.settings(section);
    const state = await sectionUpdates.state(section);
    const why = dueReason(settings, state, platform.now(), network);
    if (why !== 'due') {
      platform.log('info', `${section} update check skipped (${why})`);
      return null;
    }
    const opts = { ...(await sectionRunOpts(section)), ...(state.cursor !== undefined ? { cursor: state.cursor } : {}), deadline, concurrency: 2 };
    const r = section === 'manga' ? await manga.runUpdateCheck(opts) : await (await anime()).runUpdateCheck(opts);
    await recordRun(section, r, { fullPass: false, notify: true });
    platform.log('info', `${section} update check: ${r.checked} checked, ${r.failed} failed, ${r.newItems} new${r.complete ? '' : ' (time up; the next run goes on)'}`);
    if (r.newItems <= 0) return null;
    const notice = updateNotice(section, (await sectionUpdates.state(section)).pending);
    return notice ? { section, ...notice } : null;
  };
  const updateSection = (v: { section?: unknown } | undefined): UpdateSection => {
    personal();
    if (!isUpdateSection(v?.section)) throw Object.assign(new Error('section must be manga or anime'), { code: 'INVALID_ARGS' });
    return v.section;
  };
  /** Settings: Web Novels in both flavors, Manhwa / Anime in the personal one. */
  const settingsSection = (v: { section?: unknown } | undefined): SettingsSection => {
    if (v?.section === 'novels') return 'novels';
    if (!isSettingsSection(v?.section)) throw Object.assign(new Error('section must be novels, manga or anime'), { code: 'INVALID_ARGS' });
    return updateSection(v);
  };
  /** The next background run (BackgroundRefresh.swift): Web Novels always count; Manhwa / Anime once their library exists. */
  const refreshPlan = async (): Promise<{ refreshHours: number }> => {
    const secs: SettingsSection[] = ['novels', ...(__FLAVOR__ === 'personal' ? UPDATE_SECTIONS.filter((s) => platform.synced.exists(`${s}/library.json`)) : [])];
    const plans = await Promise.all(secs.map(async (s) => ({ settings: await sectionUpdates.settings(s), state: await sectionUpdates.state(s) })));
    return { refreshHours: refreshHours(plans, platform.now()) };
  };
  const mangaTrial = new TrialVerdicts(platform.synced, (line) => platform.log('info', line));
  const mangaTabs = new BrowseTabs(platform.synced);
  // One log line per launch with the verdicts so far (the coordinator reads them from app.log).
  if (__FLAVOR__ === 'personal') void mangaTrial.get().catch(() => undefined);
  // The file a backup.preview / backup.restore picked (v1 reads it itself; v2 reads the same file for its own block).
  let lastPicked: string | null = null;
  const pickFile = platform.native.pickFile.bind(platform.native);
  platform.native.pickFile = async (types) => (lastPicked = await pickFile(types));
  const pickedExtras = new Map<string, BackupExtras | null>();
  const readPicked = (): BackupExtras | null => {
    if (!lastPicked) return null;
    try {
      return readExtras(host.fs.readText(lastPicked));
    } catch {
      return null;
    }
  };
  /** Settings › Backup › Include ERO in Backups (default on) and the web view's settings it last mirrored (backup-ui.ts). */
  const BACKUP_PREFS = 'backup-v2.json';
  const backupPrefs = async (): Promise<{ ero: boolean; ui: Record<string, string> }> => {
    try {
      const v = JSON.parse((await platform.local.readText(BACKUP_PREFS)) ?? '{}') as { ero?: unknown; ui?: unknown };
      return { ero: v.ero !== false, ui: v.ui && typeof v.ui === 'object' ? (v.ui as Record<string, string>) : {} };
    } catch {
      return { ero: true, ui: {} };
    }
  };
  const stores = { synced: platform.synced, local: platform.local };
  const mangaLib = (): Promise<MangaHostLib> => platform.importLazyModule<MangaHostLib>('manga-host');
  addBackupExtras = async (text) => {
    try {
      const prefs = await backupPrefs();
      // Batched gallery writes first; reading Saved splits an older single state file, so the parts are what's copied.
      if (prefs.ero) await media.flush().then(() => media.savedKeys()).catch(() => undefined);
      // The reader's last place (Manhwa progress is written batched) goes in too.
      await manga.flush().catch(() => undefined);
      const data = await (await mangaLib()).collectBackup(stores, prefs);
      return withExtras(text, { schemaVersion: 1, sourcesOff: { anime: await animeOff.disabled(), manga: await mangaOff.disabled() }, mangaDownloads: await dlSettings(), data });
    } catch (err) {
      platform.log('warn', `Backup: Manhwa / Anime / ERO parts not added: ${errorMessage(err)}`);
      return text;
    }
  };
  async function applyExtras(extras: BackupExtras | null, mode: 'merge' | 'replace'): Promise<void> {
    if (!extras) return;
    await animeOff.replace(restoredList(await animeOff.disabled(), extras.sourcesOff.anime, mode));
    await mangaOff.replace(restoredList(await mangaOff.disabled(), extras.sourcesOff.manga, mode));
    // Manhwa download settings travel with backups (the saved chapters and the queue never do).
    if (extras.mangaDownloads) {
      const next = cleanSettings(extras.mangaDownloads);
      if (dlEngine) await (await dlEngine).settings(next);
      else await storeSlot(platform.synced, DL_SETTINGS).write(JSON.stringify({ schemaVersion: 1, ...next }));
    }
    if (extras.data) {
      await media.flush().then(() => media.savedKeys()).catch(() => undefined);
      // A batched Manhwa progress write must land before the restore rewrites the files, never after.
      await manga.flush().catch(() => undefined);
      const r = await (await mangaLib()).restoreBackup(stores, extras.data, mode);
      await Promise.all([manga.reloadState(), media.reloadState(), animeService ? (await animeService).reloadState() : null, mangaTrial.reset(), mangaTabs.reset()]);
      // Always: the page writes the screen settings back (when there are any) and reloads what its open screens show.
      host.emit('v2.backupRestored', JSON.stringify({ mode, ui: r.ui }));
    }
  }
  /** v1's backup.* with v2's block added to the file (create, through the write hook above) and applied (restore). */
  const backupCalls: Record<string, AnyHandler> = {
    'backup.create': async () => {
      const info = await (v1['backup.create'] as () => Promise<{ fileName: string; createdAt: number; bytes: number }>)();
      const bytes = typeof info.fileName === 'string' ? platform.synced.size(`backups/${info.fileName}`) : 0;
      return bytes > info.bytes ? { ...info, bytes } : info;
    },
    /** backup-ui.ts: read / set Include ERO and mirror the web view's settings (both personal flavor only). */
    'backup.v2Prefs': async (args: { ero?: unknown; ui?: unknown } | undefined) => {
      personal();
      const cur = await backupPrefs();
      if (typeof args?.ero === 'boolean' || (args?.ui && typeof args.ui === 'object')) {
        const ui: Record<string, string> = {};
        for (const [k, v] of Object.entries((args.ui as Record<string, unknown> | undefined) ?? cur.ui)) if (ALL_BACKUP_UI_KEYS.includes(k) && typeof v === 'string') ui[k] = v.slice(0, 200_000);
        await platform.local.writeText(BACKUP_PREFS, JSON.stringify({ ero: typeof args.ero === 'boolean' ? args.ero : cur.ero, ui }));
        return { ero: typeof args.ero === 'boolean' ? args.ero : cur.ero };
      }
      return { ero: cur.ero };
    },
    'backup.preview': async (args: { fileName?: string } | undefined) => {
      lastPicked = null;
      const r = await (v1['backup.preview'] as (a: unknown) => Promise<{ importId?: string }>)(args);
      if (r.importId) {
        pickedExtras.set(r.importId, readPicked());
        while (pickedExtras.size > 3) pickedExtras.delete(pickedExtras.keys().next().value as string);
      }
      return r;
    },
    'backup.restore': async (args: { fileName?: string; importId?: string; mode: 'merge' | 'replace' }) => {
      let extras: BackupExtras | null = null;
      if (typeof args?.fileName === 'string' && /^[A-Za-z0-9._-]{1,200}\.json$/.test(args.fileName)) {
        extras = readExtras(await platform.synced.readText(`backups/${args.fileName}`).catch(() => null));
      } else if (typeof args?.importId === 'string') {
        extras = pickedExtras.get(args.importId) ?? null;
        pickedExtras.delete(args.importId);
      }
      lastPicked = null;
      const r = await (v1['backup.restore'] as (a: unknown) => Promise<unknown>)(args);
      if (args?.fileName === undefined && args?.importId === undefined) extras = readPicked();
      if (__FLAVOR__ === 'personal') await applyExtras(extras, args?.mode === 'replace' ? 'replace' : 'merge').catch((err: unknown) => platform.log('warn', `Restore: source switches not restored: ${errorMessage(err)}`));
      return r;
    },
  };

  async function loadLexicons(): Promise<LexiconStore> {
    const text = await platform.synced.readText(LEXICON_FILE).catch(() => null);
    if (!text) return emptyLexiconStore();
    try {
      const s = JSON.parse(text) as Partial<LexiconStore>;
      const base = emptyLexiconStore();
      return {
        schemaVersion: 1,
        global: s.global && validateLexicon(s.global).length === 0 ? s.global : base.global,
        novels: Object.fromEntries(Object.entries(s.novels ?? {}).filter(([, l]) => validateLexicon(l).length === 0)),
      };
    } catch {
      return emptyLexiconStore();
    }
  }
  /** A chapter's text as narration needs it: the reader's paragraphs, the canonical blocks and the sentence script. */
  async function chapterScript(args: { pluginId: string; novelPath: string; chapterPath: string }) {
    const get = v1['chapter.get'] as (a: unknown) => ReturnType<MethodHandlers['chapter.get']>;
    const ch = await get({ pluginId: args.pluginId, novelPath: args.novelPath, chapterPath: args.chapterPath });
    const paragraphs = narrationScript(ch.html, ch.title);
    const blocks = htmlToBlocks(ch.html);
    const lexicons = lexiconsFor(await loadLexicons(), novelKeyString({ pluginId: args.pluginId, path: args.novelPath }));
    const script = speechScript(blocks, {
      title: ch.title,
      lexicons,
      paragraphOf: paragraphMapper(blocks, paragraphs.map((p) => p.text)),
      emphasis: htmlEmphasis(ch.html),
    });
    return { ch, paragraphs, blocks, script };
  }
  /** v1's Web Novels update check, without the novels of sources self-healing found broken (no keys = the whole library). */
  const updateCheckSkipping = async (args: unknown): Promise<{ newChapters: number }> => {
    const check = v1['library.checkUpdates'] as (a: unknown) => Promise<{ newChapters: number }>;
    const a = (args ?? {}) as { keys?: unknown };
    const broken = a.keys === undefined ? await heal.skipped('novels').catch(() => []) : [];
    if (!broken.length) return check(args);
    const off = new Set(broken);
    const lib = await (v1['library.list'] as () => Promise<{ key: string; pluginId: string }[]>)();
    platform.log('info', `novels update check: ${broken.length} broken source(s) skipped`);
    return check({ ...a, keys: lib.filter((e) => !off.has(e.pluginId)).map((e) => e.key) });
  };
  const v2: { [K in keyof V2Methods]: (args: V2Methods[K]['args']) => Promise<V2Methods[K]['result']> } = {
    'v2.info': () =>
      Promise.resolve({
        flavor: __FLAVOR__,
        build: opts.build,
        jsPlugins: jsPluginsAllowed(),
        ads: __ADS__,
        platform: host.info.platform,
        launchReason: host.info.launchReason,
      }),
    'narration.chapterText': async (args) => {
      const { ch, paragraphs, script } = await chapterScript(args);
      return {
        chapterPath: ch.chapterPath,
        title: ch.title,
        paragraphs,
        script,
        ...(ch.next ? { next: ch.next } : {}),
        ...(ch.prev ? { prev: ch.prev } : {}),
      };
    },
    'narration.pcImport': async (args) => {
      const check = validatePcDrop(args?.descriptor);
      if (!check.ok) return { ok: false, problems: check.problems };
      const d = check.drop;
      // The chapter's text (cache, downloads, else the source; at most 20 s): without it the PC's own sentences are used.
      const text = await Promise.race([
        chapterScript({ pluginId: d.pluginId, novelPath: d.novelPath, chapterPath: d.chapterPath }).catch((err: unknown) => {
          platform.log('warn', `PC voice: no text for ${d.chapterPath} (${errorMessage(err)}); highlighting by paragraph`);
          return null;
        }),
        platform.sleep(20_000).then(() => null),
      ]);
      return pcImport(
        d,
        text
          ? {
              title: text.ch.title,
              items: text.script.items,
              blockTexts: text.blocks.map((b) => b.text),
              ...(text.ch.next ? { next: { path: text.ch.next.path, name: text.ch.next.name } } : {}),
              ...(text.ch.prev ? { prev: { path: text.ch.prev.path, name: text.ch.prev.name } } : {}),
            }
          : null,
        new Date(platform.now()).toISOString(),
      );
    },
    'pcsync.state': () => pcSyncState(app, platform.now()),
    'narration.lexicon.get': async (args) => {
      const store = await loadLexicons();
      const key = typeof args?.novelKey === 'string' ? args.novelKey : undefined;
      return { global: store.global, novel: key ? (store.novels[key] ?? null) : null };
    },
    'narration.lexicon.set': async (args) => {
      const problems = validateLexicon(args?.lexicon);
      if (problems.length > 0) throw Object.assign(new Error(`Invalid pronunciation list: ${problems.slice(0, 3).join('; ')}`), { code: 'INVALID_ARGS' });
      const lexicon: Lexicon = { schemaVersion: 1, entries: args.lexicon.entries };
      const store = await loadLexicons();
      if (typeof args.novelKey === 'string' && args.novelKey) {
        if (lexicon.entries.length > 0) store.novels[args.novelKey] = lexicon;
        else delete store.novels[args.novelKey];
      } else {
        store.global = lexicon;
      }
      await platform.synced.writeText(LEXICON_FILE, JSON.stringify(store));
      return { entries: lexicon.entries.length };
    },
    'narration.resumePoint': async (args) => {
      if (!args || typeof args.pluginId !== 'string' || typeof args.novelPath !== 'string') {
        throw Object.assign(new Error('pluginId and novelPath are required'), { code: 'INVALID_ARGS' });
      }
      const prog = await app.services.progress.get(novelKeyString({ pluginId: args.pluginId, path: args.novelPath }));
      const last = prog.value.lastChapterPath;
      if (!last) return null;
      const pos = prog.position(last);
      const lastName = prog.value.lastChapterName;
      if (!pos || pos.percent < FINISHED_AT) {
        return { chapterPath: last, ...(lastName ? { chapterName: lastName } : {}), paragraph: Math.max(0, Math.floor(pos?.paragraph ?? 0)) };
      }
      // Finished: continue with the next readable chapter (chapter.get knows prev/next from the stored list).
      const get = v1['chapter.get'] as (a: unknown) => ReturnType<MethodHandlers['chapter.get']>;
      const ch = await get({ pluginId: args.pluginId, novelPath: args.novelPath, chapterPath: last }).catch(() => null);
      const next = ch?.next;
      if (next && !next.locked) return { chapterPath: next.path, chapterName: next.name, paragraph: 0 };
      return { chapterPath: last, ...(lastName ? { chapterName: lastName } : {}), paragraph: 0 };
    },
    'updates.backgroundCheck': async (args) => {
      const budget = Math.max(1000, Math.min(args?.budgetMs ?? 25_000, 25_000));
      const check = updateCheckSkipping;
      const timedOut = platform.sleep(budget).then(() => null);
      // Manhwa and Anime alongside, stopping a moment before the budget so their files are written in time.
      const deadline = platform.now() + Math.max(500, budget - 1500);
      const network = typeof args?.network === 'string' ? args.network : undefined;
      // Web Novels: v1's whole-library check when on, due and allowed on this network (Settings › Library › Updates).
      const novelStart = platform.now();
      const novelState = await sectionUpdates.state('novels');
      const novelWhy = dueReason(await sectionUpdates.settings('novels'), novelState, novelStart, network);
      if (novelWhy !== 'due') platform.log('info', `novels update check skipped (${novelWhy})`);
      const novels =
        novelWhy === 'due'
          ? Promise.race([check({}).catch(() => null), timedOut]).then(async (r) => {
              await sectionUpdates.setState('novels', afterNovelRun(novelState, novelStart, r !== null, platform.now())).catch((err: unknown) => platform.log('warn', `novels update check: state not saved: ${errorMessage(err)}`));
              return r;
            })
          : Promise.resolve(null);
      const sections =
        __FLAVOR__ === 'personal'
          ? Promise.all(
              UPDATE_SECTIONS.map((s) =>
                backgroundSection(s, deadline, network).catch((err: unknown) => {
                  platform.log('warn', `${s} update check failed: ${errorMessage(err)}`);
                  return null;
                }),
              ),
            )
          : Promise.resolve([]);
      const [result, found] = await Promise.all([novels, Promise.race([sections, platform.sleep(budget).then(() => [])])]);
      const notices: { section: UpdateSection; title: string; body: string }[] = [];
      for (const n of found) if (n) notices.push(n);
      if (ota) await Promise.race([ota.check({ now: Date.now() }), platform.sleep(5000)]);
      await app.flush();
      const plan = await refreshPlan().catch(() => ({ refreshHours: 4 }));
      return { ...(result ? { newChapters: result.newChapters, checked: true } : { newChapters: 0, checked: false }), ...(notices.length ? { notices } : {}), ...plan };
    },
    'updates.refreshPlan': () => refreshPlan(),
    'updates.sections.get': (args) => sectionUpdates.settings(settingsSection(args)),
    'updates.sections.set': (args) => sectionUpdates.setSettings(settingsSection(args), args?.settings),
    'updates.sections.seen': async (args) => {
      await sectionUpdates.seen(updateSection(args));
    },
    'net.policy': (args) => {
      const l = args?.level;
      if (l === 'none' || l === 'light' || l === 'full') netLevel = l;
      if (l === 'none') net.prefetch.cancel();
      return Promise.resolve();
    },
    'app.background': async () => {
      net.prefetch.cancel();
      await app.flush();
      // Manhwa's batched progress / library / history writes (the reader saves its place every pause).
      await manga.flush().catch((err: unknown) => platform.log('warn', `manga: state not saved: ${errorMessage(err)}`));
      // Gallery sources write their batched state (rate budgets, caches); at most 2 s.
      await Promise.race([media.background(), platform.sleep(2000)]).catch(() => undefined);
      await platform.flushLogs();
    },
    'downloads.active': (args) => {
      if (!args || !isDownloadKind(args.kind) || typeof args.active !== 'boolean') {
        return Promise.reject(Object.assign(new Error('kind and active are required'), { code: 'INVALID_ARGS' }));
      }
      downloadActivity.set(args.kind, args.active);
      return Promise.resolve();
    },
    'app.openLink': (args) => {
      if (!args || typeof args.pluginId !== 'string' || typeof args.novelPath !== 'string') {
        return Promise.reject(Object.assign(new Error('pluginId and novelPath are required'), { code: 'INVALID_ARGS' }));
      }
      const link: { pluginId: string; novelPath: string; chapterPath?: string } = { pluginId: args.pluginId, novelPath: args.novelPath };
      if (typeof args.chapterPath === 'string') link.chapterPath = args.chapterPath;
      // Links can come from any app or web page: keep the paths on the source's own site (security review SR-6).
      const problem = deepLinkProblem(link, app.services.sources.get(link.pluginId)?.site);
      if (problem) return Promise.reject(Object.assign(new Error(`Deep link refused (${problem})`), { code: 'INVALID_ARGS' }));
      return Promise.resolve({ delivered: app.deliverDeepLink(link) });
    },
    'diagnostics.metricPayload': async (args) => {
      if (!args || typeof args.json !== 'string') throw Object.assign(new Error('json is required'), { code: 'INVALID_ARGS' });
      const added = await recordPayload(platform.local, args.json, platform.now(), (level, message) => platform.log(level, message));
      if (added > 0) {
        await platform.flushLogs({ mirror: false });
        void forwardCrashReports();
      }
      return { added };
    },
    'diagnostics.voiceEnd': async (args) => {
      const entry = voiceEndEntry(args);
      if (!entry) throw Object.assign(new Error('message is required'), { code: 'INVALID_ARGS' });
      platform.log(entry.level, entry.message);
      await platform.flushLogs({ mirror: false });
      // An end the app can't explain (killed for memory, a crash) also goes to the owner's PC: memory kills leave no
      // MetricKit crash report.
      if (ota && entry.level !== 'info') void ota.sendDiag({ kind: 'last-run', build: `${__BUILD_VERSION__} ${__BUILD_TIME__}`, level: entry.level, message: entry.message });
    },
    'diagnostics.videoEffects': async (args) => {
      const message = typeof args?.message === 'string' ? args.message.replace(/[\r\n]+/g, ' ').trim().slice(0, 300) : '';
      if (!message) throw Object.assign(new Error('message is required'), { code: 'INVALID_ARGS' });
      // Once per video at most (SuperRes.swift): flushed right away so a phone test finds it in app.log.
      platform.log('info', `video effects: ${message}`);
      await platform.flushLogs({ mirror: false });
    },
    'diagnostics.reports': () => listReports(platform.local),
    'diagnostics.shareReports': async () => {
      const reports = await listReports(platform.local);
      const file = await exportReports(platform.local, { app: opts.build, exportedAt: platform.now() });
      if (!file) return { shared: 0 };
      await platform.native.shareFile(platform.local.absolute(file));
      return { shared: reports.length };
    },
    'diagnostics.clearReports': () => Promise.resolve({ removed: clearReports(platform.local) }),
    'media.sources': () => (personal(), media.sources()),
    'media.icons': () => (personal(), Promise.resolve(media.icons())),
    'media.add': (args) => (personal(), media.add(args)),
    'media.remove': (args) => media.remove(sid(args)),
    'media.latest': (args) => media.latest(sid(args), args.page, args.filter, args.filters, args.lane),
    'media.search': (args) => media.search(sid(args), text(args.query, 'query'), args.page, args.filters, args.lane),
    'media.mix': (args) => (personal(), media.mix(args?.parts, args?.page, { videoOnly: args?.videoOnly, lane: args?.lane, skip: args?.skip })),
    'media.list': (args) => (personal(), media.list(args)),
    'media.sorted': (args) => (personal(), media.list(args)),
    'media.more': (args) => (personal(), media.more(args?.lane, args)),
    'media.sortedMore': (args) => (personal(), media.more(args?.lane, args)),
    'media.cancel': (args) => (personal(), Promise.resolve(media.cancel(args?.lane))),
    'media.photoCounts': (args) => (personal(), media.photoCountsOf(sid(args), args.ids)),
    'media.flush': () => (personal(), media.flush()),
    'media.savedKeys': () => (personal(), media.savedKeys()),
    'media.savedHas': (args) => (personal(), media.savedHas(args?.keys)),
    'media.groups': (args) => media.groups(sid(args), args.kind, args.page, args.query),
    'media.groupPosts': (args) => media.groupPosts(sid(args), args.group, args.page, args.filter, args.filters, args.lane),
    // The user signs in themself in the visible site sheet; the app only checks the session cookie afterwards.
    'media.signIn': async (args) => {
      const s = await media.signInOf(sid(args));
      if (!s) throw Object.assign(new Error('This source needs no account'), { code: 'INVALID_ARGS' });
      await platform.solveChallenge(s.url);
      return { signedIn: media.isSignedIn(s) };
    },
    'media.signOut': async (args) => {
      const s = await media.signInOf(sid(args));
      if (!s) return;
      const host = /^https?:\/\/([^/:?#]+)/i.exec(s.site)?.[1];
      if (host) await platform.clearCookies(host.replace(/^www\./, ''));
    },
    'media.groupCover': (args) => media.groupCover(sid(args), args.group),
    'media.prefetch': (args) => media.prefetch(args),
    // ERO Home: the feed's first reel looked up in the background (post page + kept video address).
    'media.warmVideo': (args) => media.warmVideo(sid(args), text(args.postId, 'postId'), typeof args.index === 'number' ? args.index : 0),
    'media.post': (args) => media.post(sid(args), text(args.postId, 'postId'), args.peek === true),
    'media.feed': (args) => media.feed(sid(args), text(args.feedId, 'feedId'), args.page, args.filter, args.filters, args.lane),
    // kept: the players may start on the last address looked up while its link is good (service.ts video).
    'media.video': (args) => media.video(sid(args), text(args.ref, 'ref'), { kept: (args as { kept?: unknown }).kept === true }),
    'media.progress': (args) => media.progress(sid(args), text(args.postId, 'postId'), args.position, args.duration),
    'media.history': () => (personal(), media.history()),
    'media.history.clear': (args) => (personal(), media.clearHistory(typeof args?.sourceId === 'string' ? args.sourceId : undefined, typeof args?.postId === 'string' ? args.postId : undefined)),
    'media.follows': () => (personal(), media.follows()),
    'media.saved': (args) => (personal(), media.saved(args ?? undefined)),
    'media.lengths': (args) => (personal(), media.lengths(sid(args), args.ids)),
    'media.heights': (args) => (personal(), media.heights(sid(args), args.ids)),
    'media.measured': (args) => (personal(), media.measured(sid(args), text(args.postId, 'postId'), args)),
    'media.downloads': () => (personal(), media.downloads()),
    'media.downloadAdd': (args) => (personal(), media.downloadAdd(sid(args), args.post, args.id, args.files)),
    'media.downloadRemove': (args) => (personal(), media.downloadRemove(args.id)),
    'media.downloadUpdate': (args) => (personal(), media.downloadUpdate(args.id, args.name, args)),
    // App builds whose core can't drive the downloader (no `__native.transfers`): no 60 fps copies, the page says the
    // next app build is needed. Builds that can replace both (downloads/core-runners.ts → media/fps60.ts).
    'media.fps60Status': async () => {
      personal();
      const s: Fps60Status = { available: false, supported: false, on: (await media.prefs()).saveAt60, waiting: 0, queued: [], done: 0, failed: 0, why: NEEDS_BUILD };
      return s;
    },
    'media.fps60Queue': () => (personal(), Promise.reject(Object.assign(new Error(NEEDS_BUILD), { code: 'UNSUPPORTED' }))),
    'media.clearEnhanceState': () => (personal(), media.clearEnhanceState()),
    'media.downloadPace': (args) => (personal(), media.downloadPace(sid(args))),
    'media.sourceRate': (args) => (personal(), media.sourceRate(sid(args))),
    'media.save': (args) => (personal(), media.save(sid(args), args.post, args.on)),
    'media.like': (args) => (personal(), media.like(sid(args), args.post, args.on)),
    'media.likedHas': (args) => (personal(), media.likedHas(args?.keys)),
    'media.liked': (args) => (personal(), media.liked(args?.offset, args?.limit)),
    'media.tasteSignal': (args) => (personal(), media.tasteSignalFromUi(args?.kind, sid(args), args?.post)),
    'media.taste': () => (personal(), media.tasteSummary()),
    'media.tasteMute': (args) => (personal(), media.tasteMute(args?.key, args?.on)),
    'media.tasteReset': () => (personal(), media.tasteReset()),
    'media.forYou': (args) => (personal(), media.forYou(args?.type, args?.limit)),
    'media.tasteLean': (args) => (personal(), media.tasteLean(args?.items)),
    'media.syncAccountSaves': (args) => (personal(), media.syncAccountSaves(args.force === true)),
    'media.accountBookmark': (args) => (personal(), media.accountBookmark(sid(args), text(args.postId, 'postId'), args.on)),
    'media.prefs': () => (personal(), media.prefs()),
    'media.hide': (args) => (personal(), media.hide(typeof args.sourceId === 'string' ? args.sourceId : '', args.group, args.on)),
    'media.setPrefs': (args) => (personal(), media.setPrefs(args)),
    'media.setHomeFeed': (args) => (personal(), media.setHomeFeed(typeof args.sourceId === 'string' ? args.sourceId : '', args)),
    'media.durations': (args) => (personal(), media.durationsOf(sid(args), args.ids)),
    'media.genres': (args) => (personal(), media.genres(args?.refresh === true, { compact: args?.compact, since: args?.since })),
    'media.genreMerge': (args) => (personal(), media.genreMerge(args?.from, args?.into ?? null)),
    'media.genreMerged': (args) => (personal(), media.genreMergedInto(args?.key)),
    'media.image': (args) => media.image(sid(args), args.url),
    // The bot check a gallery request just hit (else the source's site), in the visible check screen.
    'media.verify': async (args) => {
      const id = sid(args);
      const site = (await media.sources()).find((s) => s.id === id)?.site;
      const recent = mediaChallenge && Date.now() - mediaChallenge.at < 10 * 60_000 ? mediaChallenge.url : null;
      const url = recent ?? site;
      if (!url) throw Object.assign(new Error('This gallery source is not installed'), { code: 'NOT_FOUND' });
      const passed = await platform.solveChallenge(url);
      if (passed) mediaChallenge = null;
      return { passed };
    },
    'media.follow': (args) => media.follow(sid(args), args.group, args.on),
    'media.home': (args) => (personal(), media.home(args?.type, args?.all === true)),
    'media.homeFeed': (args) => (personal(), media.homeFeed(sid(args), args.type, args.page, { lane: args.lane, refresh: args.refresh, grid: args.grid, counts: args.counts })),
    'media.followNew': (args) => (personal(), media.followNew(sid(args), args.group, args.type)),
    'media.markSeen': (args) => (personal(), media.markSeen(sid(args), args.group)),
    'manga.sources': () => mw(() => (personal(), manga.sources())),
    'manga.icons': () => mw(() => (personal(), Promise.resolve(manga.icons()))),
    'manga.add': (args) => mw(() => (personal(), manga.add(args))),
    'manga.remove': (args) => mw(() => manga.remove(sid(args))),
    'manga.filters': (args) => mw(() => manga.filters(sid(args))),
    // Browse's merged home asks with background: its page renders wait behind the screens the owner opened.
    'manga.list': (args) => mw(() => manga.tracked(sid(args), args.background === true ? 'background' : 'user', () => manga.list(args))),
    'manga.details': (args) => mw(() => manga.tracked(sid(args), 'user', () => manga.details(sid(args), args.manga))),
    // The count filter's background counting (src/ui/discover/count-cache.ts) renders behind the screens the owner opened.
    'manga.chapters': (args) => mw(() => manga.tracked(sid(args), args.background === true ? 'background' : 'user', () => manga.chapters(sid(args), args.manga))),
    'manga.pages': (args) => mw(() => manga.tracked(sid(args), 'user', () => manga.pages(sid(args), args.manga, args.chapter))),
    // Idle prefetch asked by the screens (lowest priority, outside the user lanes; net/prefetch.ts).
    'manga.prefetch': (args) => mw(() => manga.prefetch(args)),
    'manga.image': (args) => mw(() => manga.image(sid(args), args.url, args.headers, args.fallback)),
    'manga.verify': (args) => mw(() => manga.tracked(sid(args), 'user', () => manga.verify(sid(args), args.url))),
    'manga.library.get': () => mw(() => (personal(), manga.libraryGet())),
    'manga.library.add': (args) => mw(() => manga.libraryAdd(sid(args), args.manga, args.categories)),
    'manga.library.remove': (args) => mw(() => manga.libraryRemove(sid(args), args.key)),
    'manga.library.setCategory': (args) => mw(() => manga.setCategory(sid(args), args.key, args.categories)),
    'manga.library.setCategories': (args) => mw(() => (personal(), manga.setCategories(args?.categories))),
    'manga.progress.set': (args) => mw(() => (sid(args), manga.progressSet(args))),
    'manga.progress.mark': (args) => mw(() => manga.progressMark(sid(args), args.key, args.chapters, args.read === true)),
    'manga.progress.get': (args) => mw(() => manga.progressGet(sid(args), args.key)),
    'manga.bookmarks.set': (args) => mw(() => manga.bookmarksSet(sid(args), args.key, args.chapterKeys, args.bookmarked === true)),
    'manga.migrate': (args) => mw(() => (personal(), manga.tracked(typeof args?.to?.sourceId === 'string' ? args.to.sourceId : '', 'user', () => manga.migrate(args)))),
    'manga.migrateUndo': (args) => mw(() => (personal(), manga.migrateUndo(args))),
    'manga.clearCheck': (args) => mw(() => manga.clearCheck(sid(args))),
    'manga.probe': (args) => mw(() => manga.probe(sid(args))),
    'manga.history.list': (args) => mw(() => (personal(), manga.historyList(args?.limit))),
    'manga.history.remove': (args) => mw(() => (personal(), manga.historyRemove(args))),
    'manga.updates.list': (args) => mw(() => (personal(), manga.updatesList(args?.limit))),
    // Pull to refresh: the same check as the background run, every series now (state kept so the next run goes on from here).
    'manga.updates.check': () =>
      mw(async () => {
        personal();
        const r = await manga.runUpdateCheck(await sectionRunOpts('manga'));
        await recordRun('manga', r, { fullPass: true, notify: false });
        return { checked: r.checked, newChapters: r.newItems, failed: r.failed };
      }),
    'manga.import.tachimanga': () => mw(() => (personal(), manga.importTachimanga())),
    'manga.downloads.list': () => md((d) => d.list()),
    'manga.downloads.series': (args) => md((d) => (sid(args), d.series(args.sourceId, args.key))),
    'manga.downloads.add': (args) => md((d) => (sid(args), d.add(args))),
    'manga.downloads.start': (args) => md((d) => d.start(args)),
    'manga.downloads.recover': (args) => md((d) => d.recover(args?.active)),
    'manga.downloads.progress': (args) => md((d) => d.progress(args?.id, args?.saved, args?.bytes)),
    'manga.downloads.fill': (args) => md((d) => d.fill(args?.id)),
    'manga.downloads.finish': (args) => md((d) => d.finish(args)),
    'manga.downloads.pause': (args) => md((d) => d.pause(args?.ids)),
    'manga.downloads.resume': (args) => md((d) => d.resume(args?.ids)),
    'manga.downloads.retry': (args) => md((d) => d.retry(args?.ids)),
    'manga.downloads.cancel': (args) => md((d) => d.cancel(args?.ids)),
    'manga.downloads.reorder': (args) => md((d) => d.reorder(args?.ids)),
    'manga.downloads.delete': (args) => md((d) => d.remove(args)),
    // Not saved (or no downloads yet): null without loading the engine, so the reader streams at once.
    'manga.downloads.local': (args) => mw(async () => (sid(args), dlIdle() ? null : (await mangaDl()).local(args.sourceId, args.key, args.chapterKey))),
    'manga.downloads.image': (args) => md((d) => d.image(args?.id, args?.name)),
    'manga.downloads.settings': (args) => md((d) => d.settings(args)),
    'anime.sources': () => aw((a) => a.sources()),
    'anime.icons': () => aw((a) => Promise.resolve(a.icons())),
    'anime.add': (args) => aw((a) => a.add(args)),
    'anime.remove': (args) => aw((a) => a.remove(sid(args))),
    'anime.home': (args) => aw((a) => a.home(sid(args))),
    'anime.list': (args) => aw((a) => (sid(args), a.list(args))),
    'anime.schedule': (args) => aw((a) => a.schedule(sid(args), args.week)),
    'anime.details': (args) => aw((a) => a.details(sid(args), args.key)),
    'anime.franchise': (args) => aw((a) => a.franchise(sid(args), args.key)),
    'anime.groupsOf': (args) => aw((a) => a.groupsOf(args?.refs)),
    'anime.prefetch': (args) => aw((a) => a.prefetch(args)),
    'anime.episodes': (args) => aw((a) => a.episodes(sid(args), args.key)),
    'anime.streams': (args) => aw((a) => (sid(args), a.streams(args))),
    'anime.subtitle': (args) => aw((a) => a.subtitle(sid(args), args.url, args.headers)),
    'anime.thumbnails': (args) => aw((a) => a.thumbnails(sid(args), args.url, args.headers)),
    'anime.library.get': () => aw((a) => a.libraryGet()),
    'anime.library.add': (args) => aw((a) => a.libraryAdd(sid(args), args.entry, args.list)),
    'anime.library.setList': (args) => aw((a) => a.setList(sid(args), args.key, args.list)),
    'anime.library.setLists': (args) => aw((a) => a.setLists(args?.lists, args?.moveTo)),
    'anime.library.remove': (args) => aw((a) => a.libraryRemove(sid(args), args.key)),
    'anime.progress.set': (args) => aw((a) => (sid(args), a.progressSet(args))),
    'anime.progress.get': (args) => aw((a) => a.progressGet(sid(args), args.key)),
    'anime.progress.mark': (args) => aw((a) => a.progressMark(sid(args), args.key, args.episodes, args.watched === true)),
    'anime.bookmarks.set': (args) => aw((a) => a.bookmarksSet(sid(args), args.key, args.episodes, args.bookmarked === true)),
    'anime.migrate': (args) => aw((a) => a.migrate(args)),
    'anime.history.list': (args) => aw((a) => a.historyList(args?.limit)),
    'anime.history.remove': (args) => aw((a) => a.historyRemove(args)),
    'anime.updates.list': (args) =>
      aw(async (a) => {
        const refresh = args?.refresh === true;
        const opts = await sectionRunOpts('anime');
        return a.updates(refresh, refresh ? { ...opts, onRun: (r) => void recordRun('anime', r, { fullPass: true, notify: false }) } : opts);
      }),
    'anime.updates.check': () =>
      aw(async (a) => {
        const opts = await sectionRunOpts('anime');
        return a.checkNow({ ...opts, onRun: (r) => void recordRun('anime', r, { fullPass: true, notify: false }) });
      }),
    'anime.prefs.get': (args) => aw((a) => a.prefsGet(sid(args), args.key)),
    'anime.prefs.set': (args) => aw((a) => a.prefsSet(sid(args), args.key, args.prefs)),
    'anime.settings.get': () => aw((a) => a.settings()),
    'anime.settings.set': (args) => aw((a) => a.setSettings(args)),
    'anime.sources.disabled': () => (personal(), animeOff.disabled()),
    'anime.sources.setEnabled': (args) => animeOff.setEnabled(sid(args), args.on),
    'manga.sources.disabled': () => (personal(), mangaOff.disabled()),
    'manga.sources.setEnabled': (args) => mangaOff.setEnabled(sid(args), args.on),
    'manga.trial.verdicts': () => (personal(), mangaTrial.get()),
    'manga.trial.set': async (args) => {
      personal();
      const id = sid(args);
      const verdicts = await mangaTrial.set(id, args.verdict);
      const disabled = args.verdict === null ? await mangaOff.disabled() : await mangaOff.setEnabled(id, args.verdict === 'keep');
      return { verdicts, disabled };
    },
    'manga.browseTabs.get': () => (personal(), mangaTabs.get()),
    'manga.browseTabs.set': (args) => (personal(), mangaTabs.set(args)),
    'anime.downloads.list': () => aw((a) => a.downloads.list()),
    'anime.downloads.add': (args) => aw((a) => a.downloads.add(args)),
    'anime.downloads.start': (args) => aw((a) => a.downloads.start(args?.id)),
    'anime.downloads.progress': (args) => aw((a) => a.downloads.progress(args?.id, args?.progress, args?.bytes)),
    'anime.downloads.finish': (args) => aw((a) => a.downloads.finish(args)),
    'anime.downloads.pause': (args) => aw((a) => a.downloads.pause(args?.ids)),
    'anime.downloads.resume': (args) => aw((a) => a.downloads.resume(args?.ids, args?.running)),
    'anime.downloads.remove': (args) => aw((a) => a.downloads.remove(args?.ids)),
    'anime.downloads.local': (args) => aw((a) => a.downloads.local(args?.sourceId, args?.key, args?.episode)),
    // Auto-download (update checks call it, or AnimeService.animeAutoDownloadNew) and delete after watched.
    'anime.downloads.autoNew': (args) => aw((a) => a.downloads.autoNew(args)),
    'anime.downloads.sweep': (args) => aw((a) => a.downloads.sweep(args)),
    // More › Developer › WebAssembly Probe: can this JavaScriptCore run Aidoku sources? Core context + a fresh one.
    'diagnostics.wasmProbe': () =>
      wasmProbeReport({
        now: () => platform.now(),
        ...(typeof host.wasmProbe === 'function' ? { native: (cb: Parameters<NonNullable<typeof host.wasmProbe>>[0]) => host.wasmProbe?.(cb) } : {}),
        write: (p, t) => platform.local.writeText(p, t),
        mkdirp: (d) => platform.local.mkdirp(d),
        log: (l, m) => platform.log(l, m),
      }),
    'v2.storage': () => {
      const { synced, local } = platform;
      const kind: StorageKind = synced.isSynced ? 'icloud' : synced.root === local.root ? 'device' : 'documents';
      return Promise.resolve({ kind });
    },
    'ota.status': () => Promise.resolve(ota ? ota.status() : null),
    'ota.check': async (args) => {
      if (!ota) return { status: 'not-configured' as const, message: 'Web updates are not part of this build.' };
      // The home server or the PC first (seconds), then GitHub; whichever staged the newest bundle wins (ota.ts keeps
      // only newer ones).
      const lan = ota.privateConfigured ? await ota.checkPrivate({ now: Date.now() }) : null;
      const github = await ota.check({ force: args?.force === true, now: Date.now() });
      if (github.status === 'staged') return github;
      if (lan?.status === 'staged') return lan;
      return github.status === 'not-configured' && lan ? lan : github;
    },
    'ota.restart': () => {
      if (typeof host.ui.quitApp !== 'function') return Promise.resolve({ quitting: false });
      host.ui.quitApp();
      return Promise.resolve({ quitting: true });
    },
    'ota.setSource': async (args) => {
      if (!ota) throw Object.assign(new Error('Web updates are not part of this build.'), { code: 'UNAVAILABLE' });
      const url = typeof args?.url === 'string' ? args.url : '';
      const problem = lanSourceProblem(url);
      if (problem) throw Object.assign(new Error(`Private updates: ${problem}`), { code: 'INVALID_ARGS' });
      // A link can come from any app or page: the owner says yes first (a manifest still has to verify with the PC key).
      const pick = await new Promise<number>((resolve) =>
        host.ui.alert(
          JSON.stringify({
            title: 'Private Updates From Your PC?',
            message: `TachiNovel will check your PC at ${lanSourceLabel(url) ?? '?'} for signed app updates while you are on home Wi-Fi. Only updates signed by your PC are installed. Turn it off any time in More › About › App Update.`,
            actions: [{ title: 'Turn On', destructive: false }],
            cancel: 'Cancel',
          }),
          (err, index) => resolve(err ? -1 : (index ?? -1)),
        ),
      );
      if (pick !== 0) return { on: ota.lanConfigured };
      ota.setLanSource(url);
      lanPoller?.changed();
      return { on: true };
    },
    'ota.lan': (args) => {
      if (!ota) return Promise.resolve({ on: false });
      if (args?.on === false) ota.clearLanSource();
      lanPoller?.changed();
      return Promise.resolve({ on: ota.lanConfigured });
    },
    'ota.apply': async () => {
      if (!ota) return { switching: false, message: 'Web updates are not part of this build.' };
      if (!ota.pending()) return { switching: false, message: 'No update is waiting.' };
      // The switch restarts the core: write what this one holds first (WebBundle.swift also asks for app.background).
      await app.flush().catch(() => undefined);
      return ota.applyNow();
    },
  };
  const table: Record<string, AnyHandler | undefined> = { ...v1, ...(v2 as unknown as Record<string, AnyHandler>), ...backupCalls };
  // Self-healing sources (src/core/heal, src/ui/heal): the update checks' skip lists, the gone-series queue, and the
  // hidden web view on a source's own page (cookies kept) before the UI ever asks for a visible site check.
  const healCalls: Record<string, (args: never) => Promise<unknown>> = {
    'library.checkUpdates': (args: unknown) => updateCheckSkipping(args),
    'heal.skip.set': (args: { section?: unknown; ids?: unknown } | undefined) => heal.setSkipped(args?.section, args?.ids),
    'heal.signals.take': () => heal.take(),
    // A quiet re-test that never answers from a cache (a source that is down must not look fine).
    'heal.probe': async (args: { section?: unknown; sourceId?: unknown } | undefined): Promise<{ ok: true }> => {
      const id = typeof args?.sourceId === 'string' ? args.sourceId : '';
      if (!id) throw Object.assign(new Error('sourceId is required'), { code: 'INVALID_ARGS' });
      if (args?.section === 'ero') return (personal(), media.probe(id));
      if (args?.section === 'manga') return mw(() => (personal(), manga.probe(id)));
      // Web Novels: the plugin's first Popular page, straight from the site (not counted as the source being used).
      await (await app.services.sources.adapter(id, 'background')).popular(1, { latest: false });
      return { ok: true };
    },
    'heal.clearCheck': async (args: { section?: unknown; sourceId?: unknown } | undefined): Promise<{ ran: boolean }> => {
      const id = typeof args?.sourceId === 'string' ? args.sourceId : '';
      if (!id || !platform.browserFetch) return { ran: false };
      let url: string | undefined;
      if (args?.section === 'novels') url = app.services.sources.get(id)?.site;
      else if (args?.section === 'ero' && __FLAVOR__ === 'personal') {
        const site = (await media.sources()).find((s) => s.id === id)?.site;
        const recent = mediaChallenge && Date.now() - mediaChallenge.at < 60 * 60_000 ? mediaChallenge.url : undefined;
        const host = (u: string | undefined): string => /^https?:\/\/([^/?#]+)/i.exec(u ?? '')?.[1]?.toLowerCase() ?? '';
        url = recent && site && host(recent) === host(site) ? recent : site;
      } else if (args?.section === 'manga' && __FLAVOR__ === 'personal') return mw(() => manga.clearCheck(id));
      if (!url || !/^https:\/\//i.test(url)) return { ran: false };
      // Passed: the page answered and shows no check any more (its cookies are now the HTTP session's).
      const ok = await platform.browserFetch(url, { settleMs: MANGA_COOKIE_SETTLE_MS }).then(
        (r) => r.status < 400 && !challengeProvider({ status: r.status, headers: r.headers, body: r.body }),
        () => false,
      );
      if (ok && args?.section === 'ero') mediaChallenge = null;
      platform.log('info', `heal: hidden check for ${maskUrls(url)} ${ok ? 'passed' : 'still blocked'}`);
      return { ran: ok };
    },
  };
  Object.assign(table, healCalls);
  // Top Rated lists and More Like This (src/core/meta, src/ui/recs): AniList, personal flavor only, a day's cache.
  if (__FLAVOR__ === 'personal') {
    const rate = new RateGroup(() => platform.now(), host.timers, { memory: net.memory, gate: net.gate });
    rate.setHint(META_RATE);
    const meta = new MetaService({
      results: net.results,
      rate,
      post: async (url, body, headers, timeoutMs) => {
        const r = await platform.http.request({ url, method: 'POST', headers: { 'User-Agent': IPHONE_SAFARI_UA, ...headers }, body, timeoutMs }).catch((err: unknown) => {
          throw toNetworkError(err, url);
        });
        return { status: r.status, url: r.url, text: r.body, headers: r.headers };
      },
    });
    Object.assign(table, meta.handlers());
  }
  // The ERO, Manhwa and Anime queues run here (screen off too) when the native side lets the core drive its
  // downloaders; they start a moment after launch, each only when it has a queue.
  if (__FLAVOR__ === 'personal' && (transfers || animeNative)) {
    const live = createCoreRunners({
      host,
      timers: { set: (ms, fn) => host.timers.set(ms, fn), clear: (id) => host.timers.clear(id as number) },
      transfers,
      animeNative,
      table,
      activity: downloadActivity,
      foreground,
      local: platform.local,
      folder: fps60Folder(host.fs, host.info.localRoot),
      netLevel: () => net.level(),
      log: (level, message) => platform.log(level, message),
      now: () => platform.now(),
      mangaInUse: () => !dlIdle(),
      animeInUse: () => animeService !== null || platform.local.exists('anime/downloads.json'),
      wakeManga: async () => (dlEngine ? (await dlEngine).wake() : 0),
      wakeAnime: async () => (animeService ? (await animeService).downloads.wake() : 0),
    });
    runners = live;
    host.timers.set(1200, () => void live.start().catch((err: unknown) => platform.log('warn', `Downloads didn't start: ${errorMessage(err)}`)));
  }
  // Home server: its calls, a sync after library / progress changes, chapters of library novels read from it first.
  if (vault) {
    Object.assign(table, vault.handlers, {
      // Named here too (tests/native-contracts.test.ts): the pairing link the Swift hands over when a
      // tachinovel://vault?url=…&code=… link opens the app (SceneDelegate.swift).
      'vault.pairLink': (args: unknown) => (vault.handlers['vault.pairLink'] as (a: unknown) => Promise<unknown>)(args),
    });
    // Pairing turns on web updates from the home server (ota/vault-source.ts) and unpairing turns them off: check now.
    for (const method of ['vault.pair', 'vault.pairLink', 'vault.unpair']) {
      const fn = table[method];
      if (fn)
        table[method] = async (a: never) => {
          try {
            return await fn(a);
          } finally {
            lanPoller?.changed();
          }
        };
    }
    const watch: Record<string, 'library' | 'progress' | 'downloads'> = {
      'library.add': 'library',
      'library.remove': 'library',
      'library.setCategories': 'library',
      'progress.save': 'progress',
      'progress.markRead': 'progress',
      'library.markRead': 'progress',
      'manga.library.add': 'library',
      'manga.library.remove': 'library',
      'manga.library.setCategory': 'library',
      'manga.progress.set': 'progress',
      'manga.progress.mark': 'progress',
      'manga.downloads.add': 'downloads',
      'media.save': 'library',
    };
    for (const [method, kind] of Object.entries(watch)) {
      const fn = table[method];
      if (fn) table[method] = async (a: never) => {
        const r = await fn(a);
        vault.changed(kind);
        return r;
      };
    }
    const chapters = app.services.chapters;
    const siteChapter = chapters.fetchChapter.bind(chapters);
    chapters.fetchChapter = async (key, pluginId, chapterPath, title, cacheIt, lane) => (await vault.novelChapter(key, chapterPath, lane === 'interactive' ? 'interactive' : 'background').catch(() => null)) ?? siteChapter(key, pluginId, chapterPath, title, cacheIt, lane);
    if (host.info.launchReason === 'ui') vault.start();
    transfers?.on('foreground', () => vault.foreground());
  }
  // App builds whose core can't drive the native downloaders: the page runs those queues.
  table['downloads.runner'] ??= () => Promise.resolve({ gallery: false, manga: false, anime: false });
  // App signing (src/core/signing.ts): when the sideload stops opening, from the app's profile and the home server.
  Object.assign(table, createSigningCalls({ host, server: vault ? () => vault.altserverStatus() : null, now: () => Date.now() }));


  async function handle(requestJson: string): Promise<string> {
    let env: RequestEnvelope;
    try {
      env = JSON.parse(requestJson) as RequestEnvelope;
    } catch {
      return fail(0, Object.assign(new Error('Malformed request'), { code: 'INVALID_ARGS' }));
    }
    const id = typeof env.id === 'number' ? env.id : 0;
    const fn = typeof env.method === 'string' ? table[env.method] : undefined;
    if (!fn) return fail(id, Object.assign(new Error(`Unknown method ${String(env.method)}`), { code: 'UNKNOWN_METHOD' }));
    // Reading or playing now: the automatic 60 fps recheck holds back (media/fps60-auto.ts ACTIVE_METHODS).
    runners?.acted(String(env.method));
    // An explicit refresh (pull to refresh, Refresh buttons): every cached page is asked again (with its validators,
    // so an unchanged page costs a 304), never answered from the short fresh window.
    const a = env.args as { refresh?: unknown; force?: unknown } | null | undefined;
    if (a && typeof a === 'object' && (a.refresh === true || a.force === true) && /^(media|manga|anime)\./.test(String(env.method))) {
      net.cache.markAllStale();
      net.results.markAllStale();
      net.prefetch.cancel();
    }
    // Settings › Storage › Clear cache also drops the saved source pages (net/http).
    if (env.method === 'storage.clear' && (env.args as { category?: unknown } | null)?.category === 'cache') {
      net.cache.clear();
      net.results.clear();
    }
    try {
      let result = await fn(env.args as never);
      // Saved source pages and parsed results count as Cache (Settings › Storage), and Clear cache empties them (above).
      if (env.method === 'storage.usage' || env.method === 'storage.clear') {
        const u = result as { bytes?: Record<string, number> } | null;
        if (u?.bytes && typeof u.bytes.cache === 'number') result = { ...u, bytes: { ...u.bytes, cache: u.bytes.cache + net.cache.diskBytes() + net.results.diskBytes() } };
      }
      // A check passed in the verify sheet: hosts blocked by a check take requests again at once (not at the next probe).
      if (/^(media|manga|anime)\.verify$/.test(String(env.method)) && (result as { passed?: unknown } | null)?.passed !== false) net.gate.clear();
      // The UI booted from the new free-sideload layout: its old copies may go at the next launch.
      if (env.method === 'app.boot') {
        platform.layout?.confirm();
        ota?.confirmBoot(Date.now());
      }
      return respond(id, result);
    } catch (err) {
      return fail(id, err);
    }
  }

  return { app, platform, handle };
}
