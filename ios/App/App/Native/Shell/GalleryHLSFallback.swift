//
//  GalleryHLSFallback.swift — the second route for an HLS video the in-app remuxer (GalleryHLS.swift) can't read
//  (a codec or container it doesn't carry): AVFoundation downloads the stream itself (AVAssetDownloadURLSession, a
//  background session, with the same allowed request headers the app's player passes), then the .movpkg is copied to
//  one MP4 (passthrough; re-encoded to HEVC only when a passthrough copy isn't possible), checked to play with the
//  same length, and put in the post's folder. The .movpkg is always deleted afterwards. DRM-protected and live
//  streams never get here: GalleryHLS refuses them first and they are skipped (AES-128 ones it decrypts itself).
//

import AVFoundation
import Foundation

/// The one AVAssetDownloadURLSession (background sessions must be unique per identifier); routes its delegate calls
/// to the running GalleryHLSFallback by task.
final class GalleryAssetDownloads: NSObject, AVAssetDownloadDelegate, @unchecked Sendable {
    static let sessionId = "app.tachinovel.gallery-hls"
    static let shared = GalleryAssetDownloads()

    private let lock = NSLock()
    private var session: AVAssetDownloadURLSession?
    private var owners: [Int: GalleryHLSFallback] = [:]

    private override init() {
        super.init()
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.sessionId)
        cfg.sessionSendsLaunchEvents = true
        cfg.isDiscretionary = false
        cfg.httpCookieStorage = .shared
        session = AVAssetDownloadURLSession(configuration: cfg, assetDownloadDelegate: self, delegateQueue: OperationQueue())
    }

    /// Asks for a bitrate no stream has: AVFoundation then takes the highest-bitrate version the stream offers
    /// (AVAssetDownloadTaskMinimumRequiredMediaBitrateKey: "if no media bitrate satisfies it, the highest is selected").
    /// Computed (not a stored static): a `[String: Any]` isn't Sendable, so a stored static warns under strict concurrency.
    static var topQuality: [String: Any] { [AVAssetDownloadTaskMinimumRequiredMediaBitrateKey: 2_000_000_000] }

    func download(_ asset: AVURLAsset, title: String, owner: GalleryHLSFallback) -> AVAssetDownloadTask? {
        guard let task = session?.makeAssetDownloadTask(asset: asset, assetTitle: title, assetArtworkData: nil, options: Self.topQuality)
        else { return nil }
        lock.withLock { owners[task.taskIdentifier] = owner }
        task.resume()
        return task
    }

    private func owner(_ task: URLSessionTask) -> GalleryHLSFallback? {
        lock.withLock { owners[task.taskIdentifier] }
    }

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didLoad timeRange: CMTimeRange,
                    totalTimeRangesLoaded loadedTimeRanges: [NSValue], timeRangeExpectedToLoad: CMTimeRange) {
        let expected = timeRangeExpectedToLoad.duration.seconds
        guard expected.isFinite, expected > 0 else { return }
        let loaded = loadedTimeRanges.reduce(0.0) { $0 + $1.timeRangeValue.duration.seconds }
        owner(assetDownloadTask)?.loaded(min(1, loaded / expected))
    }

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didFinishDownloadingTo location: URL) {
        guard let owner = owner(assetDownloadTask) else {
            try? FileManager.default.removeItem(at: location) // nobody waits for it any more (cancelled, or an earlier run)
            return
        }
        owner.downloaded(to: location)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let found: GalleryHLSFallback? = lock.withLock { owners.removeValue(forKey: task.taskIdentifier) }
        found?.ended(error)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { MainActor.assumeIsolated { GalleryBackgroundEvents.finish(Self.sessionId) } }
    }
}

/// One HLS file saved through AVFoundation. Its calls and completion run on the downloader's queue.
final class GalleryHLSFallback: @unchecked Sendable {
    typealias Progress = (Double) -> Void
    typealias Completion = (Result<GalleryDownloadedFile, GalleryDownloadFailure>) -> Void

    private let spec: GalleryDownloadSpec
    private let dir: URL
    private let queue: DispatchQueue
    private var progress: Progress?
    private var completion: Completion?
    private var task: AVAssetDownloadTask?
    private var location: URL?
    private var finished = false
    private var beat: DispatchSourceTimer?

    init(spec: GalleryDownloadSpec, dir: URL, queue: DispatchQueue) {
        self.spec = spec
        self.dir = dir
        self.queue = queue
    }

    func start(progress: @escaping Progress, completion: @escaping Completion) {
        self.progress = progress
        self.completion = completion
        var options: [String: Any] = [:]
        if !spec.headers.isEmpty { options["AVURLAssetHTTPHeaderFieldsKey"] = spec.headers }
        if !spec.cellular { options[AVURLAssetAllowsCellularAccessKey] = false } // Wi-Fi only
        let asset = AVURLAsset(url: spec.url, options: options)
        guard let made = GalleryAssetDownloads.shared.download(asset, title: spec.name, owner: self) else {
            let detail = ["route": "Apple downloader", "step": "start"]
            return finish(.failure(GalleryDownloadFailure(message: "This video's format can't be saved yet.", code: "UNAVAILABLE", detail: detail)))
        }
        task = made
    }

