//
//  VideoOverlay.swift — the screen side of the native players' live overlay (SuperRes.swift): on every display tick
//  it pulls the player's newest frame (AVPlayerItemVideoOutput; one frame ahead while smoothing), has the pipeline
//  sharpen and / or smooth it (FrameSmoother.swift) and shows the result in an AVSampleBufferDisplayLayer laid
//  exactly over the stock picture (fit or fill, the player's own zoom).
//  Watchdogs, per video: sharpening stops when frames take longer than a 30 fps frame on average or keep failing;
//  smoothing stops when in-between frames take over 12 ms on average, more than a quarter of the ticks are dropped,
//  or the interpolator keeps failing, and the video plays as it is. When frames aren't decoded ahead, the picture is
//  drawn one frame behind the clock instead. Low Power Mode, serious or critical heat and the background hide the
//  overlay (the stock video shows) until they pass. One log line per video says whether smoothing runs, or why not.
//  HDR videos (PQ or HLG) keep the stock picture: the overlay works in 8-bit SDR and would flatten them, so it waits
//  for the track check before it shows anything and steps aside for HDR ("smoothing skipped: the video is HDR").
//  Slow network: the overlay lies OVER the stock picture, so whenever it can't keep real time it would cover a
//  full-rate picture with a slower one (the "slow motion" look). PlaybackHealth makes it step aside (hidden, no work)
//  the moment the player waits for data, less than 2 s is buffered ahead, or decoded frames reach the clock late, and
//  come back only after 2 s of healthy playback (5 s buffered ahead, or the rest of the video).
//

import AVFoundation
import CoreMedia
import CoreVideo
import QuartzCore
import UIKit

#if !targetEnvironment(simulator)
/// The view the processed frames are shown in.
private final class FrameView: UIView {
    override static var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer } // swiftlint:disable:this force_cast
}

/// The watchdog numbers of one video.
struct OverlayWatch {
    private var scaleMs: [Double] = []
    private var scaleFailures = 0
    private var smoothMs: [Double] = []
    private var smoothFailures = 0
    private var ticks = 0
    private var dropped = 0
    private var nextTicks = 0
    private var nextMisses = 0
    private var waited = 0

    /// A sharpened frame's time; true when the last 30 average more than `budgetMs` (80 % of the source's frame time,
    /// at most a 30 fps frame: a 60 fps video must be sharpened in under 13 ms or it plays slower than it is).
    mutating func scaleTooSlow(_ ms: Double, budgetMs: Double = 30) -> Bool {
        Self.push(&scaleMs, ms)
        return scaleMs.count == 30 && Self.average(scaleMs) > budgetMs
    }

    /// True on the third failed sharpening.
    mutating func scaleFailed() -> Bool {
        scaleFailures += 1
        return scaleFailures >= 3
    }

    /// True on the third failed in-between frame.
    mutating func smoothFailed() -> Bool {
        smoothFailures += 1
        return smoothFailures >= 3
    }

    /// An in-between frame's time; the average of the last 30 when it is over 12 ms (no room left in a 60 Hz tick).
    mutating func smoothTooSlow(_ ms: Double) -> Double? {
        Self.push(&smoothMs, ms)
        let average = Self.average(smoothMs)
        return smoothMs.count == 30 && average > 12 ? average : nil
    }

    /// A display tick while smoothing (`wasDropped`: the last tick's work wasn't done yet). Every 120 ticks: how many
    /// were dropped, when that is more than a quarter.
    mutating func tick(dropped wasDropped: Bool) -> Int? {
        ticks += 1
        if wasDropped { dropped += 1 }
        guard ticks >= 120 else { return nil }
        let count = dropped
        ticks = 0
        dropped = 0
        return count > 30 ? count : nil
    }

    /// Whether the frame after the tick was missing; true when it was for more than half of the last 30 ticks.
    mutating func nextMissing(_ missing: Bool) -> Bool {
        nextTicks += 1
        if missing { nextMisses += 1 }
        guard nextTicks >= 30 else { return false }
        let many = nextMisses > 15
        nextTicks = 0
        nextMisses = 0
        return many
    }

    /// A tick of a slow video with no in-between frame yet; true after about 10 seconds of them.
    mutating func waitedTooLong() -> Bool {
        waited += 1
        return waited > 600
    }

    private static func push(_ list: inout [Double], _ value: Double) {
        list.append(value)
        if list.count > 30 { list.removeFirst() }
    }

