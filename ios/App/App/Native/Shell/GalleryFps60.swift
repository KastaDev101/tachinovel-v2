//
//  GalleryFps60.swift — "make it 60 fps": an offline converter for saved gallery videos (GalleryDownloads/<id>/<name>),
//  inside the app, one video at a time:
//    AVAssetReader (frames decoded to 4:2:0; sound copied as it is, or AAC when the container won't take it)
//    → in-between frames from VideoToolbox frame-rate conversion (iOS 26, VTFrameRateConversion, quality first) on an
//      even 60 fps grid (GalleryFps60Clock.swift: 24, 25, 29.97 and 30 fps motion stays even; real frames are reused
//      where they land on the grid)
//    → AVAssetWriter HEVC at the same size, Rec.709 tags, same rotation, into a hidden ".<name>.convert.fps60.*" file
//    → kept only when AVFoundation loads it as playable, with the same length and at 60 fps, then swapped in for the
//      original (same name). Any stop or failure deletes the new file and leaves the original as it was.
//  Refused without touching the file: HDR pictures ("HDR"), sources already at 50 fps or more ("ALREADY"), phones
//  without the converter ("UNSUPPORTED"). Polite: it starts only while the phone charges (or is full) and isn't hot
//  (thermal nominal or fair), and stops ("PAUSED", reason in detail.reason) when it gets hot, the charger comes out,
//  or it is cancelled. Frames are made only while the app is on screen (GalleryFps60Gate.swift: iOS refuses the GPU
//  elsewhere and Apple's frame engine then ends the app): leaving the app holds the run where it is and coming back
//  carries on; if iOS closed its files meanwhile it is PAUSED and starts over. The core's queue tries again later.
//  Core side: `__native.transfers.fps60Caps / fps60Convert / fps60Progress / fps60Cancel` (NativeHostAPI+Fps60.swift).
//  The run itself: GalleryFps60Run.swift; its frame stages: GalleryFps60Frames.swift.
//

import Foundation
import UIKit

/// A finished conversion.
struct Fps60Done: Sendable {
    let width: Int
    let height: Int
    let bytes: Int64
    /// Time the conversion took.
    let seconds: Double

    /// fps60Convert's result.
    var json: [String: Any] {
        [
            "ok": true,
            "fps": Int(Fps60Clock.fps),
            "width": width,
            "height": height,
            "bytes": NSNumber(value: bytes),
            "seconds": (seconds * 10).rounded() / 10,
        ]
    }
}

enum Fps60Failures {
    /// The only codes fps60Convert answers with (anything else is sent as FAILED, its own code in detail.code).
    static let codes: Set<String> = [
        "UNSUPPORTED", "ALREADY", "HDR", "NOT_CHARGING", "HOT", "PAUSED", "BUSY", "FAILED", "INVALID_ARGS", "NOT_FOUND",
    ]

    static func make(_ message: String, _ code: String, reason: String? = nil) -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: message, code: code, detail: reason.map { ["reason": $0] } ?? [:])
    }

    static let cancelled = make("Stopped: the 60 fps conversion was cancelled (the original is kept)", "PAUSED", reason: "cancelled")
    static let hot = make("Paused: the phone got hot (the original is kept)", "PAUSED", reason: "hot")
    static let unplugged = make("Paused: the charger was unplugged (the original is kept)", "PAUSED", reason: "unplugged")
    static let background = make("Paused: the app isn't on screen (the original is kept)", "PAUSED", reason: "background")
    static let crashed = make("Stopped until the next app build: making 60 fps copies closed the app 3 times (the originals are kept)", "PAUSED",
                              reason: "crashed")
    static let skipped = make("Making this copy closed the app twice, so the video is left as it was", "FAILED")

    /// `failure` with a code from the contract.
    static func contract(_ failure: GalleryDownloadFailure) -> GalleryDownloadFailure {
        guard !codes.contains(failure.code) else { return failure }
        return failure.adding(["code": failure.code]).recoded("FAILED")
    }
}

