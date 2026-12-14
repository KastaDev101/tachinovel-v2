//
//  DownloadKeepAlive.swift — downloads keep going with the screen off (owner 2026-12-13: "i dont need anything showing
//  that stuff is downloading, i just need it to work with the screen off").
//
//  While the app is in the background and any download queue has work, the app keeps running by playing a silent
//  looping buffer (AVAudioEngine, zeros, no bundled file) in a .playback session with .mixWithOthers: the owner's music
//  is never interrupted, and a mixable session never becomes the Now Playing app, so nothing shows on the lock screen or
//  in Control Center (no MPNowPlayingInfoCenter info, no remote commands, no Live Activity, no notification).
//    - Who has work: the core's queues through `__native.downloads.setActive` (NativeHostAPI+Bundle.swift: gallery,
//      manga, anime, novels) and the native gallery downloader's own jobs (GalleryDownloadHold: "transfers").
//    - Starts on didEnterBackground while something is active (or when something becomes active in the background);
//      stops on willEnterForeground, and 20 s after the last queue went idle (time for the next item to start).
//    - Narration (NarrationController.set → narrationChanged): while it plays or loads it keeps the app running itself,
//      so this steps aside. Paused or ended, it still owns the session and its lock-screen controls: the silent buffer
//      then plays under narration's own category (nothing changed, its controls stay). Every narration change stops the
//      engine at once (so narration's own setActive(false) on Stop succeeds) and looks again a second later.
//    - Never deactivates the session (that could cut another player); on stop it only puts back the category it found,
//      if nobody changed it since (a video player or narration that set their own keep theirs).
//    - Battery: nothing runs while no queue is active. While it runs, a check stops it when no download sign
//      (DownloadPulse: HTTP answers, gallery and anime progress) came for 5 minutes and no native transfer runs, e.g. a
//      queue whose next step waits for a page the system suspended; it comes back with the next queue change or the
//      next trip to the background.
//    - Phone calls / Siri (interruptions), media services resets and output changes rebuild and restart it when still
//      needed.
//

import AVFoundation
import Foundation
import os
import UIKit

/// The last sign that download work moved (any thread): HTTP answers, download progress, a queue becoming active.
enum DownloadPulse {
    private static let last = OSAllocatedUnfairLock(initialState: TimeInterval(0))

    static func beat() {
        let now = ProcessInfo.processInfo.systemUptime
        last.withLock { $0 = now }
    }

    /// Seconds since the last beat.
    static var quiet: TimeInterval {
        let then = last.withLock { $0 }
        return ProcessInfo.processInfo.systemUptime - then
    }
}

@MainActor
final class DownloadKeepAlive {
    static let shared = DownloadKeepAlive()
    static let log = Logger(subsystem: "app.tachinovel", category: "download-keepalive")
    /// After the last queue went idle: time for the core or the page to start the next item.
    static let idleGrace: TimeInterval = 20
    /// No download sign for this long while keeping the app running (and no native transfer): stop (battery).
    static let stallLimit: TimeInterval = 300
    /// The kinds the core may report through `__native.downloads.setActive` (anything else is ignored).
    nonisolated static let coreKinds: Set<String> = ["gallery", "manga", "anime", "novels"]
    /// The native gallery downloader's own jobs (GalleryDownloadHold): real transfers that always end by themselves.
    nonisolated static let transfers = "transfers"

    /// What narration does with the audio session.
    enum Narration {
        /// Not started, stopped or failed: the session is free.
        case off
        /// Playing or loading: it keeps the app running itself.
        case playing
        /// Paused or at the end: its session and lock-screen controls stay; the app would sleep without us.
        case holding
    }

    private var kinds = Set<String>()
    private var watching = false
    private var background = false
    private var graceToken = 0
    private var graceRunning = false
    private var stallToken = 0
    private var stalled = false
    private var interrupted = false
    private var narration = Narration.off
    private var narrationToken = 0
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var engineObserver: NSObjectProtocol?
    /// The session's setup before the keep-alive changed it (put back on stop if it is still ours).
    private var saved: SessionSetup?

