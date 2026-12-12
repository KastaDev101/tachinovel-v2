//
//  GalleryHLS.swift — saves a gallery video that streams as HLS (an .m3u8 playlist of pieces) as ONE ordinary MP4 in
//  the post's private downloads folder, so it plays in the web view's <video> and the native player like any saved
//  MP4. GalleryDownloader runs it for a files[] entry with `hls: true` (CorePlugin.downloadFiles).
//    (the playlist parser is GalleryHLSPlaylist.swift)
//    multivariant playlist → the top variant the iPhone can save (most pixels by RESOLUTION, then BANDWIDTH;
//      HLSVariant.best over the versions whose CODECS aren't VP8/VP9, or AV1 without a hardware decoder; when the
//      top one is left out for that, the saved file carries a note: "Saved at 1080p: the 1440p copy uses VP9…") →
//      its media playlist (VOD only) →
//      MPEG-TS pieces: remuxed on the fly (GalleryTSDemux.swift → GalleryMP4Mux.swift);
//      packed audio pieces (raw ADTS AAC, ID3-led): straight into an audio-only MP4 (PackedAudioRemux);
//      fMP4 pieces (EXT-X-MAP): the init section + every piece appended into one fragmented MP4.
//    A version whose sound is a separate rendition (#EXT-X-MEDIA TYPE=AUDIO with a URI, typical of 1440p/4K
//    ladders): the picture is saved first (".<name>.remux.video.mp4"), then the sound rendition the same way, then both are
//    joined into one MP4 without re-encoding (GalleryAudioMux, GalleryNormalize.swift) and kept only when the copy
//    has sound and plays to its length (owner 2026-12-11: a 16-min 1440p stream failed with "couldn't be copied to
//    MP4" because this route refused separate audio and AVFoundation's .movpkg route can't be exported).
//    Pieces are fetched up to 4 at once (spec.parallel) and written strictly in order (at most 4 held in memory),
//    each with its own 3 tries.
//    The result must load as playable in AVFoundation before it is kept. Work files are hidden and keep a real
//    ".mp4" ending (".<name>.remux.part.mp4"): AVFoundation identifies a local file's container by its extension, so
//    the "v01.mp4.part" name builds up to 432 used was (most likely; proven only on a phone) never opened, every copy
//    was refused as unplayable and every HLS save fell through to the AVFoundation route, whose .movpkg can't be
//    exported (owner 2026-12-12: "didn't convert to MP4"). Failures carry where they stood (GalleryDownloadFailure.detail).
//  Refused (the file is skipped, the rest of the post still downloads): encrypted streams (any EXT-X-KEY or
//  EXT-X-SESSION-KEY method other than NONE: DRM is never bypassed), live streams, codecs the remuxer doesn't carry,
//  more than 5000 pieces or an estimated 4 GB; every refusal says which step and why. Everything runs on the
//  downloader's queue.
//

import AVFoundation
import Foundation
import VideoToolbox

/// One HLS file of a downloadFiles call. Created, driven and called back on the downloader's queue (the URLSession's
/// delegate queue runs there too).
final class GalleryHLSTask: @unchecked Sendable {
    /// Fraction of the pieces written, and the bytes received so far.
    typealias Progress = (Double, Int64) -> Void
    typealias Completion = (Result<GalleryDownloadedFile, GalleryDownloadFailure>) -> Void

    /// Failures that skip this file instead of failing the whole download.
    static let skippable: Set<String> = ["PROTECTED", "UNSUPPORTED", "LIVE", "TOO_LARGE"]
    static let maxSegments = 5000
    static let maxBytes: Int64 = 4 * 1024 * 1024 * 1024

    private enum Stage { case top, variant, map, segment, verify }

