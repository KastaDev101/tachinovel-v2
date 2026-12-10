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
import { installStatusBar } from './status-bar.ts';

interface TachiNativePlugin {
  setKeepAwake(opts: { on: boolean }): Promise<void>;
  /** Web content process terminations since the last call (WebContentRecovery.swift). */
  consumeRecovery(): Promise<{ terminations: number }>;
  /** Browse › Galleries: blur the app in the app switcher while a gallery screen is open (PrivacyShield.swift). */
  setPrivacyCover(opts: { on: boolean }): Promise<void>;
  /**
   * Browse › Galleries: a stream that needs request headers, in the native full-screen player (GalleryVideo.swift).
   * url: https, or a file:// URL of a saved download (must be an existing file inside downloadsDir(); played with no
   * headers). upscale (default true): sharpen 720p-and-below videos on iOS 26+ (SuperRes.swift). retag (default
   * false, https MP4 only): an HEVC file tagged 'hev1' is renamed to 'hvc1' on the way in (GalleryRetag.swift).
   */
  playVideo(opts: { url: string; headers: Record<string, string>; startAt?: number; upscale?: boolean; retag?: boolean }): Promise<{ position: number; duration: number }>;
  /**
   * Browse › Galleries: saves files inside the app only (Library/Application Support/GalleryDownloads/<id>/; never in
   * Photos, Files, Spotlight or backups), one after another (GalleryDownloads.swift). id is reduced to [A-Za-z0-9_-]
   * (max 100); its folder is emptied first. name: a plain, unique file name (no slashes, no "..", max 120). https
   * only; headers: Referer / Origin / User-Agent only. retag: an HEVC MP4 tagged 'hev1' is fixed in place once saved.
   * hls: url is an .m3u8 stream, saved as one ordinary MP4 named `name` (GalleryHLS.swift; max 5000 pieces / 4 GB). A
   * stream it refuses (PROTECTED: encrypted/DRM, LIVE, UNSUPPORTED format, TOO_LARGE) is left out and listed in
   * `skipped`; the other files still download. Max 2 GB per plain file. Any other failure deletes the folder and
   * rejects (code BUSY for a running id, CANCELLED, HTTP_<n>, HTML, TOO_LARGE, EMPTY, NETWORK, SAVE_FAILED, INVALID_ARGS).
   */
  downloadFiles(opts: {
    id: string;
    files: { url: string; headers: Record<string, string>; name: string; retag?: boolean; hls?: boolean }[];
  }): Promise<{ dir: string; files: { name: string; path: string; bytes: number }[]; skipped?: { name: string; code: string; message: string }[] }>;
  /** Stops a running download (its downloadFiles call rejects CANCELLED) and deletes its folder. */
  cancelDownload(opts: { id: string }): Promise<void>;
  /** Deletes a saved download's folder (a running download or enhance for that id is cancelled first). */
  deleteDownload(opts: { id: string }): Promise<void>;
  /**
   * ERO › Downloads: makes a saved video sharper and bigger (AI super-resolution to target: 4K = short side 2160,
   * 1440p = 1440) and smoother (in-between frames to fps, 60 or 120, when it is slower) in one pass, then replaces the
   * file (same name) once the new one plays (GalleryEnhance.swift, iOS 26 VideoToolbox). One at a time. method "none":
   * already there, untouched. Rejects BUSY, CANCELLED, HOT / LOW_POWER / BACKGROUND (paused: try again later),
   * UNSUPPORTED, NOT_FOUND, SAVE_FAILED, FAILED; the original is kept on every failure. Off the phone: unimplemented.
   */
  enhanceVideo(opts: { id: string; name: string; target: '4k' | '1440p'; fps?: 60 | 120 }): Promise<{ bytes: number; width: number; height: number; fps: number; method: string }>;
  /** Stops a running enhanceVideo for download id (it rejects CANCELLED; the original stays). */
  cancelEnhance(opts: { id: string }): Promise<void>;
  /** A saved video's encoded size, length (s) and frame rate. */
  videoInfo(opts: { id: string; name: string }): Promise<{ width: number; height: number; duration: number; fps: number }>;
  /** Total size of every saved download, in bytes. */
  downloadsUsage(): Promise<{ bytes: number }>;
  /** Absolute path of the GalleryDownloads folder (created when missing). */
  downloadsDir(): Promise<{ dir: string }>;
  /**
   * What the native player can do on this phone (GalleryVideo.swift / SuperRes.swift). enhance: an AI scaler for
   * enhanceVideo runs here; maxFps: the screen's top refresh rate (120 on ProMotion). Older builds: upscale only.
   */
  videoCaps(): Promise<{ upscale: boolean; enhance?: boolean; maxFps?: number }>;
  /** The app icon's quick action ("Voice Speed Test", DeveloperOptions.swift), kept natively until listened to. */
  addListener(event: 'launchAction', fn: (e: { action?: string }) => void): Promise<PluginListenerHandle>;
  /** Browse › Galleries: the native player's position every few seconds while it plays (GalleryVideo.swift). */
  addListener(event: 'galleryVideoProgress', fn: (e: { position: number; duration: number }) => void): Promise<PluginListenerHandle>;
  /** Browse › Galleries: a running downloadFiles call (fraction 0-1 over all its files), at most ~4 times a second. */
  addListener(event: 'galleryDownloadProgress', fn: (e: { id: string; done: number; total: number; fraction: number }) => void): Promise<PluginListenerHandle>;
  /** ERO › Downloads: a running enhanceVideo call (fraction 0-1 of the video), at most ~4 times a second. */
  addListener(event: 'galleryEnhanceProgress', fn: (e: { id: string; name: string; fraction: number }) => void): Promise<PluginListenerHandle>;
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
