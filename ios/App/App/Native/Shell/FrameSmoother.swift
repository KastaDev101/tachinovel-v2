//
//  FrameSmoother.swift — the work side of the native players' live overlay (SuperRes.swift has the settings,
//  VideoOverlay.swift the screen side). On one serial queue, for every display tick:
//    1. the tick's new video frame is sharpened when Sharpen runs (SuperResEngine) and kept in a short ring
//       (FrameRing: the last few frames, their times and the video's frame rate);
//    2. the picture for the tick is picked: the real frame that falls on it, else (Smooth Motion, 31 fps and
//       below) an in-between frame from VideoToolbox's low-latency frame interpolator (iOS 26,
//       VTLowLatencyFrameInterpolation): one frame per call, at the tick's phase between the frame before it and
//       the frame after it. A 30 fps video then shows a new picture on every 60 Hz tick.
//  Live only: nothing is saved. Every problem is reported back (TickResult) and VideoOverlay decides what to drop.
//

import CoreMedia
import CoreVideo
import Foundation
import QuartzCore
import VideoToolbox

#if !targetEnvironment(simulator)
/// A video frame and its presentation time on the item's clock.
struct TimedFrame: @unchecked Sendable {
    let buffer: CVPixelBuffer
    let time: CMTime

    var seconds: Double { time.seconds }
}

/// The last few frames of the playing video, oldest first, and the gaps between them.
struct FrameRing {
    private(set) var frames: [TimedFrame] = []
    private var gaps: [Double] = []

    /// Adds a frame. One from before the last (a seek back) or of another size (the sharpener started or stopped,
    /// an HLS quality change) starts the ring again; the same frame twice is ignored.
    mutating func add(_ frame: TimedFrame) {
        let t = frame.seconds
        guard t.isFinite else { return }
        if let last = frames.last {
            let resized = CVPixelBufferGetWidth(last.buffer) != CVPixelBufferGetWidth(frame.buffer)
                || CVPixelBufferGetHeight(last.buffer) != CVPixelBufferGetHeight(frame.buffer)
            if abs(t - last.seconds) < 0.0005, !resized { return }
            if t < last.seconds || resized {
                frames.removeAll()
            } else if t - last.seconds < 0.5 {
                gaps.append(t - last.seconds)
                if gaps.count > 8 { gaps.removeFirst() }
            }
        }
        frames.append(frame)
        if frames.count > 6 { frames.removeFirst() }
    }

    mutating func clear() {
        frames.removeAll()
        gaps.removeAll()
    }

    /// Typical time between frames (the median of the last few gaps); nil until three are known.
    var gap: Double? {
        guard gaps.count >= 3 else { return nil }
        let sorted = gaps.sorted()
        return sorted[sorted.count / 2]
    }

    /// Frames a second (from `gap`).
    var fps: Double? { gap.map { 1 / $0 } }

    /// The last frame at or just before `t` and the first one after it.
    func around(_ t: Double) -> (before: TimedFrame?, after: TimedFrame?) {
        let before = frames.last(where: { $0.seconds <= t + 0.0005 })
        let after = frames.first(where: { $0.seconds > t + 0.0005 })
        return (before, after)
    }
}

/// The interpolator's phase list as literals, in steps of 0.05 (its element type is a float either way).
enum FramePhase {
    static func step(_ phase: Double) -> Int {
        min(19, max(1, Int((phase * 20).rounded())))
    }

    static func list<T: ExpressibleByFloatLiteral>(_ step: Int) -> [T] {
        switch step {
        case 1: return [0.05]
        case 2: return [0.1]
        case 3: return [0.15]
        case 4: return [0.2]
        case 5: return [0.25]
        case 6: return [0.3]
        case 7: return [0.35]
        case 8: return [0.4]
        case 9: return [0.45]
        case 10: return [0.5]
        case 11: return [0.55]
        case 12: return [0.6]
        case 13: return [0.65]
        case 14: return [0.7]
        case 15: return [0.75]
        case 16: return [0.8]
        case 17: return [0.85]
        case 18: return [0.9]
        default: return [0.95]
        }
    }
}

