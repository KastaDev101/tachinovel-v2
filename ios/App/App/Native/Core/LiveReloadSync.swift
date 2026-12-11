//
//  LiveReloadSync.swift — Live Reload's network side (LiveReload.swift): the PC's manifest, the build's files into
//  <Application Support>/TachiNovel/live/<build>/, and the long poll that waits for the next build. The PC server is
//  tools/live-reload/server.ts: GET /live/ping, /live/manifest.json, /live/file/<path>, /live/wait?since=<build>, each
//  with the pairing code in X-Live-Token.
//
//  One build at a time: every file must match the manifest's SHA-256 and carry the same X-Live-Build header. A file
//  from another build means the PC rebuilt mid-download: the whole download starts again from the new manifest (up to
//  3 times), else the build is refused. The UI and the core therefore never come from two builds.
//

import CryptoKit
import Foundation

struct LiveManifestFile: Decodable, Sendable, Equatable {
    let path: String
    let sha256: String
    let size: Int
}

/// The PC's description of one build (LiveManifest in src/ui/native/live-reload-policy.ts).
struct LiveManifest: Decodable, Sendable, Equatable {
    static let version = 1
    static let maxFiles = 500
    static let maxBytes = 64 * 1024 * 1024

    let v: Int
    let build: String
    /// SHA-256 over core/**: a different one restarts the core.
    let coreHash: String
    /// SHA-256 over the page's files: a different one (alone) reloads the page.
    let uiHash: String
    let builtAt: String
    let files: [LiveManifestFile]

    /// Relative, forward slashes, plain characters, no "." or ".." parts (isSafeLivePath).
    static func isSafePath(_ p: String) -> Bool {
        let allowed = Set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._/-")
        guard !p.isEmpty, p.count <= 200, !p.hasPrefix("/"), p.allSatisfy({ allowed.contains($0) }) else { return false }
        return p.split(separator: "/", omittingEmptySubsequences: false).allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    private static func isHex(_ s: String, count: ClosedRange<Int>) -> Bool {
        count.contains(s.count) && s.allSatisfy { "0123456789abcdef".contains($0) }
    }

    /// Why this manifest can't be used, or [] (manifestProblems).
    var problems: [String] {
        var out: [String] = []
        if v != Self.version { out.append("manifest version \(v), this app reads \(Self.version)") }
        if !Self.isHex(build, count: 12...64) { out.append("bad build id") }
        if files.isEmpty || files.count > Self.maxFiles { out.append("\(files.count) files") }
        if files.reduce(0, { $0 + $1.size }) > Self.maxBytes { out.append("too large") }
        var seen = Set<String>()
        for f in files {
            if !Self.isSafePath(f.path) { out.append("unsafe path \(f.path)") }
            if !Self.isHex(f.sha256, count: 64...64) { out.append("bad hash for \(f.path)") }
            if !seen.insert(f.path).inserted { out.append("duplicate \(f.path)") }
        }
        for need in ["index.html", "core/core.js"] where !seen.contains(need) { out.append("missing \(need)") }
        return out
    }
}

/// A downloaded, checked build.
struct LiveBuild: Sendable {
    let manifest: LiveManifest
    let root: URL
}

enum LiveReloadError: Error, Sendable {
    case notFound, wrongCode, locked, building, changedDuringDownload, slow
    case refused(String)

    /// Banner and settings-screen wording.
    var banner: String {
        switch self {
        case .notFound: return "Live Reload: PC not found"
        case .wrongCode: return "Live Reload: wrong pairing code"
        case .locked: return "Live Reload: too many wrong codes, wait 10 minutes"
        case .building: return "Live Reload: the PC is still building"
        case .changedDuringDownload: return "Live Reload: the PC kept rebuilding during the download"
        case .slow: return "Live Reload: the PC took too long"
        case .refused(let why): return "Live Reload: build refused (\(why))"
        }
    }

    var code: String {
        switch self {
        case .notFound: return "NOT_FOUND"
        case .wrongCode: return "BAD_CODE"
        case .locked: return "LOCKED"
        case .building: return "BUILDING"
        case .changedDuringDownload, .refused: return "REFUSED"
        case .slow: return "TIMEOUT"
        }
    }
}

/// Set by the download task before its semaphore is signalled; read after the wait.
private final class LiveResultBox: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Result<LiveBuild, LiveReloadError>?

    func set(_ result: Result<LiveBuild, LiveReloadError>) {
        lock.lock()
        value = result
        lock.unlock()
    }

    func get() -> Result<LiveBuild, LiveReloadError>? {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
}

/// One PC (address + pairing code). Any thread.
final class LiveReloadClient: Sendable {
    let host: LiveHost
    private let token: String
    private let session: URLSession

    init(host: LiveHost, token: String) {
        self.host = host
        self.token = token
        let config = URLSessionConfiguration.ephemeral
        config.waitsForConnectivity = false
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.httpMaximumConnectionsPerHost = 4
        session = URLSession(configuration: config)
    }

    deinit {
        session.finishTasksAndInvalidate()
    }