    private let spec: GalleryDownloadSpec
    private let dir: URL
    private let part: URL
    private let session: URLSession
    private let queue: DispatchQueue
    private var progress: Progress?
    private var completion: Completion?
    private var stage = Stage.top
    private var generation = 0
    private var attempt = 0
    private var request: URLRequest?
    private var range: HLSByteRange?
    private var task: URLSessionDataTask?
    private var finished = false
    private var bandwidth = 0
    private var playlist = HLSMediaPlaylist()
    private var index = 0
    private var remux: TSRemux?
    private var joined: FileHandle?
    private var joinedBytes: Int64 = 0
    /// Pieces: requests in flight and answers waiting for their turn (by index), the next index to ask for, and tries.
    private var pieceTasks: [Int: URLSessionDataTask] = [:]
    private var pieces: [Int: Data] = [:]
    private var nextPiece = 0
    private var pieceTries: [Int: Int] = [:]
    private var receivedBytes: Int64 = 0
    /// Separate audio: the sound rendition still to fetch, then the picture file held while it is fetched.
    private var audioURL: URL?
    private var videoTrack: URL?
    private var packed: PackedAudioRemux?
    private var beat: DispatchSourceTimer?
    /// "Saved at 1080p: …" when the top version was left out (GalleryDownloadedFile.problem).
    private var note: String?
    /// Where the save stands, its stream kind and the version picked (GalleryDownloadFailure.detail on a failure).
    private var step = "playlist"
    private var kind = "hls"
    private var version: String?

    init(spec: GalleryDownloadSpec, dir: URL, session: URLSession, queue: DispatchQueue) {
        self.spec = spec
        self.dir = dir
        self.part = dir.appendingPathComponent(".\(spec.name).remux.part.mp4", isDirectory: false)
        self.session = session
        self.queue = queue
    }

    func start(progress: @escaping Progress, completion: @escaping Completion) {
        self.progress = progress
        self.completion = completion
        stage = .top
        step = "playlist"
        send(HLSResource(url: spec.url, range: nil))
    }

    /// Stops without calling back; the partial file is deleted.
    func cancel() {
        guard !finished else { return }
        finished = true
        completion = nil
        cleanUp(deletePart: true)
    }

    // MARK: Requests

    private func send(_ resource: HLSResource) {
        request = makeRequest(resource)
        range = resource.range
        attempt = 0
        resend()
    }

    private func makeRequest(_ resource: HLSResource) -> URLRequest {
        var req = URLRequest(url: resource.url, timeoutInterval: 60)
        for (key, value) in spec.headers { req.setValue(value, forHTTPHeaderField: key) }
        if let r = resource.range { req.setValue(r.header, forHTTPHeaderField: "Range") }
        req.allowsCellularAccess = spec.cellular
        return req
    }

    private func resend() {
        guard !finished, let request else { return }
        generation += 1
        let gen = generation
        let task = session.dataTask(with: request) { [weak self] data, response, error in
            self?.received(gen, data, response, error)
        }
        self.task = task
        task.resume()
    }

    /// Network errors, 5xx and 429 are tried 3 times (1 s, 2 s apart).
    private func retryOrFail(_ failure: GalleryDownloadFailure) {
        attempt += 1
        guard attempt < 3 else { return finish(.failure(failure)) }
        let gen = generation
        queue.asyncAfter(deadline: .now() + Double(attempt)) { [weak self] in
            guard let self, !self.finished, gen == self.generation else { return }
            self.resend()
        }
    }

