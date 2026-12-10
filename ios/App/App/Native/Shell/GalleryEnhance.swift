//
//  GalleryEnhance.swift — makes a saved gallery video sharper, bigger and smoother (ERO › Downloads › Enhance), inside
//  the app, one video at a time:
//    AVAssetReader (frames decoded to 4:2:0; sound copied as it is, or AAC when the container won't take it)
//    → frame-rate conversion at the source size (VTFrameRateConversion: 24/25/30 → 60, or → 120; the in-between
//      frames sit at their real phase on an even 60/120 grid, so 24 and 25 fps motion stays even)
//    → AI super-resolution (GalleryEnhanceScalers.swift: offline VTSuperResolutionScaler 4x/2x, else low-latency 2x)
//    → Lanczos to the target size (4K: short side 2160; 1440p: 1440; long side capped)
//    → AVAssetWriter HEVC (bit rate by size and frame rate; same rotation) into a hidden file in the same folder
//    → kept only when AVFoundation loads it as playable with the same length, then swapped in for the original
//      (same name). Any failure deletes the new file and leaves the original as it was.
//  It stops (and says why, so the page's queue can try again later) when the phone is hot (thermal state serious or
//  worse), in Low Power Mode, or when the app goes to the background (no GPU work there); a background task gives it
//  time to stop cleanly. At thermal state fair it slows down (about 60% duty) and uses the cheaper low-latency 2x
//  scaler instead of the offline one (GalleryEnhanceRun.swift). JS side: TachiNative.enhanceVideo / cancelEnhance /
//  videoInfo, "galleryEnhanceProgress", and enhanceCleanup (CorePluginGallery.swift) for half-written leftovers.
//

import AVFoundation
import CoreMedia
import Foundation
import UIKit

struct EnhanceRequest: Sendable {
    let id: String
    let name: String
    let target: EnhanceTarget
    /// 60 or 120.
    let fps: Int
    /// Re-encode to HEVC at the same size even when nothing needs enhancing (a format the iPhone plays badly).
    var convert = false
}

struct EnhanceDone: Sendable {
    let bytes: Int64
    let width: Int
    let height: Int
    let fps: Double
    /// How it was done, e.g. "ai4x+lanczos+60fps", "fast2x", "lanczos+fps-kept", "none" (already there).
    let method: String
}

struct VideoFacts: Sendable {
    let width: Int
    let height: Int
    let duration: Double
    let fps: Double
}

enum EnhanceFailures {
    static func failed(_ message: String, code: String = "FAILED") -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: message, code: code)
    }

    static let cancelled = GalleryDownloadFailure(message: "Enhance cancelled", code: "CANCELLED")
}

/// What the pipeline needs to know about a saved video (AVFoundation's async loaders).
struct EnhanceSource: @unchecked Sendable {
    let asset: AVURLAsset
    let video: AVAssetTrack
    let audio: AVAssetTrack?
    let audioFormat: CMFormatDescription?
    let width: Int
    let height: Int
    let transform: CGAffineTransform
    let frameRate: Float
    let duration: CMTime

    static func load(_ url: URL) async throws -> EnhanceSource {
        let asset = AVURLAsset(url: url)
        guard let video = try await asset.loadTracks(withMediaType: .video).first else {
            throw EnhanceFailures.failed("This file has no picture", code: "UNSUPPORTED")
        }
        let (size, transform, rate) = try await video.load(.naturalSize, .preferredTransform, .nominalFrameRate)
        let duration = try await asset.load(.duration)
        let audio = try await asset.loadTracks(withMediaType: .audio).first
        var format: CMFormatDescription?
        if let audio { format = try await audio.load(.formatDescriptions).first }
        return EnhanceSource(asset: asset, video: video, audio: audio, audioFormat: format, width: Int(abs(size.width).rounded()),
                             height: Int(abs(size.height).rounded()), transform: transform, frameRate: rate, duration: duration)
    }

    /// The new file loads as playable, has a picture and (when the original's length is known) the same length.
    static func playable(_ url: URL, duration: Double) async -> Bool {
        let asset = AVURLAsset(url: url)
        guard let loaded = try? await asset.load(.isPlayable, .duration), loaded.0 else { return false }
        guard let tracks = try? await asset.loadTracks(withMediaType: .video), !tracks.isEmpty else { return false }
        guard duration.isFinite, duration > 0 else { return true }
        return abs(loaded.1.seconds - duration) <= max(1.0, duration * 0.02)
    }
}

