//
//  MainViewController.swift — the Capacitor bridge view controller for TachiNovel.
//   - registers the app-target plugins (Capacitor only auto-registers npm plugins);
//   - routes capacitor://localhost/covers/<file> and /cache/img-<file> to the core's local store, so
//     v1's relative image paths (covers: "covers/ab12.jpg" from CoverCache; chapter illustrations the
//     site blocks: "cache/img-ab12.jpg" from images.fetch) load exactly like they did next to v1's
//     index.html in Scriptable.
//

import Capacitor
import UIKit
import WebKit

class MainViewController: CAPBridgeViewController {
    /// WKWebView keeps its navigation delegate weakly: this keeps the recovery wrapper alive.
    private var recovery: WebContentRecovery?

    /// A reader with its bars hidden (TachiNativePlugin.setImmersive): the home indicator fades after a moment.
    /// Capacitor 8 declares `prefersHomeIndicatorAutoHidden` as `public` (not `open`) on CAPBridgeViewController
    /// (SystemBars.swift), so a subclass can't override it. UIKit asks `childForHomeIndicatorAutoHidden` first,
    /// which Capacitor leaves alone, so the flag lives on a tiny child controller instead.
    var homeIndicatorHidden = false {
        didSet {
            guard homeIndicatorHidden != oldValue else { return }
            homeIndicatorProxy.hidden = homeIndicatorHidden
            setNeedsUpdateOfHomeIndicatorAutoHidden()
            // Live Reload's LIVE badge sits in the home-indicator strip: hidden with it, back with the bars.
            LiveReloadOverlay.immersive = homeIndicatorHidden
            if isViewLoaded { LiveReloadOverlay.update(in: view) }
        }
    }

    private let homeIndicatorProxy = HomeIndicatorProxy()

    override var childForHomeIndicatorAutoHidden: UIViewController? {
        homeIndicatorProxy
    }

    override open func capacitorDidLoad() {
        addChild(homeIndicatorProxy)
        homeIndicatorProxy.view.frame = .zero
        homeIndicatorProxy.view.isUserInteractionEnabled = false
        view.addSubview(homeIndicatorProxy.view)
        homeIndicatorProxy.didMove(toParent: self)
        bridge?.registerPluginInstance(CorePlugin())
        bridge?.registerPluginInstance(TachiNativePlugin())
        bridge?.registerPluginInstance(NarrationPlugin())
        bridge?.registerPluginInstance(StorePlugin())
        // The native anime player (src/ui/anime/player.ts).
        bridge?.registerPluginInstance(AnimePlayerPlugin())
        // Saved anime episodes for offline watching (src/ui/anime/downloads.ts).
        bridge?.registerPluginInstance(AnimeDownloadsPlugin())
        // Experimental expressive voices, Voice Lab only (docs/expressive-tts.md).
        bridge?.registerPluginInstance(ExpressiveVoicePlugin())
        // WebContent process killed by iOS → Capacitor reloads; the UI then restores its screen (WebContentRecovery.swift).
        if let webView, let capacitorDelegate = webView.navigationDelegate {
            let wrapper = WebContentRecovery(wrapping: capacitorDelegate)
            recovery = wrapper
            webView.navigationDelegate = wrapper
        }
        bridge?.registerPluginInstance(DiagFolderPlugin())
        // Settings › Developer › Live Reload: the UI and core from the PC, its badge and reloads (LiveReloadPlugin.swift).
        bridge?.registerPluginInstance(LiveReloadPlugin())
        // Taps on update notifications open that section's Library (Capacitor's router stays the delegate).
        bridge?.notificationRouter.localNotificationHandler = UpdateNotices.handler
        DiagnosticsFolder.shared.start(webView: webView)
        view.backgroundColor = UIColor(red: 0x1b / 255, green: 0x1b / 255, blue: 0x1f / 255, alpha: 1)
        #if DEBUG
        installSmokeHook()
        installSmokeWebContentKill()
        #endif
    }

    #if DEBUG
    /// CI simulator smoke tour (ci/ios-sim-smoke.sh): `-tachiSmokeTab browse [-tachiSmokeSource id]` or
    /// `-tachiSmokeTour native` launch arguments (NSArgumentDomain) → `window.__TACHI_SMOKE__`, read by
    /// src/ui/native/smoke.ts. The native tour also starts SmokeResponder (cancels system sheets). Debug only.
    private func installSmokeHook() {
        let defaults = UserDefaults.standard
        var config: [String: String] = [:]
        if let tab = defaults.string(forKey: "tachiSmokeTab") { config["tab"] = tab }
        if let source = defaults.string(forKey: "tachiSmokeSource") { config["source"] = source }
        // Voice self-test (ci/ios-voice-selftest.sh): src/ui/native/voice-selftest.ts plays a synthetic chapter.
        if defaults.bool(forKey: "tachiVoiceSelfTest") { config["voiceSelfTest"] = "1" }
        if let tour = defaults.string(forKey: "tachiSmokeTour") {
            config["tour"] = tour
            SmokeResponder.shared.start()
        }
        guard !config.isEmpty,
              let data = try? JSONSerialization.data(withJSONObject: config),
              let json = String(data: data, encoding: .utf8) else { return }
        let script = WKUserScript(source: "window.__TACHI_SMOKE__ = \(json);", injectionTime: .atDocumentStart, forMainFrameOnly: true)
        webView?.configuration.userContentController.addUserScript(script)
    }
    #endif

