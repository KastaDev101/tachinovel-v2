//
//  GalleryEnhanceScalers.swift — the frame stages of GalleryEnhance.swift:
//    - EnhancePlan: the size and frame rate a saved video is brought to (4K: short side 2160, 1440p: 1440; long side
//      capped at 3840 / 2560). Upscaled only when it visibly helps: a short side below 1000 (1080p and up stay as they
//      are on an iPhone). The AI pass is 4x only when the scale needed is 3.5 or more (360p → 1440p), else 2x AI plus
//      Lanczos for the rest. In-between frames: at the 60 setting only for sources of 31 fps or less; at 120 for
//      anything below about 110. Same rules as needsEnhance / enhancePlan in src/ui/media/enhance-queue.ts;
//    - the AI super-resolution scalers (iOS 26 VideoToolbox VTFrameProcessor): the offline, higher-quality
//      VTSuperResolutionScaler (video model, 4x or 2x, ML model fetched by the system the first time), else the
//      low-latency 2x scaler. Their frame size limits (offline on iOS: 1440 x 1080 at most) mean a portrait video is
//      turned on its side for the scaler and turned back afterwards;
//    - EnhanceImaging: Core Image on the GPU (quarter turns, format changes, Lanczos to the final size).
//  The simulator SDK has no VTFrameProcessor scalers: there the pipeline is Lanczos only.
//

import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import CoreMedia
import CoreVideo
import ImageIO
import Metal
import VideoToolbox

/// The size an enhanced video ends at (the page's enhanceTarget).
enum EnhanceTarget: String, Sendable {
    case uhd = "4k"
    case qhd = "1440p"

    /// Short side of the result.
    var shortSide: Int { self == .uhd ? 2160 : 1440 }
    /// The long side never gets longer than this (very wide or tall videos end a little below the short side).
    var longSide: Int { self == .uhd ? 3840 : 2560 }
}

/// What one enhance run does to a video. nil from init: nothing to gain (at or above the target size and frame rate).
struct EnhancePlan: Sendable {
    /// Encoded size of the source.
    let width: Int
    let height: Int
    /// Encoded size of the result (even numbers, same shape).
    let outWidth: Int
    let outHeight: Int
    /// AI scale factor wanted: 4 for a short side of 540 or less, else 2; 0 = no upscale (frame rate only).
    let factor: Int
    /// Frames a second of the result when in-between frames are made; 0 = the source's own frame rate.
    let fps: Int

    /// Below this short side an upscale is worth its cost on an iPhone screen (1080p and up are left as they are).
    static let upscaleBelow = 1000
    /// The 4x AI pass only from this scale up; below it 2x AI plus Lanczos (4x is far heavier).
    static let fourXFrom = 3.5

    init?(width: Int, height: Int, sourceFps: Double, target: EnhanceTarget, fps: Int) {
        let short = min(width, height)
        let long = max(width, height)
        guard short > 0 else { return nil }
        var scale = Double(target.shortSide) / Double(short)
        if Double(long) * scale > Double(target.longSide) { scale = Double(target.longSide) / Double(long) }
        let upscale = short < Self.upscaleBelow && scale > 1.01
        // 24/25/30 → 60 at the 60 setting (50-60 stay); with 120 picked, anything below about 110 → 120.
        let smooth = sourceFps > 1 && (fps >= 120 ? sourceFps < 110 : sourceFps <= 31)
        guard upscale || smooth else { return nil }
        self.width = width
        self.height = height
        outWidth = Self.even(Double(width) * (upscale ? scale : 1))
        outHeight = Self.even(Double(height) * (upscale ? scale : 1))
        factor = upscale ? (scale >= Self.fourXFrom ? 4 : 2) : 0
        self.fps = smooth ? fps : 0
    }

    /// Same size, same frame rate: only re-encoded to HEVC (a convert job for a format the iPhone plays badly).
    init(reencode width: Int, height: Int) {
        self.width = width
        self.height = height
        outWidth = Self.even(Double(width))
        outHeight = Self.even(Double(height))
        factor = 0
        fps = 0
    }

    static func even(_ value: Double) -> Int {
        max(2, Int((value / 2).rounded()) * 2)
    }

