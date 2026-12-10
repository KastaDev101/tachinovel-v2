//
//  GalleryDownloads.swift — private downloads of gallery photos and videos, kept inside the app only:
//  Library/Application Support/GalleryDownloads/<id>/ (not Documents, so the Files app never lists them; Photos
//  is never touched; Spotlight doesn't index app containers), excluded from iCloud/device backup, file protection
//  "complete until first unlock". JS side: TachiNative.downloadFiles / cancelDownload / deleteDownload /
//  downloadsUsage / downloadsDir and the "galleryDownloadProgress" event (src/ui/native/prelude.ts). A spec with
//  `hls` is an .m3u8 stream saved as one MP4 by GalleryHLSTask (GalleryHLS.swift); a protected or unreadable stream
//  is skipped (reported in the result) instead of failing the whole download.
//

import Foundation

struct GalleryDownloadSpec: Sendable {
    let url: URL
    /// Already GalleryVideo.safeHeaders (Referer / Origin / User-Agent only).
    let headers: [String: String]
    let name: String
    /// An HEVC MP4 tagged 'hev1': renamed to 'hvc1' inside 'moov' once saved (GalleryRetag.swift).
    let retag: Bool
    /// An HLS playlist: its pieces are fetched and saved as one MP4 named `name` (GalleryHLS.swift).
    let hls: Bool
}

struct GalleryDownloadedFile: Sendable {
    let name: String
    let path: String
    let bytes: Int64
}

/// A file left out on purpose (a protected, live or unreadable stream); the rest of the download went on.
struct GalleryDownloadSkip: Sendable {
    let name: String
    let code: String
    let message: String
}

struct GalleryDownloadResult: Sendable {
    let dir: String
    let files: [GalleryDownloadedFile]
    let skipped: [GalleryDownloadSkip]
}

struct GalleryDownloadFailure: Error, Sendable {
    let message: String
    let code: String
}

enum GalleryDownloadStore {
    static let maxFileBytes: Int64 = 2 * 1024 * 1024 * 1024
    static var protection: [FileAttributeKey: Any] { [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication] }

