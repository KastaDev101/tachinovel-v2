/**
 * The native host API (`__native`) that the iOS CoreHost (Swift, ios/App/App/Native/Core/) exposes to
 * the core JavaScriptCore context. This file is THE contract between Swift and the JS core: every
 * member here has exactly one Swift implementation (NativeHostAPI.swift) and one Node mock
 * (tests/helpers/native-mock.ts).
 *
 * Design rules (mirroring what v1 learned about Scriptable's JSC, see v1 CLAUDE.md "Phone facts"):
 * - Only strings, numbers, booleans, string arrays and callbacks cross the boundary. Structured data
 *   travels as JSON strings. No JS objects are retained by Swift except callbacks (released after use).
 * - Synchronous members are cheap, local and run on the core thread (file IO on the app container,
 *   SF Symbol rendering, image downscaling via ImageIO). They throw a JS Error on failure.
 * - Anything slow or UI-bound (HTTP, alerts, share sheets, document picker, iCloud download) is
 *   callback-based: `cb(error, result)` with `error === null` on success. Swift always invokes callbacks
 *   on the core thread, exactly once.
 * - The core removes `globalThis.__native` right after reading it (core/main.ts), so plugin code that
 *   later runs in the same context cannot reach native capabilities through globals.
 */

export type NativeCallback<T> = (error: string | null, result: T | null) => void;

export interface NativeFs {
  /** UTF-8 text, or null when the file is missing/unreadable. */
  readText(absPath: string): string | null;
  /** Creates or replaces the file. Throws if the parent directory is missing (FileManager semantics). */
  writeText(absPath: string, text: string): void;
  readBase64(absPath: string): string | null;
  writeBase64(absPath: string, base64: string): void;
  exists(absPath: string): boolean;
  isDirectory(absPath: string): boolean;
  /** Recursive for directories. Throws if the path is missing. */
  remove(absPath: string): void;
  /** Throws if `to` exists. */
  move(from: string, to: string): void;
  copy(from: string, to: string): void;
  /** Entry names. Throws if the directory is missing. */
  list(absPath: string): string[];
  /** Exact bytes (unlike Scriptable's whole-KB fileSize); 0 if missing. */
  size(absPath: string): number;
  /** Epoch ms or null. */
  modifiedAt(absPath: string): number | null;
  /** mkdir -p; no-op when it exists. */
  mkdirp(absPath: string): void;
  /**
   * iCloud only: make sure an evicted file is materialized (NSFileManager.startDownloadingUbiquitousItem
   * + NSFileCoordinator read). Calls back immediately for local or already-downloaded files.
   */
  download(absPath: string, cb: NativeCallback<true>): void;
}

/** JSON of HttpRequest (contracts/platform.ts) plus `responseType`. */
export interface NativeHttpRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** A binary body (base64). Only when `info.httpBodyBase64` is true (app builds from 2026-12-17); wins over `body`. */
  bodyBase64?: string;
  timeoutMs?: number;
  /** 'text' (default): body decoded with the response charset (fallback UTF-8, then Latin-1). */
  responseType?: 'text' | 'base64';
}

/** JSON the http callback receives. Header names lower-cased; Set-Cookie values joined with "\n". */
export interface NativeHttpResponse {
  url: string;
  status: number;
  headers: Record<string, string>;
  body?: string;
  base64?: string;
}