    /// A staged web update (WebBundle.swift) or Live Reload's PC build replaces the app's own web assets for this launch.
    override open func instanceDescriptor() -> InstanceDescriptor {
        let descriptor = super.instanceDescriptor()
        let root = WebBundle.activeRoot
        if WebBundle.current.id != nil || root != WebBundle.current.root { descriptor.appLocation = root }
        return descriptor
    }

    /// Shake → "Report a Problem" when the phone QA folder is linked (DiagnosticsFolder.swift).
    override func motionEnded(_ motion: UIEvent.EventSubtype, with event: UIEvent?) {
        if motion == .motionShake { DiagnosticsFolder.shared.reportFromShake() }
        super.motionEnded(motion, with: event)
    }

    /// No sharing anywhere in the app: the system text/context menus lose their Share item.
    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        builder.remove(menu: .share)
    }

    /// Kept for the web view's lifetime: the page's <video> streams header-needing MP4s through it (GalleryVideoProxy.swift).
    private static let videoProxy = GalleryVideoProxy()
    /// Downloaded gallery files, read from disk in ranges (GalleryLocalFiles.swift).
    private static let localFiles = GalleryLocalFiles()
    /// The Manhwa reader's page images, fetched natively with their headers (MangaImageProxy.swift).
    private static let mangaImages = MangaImageProxy()

    override open func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.setURLSchemeHandler(Self.videoProxy, forURLScheme: GalleryVideoProxy.scheme)
        config.setURLSchemeHandler(Self.localFiles, forURLScheme: GalleryLocalFiles.scheme)
        config.setURLSchemeHandler(Self.mangaImages, forURLScheme: MangaImageProxy.scheme)
        // ProMotion: WebKit holds page animations near 60 fps unless told otherwise (Info.plist's
        // CADisableMinimumFrameDurationOnPhone lets the app itself run at 120 Hz). Only when this WebKit has it.
        let near60 = NSSelectorFromString("_setPreferPageRenderingUpdatesNear60FPSEnabled:")
        if config.preferences.responds(to: near60), let imp = config.preferences.method(for: near60) {
            typealias SetBool = @convention(c) (AnyObject, Selector, Bool) -> Void
            unsafeBitCast(imp, to: SetBool.self)(config.preferences, near60, false)
        }
        return config
    }

    override open func router() -> Router {
        TachiRouter()
    }
}

/// Capacitor's default routing, plus the core's images in <Application Support>/TachiNovel:
///   /covers/<file>      → covers/<file>      (library and history covers, v1 CoverCache)
///   /cache/img-<file>   → cache/img-<file>   (chapter illustrations fetched by the core, v1 images.fetch)
struct TachiRouter: Router {
    var basePath: String = ""

    func route(for path: String) -> String {
        if let file = Self.localImage(path, prefix: "/covers/", dir: "covers", namePrefix: "")
            ?? Self.localImage(path, prefix: "/cache/", dir: "cache", namePrefix: "img-") {
            return file
        }
        let url = URL(fileURLWithPath: path)
        if url.pathExtension.isEmpty { return basePath + "/index.html" }
        // `path` arrives percent-decoded, so "..%2f..%2f" becomes "../../": only serve files that stay
        // inside the web bundle (anything else gets the app page, like an unknown route).
        let bundleRoot = URL(fileURLWithPath: basePath).standardizedFileURL.path
        let target = URL(fileURLWithPath: basePath + path).standardizedFileURL.path
        guard target.hasPrefix(bundleRoot + "/") else { return basePath + "/index.html" }
        return basePath + path
    }

    /// `<prefix><name>` → <local store>/<dir>/<name>, for flat names starting with `namePrefix` only (the
    /// core writes <dir>/<hash>.<ext>): no subfolders, no traversal, nothing else in the store is served.
    static func localImage(_ path: String, prefix: String, dir: String, namePrefix: String) -> String? {
        guard path.hasPrefix(prefix) else { return nil }
        let name = String(path.dropFirst(prefix.count))
        guard name.count > namePrefix.count, name.hasPrefix(namePrefix), !name.contains("/"), !name.contains("..") else { return nil }
        return CoreHost.shared.localAppDir.appendingPathComponent(dir).appendingPathComponent(name).path
    }
}

#if DEBUG
extension MainViewController {
    /// CI smoke (ci/ios-sim-smoke.sh): `-tachiSmokeKillWebContentAfter <seconds>` kills the web view's content
    /// process like iOS does under memory pressure (WebKit SPI, Debug builds only), so the run proves that
    /// WebContentRecovery + src/ui/native/recovery.ts bring the UI back.
    func installSmokeWebContentKill() {
        let seconds = UserDefaults.standard.double(forKey: "tachiSmokeKillWebContentAfter")
        guard seconds > 0 else { return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(seconds))
            CoreHost.shared.log.error("smoke: killing the WebContent process")
            _ = self?.webView?.perform(NSSelectorFromString("_killWebContentProcess"))
        }
    }
}
#endif

/// Holds the immersive home-indicator flag for MainViewController.childForHomeIndicatorAutoHidden.
private final class HomeIndicatorProxy: UIViewController {
    var hidden = false
    override var prefersHomeIndicatorAutoHidden: Bool { hidden }
}