    /// Library/Application Support/GalleryDownloads, created when missing and always excluded from backup.
    static func root() throws -> URL {
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var dir = support.appendingPathComponent("GalleryDownloads", isDirectory: true)
        if !fm.fileExists(atPath: dir.path) {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: protection)
        }
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        return dir
    }

    /// The download id as a folder name: only [A-Za-z0-9_-], at most 100 characters; nil when nothing is left.
    static func cleanId(_ raw: String?) -> String? {
        guard let raw else { return nil }
        var out = ""
        for scalar in raw.unicodeScalars {
            switch scalar.value {
            case 0x30 ... 0x39, 0x41 ... 0x5A, 0x61 ... 0x7A, 0x2D, 0x5F: // 0-9 A-Z a-z - _
                out.unicodeScalars.append(scalar)
            default:
                break
            }
            if out.unicodeScalars.count >= 100 { break }
        }
        return out.isEmpty ? nil : out
    }

    /// A plain file name: no slashes, no "..", no control characters, at most 120 characters.
    static func isPlainName(_ name: String) -> Bool {
        if name.isEmpty || name.count > 120 || name == "." { return false }
        if name.contains("/") || name.contains("\\") || name.contains("..") || name.contains(":") { return false }
        return !name.unicodeScalars.contains { $0.value < 0x20 || $0.value == 0x7F }
    }

    static func folder(for id: String) throws -> URL {
        try root().appendingPathComponent(id, isDirectory: true)
    }

    static func removeFolder(for id: String) {
        guard let dir = try? folder(for: id) else { return }
        if FileManager.default.fileExists(atPath: dir.path) { try? FileManager.default.removeItem(at: dir) }
    }

    /// Total size of every saved file.
    static func usage() -> Int64 {
        guard let dir = try? root(),
              let walker = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) else { return 0 }
        var total: Int64 = 0
        for case let file as URL in walker {
            guard let values = try? file.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey]), values.isRegularFile == true else { continue }
            total += Int64(values.fileSize ?? 0)
        }
        return total
    }

    /// A file:// address the player may open: an existing regular file inside GalleryDownloads (after "..",
    /// "." and symbolic links are resolved). Anything else is refused.
    static func playableFile(_ url: URL) -> Result<URL, GalleryDownloadFailure> {
        guard url.isFileURL else { return .failure(GalleryDownloadFailure(message: "Not a file address", code: "INVALID_ARGS")) }
        guard let dir = try? root() else { return .failure(GalleryDownloadFailure(message: "The downloads folder is unavailable", code: "UNAVAILABLE")) }
        let rootPath = dir.standardizedFileURL.resolvingSymlinksInPath().path
        let file = url.standardizedFileURL.resolvingSymlinksInPath()
        guard file.path.hasPrefix(rootPath + "/") else {
            return .failure(GalleryDownloadFailure(message: "Only saved gallery downloads can be played from a file", code: "INVALID_ARGS"))
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: file.path, isDirectory: &isDir), !isDir.boolValue else {
            return .failure(GalleryDownloadFailure(message: "The saved video is missing", code: "NOT_FOUND"))
        }
        return .success(file)
    }

    /// Checks a finished download and moves it into `dir` as `spec.name`. Throws GalleryDownloadFailure.
    static func place(_ location: URL, response: URLResponse?, into dir: URL, spec: GalleryDownloadSpec) throws -> GalleryDownloadedFile {
        let fm = FileManager.default
        guard let http = response as? HTTPURLResponse else {
            throw GalleryDownloadFailure(message: "\(spec.name): no HTTP response", code: "NETWORK")
        }
        guard (200 ... 299).contains(http.statusCode) else {
            throw GalleryDownloadFailure(message: "\(spec.name): the server answered HTTP \(http.statusCode)", code: "HTTP_\(http.statusCode)")
        }
        if let landed = http.url, landed.scheme?.lowercased() != "https" {
            throw GalleryDownloadFailure(message: "\(spec.name): redirected to a non-https address", code: "INSECURE")
        }
        let size = ((try? fm.attributesOfItem(atPath: location.path))?[.size] as? NSNumber)?.int64Value ?? 0
        if size <= 0 { throw GalleryDownloadFailure(message: "\(spec.name): the server sent an empty file", code: "EMPTY") }
        if size > maxFileBytes { throw GalleryDownloadFailure(message: "\(spec.name): larger than 2 GB", code: "TOO_LARGE") }
        if http.mimeType?.lowercased() == "text/html" || looksLikeHTML(location) {
            throw GalleryDownloadFailure(message: "\(spec.name): the server sent a web page instead of the file", code: "HTML")
        }
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: location, to: dest)
            try fm.setAttributes(protection, ofItemAtPath: dest.path)
        } catch {
            throw GalleryDownloadFailure(message: "\(spec.name): could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
        if spec.retag {
            do {
                try RetagPatch.patchMP4File(at: dest)
            } catch {
                throw GalleryDownloadFailure(message: "\(spec.name): could not fix the video tag (\(error.localizedDescription))", code: "SAVE_FAILED")
            }
        }
        return GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size)
    }

    /// True when the file starts like an HTML page (a login or error page served with a 200).
    static func looksLikeHTML(_ file: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: file) else { return false }
        defer { try? handle.close() }
        guard var head = try? handle.read(upToCount: 512), !head.isEmpty else { return false }
        if head.starts(with: [0xEF, 0xBB, 0xBF]) { head = Data(head.dropFirst(3)) } // UTF-8 byte order mark
        // Latin-1 maps every byte, so a cut-off UTF-8 character at the end can't make this fail.
        let text = (String(bytes: head, encoding: .isoLatin1) ?? "").lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        return text.hasPrefix("<!doctype html") || text.hasPrefix("<html") || text.hasPrefix("<head") || text.hasPrefix("<body")
    }
}

