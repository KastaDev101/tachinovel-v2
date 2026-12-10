//
//  SuperRes.swift — sharpens low-resolution gallery videos (720p and below) in the native full-screen player
//  (GalleryVideo.swift), on iOS 26+, with VideoToolbox's low-latency super-resolution scaler (Apple's real-time
//  2x upscaler built for video calls: sharper edges, fewer compression blocks). The stock video keeps playing
//  underneath; upscaled frames are drawn over it. Anything that goes wrong — a size the scaler doesn't take,
//  frames that take too long, the phone getting hot, Low Power Mode, the app in the background — only hides
//  the overlay, so the stock video shows and playback never stops. Setting: ERO › Sharpen Low-Res Videos.
//

import AVFoundation
import AVKit
import CoreMedia
import CoreVideo
import Metal
import QuartzCore
import UIKit
import VideoToolbox

/// A running upscaler; `stop()` when the player closes.
@MainActor
protocol SuperResHandle: AnyObject {
    func stop()
}

enum SuperRes {
    /// True when this phone can run the upscaler (iOS 26+ and the scaler is supported on this chip).
    static var isAvailable: Bool {
        #if targetEnvironment(simulator)
        return false // the simulator SDK has no super-resolution scaler
        #else
        if #available(iOS 26.0, *) { return VTLowLatencySuperResolutionScalerConfiguration.isSupported }
        return false
        #endif
    }

    /// Videos taller (short side) than this already look sharp enough: left alone.
    static let maxShortSide = 720

    /// Starts upscaling `player`'s video inside `controller` (no-op when unavailable). Keep the returned object
    /// for as long as the player is up; call `stop()` when it closes.
    @MainActor
    static func attach(to controller: AVPlayerViewController, player: AVPlayer) -> (any SuperResHandle)? {
        #if targetEnvironment(simulator)
        return nil
        #else
        guard isAvailable, #available(iOS 26.0, *), let item = player.currentItem else { return nil }
        return SuperResOverlay(controller: controller, item: item)
        #endif
    }
}

#if !targetEnvironment(simulator)
/// A CVPixelBuffer handed between the main thread and the work queue (each buffer is used by one side at a time).
private struct PixelBox: @unchecked Sendable {
    let buffer: CVPixelBuffer
}

/// The view the upscaled frames are shown in: an AVSampleBufferDisplayLayer, aspect-fit like the player.
private final class FrameView: UIView {
    override static var layerClass: AnyClass { AVSampleBufferDisplayLayer.self }
    var displayLayer: AVSampleBufferDisplayLayer { layer as! AVSampleBufferDisplayLayer } // swiftlint:disable:this force_cast
}

@available(iOS 26.0, *)
private enum Outcome: Sendable {
    case frame(PixelBox, CMTime, Double) // upscaled buffer, its time, milliseconds it took
    case skip // too sharp already (left alone)
    case unsupported // the scaler can't take this size
    case failed
}

/// The scaler itself, on its own serial queue (session start can take longer than a frame).
@available(iOS 26.0, *)
private final class SuperResEngine: @unchecked Sendable {
    private let queue = DispatchQueue(label: "tachinovel.superres", qos: .userInteractive)
    private let processor = VTFrameProcessor()
    private let commands: MTLCommandQueue?
    private var config: VTLowLatencySuperResolutionScalerConfiguration?
    private var pool: CVPixelBufferPool?
    private var ended = false

    init() {
        commands = MTLCreateSystemDefaultDevice()?.makeCommandQueue()
    }

    func process(_ box: PixelBox, at time: CMTime, done: @escaping @Sendable (Outcome) -> Void) {
        queue.async { [self] in
            done(run(box.buffer, time))
        }
    }

    func end() {
        queue.async { [self] in
            if config != nil, !ended { processor.endSession() }
            ended = true
            config = nil
            pool = nil
        }
    }