/// One enhanceVideo call's file paths and callbacks.
struct EnhanceJob: Sendable {
    let request: EnhanceRequest
    let original: URL
    let temp: URL
    let progress: GalleryEnhancer.Progress
    let completion: GalleryEnhancer.Completion
}

/// Keeps the app alive for the few seconds a run needs to stop cleanly if it is sent to the background.
@MainActor
enum EnhanceHold {
    private static var task = UIBackgroundTaskIdentifier.invalid

    nonisolated static func begin() {
        DispatchQueue.main.async { MainActor.assumeIsolated { start() } }
    }

    nonisolated static func end() {
        DispatchQueue.main.async { MainActor.assumeIsolated { stop() } }
    }

    private static func start() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "gallery-enhance") {
            Task { @MainActor in EnhanceHold.stop() }
        }
    }

    private static func stop() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}

/// Runs enhance jobs, one at a time. State is behind `lock`; the run itself is on its own queues (EnhanceRun).
final class GalleryEnhancer: @unchecked Sendable {
    typealias Progress = @Sendable (_ fraction: Double) -> Void
    typealias Completion = @Sendable (Result<EnhanceDone, GalleryDownloadFailure>) -> Void

    static let shared = GalleryEnhancer()

    private let lock = NSLock()
    private var busyKey: String?
    private var run: EnhanceRun?
    private var cancelledKey: String?
    private var background = false
    private var watching = false

    private init() {}

    /// The app is in the background (no GPU work allowed): a running job stops.
    var inBackground: Bool { lock.withLock { background } }

    /// The file of download `id` being enhanced right now, if any (the downloader never touches it).
    func busyName(for id: String) -> String? {
        lock.withLock {
            guard let key = busyKey, key.hasPrefix("\(id)/") else { return nil }
            return String(key.dropFirst(id.count + 1))
        }
    }