/// Set by a processor's completion handler before its semaphore is signalled; read after the wait.
private final class FrameWaitResult: @unchecked Sendable {
    var failed = false
}

@available(iOS 26.0, *)
enum FrameWait {
    /// Runs one request and waits for it (at most `timeout` s, far more than a frame). False on an error or a
    /// time-out. Called on the pipeline's queue, never on the main thread.
    static func run(_ processor: VTFrameProcessor, _ parameters: any VTFrameProcessorParameters, timeout: Double = 0.25) -> Bool {
        let done = DispatchSemaphore(value: 0)
        let result = FrameWaitResult()
        processor.process(parameters: parameters) { _, error in
            result.failed = error != nil
            done.signal()
        }
        return done.wait(timeout: .now() + timeout) == .success && !result.failed
    }
}

/// Source frames laid out as a frame processor asks (its `sourcePixelBufferAttributes`: pixel format and padding). A
/// decoded frame that differs (HEVC pads odd widths less than the processors ask, and such a frame is refused or
/// worse) is copied into one laid out that way; a frame that already fits goes as it is. Used only on the pipeline's queue.
final class FrameConformer {
    private let wanted: [String: Any]
    private var pool: CVPixelBufferPool?
    private var poolWidth = 0
    private var poolHeight = 0
    private var transfer: VTPixelTransferSession?

    init(_ attributes: [String: Any]) {
        wanted = attributes
    }

    /// `buffer` itself when it fits, else a copy that does; nil when no copy could be made.
    func conform(_ buffer: CVPixelBuffer) -> CVPixelBuffer? {
        if fits(buffer) { return buffer }
        let w = CVPixelBufferGetWidth(buffer)
        let h = CVPixelBufferGetHeight(buffer)
        if pool == nil || poolWidth != w || poolHeight != h {
            var attrs = wanted
            attrs[kCVPixelBufferWidthKey as String] = w
            attrs[kCVPixelBufferHeightKey as String] = h
            if attrs[kCVPixelBufferPixelFormatTypeKey as String] == nil {
                attrs[kCVPixelBufferPixelFormatTypeKey as String] = CVPixelBufferGetPixelFormatType(buffer)
            }
            if attrs[kCVPixelBufferIOSurfacePropertiesKey as String] == nil { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [String: Any]() }
            pool = nil
            CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool)
            poolWidth = w
            poolHeight = h
        }
        if transfer == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) }
        var copy: CVPixelBuffer?
        if let pool { CVPixelBufferPoolCreatePixelBuffer(nil, pool, &copy) }
        guard let transfer, let copy, VTPixelTransferSessionTransferImage(transfer, from: buffer, to: copy) == noErr else { return nil }
        CVBufferPropagateAttachments(buffer, copy)
        return copy
    }

    private func fits(_ buffer: CVPixelBuffer) -> Bool {
        let format = CVPixelBufferGetPixelFormatType(buffer)
        let formatKey = kCVPixelBufferPixelFormatTypeKey as String
        if let one = wanted[formatKey] as? NSNumber, one.uint32Value != format { return false }
        if let list = wanted[formatKey] as? [NSNumber], !list.contains(where: { $0.uint32Value == format }) { return false }
        var left = 0, right = 0, top = 0, bottom = 0
        CVPixelBufferGetExtendedPixels(buffer, &left, &right, &top, &bottom)
        func want(_ key: CFString) -> Int { (wanted[key as String] as? NSNumber)?.intValue ?? 0 }
        return left == want(kCVPixelBufferExtendedPixelsLeftKey) && right == want(kCVPixelBufferExtendedPixelsRightKey)
            && top == want(kCVPixelBufferExtendedPixelsTopKey) && bottom == want(kCVPixelBufferExtendedPixelsBottomKey)
    }
}

/// The low-latency frame interpolator: one in-between frame per call. Used only on the pipeline's queue.
@available(iOS 26.0, *)
final class FrameInterpolator {
    enum Outcome {
        case frame(CVPixelBuffer, Double) // the in-between frame, milliseconds it took
        case unsupported(String) // this video can't be smoothed (the reason, for the log)
        case failed
    }

