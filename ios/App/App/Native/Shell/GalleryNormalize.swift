//
//  GalleryNormalize.swift — after a post's files are saved, each video is checked so it plays well on the iPhone:
//    - plays in AVFoundation with H.264 / HEVC picture and AAC / AC-3 / E-AC-3 / MP3 / ALAC sound in MP4/MOV:
//      kept; an HEVC file tagged 'hev1' is renamed to 'hvc1' in place (GalleryRetag.swift); a fragmented MP4 or one
//      with its index (moov) after the data is rewritten with the index first (a passthrough copy, nothing re-encoded),
//      kept only when the copy plays with the same length;
//    - plays but with another codec (MPEG-4 Part 2, Motion JPEG...): re-encoded to HEVC right here, at the same size
//      (AVAssetExportSession, the system's highest-quality HEVC preset), into a hidden ".<name>.convert.*" file that
//      replaces the original only once it plays with the same length; when that fails the original stays (it plays)
//      and the reason goes to `problem`;
//    - what iOS can't decode at all (VP9 / VP8 in WebM, AV1 without a hardware decoder): kept as it is (the web
//      view may still play it) with the exact reason in `problem` (Diagnostics), never a silent failure.
//  GalleryExport is the passthrough copy, also used by GalleryHLSFallback.swift; GalleryPlayable is the "it plays,
//  same length" check every rewrite passes before it replaces a file; GalleryVideoFacts reads a saved video's size,
//  length and frame rate (videoInfo, for the Downloads quality pill).
//

import AVFoundation
import CoreMedia
import Foundation
import VideoToolbox

enum GalleryExport {
    /// Copies `asset` into `out` without re-encoding (index first). False when the copy can't be made.
    static func passthrough(_ asset: AVAsset, to out: URL, type: AVFileType) async -> Bool {
        await passthroughProblem(asset, to: out, type: type) == nil
    }

    /// passthrough, answering nil when written, else AVFoundation's reason (GalleryDownloadFailure.describe keys).
    static func passthroughProblem(_ asset: AVAsset, to out: URL, type: AVFileType) async -> [String: String]? {
        try? FileManager.default.removeItem(at: out)
        guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetPassthrough) else {
            return ["error": "no passthrough export session for this video"]
        }
        session.shouldOptimizeForNetworkUse = true
        return await run(session, to: out, type: type)
    }

    /// Re-encodes `asset` to HEVC (the system's highest-quality HEVC preset) when a passthrough copy isn't possible.
    static func hevc(_ asset: AVAsset, to out: URL, type: AVFileType = .mp4) async -> Bool {
        await hevcProblem(asset, to: out, type: type) == nil
    }

    /// hevc, answering nil when written, else AVFoundation's reason.
    static func hevcProblem(_ asset: AVAsset, to out: URL, type: AVFileType = .mp4) async -> [String: String]? {
        try? FileManager.default.removeItem(at: out)
        guard let session = AVAssetExportSession(asset: asset, presetName: AVAssetExportPresetHEVCHighestQuality) else {
            return ["error": "no HEVC export session for this video"]
        }
        session.shouldOptimizeForNetworkUse = true
        return await run(session, to: out, type: type)
    }

    /// nil when the export finished; else its error.
    private static func run(_ session: AVAssetExportSession, to out: URL, type: AVFileType) async -> [String: String]? {
        if #available(iOS 18.0, *) {
            do {
                try await session.export(to: out, as: type)
                return nil
            } catch {
                try? FileManager.default.removeItem(at: out)
                return GalleryDownloadFailure.describe(error)
            }
        } else {
            session.outputURL = out
            session.outputFileType = type
            let box = ExportBox(session)
            await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
                box.session.exportAsynchronously { done.resume() }
            }
            if box.session.status == .completed { return nil }
            try? FileManager.default.removeItem(at: out)
            if let error = box.session.error { return GalleryDownloadFailure.describe(error) }
            return ["error": "export ended with status \(box.session.status.rawValue)"]
        }
    }
}

/// Lets the export session cross into its completion handler (it is only read after the export ended).
private final class ExportBox: @unchecked Sendable {
    let session: AVAssetExportSession

    init(_ session: AVAssetExportSession) {
        self.session = session
    }
}

