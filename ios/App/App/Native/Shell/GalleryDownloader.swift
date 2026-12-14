//
//  GalleryDownloader.swift — runs gallery and Manhwa downloads (CorePlugin.downloadFiles): several files of a post or
//  chapter at once. Every download names its site; the site's downloads share its connection budget (counted here,
//  request by request, so together they never pass it: they take turns, fewest open first) and its pace (gapMs
//  between two requests to the site). GalleryDownloadPlan.swift has the rules.
//    - Whole files go through a BACKGROUND URLSession (identifier based): a transfer keeps going while the app is in
//      the background or suspended, and iOS wakes the app to hand it over (AppDelegate's
//      handleEventsForBackgroundURLSession → GalleryBackgroundEvents). Each task carries "id/name/retag" in its
//      description, so a transfer finished after the page (or the app) restarted is still put in its folder.
//    - A request started while the app is in the BACKGROUND goes through the in-app `liveSession` instead: iOS treats
//      every background-session task created in the background as discretionary and may hold it for minutes or
//      hours (no byte arrives, the core's queue saw "No progress for a minute" three times and left the post out:
//      owner 2026-12-14, ~100 X posts with the screen off, build 441). DownloadKeepAlive keeps the app running while
//      downloads go, so an in-app request carries on. Its task ids are kept negative (slot) so they never collide
//      with the background session's.
//    - A big video (mp4/m4v/mov) is fetched as byte-range chunks (GalleryRangedFile.swift): the site's connections in
//      parallel (one at a time on a 1-connection site like X), each saved chunk kept for a resume, so a retry after a
//      stall or an expired address goes on from the last chunk instead of from zero.
//    - HLS streams are fetched piece by piece in the app (GalleryHLS.swift, pieces in flight = the budget), alone in
//      their download; a background task gives the current one time to finish when the app is sent to the
//      background. A stream the in-app route can't read is tried once more with AVFoundation's own downloader
//      (GalleryHLSFallback.swift) before it is skipped.
//    - Resume, never wipe: the post's folder is kept; files already saved whole are skipped (a video only when it is
//      playable); a failure keeps what was saved. Only cancel without `keep` deletes the folder.
//    - After the last file, each saved video's format is checked (GalleryNormalize.swift).
//  All state and every URLSession callback is on `queue`. The URLSession delegate calls: GalleryDownloaderTasks.swift.
//

import Foundation
import OSLog