extension GalleryDownloadFailure {
    /// The same failure with another code.
    func recoded(_ code: String) -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: message, code: code, detail: detail)
    }
}

/// One fps60Convert call's file paths and its ending.
struct Fps60Job: Sendable {
    let id: String
    let name: String
    let original: URL
    let temp: URL
    /// systemUptime when it started.
    let began: TimeInterval
    let finish: GalleryFps60.Completion
}

/// Converts saved videos to 60 fps, one at a time. State is behind `lock`; the run itself is on its own queues.
final class GalleryFps60: @unchecked Sendable {
    typealias Completion = @Sendable (Result<Fps60Done, GalleryDownloadFailure>) -> Void

    static let shared = GalleryFps60()

    private let lock = NSLock()
    private var busyId: String?
    private var busyName: String?
    private var tempName: String?
    private var fraction = 0.0
    private var run: Fps60Run?
    /// A stop asked for before the run was made (cancel, background time over).
    private var stopped: GalleryDownloadFailure?
    private var charging = false
    /// Open while the app is on screen (Fps60Stage).
    let gate = Fps60Gate()
    /// Which video was being worked on if the app ended in the middle of it.
    private let guardian = Fps60Guard(file: GalleryFps60.guardFile, build: GalleryFps60.build)

    private init() {}

