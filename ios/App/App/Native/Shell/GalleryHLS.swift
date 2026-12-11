//
//  GalleryHLS.swift — saves a gallery video that streams as HLS (an .m3u8 playlist of pieces) as ONE ordinary MP4 in
//  the post's private downloads folder, so it plays in the web view's <video> and the native player like any saved
//  MP4. GalleryDownloader runs it for a files[] entry with `hls: true` (CorePlugin.downloadFiles).
//    (the playlist parser is GalleryHLSPlaylist.swift)
//    multivariant playlist → the top variant (most pixels by RESOLUTION, then BANDWIDTH; HLSVariant.best) → its
//      media playlist (VOD only) →
//      MPEG-TS pieces: remuxed on the fly (GalleryTSDemux.swift → GalleryMP4Mux.swift);
//      fMP4 pieces (EXT-X-MAP): the init section + every piece appended into one fragmented MP4.
//    Pieces are fetched up to 4 at once (spec.parallel) and written strictly in order (at most 4 held in memory),
//    each with its own 3 tries.
//    The result must load as playable in AVFoundation before it is kept.
//  Refused (the file is skipped, the rest of the post still downloads): encrypted streams (any EXT-X-KEY or
//  EXT-X-SESSION-KEY method other than NONE: DRM is never bypassed), live streams, separate audio renditions, codecs
//  the remuxer doesn't carry, more than 5000 pieces or an estimated 4 GB. Everything runs on the downloader's queue.
//

import AVFoundation
import Foundation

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

    init(spec: GalleryDownloadSpec, dir: URL, session: URLSession, queue: DispatchQueue) {
        self.spec = spec
        self.dir = dir
        self.part = dir.appendingPathComponent(spec.name + ".part", isDirectory: false)
        self.session = session
        self.queue = queue
    }

    func start(progress: @escaping Progress, completion: @escaping Completion) {
        self.progress = progress
        self.completion = completion
        stage = .top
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
            return retryOrFail(GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK"))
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
            finish(.failure(GalleryDownloadFailure(message: "\(name): could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")))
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

    private static func unsupported() -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "This video's format can't be saved yet.", code: "UNSUPPORTED")
    }

    private static func tooLarge() -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: "This video is larger than 4 GB and can't be downloaded.", code: "TOO_LARGE")
    }

    private func pickVariant(_ multivariant: HLSMultivariantPlaylist) throws {
        if multivariant.keyMethods.contains(where: { $0 != "NONE" }) { throw Self.protected() }
        guard let best = HLSVariant.best(multivariant.variants) else { throw Self.unsupported() }
        if let group = best.audioGroup, multivariant.separateAudioGroups.contains(group) { throw Self.unsupported() }
        bandwidth = best.bandwidth
        stage = .variant
        send(HLSResource(url: best.url, range: nil))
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
            stage = .map
            send(map)
        } else {
            remux = try TSRemux(output: part, limit: Self.maxBytes)
            stage = .segment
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
        } else if let remux {
            // MPEG-TS starts with the 0x47 sync byte; anything else isn't a format this route can read.
            if index == 0, body.first != 0x47 { throw Self.unsupported() }
            try remux.feed(body)
        }
        index += 1
        progress?(min(0.99, Double(index) / Double(playlist.segments.count)), receivedBytes)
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
            return retryPiece(i, GalleryDownloadFailure(message: "\(name): download failed (\(error.localizedDescription))", code: "NETWORK"))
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
            finish(.failure(GalleryDownloadFailure(message: "\(name): could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")))
        }
    }

    private func complete() throws {
        if let remux {
            self.remux = nil
            do {
                try remux.finish()
            } catch {
                remux.abort()
                throw error
            }
        }
        if let joined {
            self.joined = nil
            try joined.close()
        }
        verify()
    }

    /// Keeps the file only when AVFoundation can play it (a remux it can't read is refused, not saved).
    private func verify() {
        stage = .verify
        generation += 1
        let gen = generation
        let url = part
        Task { [weak self] in
            let playable = (try? await AVURLAsset(url: url).load(.isPlayable)) ?? false
            self?.queue.async { [weak self] in
                guard let self, !self.finished, gen == self.generation else { return }
                self.verified(playable)
            }
        }
    }

    private func verified(_ playable: Bool) {
        guard playable else { return finish(.failure(Self.unsupported())) }
        let fm = FileManager.default
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: part, to: dest)
            try fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: dest.path)
        } catch {
            return finish(.failure(GalleryDownloadFailure(message: "\(spec.name): could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")))
        }
        let size = ((try? fm.attributesOfItem(atPath: dest.path))?[.size] as? NSNumber)?.int64Value ?? 0
        finish(.success(GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size)))
    }

    private func finish(_ result: Result<GalleryDownloadedFile, GalleryDownloadFailure>) {
        guard !finished else { return }
        finished = true
        if case .failure = result {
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
        try? joined?.close()
        joined = nil
        progress = nil
        if deletePart { try? FileManager.default.removeItem(at: part) }
    }
}
