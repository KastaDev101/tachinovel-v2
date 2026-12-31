//
//  GalleryFps60Run.swift — one run of the offline 60 fps converter (GalleryFps60.swift): reads the saved video,
//  makes the in-between frames on the even 60 fps grid (GalleryFps60Clock.swift), writes HEVC at the same size into
//  a hidden ".<name>.convert.fps60.*" file next to the original (sound copied as it is, or AAC when the container
//  won't take it), and swaps it in only after AVFoundation loads it as playable, with the same length, at 60 fps.
//  Picture frames are handled on `videoQueue`, sound on `audioQueue` (AVAssetWriter interleaves the two through
//  requestMediaDataWhenReady); every ending runs on `videoQueue`, once. Any stop or failure deletes the new file and
//  leaves the original as it was.
//

import AVFoundation
import CoreMedia
import CoreVideo
import Foundation
import VideoToolbox

/// What a run needs to know about the saved video (AVFoundation's async loaders).
struct Fps60Source: @unchecked Sendable {
    let asset: AVURLAsset
    let video: AVAssetTrack
    let audio: AVAssetTrack?
    let audioFormat: CMFormatDescription?
    let width: Int
    let height: Int
    let transform: CGAffineTransform
    let frameRate: Double
    let duration: CMTime
    /// HLG or PQ picture (converting would wash it out: it is refused).
    let hdr: Bool

    static func load(_ url: URL) async throws -> Fps60Source {
        let asset = AVURLAsset(url: url)
        guard let video = try await asset.loadTracks(withMediaType: .video).first else {
            throw Fps60Failures.make("This file has no picture", "UNSUPPORTED")
        }
        let (size, transform, rate) = try await video.load(.naturalSize, .preferredTransform, .nominalFrameRate)
        let traits = try await video.load(.mediaCharacteristics)
        let formats = try await video.load(.formatDescriptions)
        let duration = try await asset.load(.duration)
        let audio = try await asset.loadTracks(withMediaType: .audio).first
        var audioFormat: CMFormatDescription?
        if let audio { audioFormat = try await audio.load(.formatDescriptions).first }
        let hdr = traits.contains(.containsHDRVideo) || formats.contains(where: isHDR)
        return Fps60Source(asset: asset, video: video, audio: audio, audioFormat: audioFormat, width: Int(abs(size.width).rounded()),
                           height: Int(abs(size.height).rounded()), transform: transform, frameRate: Double(rate), duration: duration, hdr: hdr)
    }

    static func isHDR(_ format: CMFormatDescription) -> Bool {
        let key = kCMFormatDescriptionExtension_TransferFunction
        guard let transfer = CMFormatDescriptionGetExtension(format, extensionKey: key) as? String else { return false }
        return transfer == (kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG as String)
            || transfer == (kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ as String)
    }

    /// The frame rate a written file reports (0 when it can't be read).
    static func measuredRate(of url: URL) async -> Double {
        guard let video = try? await AVURLAsset(url: url).loadTracks(withMediaType: .video).first,
              let rate = try? await video.load(.nominalFrameRate) else { return 0 }
        return Double(rate)
    }
}

/// The writer's settings and the sound route of a run.
enum Fps60Writing {
    static func videoSettings(width: Int, height: Int) -> [String: Any] {
        let compression: [String: Any] = [
            AVVideoAverageBitRateKey: Fps60Plan.bitRate(width: width, height: height),
            AVVideoExpectedSourceFrameRateKey: Int(Fps60Clock.fps),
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
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
            AVVideoCompressionPropertiesKey: compression,
            AVVideoColorPropertiesKey: color,
        ]
    }

    /// The writer's file type for a file name, and the extension of the hidden file written next to it.
    static func fileType(of name: String) -> (type: AVFileType, ext: String) {
        switch (name as NSString).pathExtension.lowercased() {
        case "mov": return (.mov, "mov")
        case "m4v": return (.m4v, "m4v")
        default: return (.mp4, "mp4")
        }
    }

    /// The sound, copied as it is; re-encoded as AAC when the file type won't take its format. nil: no sound track.
    static func audio(source: Fps60Source, reader: AVAssetReader, writer: AVAssetWriter) throws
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
            throw Fps60Failures.make("This video's sound can't be kept", "UNSUPPORTED")
        }
        reader.add(pcmOut)
        writer.add(aacIn)
        return (pcmOut, aacIn)
    }
}