    /// HEVC average bit rate: about 18 Mbit/s at 2160p and 10 at 1440p for 30 frames a second, x1.4 at 60, x1.8 at 120.
    func bitRate(fps: Double) -> Int {
        let short = min(outWidth, outHeight)
        let base = short >= 2000 ? 18_000_000 : short >= 1300 ? 10_000_000 : short >= 1000 ? 6_000_000 : 4_000_000
        if fps > 90 { return base / 10 * 18 }
        if fps > 40 { return base / 10 * 14 }
        return base
    }
}

/// A frame on its way through the pipeline and its presentation time.
struct EnhanceFrame: @unchecked Sendable {
    let buffer: CVPixelBuffer
    let time: CMTime
}

/// A processor's source and destination buffer pools.
struct EnhancePools: @unchecked Sendable {
    let source: CVPixelBufferPool
    let destination: CVPixelBufferPool
}

enum EnhancePixels {
    /// A pool from a processor's attribute dictionary, at this size (IOSurface-backed so Metal and Core Image can use it).
    static func pool(_ attributes: [String: Any], width: Int, height: Int) -> CVPixelBufferPool? {
        var attrs = attributes
        attrs[kCVPixelBufferWidthKey as String] = width
        attrs[kCVPixelBufferHeightKey as String] = height
        if attrs[kCVPixelBufferIOSurfacePropertiesKey as String] == nil { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [String: Any]() }
        var made: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &made)
        return made
    }

    static func buffer(from pool: CVPixelBufferPool?) -> CVPixelBuffer? {
        guard let pool else { return nil }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        return out
    }

    /// The 4:2:0 video-range format frames are decoded to and encoded from.
    static var decodeAttributes: [String: Any] {
        [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ]
    }
}

/// One AI upscaling session: frames of one size in, `factor` times larger out. Used on one queue at a time.
protocol EnhanceScaler: AnyObject, Sendable {
    /// How it was done, for the result ("ai4x", "ai2x", "fast2x").
    var method: String { get }
    var factor: Int { get }
    /// Source pixel formats it takes as they are (anything else is converted first).
    var formats: [OSType] { get }
    /// An empty source buffer (for a converted or turned frame).
    func makeSource() -> CVPixelBuffer?
    func upscale(_ source: CVPixelBuffer, at time: CMTime) -> CVPixelBuffer?
    func end()
}

/// Makes in-between frames (frame-rate conversion) at the source size. Used on one queue at a time.
protocol EnhanceInbetweener: AnyObject, Sendable {
    var formats: [OSType] { get }
    func makeSource() -> CVPixelBuffer?
    /// Frames between `first` and `next` at `phases` (0-1, one per destination), stamped with `times`.
    func between(_ first: EnhanceFrame, _ next: EnhanceFrame, phases: [Float], times: [CMTime]) -> [CVPixelBuffer]?
    func end()
}

/// The scaler picked for a video; `turned`: it runs on frames turned a quarter (a portrait video, for the size limits).
struct EnhanceScalerPick: Sendable {
    let scaler: any EnhanceScaler
    let turned: Bool
}

enum EnhanceScalers {
    /// True when this phone has an AI scaler at all (iOS 26+, a supported chip).
    static var aiAvailable: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        if #available(iOS 26.0, *) {
            return VTSuperResolutionScalerConfiguration.isSupported || VTLowLatencySuperResolutionScalerConfiguration.isSupported
        }
        return false
        #endif
    }

    /// The best scaler for frames of this size: the offline AI scaler (as is, else turned), then the low-latency one.
    /// nil: Lanczos only (an older phone, the simulator, or a size neither scaler takes).
    /// `preferFast`: a warm phone; the low-latency scaler only (much lighter).
    static func pick(width: Int, height: Int, factor: Int, preferFast: Bool = false) async -> EnhanceScalerPick? {
        #if targetEnvironment(simulator)
        return nil
        #else
        guard #available(iOS 26.0, *) else { return nil }
        let turns = height > width ? [false, true] : [false]
        if preferFast { return fastPick(width: width, height: height) }
        for turned in turns {
            let w = turned ? height : width
            let h = turned ? width : height
            if let ai = await OfflineEnhanceScaler.make(width: w, height: h, factor: factor) { return EnhanceScalerPick(scaler: ai, turned: turned) }
        }
        return fastPick(width: width, height: height)
        #endif
    }

    /// The low-latency 2x scaler for frames of this size (as is, else turned); nil where it can't take them. Also the
    /// run's switch when the phone warms up mid-video (GalleryEnhanceRun.swift).
    static func fastPick(width: Int, height: Int) -> EnhanceScalerPick? {
        #if targetEnvironment(simulator)
        return nil
        #else
        guard #available(iOS 26.0, *) else { return nil }
        for turned in height > width ? [false, true] : [false] {
            let w = turned ? height : width
            let h = turned ? width : height
            if let fast = FastEnhanceScaler.make(width: w, height: h) { return EnhanceScalerPick(scaler: fast, turned: turned) }
        }
        return nil
        #endif
    }

    /// Frame-rate conversion at the source size; nil when this phone or size has none (the source frame rate is kept).
    static func inbetweener(width: Int, height: Int) -> (any EnhanceInbetweener)? {
        #if targetEnvironment(simulator)
        return nil
        #else
        guard #available(iOS 26.0, *) else { return nil }
        return EnhanceInterpolator.make(width: width, height: height)
        #endif
    }
}