export interface NativeUiApi {
  /** JSON {title?, message?, actions:[{title, destructive?}], cancel?} → chosen index, -1 = cancel. */
  actionSheet(optsJson: string, cb: NativeCallback<number>): void;
  alert(optsJson: string, cb: NativeCallback<number>): void;
  /** Go to the home screen and end the app (App Update › Restart Now: the next launch opens the staged web
   * update). Absent before native level 2. */
  quitApp?(): void;
  /**
   * Switch to the staged web update `id` now, without a relaunch (WebBundle.swift): the core restarts and the page
   * reloads from it, with the launch's health rules (an unconfirmed switch goes back to what ran before). Returns '' when
   * the switch started, else why not (Live Reload running, not the staged bundle, not newer…). Absent in older builds.
   */
  applyWebUpdate?(id: string): string;
  /** JSON {text?, url?}. */
  share(optsJson: string, cb: NativeCallback<true>): void;
  shareFile(absPath: string, cb: NativeCallback<true>): void;
  /** Share PNG/JPEG bytes as an image ("Save Image"); error if the bytes aren't a decodable image. */
  shareImage(base64: string, cb: NativeCallback<true>): void;
  /** UTType identifiers or file extensions; the picked file is copied into the app's local store first. */
  pickFile(typesJson: string, destDir: string, cb: NativeCallback<string>): void;
  /** http(s) pages; also exactly `altstore://` in builds that have `appSigning`. */
  openUrl(url: string): void;
  /** PNG base64 of an SF Symbol, white on transparent; null if no such symbol. */
  symbol(name: string, size: number): string | null;
  /** JPEG base64 when wider than maxWidth, the input when not, null when undecodable (ImageIO). */
  resizeImage(base64: string, maxWidth: number): string | null;
  /** JSON DeviceInfo (snapshot refreshed by the main thread on battery/brightness/appearance changes). */
  device(): string;
  setBrightness(value: number): void;
  /** Present the site in a visible WKWebView sheet until closed; true if no challenge was seen last. */
  solveChallenge(url: string, cb: NativeCallback<boolean>): void;
}

export interface NativeHostInfo {
  platform: 'ios' | 'android' | 'node-mock';
  appVersion: string;
  /** Absolute path of the device-only base folder (Library/Application Support); the core appends TachiNovel/. */
  localRoot: string;
  /** Absolute path of the iCloud base folder (ubiquity container Documents), or null; the core appends TachiNovel/. */
  syncedRoot: string | null;
  /**
   * Absolute path of the app's Documents folder (shown in Files as On My iPhone › TachiNovel). Holds the
   * synced store when there is no iCloud (free sideload), directly (no TachiNovel/ subfolder). Optional: older
   * hosts don't send it (the synced store then falls back to the local one).
   */
  documentsRoot?: string | null;
  /** How the native side launched the core: foreground UI, BGAppRefreshTask, narration-only, … */
  launchReason: 'ui' | 'background-refresh' | 'narration';
  /**
   * The web update bundle this launch runs (UI and core), chosen by WebBundle.swift before anything loads;
   * null or missing = the bundle shipped inside the app (src/core/ota/ota.ts).
   */
  webBundle?: string | null;
  /** The native HTTP takes `bodyBase64` (binary uploads to the home server). Missing on older app builds. */
  httpBodyBase64?: boolean;
}

/** CryptoKit, synchronous (small inputs). */
export interface NativeCrypto {
  /** SHA-256 of the UTF-8 bytes of `text`, lowercase hex. */
  sha256Hex(text: string): string;
  /** SHA-256 of the bytes `base64` stands for, lowercase hex ('' for bad base64). App builds from 2026-12-17 (home server packs). */
  sha256Base64?(base64: string): string;
  /** Ed25519: is `signatureBase64` (64 bytes) a signature of the UTF-8 `message` under the raw 32-byte key? */
  verifyEd25519(publicKeyBase64: string, message: string, signatureBase64: string): boolean;
}

/** The download queues that report whether they have work (DownloadKeepAlive.swift). */
export type NativeDownloadKind = 'gallery' | 'manga' | 'anime' | 'novels';

/** Downloads keep going with the screen off (DownloadKeepAlive.swift, NativeHostAPI+Bundle.swift). */
export interface NativeDownloads {
  /**
   * A queue has work waiting or running (true) or none (false). Called on changes only. While any queue has work and the
   * app is in the background, native keeps the app running (silent, mixable audio; nothing on the lock screen);
   * ~20 s after the last one goes idle it lets the app sleep.
   */
  setActive(kind: NativeDownloadKind, active: boolean): void;
  /**
   * A queue item moved (bytes arrived, a page or file was saved, an item finished): the keep-alive's stall check counts
   * only these and the native downloaders' own progress (missing in builds before the core ran the queues).
   */
  progress?(): void;
}

/**
 * The native downloaders for the core's queues (NativeHostAPI+Transfers.swift): ERO posts and Manhwa chapters through
 * GalleryDownloader.swift, Anime episodes through AnimeAssetDownloads.swift. Missing in builds before the core ran the
 * queues (the page ran them then). Errors arrive as the callback's error: a JSON {message, code, detail?} string (plain
 * text from anything older).
 */