    private func received(_ gen: Int, _ data: Data?, _ response: URLResponse?, _ error: (any Error)?) {
        guard !finished, gen == generation else { return }
        task = nil
        let name = spec.name
        if let error {
            let detail = GalleryDownloadFailure.describe(error)
            return retryOrFail(GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK", detail: detail))
        }
        guard let http = response as? HTTPURLResponse else {
            return retryOrFail(GalleryDownloadFailure(message: "\(name): no HTTP response", code: "NETWORK"))
        }
        let status = http.statusCode
        if status >= 500 || status == 429 {
            let later = GalleryDownloader.retryAfter(http)
            let failure = GalleryDownloadFailure(message: "\(name): the server answered HTTP \(status)\(later)", code: "HTTP_\(status)")
            return retryOrFail(failure)
        }
        guard (200 ... 299).contains(status) else {
            return finish(.failure(GalleryDownloadFailure(message: "\(name): the server answered HTTP \(status)", code: "HTTP_\(status)")))
        }
        if let landed = http.url, landed.scheme?.lowercased() != "https" {
            return finish(.failure(GalleryDownloadFailure(message: "\(name): redirected to a non-https address", code: "INSECURE")))
        }
        guard var body = data, !body.isEmpty else {
            return finish(.failure(GalleryDownloadFailure(message: "\(name): the server sent an empty file", code: "EMPTY")))
        }
        if let range, status == 200 {
            guard let piece = range.slice(of: body) else {
                return finish(.failure(GalleryDownloadFailure(message: "\(name): the server ignored a byte range", code: "NETWORK")))
            }
            body = piece
        }
        do {
            try handle(body, from: http.url ?? request?.url ?? spec.url)
        } catch let failure as GalleryDownloadFailure {
            finish(.failure(failure))
        } catch {
            finish(.failure(GalleryDownloadFailure.saveFailed("\(name): could not be saved (\(error.localizedDescription))", error)))
        }
    }

    private func handle(_ body: Data, from url: URL) throws {
        switch stage {
        case .top:
            switch try HLSPlaylist.parse(body, base: url) {
            case .multivariant(let multivariant):
                try pickVariant(multivariant)
            case .media(let media):
                try begin(media)
            }
        case .variant:
            guard case .media(let media) = try HLSPlaylist.parse(body, base: url) else {
                throw GalleryDownloadFailure(message: "\(spec.name): the stream's playlists are nested too deep", code: "NETWORK")
            }
            try begin(media)
        case .map:
            try append(body)
            stage = .segment
            step = "pieces"
            fillPieces()
        case .segment:
            break // pieces arrive through pieceReceived
        case .verify:
            break
        }
    }

    // MARK: Steps

    private static func protected() -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "This video is protected and can't be downloaded.", code: "PROTECTED")
    }

    /// UNSUPPORTED (GalleryDownloader then tries AVFoundation's downloader), saying why.
    static func unsupported(_ why: String) -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "The app's own downloader couldn't save it: \(why).", code: "UNSUPPORTED")
    }

    private static func tooLarge() -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "This video is larger than 4 GB and can't be downloaded.", code: "TOO_LARGE")
    }

    private func pickVariant(_ multivariant: HLSMultivariantPlaylist) throws {
        if multivariant.keyMethods.contains(where: { $0 != "NONE" }) { throw Self.protected() }
        let choice = try Self.choose(multivariant, av1: VTIsHardwareDecodeSupported(FourCharCode(0x6176_3031))) // 'av01'
        bandwidth = choice.variant.bandwidth
        audioURL = choice.audio
        note = choice.note
        version = "\(choice.variant.label), \(choice.variant.codecs.isEmpty ? "codecs not listed" : choice.variant.codecs)"
        stage = .variant
        step = "version playlist"
        send(HLSResource(url: choice.variant.url, range: nil))
    }

    private func begin(_ media: HLSMediaPlaylist) throws {
        if media.keyMethods.contains(where: { $0 != "NONE" }) { throw Self.protected() }
        guard media.ended else {
            throw GalleryDownloadFailure(message: "This video is a live stream and can't be downloaded.", code: "LIVE")
        }
        guard !media.segments.isEmpty else {
            throw GalleryDownloadFailure(message: "\(spec.name): the stream has no pieces", code: "EMPTY")
        }
        guard media.segments.count <= Self.maxSegments else { throw Self.tooLarge() }
        if bandwidth > 0, Double(bandwidth) / 8 * media.duration > Double(Self.maxBytes) { throw Self.tooLarge() }
        playlist = media
        index = 0
        nextPiece = 0
        pieceTries.removeAll()
        if let map = media.map {
            let fm = FileManager.default
            if fm.fileExists(atPath: part.path) { try? fm.removeItem(at: part) }
            guard fm.createFile(atPath: part.path, contents: nil, attributes: GalleryDownloadStore.protection) else {
                throw GalleryDownloadFailure(message: "\(spec.name): could not be saved (no file)", code: "SAVE_FAILED")
            }
            joined = try FileHandle(forWritingTo: part)
            kind = "hls-fmp4"
            stage = .map
            step = "init section"
            send(map)
        } else {
            remux = try TSRemux(output: part, limit: Self.maxBytes)
            kind = "hls-ts"
            stage = .segment
            step = "pieces"
            fillPieces()
        }
    }

    /// fMP4: the init section and the pieces, appended in order.
    private func append(_ body: Data) throws {
        guard let joined else { return }
        try joined.write(contentsOf: body)
        joinedBytes += Int64(body.count)
        if joinedBytes > Self.maxBytes { throw Self.tooLarge() }
    }

    private func segment(_ body: Data) throws {
        if joined != nil {
            try append(body)
        } else if let packed {
            try packed.feed(body)
        } else if let remux {
            // MPEG-TS starts with the 0x47 sync byte; packed audio (ID3 / ADTS) has its own route; else refused.
            if index == 0, body.first != 0x47 {
                try startPacked(body, replacing: remux)
            } else {
                try remux.feed(body)
            }
        }
        index += 1
        progress?(phased(min(0.99, Double(index) / Double(playlist.segments.count))), receivedBytes)
    }

    // MARK: Pieces, several at once

    /// Asks for more pieces while fewer than `spec.parallel` are in flight or waiting for their turn.
    private func fillPieces() {
        let window = max(1, min(4, spec.parallel))
        while !finished, nextPiece < playlist.segments.count, pieceTasks.count + pieces.count < window {
            fetchPiece(nextPiece)
            nextPiece += 1
        }
    }

    private func fetchPiece(_ i: Int) {
        guard !finished else { return }
        let resource = playlist.segments[i]
        let gen = generation
        let task = session.dataTask(with: makeRequest(resource)) { [weak self] data, response, error in
            self?.pieceReceived(gen, i, resource.range, data, response, error)
        }
        pieceTasks[i] = task
        task.resume()
    }

    /// Network errors, 5xx and 429 are tried 3 times per piece (1 s, 2 s apart).
    private func retryPiece(_ i: Int, _ failure: GalleryDownloadFailure) {
        let tries = (pieceTries[i] ?? 0) + 1
        pieceTries[i] = tries
        guard tries < 3 else { return finish(.failure(failure)) }
        let gen = generation
        queue.asyncAfter(deadline: .now() + Double(tries)) { [weak self] in
            guard let self, !self.finished, gen == self.generation else { return }
            self.fetchPiece(i)
        }
    }

    private func pieceReceived(_ gen: Int, _ i: Int, _ range: HLSByteRange?, _ data: Data?, _ response: URLResponse?, _ error: (any Error)?) {
        guard !finished, gen == generation else { return }
        pieceTasks.removeValue(forKey: i)
        let name = spec.name
        if let error {
            let detail = GalleryDownloadFailure.describe(error).merging(["piece": String(i + 1)]) { a, _ in a }
            return retryPiece(i, GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK", detail: detail))
        }
        guard let http = response as? HTTPURLResponse else {
            return retryPiece(i, GalleryDownloadFailure(message: "\(name): no HTTP response", code: "NETWORK"))
        }
        let status = http.statusCode
        if status >= 500 || status == 429 {
            let later = GalleryDownloader.retryAfter(http)
            let failure = GalleryDownloadFailure(message: "\(name): the server answered HTTP \(status)\(later)", code: "HTTP_\(status)")
            return retryPiece(i, failure)
        }
        guard (200 ... 299).contains(status) else {
            let message = "\(name): the server answered HTTP \(status)"
            return finish(.failure(GalleryDownloadFailure(message: message, code: "HTTP_\(status)", detail: ["piece": String(i + 1)])))
        }
        if let landed = http.url, landed.scheme?.lowercased() != "https" {
            return finish(.failure(GalleryDownloadFailure(message: "\(name): redirected to a non-https address", code: "INSECURE")))
        }
        guard var body = data, !body.isEmpty else {
            return finish(.failure(GalleryDownloadFailure(message: "\(name): the server sent an empty file", code: "EMPTY", detail: ["piece": String(i + 1)])))
        }
        if let range, status == 200 {
            guard let piece = range.slice(of: body) else {
                return finish(.failure(GalleryDownloadFailure(message: "\(name): the server ignored a byte range", code: "NETWORK")))
            }
            body = piece
        }
        receivedBytes += Int64(body.count)
        pieces[i] = body
        do {
            // Write every piece that is next in order.
            while let next = pieces.removeValue(forKey: index) {
                try segment(next)
            }
            if index >= playlist.segments.count {
                try complete()
            } else {
                fillPieces()
            }
        } catch let failure as GalleryDownloadFailure {
            finish(.failure(failure))
        } catch {
            finish(.failure(GalleryDownloadFailure.saveFailed("\(name): could not be saved (\(error.localizedDescription))", error)))
        }
    }

    private func complete() throws {
        step = "remux finish"
        if let remux {
            self.remux = nil
            do {
                try remux.finish()
            } catch {
                remux.abort()
                throw error
            }
        }
        if let packed {
            self.packed = nil
            do {
                try packed.finish()
            } catch {
                packed.abort()
                throw error
            }
        }
        if let joined {
            self.joined = nil
            try joined.close()
            // fMP4 HEVC tagged 'hev1': Apple's players open only 'hvc1' (the TS route writes 'hvc1' itself).
            if ((try? RetagPatch.patchMP4File(at: part)) ?? 0) > 0 { kind = "hls-fmp4, hev1 renamed hvc1" }
        }
        verify()
    }

    /// Keeps the file only when AVFoundation can play it (a remux it can't read is refused, not saved).
    private func verify() {
        stage = .verify
        step = "check copy"
        generation += 1
        let gen = generation
        let url = part
        Task { [weak self] in
            let probe = await GalleryPlayable.probe(url)
            self?.queue.async { [weak self] in
                guard let self, !self.finished, gen == self.generation else { return }
                self.verified(probe.ok, probe.detail)
            }
        }
    }

    private func verified(_ playable: Bool, _ detail: [String: String]) {
        guard playable else {
            let what = videoTrack != nil ? "the separate sound track" : "the saved copy"
            return finish(.failure(Self.unsupported("\(what) didn't open on this iPhone").adding(detail)))
        }
        if audioURL != nil { return startAudioTrack() }
        if videoTrack != nil { return mergeTracks() }
        keep(part)
    }

    private func finish(_ outcome: Result<GalleryDownloadedFile, GalleryDownloadFailure>) {
        guard !finished else { return }
        finished = true
        var result = outcome
        if case .failure(let failure) = outcome {
            result = .failure(failure.adding(context(failure)))
            cleanUp(deletePart: true)
        } else {
            cleanUp(deletePart: false)
        }
        let done = completion
        completion = nil
        done?(result)
    }

    private func cleanUp(deletePart: Bool) {
        generation += 1
        task?.cancel()
        task = nil
        for piece in pieceTasks.values { piece.cancel() }
        pieceTasks.removeAll()
        pieces.removeAll()
        remux?.abort()
        remux = nil
        packed?.abort()
        packed = nil
        beat?.cancel()
        beat = nil
        try? joined?.close()
        joined = nil
        progress = nil
        if deletePart {
            try? FileManager.default.removeItem(at: part)
            if let videoTrack { try? FileManager.default.removeItem(at: videoTrack) }
        }
    }
}