enum GalleryPlayable {
    /// Opens a finished file the way the players will. `ok`: it loads as playable with at least one track; `detail`:
    /// what AVFoundation said (playable, track counts, length, file size) or its error (domain, code, text). The file
    /// needs a real extension (.mp4/.mov): AVFoundation picks the container by it, so a ".part" name never opens.
    static func probe(_ url: URL) async -> (ok: Bool, detail: [String: String]) {
        let asset = AVURLAsset(url: url)
        let size = ((try? FileManager.default.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? 0
        do {
            let playable = try await asset.load(.isPlayable)
            let pictures = try await asset.loadTracks(withMediaType: .video).count
            let sounds = try await asset.loadTracks(withMediaType: .audio).count
            let seconds = try await asset.load(.duration).seconds
            let detail = [
                "playable": playable ? "yes" : "no",
                "videoTracks": String(pictures),
                "audioTracks": String(sounds),
                "seconds": seconds.isFinite ? String(Int(seconds.rounded())) : "unknown",
                "fileBytes": String(size),
            ]
            return (playable && pictures + sounds > 0, detail)
        } catch {
            return (false, GalleryDownloadFailure.describe(error).merging(["fileBytes": String(size)]) { a, _ in a })
        }
    }

    /// The file loads as playable, has a picture and (when the original's length is known) the same length.
    static func check(_ url: URL, duration: Double) async -> Bool {
        let asset = AVURLAsset(url: url)
        guard let loaded = try? await asset.load(.isPlayable, .duration), loaded.0 else { return false }
        guard let tracks = try? await asset.loadTracks(withMediaType: .video), !tracks.isEmpty else { return false }
        guard duration.isFinite, duration > 0 else { return true }
        // 2 s or 2 %: a stream's picture and sound may end a second or so apart.
        return abs(loaded.1.seconds - duration) <= max(2.0, duration * 0.02)
    }
}

/// Joins a picture-only and a sound-only file (an HLS stream whose sound is a separate rendition, GalleryHLS.swift)
/// into one MP4 without re-encoding.
enum GalleryAudioMux {
    /// problem nil when `out` was written, has sound and plays to the picture's length; else what went wrong (for
    /// "Couldn't save: the stream's sound is a separate track and …"), with AVFoundation's error in `detail`.
    static func merge(video: URL, audio: URL, to out: URL) async -> (problem: String?, detail: [String: String]) {
        try? FileManager.default.removeItem(at: out)
        let pictureAsset = AVURLAsset(url: video)
        let soundAsset = AVURLAsset(url: audio)
        let picture: AVAssetTrack
        let sound: AVAssetTrack
        do {
            guard let found = try await pictureAsset.loadTracks(withMediaType: .video).first else { return ("its picture has no video track", [:]) }
            picture = found
        } catch {
            return ("its picture couldn't be read", GalleryDownloadFailure.describe(error))
        }
        do {
            guard let found = try await soundAsset.loadTracks(withMediaType: .audio).first else { return ("its sound has no audio track", [:]) }
            sound = found
        } catch {
            return ("its sound couldn't be read", GalleryDownloadFailure.describe(error))
        }
        guard let pictureRange = try? await picture.load(.timeRange), let soundRange = try? await sound.load(.timeRange) else {
            return ("the tracks' lengths couldn't be read", [:])
        }
        let transform = (try? await picture.load(.preferredTransform)) ?? .identity
        let composition = AVMutableComposition()
        guard let pictureTrack = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
              let soundTrack = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
        else { return ("the joined copy couldn't be set up", [:]) }
        do {
            try pictureTrack.insertTimeRange(pictureRange, of: picture, at: .zero)
            try soundTrack.insertTimeRange(soundRange, of: sound, at: .zero)
        } catch {
            return ("the tracks couldn't be joined (\(error.localizedDescription))", GalleryDownloadFailure.describe(error))
        }
        pictureTrack.preferredTransform = transform
        if let mp4Problem = await GalleryExport.passthroughProblem(composition, to: out, type: .mp4) {
            // Some sound formats (E-AC-3, ALAC…) pass through only into QuickTime: same bytes, .mov container.
            let mov = out.deletingPathExtension().appendingPathExtension("mov")
            if let movProblem = await GalleryExport.passthroughProblem(composition, to: mov, type: .mov) {
                var detail = mp4Problem
                for (key, value) in movProblem { detail["mov." + key] = value }
                return ("the joined copy couldn't be written (MP4 and MOV refused)", detail)
            }
            do {
                try FileManager.default.moveItem(at: mov, to: out)
            } catch {
                try? FileManager.default.removeItem(at: mov)
                return ("the joined copy couldn't be put in place (\(error.localizedDescription))", GalleryDownloadFailure.describe(error))
            }
        }
        let heard = try? await AVURLAsset(url: out).loadTracks(withMediaType: .audio)
        guard let heard, !heard.isEmpty else { return ("the copy came out silent", [:]) }
        guard await GalleryPlayable.check(out, duration: pictureRange.duration.seconds) else {
            return ("the joined copy doesn't play to its full length", (await GalleryPlayable.probe(out)).detail)
        }
        return (nil, [:])
    }
}

/// A saved video's encoded size, length and frame rate.
struct GalleryVideoFacts: Sendable {
    let width: Int
    let height: Int
    let duration: Double
    let fps: Double

    /// Reads GalleryDownloads/<id>/<name> (same address rules as the player's file addresses).
    static func read(id: String, name: String, completion: @escaping @Sendable (Result<GalleryVideoFacts, GalleryDownloadFailure>) -> Void) {
        guard let dir = try? GalleryDownloadStore.folder(for: id) else {
            return completion(.failure(GalleryDownloadFailure(message: "The downloads folder is unavailable", code: "UNAVAILABLE")))
        }
        let url: URL
        switch GalleryDownloadStore.playableFile(dir.appendingPathComponent(name, isDirectory: false)) {
        case .success(let found): url = found
        case .failure(let problem): return completion(.failure(problem))
        }
        Task {
            let asset = AVURLAsset(url: url)
            do {
                guard let video = try await asset.loadTracks(withMediaType: .video).first else {
                    return completion(.failure(GalleryDownloadFailure(message: "This file has no picture", code: "UNSUPPORTED")))
                }
                let (size, rate) = try await video.load(.naturalSize, .nominalFrameRate)
                let length = try await asset.load(.duration).seconds
                completion(.success(GalleryVideoFacts(width: Int(abs(size.width).rounded()), height: Int(abs(size.height).rounded()),
                                                      duration: length, fps: Double(rate))))
            } catch {
                completion(.failure(GalleryDownloadFailure(message: "This video can't be read (\(error.localizedDescription))", code: "UNSUPPORTED")))
            }
        }
    }
}

/// The top-level layout of an MP4/MOV file (read from the box headers only).
struct MP4Layout: Sendable {
    let fragmented: Bool
    let moovFirst: Bool

    static func read(_ url: URL) -> MP4Layout? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        let size = (try? handle.seekToEnd()) ?? 0
        var offset: UInt64 = 0
        var sawMoov = false
        var sawMdat = false
        var moovFirst = false
        var fragmented = false
        for _ in 0 ..< 10_000 {
            guard offset + 8 <= size else { break }
            guard (try? handle.seek(toOffset: offset)) != nil, let head = try? handle.read(upToCount: 16), head.count >= 8 else { return nil }
            let bytes = [UInt8](head)
            var length = UInt64(bytes[0]) << 24 | UInt64(bytes[1]) << 16 | UInt64(bytes[2]) << 8 | UInt64(bytes[3])
            let type = String(bytes: bytes[4 ..< 8], encoding: .isoLatin1) ?? ""
            if length == 1, bytes.count >= 16 {
                length = bytes[8 ..< 16].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
            } else if length == 0 {
                length = size - offset
            }
            guard length >= 8 else { return nil }
            switch type {
            case "moov":
                if !sawMdat { moovFirst = true }
                sawMoov = true
            case "mdat": sawMdat = true
            case "moof": fragmented = true
            default: break
            }
            offset += length
        }
        return sawMoov ? MP4Layout(fragmented: fragmented, moovFirst: moovFirst) : nil
    }
}

enum GalleryNormalize {
    private static let videoExtensions: Set<String> = ["mp4", "m4v", "mov", "webm", "mkv"]
    private static let goodVideo: Set<FourCharCode> = [kCMVideoCodecType_H264, kCMVideoCodecType_HEVC]
    /// 'av01'.
    private static let av1 = FourCharCode(0x6176_3031)
    private static let goodAudio: Set<FourCharCode> = [
        kAudioFormatMPEG4AAC, kAudioFormatMPEG4AAC_HE, kAudioFormatMPEG4AAC_HE_V2, kAudioFormatAC3, kAudioFormatEnhancedAC3,
        kAudioFormatMPEGLayer3, kAudioFormatAppleLossless, kAudioFormatLinearPCM,
    ]