final class Fps60Run: @unchecked Sendable {
    private enum Fill {
        case more, end
        case failed(String)
    }

    private let job: Fps60Job
    private let source: Fps60Source
    private let inbetween: any Fps60Inbetweener
    /// Encoded size of the result (the source's, even).
    private let width: Int
    private let height: Int
    private let videoQueue = DispatchQueue(label: "app.tachinovel.fps60.video", qos: .utility)
    private let audioQueue = DispatchQueue(label: "app.tachinovel.fps60.audio", qos: .utility)
    private let group = DispatchGroup()
    private let lock = NSLock()
    private var stopReason: GalleryDownloadFailure?
    private var completed = false
    /// The app was off screen during this run (iOS may have closed its decoder and encoder).
    private var away = false
    private var reader: AVAssetReader?
    private var writer: AVAssetWriter?
    private var videoOut: AVAssetReaderTrackOutput?
    private var audioOut: AVAssetReaderTrackOutput?
    private var videoIn: AVAssetWriterInput?
    private var audioIn: AVAssetWriterInput?
    private var adaptor: AVAssetWriterInputPixelBufferAdaptor?
    private var output: Fps60Fitter?
    // videoQueue only:
    private var videoEnded = false
    private var sourceEnded = false
    private var outbox: [Fps60Frame] = []
    private var held: Fps60Frame?
    private var clock: Fps60Clock?
    private var origin = CMTime.zero
    private var lastReport: TimeInterval = 0
    // audioQueue only:
    private var audioEnded = false

    init(job: Fps60Job, source: Fps60Source, inbetween: any Fps60Inbetweener) {
        self.job = job
        self.source = source
        self.inbetween = inbetween
        width = Fps60Plan.even(source.width)
        height = Fps60Plan.even(source.height)
    }

