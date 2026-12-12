//
//  GalleryMP4Mux.swift — writes one plain MP4 (ftyp, a 64-bit mdat, moov at the end) from H.264 / HEVC access units
//  and AAC / MPEG / AC-3 / E-AC-3 audio frames that GalleryTSDemux.swift pulls out of an HLS stream's MPEG-TS segments
//  (HEVC as 'hvc1', the form the iPhone's players accept; AC-3 as 'ac-3' + dac3, E-AC-3 as 'ec-3' + dec3). Nothing is
//  re-encoded: the samples are copied as they are, so the file plays in the web view's <video> and the native player
//  like any downloaded MP4. Sample data goes straight to disk a segment at a time; only the sample tables stay in
//  memory. The same algorithm was checked on the PC against ffmpeg-made streams (frame counts, clean decode, A/V
//  offset to the millisecond, a 33-bit timestamp wrap).
//

import Foundation

/// Big-endian box builder for the small header boxes (sample data never passes through it).
struct MP4BoxWriter {
    private(set) var data = Data()

    mutating func u8(_ v: UInt8) { data.append(v) }
    mutating func u16(_ v: UInt16) { data.append(contentsOf: [UInt8(v >> 8), UInt8(v & 0xFF)]) }
    mutating func u32(_ v: UInt32) {
        data.append(contentsOf: [UInt8(v >> 24), UInt8((v >> 16) & 0xFF), UInt8((v >> 8) & 0xFF), UInt8(v & 0xFF)])
    }
    mutating func u64(_ v: UInt64) {
        u32(UInt32(v >> 32))
        u32(UInt32(v & 0xFFFF_FFFF))
    }
    mutating func bytes(_ b: [UInt8]) { data.append(contentsOf: b) }
    mutating func ascii(_ s: String) { data.append(contentsOf: Array(s.utf8)) }
    mutating func zeros(_ n: Int) { data.append(contentsOf: [UInt8](repeating: 0, count: n)) }
    mutating func raw(_ d: Data) { data.append(d) }

    mutating func box(_ type: String, _ body: (inout MP4BoxWriter) -> Void) {
        var inner = MP4BoxWriter()
        body(&inner)
        u32(UInt32(inner.data.count + 8))
        ascii(type)
        data.append(inner.data)
    }

    mutating func full(_ type: String, version: UInt8 = 0, flags: UInt32 = 0, _ body: (inout MP4BoxWriter) -> Void) {
        var inner = MP4BoxWriter()
        inner.u32((UInt32(version) << 24) | flags)
        body(&inner)
        u32(UInt32(inner.data.count + 8))
        ascii(type)
        data.append(inner.data)
    }
}

enum MP4VideoCodec {
    case avc
    case hevc
}

enum MP4AudioCodec {
    /// AAC or MPEG audio, described by an esds box.
    case mpeg
    case ac3
    case eac3
}

struct MP4VideoInfo {
    let sps: [UInt8]
    let pps: [UInt8]
    let width: Int
    let height: Int
    let profile: UInt8
    let chroma: Int
    let depthLuma: Int
    let depthChroma: Int
    var codec: MP4VideoCodec = .avc
    /// The whole avcC / hvcC record when CoreMedia made it (GalleryTSCodecs.swift); nil: avcC built from the fields.
    var record: [UInt8]?
}

struct MP4AudioInfo {
    let rate: Int
    let channels: Int
    /// MPEG-4 object type indication: 0x40 AAC, 0x6B MPEG-1 audio, 0x69 MPEG-2 audio (unused for AC-3 / E-AC-3).
    let oti: UInt8
    /// AudioSpecificConfig (AAC only).
    let asc: [UInt8]?
    var codec: MP4AudioCodec = .mpeg
    /// The dac3 / dec3 record body (AC-3 / E-AC-3 only).
    var record: [UInt8]?
}

private struct MP4Chunk {
    let offset: UInt64
    let count: Int
}

/// One track's sample sizes, chunk list and the bytes waiting to be written as its next chunk.
private struct MP4Track {
    var sizes: [UInt32] = []
    var chunks: [MP4Chunk] = []
    var pending = Data()
    var pendingCount = 0
}

final class MP4Muxer {
    private static let matrix: [UInt32] = [0x0001_0000, 0, 0, 0, 0x0001_0000, 0, 0, 0, 0x4000_0000]
    /// A track's waiting bytes are written once they pass this, even mid-segment.
    private static let chunkBytes = 32 * 1024 * 1024
    static let wrap: Int64 = 1 << 33

