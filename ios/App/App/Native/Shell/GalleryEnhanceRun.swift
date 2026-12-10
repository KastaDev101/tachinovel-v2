//
//  GalleryEnhanceRun.swift — one enhance run of GalleryEnhance.swift: reads the saved video, makes the in-between
//  frames, upscales every frame, resizes it to the target and writes HEVC into a hidden file next to the original;
//  swaps it in only after AVFoundation loads it as playable. Picture frames are handled on `videoQueue`, sound on
//  `audioQueue` (AVAssetWriter interleaves the two through requestMediaDataWhenReady); every ending runs on
//  `videoQueue`, once.
//

import AVFoundation
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

/// What a run works with (made by GalleryEnhancer.prepare).
struct EnhanceSetup: Sendable {
    let source: EnhanceSource
    let plan: EnhancePlan
    let scaler: EnhanceScalerPick?
    let inbetween: (any EnhanceInbetweener)?
    let imaging: EnhanceImaging
}

/// The even output timeline (60 or 120 frames a second) from the first frame's time.
struct EnhanceClock {
    /// Times this close count as the same frame.
    static let slack = 0.0005
    let start: CMTime
    let fps: Int32
    private(set) var index: Int64 = 0

    var time: CMTime { CMTimeAdd(start, CMTime(value: index, timescale: fps)) }

    mutating func step() {
        index += 1
    }
}

/// The writer's settings and the sound route of a run.
enum EnhanceWriting {
    static func videoSettings(plan: EnhancePlan, fps: Double) -> [String: Any] {
        let compression: [String: Any] = [
            AVVideoAverageBitRateKey: plan.bitRate(fps: fps),
            AVVideoExpectedSourceFrameRateKey: max(1, Int(fps.rounded())),
            AVVideoMaxKeyFrameIntervalDurationKey: 2,
            AVVideoProfileLevelKey: kVTProfileLevel_HEVC_Main_AutoLevel as String,
        ]
        let color: [String: Any] = [
            AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2,
            AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
            AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2,
        ]
        return [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: plan.outWidth,
            AVVideoHeightKey: plan.outHeight,
            AVVideoCompressionPropertiesKey: compression,
            AVVideoColorPropertiesKey: color,
        ]
    }

    /// The sound, copied as it is; re-encoded as AAC when the file type won't take its format. nil: no sound track.
    static func audio(source: EnhanceSource, reader: AVAssetReader, writer: AVAssetWriter) throws
        -> (output: AVAssetReaderTrackOutput, input: AVAssetWriterInput)? {
        guard let track = source.audio else { return nil }
        let copyOut = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        copyOut.alwaysCopiesSampleData = false
        let copyIn = AVAssetWriterInput(mediaType: .audio, outputSettings: nil, sourceFormatHint: source.audioFormat)
        copyIn.expectsMediaDataInRealTime = false
        if reader.canAdd(copyOut), writer.canAdd(copyIn) {
            reader.add(copyOut)
            writer.add(copyIn)
            return (copyOut, copyIn)
        }
        var channels = 2
        var rate = 44_100.0
        if let format = source.audioFormat, let basic = CMAudioFormatDescriptionGetStreamBasicDescription(format)?.pointee {
            channels = max(1, min(2, Int(basic.mChannelsPerFrame)))
            rate = basic.mSampleRate > 0 ? min(48_000, basic.mSampleRate) : rate
        }
        let pcmOut = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM])
        let aacIn = AVAssetWriterInput(mediaType: .audio, outputSettings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC,
            AVNumberOfChannelsKey: channels,
            AVSampleRateKey: rate,
            AVEncoderBitRateKey: 160_000,
        ])
        aacIn.expectsMediaDataInRealTime = false
        guard reader.canAdd(pcmOut), writer.canAdd(aacIn) else {
            throw EnhanceFailures.failed("This video's sound can't be kept", code: "UNSUPPORTED")
        }
        reader.add(pcmOut)
        writer.add(aacIn)
        return (pcmOut, aacIn)
    }
}

final class EnhanceRun: @unchecked Sendable {
    private enum Fill {
        case more, end, failed
    }