// Separate audio, packed audio and the failure context (an extension: SwiftLint's type_body_length skips extensions).
// The version choice (HLSChoice, choose) is in GalleryHLSPlaylist.swift.
extension GalleryHLSTask {
    /// Where this file's save stood when it failed (merged into the failure's detail; keys already set win).
    func context(_ failure: GalleryDownloadFailure) -> [String: String] {
        var out = ["route": "in-app", "step": step, "kind": kind, "bytes": String(receivedBytes)]
        out["part"] = videoTrack != nil ? "sound rendition" : (audioURL != nil ? "picture (its sound is separate)" : "picture and sound")
        if !playlist.segments.isEmpty { out["pieces"] = "\(index) of \(playlist.segments.count) written" }
        if let version { out["version"] = version }
        if failure.code.hasPrefix("HTTP_") { out["http"] = String(failure.code.dropFirst(5)) }
        return out
    }

    /// The progress of this step within the file: picture 0-85 %, sound 85-97 % when the sound is separate.
    func phased(_ fraction: Double) -> Double {
        if videoTrack != nil { return 0.85 + fraction * 0.12 }
        return audioURL != nil ? fraction * 0.85 : fraction
    }

    /// The first piece isn't MPEG-TS: packed audio (an ID3 tag or an ADTS frame first) goes to PackedAudioRemux,
    /// anything else is refused with what it starts with.
    func startPacked(_ body: Data, replacing remux: TSRemux) throws {
        guard PackedAudioRemux.looksPacked(body) else {
            let head = body.prefix(8).map { String(format: "%02x", $0) }.joined()
            throw Self.unsupported("its pieces aren't MPEG-TS, fMP4 or packed audio (they start \(head))")
        }
        remux.abort()
        self.remux = nil
        kind = "hls-packed-audio"
        let made = try PackedAudioRemux(output: part, limit: Self.maxBytes)
        packed = made
        try made.feed(body)
    }