    /// The largest frames it takes: the processor's limit at 1x (maximumDimension / maximumPixelCount(forSpatialScaleFactor: 1),
    /// which only iOS 27 can query) measured 1920 on the long side and 1920x1080 pixels. A larger frame (a sharpened
    /// 720p one is 1440p) starts a session, but then every frame fails ("Processor is not initialized").
    static let maxSide = 1920
    static let maxPixels = 1920 * 1080

    private let processor = VTFrameProcessor()
    private var started = false
    private var width = 0
    private var height = 0
    /// The session's numberOfInterpolatedFrames: 1 offers only the midpoint (0.5); 2 offers quarter points, and the
    /// processor comes close to any phase between them (24/25 fps on 60 Hz, 30 fps on 120 Hz) at a little more latency.
    private var interpolatedFrames = 1
    private var pool: CVPixelBufferPool?
    private var conformer: FrameConformer?

    /// The frame at `phase` (0-1) of the way from `previous` to `next`, stamped `time`.
    func between(_ previous: TimedFrame, _ next: TimedFrame, phase: Double, at time: CMTime) -> Outcome {
        let w = CVPixelBufferGetWidth(next.buffer)
        let h = CVPixelBufferGetHeight(next.buffer)
        guard CVPixelBufferGetWidth(previous.buffer) == w, CVPixelBufferGetHeight(previous.buffer) == h else { return .failed }
        // One interpolated frame while only midpoints are asked for; two from the first other phase on (kept).
        let sameSize = started && w == width && h == height
        let frames = FramePhase.step(phase) == 10 && (!sameSize || interpolatedFrames == 1) ? 1 : 2
        if !sameSize || frames != interpolatedFrames, let problem = start(width: w, height: h, frames: frames) {
            return .unsupported(problem)
        }
        var out: CVPixelBuffer?
        if let pool { CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out) }
        guard let dst = out,
              let nextInput = conformer?.conform(next.buffer),
              let previousInput = conformer?.conform(previous.buffer),
              let source = VTFrameProcessorFrame(buffer: nextInput, presentationTimeStamp: next.time),
              let before = VTFrameProcessorFrame(buffer: previousInput, presentationTimeStamp: previous.time),
              let destination = VTFrameProcessorFrame(buffer: dst, presentationTimeStamp: time)
        else { return .failed }
        // Typed as an optional so it reads the same whether the initializer can fail or not.
        let parameters: VTLowLatencyFrameInterpolationParameters? = VTLowLatencyFrameInterpolationParameters(
            sourceFrame: source, previousFrame: before, interpolationPhase: FramePhase.list(FramePhase.step(phase)),
            destinationFrames: [destination]
        )
        guard let parameters else { return .failed }
        let began = CACurrentMediaTime()
        guard FrameWait.run(processor, parameters) else { return .failed }
        CVBufferPropagateAttachments(next.buffer, dst)
        return .frame(dst, (CACurrentMediaTime() - began) * 1000)
    }

    func end() {
        if started { processor.endSession() }
        started = false
        pool = nil
        conformer = nil
    }

    /// A session for frames of this size; the reason when there can't be one.
    private func start(width w: Int, height h: Int, frames: Int) -> String? {
        end()
        guard max(w, h) <= Self.maxSide, w * h <= Self.maxPixels else { return "\(w)x\(h) frames are too large to smooth live" }
        let made: VTLowLatencyFrameInterpolationConfiguration? = VTLowLatencyFrameInterpolationConfiguration(
            frameWidth: w, frameHeight: h, numberOfInterpolatedFrames: frames
        )
        guard let made else { return "the interpolator doesn't take \(w)x\(h) frames" }
        do {
            try processor.startSession(configuration: made)
        } catch {
            return "the interpolator didn't start for \(w)x\(h) (\(error.localizedDescription))"
        }
        var attrs: [String: Any] = made.destinationPixelBufferAttributes
        attrs[kCVPixelBufferWidthKey as String] = w
        attrs[kCVPixelBufferHeightKey as String] = h
        if attrs[kCVPixelBufferIOSurfacePropertiesKey as String] == nil { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [String: Any]() }
        var created: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &created)
        guard let created else {
            processor.endSession()
            return "no frame memory for \(w)x\(h)"
        }
        pool = created
        conformer = FrameConformer(made.sourcePixelBufferAttributes)
        started = true
        width = w
        height = h
        interpolatedFrames = frames
        return nil
    }
}