    private let job: EnhanceJob
    private let setup: EnhanceSetup
    private let videoQueue = DispatchQueue(label: "app.tachinovel.enhance.video", qos: .utility)
    private let audioQueue = DispatchQueue(label: "app.tachinovel.enhance.audio", qos: .utility)
    private let group = DispatchGroup()
    private let lock = NSLock()
    private var stopReason: GalleryDownloadFailure?
    private var completed = false
    private var reader: AVAssetReader?
    private var writer: AVAssetWriter?
    private var videoOut: AVAssetReaderTrackOutput?
    private var audioOut: AVAssetReaderTrackOutput?
    private var videoIn: AVAssetWriterInput?
    private var audioIn: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    // videoQueue only:
    private var videoEnded = false
    private var sourceEnded = false
    private var outbox: [EnhanceFrame] = []
    private var held: EnhanceFrame?
    private var clock: EnhanceClock?
    private var lastEmit: TimeInterval = 0
    /// The AI scaler in use (videoQueue): the offline one until the phone warms up, then the low-latency one.
    private var scaler: EnhanceScalerPick?
    // audioQueue only:
    private var audioEnded = false

    init(job: EnhanceJob, setup: EnhanceSetup) {
        self.job = job
        self.setup = setup
        scaler = setup.scaler
    }

    /// Frames a second of the result.
    private var outFps: Double {
        if setup.inbetween != nil { return Double(setup.plan.fps) }
        return setup.source.frameRate > 0 ? Double(setup.source.frameRate) : 30
    }

    /// How it was done, for the page (shown in the long-press sheet).
    private var method: String {
        var parts: [String] = []
        let plan = setup.plan
        if plan.factor > 0 {
            if let pick = scaler {
                parts.append(pick.scaler.method)
                if min(plan.width, plan.height) * pick.scaler.factor != min(plan.outWidth, plan.outHeight) { parts.append("lanczos") }
            } else {
                parts.append("lanczos")
            }
        }
        if plan.fps > 0 { parts.append(setup.inbetween != nil ? "\(plan.fps)fps" : "fps-kept") }
        return parts.isEmpty ? "reencode" : parts.joined(separator: "+")
    }

    func start() {
        videoQueue.async { [self] in
            do {
                try open()
            } catch let problem as GalleryDownloadFailure {
                return abort(problem)
            } catch {
                return abort(EnhanceFailures.failed("The video couldn't be opened (\(error.localizedDescription))"))
            }
            guard let videoIn = self.videoIn else { return abort(EnhanceFailures.failed("The video couldn't be opened")) }
            group.enter()
            videoIn.requestMediaDataWhenReady(on: videoQueue) { [self] in pumpVideo() }
            if let audioIn = self.audioIn {
                group.enter()
                audioIn.requestMediaDataWhenReady(on: audioQueue) { [self] in pumpAudio() }
            }
            group.notify(queue: videoQueue) { [self] in close() }
        }
    }

    /// Stops the run (from any thread): the picture loop sees it before its next frame; a run whose loop is idle is
    /// stopped a moment later from `videoQueue`.
    func cancel(_ reason: GalleryDownloadFailure) {
        lock.withLock {
            if stopReason == nil { stopReason = reason }
        }
        videoQueue.asyncAfter(deadline: .now() + 2) { [self] in abort(reason) }
    }

    // MARK: Setup (videoQueue)

