//
//  WebBundle.swift — which web bundle (UI index.html + core/*.js) runs: the one inside the app, or a signed web
//  update the core downloaded and staged (src/core/ota/ota.ts; from GitHub, or from the owner's PC on home Wi-Fi).
//  Decided at launch, before the WebView or the core load anything, by these rules (mirrored in the core's tests):
//   - only in the personal flavor (the embedded build-info.json says so; the store flavor has no update
//     code in its JS and nothing ever writes the state below);
//   - state.json's `active` bundle must be complete (index.html, core/core.js), built for this app's
//     nativeLevel, newer than the embedded bundle, and not in `bad`;
//   - every launch of it counts an attempt in launch.json; the core confirms the launch when the UI's
//     app.boot is answered in time. After `maxAttempts` unconfirmed launches in a row, this launch falls
//     back to the embedded bundle and records `rolledBack`, and the core marks that bundle bad.
//  "Update Now" (the core's `ota.apply` → __native.ui.applyWebUpdate) switches to the staged bundle while the app runs:
//  same checks, plus newer than the bundle running now; it counts as a launch (attempt 1 in launch.json), the core
//  restarts and the page reloads from it (as Live Reload does). If the new UI hasn't confirmed by `switchDeadline`, the
//  bundle that ran before comes back the same way and `rolledBack` names the failed one.
//  Files: <Application Support>/TachiNovel/ota/{state.json, launch.json, bundles/<id>/}.
//

import Foundation
import os

final class WebBundle: Sendable {
    /// Must equal NATIVE_LEVEL in src/core/ota/native-level.ts (tests/ota.test.ts checks).
    static let nativeLevel = 2
    static let maxAttempts = 2
    /// The core's BOOT_DEADLINE_MS (src/core/ota/ota.ts) plus a margin: a bundle switched in while the app runs that the
    /// UI hasn't confirmed by then is replaced by the one before.
    static let switchDeadline: TimeInterval = 35
    static let current = WebBundle.decide()
    /// A bundle switched in while the app runs ("Update Now"), else nil (`current` runs).
    static let switched = WebBundleSwitchState()
    static let log = Logger(subsystem: "app.tachinovel", category: "web-update")

    /// Folder with index.html and core/ (Capacitor's app location, CoreHost's core.js).
    let root: URL
    /// The web update's id, or nil for the bundle shipped in the app.
    let id: String?

    private init(root: URL, id: String?) {
        self.root = root
        self.id = id
    }

    static var embeddedRoot: URL {
        (Bundle.main.resourceURL ?? Bundle.main.bundleURL).appendingPathComponent("public", isDirectory: true)
    }

    /// The folder the UI and the core load from right now: Live Reload's PC build while it runs (LiveReload.swift;
    /// it can start and stop without a relaunch), else a bundle switched in while the app runs, else `current.root`.
    static var activeRoot: URL { LiveReload.activeRoot ?? switched.bundle?.root ?? current.root }

    /// The web update running now (switched in, or chosen at launch); nil = the app's own bundle.
    static var runningId: String? {
        if let now = switched.bundle { return now.id }
        return current.id
    }

    /// Packed sources (media-sources/, manga-sources/, anime-sources/): a PC web update carries its own (tools/ota-lan.ts
    /// writes `<folder>/index.json`), read from it then; else the copy pack_ipa.py put into the app file.
    static func packedSourcesRoot(for rel: String) -> URL {
        let active = activeRoot
        guard let folder = rel.split(separator: "/").first else { return embeddedRoot }
        let index = active.appendingPathComponent(String(folder), isDirectory: true).appendingPathComponent("index.json")
        return FileManager.default.fileExists(atPath: index.path) ? active : embeddedRoot
    }

    static var otaDir: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("TachiNovel/ota", isDirectory: true)
    }

    static func readJSON(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func date(_ value: Any?) -> Date? {
        guard let text = value as? String else { return nil }
        let precise = ISO8601DateFormatter()
        precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return precise.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// The build time in a bundle folder's build-info.json (the embedded one only in the personal flavor).
    static func builtAt(of root: URL, personalOnly: Bool = false) -> Date? {
        guard let info = readJSON(root.appendingPathComponent("build-info.json")) else { return nil }
        if personalOnly && info["flavor"] as? String != "personal" { return nil }
        return date(info["time"])
    }

    private static func isSafeId(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 80 && id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "._-".contains($0)) }
    }

    /// state.json's staged bundle when it is complete, built for this native level and not bad (dates not compared).
    static func stagedBundle() -> StagedWebBundle? {
        guard let state = readJSON(otaDir.appendingPathComponent("state.json")),
              let active = state["active"] as? [String: Any],
              let id = active["id"] as? String, isSafeId(id),
              !((state["bad"] as? [String]) ?? []).contains(id),
              (active["nativeLevel"] as? Int) == nativeLevel,
              let built = date(active["builtAt"]) else { return nil }
        let dir = otaDir.appendingPathComponent("bundles", isDirectory: true).appendingPathComponent(id, isDirectory: true)
        let fm = FileManager.default
        guard fm.fileExists(atPath: dir.appendingPathComponent("index.html").path),
              fm.fileExists(atPath: dir.appendingPathComponent("core/core.js").path) else { return nil }
        return StagedWebBundle(id: id, dir: dir, built: built)
    }

    /// launch.json: `fields` + the time; `rolledBack` kept unless `fields` sets it.
    static func writeLaunch(_ fields: [String: Any], rolledBack: String?) {
        var out = fields
        out["at"] = Date().timeIntervalSince1970 * 1000
        if out["rolledBack"] == nil { out["rolledBack"] = rolledBack.map { $0 as Any } ?? NSNull() }
        guard let data = try? JSONSerialization.data(withJSONObject: out) else { return }
        try? FileManager.default.createDirectory(at: otaDir, withIntermediateDirectories: true)
        try? data.write(to: otaDir.appendingPathComponent("launch.json"), options: .atomic)
    }

    private static func decide() -> WebBundle {
        let embedded = WebBundle(root: embeddedRoot, id: nil)
        guard let embeddedBuilt = builtAt(of: embeddedRoot, personalOnly: true) else { return embedded }
        let previous = readJSON(otaDir.appendingPathComponent("launch.json")) ?? [:]
        let rolledBack = previous["rolledBack"] as? String

        guard let staged = stagedBundle(), staged.built > embeddedBuilt else {
            if !previous.isEmpty { writeLaunch(["id": NSNull(), "attempt": 0], rolledBack: rolledBack) }
            return embedded
        }
        let sameBundle = (previous["id"] as? String) == staged.id && (previous["confirmed"] as? Bool) != true
        let attempts = sameBundle ? ((previous["attempt"] as? Int) ?? 0) : 0
        if attempts >= maxAttempts {
            writeLaunch(["id": NSNull(), "attempt": 0, "rolledBack": staged.id], rolledBack: rolledBack)
            return embedded
        }
        writeLaunch(["id": staged.id, "attempt": attempts + 1, "confirmed": false], rolledBack: rolledBack)
        return WebBundle(root: staged.dir, id: staged.id)
    }
}

