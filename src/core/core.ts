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
import { IPHONE_SAFARI_UA } from '@v1/plugin-host/net.ts';
import { errorMessage, toBridgeError } from '@v1/script/lib/errors.ts';
import { novelKeyString, type ChapterMeta } from '@v1/shared/contracts/domain.ts';
import type { MethodHandlers, RequestEnvelope, ResponseEnvelope } from '@v1/shared/contracts/protocol.ts';
import { reportAutoDownloads } from './auto-audio.ts';
import { deepLinkProblem } from './deep-link.ts';
import { clearReports, type DiagnosticSummary, exportReports, listReports, recordPayload } from './diagnostics/metrickit.ts';
import { voiceEndEntry, type VoiceEndLevel } from './diagnostics/voice-end.ts';
import type { NativeHost } from './native-api.ts';
import { htmlToBlocks, validateLexicon, type Lexicon } from '@v1tts/frontend.ts';
import { emptyLexiconStore, lexiconsFor, paragraphMapper, speechScript, type LexiconStore, type SpeechScript } from './narration/speech-script.ts';
import { htmlEmphasis, narrationScript, type NarrationParagraph } from './narration/text.ts';
import { pcImport, validatePcDrop, type PcImportResult } from './narration/pc-voice.ts';
import { pcSyncState, type PcSyncState } from './pc-sync.ts';
import { createNativePlatform, type NativePlatform } from './platform.ts';
import { createGatedLoader, jsPluginsAllowed } from './sources/gate.ts';
import { type CheckResult, Ota } from './ota/ota.ts';
import type { GroupKind, MediaFilters, MediaGroupRef, MediaPage, MediaPost, MediaPostDetail, MediaStream, PostFilter } from './media/contract.ts';
import type { MangaMethods } from './manga/contract.ts';
import { MangaService, mangaWireError } from './manga/service.ts';
import { bytesToBase64 } from './manga/aidoku/package.ts';
import { base64ToBytes as b64Bytes, utf8Decode, utf8Encode } from './media/host.ts';
import { wasmProbeReport } from './manga/wasm-probe.ts';
import type { MangaHostLib } from './lazy/manga-host.ts';
import type { AnimeMethods } from './anime/contract.ts';
import type { AnimeService } from './anime/service.ts';
import type { AnimeHostLib } from './lazy/anime-host.ts';
import { animeWireError } from './anime/wire.ts';
import { type FollowEntry, type GenresResult, type HistoryEntry, type MediaHostLib, type MediaListPage, type ListPage, type MixPage, type MixPart, type MediaPrefs, type SavedEntry, type HiddenEntry, type DownloadEntry, type EnhanceJob, MediaService, type MediaSourceInfo } from './media/service.ts';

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
  /** BGAppRefreshTask: check library updates within the time budget, then flush. */
  'updates.backgroundCheck': { args: { budgetMs?: number }; result: { newChapters: number; checked: boolean } };
  /** App moved to background: flush debounced state now (native holds a background task assertion). */
  'app.background': { args: void; result: void };
  /** tachinovel://open?… deep link while running → v1's `app.deepLink` event (installed sources only). */
  'app.openLink': { args: { pluginId: string; novelPath: string; chapterPath?: string }; result: { delivered: boolean } };
  /** MetricKit payload JSON from MetricDiagnostics.swift: stored on the device and logged (diagnostics/metrickit.ts). */
  'diagnostics.metricPayload': { args: { json: string }; result: { added: number } };
  /** How the last run ended, in plain words (VoiceRun.swift, the voices' crash sentinels): one log line (diagnostics/voice-end.ts). */
  'diagnostics.voiceEnd': { args: { message: string; level?: VoiceEndLevel }; result: void };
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
  /** Browse › Galleries (personal flavor, media/service.ts): installed media sources. */
  'media.sources': { args: void; result: MediaSourceInfo[] };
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
  'media.post': { args: { sourceId: string; postId: string; peek?: boolean }; result: MediaPostDetail & { position?: number; duration?: number; following: string[]; saved: boolean } };
  /** My Saved list; with offset/limit one page of it (no args = all of it, as before). */
  'media.saved': { args: { offset?: number; limit?: number } | undefined; result: SavedEntry[] };
  /** Saved as "sourceId|postId" keys + count (no post data): ~8x smaller than media.saved. */
  'media.savedKeys': { args: void; result: { keys: string[]; count: number } };
  /** Which of these "sourceId|postId" keys are saved (tiles on screen, at most 2000). */
  'media.savedHas': { args: { keys: string[] }; result: string[] };
  'media.lengths': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  'media.downloads': { args: void; result: DownloadEntry[] };
  'media.downloadAdd': { args: { sourceId: string; post: MediaPost; id: string; files: { name: string; kind: 'photo' | 'video'; bytes: number }[] }; result: DownloadEntry };
  'media.downloadRemove': { args: { id: string }; result: { removed: boolean } };
  'media.downloadUpdate': {
    args: { id: string; name: string; bytes?: number; width?: number; height?: number; fps?: number; enhanced?: '4k' | '1440p' | null; fpsKept?: boolean };
    result: { updated: boolean; entry?: DownloadEntry };
  };
  'media.enhanceQueue': { args: void; result: EnhanceJob[] };
  /** The source's declared request pacing (its adapter's `rate`), for the download queue's per-host lanes. */
  'media.sourceRate': { args: { sourceId: string }; result: { maxConcurrent?: number; minGapMs?: number } };
  'media.setEnhanceQueue': { args: { jobs: EnhanceJob[] }; result: EnhanceJob[] };
  /** count = Saved's size after it, key = the post's "sourceId|postId" (no need to re-read media.saved). */
  'media.save': { args: { sourceId: string; post: MediaPost; on: boolean }; result: { saved: boolean; count: number; key: string } };
  'media.accountBookmark': { args: { sourceId: string; postId: string; on: boolean }; result: { saved: boolean } };
  'media.syncAccountSaves': { args: { force?: boolean }; result: { added: number } };
  'media.video': { args: { sourceId: string; ref: string }; result: MediaStream };
  /** A video position; written batched. quiet: true = no other screen changed (don't broadcast a state refresh). */
  'media.progress': { args: { sourceId: string; postId: string; position: number; duration?: number }; result: { quiet: true } };
  'media.history': { args: void; result: HistoryEntry[] };
  'media.history.clear': { args: { sourceId?: string; postId?: string } | undefined; result: { removed: number } };
  'media.follows': { args: void; result: FollowEntry[] };
  'media.verify': { args: { sourceId: string }; result: { passed: boolean } };
  'media.image': { args: { sourceId: string; url: string }; result: { type: string; base64: string } };
  'media.prefs': { args: void; result: MediaPrefs };
  'media.hide': { args: { sourceId: string; group: MediaGroupRef; on: boolean }; result: HiddenEntry[] };
  'media.setPrefs': { args: Partial<MediaPrefs>; result: MediaPrefs };
  'media.durations': { args: { sourceId: string; ids: string[] }; result: Record<string, number> };
  /** compact: categories carry memberKeys only; since: the version held (unchanged → { unchanged: true }, empty lists). */
  'media.genres': { args: { refresh?: boolean; compact?: boolean; since?: string } | undefined; result: GenresResult };
  'media.follow': { args: { sourceId: string; group: MediaGroupRef; on: boolean }; result: { following: boolean } };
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
  const app = await createApp({
    platform,
    buildVersion: opts.build,
    loadPluginHost: createGatedLoader(platform),
    solveChallenge: (url) => platform.solveChallenge(url),
    flushLogs: () => platform.flushLogs({ mirror: false }),
  });
  app.attachEvents((event, payload) => host.emit(event, JSON.stringify(payload ?? null)));
  // "Include Audio in Auto-Download": native hears which chapters v1's smart downloads queued (auto-audio.ts).
  reportAutoDownloads(app, (event, payload) => host.emit(event, JSON.stringify(payload)));

  // Web updates: personal flavor only; the store flavor compiles all of it out (App Store rules).
  const ota =
    __FLAVOR__ === 'personal' ? new Ota(host, platform, { flavor: __FLAVOR__, version: __BUILD_VERSION__, builtAt: __BUILD_TIME__, now: Date.now() }) : null;
  if (ota) {
    try {
      ota.reconcile();
    } catch (err) {
      platform.log('warn', `Web update state: ${errorMessage(err)}`);
    }
    // A quiet check once the app has settled (paced to every 6 h; a launch for background work skips it).
    if (host.info.launchReason === 'ui') host.timers.set(20_000, () => void ota.check({ now: Date.now() }));
  }

  const v1 = app.handlers as unknown as Record<string, AnyHandler>;

  // Browse › Galleries: personal flavor only (the store flavor refuses every media.* call).
  let mediaChallenge: { url: string; at: number } | null = null;
  // Sites behind a bot check: the hidden browser passes automatic checks (and copies its cookies so later
  // requests pass directly); a check that needs a person throws CLOUDFLARE and media.verify shows it.
  const siteGet = async (url: string, headers: Record<string, string>, body?: string): Promise<{ status: number; url: string; text: string; headers: Record<string, string> }> => {
    const req = { url, headers: { 'User-Agent': IPHONE_SAFARI_UA, ...headers }, ...(body !== undefined ? { method: 'POST' as const, body } : {}) };
    let r = await platform.http.request(req);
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
  const media = new MediaService({
    local: platform.local,
    synced: platform.synced,
    loadLib: () => platform.importLazyModule<MediaHostLib>('media-host'),
    get: siteGet,
    getBytes: async (url, headers) => {
      const r = await platform.http.requestBytes({ url, headers: { 'User-Agent': IPHONE_SAFARI_UA, ...headers } });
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
  // Manhwa: personal flavor only. Sources of every kind (Aidoku WASM packages, our JS adapters; PC later) run in the
  // lazy manga-host bundle; library/progress/history follow iCloud like the novel library.
  const manga = new MangaService({
    local: platform.local,
    synced: platform.synced,
    loadLib: () => platform.importLazyModule<MangaHostLib>('manga-host'),
    get: siteGet,
    getBytes: async (req) => {
      const method = req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE' || req.method === 'HEAD' ? req.method : 'GET';
      const r = await platform.http.requestBytes({
        url: req.url,
        method,
        headers: { 'User-Agent': IPHONE_SAFARI_UA, ...req.headers },
        ...(req.body !== undefined ? { body: req.body } : {}),
        ...(req.timeoutMs ? { timeoutMs: req.timeoutMs } : {}),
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
    warmBrowser: async (url) => {
      if (!platform.browserFetch) throw new Error('no browser fetch');
      await platform.browserFetch(url);
    },
    solveChallenge: (url) => platform.solveChallenge(url),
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
  });
  // Anime: personal flavor only. The whole engine (service, adapter host, subtitle conversion) lives in the lazy
  // anime-host bundle, built on first use; library/progress/history/prefs/settings follow iCloud like manga.
  let animeService: Promise<AnimeService> | null = null;
  const anime = (): Promise<AnimeService> => {
    animeService ??= platform.importLazyModule<AnimeHostLib>('anime-host').then((lib) =>
      lib.createAnimeService({
        local: platform.local,
        synced: platform.synced,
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
      throw mangaWireError(err);
    }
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
      const check = v1['library.checkUpdates'] as (a: unknown) => Promise<{ newChapters: number }>;
      const timedOut = platform.sleep(budget).then(() => null);
      const result = await Promise.race([check({}).catch(() => null), timedOut]);
      if (ota) await Promise.race([ota.check({ now: Date.now() }), platform.sleep(5000)]);
      await app.flush();
      return result ? { newChapters: result.newChapters, checked: true } : { newChapters: 0, checked: false };
    },
    'app.background': async () => {
      await app.flush();
      // Gallery sources write their batched state (rate budgets, caches); at most 2 s.
      await Promise.race([media.background(), platform.sleep(2000)]).catch(() => undefined);
      await platform.flushLogs();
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
      if (added > 0) await platform.flushLogs({ mirror: false });
      return { added };
    },
    'diagnostics.voiceEnd': async (args) => {
      const entry = voiceEndEntry(args);
      if (!entry) throw Object.assign(new Error('message is required'), { code: 'INVALID_ARGS' });
      platform.log(entry.level, entry.message);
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
    'media.post': (args) => media.post(sid(args), text(args.postId, 'postId'), args.peek === true),
    'media.feed': (args) => media.feed(sid(args), text(args.feedId, 'feedId'), args.page, args.filter, args.filters, args.lane),
    'media.video': (args) => media.video(sid(args), text(args.ref, 'ref')),
    'media.progress': (args) => media.progress(sid(args), text(args.postId, 'postId'), args.position, args.duration),
    'media.history': () => (personal(), media.history()),
    'media.history.clear': (args) => (personal(), media.clearHistory(typeof args?.sourceId === 'string' ? args.sourceId : undefined, typeof args?.postId === 'string' ? args.postId : undefined)),
    'media.follows': () => (personal(), media.follows()),
    'media.saved': (args) => (personal(), media.saved(args ?? undefined)),
    'media.lengths': (args) => (personal(), media.lengths(sid(args), args.ids)),
    'media.downloads': () => (personal(), media.downloads()),
    'media.downloadAdd': (args) => (personal(), media.downloadAdd(sid(args), args.post, args.id, args.files)),
    'media.downloadRemove': (args) => (personal(), media.downloadRemove(args.id)),
    'media.downloadUpdate': (args) => (personal(), media.downloadUpdate(args.id, args.name, args)),
    'media.enhanceQueue': () => (personal(), media.enhanceQueue()),
    'media.sourceRate': (args) => (personal(), media.sourceRate(sid(args))),
    'media.setEnhanceQueue': (args) => (personal(), media.setEnhanceQueue(args.jobs)),
    'media.save': (args) => (personal(), media.save(sid(args), args.post, args.on)),
    'media.syncAccountSaves': (args) => (personal(), media.syncAccountSaves(args.force === true)),
    'media.accountBookmark': (args) => (personal(), media.accountBookmark(sid(args), text(args.postId, 'postId'), args.on)),
    'media.prefs': () => (personal(), media.prefs()),
    'media.hide': (args) => (personal(), media.hide(typeof args.sourceId === 'string' ? args.sourceId : '', args.group, args.on)),
    'media.setPrefs': (args) => (personal(), media.setPrefs(args)),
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
    'manga.sources': () => mw(() => (personal(), manga.sources())),
    'manga.add': (args) => mw(() => (personal(), manga.add(args))),
    'manga.remove': (args) => mw(() => manga.remove(sid(args))),
    'manga.filters': (args) => mw(() => manga.filters(sid(args))),
    'manga.list': (args) => mw(() => (sid(args), manga.list(args))),
    'manga.details': (args) => mw(() => manga.details(sid(args), args.manga)),
    'manga.chapters': (args) => mw(() => manga.chapters(sid(args), args.manga)),
    'manga.pages': (args) => mw(() => manga.pages(sid(args), args.manga, args.chapter)),
    'manga.image': (args) => mw(() => manga.image(sid(args), args.url, args.headers, args.fallback)),
    'manga.verify': (args) => mw(() => manga.verify(sid(args), args.url)),
    'manga.library.get': () => mw(() => (personal(), manga.libraryGet())),
    'manga.library.add': (args) => mw(() => manga.libraryAdd(sid(args), args.manga, args.categories)),
    'manga.library.remove': (args) => mw(() => manga.libraryRemove(sid(args), args.key)),
    'manga.library.setCategory': (args) => mw(() => manga.setCategory(sid(args), args.key, args.categories)),
    'manga.library.setCategories': (args) => mw(() => (personal(), manga.setCategories(args?.categories))),
    'manga.progress.set': (args) => mw(() => (sid(args), manga.progressSet(args))),
    'manga.progress.mark': (args) => mw(() => manga.progressMark(sid(args), args.key, args.chapters, args.read === true)),
    'manga.progress.get': (args) => mw(() => manga.progressGet(sid(args), args.key)),
    'manga.history.list': (args) => mw(() => (personal(), manga.historyList(args?.limit))),
    'manga.history.remove': (args) => mw(() => (personal(), manga.historyRemove(args))),
    'manga.updates.list': (args) => mw(() => (personal(), manga.updatesList(args?.limit))),
    'manga.updates.check': () => mw(() => (personal(), manga.checkUpdates())),
    'anime.sources': () => aw((a) => a.sources()),
    'anime.add': (args) => aw((a) => a.add(args)),
    'anime.remove': (args) => aw((a) => a.remove(sid(args))),
    'anime.home': (args) => aw((a) => a.home(sid(args))),
    'anime.list': (args) => aw((a) => (sid(args), a.list(args))),
    'anime.schedule': (args) => aw((a) => a.schedule(sid(args), args.week)),
    'anime.details': (args) => aw((a) => a.details(sid(args), args.key)),
    'anime.episodes': (args) => aw((a) => a.episodes(sid(args), args.key)),
    'anime.streams': (args) => aw((a) => (sid(args), a.streams(args))),
    'anime.subtitle': (args) => aw((a) => a.subtitle(sid(args), args.url, args.headers)),
    'anime.thumbnails': (args) => aw((a) => a.thumbnails(sid(args), args.url, args.headers)),
    'anime.library.get': () => aw((a) => a.libraryGet()),
    'anime.library.add': (args) => aw((a) => a.libraryAdd(sid(args), args.entry, args.list)),
    'anime.library.setList': (args) => aw((a) => a.setList(sid(args), args.key, args.list)),
    'anime.library.remove': (args) => aw((a) => a.libraryRemove(sid(args), args.key)),
    'anime.progress.set': (args) => aw((a) => (sid(args), a.progressSet(args))),
    'anime.progress.get': (args) => aw((a) => a.progressGet(sid(args), args.key)),
    'anime.progress.mark': (args) => aw((a) => a.progressMark(sid(args), args.key, args.episodes, args.watched === true)),
    'anime.history.list': (args) => aw((a) => a.historyList(args?.limit)),
    'anime.history.remove': (args) => aw((a) => a.historyRemove(args)),
    'anime.updates.list': (args) => aw((a) => a.updates(args?.refresh === true)),
    'anime.prefs.get': (args) => aw((a) => a.prefsGet(sid(args), args.key)),
    'anime.prefs.set': (args) => aw((a) => a.prefsSet(sid(args), args.key, args.prefs)),
    'anime.settings.get': () => aw((a) => a.settings()),
    'anime.settings.set': (args) => aw((a) => a.setSettings(args)),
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
    'ota.check': (args) =>
      ota
        ? ota.check({ force: args?.force === true, now: Date.now() })
        : Promise.resolve({ status: 'not-configured' as const, message: 'Web updates are not part of this build.' }),
    'ota.restart': () => {
      if (typeof host.ui.quitApp !== 'function') return Promise.resolve({ quitting: false });
      host.ui.quitApp();
      return Promise.resolve({ quitting: true });
    },
  };
  const table: Record<string, AnyHandler | undefined> = { ...v1, ...(v2 as unknown as Record<string, AnyHandler>) };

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
    try {
      const result = await fn(env.args as never);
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