final class GalleryDownloader: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    typealias Progress = @Sendable (_ done: Int, _ total: Int, _ fraction: Double, _ bytes: Int64) -> Void
    typealias Completion = @Sendable (Result<GalleryDownloadResult, GalleryDownloadFailure>) -> Void

    static let sessionId = "app.tachinovel.gallery-downloads"
    static let shared = GalleryDownloader()
    /// Failures and skips with their reason, into Diagnostics' native.log (DiagnosticsFiles.nativeLog).
    static let log = Logger(subsystem: "app.tachinovel", category: "gallery-downloads")

    let queue = DispatchQueue(label: "app.tachinovel.gallery-downloads", qos: .utility)
    var session: URLSession?
    /// Whole files and chunks started while the app is in the background (see the header), same delegate and queue.
    var liveSession: URLSession?
    /// HLS playlists and pieces (completion handlers, delivered on `queue` like the delegate calls).
    var hlsSession: URLSession?
    var jobs: [String: GalleryDownloadJob] = [:] // by id
    var sites: [String: GallerySite] = [:] // by the page's site key
    private var started = 0
    var byTask: [Int: GalleryTaskRef] = [:] // by URLSession task identifier
    /// Transfers of an earlier run of the app still going in the background session, by "id/name".
    var orphans: [String: URLSessionDownloadTask] = [:]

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
        // The page keeps each site within its budget (at most 6, GalleryDownloadPlan); this is only the outer bound.
        cfg.httpMaximumConnectionsPerHost = 8
        let made = URLSession(configuration: cfg, delegate: self, delegateQueue: ops)
        session = made
        let liveCfg = URLSessionConfiguration.default
        liveCfg.httpCookieStorage = .shared
        liveCfg.httpShouldSetCookies = true
        liveCfg.urlCache = nil
        liveCfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        liveCfg.timeoutIntervalForRequest = 60
        liveCfg.timeoutIntervalForResource = 6 * 3600
        liveCfg.waitsForConnectivity = false
        liveCfg.httpMaximumConnectionsPerHost = 8
        liveSession = URLSession(configuration: liveCfg, delegate: self, delegateQueue: ops)
        CoreTransferEvents.shared.watchApp() // inForeground: which session a new request goes through
        let hlsCfg = URLSessionConfiguration.default
        hlsCfg.httpCookieStorage = .shared
        hlsCfg.httpShouldSetCookies = true
        hlsCfg.urlCache = nil
        hlsCfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        hlsCfg.timeoutIntervalForRequest = 60
        hlsCfg.timeoutIntervalForResource = 600 // one piece or playlist
        hlsCfg.waitsForConnectivity = false
        hlsCfg.httpMaximumConnectionsPerHost = 16
        hlsSession = URLSession(configuration: hlsCfg, delegate: nil, delegateQueue: ops)
        // The shared downloader lives as long as the app: a strong capture is fine.
        made.getAllTasks { tasks in
            self.queue.async { self.collectOrphans(tasks) }
        }
    }

    // MARK: Calls (any thread)

    /// Starts (or resumes) a download into GalleryDownloads/<id>/. One per id: a second call for a running id fails
    /// with BUSY (the page then follows it with downloadStatus). `site`: the downloads sharing `connections` (requests
    /// open at once, 1-8, for all of them together) and `gapMs` (the least time between two requests to the site).
    func start(id: String, specs: [GalleryDownloadSpec], site rule: GallerySiteRule,
               progress: @escaping Progress, completion: @escaping Completion) {
        let key = rule.key, connections = rule.connections, gapMs = rule.gapMs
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
            let site = sites[key] ?? GallerySite(key: key, budget: 1, gapMs: 0)
            sites[key] = site
            site.budget = GalleryDownloadPlan.connections(connections) // the latest reading of the site's allowance
            site.gapMs = GalleryDownloadPlan.gap(gapMs)
            started += 1
            let job = GalleryDownloadJob(id: id, dir: dir, specs: specs, site: site, progress: progress, completion: completion)
            job.order = started
            jobs[id] = job
            GalleryDownloadHold.set(true)
            emit(job, force: true)
            Task { [self] in
                let found = await GalleryDownloadFolder.check(specs, in: dir)
                self.queue.async { [self] in
                    guard jobs[id] === job else { return }
                    job.complete = found.complete
                    job.redo = found.redo
                    job.ready = true
                    pump(job)
                }
            }
        }
    }

    /// Stops a running download for `id` (its call fails with CANCELLED). Without `keep` the folder is deleted; with
    /// `keep` only unfinished leftovers go (saved chunks stay for a resume). `done(deleted)`.
    func cancel(id: String, keep: Bool, then done: @escaping @Sendable (Bool) -> Void) {
        queue.async { [self] in
            if let job = jobs.removeValue(forKey: id) {
                stopWork(job)
                job.completion(.failure(GalleryDownloadFailure(message: "Download cancelled", code: "CANCELLED")))
                pumpSite(job.site) // its connections go to the site's other downloads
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
            let job = jobs[id]
            let active = job.map { (done: min($0.finished, $0.specs.count), total: $0.specs.count, fraction: $0.fraction) }
            var st = GalleryDownloadFolder.status(id: id, active: active)
            if let job { st.bytes = job.doneBytes + job.activeBytes }
            done(st)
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

    // MARK: Scheduling (on `queue`)

    /// Starts what the site's budget and pace allow (for `job` and the other downloads of its site).
    func pump(_ job: GalleryDownloadJob) {
        pumpSite(job.site)
    }

    /// Requests start while the site's downloads together have fewer open than its budget, one at a time for the
    /// download with the fewest open (then the oldest): more chunks of a big video already under way first, then its
    /// next file in order. Files already saved are taken without a request. An HLS stream runs alone in its download
    /// and gets what the site has free (growStreams). Each download is answered when all its files are done.
    func pumpSite(_ site: GallerySite) {
        let members = jobs.values.filter { $0.site === site && $0.ready && !$0.closing }.sorted { $0.order < $1.order }
        guard let session else {
            for job in members { fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"), at: nil) }
            return
        }
        for job in members { takeSaved(job) }
        while members.reduce(0, { $0 + $1.used }) < site.budget {
            guard let job = members.filter({ $0.hasWork && jobs[$0.id] === $0 }).min(by: { ($0.used, $0.order) < ($1.used, $1.order) }) else { break }
            guard paced(site) else { break }
            startOne(job, session: CoreTransferEvents.shared.inForeground ? session : (liveSession ?? session))
            takeSaved(job)
        }
        growStreams(members, site)
        for job in members where jobs[job.id] === job && !job.closing && job.finished >= job.specs.count && job.active.isEmpty { finishJob(job) }
    }

    /// Files found already saved: taken in order without a request.
    private func takeSaved(_ job: GalleryDownloadJob) {
        while job.nextIndex < job.specs.count {
            let spec = job.specs[job.nextIndex]
            let saved = job.complete[spec.name] ?? (job.redo.contains(spec.name) ? nil : GalleryDownloadFolder.savedFile(job.dir, spec.name))
            guard let saved else { return }
            job.results[job.nextIndex] = saved
            job.finished += 1
            job.nextIndex += 1
        }
    }

    /// One more request for `job`: a chunk of a big video under way, else its next file.
    private func startOne(_ job: GalleryDownloadJob, session: URLSession) {
        for index in job.active.keys.sorted() {
            guard let file = job.active[index], let ranged = file.ranged, ranged.total != nil, !ranged.stitching, !ranged.pending.isEmpty else { continue }
            return startChunk(job, file, ranged.pending.removeFirst(), session: session)
        }
        let index = job.nextIndex
        job.nextIndex += 1
        startFile(job, index: index, spec: job.specs[index], session: session)
    }

    /// An HLS stream takes what its site has free, now and whenever the site's other downloads free more.
    private func growStreams(_ members: [GalleryDownloadJob], _ site: GallerySite) {
        for job in members {
            for file in job.active.values where file.spec.hls {
                let free = site.budget - members.reduce(0) { $0 + $1.used }
                guard free > 0, file.window < GalleryDownloadPlan.maxConnections else { continue }
                file.window = min(GalleryDownloadPlan.maxConnections, file.window + free)
                file.hls?.setBudget(file.window)
            }
        }
    }

    /// True when a request to the site may start now (it is counted); else a pump is set for when its gap has passed.
    private func paced(_ site: GallerySite) -> Bool {
        let now = ProcessInfo.processInfo.systemUptime
        let wait = GalleryDownloadPlan.wait(lastStart: site.lastStart, gapMs: site.gapMs, now: now)
        if wait <= 0 {
            site.lastStart = now
            return true
        }
        if !site.paceWake {
            site.paceWake = true
            queue.asyncAfter(deadline: .now() + wait) { [weak self, weak site] in
                guard let self, let site else { return }
                site.paceWake = false
                self.pumpSite(site)
            }
        }
        return false
    }

    private func startFile(_ job: GalleryDownloadJob, index: Int, spec: GalleryDownloadSpec, session: URLSession) {
        let file = GalleryActiveFile(index: index, spec: spec)
        job.active[index] = file
        if spec.hls { return startHLS(job, file) }
        if let task = orphans.removeValue(forKey: "\(job.id)/\(spec.name)"), task.state == .running || task.state == .suspended {
            // Still going from before the restart: follow it instead of starting the same transfer again.
            file.task = task
            file.taskSlot = task.taskIdentifier
            byTask[task.taskIdentifier] = GalleryTaskRef(job: job, index: index, range: nil)
            task.resume()
            return
        }
        if GalleryDownloadFolder.isAVVideo(spec.name) {
            let ranged = GalleryRangedFile(connections: job.site.budget)
            ranged.adopt(spec.name, in: job.dir)
            file.ranged = ranged
            if ranged.total != nil {
                // A resume: the chunks saved before; the first new chunk's reply checks the file is still the same.
                file.bytes = ranged.bytes
                if ranged.pending.isEmpty { return stitch(job, file) }
                return startChunk(job, file, ranged.pending.removeFirst(), session: session)
            }
            // The first 1 MB: its reply says the size (206) or is the whole file (200, no ranges on this server).
            return startChunk(job, file, 0 ... GalleryDownloadPlan.probeBytes - 1, session: session)
        }
        var request = URLRequest(url: spec.url, timeoutInterval: 60)
        for (key, value) in spec.headers { request.setValue(value, forHTTPHeaderField: key) }
        request.allowsCellularAccess = spec.cellular
        let task = session.downloadTask(with: request)
        task.taskDescription = "\(job.id)/\(spec.name)/\(spec.retag ? 1 : 0)"
        file.task = task
        file.taskSlot = slot(task, session)
        byTask[file.taskSlot] = GalleryTaskRef(job: job, index: index, range: nil)
        task.resume()
    }

    func startChunk(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ range: ClosedRange<Int64>, session: URLSession) {
        guard let ranged = file.ranged else { return }
        let spec = file.spec
        var request = URLRequest(url: spec.url, timeoutInterval: 60)
        for (key, value) in spec.headers { request.setValue(value, forHTTPHeaderField: key) }
        request.setValue(GalleryDownloadPlan.rangeHeader(range), forHTTPHeaderField: "Range")
        // Byte offsets of the file itself (a compressed reply would count other bytes).
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.allowsCellularAccess = spec.cellular
        let task = session.downloadTask(with: request)
        task.taskDescription = "\(job.id)/\(spec.name)/\(spec.retag ? 1 : 0)/r\(range.lowerBound)-\(range.upperBound)"
        let key = slot(task, session)
        ranged.inFlight[key] = range
        ranged.tasks[key] = task
        byTask[key] = GalleryTaskRef(job: job, index: file.index, range: range)
        task.resume()
    }

    /// `task`'s key in byTask and in a ranged file's maps: a background-session task by its identifier, an in-app
    /// one (liveSession) by a negative number, so the two sessions' identifiers never collide.
    func slot(_ task: URLSessionTask, _ session: URLSession) -> Int {
        session === liveSession ? -1 - task.taskIdentifier : task.taskIdentifier
    }

    /// Every chunk is saved: they are joined off the queue (a 1 GB file takes about a second), then the file is done.
    func stitch(_ job: GalleryDownloadJob, _ file: GalleryActiveFile) {
        guard let ranged = file.ranged, let total = ranged.total, !ranged.stitching else { return }
        ranged.stitching = true
        file.fraction = 1
        emit(job, force: false)
        let parts = ranged.saved
        let spec = file.spec
        let dir = job.dir
        DispatchQueue.global(qos: .utility).async { [self] in
            let result = GalleryRangedFile.stitch(parts, total: total, spec: spec, in: dir)
            queue.async { [self] in
                guard jobs[job.id] === job, job.active[file.index] === file else { return }
                switch result {
                case .success(let saved):
                    fileDone(job, file, saved)
                case .failure(let failure):
                    fail(job, failure, at: file.index)
                }
            }
        }
    }

    func stopWork(_ job: GalleryDownloadJob) {
        for file in job.active.values {
            if let task = file.task {
                byTask.removeValue(forKey: file.taskSlot)
                task.cancel()
            }
            file.task = nil
            if let ranged = file.ranged {
                for id in ranged.tasks.keys { byTask.removeValue(forKey: id) }
                ranged.cancelAll()
            }
            file.hls?.cancel()
            file.hls = nil
            file.fallback?.cancel()
            file.fallback = nil
        }
        job.active.removeAll()
    }

    // Sent to the background, the chunks still to start used to be merged into one request (so a single background
    // task carried the rest). That task was then created in the background: discretionary, often held by iOS with
    // no byte for minutes (the core's queue gave up on it). Chunks now stay chunks and start on liveSession there.

    /// Every file saved or skipped: the formats are checked, the manifest marked complete, the call answered.
    private func finishJob(_ job: GalleryDownloadJob) {
        job.closing = true
        let files = job.files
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

    /// A failed run: what was saved stays (whole files and chunks: the next run resumes); unfinished leftovers go.
    func fail(_ job: GalleryDownloadJob, _ problem: GalleryDownloadFailure, at index: Int?) {
        guard jobs[job.id] === job else { return }
        let failure = problem.adding(Self.position(job, index))
        jobs.removeValue(forKey: job.id)
        if jobs.isEmpty { GalleryDownloadHold.set(false) }
        stopWork(job)
        GalleryDownloadFolder.removeLeftovers(job.dir)
        queue.async { [self] in pumpSite(job.site) } // its connections go to the site's other downloads
        let detail = failure.detail.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        let what = "\(job.id) failed [\(failure.code)]"
        Self.log.error("download \(what, privacy: .public): \(failure.message, privacy: .public) [\(detail, privacy: .public)]")
        job.completion(.failure(failure))
    }

    /// A file a stream route refused (protected, live, unreadable): left out, the rest of the download goes on.
    func skipOrFail(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ problem: GalleryDownloadFailure) {
        guard GalleryHLSTask.skippable.contains(problem.code) else { return fail(job, problem, at: file.index) }
        let failure = problem.adding(Self.position(job, file.index))
        let what = "\(job.id)/\(file.spec.name) [\(failure.code)]"
        let detail = failure.detail.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " ")
        Self.log.error("download skipped \(what, privacy: .public): \(failure.message, privacy: .public) [\(detail, privacy: .public)]")
        job.skipped.append(GalleryDownloadSkip(name: file.spec.name, code: failure.code, message: failure.message, detail: failure.detail))
        job.active.removeValue(forKey: file.index)
        job.finished += 1
        emit(job, force: true)
        pump(job)
    }

    func fileDone(_ job: GalleryDownloadJob, _ file: GalleryActiveFile, _ saved: GalleryDownloadedFile) {
        job.active.removeValue(forKey: file.index)
        job.doneBytes += max(file.bytes, saved.bytes)
        job.results[file.index] = saved
        job.finished += 1
        emit(job, force: true)
        pump(job)
    }

    /// The file a failure belongs to and how far the post got (merged into GalleryDownloadFailure.detail).
    private static func position(_ job: GalleryDownloadJob, _ index: Int?) -> [String: String] {
        var out = ["filesDone": "\(min(job.finished, job.specs.count)) of \(job.specs.count)"]
        if let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String { out["build"] = build }
        guard let index, index < job.specs.count else { return out }
        let spec = job.specs[index]
        out["file"] = spec.name
        if !spec.hls {
            let ranged = job.active[index]?.ranged
            out["kind"] = "file"
            out["route"] = ranged == nil ? "whole file" : "byte-range chunks"
            out["step"] = "fetch file"
            if let bytes = job.active[index]?.bytes, bytes > 0 { out["bytes"] = String(bytes) }
            if let ranged, let total = ranged.total { out["chunks"] = "\(ranged.saved.count) saved, \(ranged.pending.count) to go, total \(total)" }
        }
        return out
    }

    /// "galleryDownloadProgress": at most 4 times a second unless forced (start, each file done). `done` counts the
    /// files finished so far, saved or skipped.
    func emit(_ job: GalleryDownloadJob, force: Bool) {
        DownloadPulse.beat() // a sign of life for the screen-off downloads' stall check
        let now = ProcessInfo.processInfo.systemUptime
        if !force, now - job.lastEmit < 0.25 { return }
        job.lastEmit = now
        let total = job.specs.count
        let finished = min(job.finished, total)
        let running = job.active.values.reduce(0.0) { $0 + min(1, max(0, $1.fraction)) }
        let overall = total == 0 ? 1 : (Double(finished) + running) / Double(total)
        job.fraction = min(0.99, max(0, overall))
        job.progress(finished, total, job.fraction, job.doneBytes + job.activeBytes)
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
}

/// A site's download allowance as the page reads it: `connections` open at once (1-8, shared by all its downloads)
/// and `gapMs`, the least time between two requests to it.
struct GallerySiteRule {
    let key: String
    let connections: Int
    let gapMs: Int
}