    private static var build: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
    }

    private static var guardFile: URL {
        let fm = FileManager.default
        let dir = (try? fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)) ?? fm.temporaryDirectory
        return dir.appendingPathComponent("fps60-guard.json", isDirectory: false)
    }

    static func caps() -> (supported: Bool, why: String?) {
        Fps60Engine.caps()
    }

    // MARK: Calls from the core (any thread)

    /// Converts GalleryDownloads/<id>/<name> in place (see the header). `completion` is called once.
    func convert(id: String, name: String, completion: @escaping Completion) {
        let caps = Self.caps()
        guard caps.supported else { return completion(.failure(Fps60Failures.make(caps.why ?? "This iPhone can't make videos 60 fps", "UNSUPPORTED"))) }
        switch guardian.verdict("\(id)/\(name)") {
        case .go: break
        case .skip: return completion(.failure(Fps60Failures.skipped))
        case .stop: return completion(.failure(Fps60Failures.crashed))
        }
        guard let dir = try? GalleryDownloadStore.folder(for: id) else {
            return completion(.failure(Fps60Failures.make("The downloads folder is unavailable", "FAILED")))
        }
        let original: URL
        switch GalleryDownloadStore.playableFile(dir.appendingPathComponent(name, isDirectory: false)) {
        case .success(let found): original = found
        case .failure(let problem): return completion(.failure(Fps60Failures.contract(problem)))
        }
        let temp = original.deletingLastPathComponent()
            .appendingPathComponent(".\(name).convert.fps60.\(Fps60Writing.fileType(of: name).ext)", isDirectory: false)
        let claimed: Bool = lock.withLock {
            guard busyId == nil else { return false }
            busyId = id
            busyName = name
            tempName = temp.lastPathComponent
            fraction = 0
            stopped = nil
            return true
        }
        guard claimed else { return completion(.failure(Fps60Failures.make("Another video is being made 60 fps", "BUSY"))) }
        let guardian = self.guardian
        let job = Fps60Job(id: id, name: name, original: original, temp: temp, began: ProcessInfo.processInfo.systemUptime) { [weak self] result in
            if case .success = result { guardian.succeeded("\(id)/\(name)") } else { guardian.idle() }
            self?.release()
            Fps60Hold.end()
            completion(result)
        }
        DispatchQueue.main.async {
            MainActor.assumeIsolated { GalleryFps60.shared.begin(job) }
        }
    }

    /// Stops the running conversion (its fps60Convert call fails with PAUSED, reason "cancelled"). False when idle.
    func cancel() -> Bool {
        let found: (busy: Bool, run: Fps60Run?) = lock.withLock {
            guard busyId != nil else { return (false, nil) }
            if stopped == nil { stopped = Fps60Failures.cancelled }
            return (true, run)
        }
        found.run?.cancel(Fps60Failures.cancelled)
        return found.busy
    }

    /// {id, name, done (0-1)} of the running conversion, or {} when idle.
    func progress() -> [String: Any] {
        lock.withLock {
            guard let busyId, let busyName else { return [:] }
            return ["id": busyId, "name": busyName, "done": fraction]
        }
    }

    // MARK: For the run and the downloader (any thread)

    /// The hidden file a conversion is writing right now (download folder `folder`, file `name`): never a leftover.
    func isWriting(folder: String, name: String) -> Bool {
        lock.withLock { busyId == folder && tempName == name }
    }

    func setDone(_ value: Double) {
        lock.withLock { fraction = value }
    }

    /// Before each step of the run (inside the gate): this video is being worked on.
    func working(_ job: Fps60Job) {
        guardian.working("\(job.id)/\(job.name)")
    }

    /// Why a running conversion must stop now, if it must: a hot phone, the charger unplugged.
    func pauseReason() -> GalleryDownloadFailure? {
        let plugged = lock.withLock { charging }
        let heat = ProcessInfo.processInfo.thermalState
        if heat == .serious || heat == .critical { return Fps60Failures.hot }
        if !plugged { return Fps60Failures.unplugged }
        return nil
    }

    /// A failure of the run: PAUSED when the app is or was off screen during it (`away`: iOS may close the decoder and
    /// the encoder there, so the next try may well work), else FAILED.
    func trouble(_ message: String, away: Bool = false) -> GalleryDownloadFailure {
        if away || !gate.isOpen {
            return Fps60Failures.make("Paused in the background: \(message) (the original is kept)", "PAUSED", reason: "background")
        }
        return Fps60Failures.make(message, "FAILED")
    }

    func setCharging(_ on: Bool) {
        let run: Fps60Run? = lock.withLock {
            charging = on
            return on ? nil : self.run
        }
        run?.cancel(Fps60Failures.unplugged)
    }

    /// The app stops being active (a call, Control Center, the way out): no new frame from here on.
    func resign() {
        gate.close()
        DispatchQueue.global(qos: .userInitiated).async { [self] in settle(limit: 10) }
    }

    /// The app left the screen. Called on the main thread before iOS takes the GPU away, and returns only once the
    /// frame being made is done (at most 4 s; a frame takes well under one).
    func leaveScreen() {
        gate.close()
        lock.withLock { run }?.wentAway()
        settle(limit: 4)
    }

    /// The app is active again: a held run carries on.
    func returnToScreen() {
        gate.reopen()
        let found: (busy: Bool, run: Fps60Run?) = lock.withLock { (busyId != nil, run) }
        guard found.busy else { return }
        Fps60Hold.begin()
        found.run?.cameBack()
    }

    /// Waits for the running step; with none running, the app may be ended without a strike for the video.
    private func settle(limit: TimeInterval) {
        if gate.drain(limit: limit), !gate.isOpen { guardian.idle() }
    }

    // MARK: Steps

    /// Main thread: the charger and the heat are checked once, then the run is prepared off the main thread.
    @MainActor
    private func begin(_ job: Fps60Job) {
        Fps60Power.watch()
        Fps60Stage.watch()
        let plugged = Fps60Power.charging
        setCharging(plugged)
        let heat = ProcessInfo.processInfo.thermalState
        if !plugged {
            return job.finish(.failure(Fps60Failures.make("Waiting for the charger: 60 fps conversions run only while the phone charges", "NOT_CHARGING")))
        }
        if heat == .serious || heat == .critical {
            return job.finish(.failure(Fps60Failures.make("Waiting for the phone to cool down", "HOT")))
        }
        Fps60Hold.begin()
        Task.detached(priority: .utility) { await GalleryFps60.shared.prepare(job) }
    }

    private func prepare(_ job: Fps60Job) async {
        let source: Fps60Source
        do {
            source = try await Fps60Source.load(job.original)
        } catch let problem as GalleryDownloadFailure {
            return job.finish(.failure(problem))
        } catch {
            return job.finish(.failure(Fps60Failures.make("This video can't be read (\(error.localizedDescription))", "UNSUPPORTED")))
        }
        if source.hdr {
            return job.finish(.failure(Fps60Failures.make("This is an HDR video: it is kept as it is (converting would wash out its colours)", "HDR")))
        }
        if Fps60Plan.isAlready(sourceFps: source.frameRate) {
            let fps = Int(source.frameRate.rounded())
            return job.finish(.failure(Fps60Failures.make("Already \(fps) fps: nothing to do", "ALREADY")))
        }
        let width = Fps60Plan.even(source.width)
        let height = Fps60Plan.even(source.height)
        // Setting the engine up is GPU work too. A job sent as the app opens waits the moment until it is active.
        guard gate.enter(wait: 5) else { return job.finish(.failure(Fps60Failures.background)) }
        working(job)
        let made = Fps60Engine.inbetweener(width: width, height: height)
        gate.leave()
        guard let maker = made else {
            return job.finish(.failure(Fps60Failures.make("A \(width)x\(height) video can't be made 60 fps on this phone", "UNSUPPORTED")))
        }
        let run = Fps60Run(job: job, source: source, inbetween: maker)
        let stop: GalleryDownloadFailure? = lock.withLock {
            if let stopped { return stopped }
            self.run = run
            return nil
        }
        if let stop {
            maker.end()
            return job.finish(.failure(stop))
        }
        run.start()
    }

    private func release() {
        lock.withLock {
            busyId = nil
            busyName = nil
            tempName = nil
            run = nil
            stopped = nil
            fraction = 0
        }
    }
}