    private struct SessionSetup {
        let category: AVAudioSession.Category
        let mode: AVAudioSession.Mode
        let options: AVAudioSession.CategoryOptions
    }

    private init() {}

    // MARK: Inputs (any thread)

    /// A queue (`kind`) has work (true) or none (false). Repeats are harmless.
    nonisolated static func setActive(_ kind: String, _ on: Bool) {
        if on { DownloadPulse.beat() }
        DispatchQueue.main.async { MainActor.assumeIsolated { shared.set(kind, on) } }
    }

    /// Narration's status changed (NarrationController.set / fail). On the main thread the engine stops before this
    /// returns, so a Stop's setActive(false) right after it is not refused because our engine still runs.
    nonisolated static func narrationChanged(_ state: Narration) {
        if Thread.isMainThread {
            MainActor.assumeIsolated { shared.narrationMoved(state) }
        } else {
            DispatchQueue.main.async { MainActor.assumeIsolated { shared.narrationMoved(state) } }
        }
    }

    // MARK: State (main)

    private func set(_ kind: String, _ on: Bool) {
        watch()
        if on {
            if kinds.insert(kind).inserted { stalled = false }
            graceRunning = false
            graceToken += 1
        } else {
            guard kinds.remove(kind) != nil else { return }
            if kinds.isEmpty, playing { startGrace() }
        }
        update()
    }

    private var playing: Bool { engine != nil }

    /// Whether the app should be kept running right now, and by us.
    private var wanted: Bool {
        background && (!kinds.isEmpty || graceRunning) && !stalled && !interrupted && narration != .playing
    }

    private func update() {
        if wanted { start() } else { stop() }
    }