    /// GET `path`; HTTP errors become LiveReloadError, a network failure "PC not found".
    private func get(_ path: String, timeout: TimeInterval) async throws -> (Data, HTTPURLResponse) {
        guard let url = URL(string: "http://\(host.ip):\(host.port)\(path)") else { throw LiveReloadError.notFound }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.setValue(token, forHTTPHeaderField: LiveReload.tokenHeader)
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw (error as? URLError)?.code == .cancelled ? CancellationError() : LiveReloadError.notFound
        }
        guard let http = response as? HTTPURLResponse else { throw LiveReloadError.notFound }
        switch http.statusCode {
        case 200: return (data, http)
        case 401, 403: throw LiveReloadError.wrongCode
        case 429: throw LiveReloadError.locked
        case 503: throw LiveReloadError.building
        default: throw LiveReloadError.refused("HTTP \(http.statusCode)")
        }
    }

    func manifest(timeout: TimeInterval) async throws -> LiveManifest {
        let (data, _) = try await get("/live/manifest.json", timeout: timeout)
        guard let manifest = try? JSONDecoder().decode(LiveManifest.self, from: data) else { throw LiveReloadError.refused("unreadable manifest") }
        let problems = manifest.problems
        guard problems.isEmpty else { throw LiveReloadError.refused(problems.prefix(3).joined(separator: ", ")) }
        return manifest
    }

    /// The long poll: the PC answers when its build differs from `build`, or after ~25 s with the same one.
    func waitForChange(since build: String) async throws -> String? {
        let (data, _) = try await get("/live/wait?since=\(build)", timeout: 40)
        return ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["build"] as? String
    }

    /// One file, checked against the manifest, into the staging folder.
    private func fetch(_ file: LiveManifestFile, build: String, into staging: URL, timeout: TimeInterval) async throws {
        let (data, http) = try await get("/live/file/\(file.path)", timeout: timeout)
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard sha == file.sha256, http.value(forHTTPHeaderField: "X-Live-Build") == build else {
            throw LiveReloadError.changedDuringDownload
        }
        let url = staging.appendingPathComponent(file.path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
    }

    /// The manifest's files into live/<build>/ (an already complete copy is reused), all or nothing.
    func download(_ manifest: LiveManifest, timeout: TimeInterval) async throws -> URL {
        let fm = FileManager.default
        let dir = LiveReload.liveDir.appendingPathComponent(manifest.build, isDirectory: true)
        if fm.fileExists(atPath: dir.appendingPathComponent(".complete").path) { return dir }
        let staging = LiveReload.liveDir.appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        do {
            try await withThrowingTaskGroup(of: Void.self) { group in
                for file in manifest.files {
                    group.addTask { try await self.fetch(file, build: manifest.build, into: staging, timeout: timeout) }
                }
                try await group.waitForAll()
            }
            try Data().write(to: staging.appendingPathComponent(".complete"))
            try? fm.removeItem(at: dir)
            try fm.moveItem(at: staging, to: dir)
            return dir
        } catch {
            try? fm.removeItem(at: staging)
            throw error
        }
    }

    /// Manifest, then its files; a file from a newer build starts over with the new manifest (3 tries).
    func sync(manifestWait: TimeInterval, fileWait: TimeInterval) async throws -> LiveBuild {
        var attempt = 0
        while true {
            attempt += 1
            let manifest = try await manifest(timeout: manifestWait)
            do {
                return LiveBuild(manifest: manifest, root: try await download(manifest, timeout: fileWait))
            } catch LiveReloadError.changedDuringDownload where attempt < 3 {
                continue
            }
        }
    }

    /// For the launch (WebBundle decides before the WebView or the core load anything): waits at most `total` s.
    func syncBlocking(manifestWait: TimeInterval, total: TimeInterval) -> Result<LiveBuild, LiveReloadError> {
        let box = LiveResultBox()
        let done = DispatchSemaphore(value: 0)
        let task = Task.detached(priority: .userInitiated) { [self] in
            do {
                box.set(.success(try await sync(manifestWait: manifestWait, fileWait: 8)))
            } catch let error as LiveReloadError {
                box.set(.failure(error))
            } catch {
                box.set(.failure(.notFound))
            }
            done.signal()
        }
        guard done.wait(timeout: .now() + total) == .success else {
            task.cancel()
            return .failure(.slow)
        }
        return box.get() ?? .failure(.slow)
    }
}

/// While a PC build runs: waits for the next one, downloads it and applies it. Any thread.
final class LiveReloadWatcher: @unchecked Sendable {
    private let lock = NSLock()
    private var task: Task<Void, Never>?

    func start() {
        lock.lock()
        defer { lock.unlock() }
        guard task == nil else { return }
        task = Task.detached(priority: .utility) { await LiveReloadWatcher.loop() }
    }

    func stop() {
        lock.lock()
        task?.cancel()
        task = nil
        lock.unlock()
    }

    private static func loop() async {
        guard let host = LiveReload.state.current.host else { return }
        let client = LiveReloadClient(host: host, token: LiveReload.settings.token)
        while !Task.isCancelled {
            guard let running = LiveReload.state.current.manifest?.build else { return }
            do {
                let next = try await client.waitForChange(since: running)
                LiveReload.setReachable(true)
                guard let next, next != running else { continue }
                let build = try await client.sync(manifestWait: 10, fileWait: 20)
                if Task.isCancelled { return }
                LiveReload.log.info("Live Reload: PC build \(build.manifest.build, privacy: .public)")
                LiveReload.apply(build)
            } catch {
                if Task.isCancelled { return }
                if let problem = error as? LiveReloadError, case .refused = problem { LiveReload.announce(problem.banner) }
                LiveReload.setReachable(false)
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
        }
    }
}