/// One downloadFiles call.
private final class GalleryDownloadJob {
    let id: String
    let dir: URL
    let specs: [GalleryDownloadSpec]
    let progress: GalleryDownloader.Progress
    let completion: GalleryDownloader.Completion
    var index = 0
    var done: [GalleryDownloadedFile] = []
    var skipped: [GalleryDownloadSkip] = []
    var task: URLSessionDownloadTask?
    var hls: GalleryHLSTask?
    var failure: GalleryDownloadFailure?
    var lastEmit: TimeInterval = 0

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

/// Runs downloads one file after another. All state and every URLSession callback is on `queue`.
final class GalleryDownloader: NSObject, URLSessionDownloadDelegate, @unchecked Sendable {
    typealias Progress = @Sendable (_ done: Int, _ total: Int, _ fraction: Double) -> Void
    typealias Completion = @Sendable (Result<GalleryDownloadResult, GalleryDownloadFailure>) -> Void

    static let shared = GalleryDownloader()

    private let queue = DispatchQueue(label: "app.tachinovel.gallery-downloads", qos: .utility)
    private var session: URLSession?
    /// HLS playlists and pieces (completion handlers, delivered on `queue` like the delegate calls).
    private var hlsSession: URLSession?
    private var jobs: [String: GalleryDownloadJob] = [:] // by id
    private var byTask: [Int: GalleryDownloadJob] = [:] // by URLSession task identifier

    private override init() {
        super.init()
        let ops = OperationQueue()
        ops.maxConcurrentOperationCount = 1
        ops.underlyingQueue = queue
        let cfg = URLSessionConfiguration.default
        cfg.httpCookieStorage = .shared // cookies a passed site check left go along (like GalleryVideo)
        cfg.httpShouldSetCookies = true
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 60
        cfg.waitsForConnectivity = false
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: ops)
        let hlsCfg = cfg.copy() as? URLSessionConfiguration ?? cfg
        hlsCfg.timeoutIntervalForResource = 600 // one piece or playlist
        hlsSession = URLSession(configuration: hlsCfg, delegate: nil, delegateQueue: ops)
    }