/// The charger, watched from the first conversion on (battery state notifications).
@MainActor
enum Fps60Power {
    private static var watching = false

    /// Charging or full.
    static var charging: Bool {
        let state = UIDevice.current.batteryState
        return state == .charging || state == .full
    }

    static func watch() {
        guard !watching else { return }
        watching = true
        UIDevice.current.isBatteryMonitoringEnabled = true
        _ = NotificationCenter.default.addObserver(forName: UIDevice.batteryStateDidChangeNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { GalleryFps60.shared.setCharging(Fps60Power.charging) }
        }
    }
}

/// The app's place on screen, watched from the first conversion on. No queue: UIKit posts these on the main thread, and
/// leaving the screen must be answered before the notification returns.
@MainActor
enum Fps60Stage {
    private static var watching = false

    static func watch() {
        guard !watching else { return }
        watching = true
        let nc = NotificationCenter.default
        _ = nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: nil) { _ in GalleryFps60.shared.resign() }
        _ = nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { _ in GalleryFps60.shared.leaveScreen() }
        _ = nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: nil) { _ in GalleryFps60.shared.returnToScreen() }
        if UIApplication.shared.applicationState != .active { GalleryFps60.shared.gate.close() }
    }
}

/// Asks iOS for a little time when the app is sent to the background during a conversion (a UIApplication background
/// task), so the last steps of a finished copy can be written. When iOS ends that time the held run just sleeps.
@MainActor
enum Fps60Hold {
    private static var task = UIBackgroundTaskIdentifier.invalid

    nonisolated static func begin() {
        DispatchQueue.main.async { MainActor.assumeIsolated { start() } }
    }

    nonisolated static func end() {
        DispatchQueue.main.async { MainActor.assumeIsolated { stop() } }
    }

    private static func start() {
        guard task == .invalid else { return }
        task = UIApplication.shared.beginBackgroundTask(withName: "gallery-fps60") {
            Task { @MainActor in Fps60Hold.stop() }
        }
    }

    private static func stop() {
        guard task != .invalid else { return }
        UIApplication.shared.endBackgroundTask(task)
        task = .invalid
    }
}