    private static func average(_ list: [Double]) -> Double {
        list.isEmpty ? 0 : list.reduce(0, +) / Double(list.count)
    }
}

/// Whether the stream feeds real time well enough for the overlay. When it doesn't (the player waits for data, little is
/// buffered ahead, or decoded frames reach the clock late) the overlay steps aside: hidden, so the stock picture shows
/// at the video's own rate or stalls cleanly with the player's spinner, never a slower picture laid over it. It comes
/// back only after `recoverSeconds` of healthy playback in a row.
struct PlaybackHealth {
    /// Less than this buffered ahead (and not the rest of the video): step aside.
    static let lowAhead = 2.0
    /// Back only with this much buffered ahead (or the rest of the video) …
    static let healthyAhead = 5.0
    /// … for this long.
    static let recoverSeconds = 2.0
    /// Ticks in a row with the newest frame more than 3 frame times (at least 250 ms) behind the clock = frames are late.
    static let lateTicksNeeded = 15
    static let lateReason = "frames reach the clock late"

    private(set) var bypassed = false
    private var healthySince: Double?
    private var lateTicks = 0

    /// One tick's readings. `started`: why the overlay steps aside now (nil = no change); `ended`: it comes back now.
    mutating func update(now: Double, waiting: Bool, ahead: Double, toEnd: Double, frameLag: Double?, frameGap: Double)
        -> (started: String?, ended: Bool) {
        let nearEnd = ahead >= toEnd - 0.25
        if let lag = frameLag, lag > max(3 * frameGap, 0.25) { lateTicks += 1 } else { lateTicks = 0 }
        let late = lateTicks >= Self.lateTicksNeeded
        if !bypassed {
            let why: String?
            if waiting {
                why = "the player is waiting for data"
            } else if !nearEnd, ahead < Self.lowAhead {
                why = "only \(String(format: "%.1f", ahead)) s buffered ahead"
            } else if late {
                why = Self.lateReason
            } else {
                why = nil
            }
            guard let why else { return (nil, false) }
            bypassed = true
            healthySince = nil
            return (why, false)
        }
        let healthy = !waiting && !late && (nearEnd || ahead >= Self.healthyAhead)
        guard healthy else {
            healthySince = nil
            return (nil, false)
        }
        let since = healthySince ?? now
        healthySince = since
        guard now - since >= Self.recoverSeconds else { return (nil, false) }
        bypassed = false
        healthySince = nil
        lateTicks = 0
        return (nil, true)
    }
}

/// Pulls each new frame from the player, has it sharpened / smoothed and shows it over the stock video.
@available(iOS 26.0, *)
@MainActor
final class VideoOverlay: NSObject, SuperResHandle {
    private weak var item: AVPlayerItem?
    private weak var player: AVPlayer?
    private weak var host: (any VideoOverlayHost)?
    private let output: AVPlayerItemVideoOutput
    private let view = FrameView()
    private let pipeline = VideoPipeline()
    private var link: CADisplayLink?
    private var busy = false
    /// What still runs for this video (each drops to false for good when it can't help).
    private var sharpen: Bool
    private var smooth: Bool
    /// In-between frames are being shown.
    private var smoothing = false
    /// The smoothing line for this video was logged.
    private var told = false
    private var pausedWhy: String?
    /// Seconds the picture is drawn behind the clock when frames aren't decoded ahead (0, or one frame).
    private var delay = 0.0
    private var fps: Double?
    private var lastAsked = CMTime.invalid
    private var watch = OverlayWatch()
    /// The HDR check is done (nothing is drawn before it: an HDR video keeps the stock picture).
    private var checked = false
    /// Slow-network guard (PlaybackHealth): playback has begun (stalls before the first frame don't count), the item
    /// time of the newest frame taken from the player.
    private var health = PlaybackHealth()
    private var started = false
    private var lastFresh: Double?
    private var lateAsides = 0

