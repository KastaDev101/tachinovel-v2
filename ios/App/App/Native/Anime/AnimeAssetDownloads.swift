//
//  AnimeAssetDownloads.swift — saves anime episodes for offline watching (JS side: src/ui/anime/downloads.ts through
//  AnimeDownloadsPlugin; the queue and its state live in the core, src/core/anime/downloads.ts).
//
//  Why AVAssetDownloadURLSession and not the gallery's own HLS remuxer (GalleryHLS.swift): these streams carry the
//  audio as a separate HLS rendition (sub and dub are two audio groups of one master playlist) and often disguise
//  their segments (.jpg/.html names), which the remuxer refuses; AVFoundation downloads the variant + the one audio
//  rendition natively, sends the site's Referer/Origin headers (AVURLAssetHTTPHeaderFieldsKey) on every request,
//  keeps going in a background session while the app is suspended, waits for Wi-Fi when cellular is not allowed,
//  and AVPlayer plays the saved .movpkg directly (no copy to MP4: an HLS package with an alternate audio track
//  doesn't export reliably). Protected (DRM) streams are not saved: AVFoundation fails them and nothing is worked
//  around. One episode at a time (the page starts the next when one finishes).
//

import AVFoundation
import Foundation
import UIKit

struct AnimeDownloadRequest: Sendable {
    let id: String
    let url: URL
    /// Referer / Origin / User-Agent only (AnimeJS.headers).
    let headers: [String: String]
    /// "sub" (Japanese audio) or "dub" (English audio).
    let audio: String
    /// Highest picture height wanted; nil = the best the stream has.
    let maxHeight: Int?
    /// false: Wi-Fi only.
    let cellular: Bool
    let title: String
}

/// The one background AVAssetDownloadURLSession for anime (a background identifier must be unique); transfers are
/// known by their task description (the download id), so ones from an earlier run are picked up again.
final class AnimeAssetDownloads: NSObject, AVAssetDownloadDelegate, @unchecked Sendable {
    static let sessionId = "app.tachinovel.anime-downloads"
    static let shared = AnimeAssetDownloads()

    private let lock = NSLock()
    private var session: AVAssetDownloadURLSession?
    private var tasks: [String: AVAssetDownloadTask] = [:]
    /// Finished packages waiting for their task's completion call, by task (not by id: an old and a new task of one
    /// episode must never share a slot).
    private var locations: [Int: URL] = [:]
    /// Tasks replaced by a newer start of the same episode: their end (a cancel) is never reported as its result.
    private var superseded: Set<Int> = []
    /// True once getAllTasks has answered: `state` and `start` wait for it so a transfer of an earlier run is never
    /// missed (reported "missing") or left running untracked next to a new one.
    private var adopted = false
    private var adoptWaiters: [CheckedContinuation<Void, Never>] = []
    private var fractions: [String: Double] = [:]
    private var sent: [String: Double] = [:]
    private var failures: [String: AnimeDownloadFailure] = [:]
    private var stopped: Set<String> = []
    private var sink: PluginEvents?