    private func narrationMoved(_ state: Narration) {
        narrationToken += 1
        if playing { stop() }
        if state == .playing {
            narration = .playing
            return
        }
        // A second later: narration has settled its session (a Stop deactivates it right after this call).
        let token = narrationToken
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
            MainActor.assumeIsolated { DownloadKeepAlive.shared.narrationSettled(token, state) }
        }
    }

    private func narrationSettled(_ token: Int, _ state: Narration) {
        guard token == narrationToken else { return }
        narration = state
        update()
    }

    private func startGrace() {
        graceToken += 1
        graceRunning = true
        let token = graceToken
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.idleGrace) {
            MainActor.assumeIsolated { DownloadKeepAlive.shared.graceEnded(token) }
        }
    }

    private func graceEnded(_ token: Int) {
        guard token == graceToken, graceRunning else { return }
        graceRunning = false
        update()
    }

    private func scheduleStallCheck(after delay: TimeInterval) {
        stallToken += 1
        let token = stallToken
        DispatchQueue.main.asyncAfter(deadline: .now() + max(1, delay)) {
            MainActor.assumeIsolated { DownloadKeepAlive.shared.stallCheck(token) }
        }
    }

    private func stallCheck(_ token: Int) {
        guard token == stallToken, playing else { return }
        let quiet = DownloadPulse.quiet
        if quiet < Self.stallLimit || kinds.contains(Self.transfers) {
            return scheduleStallCheck(after: max(30, Self.stallLimit - quiet))
        }
        stalled = true
        let active = kinds.sorted().joined(separator: ",")
        Self.log.notice("no download progress for \(Int(quiet)) s (\(active, privacy: .public)): letting the app sleep")
        update()
    }

    // MARK: App and audio events

    private func watch() {
        guard !watching else { return }
        watching = true
        background = UIApplication.shared.applicationState == .background
        let nc = NotificationCenter.default
        _ = nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { DownloadKeepAlive.shared.movedToBackground(true) }
        }
        _ = nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { DownloadKeepAlive.shared.movedToBackground(false) }
        }
        _ = nc.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let began = raw.flatMap { AVAudioSession.InterruptionType(rawValue: $0) } == .began
            MainActor.assumeIsolated { DownloadKeepAlive.shared.interruption(began: began) }
        }
        _ = nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { DownloadKeepAlive.shared.servicesReset() }
        }
    }

    private func movedToBackground(_ now: Bool) {
        background = now
        stalled = false
        interrupted = false
        if !now {
            graceRunning = false
            graceToken += 1
        }
        update()
    }

    private func interruption(began: Bool) {
        if began {
            // A call, Siri or an alarm: the system already stopped our engine.
            guard playing else { return }
            interrupted = true
            teardown()
        } else {
            // Ended (ours, or narration's: a paused narration's session may only be usable again now).
            interrupted = false
            update()
        }
    }

    private func servicesReset() {
        // Every audio object is invalid now and the session is back to its defaults.
        teardown()
        saved = nil
        interrupted = false
        update()
    }

    private func engineReconfigured() {
        // The output changed (headphones, Bluetooth, CarPlay): the engine stopped itself; build it again.
        guard playing else { return }
        teardown()
        update()
    }

    // MARK: Audio

    private func start() {
        guard !playing else { return }
        let session = AVAudioSession.sharedInstance()
        do {
            // Narration paused: its session stays as it is (its lock-screen controls with it), when it can be used.
            let underNarration = narration == .holding && (try? session.setActive(true)) != nil
            if !underNarration {
                let before = SessionSetup(category: session.category, mode: session.mode, options: session.categoryOptions)
                if !Self.isOurs(before) { saved = before }
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                try session.setActive(true)
            }
            let made = try Self.makeEngine()
            engine = made.engine
            player = made.player
            engineObserver = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: made.engine,
                                                                    queue: .main) { _ in
                MainActor.assumeIsolated { DownloadKeepAlive.shared.engineReconfigured() }
            }
            try made.engine.start()
            made.player.play()
            DownloadPulse.beat() // the stall clock starts now
            scheduleStallCheck(after: Self.stallLimit)
            let active = kinds.sorted().joined(separator: ",")
            Self.log.info("keeping the app running for downloads (\(active, privacy: .public))")
        } catch {
            Self.log.error("download keep-alive could not start: \(error.localizedDescription, privacy: .public)")
            teardown()
            restoreCategory()
        }
    }

    private func stop() {
        stallToken += 1
        let was = playing
        teardown()
        restoreCategory()
        if was { Self.log.info("download keep-alive stopped") }
    }

    private func teardown() {
        if let engineObserver { NotificationCenter.default.removeObserver(engineObserver) }
        engineObserver = nil
        player?.stop()
        engine?.stop()
        player = nil
        engine = nil
    }

    /// Puts back the category found at start, only when the session still has ours (narration or a video player that
    /// set their own since keep theirs). The session stays active: deactivating could cut another player.
    private func restoreCategory() {
        guard let before = saved else { return }
        saved = nil
        let session = AVAudioSession.sharedInstance()
        let now = SessionSetup(category: session.category, mode: session.mode, options: session.categoryOptions)
        guard Self.isOurs(now) else { return }
        try? session.setCategory(before.category, mode: before.mode, options: before.options)
    }

    private static func isOurs(_ s: SessionSetup) -> Bool {
        s.category == .playback && s.mode == .default && s.options == [.mixWithOthers]
    }

    private enum KeepAliveError: Error {
        case noBuffer
    }

    /// An engine looping one second of silence (zeros) into the main mixer.
    private static func makeEngine() throws -> (engine: AVAudioEngine, player: AVAudioPlayerNode) {
        let engine = AVAudioEngine()
        let player = AVAudioPlayerNode()
        engine.attach(player)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: 22_050, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 22_050) else { throw KeepAliveError.noBuffer }
        buffer.frameLength = buffer.frameCapacity
        if let samples = buffer.floatChannelData {
            samples[0].update(repeating: 0, count: Int(buffer.frameLength))
        }
        engine.connect(player, to: engine.mainMixerNode, format: format)
        player.scheduleBuffer(buffer, at: nil, options: .loops, completionHandler: nil)
        engine.prepare()
        return (engine, player)
    }
}