    func start() {
        videoQueue.async { [self] in
            do {
                try open()
            } catch let problem as GalleryDownloadFailure {
                return abort(problem)
            } catch {
                return abort(trouble("The video couldn't be opened (\(error.localizedDescription))"))
            }
            guard let videoIn = self.videoIn else { return abort(trouble("The video couldn't be opened")) }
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

    /// The app left the screen: the picture loop holds at the gate.
    func wentAway() {
        lock.withLock { away = true }
    }

    /// The app is back. If iOS closed the reader or the writer meanwhile, the picture loop may never be asked for a
    /// frame again, so the run is ended here (PAUSED: the queue starts it over).
    func cameBack() {
        videoQueue.asyncAfter(deadline: .now() + 1) { [self] in
            guard !isStopped, let writer, writer.status == .failed || reader?.status == .failed else { return }
            abort(trouble("The video was closed while the app was away"))
        }
    }

    private func trouble(_ message: String) -> GalleryDownloadFailure {
        GalleryFps60.shared.trouble(message, away: lock.withLock { away })
    }

    // MARK: Setup (videoQueue)

    private func open() throws {
        try? FileManager.default.removeItem(at: job.temp)
        let reader = try AVAssetReader(asset: source.asset)
        let videoOut = AVAssetReaderTrackOutput(track: source.video, outputSettings: Fps60Pixels.decodeAttributes)
        videoOut.alwaysCopiesSampleData = false
        guard reader.canAdd(videoOut) else { throw Fps60Failures.make("This video's picture can't be decoded", "UNSUPPORTED") }
        reader.add(videoOut)
        let writer = try AVAssetWriter(outputURL: job.temp, fileType: Fps60Writing.fileType(of: job.name).type)
        let videoIn = AVAssetWriterInput(mediaType: .video, outputSettings: Fps60Writing.videoSettings(width: width, height: height))
        videoIn.expectsMediaDataInRealTime = false
        videoIn.transform = source.transform
        var attrs = Fps60Pixels.decodeAttributes
        attrs[kCVPixelBufferWidthKey as String] = width
        attrs[kCVPixelBufferHeightKey as String] = height
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: videoIn, sourcePixelBufferAttributes: attrs)
        guard writer.canAdd(videoIn) else { throw Fps60Failures.make("This size can't be encoded on this phone", "UNSUPPORTED") }
        writer.add(videoIn)
        guard let output = Fps60Fitter.make(Fps60Pixels.decodeAttributes, width: width, height: height) else {
            throw Fps60Failures.make("No frame memory for \(width)x\(height)", "FAILED")
        }
        if let sound = try Fps60Writing.audio(source: source, reader: reader, writer: writer) {
            audioOut = sound.output
            audioIn = sound.input
        }
        guard reader.startReading() else {
            throw Fps60Failures.make("The video couldn't be read (\(reader.error?.localizedDescription ?? "unknown"))", "UNSUPPORTED")
        }
        guard writer.startWriting() else {
            reader.cancelReading()
            throw trouble("The new video couldn't be started (\(writer.error?.localizedDescription ?? "unknown"))")
        }
        writer.startSession(atSourceTime: .zero)
        self.reader = reader
        self.writer = writer
        self.videoOut = videoOut
        self.videoIn = videoIn
        self.adaptor = adaptor
        self.output = output
    }

    // MARK: Picture (videoQueue)

    private var isStopped: Bool {
        lock.withLock { stopReason != nil || completed }
    }

    /// Why the run must stop now, if it must: cancelled, a hot phone, the charger unplugged, iOS ending background time.
    private func blocker() -> GalleryDownloadFailure? {
        if let reason = lock.withLock({ stopReason }) { return reason }
        return GalleryFps60.shared.pauseReason()
    }

    private func pumpVideo() {
        guard let input = videoIn, !videoEnded else { return }
        while input.isReadyForMoreMediaData {
            if let reason = blocker() {
                endVideo()
                return abort(reason)
            }
            // Off screen: hold here, looking again at the reasons to stop every quarter second.
            guard GalleryFps60.shared.gate.enter(wait: 0.25) else { continue }
            GalleryFps60.shared.working(job)
            let began = ProcessInfo.processInfo.systemUptime
            let step = autoreleasepool { advance() }
            GalleryFps60.shared.gate.leave()
            switch step {
            case .more: break
            case .end: return endVideo()
            case .failed(let why):
                endVideo()
                return abort(trouble(why))
            }
            pace(ProcessInfo.processInfo.systemUptime - began)
        }
    }

    /// One step, inside the gate: the next output frame written, or the next interval's frames made.
    private func advance() -> Fill {
        guard !outbox.isEmpty else { return refill() }
        if render(outbox.removeFirst()) { return .more }
        return .failed("A frame couldn't be written (\(writer?.error?.localizedDescription ?? "unknown"))")
    }

    /// A warm phone (thermal state fair): a pause after each step of about half its work time. Serious or worse
    /// stops the run (blocker); the core's queue tries again once the phone has cooled down.
    private func pace(_ worked: TimeInterval) {
        guard ProcessInfo.processInfo.thermalState == .fair else { return }
        Thread.sleep(forTimeInterval: min(0.5, max(0, worked) * 0.5))
    }

    private func endVideo() {
        guard !videoEnded else { return }
        videoEnded = true
        videoIn?.markAsFinished()
        group.leave()
    }

    /// Reads the next source frame and puts the output frames of the interval before it into the outbox.
    private func refill() -> Fill {
        if sourceEnded { return .end }
        guard let sample = videoOut?.copyNextSampleBuffer() else {
            sourceEnded = true
            if reader?.status == .failed { return .failed("The video couldn't be read (\(reader?.error?.localizedDescription ?? "unknown"))") }
            flushTail()
            return outbox.isEmpty ? .end : .more
        }
        guard let pixels = CMSampleBufferGetImageBuffer(sample) else { return .more }
        return place(Fps60Frame(buffer: pixels, time: CMSampleBufferGetPresentationTimeStamp(sample)))
    }

    /// The output time of a tick: exactly the first frame's time + index / 60.
    private func time(of tick: Fps60Tick) -> CMTime {
        CMTimeAdd(origin, CMTime(value: tick.index, timescale: CMTimeScale(Fps60Clock.fps)))
    }

    /// The ticks between the held frame and `frame`: the held frame itself where a tick lands on it (or across a long
    /// gap), else in-between frames at their phases (all of the interval's phases in one request).
    private func place(_ frame: Fps60Frame) -> Fill {
        guard let first = held, var clock = self.clock else {
            origin = frame.time
            self.clock = Fps60Clock(start: frame.time.seconds)
            held = frame
            return .more
        }
        let ticks = clock.ticks(from: first.time.seconds, to: frame.time.seconds)
        self.clock = clock
        held = frame
        var phases: [Float] = []
        var times: [CMTime] = []
        for tick in ticks {
            guard case .between(let phase) = tick.kind else { continue }
            phases.append(Float(phase))
            times.append(time(of: tick))
        }
        var made: [CVPixelBuffer] = []
        if !phases.isEmpty {
            guard let frames = inbetween.between(first, frame, phases: phases, times: times), frames.count == times.count else {
                return .failed("An in-between frame couldn't be made")
            }
            made = frames
        }
        var next = 0
        for tick in ticks {
            switch tick.kind {
            case .between:
                outbox.append(Fps60Frame(buffer: made[next], time: time(of: tick)))
                next += 1
            case .source, .hold:
                outbox.append(Fps60Frame(buffer: first.buffer, time: time(of: tick)))
            }
        }
        return .more
    }

    /// After the last source frame: it fills the grid up to the video's length (at most 2 s).
    private func flushTail() {
        guard let last = held, var clock = self.clock else { return }
        held = nil
        for tick in clock.tail(last: last.time.seconds, length: source.duration.seconds) {
            outbox.append(Fps60Frame(buffer: last.buffer, time: time(of: tick)))
        }
        self.clock = clock
    }

    /// One output frame, laid out for the encoder and appended.
    private func render(_ frame: Fps60Frame) -> Bool {
        guard let adaptor, let output, let picture = output.fit(frame.buffer),
              adaptor.append(picture, withPresentationTime: frame.time) else { return false }
        report(frame.time)
        return true
    }

    /// The share done, for fps60Progress (at most 4 times a second).
    private func report(_ time: CMTime) {
        let now = ProcessInfo.processInfo.systemUptime
        guard now - lastReport >= 0.25 else { return }
        lastReport = now
        GalleryFps60.shared.setDone(Fps60Plan.done(at: time.seconds, length: source.duration.seconds))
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
            return abort(trouble("The new video couldn't be written (\(why))"))
        }
        let length = source.duration
        if length.isValid, length.seconds > 0 { writer.endSession(atSourceTime: length) }
        writer.finishWriting { [self] in
            videoQueue.async { [self] in written() }
        }
    }