    private func open() throws {
        try? FileManager.default.removeItem(at: job.temp)
        let source = setup.source
        let reader = try AVAssetReader(asset: source.asset)
        let videoOut = AVAssetReaderTrackOutput(track: source.video, outputSettings: EnhancePixels.decodeAttributes)
        videoOut.alwaysCopiesSampleData = false
        guard reader.canAdd(videoOut) else { throw EnhanceFailures.failed("This video's picture can't be decoded", code: "UNSUPPORTED") }
        reader.add(videoOut)
        let writer = try AVAssetWriter(outputURL: job.temp, fileType: GalleryEnhancer.fileType(of: job.request.name).type)
        let videoIn = AVAssetWriterInput(mediaType: .video, outputSettings: EnhanceWriting.videoSettings(plan: setup.plan, fps: outFps))
        videoIn.expectsMediaDataInRealTime = false
        videoIn.transform = source.transform
        var attrs = EnhancePixels.decodeAttributes
        attrs[kCVPixelBufferWidthKey as String] = setup.plan.outWidth
        attrs[kCVPixelBufferHeightKey as String] = setup.plan.outHeight
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: videoIn, sourcePixelBufferAttributes: attrs)
        guard writer.canAdd(videoIn) else { throw EnhanceFailures.failed("This size can't be encoded on this phone", code: "UNSUPPORTED") }
        writer.add(videoIn)
        if let sound = try EnhanceWriting.audio(source: source, reader: reader, writer: writer) {
            audioOut = sound.output
            audioIn = sound.input
        }
        guard reader.startReading() else {
            throw EnhanceFailures.failed("The video couldn't be read (\(reader.error?.localizedDescription ?? "unknown"))", code: "UNSUPPORTED")
        }
        guard writer.startWriting() else {
            reader.cancelReading()
            throw EnhanceFailures.failed("The new video couldn't be started (\(writer.error?.localizedDescription ?? "unknown"))")
        }
        writer.startSession(atSourceTime: .zero)
        self.reader = reader
        self.writer = writer
        self.videoOut = videoOut
        self.videoIn = videoIn
        self.adaptor = adaptor
    }

    // MARK: Picture (videoQueue)

    private var isStopped: Bool {
        lock.withLock { stopReason != nil || completed }
    }

    /// Why the run must stop now, if it must: cancelled, a hot phone, Low Power Mode or the app in the background.
    private func blocker() -> GalleryDownloadFailure? {
        if let reason = lock.withLock({ stopReason }) { return reason }
        let info = ProcessInfo.processInfo
        if info.thermalState == .serious || info.thermalState == .critical {
            return EnhanceFailures.failed("Paused: the phone is hot", code: "HOT")
        }
        if info.isLowPowerModeEnabled { return EnhanceFailures.failed("Paused: Low Power Mode is on", code: "LOW_POWER") }
        if GalleryEnhancer.shared.inBackground { return EnhanceFailures.failed("Paused: the app is in the background", code: "BACKGROUND") }
        return nil
    }

    private func pumpVideo() {
        guard let input = videoIn, !videoEnded else { return }
        while input.isReadyForMoreMediaData {
            if let reason = blocker() {
                endVideo()
                return abort(reason)
            }
            if outbox.isEmpty {
                switch refill() {
                case .more: continue
                case .end: return endVideo()
                case .failed:
                    endVideo()
                    return abort(EnhanceFailures.failed("A frame couldn't be made (\(scaler?.scaler.method ?? "resize"))"))
                }
            }
            let next = outbox.removeFirst()
            let began = ProcessInfo.processInfo.systemUptime
            let ok = autoreleasepool { render(next) }
            if ok { pace(ProcessInfo.processInfo.systemUptime - began) }
            if !ok {
                endVideo()
                let why = writer?.error?.localizedDescription ?? scaler?.scaler.method ?? "resize"
                return abort(EnhanceFailures.failed("A frame couldn't be enhanced (\(why))"))
            }
        }
    }

    /// A warm phone (thermal state fair): about 60% duty (a pause after each frame of about two thirds of its work
    /// time) and the low-latency 2x scaler instead of the much heavier offline one. Serious or worse stops the run
    /// (blocker), and the page's queue carries on once the phone has cooled down.
    private func pace(_ worked: TimeInterval) {
        guard ProcessInfo.processInfo.thermalState == .fair else { return }
        if let pick = scaler, pick.scaler.method.hasPrefix("ai"),
           let fast = EnhanceScalers.fastPick(width: setup.plan.width, height: setup.plan.height) {
            pick.scaler.end()
            scaler = fast
        }
        Thread.sleep(forTimeInterval: min(0.5, max(0, worked) * 0.67))
    }

    private func endVideo() {
        guard !videoEnded else { return }
        videoEnded = true
        videoIn?.markAsFinished()
        group.leave()
    }

    /// Reads the next source frame into the outbox (directly, or with the in-between frames before it).
    private func refill() -> Fill {
        if sourceEnded { return .end }
        guard let sample = videoOut?.copyNextSampleBuffer() else {
            sourceEnded = true
            if reader?.status == .failed { return .failed }
            flushTail()
            return outbox.isEmpty ? .end : .more
        }
        guard let pixels = CMSampleBufferGetImageBuffer(sample) else { return .more }
        let frame = EnhanceFrame(buffer: pixels, time: CMSampleBufferGetPresentationTimeStamp(sample))
        guard let maker = setup.inbetween else {
            outbox.append(frame)
            return .more
        }
        return place(frame, maker)
    }

    /// Frame-rate conversion: the output times between the held frame and this one get the held frame itself (a time
    /// that falls on it) or an in-between frame at its phase (all of an interval's phases in one request).
    private func place(_ incoming: EnhanceFrame, _ maker: any EnhanceInbetweener) -> Fill {
        guard let frame = converted(incoming, maker) else { return .failed }
        guard let first = held, var clock = self.clock else {
            clock = EnhanceClock(start: frame.time, fps: Int32(setup.plan.fps))
            held = frame
            return .more
        }
        let start = first.time.seconds
        let span = frame.time.seconds - start
        var phases: [Float] = []
        var times: [CMTime] = []
        while clock.time.seconds < frame.time.seconds - EnhanceClock.slack {
            let at = clock.time.seconds
            if abs(at - start) < EnhanceClock.slack || span <= 0 || span > 0.25 {
                outbox.append(EnhanceFrame(buffer: first.buffer, time: clock.time)) // on the frame, or a long gap: no flow
            } else {
                phases.append(Float(min(0.999, max(0.001, (at - start) / span))))
                times.append(clock.time)
            }
            clock.step()
        }
        self.clock = clock
        held = frame
        guard !phases.isEmpty else { return .more }
        guard let made = maker.between(first, frame, phases: phases, times: times), made.count == times.count else { return .failed }
        for (index, buffer) in made.enumerated() { outbox.append(EnhanceFrame(buffer: buffer, time: times[index])) }
        return .more
    }

    /// After the last source frame: it fills the grid up to the video's length (at most 2 s).
    private func flushTail() {
        guard let last = held, var clock = self.clock else { return }
        held = nil
        let length = setup.source.duration.seconds
        let stop = length.isFinite && length > last.time.seconds ? length : last.time.seconds + 1 / Double(max(1, setup.plan.fps))
        var count = 0
        while clock.time.seconds < stop - EnhanceClock.slack, count < 2 * max(1, setup.plan.fps) {
            outbox.append(EnhanceFrame(buffer: last.buffer, time: clock.time))
            clock.step()
            count += 1
        }
        self.clock = clock
    }

    /// The frame in a pixel format the converter takes (copied into its own buffer when needed).
    private func converted(_ frame: EnhanceFrame, _ maker: any EnhanceInbetweener) -> EnhanceFrame? {
        if maker.formats.contains(CVPixelBufferGetPixelFormatType(frame.buffer)) { return frame }
        guard let target = maker.makeSource(), setup.imaging.draw(frame.buffer, into: target, turn: 0) else { return nil }
        return EnhanceFrame(buffer: target, time: frame.time)
    }

    /// One output frame: upscaled (when a scaler runs), resized to the target, appended.
    private func render(_ frame: EnhanceFrame) -> Bool {
        var picture = frame.buffer
        var turnBack = false
        if let pick = scaler {
            guard let up = upscale(frame, pick) else { return false }
            picture = up
            turnBack = pick.turned
        }
        guard let adaptor = self.adaptor, let out = EnhancePixels.buffer(from: adaptor.pixelBufferPool),
              setup.imaging.draw(picture, into: out, turn: turnBack ? -1 : 0),
              adaptor.append(out, withPresentationTime: frame.time)
        else { return false }
        report(frame.time)
        return true
    }

    private func upscale(_ frame: EnhanceFrame, _ pick: EnhanceScalerPick) -> CVPixelBuffer? {
        var input = frame.buffer
        if pick.turned || !pick.scaler.formats.contains(CVPixelBufferGetPixelFormatType(input)) {
            guard let target = pick.scaler.makeSource(), setup.imaging.draw(input, into: target, turn: pick.turned ? 1 : 0) else { return nil }
            input = target
        }
        return pick.scaler.upscale(input, at: frame.time)
    }

    /// "galleryEnhanceProgress", at most 4 times a second.
    private func report(_ time: CMTime) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastEmit >= 0.25 else { return }
        lastEmit = now
        let total = setup.source.duration.seconds
        guard total.isFinite, total > 0 else { return }
        job.progress(min(0.99, max(0, time.seconds / total)))
    }

    // MARK: Sound (audioQueue)

    private func pumpAudio() {
        guard let input = audioIn, let output = audioOut, !audioEnded else { return }
        while input.isReadyForMoreMediaData {
            guard !isStopped, let sample = output.copyNextSampleBuffer(), input.append(sample) else {
                audioEnded = true
                input.markAsFinished()
                group.leave()
                return
            }
        }
    }

    // MARK: Endings (videoQueue)

    private func close() {
        if let reason = lock.withLock({ stopReason }) { return abort(reason) }
        guard reader?.status != .failed, let writer = self.writer, writer.status == .writing else {
            let why = writer?.error?.localizedDescription ?? reader?.error?.localizedDescription ?? "unknown"
            return abort(EnhanceFailures.failed("The new video couldn't be written (\(why))"))
        }
        let length = setup.source.duration
        if length.isValid, length.seconds > 0 { writer.endSession(atSourceTime: length) }
        writer.finishWriting { [self] in
            videoQueue.async { [self] in written() }
        }
    }

    private func written() {
        guard !isStopped else { return abort(lock.withLock { stopReason } ?? EnhanceFailures.cancelled) }
        guard writer?.status == .completed else {
            return abort(EnhanceFailures.failed("The new video couldn't be saved (\(writer?.error?.localizedDescription ?? "unknown"))"))
        }
        let temp = job.temp
        let expected = setup.source.duration.seconds
        Task { [self] in
            let ok = await EnhanceSource.playable(temp, duration: expected)
            videoQueue.async { [self] in
                if ok {
                    swapIn()
                } else {
                    abort(EnhanceFailures.failed("The enhanced video didn't play back, so the original was kept"))
                }
            }
        }
    }

    private func swapIn() {
        guard !isStopped else { return abort(lock.withLock { stopReason } ?? EnhanceFailures.cancelled) }
        let fm = FileManager.default
        do {
            _ = try fm.replaceItemAt(job.original, withItemAt: job.temp)
        } catch {
            return abort(EnhanceFailures.failed("The enhanced video couldn't replace the original (\(error.localizedDescription))", code: "SAVE_FAILED"))
        }
        try? fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: job.original.path)
        let bytes = ((try? fm.attributesOfItem(atPath: job.original.path))?[.size] as? NSNumber)?.int64Value ?? 0
        let plan = setup.plan
        finish(.success(EnhanceDone(bytes: bytes, width: plan.outWidth, height: plan.outHeight, fps: outFps, method: method)))
    }

    /// Stops reading and writing, deletes the new file (the original is untouched) and reports `reason`.
    private func abort(_ reason: GalleryDownloadFailure) {
        let first: Bool = lock.withLock {
            if stopReason == nil { stopReason = reason }
            return !completed
        }
        guard first else { return }
        // The sound loop sees the stop before its next sample; wait for it so nothing is appended after the cancel.
        audioQueue.sync {}
        reader?.cancelReading()
        if writer?.status == .writing { writer?.cancelWriting() }
        try? FileManager.default.removeItem(at: job.temp)
        finish(.failure(reason))
    }

    private func finish(_ result: Result<EnhanceDone, GalleryDownloadFailure>) {
        let first: Bool = lock.withLock {
            defer { completed = true }
            return !completed
        }
        guard first else { return }
        outbox = []
        held = nil
        scaler?.scaler.end()
        setup.inbetween?.end()
        job.completion(result)
    }
}