    /// Checks each saved video; returns the files updated.
    static func run(_ files: [GalleryDownloadedFile]) async -> [GalleryDownloadedFile] {
        var out = files
        for index in out.indices {
            let file = out[index]
            guard videoExtensions.contains((file.name as NSString).pathExtension.lowercased()) else { continue }
            out[index] = await check(file)
        }
        return out
    }

    private static func fourCC(_ code: FourCharCode) -> String {
        let bytes = [UInt8((code >> 24) & 0xFF), UInt8((code >> 16) & 0xFF), UInt8((code >> 8) & 0xFF), UInt8(code & 0xFF)]
        return String(bytes: bytes, encoding: .isoLatin1)?.trimmingCharacters(in: .whitespaces) ?? "?"
    }

    private static func check(_ file: GalleryDownloadedFile) async -> GalleryDownloadedFile {
        var result = file
        let url = URL(fileURLWithPath: file.path)
        // An HEVC file tagged 'hev1' is renamed to 'hvc1' first (the iPhone's players refuse 'hev1'; moov only).
        if ["mp4", "m4v", "mov"].contains(url.pathExtension.lowercased()) { _ = try? RetagPatch.patchMP4File(at: url) }
        let asset = AVURLAsset(url: url)
        let playable = (try? await asset.load(.isPlayable)) ?? false
        let video = try? await asset.loadTracks(withMediaType: .video).first
        let audio = try? await asset.loadTracks(withMediaType: .audio).first
        guard playable, let video else {
            result.problem = undecodable(url) ?? "This video's format can't be read on this iPhone"
            return result
        }
        let videoCodec = await subtype(video)
        var audioCodec: FourCharCode?
        if let audio { audioCodec = await subtype(audio) }
        if videoCodec == av1 && !VTIsHardwareDecodeSupported(av1) {
            result.problem = "AV1 video: this iPhone has no AV1 decoder (needs an A17 Pro or newer)"
            return result
        }
        let videoOK = videoCodec.map { goodVideo.contains($0) || $0 == av1 } ?? false
        let audioOK = audioCodec.map { goodAudio.contains($0) } ?? true
        if !videoOK || !audioOK {
            let picture = videoCodec.map(fourCC) ?? "unknown"
            let sound = audioCodec.map(fourCC) ?? "none"
            return await convert(result, asset: asset, codecs: "picture \(picture), sound \(sound)")
        }
        guard let layout = MP4Layout.read(url), layout.fragmented || !layout.moovFirst else { return result }
        return await indexFirst(result, asset: asset)
    }