    private func written() {
        guard !isStopped else { return abort(lock.withLock { stopReason } ?? Fps60Failures.cancelled) }
        guard writer?.status == .completed else {
            return abort(trouble("The new video couldn't be saved (\(writer?.error?.localizedDescription ?? "unknown"))"))
        }
        let temp = job.temp
        let expected = source.duration.seconds
        Task { [self] in
            let plays = await GalleryPlayable.check(temp, duration: expected)
            var rate = 0.0
            if plays { rate = await Fps60Source.measuredRate(of: temp) }
            let measured = rate
            videoQueue.async { [self] in
                if !plays {
                    abort(Fps60Failures.make("The 60 fps copy didn't play back, so the original was kept", "FAILED"))
                } else if !Fps60Plan.isAlready(sourceFps: measured) {
                    abort(Fps60Failures.make("The copy came out at \(Int(measured.rounded())) fps, so the original was kept", "FAILED"))
                } else {
                    swapIn()
                }
            }
        }
    }

    private func swapIn() {
        guard !isStopped else { return abort(lock.withLock { stopReason } ?? Fps60Failures.cancelled) }
        let fm = FileManager.default
        do {
            _ = try fm.replaceItemAt(job.original, withItemAt: job.temp)
        } catch {
            return abort(Fps60Failures.make("The 60 fps copy couldn't replace the original (\(error.localizedDescription))", "FAILED"))
        }
        try? fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: job.original.path)
        let bytes = ((try? fm.attributesOfItem(atPath: job.original.path))?[.size] as? NSNumber)?.int64Value ?? 0
        let seconds = ProcessInfo.processInfo.systemUptime - job.began
        finish(.success(Fps60Done(width: width, height: height, bytes: bytes, seconds: seconds)))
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

    private func finish(_ result: Result<Fps60Done, GalleryDownloadFailure>) {
        let first: Bool = lock.withLock {
            defer { completed = true }
            return !completed
        }
        guard first else { return }
        outbox = []
        held = nil
        inbetween.end()
        output?.end()
        job.finish(result)
    }
}