    private let handle: FileHandle
    private let limit: UInt64
    private var offset: UInt64 = 0
    private var mdatStart: UInt64 = 0
    private var closed = false
    private(set) var video: MP4VideoInfo?
    private(set) var audio: MP4AudioInfo?
    private var videoTrack = MP4Track()
    private var audioTrack = MP4Track()
    private var dts: [Int64] = []
    private var pts: [Int64] = []
    private var keys: [UInt32] = []
    private var audioDurations: [UInt32] = []
    private var audioFirstPts: Int64?

    /// Creates `url` (replacing it) and writes ftyp + the mdat header. Throws GalleryDownloadFailure.
    init(url: URL, limit: Int64) throws {
        let fm = FileManager.default
        if fm.fileExists(atPath: url.path) { try? fm.removeItem(at: url) }
        guard fm.createFile(atPath: url.path, contents: nil, attributes: GalleryDownloadStore.protection) else {
            throw GalleryDownloadFailure(message: "The video could not be saved (no file)", code: "SAVE_FAILED")
        }
        do {
            handle = try FileHandle(forWritingTo: url)
        } catch {
            throw GalleryDownloadFailure(message: "The video could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
        self.limit = UInt64(max(0, limit))
        var head = MP4BoxWriter()
        head.box("ftyp") { w in
            w.ascii("isom")
            w.u32(0x200)
            w.ascii("isomiso2avc1mp41")
        }
        head.u32(1) // size 1: the 64-bit size follows the type
        head.ascii("mdat")
        head.u64(0)
        try write(head.data)
        mdatStart = offset - 16
    }

    /// 33-bit MPEG timestamps keep counting past the wrap.
    static func unwrap(_ ts: Int64, near ref: Int64?) -> Int64 {
        guard let ref else { return ts }
        var t = ts
        while t < ref - (wrap >> 1) { t += wrap }
        while t > ref + (wrap >> 1) { t -= wrap }
        return t
    }

    func setVideo(_ info: MP4VideoInfo) {
        if video == nil { video = info }
    }

    func setAudio(_ info: MP4AudioInfo) {
        if audio == nil { audio = info }
    }

    /// The presentation time of the first audio frame (90 kHz).
    func noteAudioStart(_ ts: Int64) {
        if audioFirstPts == nil { audioFirstPts = ts }
    }

    /// One H.264 access unit in length-prefixed form; times in 90 kHz.
    func addVideo(_ sample: [UInt8], dts rawDts: Int64, pts rawPts: Int64, key: Bool) throws {
        let d = Self.unwrap(rawDts, near: dts.last)
        let p = Self.unwrap(rawPts, near: d)
        if key { keys.append(UInt32(dts.count + 1)) }
        dts.append(d)
        pts.append(p)
        videoTrack.sizes.append(UInt32(sample.count))
        videoTrack.pending.append(contentsOf: sample)
        videoTrack.pendingCount += 1
        if videoTrack.pending.count > Self.chunkBytes { try flush() }
    }

    /// One audio frame (AAC without its ADTS header, or a whole MPEG audio frame) lasting `samples` samples.
    func addAudio(_ frame: ArraySlice<UInt8>, samples: Int) throws {
        audioTrack.sizes.append(UInt32(frame.count))
        audioDurations.append(UInt32(samples))
        audioTrack.pending.append(contentsOf: frame)
        audioTrack.pendingCount += 1
        if audioTrack.pending.count > Self.chunkBytes { try flush() }
    }

    /// Writes each track's waiting samples as one chunk (video first).
    func flush() throws {
        if videoTrack.pendingCount > 0 {
            videoTrack.chunks.append(MP4Chunk(offset: offset, count: videoTrack.pendingCount))
            let bytes = videoTrack.pending
            videoTrack.pending = Data()
            videoTrack.pendingCount = 0
            try write(bytes)
        }
        if audioTrack.pendingCount > 0 {
            audioTrack.chunks.append(MP4Chunk(offset: offset, count: audioTrack.pendingCount))
            let bytes = audioTrack.pending
            audioTrack.pending = Data()
            audioTrack.pendingCount = 0
            try write(bytes)
        }
    }

    private func write(_ bytes: Data) throws {
        do {
            try handle.write(contentsOf: bytes)
        } catch {
            throw GalleryDownloadFailure(message: "The video could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
        offset += UInt64(bytes.count)
        if offset > limit { throw GalleryDownloadFailure(message: "This video is larger than 4 GB and can't be downloaded.", code: "TOO_LARGE") }
    }

    /// Closes the file without finishing it (the caller deletes it).
    func abort() {
        guard !closed else { return }
        closed = true
        try? handle.close()
    }

    /// Writes the last chunks, the real mdat size and the moov, then closes the file.
    func finish() throws {
        try flush()
        let hasVideo = video != nil && !dts.isEmpty
        let hasAudio = audio != nil && !audioDurations.isEmpty
        guard hasVideo || hasAudio else {
            throw GalleryDownloadFailure(message: "This video's format can't be saved yet.", code: "UNSUPPORTED")
        }
        let end = offset
        var size = MP4BoxWriter()
        size.u64(end - mdatStart)
        do {
            try handle.seek(toOffset: mdatStart + 8)
            try handle.write(contentsOf: size.data)
            try handle.seek(toOffset: end)
        } catch {
            throw GalleryDownloadFailure(message: "The video could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
        try write(movie(hasVideo: hasVideo, hasAudio: hasAudio))
        closed = true
        do {
            try handle.close()
        } catch {
            throw GalleryDownloadFailure(message: "The video could not be saved (\(error.localizedDescription))", code: "SAVE_FAILED")
        }
    }

    // MARK: moov

    /// Each video sample lasts until the next one's decode time; a broken step reuses the last good one.
    private func videoDurations() -> [UInt32] {
        var out: [UInt32] = []
        out.reserveCapacity(dts.count)
        var lastGood: Int64 = 3000
        for i in dts.indices {
            if i + 1 < dts.count {
                let step = dts[i + 1] - dts[i]
                if step > 0 && step < 900_000 { lastGood = step }
            }
            out.append(UInt32(lastGood))
        }
        return out
    }

    private static func toMovie(_ t90: Int64) -> UInt32 {
        UInt32(clamping: max(0, (t90 + 45) / 90))
    }

    private func movie(hasVideo: Bool, hasAudio: Bool) -> Data {
        let vDurations = hasVideo ? videoDurations() : []
        let vMedia = vDurations.reduce(Int64(0)) { $0 + Int64($1) }
        // The first presentation time, from the opening samples only (B-frame reordering reaches a few frames): a
        // stream whose clock restarts later (#EXT-X-DISCONTINUITY) must not pull the start back and shift the sound.
        let minPts = pts.prefix(64).min() ?? 0
        let firstDts = dts.first ?? 0
        let aMedia = audioDurations.reduce(Int64(0)) { $0 + Int64($1) }
        let aRate = Int64(max(1, audio?.rate ?? 1))
        let vStart = minPts
        let aStart = audioFirstPts.map { Self.unwrap($0, near: dts.first) } ?? (hasVideo ? vStart : 0)
        let base = min(hasVideo ? vStart : Int64.max, hasAudio ? aStart : Int64.max)
        let vEmpty = hasVideo ? Self.toMovie(vStart - base) : 0
        let vLength = Self.toMovie(vMedia)
        let aEmpty = hasAudio ? Self.toMovie(aStart - base) : 0
        let aLength = UInt32(clamping: aMedia * 1000 / aRate)
        let total = max(hasVideo ? vEmpty + vLength : 0, hasAudio ? aEmpty + aLength : 0)
        var w = MP4BoxWriter()
        w.box("moov") { m in
            m.full("mvhd") { x in
                x.u32(0)
                x.u32(0)
                x.u32(1000)
                x.u32(total)
                x.u32(0x0001_0000)
                x.u16(0x0100)
                x.zeros(10)
                for n in Self.matrix { x.u32(n) }
                x.zeros(24)
                x.u32(3)
            }
            if hasVideo {
                let head = MP4TrakHead(id: 1, sound: false, empty: vEmpty, length: vLength, mediaTime: UInt32(clamping: max(0, minPts - firstDts)),
                                       timescale: 90_000, mediaLength: UInt32(clamping: vMedia))
                trak(&m, head) { stbl in
                    videoTables(&stbl, durations: vDurations)
                }
            }
            if hasAudio {
                let head = MP4TrakHead(id: 2, sound: true, empty: aEmpty, length: aLength, mediaTime: 0,
                                       timescale: UInt32(aRate), mediaLength: UInt32(clamping: aMedia))
                trak(&m, head) { stbl in
                    audioTables(&stbl)
                }
            }
        }
        return w.data
    }

    private func trak(_ w: inout MP4BoxWriter, _ head: MP4TrakHead, tables: (inout MP4BoxWriter) -> Void) {
        let sound = head.sound
        let edit = head
        var t = MP4BoxWriter()
        t.full("tkhd", flags: 3) { x in
            x.u32(0)
            x.u32(0)
            x.u32(head.id)
            x.u32(0)
            x.u32(edit.empty + edit.length)
            x.zeros(8)
            x.u16(0)
            x.u16(sound ? 1 : 0)
            x.u16(sound ? 0x0100 : 0)
            x.u16(0)
            for n in Self.matrix { x.u32(n) }
            x.u32(sound ? 0 : UInt32(clamping: (video?.width ?? 0) << 16))
            x.u32(sound ? 0 : UInt32(clamping: (video?.height ?? 0) << 16))
        }
        t.box("edts") { e in
            e.full("elst") { x in
                x.u32(edit.empty > 0 ? 2 : 1)
                if edit.empty > 0 {
                    x.u32(edit.empty)
                    x.u32(0xFFFF_FFFF)
                    x.u32(0x0001_0000)
                }
                x.u32(edit.length)
                x.u32(edit.mediaTime)
                x.u32(0x0001_0000)
            }
        }
        var minf = MP4BoxWriter()
        if sound {
            minf.full("smhd") { x in x.zeros(4) }
        } else {
            minf.full("vmhd", flags: 1) { x in x.zeros(8) }
        }
        minf.box("dinf") { d in
            d.full("dref") { x in
                x.u32(1)
                x.full("url ", flags: 1) { _ in }
            }
        }
        var stbl = MP4BoxWriter()
        tables(&stbl)
        minf.box("stbl") { s in s.raw(stbl.data) }
        t.box("mdia") { md in
            md.full("mdhd") { x in
                x.u32(0)
                x.u32(0)
                x.u32(head.timescale)
                x.u32(head.mediaLength)
                x.u16(0x55C4) // "und"
                x.u16(0)
            }
            md.full("hdlr") { x in
                x.u32(0)
                x.ascii(sound ? "soun" : "vide")
                x.zeros(12)
                x.ascii(sound ? "SoundHandler" : "VideoHandler")
                x.u8(0)
            }
            md.box("minf") { m in m.raw(minf.data) }
        }
        w.box("trak") { x in x.raw(t.data) }
    }

    private func videoTables(_ w: inout MP4BoxWriter, durations: [UInt32]) {
        guard let info = video else { return }
        w.full("stsd") { x in
            x.u32(1)
            x.box(info.codec == .hevc ? "hvc1" : "avc1") { e in
                e.zeros(6)
                e.u16(1)
                e.zeros(16)
                e.u16(UInt16(clamping: info.width))
                e.u16(UInt16(clamping: info.height))
                e.u32(0x0048_0000)
                e.u32(0x0048_0000)
                e.u32(0)
                e.u16(1)
                e.zeros(32)
                e.u16(0x18)
                e.u16(0xFFFF)
                if info.codec == .hevc {
                    e.box("hvcC") { c in c.bytes(info.record ?? []) }
                } else if let record = info.record {
                    e.box("avcC") { c in c.bytes(record) }
                } else {
                    e.box("avcC") { c in MP4Tables.avcC(&c, info) }
                }
            }
        }
        MP4Tables.stts(&w, durations)
        var offsets: [UInt32] = []
        offsets.reserveCapacity(pts.count)
        for i in pts.indices { offsets.append(UInt32(clamping: max(0, pts[i] - dts[i]))) }
        if offsets.contains(where: { $0 != 0 }) {
            let list = MP4Tables.runs(offsets)
            w.full("ctts") { x in
                x.u32(UInt32(list.count))
                for run in list {
                    x.u32(run.count)
                    x.u32(run.value)
                }
            }
        }
        if keys.count < dts.count {
            w.full("stss") { x in
                x.u32(UInt32(keys.count))
                for k in keys { x.u32(k) }
            }
        }
        MP4Tables.sampleTables(&w, track: videoTrack)
    }

    private func audioTables(_ w: inout MP4BoxWriter) {
        guard let info = audio else { return }
        w.full("stsd") { x in
            x.u32(1)
            let entry = info.codec == .ac3 ? "ac-3" : info.codec == .eac3 ? "ec-3" : "mp4a"
            x.box(entry) { e in
                e.zeros(6)
                e.u16(1)
                e.zeros(8)
                // AC-3 / E-AC-3 entries carry 2 here (the real layout is in dac3 / dec3).
                e.u16(info.codec != .mpeg ? 2 : UInt16(info.channels > 0 ? info.channels : 2))
                e.u16(16)
                e.u16(0)
                e.u16(0)
                e.u32(UInt32(clamping: info.rate << 16))
                switch info.codec {
                case .mpeg: e.full("esds") { d in MP4Tables.esds(&d, info) }
                case .ac3: e.box("dac3") { d in d.bytes(info.record ?? []) }
                case .eac3: e.box("dec3") { d in d.bytes(info.record ?? []) }
                }
            }
        }
        MP4Tables.stts(&w, audioDurations)
        MP4Tables.sampleTables(&w, track: audioTrack)
    }
}

/// One track's header values: its edit list (movie time in ms) and media timescale/length.
private struct MP4TrakHead {
    let id: UInt32
    let sound: Bool
    /// Movie time (ms) before the track starts.
    let empty: UInt32
    let length: UInt32
    /// Media time the track's presentation starts at (the first sample's composition offset for video).
    let mediaTime: UInt32
    let timescale: UInt32
    let mediaLength: UInt32
}

/// The sample-table and codec boxes of MP4Muxer's moov.
private enum MP4Tables {
    static func runs(_ values: [UInt32]) -> [(count: UInt32, value: UInt32)] {
        var out: [(count: UInt32, value: UInt32)] = []
        for v in values {
            if let last = out.last, last.value == v {
                out[out.count - 1].count += 1
            } else {
                out.append((count: 1, value: v))
            }
        }
        return out
    }

    static func sampleTables(_ w: inout MP4BoxWriter, track: MP4Track) {
        w.full("stsz") { x in
            x.u32(0)
            x.u32(UInt32(track.sizes.count))
            for s in track.sizes { x.u32(s) }
        }
        var stsc: [(first: UInt32, count: UInt32)] = []
        for (i, chunk) in track.chunks.enumerated() where stsc.last?.count != UInt32(chunk.count) {
            stsc.append((first: UInt32(i + 1), count: UInt32(chunk.count)))
        }
        w.full("stsc") { x in
            x.u32(UInt32(stsc.count))
            for run in stsc {
                x.u32(run.first)
                x.u32(run.count)
                x.u32(1)
            }
        }
        w.full("co64") { x in
            x.u32(UInt32(track.chunks.count))
            for chunk in track.chunks { x.u64(chunk.offset) }
        }
    }

    static func stts(_ w: inout MP4BoxWriter, _ durations: [UInt32]) {
        let list = runs(durations)
        w.full("stts") { x in
            x.u32(UInt32(list.count))
            for run in list {
                x.u32(run.count)
                x.u32(run.value)
            }
        }
    }

    static func avcC(_ c: inout MP4BoxWriter, _ info: MP4VideoInfo) {
        c.u8(1)
        c.u8(info.sps.count > 1 ? info.sps[1] : info.profile)
        c.u8(info.sps.count > 2 ? info.sps[2] : 0)
        c.u8(info.sps.count > 3 ? info.sps[3] : 0)
        c.u8(0xFF) // 4-byte NAL lengths
        c.u8(0xE1) // one SPS
        c.u16(UInt16(info.sps.count))
        c.bytes(info.sps)
        c.u8(1)
        c.u16(UInt16(info.pps.count))
        c.bytes(info.pps)
        if [100, 110, 122, 244].contains(info.profile) {
            c.u8(0xFC | UInt8(info.chroma & 3))
            c.u8(0xF8 | UInt8((info.depthLuma - 8) & 7))
            c.u8(0xF8 | UInt8((info.depthChroma - 8) & 7))
            c.u8(0)
        }
    }

    static func esds(_ d: inout MP4BoxWriter, _ info: MP4AudioInfo) {
        let ascLength = info.asc.map { 2 + $0.count } ?? 0
        let config = 13 + ascLength
        d.u8(3) // ES_Descriptor
        d.u8(UInt8(3 + 2 + config + 3))
        d.u16(0)
        d.u8(0)
        d.u8(4) // DecoderConfigDescriptor
        d.u8(UInt8(config))
        d.u8(info.oti)
        d.u8(0x15) // audio stream
        d.zeros(3)
        d.u32(0)
        d.u32(0)
        if let asc = info.asc {
            d.u8(5) // DecoderSpecificInfo
            d.u8(UInt8(asc.count))
            d.bytes(asc)
        }
        d.u8(6) // SLConfigDescriptor
        d.u8(1)
        d.u8(2)
    }
}