/// A staged web update on disk.
struct StagedWebBundle: Sendable {
    let id: String
    let dir: URL
    let built: Date
}

/// A bundle running instead of `WebBundle.current` (root + id; id nil = the app's own).
struct SwitchedWebBundle: Sendable {
    let root: URL
    let id: String?
}

/// Lock-protected, any thread: the bundle switched in while the app runs, and whether a switch is under way.
final class WebBundleSwitchState: @unchecked Sendable {
    private let lock = NSLock()
    private var value: SwitchedWebBundle?
    private var busy = false

    var bundle: SwitchedWebBundle? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }

    func set(_ next: SwitchedWebBundle) {
        lock.lock()
        value = next
        lock.unlock()
    }

    /// True for the caller that may start a switch now (false while one is still being watched).
    func begin() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if busy { return false }
        busy = true
        return true
    }

    func end() {
        lock.lock()
        busy = false
        lock.unlock()
    }
}

// MARK: - Switching while the app runs ("Update Now", src/core/ota/ota.ts applyNow)

extension WebBundle {
    /// `__native.ui.applyWebUpdate(id)` (any thread): '' when the switch to the staged bundle `id` started, else why not.
    static func switchNow(to id: String) -> String {
        guard builtAt(of: embeddedRoot, personalOnly: true) != nil else { return "Updates while running are not in this build" }
        guard LiveReload.activeRoot == nil else { return "Live Reload is running" }
        guard let staged = stagedBundle(), staged.id == id else { return "That update is not ready" }
        let running = switched.bundle ?? SwitchedWebBundle(root: current.root, id: current.id)
        guard running.id != id else { return "That update is running already" }
        guard let runningBuilt = builtAt(of: running.root), staged.built > runningBuilt else { return "That update is not newer than the one running" }
        guard switched.begin() else { return "An update is being switched in" }
        writeLaunch(["id": id, "attempt": 1, "confirmed": false], rolledBack: nil)
        log.info("Switching to web update \(id, privacy: .public) without a relaunch")
        // A moment for the core's answer to reach the page before the core restarts.
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 0.3) {
            restart(into: SwitchedWebBundle(root: staged.dir, id: id))
            watch(id, previous: running, started: Date())
        }
        return ""
    }

    /// The running core first writes what it holds (app.background), then a new core boots from the bundle and the page
    /// reloads from it (LiveReloadPlugin's reload; the UI puts the user back on their screen). At most ~3 s if the old
    /// core doesn't answer.
    private static func restart(into next: SwitchedWebBundle) {
        let once = LiveOnce()
        let go: @Sendable () -> Void = {
            guard once.claim() else { return }
            switched.set(next)
            CoreHost.shared.restart()
            DispatchQueue.main.async { NotificationCenter.default.post(name: LiveReload.reloadPage, object: nil) }
        }
        CoreHost.shared.request("app.background") { _, _ in go() }
        DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + 3) { go() }
    }

    /// Every 2 s until the new UI confirmed its boot (launch.json `confirmed`, written by the core), or the deadline:
    /// then the bundle that ran before comes back and `rolledBack` names this one (the core marks it bad).
    private static func watch(_ id: String, previous: SwitchedWebBundle, started: Date) {
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 2) {
            let launch = readJSON(otaDir.appendingPathComponent("launch.json")) ?? [:]
            guard runningId == id, launch["id"] as? String == id else { return switched.end() }
            if launch["confirmed"] as? Bool == true {
                log.info("Web update \(id, privacy: .public) started")
                return switched.end()
            }
            guard Date().timeIntervalSince(started) >= switchDeadline else { return watch(id, previous: previous, started: started) }
            log.error("Web update \(id, privacy: .public) did not start in time: back to the bundle before it")
            writeLaunch(["id": previous.id.map { $0 as Any } ?? NSNull(), "attempt": 0, "confirmed": true], rolledBack: id)
            restart(into: previous)
            switched.end()
        }
    }
}