    private static func subtype(_ track: AVAssetTrack) async -> FourCharCode? {
        guard let format = try? await track.load(.formatDescriptions).first else { return nil }
        return CMFormatDescriptionGetMediaSubType(format)
    }

    /// Rewrites a fragmented or index-last file with its index first; the original stays unless the copy verifies.
    private static func indexFirst(_ file: GalleryDownloadedFile, asset: AVURLAsset) async -> GalleryDownloadedFile {
        var result = file
        let url = URL(fileURLWithPath: file.path)
        let type: AVFileType = (file.name as NSString).pathExtension.lowercased() == "mov" ? .mov : .mp4
        let temp = url.deletingLastPathComponent().appendingPathComponent(".\(file.name).remux.\(type == .mov ? "mov" : "mp4")", isDirectory: false)
        let length = (try? await asset.load(.duration))?.seconds ?? 0
        guard await GalleryExport.passthrough(asset, to: temp, type: type), await GalleryPlayable.check(temp, duration: length) else {
            try? FileManager.default.removeItem(at: temp)
            return result
        }
        let fm = FileManager.default
        do {
            _ = try fm.replaceItemAt(url, withItemAt: temp)
        } catch {
            try? fm.removeItem(at: temp)
            return result
        }
        try? fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: url.path)
        result.bytes = ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? file.bytes
        return result
    }

    /// Re-encodes a video in a codec the iPhone plays badly to HEVC at the same size; swapped in only once it plays with
    /// the same length (else the original stays, with the reason in `problem`).
    private static func convert(_ file: GalleryDownloadedFile, asset: AVURLAsset, codecs: String) async -> GalleryDownloadedFile {
        var result = file
        let url = URL(fileURLWithPath: file.path)
        let type: AVFileType = (file.name as NSString).pathExtension.lowercased() == "mov" ? .mov : .mp4
        let temp = url.deletingLastPathComponent().appendingPathComponent(".\(file.name).convert.\(type == .mov ? "mov" : "mp4")", isDirectory: false)
        let length = (try? await asset.load(.duration))?.seconds ?? 0
        let fm = FileManager.default
        guard await GalleryExport.hevc(asset, to: temp, type: type), await GalleryPlayable.check(temp, duration: length),
              (try? fm.replaceItemAt(url, withItemAt: temp)) != nil
        else {
            try? fm.removeItem(at: temp)
            result.problem = "Plays in its own format (\(codecs)): converting to HEVC failed"
            return result
        }
        try? fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: url.path)
        result.bytes = ((try? fm.attributesOfItem(atPath: url.path))?[.size] as? NSNumber)?.int64Value ?? file.bytes
        return result
    }

    /// The exact reason a file can't be decoded on iOS, from its first bytes (WebM/Matroska codec ids), else nil.
    static func undecodable(_ url: URL) -> String? {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 64 * 1024), head.count >= 4 else { return nil }
        let bytes = [UInt8](head)
        guard bytes.starts(with: [0x1A, 0x45, 0xDF, 0xA3]) else { return nil } // EBML: WebM / Matroska
        let text = String(bytes: bytes, encoding: .isoLatin1) ?? ""
        if text.contains("V_VP9") { return "VP9 video: needs a software decoder" }
        if text.contains("V_VP8") { return "VP8 video: needs a software decoder" }
        if text.contains("V_AV1") { return "AV1 video in WebM: needs a software decoder" }
        return "WebM/Matroska video: iOS has no decoder for it"
    }
}