export interface NativeTransfers {
  /**
   * JSON {id, files: [{url, headers, name, retag?, hls?}], cellular, site?, connections?, gapMs?, parallel?}: saves the
   * files into GalleryDownloads/<id>/ (files already saved there are kept). Result JSON {dir, files: [{name, path, bytes,
   * problem?}], skipped: [{name, code, message, detail?}]}. Progress arrives as event "progress".
   */
  files(requestJson: string, cb: NativeCallback<string>): void;
  /** Stops a running download; its folder is deleted unless `keep`. Result: whether a folder was deleted. */
  cancel(id: string, keep: boolean, cb: NativeCallback<boolean>): void;
  /** JSON {active, done, total, fraction, complete?, missing, files: [{name, bytes}]}. */
  status(id: string, cb: NativeCallback<string>): void;
  /** JSON string[]: the ids downloading natively now. */
  active(cb: NativeCallback<string>): void;
  /** A saved video's size and frame rate: JSON {width, height, duration, fps}. */
  videoInfo(id: string, name: string, cb: NativeCallback<string>): void;
  /**
   * "Save Videos at 60 fps" (GalleryFps60*.swift; src/core/media/fps60.ts drives it). Missing in app builds before it:
   * the core then says the feature needs the next app build.
   *
   * Whether this iPhone can make 60 fps copies: JSON {supported, why?} (iOS 26 VideoToolbox frame interpolation).
   */
  fps60Caps?(cb: NativeCallback<string>): void;
  /**
   * Makes a 60 fps copy of a saved video and puts it in place of the original (GalleryDownloads/<id>/<name>), only when
   * the copy came out whole. Success JSON {ok: true, fps: 60, width, height, bytes, seconds}. Failure = the callback's
   * error JSON {message, code}, code one of UNSUPPORTED | ALREADY | HDR | NOT_CHARGING | HOT | PAUSED | BUSY | FAILED |
   * INVALID_ARGS | NOT_FOUND. One at a time.
   */
  fps60Convert?(id: string, name: string, cb: NativeCallback<string>): void;
  /** The running copy: JSON {id, name, done: 0-1}, or {} when none runs. */
  fps60Progress?(cb: NativeCallback<string>): void;
  /** Stops the running copy (the original stays): JSON {cancelled}. */
  fps60Cancel?(cb: NativeCallback<string>): void;
  /**
   * A video file on the web, read from its first bytes only (headers = JSON object): JSON {width, height, fps}. Error
   * {code: FAILED | INVALID_ARGS}.
   */
  remoteVideoInfo?(url: string, headersJson: string, cb: NativeCallback<string>): void;
  /** JSON {thermal, lowPower, cellular, networkKnown, constrained}; changes then arrive as event "power". */
  power(cb: NativeCallback<string>): void;
  /** The app is on screen (UIApplication active or inactive), read on the core thread without waiting. */
  inForeground(): boolean;
  /**
   * The one listener of the downloaders' events (a second call replaces it): "progress" {id, done, total, fraction,
   * bytes}, "cancelled" {id, keep, deleted} (a tile's stop through the page), "power" {…}, "foreground" {},
   * "anime.progress" {id, fraction, bytes}, "anime.finished" {id, ok, path?, bytes?, error?, code?}.
   */
  listen(cb: (event: string, payloadJson: string) => void): void;
}

/** Anime episodes (AnimeAssetDownloads.swift: one AVAssetDownloadURLSession background transfer each). */
export interface NativeAnimeTransfers {
  /** JSON {id, url, headers, audio, maxHeight?, cellular, title}; resolves once the transfer is under way. */
  start(requestJson: string, cb: NativeCallback<boolean>): void;
  pause(id: string, cb: NativeCallback<boolean>): void;
  resume(id: string, cb: NativeCallback<boolean>): void;
  /** Stops transfers and deletes what they saved (JSON string[] of ids). */
  remove(idsJson: string, cb: NativeCallback<number>): void;
  /** JSON string[] of ids → JSON [{id, status: running|paused|done|failed|missing, fraction?, path?, bytes?, error?, code?}]. */
  state(idsJson: string, cb: NativeCallback<string>): void;
  /** Deletes saved episodes whose id isn't in `keepJson` (running transfers are kept): JSON {removed, bytes}. */
  prune(keepJson: string, cb: NativeCallback<string>): void;
}

