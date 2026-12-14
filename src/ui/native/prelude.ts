/**
 * Runs before the v1 UI boots (imported first by src/ui/main.ts). Native-shell adjustments that need
 * no v1 change:
 *  - navigator.wakeLock → native idle-timer control (WKWebView's own Wake Lock support is unreliable;
 *    v1's reader already calls navigator.wakeLock.request('screen') for "keep screen awake").
 *  - Launch screen: hidden as soon as the library has painted its boot content (boot-timing.ts, which
 *    also logs the boot timing), at the latest after 3 s.
 *  - Status bar: light or dark text from what is painted under it (status-bar.ts): the app appearance
 *    (system or forced in Settings), the reader theme, dark overlays.
 *  - Deep links: tachinovel://open?plugin=…&novel=…[&chapter=…] are handled natively (CorePlugin
 *    forwards them as `app.deepLink` core events), so nothing to do here.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { SplashScreen } from '@capacitor/splash-screen';
import { installBootTiming } from './boot-timing.ts';
import { installImmersive } from './immersive.ts';
import { installStatusBar } from './status-bar.ts';

interface TachiNativePlugin {
  setKeepAwake(opts: { on: boolean }): Promise<void>;
  /** Readers with their bars hidden: the home indicator auto-hides (MainViewController; immersive.ts). Build 417 and older reject it. */
  setImmersive(opts: { on: boolean }): Promise<void>;
  /** Web content process terminations since the last call (WebContentRecovery.swift). */
  consumeRecovery(): Promise<{ terminations: number }>;
  /** Browse › Galleries: blur the app in the app switcher while a gallery screen is open (PrivacyShield.swift). */
  setPrivacyCover(opts: { on: boolean }): Promise<void>;
  /**
   * Browse › Galleries: a stream that needs request headers, in the native full-screen player (GalleryVideo.swift).
   * url: https, or a file:// URL of a saved download (must be an existing file inside downloadsDir(); played with no
   * headers). upscale (default true): sharpen 720p-and-below videos on iOS 26+ (SuperRes.swift); 30 fps-and-below
   * videos are also smoothed to 60 live while Smooth Motion is on (setSmoothMotion; native setting). retag (default
   * false, https MP4 only): an HEVC file tagged 'hev1' is renamed to 'hvc1' on the way in (GalleryRetag.swift).
   * fill: the app-wide Fill / Fit choice (native/video-fit.ts; omitted = the player's own last one); the answer's
   * fill is the choice when it closed (a pinch there changes it; older builds leave it out).
   */
  /**
   * quality (builds after 434): what the page knows of the stream for the long-press info line (GalleryVideoQuality.swift):
   * its versions, whether `url` is the top one, the top one's size, bitrate and codecs. The result's width/height: the
   * picture's presentation size when it closed (0 or absent when unknown or in older builds).
   */
  playVideo(opts: {
    url: string;
    headers: Record<string, string>;
    startAt?: number;
    upscale?: boolean;
    retag?: boolean;
    fill?: boolean;
    quality?: { rungs: number; top: boolean; width?: number; height?: number; bitrate?: number; codecs?: string };
  }): Promise<{ position: number; duration: number; fill?: boolean; width?: number; height?: number }>;
  /**
   * Browse › Galleries: saves files inside the app only (Library/Application Support/GalleryDownloads/<id>/; never in
   * Photos, Files, Spotlight or backups), one after another (GalleryDownloads.swift). id is reduced to [A-Za-z0-9_-]
   * (max 100); its folder is emptied first. name: a plain, unique file name (no slashes, no "..", max 120). https
   * only; headers: Referer / Origin / User-Agent only. retag: an HEVC MP4 tagged 'hev1' is fixed in place once saved.
   * hls: url is an .m3u8 stream, saved as one ordinary MP4 named `name` (GalleryHLS.swift; max 5000 pieces / 4 GB). A
   * stream it refuses (PROTECTED: DRM; AES-128 is decrypted and saved, LIVE, UNSUPPORTED format, TOO_LARGE) is left out and listed in
   * `skipped`; the other files still download. Max 16 GB per plain file (NO_SPACE while it won't fit). Any other failure deletes the folder and
   * rejects (code BUSY for a running id, CANCELLED, HTTP_<n>, HTML, TOO_LARGE, EMPTY, NETWORK, SAVE_FAILED, INVALID_ARGS).
   * Builds after 432: a failure's `data.detail` and each skipped file's `detail` say where it failed (route, step,
   * stream kind, pieces, bytes, HTTP status, the native error; GalleryDownloadFailure.detail), for Download Problems.
   */
  downloadFiles(opts: {
    id: string;
    files: { url: string; headers: Record<string, string>; name: string; retag?: boolean; hls?: boolean }[];
  }): Promise<{ dir: string; files: { name: string; path: string; bytes: number }[]; skipped?: { name: string; code: string; message: string; detail?: Record<string, string> }[] }>;
  /** Stops a running download (its downloadFiles call rejects CANCELLED) and deletes its folder. */
  cancelDownload(opts: { id: string }): Promise<void>;
  /** Deletes a saved download's folder (a running download for that id is cancelled first). */
  deleteDownload(opts: { id: string }): Promise<void>;
  /** A saved video's encoded size, length (s) and frame rate (GalleryNormalize.swift GalleryVideoFacts). */
  videoInfo(opts: { id: string; name: string }): Promise<{ width: number; height: number; duration: number; fps: number }>;
  /** Total size of every saved download, in bytes. */
  downloadsUsage(): Promise<{ bytes: number }>;
  /** Absolute path of the GalleryDownloads folder (created when missing). */
  downloadsDir(): Promise<{ dir: string }>;
  /**
   * What the native players can do on this phone (GalleryVideo.swift / SuperRes.swift). upscale: live sharpening;
   * smooth: live frame smoothing to 60 fps (iOS 26 low-latency frame interpolation); smoothOn: the Smooth Motion
   * setting (stored natively, shared with the anime player's Picture menu; default on); maxFps: the screen's top
   * refresh rate (120 on ProMotion). Older builds: upscale only.
   */
  videoCaps(): Promise<{ upscale: boolean; smooth?: boolean; smoothOn?: boolean; maxFps?: number }>;
  /** ERO › Smooth Motion (60 fps): turns live frame smoothing on or off in every native player (stored natively). */
  setSmoothMotion(opts: { on: boolean }): Promise<{ on: boolean }>;
  /**
   * Phone power, heat and network (GalleryPower.swift); starts "galleryPowerState" pushes. cellular: online through
   * cellular only; networkKnown: the network has been reported once (older builds leave it out).
   */
  powerState(): Promise<GalleryPowerState>;
  /** A download's progress and saved files (CorePluginGallery.swift; typed where it is used: download-queue.ts). */
  downloadStatus(opts: { id: string }): Promise<Record<string, unknown>>;
  /** Ids of downloads running natively right now. */
  activeDownloads(): Promise<{ ids: string[] }>;
  /**
   * Deletes the hidden half-written files cut-off runs left in the download folders (a remux or convert, or the
   * offline Enhance of older builds); saved files and folders downloading now are never touched: { removed, bytes }.
   */
  downloadsCleanup(): Promise<{ removed: number; bytes: number }>;
  /** The app icon's quick action ("Voice Speed Test", DeveloperOptions.swift), kept natively until listened to. */
  addListener(event: 'launchAction', fn: (e: { action?: string }) => void): Promise<PluginListenerHandle>;
  /** Browse › Galleries: the native player's position every few seconds while it plays (GalleryVideo.swift). */
  addListener(event: 'galleryVideoProgress', fn: (e: { position: number; duration: number }) => void): Promise<PluginListenerHandle>;
  /** Browse › Galleries: a running downloadFiles call (fraction 0-1 over all its files), at most ~4 times a second. */
  addListener(event: 'galleryDownloadProgress', fn: (e: { id: string; done: number; total: number; fraction: number }) => void): Promise<PluginListenerHandle>;
  /** powerState's answer again whenever heat, Low Power Mode or the network changes. */
  addListener(event: 'galleryPowerState', fn: (e: GalleryPowerState) => void): Promise<PluginListenerHandle>;
}