/// Core Image on the GPU: quarter turns, pixel format changes and Lanczos resizing into a destination buffer.
final class EnhanceImaging: @unchecked Sendable {
    private let context: CIContext
    private let colorSpace = CGColorSpace(name: CGColorSpace.itur_709)

    init?() {
        guard let device = MTLCreateSystemDefaultDevice() else { return nil }
        context = CIContext(mtlDevice: device, options: [.cacheIntermediates: false])
    }

    /// Draws `source` into `target`, turned a quarter (turn 1 = clockwise, -1 = back, 0 = none) and resized to fill it
    /// with Lanczos (edges clamped so the border doesn't darken). Colour tags are copied from the source.
    func draw(_ source: CVPixelBuffer, into target: CVPixelBuffer, turn: Int) -> Bool {
        var image = CIImage(cvPixelBuffer: source)
        if turn != 0 {
            image = image.oriented(turn > 0 ? .right : .left)
            image = image.transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
        }
        let width = CVPixelBufferGetWidth(target)
        let height = CVPixelBufferGetHeight(target)
        guard image.extent.width > 0, image.extent.height > 0 else { return false }
        let sx = Double(width) / Double(image.extent.width)
        let sy = Double(height) / Double(image.extent.height)
        if abs(sx - 1) > 0.0001 || abs(sy - 1) > 0.0001 {
            let lanczos = CIFilter.lanczosScaleTransform()
            lanczos.inputImage = image.clampedToExtent()
            lanczos.scale = Float(sy)
            lanczos.aspectRatio = Float(sx / sy)
            guard let scaled = lanczos.outputImage else { return false }
            image = scaled
        }
        let bounds = CGRect(x: 0, y: 0, width: width, height: height)
        CVBufferPropagateAttachments(source, target)
        context.render(image.cropped(to: bounds), to: target, bounds: bounds, colorSpace: colorSpace)
        return true
    }
}

#if !targetEnvironment(simulator)
/// Set by a processor's completion handler before its semaphore is signalled; read after the wait.
private final class EnhanceOutcome: @unchecked Sendable {
    var failed = false
}

@available(iOS 26.0, *)
enum EnhanceWait {
    /// Runs one processing request and waits for it (at most 30 s). False on an error or a time-out. Called on the
    /// pipeline's own dispatch queue, never on the main thread.
    static func run(_ processor: VTFrameProcessor, _ parameters: any VTFrameProcessorParameters) -> Bool {
        let done = DispatchSemaphore(value: 0)
        let outcome = EnhanceOutcome()
        processor.process(parameters: parameters) { _, error in
            outcome.failed = error != nil
            done.signal()
        }
        return done.wait(timeout: .now() + 30) == .success && !outcome.failed
    }
}

/// The offline VTSuperResolutionScaler (video model, uses the previous frame and output for steady detail).
@available(iOS 26.0, *)
final class OfflineEnhanceScaler: EnhanceScaler, @unchecked Sendable {
    let factor: Int
    let formats: [OSType]
    var method: String { "ai\(factor)x" }
    private let processor = VTFrameProcessor()
    private var pools: EnhancePools?
    private var previousSource: VTFrameProcessorFrame?
    private var previousOutput: VTFrameProcessorFrame?