    /// Starts a download into GalleryDownloads/<id>/ (the folder is emptied first). One per id: a second call
    /// for a running id fails with BUSY.
    func start(id: String, specs: [GalleryDownloadSpec], progress: @escaping Progress, completion: @escaping Completion) {
        queue.async { [self] in
            if jobs[id] != nil {
                completion(.failure(GalleryDownloadFailure(message: "BUSY", code: "BUSY")))
                return
            }
            let fm = FileManager.default
            let dir: URL
            do {
                dir = try GalleryDownloadStore.folder(for: id)
                if fm.fileExists(atPath: dir.path) { try fm.removeItem(at: dir) }
                try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: GalleryDownloadStore.protection)
            } catch {
                completion(.failure(GalleryDownloadFailure(message: "Could not make the download folder (\(error.localizedDescription))", code: "SAVE_FAILED")))
                return
            }
            let job = GalleryDownloadJob(id: id, dir: dir, specs: specs, progress: progress, completion: completion)
            jobs[id] = job
            emit(job, fileFraction: 0, force: true)
            next(job)
        }
    }

    /// Stops a running download for `id` (its call fails with CANCELLED) and deletes the folder.
    func cancel(id: String, then done: @escaping @Sendable () -> Void) {
        queue.async { [self] in
            if let job = jobs.removeValue(forKey: id) {
                if let task = job.task {
                    byTask.removeValue(forKey: task.taskIdentifier)
                    task.cancel()
                }
                job.task = nil
                job.hls?.cancel()
                job.hls = nil
                job.completion(.failure(GalleryDownloadFailure(message: "Download cancelled", code: "CANCELLED")))
            }
            GalleryDownloadStore.removeFolder(for: id)
            done()
        }
    }

    // MARK: On `queue`

    private func next(_ job: GalleryDownloadJob) {
        guard jobs[job.id] === job else { return }
        if job.index >= job.specs.count {
            jobs.removeValue(forKey: job.id)
            job.progress(job.specs.count, job.specs.count, 1)
            job.completion(.success(GalleryDownloadResult(dir: job.dir.path, files: job.done, skipped: job.skipped)))
            return
        }
        guard let session else {
            fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"))
            return
        }
        let spec = job.specs[job.index]
        if spec.hls {
            startHLS(job, spec: spec)
            return
        }
        var request = URLRequest(url: spec.url, timeoutInterval: 60)
        for (key, value) in spec.headers { request.setValue(value, forHTTPHeaderField: key) }
        let task = session.downloadTask(with: request)
        job.task = task
        job.failure = nil
        byTask[task.taskIdentifier] = job
        task.resume()
    }

    private func fail(_ job: GalleryDownloadJob, _ failure: GalleryDownloadFailure) {
        guard jobs[job.id] === job else { return }
        jobs.removeValue(forKey: job.id)
        if let task = job.task {
            byTask.removeValue(forKey: task.taskIdentifier)
            task.cancel()
        }
        job.task = nil
        job.hls?.cancel()
        job.hls = nil
        try? FileManager.default.removeItem(at: job.dir)
        job.completion(.failure(failure))
    }

    /// An HLS file: saved as one MP4, or skipped when GalleryHLSTask refuses it (protected, live, unreadable, too big).
    private func startHLS(_ job: GalleryDownloadJob, spec: GalleryDownloadSpec) {
        guard let hlsSession else {
            fail(job, GalleryDownloadFailure(message: "Downloads are unavailable", code: "UNAVAILABLE"))
            return
        }
        let hls = GalleryHLSTask(spec: spec, dir: job.dir, session: hlsSession, queue: queue)
        job.hls = hls
        job.failure = nil
        hls.start(progress: { [weak self] fraction in
            guard let self, self.jobs[job.id] === job, job.hls === hls else { return }
            self.emit(job, fileFraction: fraction, force: false)
        }, completion: { [weak self] result in
            guard let self, self.jobs[job.id] === job, job.hls === hls else { return }
            job.hls = nil
            switch result {
            case .success(let file):
                job.done.append(file)
            case .failure(let failure):
                guard GalleryHLSTask.skippable.contains(failure.code) else { return self.fail(job, failure) }
                job.skipped.append(GalleryDownloadSkip(name: spec.name, code: failure.code, message: failure.message))
            }
            job.index += 1
            self.emit(job, fileFraction: 0, force: true)
            self.next(job)
        })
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
        job.progress(finished, total, min(1, max(0, overall)))
    }

    private func activeJob(_ task: URLSessionTask) -> GalleryDownloadJob? {
        guard let job = byTask[task.taskIdentifier], jobs[job.id] === job else { return nil }
        return job
    }

    // MARK: URLSessionDownloadDelegate (on `queue`)

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
                    totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let job = activeJob(downloadTask), job.failure == nil else { return }
        let name = job.specs[job.index].name
        if let http = downloadTask.response as? HTTPURLResponse, !(200 ... 299).contains(http.statusCode) {
            job.failure = GalleryDownloadFailure(message: "\(name): the server answered HTTP \(http.statusCode)", code: "HTTP_\(http.statusCode)")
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
        emit(job, fileFraction: fraction, force: false)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        // The temporary file is deleted when this returns: it is moved into place here.
        guard let job = activeJob(downloadTask), job.failure == nil else { return }
        let spec = job.specs[job.index]
        do {
            let file = try GalleryDownloadStore.place(location, response: downloadTask.response, into: job.dir, spec: spec)
            job.done.append(file)
        } catch let failure as GalleryDownloadFailure {
            job.failure = failure
        } catch {
            job.failure = GalleryDownloadFailure(message: "\(spec.name): could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let job = activeJob(task) else {
            byTask.removeValue(forKey: task.taskIdentifier)
            return
        }
        byTask.removeValue(forKey: task.taskIdentifier)
        job.task = nil
        let name = job.specs[job.index].name
        if let failure = job.failure {
            fail(job, failure)
            return
        }
        if let error {
            fail(job, GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK"))
            return
        }
        guard job.done.last?.name == name else {
            fail(job, GalleryDownloadFailure(message: "\(name): the download produced no file", code: "NETWORK"))
            return
        }
        job.index += 1
        emit(job, fileFraction: 0, force: true)
        next(job)
    }
}