export interface NativeHost {
  readonly info: NativeHostInfo;
  /** Missing in app builds before screen-off downloads (callers use optional chaining). */
  readonly downloads?: NativeDownloads;
  /** The native downloaders the core's queues drive (missing in builds before the core ran them: the page did). */
  readonly transfers?: NativeTransfers;
  readonly animeTransfers?: NativeAnimeTransfers;
  readonly fs: NativeFs;
  /** JSON NativeHttpRequest → JSON NativeHttpResponse. Uses URLSession: no CORS, no CORP, shared cookies. */
  http(requestJson: string, cb: NativeCallback<string>): void;
  /**
   * Fetch through a hidden WKWebView that shares the site's cookies (Cloudflare JS challenges).
   * JSON {url, timeoutMs, method: 'GET'|'POST', headers?, body?}: GET loads the page; POST runs fetch()
   * inside a page on the URL's origin with credentials included. Callback: JSON NativeHttpResponse.
   */
  browserFetch(requestJson: string, cb: NativeCallback<string>): void;
  /**
   * Render a page in a hidden WKWebView (the site's own script builds it) and return its DOM (BrowserRenderer in
   * BrowserFetcher.swift). JSON {url, waitFor: CSS selector, timeoutMs (capped at 20 s), headers? (Referer,
   * Accept-Language), scroll?: scroll down a screen at a time while waiting, challenge?: CSS selector of the site's own
   * security check}. Callback: JSON {url, html, found, challenge}: `found` = the selector matched before the time was
   * up; `challenge` = a bot check stayed up or the site's own check showed (no html).
   * One render at a time; same cookie jar as `http`. Missing in app builds up to 415.
   */
  browserRender?(requestJson: string, cb: NativeCallback<string>): void;
  /** A cookie of an https URL's site from the shared jar ('' if none). Missing in builds before Galleries sign-in. */
  cookie?(url: string, name: string): string;
  /** Delete every cookie of a host (shared jar + web views); callback: how many web cookies went. */
  clearCookies?(host: string, cb: NativeCallback<number>): void;
  /**
   * The WebAssembly probe in a fresh JSContext made like the core's (WasmProbe.swift); callback: WasmProbeResult JSON
   * (src/core/manga/contract.ts). Missing in app builds before the manhwa section.
   */
  wasmProbe?(cb: NativeCallback<string>): void;
  /**
   * When this install's signing runs out (AppSigning.swift reads embedded.mobileprovision's plist): JSON {expiresAt,
   * createdAt?} in epoch ms, '' without a profile (simulator, unsigned CI builds, App Store installs). Builds that have
   * it also open `altstore://` through ui.openUrl. Missing in older builds (src/core/signing.ts).
   */
  appSigning?(): string;
  /**
   * The one "refresh in AltStore" local notification: JSON {at (epoch ms), title, body} schedules it (replacing an
   * earlier one), '' cancels it. Only where notifications are already allowed (never a prompt). Missing in older builds.
   */
  signingReminder?(json: string): void;
  readonly timers: {
    set(ms: number, cb: () => void): number;
    clear(id: number): void;
  };
  readonly ui: NativeUiApi;
  readonly crypto: NativeCrypto;
  log(level: string, line: string): void;
  /** Read-only files shipped in the app bundle under public/core/ (relative path), or null. */
  readonly bundle: {
    read(relPath: string): string | null;
    /**
     * Compile `(function (module, exports, require) { <file> \n})` with the file as source URL (good
     * stack traces / Web Inspector) and return the function. Throws if missing or on a syntax error.
     */
    loadModule(relPath: string): (module: { exports: unknown }, exports: unknown, require: (id: string) => never) => void;
  };
  /** Core → UI (Capacitor listener "event") and → native observers (narration). */
  emit(event: string, payloadJson: string): void;
  /**
   * Install the request handler. Requests from the UI (CorePlugin.call) and from native code
   * (narration, background refresh) arrive as RequestEnvelope JSON; `done` gets a ResponseEnvelope JSON.
   * Native queues requests that arrive before this is called.
   */
  register(handler: (requestJson: string, done: (responseJson: string) => void) => void): void;
}

declare global {
  // Installed by the native host before core.js is evaluated; core/main.ts reads it and deletes it.
  var __native: NativeHost | undefined;
}