/// What one display tick asks for: its new frame (if any), the time to show, and what may run.
struct TickRequest: @unchecked Sendable {
    let fresh: [TimedFrame]
    let showAt: CMTime
    let sharpen: Bool
    let smooth: Bool
}

/// What the pipeline did for a tick.
struct TickResult: @unchecked Sendable {
    /// The picture to show now (nil: keep the one on screen).
    var frame: TimedFrame?
    var interpolated = false
    var interpolateMs: Double?
    var scale: ScaleNote?
    /// Smoothing wanted, but the frame after the tick wasn't there yet (frames aren't decoded ahead).
    var noNext = false
    var smoothProblem: String?
    var smoothFailed = false
    var fps: Double?
}

/// The overlay's work queue: sharpen, keep, pick, interpolate (see the header).
@available(iOS 26.0, *)
final class VideoPipeline: @unchecked Sendable {
    private let queue = DispatchQueue(label: "tachinovel.videooverlay", qos: .userInteractive)
    private let scaler = SuperResEngine()
    private let interpolator = FrameInterpolator()
    private var ring = FrameRing()
    private var lastShown = -1.0
    private var ended = false

    func run(_ request: TickRequest, done: @escaping @Sendable (TickResult) -> Void) {
        queue.async { [self] in
            done(step(request))
        }
    }

    /// The overlay stepped aside (slow network): the kept frames go, so nothing stale is shown or interpolated later.
    func reset() {
        queue.async { [self] in
            ring.clear()
            lastShown = -1
        }
    }

    /// Smoothing stopped for this video: its session goes (the ring and the scaler stay).
    func endSmoothing() {
        queue.async { [self] in interpolator.end() }
    }

    func end() {
        queue.async { [self] in
            ended = true
            scaler.end()
            interpolator.end()
            ring.clear()
        }
    }

    private func step(_ request: TickRequest) -> TickResult {
        var out = TickResult()
        guard !ended else { return out }
        for frame in request.fresh {
            ring.add(request.sharpen ? sharpened(frame, into: &out) : frame)
        }
        out.fps = ring.fps
        let t = request.showAt.seconds
        let (before, after) = ring.around(t)
        guard t.isFinite, let before else { return out }
        let gap = ring.gap ?? (1.0 / 30)
        // Far behind the tick (a seek forward, the app back from the background): wait for new frames.
        if t - before.seconds > max(gap * 3, 0.15) { return out }
        let onFrame = t - before.seconds < 0.002
        if request.smooth, !onFrame, let fps = out.fps, fps <= VideoSmooth.maxSourceFps {
            if abs(t - lastShown) < 0.0005 { return out } // paused on this tick's in-between picture
            if let after, after.seconds - before.seconds <= gap * 3 {
                let phase = (t - before.seconds) / (after.seconds - before.seconds)
                switch interpolator.between(before, after, phase: phase, at: request.showAt) {
                case let .frame(buffer, ms):
                    out.frame = TimedFrame(buffer: buffer, time: request.showAt)
                    out.interpolated = true
                    out.interpolateMs = ms
                    lastShown = t
                    return out
                case let .unsupported(why):
                    out.smoothProblem = why
                case .failed:
                    out.smoothFailed = true
                }
            } else {
                out.noNext = true
            }
        }
        // A real frame: the one at or before the tick, once.
        if abs(before.seconds - lastShown) < 0.0005 { return out }
        lastShown = before.seconds
        out.frame = before
        return out
    }

    /// The frame twice as large when the scaler takes it, else as it is; what happened goes into `result`.
    private func sharpened(_ frame: TimedFrame, into result: inout TickResult) -> TimedFrame {
        let made = scaler.upscale(frame.buffer, at: frame.time)
        result.scale = made.note
        guard let buffer = made.buffer else { return frame }
        return TimedFrame(buffer: buffer, time: frame.time)
    }
}
#endif
