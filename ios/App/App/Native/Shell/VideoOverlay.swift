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

    /// A sharpened frame's time; true when the last 30 average more than a 30 fps frame.
    mutating func scaleTooSlow(_ ms: Double) -> Bool {
        Self.push(&scaleMs, ms)
        return scaleMs.count == 30 && Self.average(scaleMs) > 30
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

/// Pulls each new frame from the player, has it sharpened / smoothed and shows it over the stock video.
@available(iOS 26.0, *)
@MainActor
final class VideoOverlay: NSObject, SuperResHandle {
    private weak var item: AVPlayerItem?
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

    init(host: any VideoOverlayHost, item: AVPlayerItem, sharpen: Bool, smooth: Bool) {
        self.item = item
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
        }
        let showAt = smooth && delay > 0 ? CMTimeSubtract(now, CMTime(seconds: delay, preferredTimescale: 600_000)) : now
        // Nothing new and the clock hasn't moved (paused): nothing to do.
        if fresh.isEmpty, !smooth || CMTimeCompare(showAt, lastAsked) == 0 { return nil }
        lastAsked = showAt
        return TickRequest(fresh: fresh, showAt: showAt, sharpen: sharpen, smooth: smooth)
    }

    private func finish(_ result: TickResult) {
        busy = false
        guard link != nil else { return }
        if let rate = result.fps { fps = rate }
        if sharpen, let note = result.scale { judgeSharpen(note) }
        if smooth { judgeSmooth(result) }
        if let frame = result.frame { show(frame.buffer, at: frame.time) }
        if !sharpen, !smooth { giveUp() }
    }

    private func judgeSharpen(_ note: ScaleNote) {
        switch note {
        case let .done(ms):
            if watch.scaleTooSlow(ms) { sharpen = false }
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
