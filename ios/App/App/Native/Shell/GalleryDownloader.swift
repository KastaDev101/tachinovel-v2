//
//  GalleryDownloader.swift — runs gallery downloads (CorePlugin.downloadFiles), one file after another per post.
//    - Whole files go through a BACKGROUND URLSession (identifier based): a transfer keeps going while the app is in
//      the background or suspended, and iOS wakes the app to hand it over (AppDelegate's
//      handleEventsForBackgroundURLSession → GalleryBackgroundEvents). Each task carries "id/name/retag" in its
//      description, so a transfer finished after the page (or the app) restarted is still put in its folder.
//    - HLS streams are fetched piece by piece in the app (GalleryHLS.swift); a background task gives the current one
//      time to finish when the app is sent to the background. A stream the in-app route can't read is tried once more
//      with AVFoundation's own downloader (GalleryHLSFallback.swift) before it is skipped.
//    - Resume, never wipe: the post's folder is kept; files already saved whole are skipped (a video only when it is
//      playable); a failure keeps what was saved. Only cancel without `keep` deletes the folder.
//    - After the last file, each saved video's format is checked (GalleryNormalize.swift).
//  All state and every URLSession callback is on `queue`.
//

import Foundation
import OSLog
import UIKit

/// One downloadFiles call.
final class GalleryDownloadJob: @unchecked Sendable {
    let id: String
    let dir: URL
    let specs: [GalleryDownloadSpec]
    let progress: GalleryDownloader.Progress
    let completion: GalleryDownloader.Completion
    var index = 0
    var done: [GalleryDownloadedFile] = []
    var skipped: [GalleryDownloadSkip] = []
    /// Files found whole when the job started, and files there that must be fetched again (unplayable).
    var complete: [String: GalleryDownloadedFile] = [:]
    var redo = Set<String>()
    var ready = false
    var task: URLSessionDownloadTask?
    var hls: GalleryHLSTask?
    var fallback: GalleryHLSFallback?
    var failure: GalleryDownloadFailure?
    var lastEmit: TimeInterval = 0
    var fraction = 0.0
    /// Bytes received by this call: files finished, and the current file so far (the page's throughput controller).
    var doneBytes: Int64 = 0
    var fileBytes: Int64 = 0

    init(id: String, dir: URL, specs: [GalleryDownloadSpec],
         progress: @escaping GalleryDownloader.Progress,
         completion: @escaping GalleryDownloader.Completion) {
        self.id = id
        self.dir = dir
        self.specs = specs
        self.progress = progress
        self.completion = completion
    }
}

/// The completion handlers iOS hands over (AppDelegate) when it wakes the app for finished background transfers,
/// by session identifier; each session calls finish once it delivered its events.
@MainActor
enum GalleryBackgroundEvents {
    private static var pending: [String: () -> Void] = [:]

    /// True when `identifier` is one of the gallery sessions (its session is made now, so it delivers the events).
    static func take(_ identifier: String, _ completion: @escaping () -> Void) -> Bool {
        switch identifier {
        case GalleryDownloader.sessionId:
            pending[identifier] = completion
            _ = GalleryDownloader.shared
            return true
        case GalleryAssetDownloads.sessionId:
            pending[identifier] = completion
            _ = GalleryAssetDownloads.shared
            return true
        case AnimeAssetDownloads.sessionId:
            pending[identifier] = completion
            _ = AnimeAssetDownloads.shared
            return true
        default:
            return false
        }
    }

    static func finish(_ identifier: String) {
        pending.removeValue(forKey: identifier)?()
    }
}

/// Keeps the app running a little while a download is going when it is sent to the background (HLS pieces are
/// fetched in the app; whole files carry on in the background session regardless).
@MainActor
enum GalleryDownloadHold {
    private static var task = UIBackgroundTaskIdentifier.invalid

    nonisolated static func set(_ on: Bool) {
        DispatchQueue.main.async { MainActor.assumeIsolated { on ? start() : stop() } }
    }