    /// The picture is saved: it is held aside while the sound rendition is fetched into `part` the same way.
    func startAudioTrack() {
        guard let audio = audioURL else { return }
        let fm = FileManager.default
        let held = dir.appendingPathComponent(".\(spec.name).remux.video.mp4", isDirectory: false)
        do {
            if fm.fileExists(atPath: held.path) { try fm.removeItem(at: held) }
            try fm.moveItem(at: part, to: held)
        } catch {
            return finish(.failure(GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error)))
        }
        videoTrack = held
        audioURL = nil
        bandwidth = 0
        stage = .variant
        step = "sound playlist"
        send(HLSResource(url: audio, range: nil))
    }

    /// Picture + sound into one MP4 (no re-encode). A progress beat every 5 s keeps the page's watchdog from taking
    /// the join (up to a minute or two for a long 1440p video) for a stalled download.
    func mergeTracks() {
        guard let video = videoTrack else { return }
        stage = .verify
        step = "join picture + sound"
        generation += 1
        let gen = generation
        let sound = part
        // A real .mp4 ending (export sessions go by it); hidden + ".remux." so a cut-off run's copy is swept
        // (GalleryDownloadFolder.isHalfWritten).
        let out = dir.appendingPathComponent(".\(spec.name).remux.join.mp4", isDirectory: false)
        let bytes = receivedBytes
        progress?(0.98, bytes)
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 5, repeating: 5)
        timer.setEventHandler { [weak self] in
            guard let self, !self.finished, gen == self.generation else { return }
            self.progress?(0.98, bytes)
        }
        timer.resume()
        beat = timer
        Task { [weak self] in
            let (problem, detail) = await GalleryAudioMux.merge(video: video, audio: sound, to: out)
            self?.queue.async { [weak self] in
                guard let self, !self.finished, gen == self.generation else {
                    try? FileManager.default.removeItem(at: out)
                    return
                }
                self.merged(out, problem: problem, detail: detail)
            }
        }
    }

    private func merged(_ out: URL, problem: String?, detail: [String: String]) {
        beat?.cancel()
        beat = nil
        let fm = FileManager.default
        if let videoTrack { try? fm.removeItem(at: videoTrack) }
        videoTrack = nil
        try? fm.removeItem(at: part)
        if let problem {
            try? fm.removeItem(at: out)
            let message = "Couldn't save: the stream's sound is a separate track and \(problem)."
            return finish(.failure(GalleryDownloadFailure(message: message, code: "AUDIO_JOIN", detail: detail)))
        }
        keep(out)
    }

    /// Moves a finished file into place as `spec.name` and answers.
    func keep(_ file: URL) {
        step = "move into place"
        let fm = FileManager.default
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: file, to: dest)
            try fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: dest.path)
        } catch {
            return finish(.failure(GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error)))
        }
        let size = ((try? fm.attributesOfItem(atPath: dest.path))?[.size] as? NSNumber)?.int64Value ?? 0
        finish(.success(GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size, problem: note)))
    }
}
