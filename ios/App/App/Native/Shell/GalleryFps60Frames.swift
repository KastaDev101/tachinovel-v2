//
//  GalleryFps60Frames.swift — the frame stages of the offline 60 fps converter (GalleryFps60.swift):
//    - Fps60Fitter: a frame laid out as its consumer asks (pixel format, padding, size), copied with
//      VTPixelTransferSession only when it doesn't fit already;
//    - Fps60Interpolator: VideoToolbox frame-rate conversion (iOS 26, VTFrameRateConversion, quality first: this is
//      offline work, not live), all of an interval's in-between frames in one request, at the source size;
//    - Fps60Engine: whether this phone has the converter at all (none on the simulator or before iOS 26).
//

import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

/// A frame on its way through a run and its presentation time.
struct Fps60Frame: @unchecked Sendable {
    let buffer: CVPixelBuffer
    let time: CMTime
}

enum Fps60Pixels {
    /// The 4:2:0 video-range format frames are decoded to and encoded from.
    static var decodeAttributes: [String: Any] {
        [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ]
    }
}

/// Frames laid out as a consumer asks (its pixel buffer attributes: pixel format, padding) at one size: a frame that
/// already fits goes as it is, any other is copied (and scaled when its size differs) into a buffer of its own pool.
/// Used on one queue at a time.
final class Fps60Fitter {
    private let wanted: [String: Any]
    private let width: Int
    private let height: Int
    private var pool: CVPixelBufferPool?
    private var transfer: VTPixelTransferSession?

    private init(wanted: [String: Any], width: Int, height: Int, pool: CVPixelBufferPool) {
        self.wanted = wanted
        self.width = width
        self.height = height
        self.pool = pool
    }

    /// nil when no buffer pool can be made from `attributes` at this size.
    static func make(_ attributes: [String: Any], width: Int, height: Int) -> Fps60Fitter? {
        let formatKey = kCVPixelBufferPixelFormatTypeKey as String
        var attrs = attributes
        attrs[kCVPixelBufferWidthKey as String] = width
        attrs[kCVPixelBufferHeightKey as String] = height
        if let list = attrs[formatKey] as? [NSNumber], let first = list.first { attrs[formatKey] = first }
        if attrs[formatKey] == nil { attrs[formatKey] = NSNumber(value: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange) }
        if attrs[kCVPixelBufferIOSurfacePropertiesKey as String] == nil { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [String: Any]() }
        var made: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &made)
        guard let made else { return nil }
        return Fps60Fitter(wanted: attrs, width: width, height: height, pool: made)
    }

    /// An empty buffer of the wanted layout and size.
    func makeBuffer() -> CVPixelBuffer? {
        guard let pool else { return nil }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        return out
    }

    /// `buffer` itself when it fits, else a copy that does; nil when no copy could be made.
    func fit(_ buffer: CVPixelBuffer) -> CVPixelBuffer? {
        if fits(buffer) { return buffer }
        if transfer == nil { VTPixelTransferSessionCreate(allocator: nil, pixelTransferSessionOut: &transfer) }
        guard let transfer, let copy = makeBuffer(), VTPixelTransferSessionTransferImage(transfer, from: buffer, to: copy) == noErr else { return nil }
        CVBufferPropagateAttachments(buffer, copy)
        return copy
    }

    func end() {
        if let transfer { VTPixelTransferSessionInvalidate(transfer) }
        transfer = nil
        pool = nil
    }

    private func fits(_ buffer: CVPixelBuffer) -> Bool {
        guard CVPixelBufferGetWidth(buffer) == width, CVPixelBufferGetHeight(buffer) == height else { return false }
        let format = CVPixelBufferGetPixelFormatType(buffer)
        if let one = wanted[kCVPixelBufferPixelFormatTypeKey as String] as? NSNumber, one.uint32Value != format { return false }
        var left = 0, right = 0, top = 0, bottom = 0
        CVPixelBufferGetExtendedPixels(buffer, &left, &right, &top, &bottom)
        func want(_ key: CFString) -> Int { (wanted[key as String] as? NSNumber)?.intValue ?? 0 }
        return left == want(kCVPixelBufferExtendedPixelsLeftKey) && right == want(kCVPixelBufferExtendedPixelsRightKey)
            && top == want(kCVPixelBufferExtendedPixelsTopKey) && bottom == want(kCVPixelBufferExtendedPixelsBottomKey)
    }
}

/// Makes in-between frames at the source size. Used on one queue at a time.
protocol Fps60Inbetweener: AnyObject, Sendable {
    /// Frames between `first` and `next` at `phases` (0-1, one per destination), stamped with `times`; nil on a failure.
    func between(_ first: Fps60Frame, _ next: Fps60Frame, phases: [Float], times: [CMTime]) -> [CVPixelBuffer]?
    func end()
}