    private init(config: VTSuperResolutionScalerConfiguration, pools: EnhancePools) throws {
        factor = config.scaleFactor
        formats = config.supportedPixelFormats
        self.pools = pools
        try processor.startSession(configuration: config)
    }

    /// nil when the phone has no offline scaler, the size is out of its range, or its ML model can't be fetched.
    static func make(width: Int, height: Int, factor wanted: Int) async -> OfflineEnhanceScaler? {
        guard VTSuperResolutionScalerConfiguration.isSupported else { return nil }
        let factors = VTSuperResolutionScalerConfiguration.supportedScaleFactors
        let factor = factors.contains(wanted) ? wanted : factors.contains(2) ? 2 : 0
        guard factor > 1,
              let config = VTSuperResolutionScalerConfiguration(
                  frameWidth: width, frameHeight: height, scaleFactor: factor, inputType: .video, usePrecomputedFlow: false,
                  qualityPrioritization: .normal, revision: VTSuperResolutionScalerConfiguration.defaultRevision
              ),
              await modelReady(config),
              let source = EnhancePixels.pool(config.sourcePixelBufferAttributes, width: width, height: height),
              let destination = EnhancePixels.pool(config.destinationPixelBufferAttributes, width: width * factor, height: height * factor)
        else { return nil }
        return try? OfflineEnhanceScaler(config: config, pools: EnhancePools(source: source, destination: destination))
    }

    /// The scaler's ML model: present, or fetched now by the system (once per phone; up to 10 minutes).
    private static func modelReady(_ config: VTSuperResolutionScalerConfiguration) async -> Bool {
        if config.configurationModelStatus == .ready { return true }
        if config.configurationModelStatus == .downloadRequired {
            do {
                try await config.downloadConfigurationModel()
            } catch {
                return false
            }
        }
        for _ in 0 ..< 1200 {
            if config.configurationModelStatus == .ready { return true }
            if config.configurationModelStatus == .downloadRequired { return false }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        return false
    }

    func makeSource() -> CVPixelBuffer? {
        EnhancePixels.buffer(from: pools?.source)
    }

    func upscale(_ source: CVPixelBuffer, at time: CMTime) -> CVPixelBuffer? {
        guard let out = EnhancePixels.buffer(from: pools?.destination),
              let current = VTFrameProcessorFrame(buffer: source, presentationTimeStamp: time),
              let destination = VTFrameProcessorFrame(buffer: out, presentationTimeStamp: time),
              let parameters = VTSuperResolutionScalerParameters(
                  sourceFrame: current, previousFrame: previousSource, previousOutputFrame: previousOutput, opticalFlow: nil,
                  submissionMode: .sequential, destinationFrame: destination
              ),
              EnhanceWait.run(processor, parameters)
        else { return nil }
        CVBufferPropagateAttachments(source, out)
        previousSource = current
        previousOutput = destination
        return out
    }

    func end() {
        guard pools != nil else { return }
        processor.endSession()
        pools = nil
        previousSource = nil
        previousOutput = nil
    }
}

/// The low-latency 2x scaler (the one the full-screen player uses, SuperRes.swift): the fallback when the offline
/// scaler can't take the size or isn't on this phone.
@available(iOS 26.0, *)
final class FastEnhanceScaler: EnhanceScaler, @unchecked Sendable {
    let factor = 2
    let formats: [OSType]
    var method: String { "fast2x" }
    private let processor = VTFrameProcessor()
    private let commands: MTLCommandQueue
    private var pools: EnhancePools?

    private init(config: VTLowLatencySuperResolutionScalerConfiguration, commands: MTLCommandQueue, pools: EnhancePools) throws {
        formats = config.supportedPixelFormats
        self.commands = commands
        self.pools = pools
        try processor.startSession(configuration: config)
    }

