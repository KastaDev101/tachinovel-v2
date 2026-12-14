//
//  CorePlugin.swift — Capacitor plugin "Core": the UI ↔ core bridge (replaces v1's Scriptable
//  long-poll). JS side: src/ui/capacitor-client.ts.
//    Core.call({ json }) → { json }         RequestEnvelope / ResponseEnvelope JSON strings
//    listener "event": { event, payload }   core events (payload is a JSON string)
//  Concurrency: every call goes straight to CoreHost's queue; calls complete independently.
//

@preconcurrency import Capacitor
import Foundation
import UIKit
import WebKit

@objc(CorePlugin)
public class CorePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "CorePlugin"
    public let jsName = "Core"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "call", returnType: CAPPluginReturnPromise),
    ]

    private var observer: UUID?

    override public func load() {
        observer = CoreHost.shared.addObserver { [weak self] event, payload in
            // retainUntilConsumed: events emitted before the UI subscribed (boot) are delivered later.
            self?.notifyListeners("event", data: ["event": event, "payload": payload], retainUntilConsumed: event == "app.deepLink")
        }
        CoreHost.shared.start()
    }

    deinit {
        if let observer { CoreHost.shared.removeObserver(observer) }
    }

    @objc func call(_ call: CAPPluginCall) {
        guard let json = call.getString("json") else {
            call.reject("json is required", "INVALID_ARGS")
            return
        }
        CoreHost.shared.call(json) { response in
            call.resolve(["json": response])
        }
    }
}

