//
//  LiveReload.swift — Settings › Developer › Live Reload (personal flavor, off by default): the web UI and the core JS
//  come from the PC (`npm run dev:phone`, tools/dev-phone.ts) over home Wi-Fi, so a code change shows on the phone in
//  seconds without a CI build. Swift changes still need CI.
//
//  How: the PC serves one build (a manifest with every file's SHA-256, then the files). It is downloaded into
//  <Application Support>/TachiNovel/live/<build>/ (LiveReloadSync.swift) and the WebView (Capacitor's app location)
//  and the core (CoreHost, __native.bundle) load from that folder: WebBundle.activeRoot. The page stays
//  capacitor://localhost, so its storage and its CSP are the shipped ones. While it runs, a long poll to the PC
//  waits for the next build: a new core restarts the core (CoreHost.restart) and reloads the page; a UI-only change
//  reloads the page. The reload puts the user back on the screen they were on (WebContentRecovery's restore).
//
//  Rules (the same as src/ui/native/live-reload-policy.ts; tests/live-reload.test.ts compares them):
//   - only private (RFC 1918) and link-local IPv4 PC addresses; the PC's pairing code goes with every request;
//   - every file must match the manifest's SHA-256: the UI and the core always come from one build, else refused;
//   - at launch the PC gets ~2 s to answer, else the app's own copy (or its web update) runs, with a banner;
//   - a "LIVE" badge shows while it runs (LiveReloadPlugin.swift), so it is never mistaken for a normal build.
//

import Foundation
import os

/// What Settings › Developer › Live Reload saved.
struct LiveReloadSettings: Sendable, Equatable {
    var on = false
    var host = ""
    var token = ""
}

/// The PC: a private or link-local IPv4 address and a port.
struct LiveHost: Sendable, Equatable {
    let ip: String
    let port: Int
    var text: String { "\(ip):\(port)" }
}

/// What runs now. `root` is set while the app runs a PC build.
struct LiveReloadStatus: Sendable {
    var root: URL?
    var manifest: LiveManifest?
    var host: LiveHost?
    var problem: String?
    var reachable = true
    /// A banner the badge view hasn't shown yet.
    var banner: String?
    var active: Bool { root != nil }
}

/// True for the first caller only. Any thread.
final class LiveOnce: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if done { return false }
        done = true
        return true
    }
}

/// Lock-protected, any thread.
final class LiveReloadState: @unchecked Sendable {
    private let lock = NSLock()
    private var status = LiveReloadStatus()

    var current: LiveReloadStatus {
        lock.lock()
        defer { lock.unlock() }
        return status
    }

    func update(_ change: (inout LiveReloadStatus) -> Void) {
        lock.lock()
        change(&status)
        lock.unlock()
    }

    /// The banner to show, once.
    func takeBanner() -> String? {
        lock.lock()
        defer { lock.unlock() }
        let text = status.banner
        status.banner = nil
        return text
    }
}

enum LiveReload {
    static let defaultPort = 5174
    static let tokenLength = 8
    /// No 0/O, 1/I/L: read off a PC screen, typed on a phone.
    static let tokenAlphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    static let tokenHeader = "X-Live-Token"
    /// How long a launch waits for the PC before running the app's own copy.
    static let launchWait: TimeInterval = 2
    /// The badge and banner should update (posted on the main queue).
    static let changed = Notification.Name("tachinovel.liveReload.changed")
    /// The page should load from WebBundle.activeRoot again (posted on the main queue).
    static let reloadPage = Notification.Name("tachinovel.liveReload.reloadPage")
    static let log = Logger(subsystem: "app.tachinovel", category: "live-reload")
    static let state = LiveReloadState()
    static let watcher = LiveReloadWatcher()
    private static let key = "tachinovel.liveReload"