    /// Deletes hidden half-written files (".<name>.enhancing.*", ".<name>.remux.*") of runs cut off by a crash or a
    /// closed app, in every download folder; the file a run is writing right now is kept. Returns how many went.
    func removeLeftovers() -> Int {
        let busy = lock.withLock { busyKey }
        guard let root = try? GalleryDownloadStore.root() else { return 0 }
        let fm = FileManager.default
        var removed = 0
        for folder in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] {
            let dir = root.appendingPathComponent(folder, isDirectory: true)
            for name in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] where name.hasPrefix(".") {
                guard name.contains(".enhancing.") || name.contains(".remux.") else { continue }
                if let busy, busy.hasPrefix("\(folder)/"), name.hasPrefix(".\(busy.dropFirst(folder.count + 1)).") { continue }
                if (try? fm.removeItem(at: dir.appendingPathComponent(name, isDirectory: false))) != nil { removed += 1 }
            }
        }
        return removed
    }

    /// A saved file inside GalleryDownloads/<id>/ (same rules as the player's file addresses).
    static func file(id: String, name: String) -> Result<URL, GalleryDownloadFailure> {
        guard let dir = try? GalleryDownloadStore.folder(for: id) else {
            return .failure(EnhanceFailures.failed("The downloads folder is unavailable", code: "UNAVAILABLE"))
        }
        return GalleryDownloadStore.playableFile(dir.appendingPathComponent(name, isDirectory: false))
    }

    /// The writer's file type for a file name, and the extension of the hidden file written next to it.
    static func fileType(of name: String) -> (type: AVFileType, ext: String) {
        switch (name as NSString).pathExtension.lowercased() {
        case "mov": return (.mov, "mov")
        case "m4v": return (.m4v, "m4v")
        default: return (.mp4, "mp4")
        }
    }

    func start(_ request: EnhanceRequest, progress: @escaping Progress, completion: @escaping Completion) {
        let original: URL
        switch Self.file(id: request.id, name: request.name) {
        case .success(let found): original = found
        case .failure(let problem): return completion(.failure(problem))
        }
        let key = "\(request.id)/\(request.name)"
        let claimed: Bool = lock.withLock {
            guard busyKey == nil else { return false }
            busyKey = key
            cancelledKey = nil
            return true
        }
        guard claimed else { return completion(.failure(EnhanceFailures.failed("Another video is being enhanced", code: "BUSY"))) }
        watchApp()
        EnhanceHold.begin()
        let temp = original.deletingLastPathComponent()
            .appendingPathComponent(".\(request.name).enhancing.\(Self.fileType(of: request.name).ext)", isDirectory: false)
        let job = EnhanceJob(request: request, original: original, temp: temp, progress: progress) { [weak self] result in
            self?.release(key)
            EnhanceHold.end()
            completion(result)
        }
        Task { [self] in await prepare(job, key: key) }
    }

    /// Stops the job for any file of download `id` (its enhanceVideo call fails with CANCELLED).
    func cancel(id: String) {
        let found: EnhanceRun? = lock.withLock {
            guard let key = busyKey, key.hasPrefix("\(id)/") else { return nil }
            cancelledKey = key
            return run
        }
        found?.cancel(EnhanceFailures.cancelled)
    }

    /// Size, length and frame rate of a saved video.
    func info(id: String, name: String, completion: @escaping @Sendable (Result<VideoFacts, GalleryDownloadFailure>) -> Void) {
        let url: URL
        switch Self.file(id: id, name: name) {
        case .success(let found): url = found
        case .failure(let problem): return completion(.failure(problem))
        }
        Task {
            do {
                let source = try await EnhanceSource.load(url)
                completion(.success(VideoFacts(width: source.width, height: source.height, duration: source.duration.seconds,
                                               fps: Double(source.frameRate))))
            } catch let problem as GalleryDownloadFailure {
                completion(.failure(problem))
            } catch {
                completion(.failure(EnhanceFailures.failed("This video can't be read (\(error.localizedDescription))", code: "UNSUPPORTED")))
            }
        }
    }

    private func release(_ key: String) {
        lock.withLock {
            if busyKey == key {
                busyKey = nil
                run = nil
                cancelledKey = nil
            }
        }
    }

    private func setBackground(_ on: Bool) {
        lock.withLock { background = on }
    }

    /// App background / foreground, watched from the first job on.
    private func watchApp() {
        let first: Bool = lock.withLock {
            defer { watching = true }
            return !watching
        }
        guard first else { return }
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                let nc = NotificationCenter.default
                _ = nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in
                    GalleryEnhancer.shared.setBackground(true)
                }
                _ = nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { _ in
                    GalleryEnhancer.shared.setBackground(false)
                }
                GalleryEnhancer.shared.setBackground(UIApplication.shared.applicationState == .background)
            }
        }
    }

    private func prepare(_ job: EnhanceJob, key: String) async {
        let source: EnhanceSource
        do {
            source = try await EnhanceSource.load(job.original)
        } catch let problem as GalleryDownloadFailure {
            return job.completion(.failure(problem))
        } catch {
            return job.completion(.failure(EnhanceFailures.failed("This video can't be read (\(error.localizedDescription))", code: "UNSUPPORTED")))
        }
        let request = job.request
        let fps = Double(source.frameRate)
        let made = EnhancePlan(width: source.width, height: source.height, sourceFps: fps, target: request.target, fps: request.fps)
        guard let plan = made ?? (request.convert ? EnhancePlan(reencode: source.width, height: source.height) : nil) else {
            // Already at the target size and frame rate: nothing to do.
            let bytes = ((try? FileManager.default.attributesOfItem(atPath: job.original.path))?[.size] as? NSNumber)?.int64Value ?? 0
            return job.completion(.success(EnhanceDone(bytes: bytes, width: source.width, height: source.height, fps: fps, method: "none")))
        }
        var scaler: EnhanceScalerPick?
        // A warm phone (thermal state fair) starts on the cheaper low-latency 2x scaler.
        let warm = ProcessInfo.processInfo.thermalState != .nominal
        if plan.factor > 0 { scaler = await EnhanceScalers.pick(width: plan.width, height: plan.height, factor: plan.factor, preferFast: warm) }
        let inbetween = plan.fps > 0 ? EnhanceScalers.inbetweener(width: plan.width, height: plan.height) : nil
        guard let imaging = EnhanceImaging() else {
            scaler?.scaler.end()
            inbetween?.end()
            return job.completion(.failure(EnhanceFailures.failed("This phone can't run the enhancer (no Metal)", code: "UNSUPPORTED")))
        }
        let run = EnhanceRun(job: job, setup: EnhanceSetup(source: source, plan: plan, scaler: scaler, inbetween: inbetween, imaging: imaging))
        let go: Bool = lock.withLock {
            guard cancelledKey != key else { return false }
            self.run = run
            return true
        }
        guard go else {
            scaler?.scaler.end()
            inbetween?.end()
            return job.completion(.failure(EnhanceFailures.cancelled))
        }
        run.start()
    }
}