    /// Stops without calling back; whatever was downloaded is deleted.
    func cancel() {
        guard !finished else { return }
        finished = true
        completion = nil
        progress = nil
        beat?.cancel()
        beat = nil
        task?.cancel()
        if let location { try? FileManager.default.removeItem(at: location) }
    }

    // MARK: From the session's delegate queue

    func loaded(_ fraction: Double) {
        queue.async { [self] in
            guard !finished else { return }
            progress?(fraction * 0.9)
        }
    }

    func downloaded(to url: URL) {
        queue.async { [self] in
            location = url
            if finished { try? FileManager.default.removeItem(at: url) }
        }
    }

    func ended(_ error: (any Error)?) {
        queue.async { [self] in
            guard !finished else { return }
            guard error == nil, let package = location else {
                let why = error.map { " (\($0.localizedDescription))" } ?? " (it delivered no file)"
                var detail = error.map { GalleryDownloadFailure.describe($0) } ?? [:]
                detail["route"] = "Apple downloader"
                detail["step"] = "Apple download"
                return finish(.failure(GalleryDownloadFailure(message: "Apple's downloader couldn't fetch it\(why).", code: "UNSUPPORTED", detail: detail)))
            }
            // The copy below can take a minute or more for a long video: a progress beat keeps the page's watchdog off.
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + 5, repeating: 5)
            timer.setEventHandler { [weak self] in
                guard let self, !self.finished else { return }
                self.progress?(0.95)
            }
            timer.resume()
            beat = timer
            Task { [self] in
                let result = await self.export(package)
                try? FileManager.default.removeItem(at: package)
                self.queue.async { [self] in self.finish(result) }
            }
        }
    }

    // MARK: Export

    /// The downloaded package as one file named `spec.name` (MP4, else the same bytes in a .mov container, else
    /// re-encoded to HEVC), kept only when it plays with the stream's length. A failure names the step.
    private func export(_ package: URL) async -> Result<GalleryDownloadedFile, GalleryDownloadFailure> {
        let asset = AVURLAsset(url: package)
        let loaded = (try? await asset.load(.duration))?.seconds ?? 0
        let length = loaded.isFinite ? loaded : 0
        // A real extension (export sessions go by it), hidden + ".remux." so a cut-off run's copy is swept.
        let mp4 = dir.appendingPathComponent(".\(spec.name).remux.fallback.mp4", isDirectory: false)
        let mov = mp4.deletingPathExtension().appendingPathExtension("mov")
        var part: URL?
        // What each copy attempt answered (the export's error), for the failure's detail.
        var detail: [String: String] = ["route": "Apple downloader", "step": "export", "seconds": String(Int(length))]
        if let exportable = try? await asset.load(.isExportable) { detail["exportable"] = exportable ? "yes" : "no" }
        if let why = await GalleryExport.passthroughProblem(asset, to: mp4, type: .mp4) {
            for (key, value) in why { detail["mp4." + key] = value }
            if let why = await GalleryExport.passthroughProblem(asset, to: mov, type: .mov) {
                for (key, value) in why { detail["mov." + key] = value }
                if let why = await GalleryExport.hevcProblem(asset, to: mp4) {
                    for (key, value) in why { detail["hevc." + key] = value }
                } else {
                    part = mp4
                }
            } else {
                part = mov
            }
        } else {
            part = mp4
        }
        guard let part else {
            let message = "Apple's downloader fetched it, but it couldn't be copied to a file (MP4, MOV and re-encode refused)."
            return .failure(GalleryDownloadFailure(message: message, code: "UNSUPPORTED", detail: detail))
        }
        guard await GalleryPlayable.check(part, duration: length) else {
            let read = (try? await AVURLAsset(url: part).load(.duration))?.seconds ?? 0
            let got = read.isFinite ? read : 0
            try? FileManager.default.removeItem(at: part)
            let message = "Apple's downloader fetched it, but the copy plays \(Int(got)) s of \(Int(length)) s."
            detail["step"] = "check copy"
            return .failure(GalleryDownloadFailure(message: message, code: "UNSUPPORTED", detail: detail))
        }
        let fm = FileManager.default
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: part, to: dest)
            try fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: dest.path)
        } catch {
            return .failure(GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error))
        }
        let size = ((try? fm.attributesOfItem(atPath: dest.path))?[.size] as? NSNumber)?.int64Value ?? 0
        return .success(GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size))
    }

    private func finish(_ result: Result<GalleryDownloadedFile, GalleryDownloadFailure>) {
        guard !finished else { return }
        finished = true
        beat?.cancel()
        beat = nil
        let done = completion
        completion = nil
        progress = nil
        done?(result)
    }
}