    /// The personal flavor (the embedded web bundle says which). The store flavor never loads code from a PC.
    static let personal: Bool = {
        let url = WebBundle.embeddedRoot.appendingPathComponent("build-info.json")
        guard let data = try? Data(contentsOf: url), let info = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return false }
        return info["flavor"] as? String == "personal"
    }()

    static var settings: LiveReloadSettings {
        get {
            let saved = UserDefaults.standard.dictionary(forKey: key) ?? [:]
            return LiveReloadSettings(on: saved["on"] as? Bool ?? false, host: saved["host"] as? String ?? "", token: saved["token"] as? String ?? "")
        }
        set {
            UserDefaults.standard.set(["on": newValue.on, "host": newValue.host, "token": newValue.token], forKey: key)
        }
    }

    // MARK: - Rules (mirror src/ui/native/live-reload-policy.ts)

    /// RFC 1918 private (10/8, 172.16/12, 192.168/16) or 169.254/16 link-local, dotted IPv4 without leading zeros.
    static func isPrivateIPv4(_ ip: String) -> Bool {
        let parts = ip.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return false }
        var n: [Int] = []
        for p in parts {
            guard (1...3).contains(p.count), p.allSatisfy({ $0.isASCII && $0.isNumber }), p == "0" || !p.hasPrefix("0"),
                  let v = Int(p), v <= 255 else { return false }
            n.append(v)
        }
        return n[0] == 10 || (n[0] == 172 && (16...31).contains(n[1])) || (n[0] == 192 && n[1] == 168) || (n[0] == 169 && n[1] == 254)
    }

    /// "192.168.1.23" or "192.168.1.23:5174" (a pasted "http://" or trailing "/" tolerated) → the PC, or nil.
    static func parseHost(_ text: String) -> LiveHost? {
        var t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        for prefix in ["http://", "https://"] where t.lowercased().hasPrefix(prefix) { t = String(t.dropFirst(prefix.count)) }
        while t.hasSuffix("/") { t.removeLast() }
        let parts = t.split(separator: ":", omittingEmptySubsequences: false).map(String.init)
        guard (1...2).contains(parts.count), isPrivateIPv4(parts[0]) else { return nil }
        guard parts.count == 2 else { return LiveHost(ip: parts[0], port: defaultPort) }
        let portText = parts[1]
        guard (1...5).contains(portText.count), portText.allSatisfy({ $0.isASCII && $0.isNumber }),
              let port = Int(portText), (1...65_535).contains(port) else { return nil }
        return LiveHost(ip: parts[0], port: port)
    }

    /// As the PC compares it: upper case, without spaces or dashes.
    static func normalizeToken(_ text: String) -> String {
        text.uppercased().filter { !$0.isWhitespace && $0 != "-" }
    }

    static func isValidToken(_ token: String) -> Bool {
        token.count == tokenLength && token.allSatisfy { tokenAlphabet.contains($0) }
    }

    // MARK: - Which build runs

    /// Decided on first use (WebBundle.activeRoot, at launch): may wait up to ~2 s for the PC.
    private static let launchDecision: Void = decideAtLaunch()

    /// The PC build's folder while Live Reload runs, else nil.
    static var activeRoot: URL? {
        _ = launchDecision
        return state.current.root
    }

    private static func decideAtLaunch() {
        let saved = settings
        guard personal, saved.on else { return }
        guard let host = parseHost(saved.host), isValidToken(saved.token) else {
            return announce("Live Reload: the PC address or pairing code isn't valid", problem: true)
        }
        state.update { $0.host = host }
        switch LiveReloadClient(host: host, token: saved.token).syncBlocking(manifestWait: launchWait, total: 15) {
        case .success(let build):
            activate(build)
            log.info("Live Reload: this launch runs PC build \(build.manifest.build, privacy: .public)")
            watcher.start()
        case .failure(let error):
            log.error("Live Reload: \(error.banner, privacy: .public); running the app's own copy")
            announce(error.banner, problem: true)
        }
    }

    /// Run `build` from now on (state only; apply() also restarts what needs it).
    private static func activate(_ build: LiveBuild) {
        state.update {
            $0.root = build.root
            $0.manifest = build.manifest
            $0.problem = nil
            $0.reachable = true
        }
        prune(keep: build.manifest.build)
        postChanged()
    }

    /// A new PC build, or Live Reload switched on: run it. Another core (or none from the PC yet) restarts the core
    /// first; the page always reloads (CoreHost queues the new page's calls until the new core is up).
    static func apply(_ build: LiveBuild) {
        let running = state.current
        if running.active && running.manifest?.build == build.manifest.build { return }
        activate(build)
        if running.manifest?.coreHash != build.manifest.coreHash {
            restartCoreThenPage()
        } else {
            DispatchQueue.main.async { NotificationCenter.default.post(name: reloadPage, object: nil) }
        }
        watcher.start()
    }

    /// Switched off: back to the app's own copy (or its web update).
    static func deactivate() {
        watcher.stop()
        let wasActive = state.current.active
        state.update { $0 = LiveReloadStatus() }
        postChanged()
        guard wasActive else { return }
        restartCoreThenPage()
    }

    /// The running core first writes what it holds (app.background: progress, sources' state), then a new core boots
    /// from WebBundle.activeRoot and the page reloads. At most ~3 s if the old core doesn't answer.
    private static func restartCoreThenPage() {
        let once = LiveOnce()
        let go: @Sendable () -> Void = {
            guard once.claim() else { return }
            CoreHost.shared.restart()
            DispatchQueue.main.async { NotificationCenter.default.post(name: reloadPage, object: nil) }
        }
        CoreHost.shared.request("app.background") { _, _ in go() }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 3) { go() }
    }

    /// Settings › Developer › Live Reload › Connect, or the QR link: download the PC's build (the caller applies it).
    static func connect(host: LiveHost, token: String) async -> Result<LiveBuild, LiveReloadError> {
        watcher.stop()
        state.update {
            $0.host = host
            $0.problem = nil
        }
        do {
            return .success(try await LiveReloadClient(host: host, token: token).sync(manifestWait: 4, fileWait: 15))
        } catch let error as LiveReloadError {
            state.update { $0.problem = error.banner }
            postChanged()
            return .failure(error)
        } catch {
            return .failure(.notFound)
        }
    }

    static func setReachable(_ reachable: Bool) {
        guard state.current.reachable != reachable else { return }
        state.update { $0.reachable = reachable }
        postChanged()
    }

    /// A banner over the app (LiveReloadPlugin shows it); `problem` also keeps it for the settings screen.
    static func announce(_ text: String, problem: Bool = false) {
        state.update {
            $0.banner = text
            if problem { $0.problem = text }
        }
        postChanged()
    }

    private static func postChanged() {
        DispatchQueue.main.async { NotificationCenter.default.post(name: changed, object: nil) }
    }

    // MARK: - Files

    static var liveDir: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("TachiNovel/live", isDirectory: true)
    }

    /// Keep the running build and the newest other one; drop the rest and unfinished downloads.
    private static func prune(keep build: String) {
        let fm = FileManager.default
        var dir = liveDir
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? dir.setResourceValues(values)
        let entries = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        let builds = entries
            .filter { !$0.lastPathComponent.hasPrefix(".") && $0.lastPathComponent != build }
            .sorted { modified($0) > modified($1) }
        for url in entries where url.lastPathComponent.hasPrefix(".staging-") { try? fm.removeItem(at: url) }
        for url in builds.dropFirst() { try? fm.removeItem(at: url) }
    }

    private static func modified(_ url: URL) -> Date {
        (try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast
    }

    // MARK: - Settings screen

    static func stateDict() -> [String: Any] {
        let saved = settings
        let now = state.current
        return [
            "available": personal,
            "on": saved.on,
            "host": saved.host,
            "codeSet": isValidToken(saved.token),
            "active": now.active,
            "build": now.manifest?.build ?? NSNull(),
            "builtAt": now.manifest?.builtAt ?? NSNull(),
            "problem": now.problem ?? NSNull(),
            "reachable": now.reachable,
        ]
    }
}