    init(host: any VideoOverlayHost, item: AVPlayerItem, player: AVPlayer? = nil, sharpen: Bool, smooth: Bool) {
        self.item = item
        self.player = player
        self.host = host
        self.sharpen = sharpen
        self.smooth = smooth
        output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ])
        super.init()
        item.add(output)
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.isHidden = true
        if let container = host.overlayContainer {
            container.addSubview(view)
            place(trustBounds: false)
        }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        // Smoothing shows a picture on every tick: 60 a second is the goal (no 120 Hz work on ProMotion screens).
        if smooth { link.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60) }
        link.add(to: .main, forMode: .common)
        self.link = link
        Task { [weak self] in
            guard let item = self?.item else { return }
            let hdr = await VideoHDR.isHDR(item)
            self?.checkedHDR(hdr)
        }
    }

    /// HDR: no overlay at all (smoothing and sharpening both draw 8-bit SDR frames), the stock picture keeps HDR.
    private func checkedHDR(_ hdr: Bool) {
        checked = true
        guard hdr, link != nil else { return }
        sharpen = false
        if smooth {
            stopSmoothing("the video is HDR (smoothing draws SDR frames; HDR kept)")
        } else {
            VideoOverlayLog.note("sharpening skipped: the video is HDR (HDR kept)")
        }
        giveUp()
    }

    func followGravity() {
        place(trustBounds: false)
    }

    /// Stops (the player is closing, or its item changes).
    func stop() {
        if smooth { tell("smoothing skipped: the video closed before its frame rate was known") }
        link?.invalidate()
        link = nil
        pipeline.end()
        item?.remove(output)
        view.removeFromSuperview()
    }

    /// Puts the overlay where the stock picture is. `trustBounds`: from the host's picture frame (where it really
    /// draws, larger than the screen when it fills; follows the player's own zoom too), used on every tick. Else,
    /// or while that frame is empty or doesn't cover the screen in fill, the whole overlay area with the player's
    /// gravity (right at once after a pinch, before the frame catches up).
    private func place(trustBounds: Bool) {
        guard let host, let container = view.superview else { return }
        let gravity = host.pictureGravity
        let video = host.pictureFrame
        let area = container.bounds
        let covers = video.width >= area.width - 1 && video.height >= area.height - 1
        let usable = trustBounds && video.width > 1 && video.height > 1 && (gravity != .resizeAspectFill || covers)
        let frame = usable ? video : area
        let layerGravity: AVLayerVideoGravity = usable ? .resizeAspect : gravity
        if view.frame != frame { view.frame = frame }
        if view.displayLayer.videoGravity != layerGravity { view.displayLayer.videoGravity = layerGravity }
    }

    /// Why the phone shouldn't do this work now (Low Power Mode, heat), or nil.
    private var tooWarm: String? {
        let info = ProcessInfo.processInfo
        if info.isLowPowerModeEnabled { return "Low Power Mode is on" }
        if info.thermalState == .serious || info.thermalState == .critical { return "the phone is hot" }
        return nil
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard UIApplication.shared.applicationState == .active, host?.pictureOnScreen != false else {
            view.isHidden = true // no GPU work in the background (or while the picture is in picture in picture)
            return
        }
        if let why = tooWarm {
            view.isHidden = true // heat or Low Power Mode: the stock video
            if smooth, pausedWhy != why { VideoOverlayLog.note("smoothing paused: \(why); normal playback until it passes") }
            pausedWhy = why
            return
        }
        pausedWhy = nil
        guard checked else { return } // HDR or not isn't known yet: the stock picture until it is
        place(trustBounds: true) // follows rotation, fill / fit and the player's own zoom, paused or not
        if stepAside(output.itemTime(forHostTime: link.targetTimestamp)) { return } // slow network: the stock picture
        if smoothing, let count = watch.tick(dropped: busy) { stopSmoothing("\(count) of 120 frames were dropped") }
        guard !busy, let request = request(for: link) else { return } // busy: still on the last tick, skip this one
        busy = true
        pipeline.run(request) { [weak self] result in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self?.finish(result) }
            }
        }
    }

    /// This tick's work: the player's new frame and the time to show; nil when there is nothing to do.
    private func request(for link: CADisplayLink) -> TickRequest? {
        let now = output.itemTime(forHostTime: link.targetTimestamp)
        guard now.isValid, now.seconds.isFinite else { return nil }
        // Smoothing reads one frame ahead: the in-between picture needs the frame after the tick.
        let gap = 1 / min(60, max(5, fps ?? 30))
        let until = smooth ? CMTimeAdd(now, CMTime(seconds: gap, preferredTimescale: 600_000)) : now
        var fresh: [TimedFrame] = []
        var shown = CMTime.invalid
        if output.hasNewPixelBuffer(forItemTime: until),
           let buffer = output.copyPixelBuffer(forItemTime: until, itemTimeForDisplay: &shown) {
            fresh.append(TimedFrame(buffer: buffer, time: shown.isValid ? shown : until))
            lastFresh = (shown.isValid ? shown : until).seconds
        }
        let showAt = smooth && delay > 0 ? CMTimeSubtract(now, CMTime(seconds: delay, preferredTimescale: 600_000)) : now
        // Nothing new and the clock hasn't moved (paused): nothing to do.
        if fresh.isEmpty, !smooth || CMTimeCompare(showAt, lastAsked) == 0 { return nil }
        lastAsked = showAt
        return TickRequest(fresh: fresh, showAt: showAt, sharpen: sharpen, smooth: smooth)
    }

    /// The stream can't feed real time (stalled, little buffered ahead, frames late): the overlay steps aside (hidden,
    /// no work) so the stock picture shows at the video's own rate or stalls cleanly; true while it is aside.
    private func stepAside(_ clock: CMTime) -> Bool {
        let playing = player?.timeControlStatus == .playing
        if playing { started = true }
        guard started, clock.isValid, clock.seconds.isFinite else { return health.bypassed }
        // While aside the newest frame is still taken (and dropped) so "frames late" is measured on the player's frames.
        if health.bypassed, output.hasNewPixelBuffer(forItemTime: clock) {
            var shown = CMTime.invalid
            if output.copyPixelBuffer(forItemTime: clock, itemTimeForDisplay: &shown) != nil {
                lastFresh = shown.isValid ? shown.seconds : clock.seconds
            }
        }
        let r = readings(clock)
        let lag = playing ? lastFresh.map { clock.seconds - $0 } : nil
        let step = health.update(now: CACurrentMediaTime(), waiting: r.waiting, ahead: r.ahead, toEnd: r.toEnd,
                                 frameLag: lag, frameGap: 1 / min(120, max(5, fps ?? 30)))
        if let why = step.started {
            // Late frames with plenty buffered and the player not waiting: the overlay itself can't keep up. The third
            // time it ends for this video (no stepping aside and back every few seconds).
            if why == PlaybackHealth.lateReason, !r.waiting, r.ahead >= PlaybackHealth.healthyAhead {
                lateAsides += 1
                if lateAsides >= 3 {
                    sharpen = false
                    stopSmoothing("the overlay couldn't keep real time")
                    VideoOverlayLog.note("overlay off: it couldn't keep real time on this video")
                    giveUp()
                    return true
                }
            }
            view.isHidden = true
            delay = 0 // "not decoded ahead" is learned again once the stream is healthy
            lastAsked = .invalid
            pipeline.reset()
            VideoOverlayLog.note("overlay stepped aside: \(why); the stock picture until playback is healthy")
        } else if step.ended {
            VideoOverlayLog.note("overlay back: playback healthy again")
        }
        return health.bypassed
    }

    /// PlaybackHealth's readings: the player waits for data; seconds buffered ahead of `clock`; seconds to the end.
    private func readings(_ clock: CMTime) -> (waiting: Bool, ahead: Double, toEnd: Double) {
        guard let item else { return (false, .infinity, .infinity) }
        let waiting = player?.timeControlStatus == .waitingToPlayAtSpecifiedRate || item.isPlaybackBufferEmpty
        let t = clock.seconds
        let duration = item.duration.seconds
        let toEnd = duration.isFinite ? max(0, duration - t) : Double.infinity
        // A saved file is all there.
        if (item.asset as? AVURLAsset)?.url.isFileURL == true { return (waiting, .infinity, toEnd) }
        var ahead = 0.0
        for value in item.loadedTimeRanges {
            let range = value.timeRangeValue
            let start = range.start.seconds
            let end = CMTimeRangeGetEnd(range).seconds
            if start.isFinite, end.isFinite, start <= t + 0.5, end > t { ahead = max(ahead, end - t) }
        }
        return (waiting, ahead, toEnd)
    }

    private func finish(_ result: TickResult) {
        busy = false
        guard link != nil else { return }
        if let rate = result.fps { fps = rate }
        if sharpen, let note = result.scale { judgeSharpen(note) }
        if smooth { judgeSmooth(result) }
        // Stepped aside meanwhile (slow network): a late result is dropped, the stock picture stays.
        if let frame = result.frame, !health.bypassed { show(frame.buffer, at: frame.time) }
        if !sharpen, !smooth { giveUp() }
    }

    private func judgeSharpen(_ note: ScaleNote) {
        switch note {
        case let .done(ms):
            if watch.scaleTooSlow(ms, budgetMs: min(30, 800 / max(5, fps ?? 30))) {
                sharpen = false
                VideoOverlayLog.note("sharpening stopped: frames took over \(Int(min(30, 800 / max(5, fps ?? 30)))) ms (slower than the video)")
            }
        case .skip, .unsupported:
            sharpen = false
        case .failed:
            if watch.scaleFailed() { sharpen = false }
        }
    }

    private func judgeSmooth(_ r: TickResult) {
        if let why = r.smoothProblem { return stopSmoothing(why) }
        if r.smoothFailed, watch.smoothFailed() { return stopSmoothing("the interpolator kept failing") }
        if !smoothing, let rate = r.fps, rate > VideoSmooth.maxSourceFps {
            return stopSmoothing("the video is already \(Int(rate.rounded())) fps")
        }
        if r.interpolated {
            if !smoothing {
                smoothing = true
                let late = delay > 0 ? " (drawn one frame behind: frames aren't decoded ahead)" : ""
                tell("smoothing on: \(Int((r.fps ?? 30).rounded())) fps → 60\(late)")
            }
            if let ms = r.interpolateMs, let average = watch.smoothTooSlow(ms) {
                return stopSmoothing("in-between frames took \(Int(average.rounded())) ms on average (too slow)")
            }
            return
        }
        guard let rate = r.fps, rate <= VideoSmooth.maxSourceFps else { return }
        // The frame after the tick is rarely there: frames aren't decoded ahead, so draw one frame behind the clock.
        if watch.nextMissing(r.noNext), delay == 0 { delay = 1 / rate }
        if !smoothing, watch.waitedTooLong() { stopSmoothing("no in-between frames could be made") }
    }

    /// Smoothing ends for this video (sharpening, if on, goes on).
    private func stopSmoothing(_ why: String) {
        guard smooth else { return }
        smooth = false
        delay = 0
        link?.preferredFrameRateRange = .default
        pipeline.endSmoothing()
        if smoothing {
            VideoOverlayLog.note("smoothing stopped: \(why); normal playback")
        } else {
            tell("smoothing skipped: \(why)")
        }
        smoothing = false
    }

    /// The one smoothing line of this video.
    private func tell(_ line: String) {
        guard !told else { return }
        told = true
        VideoOverlayLog.note(line)
    }

    private func giveUp() {
        view.isHidden = true
        link?.invalidate()
        link = nil
        pipeline.end()
    }

    private func show(_ pixels: CVPixelBuffer, at time: CMTime) {
        guard link != nil else { return }
        var format: CMVideoFormatDescription?
        CMVideoFormatDescriptionCreateForImageBuffer(allocator: nil, imageBuffer: pixels, formatDescriptionOut: &format)
        guard let format else { return }
        var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: time, decodeTimeStamp: .invalid)
        var sample: CMSampleBuffer?
        CMSampleBufferCreateReadyWithImageBuffer(
            allocator: nil, imageBuffer: pixels, formatDescription: format, sampleTiming: &timing, sampleBufferOut: &sample
        )
        guard let sample else { return }
        if let list = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true), CFArrayGetCount(list) > 0 {
            let attachments = unsafeBitCast(CFArrayGetValueAtIndex(list, 0), to: CFMutableDictionary.self)
            let key = Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque()
            CFDictionarySetValue(attachments, key, Unmanaged.passUnretained(kCFBooleanTrue).toOpaque())
        }
        let renderer = view.displayLayer.sampleBufferRenderer
        if renderer.status == .failed { renderer.flush() }
        renderer.enqueue(sample)
        view.isHidden = false
    }
}

/// Whether a player item's video is HDR (PQ or HLG): the track's media characteristics, else its format's transfer
/// function. Unknown (no track yet) counts as SDR.
@MainActor
enum VideoHDR {
    static func isHDR(_ item: AVPlayerItem) async -> Bool {
        var tracks = item.tracks.compactMap { $0.assetTrack }.filter { $0.mediaType == .video }
        if tracks.isEmpty, let loaded = try? await item.asset.loadTracks(withMediaType: .video) { tracks = loaded }
        for track in tracks {
            if let traits = try? await track.load(.mediaCharacteristics), traits.contains(.containsHDRVideo) { return true }
            if let formats = try? await track.load(.formatDescriptions), formats.contains(where: isHDRFormat) { return true }
        }
        return false
    }

    private static func isHDRFormat(_ format: CMFormatDescription) -> Bool {
        let key = kCMFormatDescriptionExtension_TransferFunction
        guard let transfer = CMFormatDescriptionGetExtension(format, extensionKey: key) as? String else { return false }
        let hdr = [kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ, kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG]
        return hdr.contains { ($0 as String) == transfer }
    }
}
#endif
