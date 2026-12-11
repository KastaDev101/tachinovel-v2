//
//  SuperRes.swift — live picture help in the native players, on iOS 26+, with VideoToolbox's low-latency frame
//  processors. Nothing is re-encoded or saved; it all happens while a video plays:
//    - Sharpen (ERO › Sharpen Low-Res Videos; the page's setting): 720p-and-below videos through the low-latency
//      super-resolution scaler (Apple's real-time 2x upscaler built for video calls: sharper edges, fewer
//      compression blocks). The gallery player and the swipe feed's full screen (GalleryVideo.swift);
//    - Smooth Motion (60 fps) (ERO › Smooth Motion and the anime player's Picture menu; VideoSmooth, stored here,
//      default on): 31 fps-and-below videos get in-between frames from the low-latency frame interpolator, so they
//      play at 60 (FrameSmoother.swift; after the scaler when both run). The gallery player, the swipe feed's full
//      screen and the anime player.
//  The stock video keeps playing underneath; the processed frames are drawn over it (VideoOverlay.swift). Anything
//  that goes wrong — a size a processor doesn't take, frames that take too long or get dropped, the phone getting
//  hot, Low Power Mode, the app in the background — only drops that help or hides the overlay, so the stock video
//  shows and playback never stops. Each video logs once whether smoothing runs or why it doesn't (category "video").
//

import AVFoundation
import AVKit
import CoreMedia
import CoreVideo
import os
import QuartzCore
import UIKit
import VideoToolbox

/// A running overlay; `stop()` when the player closes.
@MainActor
protocol SuperResHandle: AnyObject {
    func stop()
    /// The player switched between fill and fit (VideoFit): the overlay takes the same picture at once.
    func followGravity()
}

/// Where a native player draws its picture, so the overlay lies exactly over it.
@MainActor
protocol VideoOverlayHost: AnyObject {
    /// The view the overlay goes in: above the stock picture, below the controls.
    var overlayContainer: UIView? { get }
    /// Where the stock picture is drawn, in `overlayContainer`'s coordinates (larger than it when filling); empty
    /// while the player doesn't know yet.
    var pictureFrame: CGRect { get }
    var pictureGravity: AVLayerVideoGravity { get }
    /// False while the picture is somewhere else (picture in picture): the overlay hides meanwhile.
    var pictureOnScreen: Bool { get }
}

extension VideoOverlayHost {
    var pictureOnScreen: Bool { true }
}

extension AVPlayerViewController: VideoOverlayHost {
    var overlayContainer: UIView? { contentOverlayView }

    var pictureFrame: CGRect {
        guard let host = contentOverlayView else { return .zero }
        return host.convert(videoBounds, from: view)
    }

    var pictureGravity: AVLayerVideoGravity { videoGravity }
}

/// Smooth Motion (60 fps): the setting (stored natively, shared by Settings › ERO through TachiNative.setSmoothMotion
/// and the anime player's Picture menu; on by default) and whether this phone can do it.
enum VideoSmooth {
    private static let key = "tachinovel.smoothMotion"

