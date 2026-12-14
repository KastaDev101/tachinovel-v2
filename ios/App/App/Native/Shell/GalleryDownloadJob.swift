//
//  GalleryDownloadJob.swift — the state of one downloadFiles call, run by GalleryDownloader.swift on its queue: the
//  files, the ones fetching now, what each has received, and the results in the call's file order; and the site the
//  call belongs to (GallerySite: the connections all its downloads share, counted here, so together they never pass
//  them). Also the hand-over of finished background transfers (GalleryBackgroundEvents) and the short hold that
//  keeps the app running while a download goes on (GalleryDownloadHold).
//

import Foundation
import UIKit

/// One file of a download, fetching now: a whole-file task, its byte-range chunks, an HLS stream or AVFoundation's
/// downloader for a stream the in-app route can't read.
final class GalleryActiveFile: @unchecked Sendable {
    let index: Int
    let spec: GalleryDownloadSpec
    var task: URLSessionDownloadTask?
    var ranged: GalleryRangedFile?
    var hls: GalleryHLSTask?
    var fallback: GalleryHLSFallback?
    /// A whole file moved into place (didFinishDownloadingTo), answered once its task completes.
    var placed: GalleryDownloadedFile?
    var failure: GalleryDownloadFailure?
    /// An HLS stream's pieces at once (it only grows while the stream runs: GalleryDownloader.growStreams).
    var window = 1
    var bytes: Int64 = 0
    var fraction = 0.0

    init(index: Int, spec: GalleryDownloadSpec) {
        self.index = index
        self.spec = spec
    }

    /// Requests this file has open: its chunks in flight, an HLS stream's window, else one.
    var connections: Int {
        if spec.hls { return window }
        return ranged.map { $0.inFlight.count } ?? 1
    }
}

/// Which file (and which chunk of it) a URLSession task belongs to.
struct GalleryTaskRef {
    let job: GalleryDownloadJob
    let index: Int
    /// A byte-range chunk (nil: the whole file).
    var range: ClosedRange<Int64>?
}

/// A site (the page's `site` key): the connections its downloads share and its pace. The latest call sets both.
final class GallerySite: @unchecked Sendable {
    let key: String
    /// Requests open at once for all of the site's downloads together (1-8).
    var budget: Int
    /// The least time between two requests to the site (ms).
    var gapMs: Int
    var lastStart: TimeInterval = 0
    var paceWake = false

    init(key: String, budget: Int, gapMs: Int) {
        self.key = key
        self.budget = budget
        self.gapMs = gapMs
    }
}

/// One downloadFiles call.
final class GalleryDownloadJob: @unchecked Sendable {
    let id: String
    let dir: URL
    let specs: [GalleryDownloadSpec]
    let site: GallerySite
    let progress: GalleryDownloader.Progress
    let completion: GalleryDownloader.Completion
    /// When it started (its site's downloads take turns by fewest open, then oldest).
    var order = 0
    /// The next file (by index) not yet started or found saved.
    var nextIndex = 0
    var active: [Int: GalleryActiveFile] = [:]
    var results: [Int: GalleryDownloadedFile] = [:]
    var skipped: [GalleryDownloadSkip] = []
    /// Files saved or skipped so far.
    var finished = 0
    /// Files found whole when the job started, and files there that must be fetched again (unplayable).
    var complete: [String: GalleryDownloadedFile] = [:]
    var redo = Set<String>()
    var ready = false
    /// Every file is done: the format checks run, nothing new starts.
    var closing = false
    var lastEmit: TimeInterval = 0
    var fraction = 0.0
    /// Bytes of the files finished by this call (the page's throughput controller adds the running ones).
    var doneBytes: Int64 = 0

    init(id: String, dir: URL, specs: [GalleryDownloadSpec], site: GallerySite,
         progress: @escaping GalleryDownloader.Progress,
         completion: @escaping GalleryDownloader.Completion) {
        self.id = id
        self.dir = dir
        self.specs = specs
        self.site = site
        self.progress = progress
        self.completion = completion
    }

    /// Connections in use: chunks in flight, whole files, an HLS stream's window.
    var used: Int {
        active.values.reduce(0) { $0 + $1.connections }
    }

    /// A chunk to start (of a big video already under way) or a next file (an HLS stream only alone in its job).
    var hasWork: Bool {
        if active.values.contains(where: { $0.spec.hls }) { return false }
        if active.values.contains(where: { ($0.ranged?.total != nil) && !($0.ranged?.stitching ?? true) && !($0.ranged?.pending.isEmpty ?? true) }) {
            return true
        }
        guard nextIndex < specs.count else { return false }
        return !specs[nextIndex].hls || active.isEmpty
    }

    /// The saved files in the call's order.
    var files: [GalleryDownloadedFile] {
        results.keys.sorted().compactMap { results[$0] }
    }

    var activeBytes: Int64 {
        active.values.reduce(0) { $0 + $1.bytes }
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

/// Keeps the app running while a download is going when it is sent to the background (HLS pieces are fetched in the
/// app; whole files and chunks carry on in the background session regardless): DownloadKeepAlive keeps it running for
/// as long as jobs run, and a background task is the extra safety (its expiry only ends the task, never a download).
@MainActor
enum GalleryDownloadHold {
    private static var task = UIBackgroundTaskIdentifier.invalid
    private static var watching = false

    nonisolated static func set(_ on: Bool) {
        DownloadKeepAlive.setActive(DownloadKeepAlive.transfers, on)
        DispatchQueue.main.async { MainActor.assumeIsolated { on ? start() : stop() } }
    }

    private static func start() {
        if !watching {
            watching = true
            let name = UIApplication.didEnterBackgroundNotification
            _ = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { _ in GalleryDownloader.shared.enteredBackground() }
        }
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

extension GalleryHLSTask {
    /// More pieces at once (its site's other downloads freed connections); the window never shrinks while it runs.
    func setBudget(_ budget: Int) {
        self.budget = max(self.budget, GalleryDownloadPlan.connections(budget))
        fillPieces()
    }
}