enum Fps60Engine {
    /// Whether this phone can convert at all; the reason when it can't.
    static func caps() -> (supported: Bool, why: String?) {
        #if targetEnvironment(simulator)
        return (false, "The simulator has no frame-rate converter")
        #else
        if #available(iOS 26.0, *) {
            if VTFrameRateConversionConfiguration.isSupported { return (true, nil) }
            return (false, "This iPhone has no frame-rate converter")
        }
        return (false, "Making videos 60 fps needs iOS 26 or later")
        #endif
    }

    /// The converter for frames of this size; nil when this phone or this size has none.
    static func inbetweener(width: Int, height: Int) -> (any Fps60Inbetweener)? {
        #if targetEnvironment(simulator)
        return nil
        #else
        guard #available(iOS 26.0, *) else { return nil }
        return Fps60Interpolator.make(width: width, height: height)
        #endif
    }
}

#if !targetEnvironment(simulator)
/// Set by a processor's completion handler before its semaphore is signalled; read after the wait.
private final class Fps60Outcome: @unchecked Sendable {
    var failed = false
}

@available(iOS 26.0, *)
enum Fps60Wait {
    /// Runs one processing request and waits for it (at most 30 s). False on an error or a time-out. Called on the
    /// run's own dispatch queue, never on the main thread.
    static func run(_ processor: VTFrameProcessor, _ parameters: any VTFrameProcessorParameters) -> Bool {
        let done = DispatchSemaphore(value: 0)
        let outcome = Fps60Outcome()
        processor.process(parameters: parameters) { _, error in
            outcome.failed = error != nil
            done.signal()
        }
        return done.wait(timeout: .now() + 30) == .success && !outcome.failed
    }
}

/// VTFrameRateConversion (iOS 26): in-between frames from optical flow at the source size, quality first.
@available(iOS 26.0, *)
final class Fps60Interpolator: Fps60Inbetweener, @unchecked Sendable {
    private let processor = VTFrameProcessor()
    private let input: Fps60Fitter
    private let output: Fps60Fitter
    private var started = false
    /// The last frame laid out for the processor (the next interval's first frame is this interval's next one).
    private var cached: Fps60Frame?
    private var cachedInput: CVPixelBuffer?
    /// The last request's next frame: the next request is `.sequential` only when it starts there. After a skipped
    /// interval (a real frame on every tick, a long gap) and for the first one it is `.random`, which clears the
    /// processor's own cache of earlier frames.
    private var reached: CMTime?

    private init(input: Fps60Fitter, output: Fps60Fitter) {
        self.input = input
        self.output = output
    }

    static func make(width: Int, height: Int) -> Fps60Interpolator? {
        guard VTFrameRateConversionConfiguration.isSupported else { return nil }
        // Typed as an optional so it reads the same whether the initializer can fail or not.
        let made: VTFrameRateConversionConfiguration? = VTFrameRateConversionConfiguration(
            frameWidth: width, frameHeight: height, usePrecomputedFlow: false, qualityPrioritization: .quality,
            revision: VTFrameRateConversionConfiguration.defaultRevision
        )
        guard let config = made,
              let input = Fps60Fitter.make(config.sourcePixelBufferAttributes, width: width, height: height),
              let output = Fps60Fitter.make(config.destinationPixelBufferAttributes, width: width, height: height)
        else { return nil }
        let interpolator = Fps60Interpolator(input: input, output: output)
        do {
            try interpolator.processor.startSession(configuration: config)
        } catch {
            return nil
        }
        interpolator.started = true
        return interpolator
    }

    func between(_ first: Fps60Frame, _ next: Fps60Frame, phases: [Float], times: [CMTime]) -> [CVPixelBuffer]? {
        guard started, !phases.isEmpty, phases.count == times.count,
              let firstInput = laidOut(first), let nextInput = laidOut(next),
              let source = VTFrameProcessorFrame(buffer: firstInput, presentationTimeStamp: first.time),
              let following = VTFrameProcessorFrame(buffer: nextInput, presentationTimeStamp: next.time)
        else { return nil }
        var outs: [CVPixelBuffer] = []
        var destinations: [VTFrameProcessorFrame] = []
        for time in times {
            guard let out = output.makeBuffer(), let frame = VTFrameProcessorFrame(buffer: out, presentationTimeStamp: time) else { return nil }
            outs.append(out)
            destinations.append(frame)
        }
        let follows = reached.map { CMTimeCompare($0, first.time) == 0 } ?? false
        reached = nil
        let parameters: VTFrameRateConversionParameters? = VTFrameRateConversionParameters(
            sourceFrame: source, nextFrame: following, opticalFlow: nil, interpolationPhase: phases,
            submissionMode: follows ? .sequential : .random, destinationFrames: destinations
        )
        guard let parameters, Fps60Wait.run(processor, parameters) else { return nil }
        reached = next.time
        for out in outs { CVBufferPropagateAttachments(first.buffer, out) }
        return outs
    }

    func end() {
        if started { processor.endSession() }
        started = false
        cached = nil
        cachedInput = nil
        input.end()
        output.end()
    }

    /// The frame laid out as the processor asks (the previous call's copy when it is the same frame).
    private func laidOut(_ frame: Fps60Frame) -> CVPixelBuffer? {
        if let cached, let cachedInput, cached.buffer === frame.buffer, CMTimeCompare(cached.time, frame.time) == 0 { return cachedInput }
        guard let fitted = input.fit(frame.buffer) else { return nil }
        cached = frame
        cachedInput = fitted
        return fitted
    }
}
#endif