    static var isOn: Bool {
        get { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    /// Videos at or below this frame rate get in-between frames (24, 25, 30 → 48-60); faster ones are left alone.
    static let maxSourceFps = 31.0

    /// True when this phone has the low-latency frame interpolator (iOS 26+ on a supported chip).
    static var isAvailable: Bool {
        #if targetEnvironment(simulator)
        return false // the simulator SDK has no frame interpolator
        #else
        if #available(iOS 26.0, *) { return VTLowLatencyFrameInterpolationConfiguration.isSupported }
        return false
        #endif
    }
}

/// The one log line per video about smoothing (and the overlay's other decisions).
enum VideoOverlayLog {
    private static let log = Logger(subsystem: "app.tachinovel", category: "video")

    static func note(_ line: String) {
        log.notice("video: \(line, privacy: .public)")
    }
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

    /// Starts the overlay on `player`'s current item inside `host`: `sharpen` (the page's setting) and `smooth`
    /// (VideoSmooth.isOn), each only where this phone can do it. nil when neither runs. Keep the returned object for
    /// as long as the item plays; call `stop()` when the player closes or the item changes.
    @MainActor
    static func attach(to host: any VideoOverlayHost, player: AVPlayer, sharpen: Bool, smooth: Bool) -> (any SuperResHandle)? {
        let canSmooth = smooth && VideoSmooth.isAvailable
        if !smooth {
            VideoOverlayLog.note("smoothing skipped: Smooth Motion is off")
        } else if !canSmooth {
            VideoOverlayLog.note("smoothing skipped: this phone has no live frame interpolator (iOS 26 and a supported chip)")
        }
        #if targetEnvironment(simulator)
        return nil
        #else
        let canSharpen = sharpen && isAvailable
        guard canSharpen || canSmooth, #available(iOS 26.0, *), let item = player.currentItem else { return nil }
        return VideoOverlay(host: host, item: item, player: player, sharpen: canSharpen, smooth: canSmooth)
        #endif
    }
}

#if !targetEnvironment(simulator)
/// What the scaler did with one frame.
enum ScaleNote: Sendable {
    case done(Double) // milliseconds it took
    case skip // too sharp already (left alone)
    case unsupported // the scaler can't take this size
    case failed
}

/// The 2x scaler. Used only on the pipeline's queue (VideoPipeline, FrameSmoother.swift).
@available(iOS 26.0, *)
final class SuperResEngine {
    private let processor = VTFrameProcessor()
    private var config: VTLowLatencySuperResolutionScalerConfiguration?
    private var pool: CVPixelBufferPool?
    private var conformer: FrameConformer?
    private var ended = false

    func end() {
        if config != nil, !ended { processor.endSession() }
        ended = true
        config = nil
        pool = nil
        conformer = nil
    }

    /// The frame twice as large, or why not (`buffer` is nil unless the note is `.done`).
    func upscale(_ src: CVPixelBuffer, at time: CMTime) -> (buffer: CVPixelBuffer?, note: ScaleNote) {
        if ended { return (nil, .failed) }
        let width = CVPixelBufferGetWidth(src)
        let height = CVPixelBufferGetHeight(src)
        if min(width, height) > SuperRes.maxShortSide { return (nil, .skip) }
        if config?.frameWidth != width || config?.frameHeight != height {
            // First frame, or the stream switched to another size (HLS quality change): a new session.
            if let problem = start(width: width, height: height) { return (nil, problem) }
        }
        guard let pool else { return (nil, .failed) }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pool, &out)
        guard let dst = out,
              let input = conformer?.conform(src),
              let source = VTFrameProcessorFrame(buffer: input, presentationTimeStamp: time),
              let destination = VTFrameProcessorFrame(buffer: dst, presentationTimeStamp: time)
        else { return (nil, .failed) }
        let started = CACurrentMediaTime()
        // The parameters-only call (as in Apple's WWDC25 code), so a processing error comes back instead of a blank frame.
        guard FrameWait.run(processor, VTLowLatencySuperResolutionScalerParameters(sourceFrame: source, destinationFrame: destination)) else {
            return (nil, .failed)
        }
        // Same colour space and matrix as the source, so the overlay matches the stock video exactly.
        CVBufferPropagateAttachments(src, dst)
        return (dst, .done((CACurrentMediaTime() - started) * 1000))
    }

    /// A session for this size; the problem when there can't be one.
    private func start(width: Int, height: Int) -> ScaleNote? {
        if config != nil { processor.endSession() }
        config = nil
        pool = nil
        conformer = nil
        guard VTLowLatencySuperResolutionScalerConfiguration.supportedScaleFactors(frameWidth: width, frameHeight: height).contains(2) else {
            return .unsupported
        }
        let next = VTLowLatencySuperResolutionScalerConfiguration(frameWidth: width, frameHeight: height, scaleFactor: 2)
        do {
            try processor.startSession(configuration: next)
        } catch {
            return .failed
        }
        var attrs: [String: Any] = next.destinationPixelBufferAttributes
        attrs[kCVPixelBufferWidthKey as String] = width * 2
        attrs[kCVPixelBufferHeightKey as String] = height * 2
        if attrs[kCVPixelBufferIOSurfacePropertiesKey as String] == nil { attrs[kCVPixelBufferIOSurfacePropertiesKey as String] = [String: Any]() }
        var made: CVPixelBufferPool?
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &made)
        guard let made else {
            processor.endSession()
            return .failed
        }
        config = next
        pool = made
        conformer = FrameConformer(next.sourcePixelBufferAttributes)
        return nil
    }
}
#endif