    private func run(_ src: CVPixelBuffer, _ time: CMTime) -> Outcome {
        if ended { return .failed }
        let width = CVPixelBufferGetWidth(src)
        let height = CVPixelBufferGetHeight(src)
        if min(width, height) > SuperRes.maxShortSide { return .skip }
        if config?.frameWidth != width || config?.frameHeight != height {
            // First frame, or the stream switched to another size (HLS quality change): a new session.
            if config != nil { processor.endSession() }
            config = nil
            pool = nil
            guard VTLowLatencySuperResolutionScalerConfiguration.supportedScaleFactors(frameWidth: width, frameHeight: height).contains(2) else {
                return .unsupported
            }
            let next = VTLowLatencySuperResolutionScalerConfiguration(frameWidth: width, frameHeight: height, scaleFactor: 2)
            do {
                try processor.startSession(configuration: next)
            } catch {
                return .failed
            }
            let attrs: [String: Any] = next.destinationPixelBufferAttributes
            var made: CVPixelBufferPool?
            CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &made)
            guard let made else {
                processor.endSession()
                return .failed
            }
            config = next
            pool = made
        }
        guard let pool, let commands else { return .failed }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        guard let dst = out,
              let source = VTFrameProcessorFrame(buffer: src, presentationTimeStamp: time),
              let destination = VTFrameProcessorFrame(buffer: dst, presentationTimeStamp: time),
              let buffer = commands.makeCommandBuffer()
        else { return .failed }
        let started = CACurrentMediaTime()
        processor.process(with: buffer, parameters: VTLowLatencySuperResolutionScalerParameters(sourceFrame: source, destinationFrame: destination))
        buffer.commit()
        buffer.waitUntilCompleted()
        if buffer.status == .error { return .failed }
        // Same colour space and matrix as the source, so the overlay matches the stock video exactly.
        CVBufferPropagateAttachments(src, dst)
        return .frame(PixelBox(buffer: dst), time, (CACurrentMediaTime() - started) * 1000)
    }
}

/// Pulls each new frame from the player, upscales it and shows it over the stock video.
@available(iOS 26.0, *)
@MainActor
private final class SuperResOverlay: NSObject, SuperResHandle {
    private weak var item: AVPlayerItem?
    private let output: AVPlayerItemVideoOutput
    private let view = FrameView()
    private let engine = SuperResEngine()
    private var link: CADisplayLink?
    private var busy = false
    private var off = false // this video: the scaler can't help or keeps failing
    private var failures = 0
    private var recent: [Double] = []

    init(controller: AVPlayerViewController, item: AVPlayerItem) {
        self.item = item
        output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
            kCVPixelBufferMetalCompatibilityKey as String: true,
        ])
        super.init()
        item.add(output)
        view.isUserInteractionEnabled = false
        view.backgroundColor = .clear
        view.displayLayer.videoGravity = .resizeAspect
        view.isHidden = true
        if let host = controller.contentOverlayView {
            view.frame = host.bounds
            view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            host.addSubview(view)
        }
        let link = CADisplayLink(target: self, selector: #selector(tick(_:)))
        link.add(to: .main, forMode: .common)
        self.link = link
    }

    /// Stops upscaling (the player is closing).
    func stop() {
        link?.invalidate()
        link = nil
        engine.end()
        item?.remove(output)
        view.removeFromSuperview()
    }

    private var tooWarm: Bool {
        let info = ProcessInfo.processInfo
        return info.isLowPowerModeEnabled || info.thermalState == .serious || info.thermalState == .critical
    }

    @objc private func tick(_ link: CADisplayLink) {
        guard !off else { return }
        guard UIApplication.shared.applicationState == .active, !tooWarm else {
            view.isHidden = true // no GPU work in the background; heat or Low Power Mode: stock video
            return
        }
        guard !busy else { return } // still on the last frame: skip this one
        let time = output.itemTime(forHostTime: link.targetTimestamp)
        guard output.hasNewPixelBuffer(forItemTime: time),
              let frame = output.copyPixelBuffer(forItemTime: time, itemTimeForDisplay: nil)
        else { return }
        busy = true
        engine.process(PixelBox(buffer: frame), at: time) { [weak self] outcome in
            DispatchQueue.main.async {
                MainActor.assumeIsolated { self?.finish(outcome) }
            }
        }
    }

    private func finish(_ outcome: Outcome) {
        busy = false
        guard link != nil else { return }
        switch outcome {
        case let .frame(box, time, ms):
            show(box.buffer, at: time)
            // Watchdog: if frames take longer than about a 30 fps frame on average, the stock video plays instead.
            recent.append(ms)
            if recent.count > 30 { recent.removeFirst() }
            if recent.count == 30, recent.reduce(0, +) / 30 > 30 { giveUp() }
        case .skip, .unsupported:
            giveUp()
        case .failed:
            failures += 1
            if failures >= 3 { giveUp() }
        }
    }

    private func giveUp() {
        off = true
        view.isHidden = true
        link?.invalidate()
        link = nil
        engine.end()
    }

    private func show(_ pixels: CVPixelBuffer, at time: CMTime) {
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
#endif