export interface GalleryPowerState {
  thermal: 'nominal' | 'fair' | 'serious' | 'critical';
  lowPower: boolean;
  cellular?: boolean;
  networkKnown?: boolean;
  /** Low Data Mode on the current network (app builds with GalleryPower `constrained`; missing = not known). */
  constrained?: boolean;
}

export const TachiNative = registerPlugin<TachiNativePlugin>('TachiNative');

type ReleaseListener = () => void;

/** Minimal WakeLockSentinel backed by UIApplication.isIdleTimerDisabled. */
class NativeWakeLockSentinel extends EventTarget {
  released = false;
  readonly type = 'screen' as const;
  onrelease: ReleaseListener | null = null;

  async release(): Promise<void> {
    if (this.released) return;
    this.released = true;
    active.delete(this);
    if (active.size === 0) await TachiNative.setKeepAwake({ on: false }).catch(() => undefined);
    this.dispatchEvent(new Event('release'));
    this.onrelease?.();
  }
}

const active = new Set<NativeWakeLockSentinel>();

function installWakeLock(): void {
  const wakeLock = {
    async request(type: 'screen' = 'screen'): Promise<NativeWakeLockSentinel> {
      if (type !== 'screen') throw new DOMException('Only screen wake locks are supported', 'NotSupportedError');
      const s = new NativeWakeLockSentinel();
      active.add(s);
      await TachiNative.setKeepAwake({ on: true });
      return s;
    },
  };
  try {
    Object.defineProperty(navigator, 'wakeLock', { value: wakeLock, configurable: true });
  } catch {
    // read-only in this WebKit: keep the built-in implementation
  }
  // Like the web API: locks are released when the page is hidden.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const s of [...active]) void s.release();
  });
}

function hideSplashAfterBoot(): void {
  // Previously: two frames + 120 ms after the app.boot CALL, which could reveal an empty library when the
  // boot reply was slow, and waited needlessly when it was fast. Now: the first frame with library content.
  installBootTiming(() => void SplashScreen.hide({ fadeOutDuration: 150 }).catch(() => undefined));
}


installWakeLock();
hideSplashAfterBoot();
installStatusBar();
installImmersive(TachiNative);