    static func make(width: Int, height: Int) -> FastEnhanceScaler? {
        guard VTLowLatencySuperResolutionScalerConfiguration.isSupported,
              VTLowLatencySuperResolutionScalerConfiguration.supportedScaleFactors(frameWidth: width, frameHeight: height).contains(2),
              let commands = MTLCreateSystemDefaultDevice()?.makeCommandQueue()
        else { return nil }
        let config = VTLowLatencySuperResolutionScalerConfiguration(frameWidth: width, frameHeight: height, scaleFactor: 2)
        guard let source = EnhancePixels.pool(config.sourcePixelBufferAttributes, width: width, height: height),
              let destination = EnhancePixels.pool(config.destinationPixelBufferAttributes, width: width * 2, height: height * 2)
        else { return nil }
        return try? FastEnhanceScaler(config: config, commands: commands, pools: EnhancePools(source: source, destination: destination))
    }

    func makeSource() -> CVPixelBuffer? {
        EnhancePixels.buffer(from: pools?.source)
    }

    func upscale(_ source: CVPixelBuffer, at time: CMTime) -> CVPixelBuffer? {
        guard let out = EnhancePixels.buffer(from: pools?.destination),
              let current = VTFrameProcessorFrame(buffer: source, presentationTimeStamp: time),
              let destination = VTFrameProcessorFrame(buffer: out, presentationTimeStamp: time),
              let buffer = commands.makeCommandBuffer()
        else { return nil }
        processor.process(with: buffer, parameters: VTLowLatencySuperResolutionScalerParameters(sourceFrame: current, destinationFrame: destination))
        buffer.commit()
        buffer.waitUntilCompleted()
        if buffer.status == .error { return nil }
        CVBufferPropagateAttachments(source, out)
        return out
    }

    func end() {
        guard pools != nil else { return }
        processor.endSession()
        pools = nil
    }
}

/// VTFrameRateConversion (iOS 26): in-between frames from optical flow, at the source size (cheap: a 540p frame has a
/// sixteenth of the pixels of a 2160p one, and portrait 4K is over the converter's 4096 x 2160 limit on iOS).
@available(iOS 26.0, *)
final class EnhanceInterpolator: EnhanceInbetweener, @unchecked Sendable {
    let formats: [OSType]
    private let processor = VTFrameProcessor()
    private var pools: EnhancePools?

    private init(config: VTFrameRateConversionConfiguration, pools: EnhancePools) throws {
        formats = config.supportedPixelFormats
        self.pools = pools
        try processor.startSession(configuration: config)
    }

    static func make(width: Int, height: Int) -> EnhanceInterpolator? {
        guard VTFrameRateConversionConfiguration.isSupported,
              let config = VTFrameRateConversionConfiguration(
                  frameWidth: width, frameHeight: height, usePrecomputedFlow: false, qualityPrioritization: .normal,
                  revision: VTFrameRateConversionConfiguration.defaultRevision
              ),
              let source = EnhancePixels.pool(config.sourcePixelBufferAttributes, width: width, height: height),
              let destination = EnhancePixels.pool(config.destinationPixelBufferAttributes, width: width, height: height)
        else { return nil }
        return try? EnhanceInterpolator(config: config, pools: EnhancePools(source: source, destination: destination))
    }

    func makeSource() -> CVPixelBuffer? {
        EnhancePixels.buffer(from: pools?.source)
    }

    func between(_ first: EnhanceFrame, _ next: EnhanceFrame, phases: [Float], times: [CMTime]) -> [CVPixelBuffer]? {
        guard phases.count == times.count, !phases.isEmpty else { return nil }
        var outs: [CVPixelBuffer] = []
        var destinations: [VTFrameProcessorFrame] = []
        for time in times {
            guard let out = EnhancePixels.buffer(from: pools?.destination),
                  let frame = VTFrameProcessorFrame(buffer: out, presentationTimeStamp: time)
            else { return nil }
            outs.append(out)
            destinations.append(frame)
        }
        guard let source = VTFrameProcessorFrame(buffer: first.buffer, presentationTimeStamp: first.time),
              let following = VTFrameProcessorFrame(buffer: next.buffer, presentationTimeStamp: next.time),
              let parameters = VTFrameRateConversionParameters(
                  sourceFrame: source, nextFrame: following, opticalFlow: nil, interpolationPhase: phases,
                  submissionMode: .sequential, destinationFrames: destinations
              ),
              EnhanceWait.run(processor, parameters)
        else { return nil }
        for out in outs { CVBufferPropagateAttachments(first.buffer, out) }
        return outs
    }

    func end() {
        guard pools != nil else { return }
        processor.endSession()
        pools = nil
    }
}
#endif