    private override init() {
        super.init()
        let cfg = URLSessionConfiguration.background(withIdentifier: Self.sessionId)
        cfg.sessionSendsLaunchEvents = true
        cfg.isDiscretionary = false
        cfg.httpCookieStorage = .shared
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        let made = AVAssetDownloadURLSession(configuration: cfg, assetDownloadDelegate: self, delegateQueue: queue)
        session = made
        made.getAllTasks { list in
            self.adopt(list)
        }
        // Never wait forever on getAllTasks: after 10 s the page is answered with what is known.
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 10) { [weak self] in self?.adopt([]) }
    }

    /// Transfers still running from an earlier run of the app.
    private func adopt(_ list: [URLSessionTask]) {
        let waiting: [CheckedContinuation<Void, Never>] = lock.withLock {
            for case let task as AVAssetDownloadTask in list {
                guard let id = task.taskDescription, tasks[id] == nil, task.state != .completed else { continue }
                tasks[id] = task
            }
            adopted = true
            let pending = adoptWaiters
            adoptWaiters.removeAll()
            return pending
        }
        for waiter in waiting { waiter.resume() }
    }

    /// Returns once the transfers of an earlier run are known.
    private func whenAdopted() async {
        await withCheckedContinuation { (waiter: CheckedContinuation<Void, Never>) in
            let ready: Bool = lock.withLock {
                if adopted { return true }
                adoptWaiters.append(waiter)
                return false
            }
            if ready { waiter.resume() }
        }
    }

    /// Where progress and results go (the plugin, once it loads).
    func attach(_ events: PluginEvents) {
        lock.withLock { sink = events }
    }

    private func send(_ event: String, _ data: [String: Any]) {
        DownloadPulse.beat() // a sign of life for the screen-off downloads' stall check
        let target: PluginEvents? = lock.withLock { sink }
        target?.send(event, data)
        CoreTransferEvents.send("anime." + event, data) // the core's queue runs the episodes (screen off too)
    }

    // MARK: Control (any thread)

    func start(_ r: AnimeDownloadRequest) async throws {
        await whenAdopted()
        var options: [String: Any] = [:]
        if !r.headers.isEmpty { options["AVURLAssetHTTPHeaderFieldsKey"] = r.headers }
        if let cookies = HTTPCookieStorage.shared.cookies(for: r.url), !cookies.isEmpty { options[AVURLAssetHTTPCookiesKey] = cookies }
        if !r.cellular { options[AVURLAssetAllowsCellularAccessKey] = false }
        let asset = AVURLAsset(url: r.url, options: options)
        var taskOptions: [String: Any] = [:]
        if let h = r.maxHeight {
            // The lowest variant at least this big (so "1080" picks 1080p, a little slack for cropped pictures);
            // a stream with nothing that big gives its biggest.
            let size = CGSize(width: Double(h) * 16 / 9 * 0.95, height: Double(h) * 0.7)
            taskOptions[AVAssetDownloadTaskMinimumRequiredPresentationSizeKey] = NSValue(cgSize: size)
        }
        if let selection = await Self.audioSelection(asset, audio: r.audio) {
            taskOptions[AVAssetDownloadTaskMediaSelectionKey] = selection
        }
        let current: AVAssetDownloadURLSession? = lock.withLock { session }
        guard let task = current?.makeAssetDownloadTask(asset: asset, assetTitle: r.title, assetArtworkData: nil,
                                                        options: taskOptions.isEmpty ? nil : taskOptions) else {
            throw AnimeDownloadFailure(message: "This episode can’t be saved.", code: "UNSUPPORTED")
        }
        task.taskDescription = r.id
        let old: AVAssetDownloadTask? = lock.withLock {
            let previous = tasks[r.id]
            // The replaced task ends silently: its cancel is not this episode's result (the new task's is).
            if let previous, previous !== task { superseded.insert(previous.taskIdentifier) }
            tasks[r.id] = task
            fractions[r.id] = 0
            sent[r.id] = 0
            failures[r.id] = nil
            stopped.remove(r.id)
            return previous
        }
        if let old, old !== task { old.cancel() }
        task.resume()
    }

    /// The audio rendition of the wanted language (Japanese for sub, English for dub); nil keeps the default.
    private static func audioSelection(_ asset: AVURLAsset, audio: String) async -> AVMediaSelection? {
        guard let group = try? await asset.loadMediaSelectionGroup(for: .audible), group.options.count > 1,
              let preferred = try? await asset.load(.preferredMediaSelection),
              let selection = preferred.mutableCopy() as? AVMutableMediaSelection else { return nil }
        let wanted = audio == "dub" ? ["en", "eng"] : ["ja", "jpn"]
        let option = group.options.first { option in
            let tag = (option.extendedLanguageTag ?? option.locale?.identifier ?? "").lowercased()
            return wanted.contains { tag == $0 || tag.hasPrefix($0 + "-") || tag.hasPrefix($0 + "_") }
        }
        guard let option else { return nil }
        selection.select(option, in: group)
        return selection
    }

    /// Pauses a running transfer (it keeps its place). False when there is none.
    func pause(_ id: String) -> Bool {
        guard let task = lock.withLock({ tasks[id] }) else { return false }
        task.suspend()
        return true
    }

    /// Carries on a paused transfer. False when there is none (start it again).
    func resume(_ id: String) -> Bool {
        guard let task = lock.withLock({ tasks[id] }), task.state == .suspended || task.state == .running else { return false }
        task.resume()
        return true
    }

    /// Stops a transfer and deletes everything it saved (no result is reported).
    func cancel(_ id: String) {
        let found: (AVAssetDownloadTask?, URL?) = lock.withLock {
            stopped.insert(id)
            failures[id] = nil
            fractions[id] = nil
            let task = tasks.removeValue(forKey: id)
            return (task, task.flatMap { locations.removeValue(forKey: $0.taskIdentifier) })
        }
        found.0?.cancel()
        if let location = found.1 { try? FileManager.default.removeItem(at: location) }
        AnimeDownloadStore.remove(id)
    }

    /// What the app knows of each download id: running / paused (with progress), done (path, bytes), failed, missing.
    func state(_ ids: [String]) async -> [[String: Any]] {
        await whenAdopted()
        return ids.map { id -> [String: Any] in
            let known: (AVAssetDownloadTask?, Double, AnimeDownloadFailure?) = lock.withLock { (tasks[id], fractions[id] ?? 0, failures[id]) }
            if let task = known.0 {
                return ["id": id, "status": task.state == .suspended ? "paused" : "running", "fraction": known.1]
            }
            if let package = AnimeDownloadStore.saved(id) {
                return ["id": id, "status": "done", "path": package.absoluteString, "bytes": AnimeDownloadStore.size(of: package)]
            }
            if let failure = known.2 {
                return ["id": id, "status": "failed", "error": failure.message, "code": failure.code]
            }
            return ["id": id, "status": "missing"]
        }
    }

    /// Ids with a transfer (running, paused or adopted from an earlier run), once those are known.
    func activeIds() async -> Set<String> {
        await whenAdopted()
        return lock.withLock { Set(tasks.keys) }
    }

    // MARK: AVAssetDownloadDelegate (the session's queue)

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didLoad timeRange: CMTimeRange,
                    totalTimeRangesLoaded loadedTimeRanges: [NSValue], timeRangeExpectedToLoad: CMTimeRange) {
        guard let id = assetDownloadTask.taskDescription else { return }
        let expected = timeRangeExpectedToLoad.duration.seconds
        guard expected.isFinite, expected > 0 else { return }
        let loaded = loadedTimeRanges.reduce(0.0) { $0 + $1.timeRangeValue.duration.seconds }
        let fraction = min(1, max(0, loaded / expected))
        let report: Bool = lock.withLock {
            fractions[id] = fraction
            guard fraction - (sent[id] ?? 0) >= 0.01 else { return false }
            sent[id] = fraction
            return true
        }
        if report {
            send("progress", ["id": id, "fraction": fraction, "bytes": NSNumber(value: assetDownloadTask.countOfBytesReceived)])
        }
    }

    func urlSession(_ session: URLSession, assetDownloadTask: AVAssetDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = assetDownloadTask.taskDescription else {
            try? FileManager.default.removeItem(at: location)
            return
        }
        let tid = assetDownloadTask.taskIdentifier
        let keep: Bool = lock.withLock {
            // Not kept: a cancelled episode, a replaced task, or a task of an earlier run next to a newer one.
            if stopped.contains(id) || superseded.contains(tid) { return false }
            if let current = tasks[id], current !== assetDownloadTask { return false }
            locations[tid] = location
            return true
        }
        if !keep { try? FileManager.default.removeItem(at: location) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let id = task.taskDescription else { return }
        let tid = task.taskIdentifier
        let found: (URL?, Bool) = lock.withLock {
            let location = locations.removeValue(forKey: tid)
            let wasReplaced = superseded.remove(tid) != nil
            let current = tasks[id]
            // A task that is no longer the episode's (replaced, or an earlier run's next to a newer one): its own
            // leftovers are deleted and nothing is reported, so the running transfer keeps its state.
            if wasReplaced || (current != nil && current !== task) { return (location, true) }
            tasks[id] = nil
            fractions[id] = nil
            sent[id] = nil
            return (location, stopped.contains(id))
        }
        if found.1 { // cancelled or replaced here: nothing to report
            if let location = found.0 { try? FileManager.default.removeItem(at: location) }
            return
        }
        guard error == nil, let location = found.0 else {
            if let location = found.0 { try? FileManager.default.removeItem(at: location) }
            return report(id, failure: Self.failure(error))
        }
        do {
            let package = try AnimeDownloadStore.place(location, id: id)
            send("finished", ["id": id, "ok": true, "path": package.absoluteString, "bytes": NSNumber(value: AnimeDownloadStore.size(of: package))])
        } catch {
            try? FileManager.default.removeItem(at: location)
            let failure = Self.isOutOfSpace(error)
                ? Self.noSpace
                : AnimeDownloadFailure(message: "The episode could not be saved (\(error.localizedDescription)).", code: "STORAGE")
            report(id, failure: failure)
        }
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async { MainActor.assumeIsolated { GalleryBackgroundEvents.finish(Self.sessionId) } }
    }

    private func report(_ id: String, failure: AnimeDownloadFailure) {
        lock.withLock { failures[id] = failure }
        send("finished", ["id": id, "ok": false, "error": failure.message, "code": failure.code])
    }

    /// A failed transfer in the core's words: connection troubles are tried again later; the rest are not.
    private static func failure(_ error: (any Error)?) -> AnimeDownloadFailure {
        guard let ns = error as NSError? else {
            return AnimeDownloadFailure(message: "The download ended without the episode.", code: "UNKNOWN")
        }
        let text = ns.localizedDescription
        if ns.domain == NSURLErrorDomain {
            switch ns.code {
            case NSURLErrorCancelled:
                return AnimeDownloadFailure(message: "The download was interrupted.", code: "INTERRUPTED")
            case NSURLErrorTimedOut:
                return AnimeDownloadFailure(message: "The site took too long (\(text)).", code: "TIMEOUT")
            case NSURLErrorNotConnectedToInternet, NSURLErrorNetworkConnectionLost, NSURLErrorCannotConnectToHost,
                 NSURLErrorCannotFindHost, NSURLErrorDNSLookupFailed, NSURLErrorInternationalRoamingOff,
                 NSURLErrorDataNotAllowed, NSURLErrorCallIsActive:
                return AnimeDownloadFailure(message: "No connection (\(text)).", code: "NETWORK")
            default:
                return AnimeDownloadFailure(message: "The download failed (\(text)).", code: "NETWORK")
            }
        }
        if isOutOfSpace(ns) { return noSpace }
        return AnimeDownloadFailure(message: "This episode can’t be saved (\(text)).", code: "UNSUPPORTED")
    }

    /// A full iPhone: the core waits for free space and tries again (code NO_SPACE, shared with
    /// src/core/download-codes.ts), without using up a try.
    private static let noSpace = AnimeDownloadFailure(message: "Waiting for free space on the iPhone.", code: "NO_SPACE")

    private static func isOutOfSpace(_ error: any Error) -> Bool {
        let ns = error as NSError
        if ns.domain == AVFoundationErrorDomain && ns.code == AVError.Code.diskFull.rawValue { return true }
        if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError { return true }
        if ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOSPC) { return true }
        if let under = ns.userInfo[NSUnderlyingErrorKey] as? NSError, under !== ns { return isOutOfSpace(under) }
        return false
    }
}