    private static func start() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "gallery-downloads") {
            Task { @MainActor in GalleryDownloadHold.stop() }
        }
    }

    private static func stop() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

final class GalleryDownloader: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    typealias Progress = @Sendable (_ done: Int, _ total: Int, _ fraction: Double, _ bytes: Int64) -> Void
    typealias Completion = @Sendable (Result<GalleryDownloadResult, GalleryDownloadFailure>) -> Void

    static let sessionId = "app.tachinovel.gallery-downloads"
    static let shared = GalleryDownloader()
    /// Failures and skips with their reason, into Diagnostics' native.log (DiagnosticsFiles.nativeLog).
    static let log = Logger(subsystem: "app.tachinovel", category: "gallery-downloads")

    let queue = DispatchQueue(label: "app.tachinovel.gallery-downloads", qos: .utility)
    private var session: URLSession?
    /// HLS playlists and pieces (completion handlers, delivered on `queue` like the delegate calls).
    private var hlsSession: URLSession?
    private var jobs: [String: GalleryDownloadJob] = [:] // by id
    private var byTask: [Int: GalleryDownloadJob] = [:] // by URLSession task identifier
    /// Transfers of an earlier run of the app still going in the background session, by "id/name".
    private var orphans: [String: URLSessionDownloadTask] = [:]

    private override init() {
        super.init()
        let ops = OperationQueue()
        ops.maxConcurrentOperationCount = 1
        ops.underlyingQueue = queue
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.sessionId)
        cfg.sessionSendsLaunchEvents = true
        cfg.isDiscretionary = false
        cfg.httpCookieStorage = .shared // cookies a passed site check left go along (like GalleryVideo)
        cfg.httpShouldSetCookies = true
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 60
        cfg.timeoutIntervalForResource = 6 * 3600
        cfg.httpMaximumConnectionsPerHost = 8 // the page's queue runs up to 8 posts at once (fewer per site)
        let made = URLSession(configuration: cfg, delegate: self, delegateQueue: ops)
        session = made
        let hlsCfg = URLSessionConfiguration.default
        hlsCfg.httpCookieStorage = .shared
        hlsCfg.httpShouldSetCookies = true
        hlsCfg.urlCache = nil
        hlsCfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        hlsCfg.timeoutIntervalForRequest = 60
        hlsCfg.timeoutIntervalForResource = 600 // one piece or playlist
        hlsCfg.waitsForConnectivity = false
        hlsCfg.httpMaximumConnectionsPerHost = 16 // several HLS posts, each fetching up to 4 pieces at once
        hlsSession = URLSession(configuration: hlsCfg, delegate: nil, delegateQueue: ops)
        // The shared downloader lives as long as the app: a strong capture is fine.
        made.getAllTasks { tasks in
            self.queue.async { self.collectOrphans(tasks) }
        }
    }

    // MARK: Calls (any thread)

    /// Starts (or resumes) a download into GalleryDownloads/<id>/. One per id: a second call for a running id fails
    /// with BUSY (the page then follows it with downloadStatus).
    func start(id: String, specs: [GalleryDownloadSpec], progress: @escaping Progress, completion: @escaping Completion) {
        queue.async { [self] in
            if jobs[id] != nil {
                completion(.failure(GalleryDownloadFailure(message: "BUSY", code: "BUSY")))
                return
            }
            let dir: URL
            do {
                dir = try GalleryDownloadStore.folder(for: id)
                if !FileManager.default.fileExists(atPath: dir.path) {
                    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true, attributes: GalleryDownloadStore.protection)
                }
            } catch {
                completion(.failure(GalleryDownloadFailure.saveFailed("Could not make the download folder (\(error.localizedDescription))", error)))
                return
            }
            GalleryDownloadFolder.removeLeftovers(dir)
            GalleryDownloadFolder.writeManifest(GalleryDownloadManifest(expected: specs.map(\.name), skipped: [], complete: false), to: dir)
            let job = GalleryDownloadJob(id: id, dir: dir, specs: specs, progress: progress, completion: completion)
            jobs[id] = job
            GalleryDownloadHold.set(true)
            emit(job, fileFraction: 0, force: true)
            Task { [self] in
                let found = await GalleryDownloadFolder.check(specs, in: dir)
                self.queue.async { [self] in
                    guard jobs[id] === job else { return }
                    job.complete = found.complete
                    job.redo = found.redo
                    job.ready = true
                    next(job)
                }
            }
        }
    }

    /// Stops a running download for `id` (its call fails with CANCELLED). Without `keep` the folder is deleted; with
    /// `keep` only unfinished leftovers go. `done(deleted)`.
    func cancel(id: String, keep: Bool, then done: @escaping @Sendable (Bool) -> Void) {
        queue.async { [self] in
            if let job = jobs.removeValue(forKey: id) {
                stopWork(job)
                job.completion(.failure(GalleryDownloadFailure(message: "Download cancelled", code: "CANCELLED")))
            }
            if jobs.isEmpty { GalleryDownloadHold.set(false) }
            let delete = !keep
            if delete {
                GalleryDownloadStore.removeFolder(for: id)
            } else if let dir = try? GalleryDownloadStore.folder(for: id) {
                GalleryDownloadFolder.removeLeftovers(dir)
            }
            done(delete)
        }
    }

    /// The page's view of `id`: running or not, and what the folder holds.
    func status(id: String, then done: @escaping @Sendable (GalleryDownloadStatus) -> Void) {
        queue.async { [self] in
            let active = jobs[id].map { (done: min($0.index, $0.specs.count), total: $0.specs.count, fraction: $0.fraction) }
            done(GalleryDownloadFolder.status(id: id, active: active))
        }
    }

    /// Ids downloading right now.
    func activeIds(then done: @escaping @Sendable ([String]) -> Void) {
        queue.async { [self] in done(Array(jobs.keys).sorted()) }
    }

    /// Deletes the hidden half-written files cut-off runs left in every download folder but the running ones
    /// (GalleryDownloadFolder.sweepHalfWritten): `done(removed, bytes)`.
    func sweepLeftovers(then done: @escaping @Sendable (Int, Int64) -> Void) {
        queue.async { [self] in
            let swept = GalleryDownloadFolder.sweepHalfWritten(skip: Set(jobs.keys))
            done(swept.removed, swept.bytes)
        }
    }

    // MARK: On `queue`

    private func collectOrphans(_ tasks: [URLSessionTask]) {
        for case let task as URLSessionDownloadTask in tasks {
            guard let key = Self.key(task.taskDescription), byTask[task.taskIdentifier] == nil else { continue }
            if task.state == .running || task.state == .suspended { orphans[key] = task }
        }
    }

    /// "id/name/retag" → "id/name".
    private static func key(_ description: String?) -> String? {
        let parts = (description ?? "").split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 3, !parts[0].isEmpty, !parts[1].isEmpty else { return nil }
        return "\(parts[0])/\(parts[1])"
    }

    private func stopWork(_ job: GalleryDownloadJob) {
        if let task = job.task {
            byTask.removeValue(forKey: task.taskIdentifier)
            task.cancel()
        }
        job.task = nil
        job.hls?.cancel()
        job.hls = nil
        job.fallback?.cancel()
        job.fallback = nil
    }

    private func next(_ job: GalleryDownloadJob) {
        guard jobs[job.id] === job, job.ready else { return }
        while job.index < job.specs.count {
            let spec = job.specs[job.index]
            let found = job.complete[spec.name] ?? (job.redo.contains(spec.name) ? nil : GalleryDownloadFolder.savedFile(job.dir, spec.name))
            guard let file = found else { break }
            job.done.append(file)
            job.index += 1
        }
        if job.index >= job.specs.count { return finishJob(job) }
        guard let session else {
            return fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"))
        }
        let spec = job.specs[job.index]
        job.failure = nil
        if spec.hls { return startHLS(job, spec: spec) }
        if let task = orphans.removeValue(forKey: "\(job.id)/\(spec.name)"), task.state == .running || task.state == .suspended {
            // Still going from before the restart: follow it instead of starting the same transfer again.
            job.task = task
            byTask[task.taskIdentifier] = job
            task.resume()
            return
        }
        var request = URLRequest(url: spec.url, timeoutInterval: 60)
        for (key, value) in spec.headers { request.setValue(value, forHTTPHeaderField: key) }
        request.allowsCellularAccess = spec.cellular
        let task = session.downloadTask(with: request)
        task.taskDescription = "\(job.id)/\(spec.name)/\(spec.retag ? 1 : 0)"
        job.task = task
        byTask[task.taskIdentifier] = job
        task.resume()
    }

    /// Every file saved or skipped: the formats are checked, the manifest marked complete, the call answered.
    private func finishJob(_ job: GalleryDownloadJob) {
        let files = job.done
        job.progress(job.specs.count, job.specs.count, 0.99, job.doneBytes)
        Task { [self] in
            let checked = await GalleryNormalize.run(files)
            queue.async { [self] in
                guard jobs[job.id] === job else { return }
                jobs.removeValue(forKey: job.id)
                if jobs.isEmpty { GalleryDownloadHold.set(false) }
                let manifest = GalleryDownloadManifest(expected: job.specs.map(\.name), skipped: job.skipped.map(\.name), complete: true)
                GalleryDownloadFolder.writeManifest(manifest, to: job.dir)
                job.progress(job.specs.count, job.specs.count, 1, job.doneBytes)
                job.completion(.success(GalleryDownloadResult(dir: job.dir.path, files: checked, skipped: job.skipped)))
            }
        }
    }

    /// A failed run: what was saved stays (the next run resumes); unfinished leftovers go.
    private func fail(_ job: GalleryDownloadJob, _ problem: GalleryDownloadFailure) {
        guard jobs[job.id] === job else { return }
        let failure = problem.adding(Self.position(job))
        jobs.removeValue(forKey: job.id)
        if jobs.isEmpty { GalleryDownloadHold.set(false) }
        stopWork(job)
        GalleryDownloadFolder.removeLeftovers(job.dir)
        let detail = failure.detail.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        let what = "\(job.id) failed [\(failure.code)]"
        Self.log.error("download \(what, privacy: .public): \(failure.message, privacy: .public) [\(detail, privacy: .public)]")
        job.completion(.failure(failure))
    }

    /// An HLS file: saved as one MP4; a stream the in-app route can't read gets AVFoundation's downloader; protected,
    /// live and too-large streams are skipped.
    private func startHLS(_ job: GalleryDownloadJob, spec: GalleryDownloadSpec) {
        guard let hlsSession else {
            return fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"))
        }
        let hls = GalleryHLSTask(spec: spec, dir: job.dir, session: hlsSession, queue: queue)
        job.hls = hls
        hls.start(progress: { [weak self] fraction, bytes in
            guard let self, self.jobs[job.id] === job, job.hls === hls else { return }
            job.fileBytes = bytes
            self.emit(job, fileFraction: fraction * 0.98, force: false)
        }, completion: { [weak self] result in
            guard let self, self.jobs[job.id] === job, job.hls === hls else { return }
            job.hls = nil
            switch result {
            case .success(let file):
                self.fileDone(job, file)
            case .failure(let failure) where failure.code == "UNSUPPORTED":
                self.startFallback(job, spec: spec, first: failure)
            case .failure(let failure):
                self.skipOrFail(job, spec: spec, failure)
            }
        })
    }

    private func startFallback(_ job: GalleryDownloadJob, spec: GalleryDownloadSpec, first: GalleryDownloadFailure) {
        let fallback = GalleryHLSFallback(spec: spec, dir: job.dir, queue: queue)
        job.fallback = fallback
        fallback.start(progress: { [weak self] fraction in
            guard let self, self.jobs[job.id] === job, job.fallback === fallback else { return }
            self.emit(job, fileFraction: fraction * 0.98, force: false)
        }, completion: { [weak self] result in
            guard let self, self.jobs[job.id] === job, job.fallback === fallback else { return }
            job.fallback = nil
            switch result {
            case .success(let file):
                self.fileDone(job, file)
            case .failure(let failure):
                // Both routes' reasons, so the message names each step that failed (owner 2026-12-11: only "couldn't
                // be copied to MP4" was shown, and why the first route refused was lost).
                let both = failure.code == "UNAVAILABLE" ? first.message : "\(first.message) \(failure.message)"
                // Both routes' details: the AVFoundation route's as they are, the in-app route's as "inApp.<key>".
                var detail = failure.detail
                for (key, value) in first.detail { detail["inApp." + key] = value }
                self.skipOrFail(job, spec: spec, GalleryDownloadFailure(message: both, code: failure.code, detail: detail))
            }
        })
    }

    private func skipOrFail(_ job: GalleryDownloadJob, spec: GalleryDownloadSpec, _ problem: GalleryDownloadFailure) {
        guard GalleryHLSTask.skippable.contains(problem.code) else { return fail(job, problem) }
        let failure = problem.adding(Self.position(job))
        job.fileBytes = 0
        let what = "\(job.id)/\(spec.name) [\(failure.code)]"
        let detail = failure.detail.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        Self.log.error("download skipped \(what, privacy: .public): \(failure.message, privacy: .public) [\(detail, privacy: .public)]")
        job.skipped.append(GalleryDownloadSkip(name: spec.name, code: failure.code, message: failure.message, detail: failure.detail))
        job.index += 1
        emit(job, fileFraction: 0, force: true)
        next(job)
    }

    private func fileDone(_ job: GalleryDownloadJob, _ file: GalleryDownloadedFile) {
        job.doneBytes += max(job.fileBytes, file.bytes)
        job.fileBytes = 0
        job.done.append(file)
        job.index += 1
        emit(job, fileFraction: 0, force: true)
        next(job)
    }

    /// The file a failure belongs to and how far the post got (merged into GalleryDownloadFailure.detail).
    private static func position(_ job: GalleryDownloadJob) -> [String: String] {
        var out = ["filesDone": "\(min(job.index, job.specs.count)) of \(job.specs.count)"]
        if let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String { out["build"] = build }
        guard job.index < job.specs.count else { return out }
        let spec = job.specs[job.index]
        out["file"] = spec.name
        if !spec.hls {
            out["kind"] = "file"
            out["route"] = "whole file"
            out["step"] = "fetch file"
            if job.fileBytes > 0 { out["bytes"] = String(job.fileBytes) }
        }
        return out
    }

    /// "galleryDownloadProgress": at most 4 times a second unless forced (start, each file done). `done` counts the
    /// files finished so far, saved or skipped.
    private func emit(_ job: GalleryDownloadJob, fileFraction: Double, force: Bool) {
        let now = ProcessInfo.processInfo.systemUptime
        if !force, now - job.lastEmit < 0.25 { return }
        job.lastEmit = now
        let total = job.specs.count
        let finished = min(job.index, total)
        let overall = total == 0 ? 1 : (Double(finished) + fileFraction) / Double(total)
        job.fraction = min(0.99, max(0, overall))
        job.progress(finished, total, job.fraction, job.doneBytes + job.fileBytes)
    }

    private func activeJob(_ task: URLSessionTask) -> GalleryDownloadJob? {
        guard let job = byTask[task.taskIdentifier], jobs[job.id] === job else { return nil }
        return job
    }

    /// A transfer started by an earlier run, finished now: its file goes into its post's folder (when the folder is
    /// still there and no running job is fetching that same file).
    private func placeOrphan(_ task: URLSessionDownloadTask, at location: URL) {
        let parts = (task.taskDescription ?? "").split(separator: "/", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 3, let id = GalleryDownloadStore.cleanId(parts[0]), GalleryDownloadStore.isPlainName(parts[1]),
              let dir = try? GalleryDownloadStore.folder(for: id), FileManager.default.fileExists(atPath: dir.path) else { return }
        if let job = jobs[id], job.index < job.specs.count, job.specs[job.index].name == parts[1] { return }
        let spec = GalleryDownloadSpec(url: task.originalRequest?.url ?? dir, headers: [:], name: parts[1], retag: parts[2] == "1", hls: false)
        _ = try? GalleryDownloadStore.place(location, response: task.response, into: dir, spec: spec)
    }

    // MARK: URLSessionDownloadDelegate (on `queue`)

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let job = activeJob(downloadTask), job.failure == nil, job.index < job.specs.count else { return }
        let name = job.specs[job.index].name
        if let http = downloadTask.response as? HTTPURLResponse, !(200 ... 299).contains(http.statusCode) {
            let status = http.statusCode
            let message = "\(name): the server answered HTTP \(status)\(Self.retryAfter(http))"
            job.failure = GalleryDownloadFailure(message: message, code: "HTTP_\(status)", detail: ["http": String(status)])
            downloadTask.cancel()
            return
        }
        if totalBytesWritten > GalleryDownloadStore.maxFileBytes || totalBytesExpectedToWrite > GalleryDownloadStore.maxFileBytes {
            job.failure = GalleryDownloadFailure(message: "\(name): larger than 2 GB", code: "TOO_LARGE")
            downloadTask.cancel()
            return
        }
        var fraction = 0.0
        if totalBytesExpectedToWrite > 0 {
            fraction = min(1, Double(totalBytesWritten) / Double(totalBytesExpectedToWrite))
        }
        job.fileBytes = totalBytesWritten
        emit(job, fileFraction: fraction, force: false)
    }

    /// " (retry after 30 s)" from a 429/503 answer's Retry-After (seconds or a date), else "". The page's queue reads it.
    static func retryAfter(_ http: HTTPURLResponse) -> String {
        guard http.statusCode == 429 || http.statusCode == 503, let raw = http.value(forHTTPHeaderField: "Retry-After") else { return "" }
        let text = raw.trimmingCharacters(in: .whitespaces)
        if let seconds = Double(text) { return " (retry after \(Int(max(0, seconds))) s)" }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        guard let date = format.date(from: text) else { return "" }
        return " (retry after \(Int(max(0, date.timeIntervalSinceNow))) s)"
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The temporary file is deleted when this returns: it is moved into place here.
        guard let job = activeJob(downloadTask) else { return placeOrphan(downloadTask, at: location) }
        guard job.failure == nil, job.index < job.specs.count else { return }
        let spec = job.specs[job.index]
        do {
            let file = try GalleryDownloadStore.place(location, response: downloadTask.response, into: job.dir, spec: spec)
            job.done.append(file)
        } catch let failure as GalleryDownloadFailure {
            job.failure = failure
        } catch {
            job.failure = GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let job = activeJob(task) else {
            byTask.removeValue(forKey: task.taskIdentifier)
            if let key = Self.key(task.taskDescription), orphans[key] === task { orphans.removeValue(forKey: key) }
            return
        }
        byTask.removeValue(forKey: task.taskIdentifier)
        job.task = nil
        guard job.index < job.specs.count else { return }
        let name = job.specs[job.index].name
        if let failure = job.failure { return fail(job, failure) }
        if let error {
            let detail = GalleryDownloadFailure.describe(error)
            return fail(job, GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK", detail: detail))
        }
        guard let saved = job.done.last, saved.name == name else {
            return fail(job, GalleryDownloadFailure(message: "\(name): the download produced no file", code: "NETWORK"))
        }
        job.doneBytes += max(job.fileBytes, saved.bytes)
        job.fileBytes = 0
        job.index += 1
        emit(job, fileFraction: 0, force: true)
        next(job)
    }

    /// iOS delivered every event of a wake-up for finished background transfers.
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { MainActor.assumeIsolated { GalleryBackgroundEvents.finish(Self.sessionId) } }
    }
}