/// Small native helpers the UI needs directly (no core involvement).
@objc(TachiNativePlugin)
public class TachiNativePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "TachiNativePlugin"
    public let jsName = "TachiNative"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setImmersive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "consumeRecovery", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "playVideo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "videoCaps", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSmoothMotion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPrivacyCover", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadFiles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteDownload", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadsUsage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadsDir", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "videoInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "activeDownloads", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "powerState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "downloadsCleanup", returnType: CAPPluginReturnPromise),
    ]

    /// Navigation guard for the app's web view (defense in depth: chapter HTML is sanitized and the CSP
    /// blocks scripts). Capacitor hands every top-level navigation that leaves the app to
    /// UIApplication.open, whatever its scheme; only http(s) may go on (to Safari, Capacitor's default).
    /// tel:, sms:, file: and other apps' URL schemes are refused.
    override public func shouldOverrideLoad(_ navigationAction: WKNavigationAction) -> NSNumber? {
        // Capacitor asks from its WKNavigationDelegate, so this runs on the main thread.
        let scheme = MainActor.assumeIsolated { navigationAction.request.url?.scheme?.lowercased() }
        guard let scheme else { return true }
        switch scheme {
        case "capacitor", "http", "https", "about", "data", "blob":
            return nil // Capacitor's own handling
        default:
            return true // cancel
        }
    }

    /// The app icon's quick action (LaunchActions): "launchAction" {action}, kept until the page listens.
    override public func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(launchActionQueued), name: LaunchActions.queued, object: nil)
        launchActionQueued()
    }

    @objc private func launchActionQueued() {
        guard Thread.isMainThread, let action = MainActor.assumeIsolated({ LaunchActions.take() }) else { return }
        notifyListeners("launchAction", data: ["action": action], retainUntilConsumed: true)
    }

    /// navigator.wakeLock shim (src/ui/native/prelude.ts) → idle timer.
    @objc func setKeepAwake(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = on
            call.resolve()
        }
    }

    /// Readers with their bars hidden (src/ui/native/immersive.ts): the home indicator auto-hides
    /// (MainViewController.homeIndicatorHidden). The status bar itself is the StatusBar plugin's.
    @objc func setImmersive(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        let bridge = self.bridge
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                (bridge?.viewController as? MainViewController)?.homeIndicatorHidden = on
                call.resolve()
            }
        }
    }

    /// Browse › Galleries: plays an https stream that needs request headers in the native full-screen player
    /// (GalleryVideo.swift), or a saved download (a file:// inside GalleryDownloads, no headers). `retag`: an https
    /// MP4 tagged 'hev1' is renamed to 'hvc1' on the way in (GalleryRetag.swift). `fill`: the page's Fill / Fit
    /// choice (VideoFit). Resolves with { position, duration, fill } (seconds; the choice at close) when it closes.
    @objc func playVideo(_ call: CAPPluginCall) {
        let url: URL
        switch TachiNativePlugin.videoURL(call.getString("url")) {
        case .success(let found):
            url = found
        case .failure(let problem):
            call.reject(problem.message, problem.code)
            return
        }
        var headers: [String: String] = [:]
        if !url.isFileURL {
            for (key, value) in call.getObject("headers") ?? [:] {
                if let text = value as? String { headers[key] = text }
            }
        }
        let startAt = call.getDouble("startAt") ?? 0
        let upscale = call.getBool("upscale", true)
        let retag = !url.isFileURL && call.getBool("retag", false)
        let fill = call.getBool("fill")
        let quality = GalleryQualityInfo(call.getObject("quality").map { obj in obj as [String: Any] })
        let bridge = self.bridge
        let sentHeaders = headers
        let events = PluginEvents(self)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard var presenter = bridge?.viewController else {
                    call.reject("There is no screen to show the video on", "UNAVAILABLE")
                    return
                }
                // Over whatever is already up (a site check sheet); never a second player.
                while let top = presenter.presentedViewController {
                    if top is GalleryVideoController {
                        call.reject("A video is already playing", "BUSY")
                        return
                    }
                    presenter = top
                }
                let onProgress: (Double, Double) -> Void = { position, duration in
                    events.send("galleryVideoProgress", ["position": position, "duration": duration])
                }
                // fill: the Fill / Fit choice when it closed (a pinch in the player may have changed it).
                // width/height: the picture when it closed (the page keeps it as the post's proven size).
                let onClose: (Double, Double, CGSize) -> Void = { position, duration, size in
                    call.resolve([
                        "position": position, "duration": duration, "fill": VideoFit.fill,
                        "width": Double(size.width), "height": Double(size.height),
                    ])
                }
                GalleryVideo.present(from: presenter, url: url, headers: sentHeaders, startAt: startAt, upscale: upscale,
                                     retag: retag, fill: fill, quality: quality, onProgress: onProgress, onClose: onClose)
            }
        }
    }

    /// playVideo's address: https, or a file:// that is an existing file inside GalleryDownloads. The page builds
    /// `file://<path>` without percent-encoding, so the raw path is tried too when the parsed one isn't found.
    private static func videoURL(_ raw: String?) -> Result<URL, GalleryDownloadFailure> {
        guard let raw, !raw.isEmpty else {
            return .failure(GalleryDownloadFailure(message: "An https video address is required", code: "INVALID_ARGS"))
        }
        if raw.lowercased().hasPrefix("file://") {
            var candidates: [URL] = []
            if let parsed = URL(string: raw), parsed.isFileURL { candidates.append(parsed) }
            candidates.append(URL(fileURLWithPath: String(raw.dropFirst(7))))
            var outcome: Result<URL, GalleryDownloadFailure> = .failure(GalleryDownloadFailure(message: "The saved video is missing", code: "NOT_FOUND"))
            for candidate in candidates {
                outcome = GalleryDownloadStore.playableFile(candidate)
                if case .success = outcome { return outcome }
            }
            return outcome
        }
        guard let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
            return .failure(GalleryDownloadFailure(message: "An https video address is required", code: "INVALID_ARGS"))
        }
        return .success(url)
    }

    /// Browse › Galleries: saves photos/videos inside the app only (GalleryDownloader.swift), several at once, into
    /// Library/Application Support/GalleryDownloads/<id>/. Files already saved whole there are kept and skipped, so
    /// calling it again resumes. Several ids may run at once (the page's queue picks how many). `cellular: false`:
    /// Wi-Fi only; `site`: the downloads sharing `connections` (requests open at once for all of them together, 1-8)
    /// and `gapMs` (the least time between two requests to the site); without them (pages up to build 435) a download
    /// is its own site with one request at a time, and `parallel` HLS pieces. Emits "galleryDownloadProgress"
    /// { id, done, total, fraction, bytes (received by this call so far) } at most ~4 times a
    /// second; resolves { dir, files: [{ name, path, bytes, problem? }], skipped: [{ name, code, message }] }.
    /// `hls: true`: an .m3u8 stream saved as one MP4 (GalleryHLS.swift, else GalleryHLSFallback.swift); a protected,
    /// live or unreadable stream is skipped (listed in `skipped`) and the other files still download. Any other
    /// failure keeps what was saved and rejects; a second call for a running id rejects BUSY.
    @objc func downloadFiles(_ call: CAPPluginCall) {
        guard let id = GalleryDownloadStore.cleanId(call.getString("id")) else {
            call.reject("A download id is required", "INVALID_ARGS")
            return
        }
        guard let list = call.getArray("files"), !list.isEmpty else {
            call.reject("No files to download", "INVALID_ARGS")
            return
        }
        let cellular = call.getBool("cellular", true)
        let given = call.getInt("connections")
        let parallel = given.map { GalleryDownloadPlan.connections($0) } ?? min(4, max(1, call.getInt("parallel") ?? 4))
        var specs: [GalleryDownloadSpec] = []
        var names = Set<String>()
        for item in list {
            guard let entry = item as? [String: Any], let raw = entry["url"] as? String, let url = URL(string: raw),
                  url.scheme?.lowercased() == "https", url.host != nil else {
                call.reject("Every file needs an https address", "INVALID_ARGS")
                return
            }
            guard let name = entry["name"] as? String, GalleryDownloadStore.isPlainName(name), names.insert(name.lowercased()).inserted else {
                call.reject("Every file needs its own plain file name (no slashes, no \"..\", at most 120 characters)", "INVALID_ARGS")
                return
            }
            var headers: [String: String] = [:]
            for (key, value) in entry["headers"] as? [String: Any] ?? [:] {
                if let text = value as? String { headers[key] = text }
            }
            let hls = entry["hls"] as? Bool ?? false
            let retag = !hls && (entry["retag"] as? Bool ?? false)
            specs.append(GalleryDownloadSpec(url: url, headers: GalleryVideo.safeHeaders(headers), name: name, retag: retag, hls: hls,
                                             cellular: cellular, parallel: parallel))
        }
        let events = PluginEvents(self)
        let site = call.getString("site").map { "site:" + $0 } ?? "download:" + id
        let gapMs = call.getInt("gapMs") ?? 0
        let rule = GallerySiteRule(key: site, connections: given ?? 1, gapMs: gapMs)
        GalleryDownloader.shared.start(id: id, specs: specs, site: rule, progress: { done, total, fraction, bytes in
            events.send("galleryDownloadProgress", ["id": id, "done": done, "total": total, "fraction": fraction, "bytes": Double(bytes)])
        }, completion: { result in
            switch result {
            case .success(let saved):
                let files = saved.files.map { file -> [String: Any] in
                    var out: [String: Any] = ["name": file.name, "path": file.path, "bytes": Int(file.bytes)]
                    if let problem = file.problem { out["problem"] = problem }
                    return out
                }
                let skipped = saved.skipped.map { skip -> [String: Any] in
                    ["name": skip.name, "code": skip.code, "message": skip.message, "detail": skip.detail]
                }
                call.resolve(["dir": saved.dir, "files": files, "skipped": skipped])
            case .failure(let problem):
                // detail (step, stream kind, HTTP status, native error…) arrives as the rejection's data.detail
                // (the page's Download Problems list, src/ui/media/download-problems.ts).
                let data: [String: Any]? = problem.detail.isEmpty ? nil : ["detail": problem.detail]
                call.reject(problem.message, problem.code, nil, data)
            }
        })
    }

    /// Stops a running download (its downloadFiles call rejects CANCELLED). Its folder is deleted, unless `keep`
    /// (files saved so far stay, for a later resume). Emits
    /// "galleryDownloadCancelled" { id, keep, deleted } (the page's queue drops a waiting post on it; the core's queue
    /// hears it as "cancelled").
    @objc func cancelDownload(_ call: CAPPluginCall) {
        guard let id = GalleryDownloadStore.cleanId(call.getString("id")) else {
            call.reject("A download id is required", "INVALID_ARGS")
            return
        }
        let keep = call.getBool("keep", false)
        let events = PluginEvents(self)
        GalleryDownloader.shared.cancel(id: id, keep: keep) { deleted in
            events.send("galleryDownloadCancelled", ["id": id, "keep": keep, "deleted": deleted])
            // The core's queue (it runs the ERO downloads): a waiting post leaves the line too.
            CoreTransferEvents.send("cancelled", ["id": id, "keep": keep, "deleted": deleted])
            call.resolve()
        }
    }

    /// Deletes a saved download's folder (a running download for that id is cancelled first).
    @objc func deleteDownload(_ call: CAPPluginCall) {
        guard let id = GalleryDownloadStore.cleanId(call.getString("id")) else {
            call.reject("A download id is required", "INVALID_ARGS")
            return
        }
        GalleryDownloader.shared.cancel(id: id, keep: false) { _ in call.resolve() }
    }

    /// A saved video's encoded size, length (s) and frame rate: { width, height, duration, fps }.
    @objc func videoInfo(_ call: CAPPluginCall) {
        guard let id = GalleryDownloadStore.cleanId(call.getString("id")), let name = call.getString("name"), GalleryDownloadStore.isPlainName(name) else {
            call.reject("A download id and a plain file name are required", "INVALID_ARGS")
            return
        }
        GalleryVideoFacts.read(id: id, name: name) { result in
            switch result {
            case .success(let facts):
                call.resolve(["width": facts.width, "height": facts.height, "duration": facts.duration.isFinite ? facts.duration : 0, "fps": facts.fps])
            case .failure(let problem):
                call.reject(problem.message, problem.code)
            }
        }
    }

    /// Total size of GalleryDownloads in bytes.
    @objc func downloadsUsage(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .utility).async {
            call.resolve(["bytes": Int(GalleryDownloadStore.usage())])
        }
    }

    /// The absolute path of GalleryDownloads (created when missing).
    @objc func downloadsDir(_ call: CAPPluginCall) {
        do {
            let dir = try GalleryDownloadStore.root()
            call.resolve(["dir": dir.path])
        } catch {
            call.reject("The downloads folder is unavailable (\(error.localizedDescription))", "UNAVAILABLE")
        }
    }

    /// Browse › Galleries: what the native players can do here (SuperRes.swift): upscale = live sharpening; smooth =
    /// live frame smoothing to 60 fps; smoothOn = the Smooth Motion setting (VideoSmooth, default on); maxFps = the
    /// screen's top refresh rate, 120 on ProMotion screens.
    @objc func videoCaps(_ call: CAPPluginCall) {
        let bridge = self.bridge
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                let fps = bridge?.viewController?.view.window?.windowScene?.screen.maximumFramesPerSecond ?? 60
                call.resolve(["upscale": SuperRes.isAvailable, "smooth": VideoSmooth.isAvailable, "smoothOn": VideoSmooth.isOn, "maxFps": fps])
            }
        }
    }

    /// ERO › Smooth Motion (60 fps): turns live frame smoothing on or off in every native player (stored natively,
    /// shared with the anime player's Picture menu). Resolves { on }.
    @objc func setSmoothMotion(_ call: CAPPluginCall) {
        VideoSmooth.isOn = call.getBool("on", true)
        call.resolve(["on": VideoSmooth.isOn])
    }

    /// Browse › Galleries: blur the app in the app switcher while a gallery screen is open (PrivacyShield.swift).
    @objc func setPrivacyCover(_ call: CAPPluginCall) {
        let on = call.getBool("on", false)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                PrivacyCover.shared.enabled = on
            }
            call.resolve()
        }
    }

    /// How many times iOS killed the web view's content process since the UI last asked (the page was
    /// reloaded; src/ui/native/recovery.ts then restores the screen it was on). Read once.
    @objc func consumeRecovery(_ call: CAPPluginCall) {
        call.resolve(["terminations": WebContentRecoveryState.consume()])
    }
}

/// Sends plugin events from background queues (the downloader's @Sendable progress callback) without capturing
/// the plugin itself. Capacitor's notifyListeners may be called from any thread.
final class PluginEvents: @unchecked Sendable {
    private weak var plugin: CAPPlugin?

    init(_ plugin: CAPPlugin) {
        self.plugin = plugin
    }

    func send(_ event: String, _ data: [String: Any]) {
        plugin?.notifyListeners(event, data: data)
    }
}
