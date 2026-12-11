//
//  GalleryTSDemux.swift — reads the MPEG-TS segments of an HLS stream (fed one after another) and hands the video
//  access units and audio frames to MP4Muxer (GalleryMP4Mux.swift): PAT → PMT → the first H.264 or HEVC stream and the
//  first AAC (ADTS), MPEG audio (MP3), AC-3 or E-AC-3 stream (stream types 0x81 / 0x87, or 0x06 with a DVB AC-3 /
//  E-AC-3 descriptor), PES packets with their 90 kHz times. Codec details: GalleryTSCodecs.swift. Only LATM AAC
//  without another audio track is refused with UNSUPPORTED (GalleryHLS then tries AVFoundation, GalleryHLSFallback).
//  GalleryHLS.swift drives it.
//

import Foundation

/// The demuxer and muxer for one saved video.
final class TSRemux {
    private let muxer: MP4Muxer
    private let demuxer: TSDemuxer

    init(output: URL, limit: Int64) throws {
        muxer = try MP4Muxer(url: output, limit: limit)
        demuxer = TSDemuxer(muxer: muxer)
    }

    /// One whole segment; its samples are written as one chunk per track.
    func feed(_ data: Data) throws {
        try demuxer.feed(data)
        try muxer.flush()
    }

    func finish() throws {
        try demuxer.finish()
        try muxer.finish()
    }

    func abort() {
        muxer.abort()
    }
}

private struct PESHeader {
    let pts: Int64?
    let dts: Int64?
    let start: Int
}

final class TSDemuxer {
    private static let packetSize = 188
    private let muxer: MP4Muxer
    private var carry: [UInt8] = []
    private var pmtPid = -1
    private var videoPid = -1
    private var audioPid = -1
    private var audioType: UInt8 = 0
    private var hevc = false
    private var videoPES: [UInt8]?
    private var audioPES: [UInt8]?
    /// VPS (HEVC only), SPS, PPS: the first of each.
    private var sets: [[UInt8]?] = [nil, nil, nil]
    private var eac3 = EAC3Joiner()
    private var started = false
    private var audioBuffer: [UInt8] = []
    private var sawAudioTime = false

    init(muxer: MP4Muxer) {
        self.muxer = muxer
    }

    func feed(_ data: Data) throws {
        var bytes = carry
        bytes.append(contentsOf: data)
        let size = Self.packetSize
        let count = bytes.count
        var i = 0
        while i + size <= count {
            // In sync when this byte and the next packet's first byte are both 0x47.
            if bytes[i] != 0x47 || (i + size < count && bytes[i + size] != 0x47) {
                i += 1
                continue
            }
            try packet(bytes, at: i)
            i += size
        }
        carry = Array(bytes[i...])
    }

    func finish() throws {
        try flushVideo()
        try flushAudio()
        if audioType == 0x87, let last = eac3.flush() { try addEAC3(last.bytes, samples: last.samples) }
    }

    private static func pid(_ b: [UInt8], _ o: Int) -> Int {
        (Int(b[o] & 0x1F) << 8) | Int(b[o + 1])
    }

    private func packet(_ b: [UInt8], at i: Int) throws {
        let pid = Self.pid(b, i + 1)
        let unitStart = (b[i + 1] & 0x40) != 0
        let control = (b[i + 3] >> 4) & 3
        let end = i + Self.packetSize
        var p = i + 4
        if (control & 2) != 0 { p += 1 + Int(b[p]) }
        guard (control & 1) != 0, p < end else { return }
        if pid == 0 {
            if unitStart { pat(b, p, end) }
        } else if pid == pmtPid {
            if unitStart, videoPid < 0, audioPid < 0 { try pmt(b, p, end) }
        } else if pid == videoPid {
            if unitStart {
                try flushVideo()
                videoPES = Array(b[p ..< end])
            } else {
                videoPES?.append(contentsOf: b[p ..< end])
            }
        } else if pid == audioPid {
            if unitStart {
                try flushAudio()
                audioPES = Array(b[p ..< end])
            } else {
                audioPES?.append(contentsOf: b[p ..< end])
            }
        }
    }

    /// The first program's PMT pid.
    private func pat(_ b: [UInt8], _ p: Int, _ end: Int) {
        let s = p + 1 + Int(b[p])
        guard s + 8 <= end, b[s] == 0 else { return }
        let sectionEnd = min(end, s + 3 + ((Int(b[s + 1] & 0x0F) << 8) | Int(b[s + 2])) - 4)
        var q = s + 8
        while q + 4 <= sectionEnd {
            let program = (Int(b[q]) << 8) | Int(b[q + 1])
            if program != 0 {
                pmtPid = Self.pid(b, q + 2)
                return
            }
            q += 4
        }
    }

    private func pmt(_ b: [UInt8], _ p: Int, _ end: Int) throws {
        let s = p + 1 + Int(b[p])
        guard s + 12 <= end, b[s] == 2 else { return }
        let sectionEnd = min(end, s + 3 + ((Int(b[s + 1] & 0x0F) << 8) | Int(b[s + 2])) - 4)
        var q = s + 12 + ((Int(b[s + 10] & 0x0F) << 8) | Int(b[s + 11]))
        var latm = false
        while q + 5 <= sectionEnd {
            var type = b[q]
            let pid = Self.pid(b, q + 1)
            let infoLength = (Int(b[q + 3] & 0x0F) << 8) | Int(b[q + 4])
            if type == 0x06 { type = Self.dolbyDescriptor(b, from: q + 5, to: min(sectionEnd, q + 5 + infoLength)) ?? type }
            if videoPid < 0 && (type == 0x1B || type == 0x24) {
                videoPid = pid
                hevc = type == 0x24
            } else if audioPid < 0 && [0x0F, 0x03, 0x04, 0x81, 0x87].contains(type) {
                audioPid = pid
                audioType = type
            } else if type == 0x11 {
                latm = true
            }
            q += 5 + infoLength
        }
        if audioPid < 0 && latm {
            throw GalleryDownloadFailure(message: "This video's format can't be saved yet (LATM AAC sound).", code: "UNSUPPORTED")
        }
    }

    /// 0x81 / 0x87 for a private-data stream carrying a DVB AC-3 (tag 0x6A) or E-AC-3 (0x7A) descriptor.
    private static func dolbyDescriptor(_ b: [UInt8], from start: Int, to end: Int) -> UInt8? {
        var d = start
        while d + 2 <= end {
            if b[d] == 0x6A { return 0x81 }
            if b[d] == 0x7A { return 0x87 }
            d += 2 + Int(b[d + 1])
        }
        return nil
    }

    private static func timestamp(_ b: [UInt8], _ o: Int) -> Int64 {
        let high = Int64((b[o] >> 1) & 7) << 30
        let mid = (Int64(b[o + 1]) << 22) | (Int64(b[o + 2] >> 1) << 15)
        let low = (Int64(b[o + 3]) << 7) | Int64(b[o + 4] >> 1)
        return high | mid | low
    }

    private static func header(_ b: [UInt8]) -> PESHeader? {
        guard b.count >= 9, b[0] == 0, b[1] == 0, b[2] == 1 else { return nil }
        let flags = b[7]
        let length = Int(b[8])
        guard 9 + length <= b.count else { return nil }
        let pts = (flags & 0x80) != 0 && length >= 5 ? timestamp(b, 9) : nil
        let dts = (flags & 0x40) != 0 && length >= 10 ? timestamp(b, 14) : pts
        return PESHeader(pts: pts, dts: dts, start: 9 + length)
    }

    private func flushVideo() throws {
        guard let b = videoPES else { return }
        videoPES = nil
        guard let head = Self.header(b), let pts = head.pts else { return }
        try video(b, from: head.start, pts: pts, dts: head.dts ?? pts)
    }

    private func flushAudio() throws {
        guard let b = audioPES else { return }
        audioPES = nil
        guard let head = Self.header(b) else { return }
        try audio(b, from: head.start, pts: head.pts)
    }

    /// The NAL units of one access unit (Annex B start codes), trailing zero bytes dropped.
    private static func nalUnits(_ b: [UInt8], from start: Int) -> [Range<Int>] {
        var out: [Range<Int>] = []
        var i = start
        var nalStart = -1
        let n = b.count
        while i + 3 <= n {
            if b[i] == 0 && b[i + 1] == 0 && b[i + 2] == 1 {
                if nalStart >= 0 { out.append(nalStart ..< i) }
                i += 3
                nalStart = i
            } else {
                i += 1
            }
        }
        if nalStart >= 0 { out.append(nalStart ..< n) }
        return out.compactMap { range in
            var e = range.upperBound
            while e > range.lowerBound && b[e - 1] == 0 { e -= 1 }
            return e > range.lowerBound ? range.lowerBound ..< e : nil
        }
    }

    private func video(_ b: [UInt8], from start: Int, pts: Int64, dts: Int64) throws {
        var sample: [UInt8] = []
        var key = false
        var slice = false
        for range in Self.nalUnits(b, from: start) {
            let nal = TSVideoCodec.classify(b[range.lowerBound], hevc: hevc)
            if let set = nal.parameterSet, sets[set] == nil { sets[set] = Array(b[range]) }
            guard !nal.skip else { continue }
            if nal.key { key = true }
            if nal.slice { slice = true }
            let length = UInt32(range.count)
            sample.append(contentsOf: [UInt8(length >> 24), UInt8((length >> 16) & 0xFF), UInt8((length >> 8) & 0xFF), UInt8(length & 0xFF)])
            sample.append(contentsOf: b[range])
        }
        guard slice else { return }
        if !started {
            // The file starts at the first keyframe that has its parameter sets.
            guard key, let sps = sets[1], let pps = sets[2], !hevc || sets[0] != nil else { return }
            guard let info = TSVideoCodec.info(vps: sets[0], sps: sps, pps: pps, hevc: hevc) else {
                let what = hevc ? "HEVC" : "H.264"
                throw GalleryDownloadFailure(message: "This video's format can't be saved yet (unreadable \(what) settings).", code: "UNSUPPORTED")
            }
            muxer.setVideo(info)
            started = true
        }
        try muxer.addVideo(sample, dts: dts, pts: pts, key: key)
    }

    private func audio(_ b: [UInt8], from start: Int, pts: Int64?) throws {
        if let pts, !sawAudioTime, audioBuffer.isEmpty {
            muxer.noteAudioStart(pts)
            sawAudioTime = true
        }
        audioBuffer.append(contentsOf: b[start...])
        let buf = audioBuffer
        var i = 0
        if audioType == 0x87 {
            audioBuffer = try eac3Frames(buf)
            return
        }
        scan: while true {
            let found: AudioScan
            switch audioType {
            case 0x0F: found = AudioFrames.adts(buf, at: i)
            case 0x81: found = DolbyFrames.ac3(buf, at: i)
            default: found = AudioFrames.mpeg(buf, at: i)
            }
            switch found {
            case .needMore:
                break scan
            case .skip:
                i += 1
            case .frame(let frame):
                muxer.setAudio(frame.info)
                try muxer.addAudio(buf[(i + frame.header) ..< (i + frame.length)], samples: frame.samples)
                i += frame.length
            }
        }
        audioBuffer = Array(buf[i...])
    }

    /// E-AC-3: whole syncframes go to the joiner; returns the unread tail.
    private func eac3Frames(_ buf: [UInt8]) throws -> [UInt8] {
        var i = 0
        while i + 6 <= buf.count {
            guard let header = DolbyFrames.eac3Header(buf, at: i) else {
                i += 1
                continue
            }
            guard i + header.length <= buf.count else { break }
            if let sample = eac3.add(buf[i ..< (i + header.length)], header) { try addEAC3(sample, samples: 1536) }
            i += header.length
        }
        return Array(buf[i...])
    }

    private func addEAC3(_ sample: [UInt8], samples: Int) throws {
        if let h = eac3.first {
            let info = MP4AudioInfo(rate: h.rate, channels: DolbyFrames.channelsOf[h.acmod] + h.lfeon, oti: 0, asc: nil,
                                    codec: .eac3, record: DolbyFrames.dec3(h, bytesPerSample: sample.count))
            muxer.setAudio(info)
        }
        try muxer.addAudio(sample[...], samples: samples)
    }
}

struct AudioFrame {
    let header: Int
    let length: Int
    let samples: Int
    let info: MP4AudioInfo
}

enum AudioScan {
    case frame(AudioFrame)
    case needMore
    case skip
}

/// ADTS (AAC) and MPEG audio frame headers.
enum AudioFrames {
    static let aacRates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350]
    private static let v1l1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448]
    private static let v1l2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384]
    private static let v1l3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
    private static let v2l1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256]
    private static let v2l23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]

    static func adts(_ b: [UInt8], at i: Int) -> AudioScan {
        guard i + 7 <= b.count else { return .needMore }
        guard b[i] == 0xFF, (b[i + 1] & 0xF6) == 0xF0 else { return .skip }
        let header = (b[i + 1] & 1) != 0 ? 7 : 9
        let length = (Int(b[i + 3] & 3) << 11) | (Int(b[i + 4]) << 3) | Int(b[i + 5] >> 5)
        let rateIndex = Int((b[i + 2] >> 2) & 0x0F)
        guard length >= header, rateIndex < aacRates.count else { return .skip }
        guard i + length <= b.count else { return .needMore }
        let profile = (b[i + 2] >> 6) & 3
        let channels = (Int(b[i + 2] & 1) << 2) | Int(b[i + 3] >> 6)
        let objectType = profile + 1
        let asc: [UInt8] = [(objectType << 3) | UInt8(rateIndex >> 1), (UInt8(rateIndex & 1) << 7) | (UInt8(channels) << 3)]
        let info = MP4AudioInfo(rate: aacRates[rateIndex], channels: channels, oti: 0x40, asc: asc)
        return .frame(AudioFrame(header: header, length: length, samples: 1024 * (Int(b[i + 6] & 3) + 1), info: info))
    }

    static func mpeg(_ b: [UInt8], at i: Int) -> AudioScan {
        guard i + 4 <= b.count else { return .needMore }
        guard b[i] == 0xFF, (b[i + 1] & 0xE0) == 0xE0 else { return .skip }
        let version = (b[i + 1] >> 3) & 3 // 0 = 2.5, 2 = 2, 3 = 1
        let layer = (b[i + 1] >> 1) & 3 // 1 = III, 2 = II, 3 = I
        let rateIndex = Int((b[i + 2] >> 2) & 3)
        let bitrateIndex = Int(b[i + 2] >> 4)
        let padding = Int((b[i + 2] >> 1) & 1)
        guard version != 1, layer != 0, bitrateIndex != 0, bitrateIndex != 15, rateIndex != 3 else { return .skip }
        let rates = version == 3 ? [44100, 48000, 32000] : version == 2 ? [22050, 24000, 16000] : [11025, 12000, 8000]
        let rate = rates[rateIndex]
        let v1 = version == 3
        let table = v1 ? (layer == 3 ? v1l1 : layer == 2 ? v1l2 : v1l3) : (layer == 3 ? v2l1 : v2l23)
        let bitrate = table[bitrateIndex] * 1000
        let samples = layer == 3 ? 384 : (layer == 2 || v1 ? 1152 : 576)
        let length = layer == 3 ? (12 * bitrate / rate + padding) * 4 : samples / 8 * bitrate / rate + padding
        guard length >= 4 else { return .skip }
        guard i + length <= b.count else { return .needMore }
        let channels = (b[i + 3] >> 6) == 3 ? 1 : 2
        let info = MP4AudioInfo(rate: rate, channels: channels, oti: v1 ? 0x6B : 0x69, asc: nil)
        return .frame(AudioFrame(header: 0, length: length, samples: samples, info: info))
    }
}

/// Picture size and format from an H.264 sequence parameter set.
enum H264SPS {
    private static let highProfiles: Set<Int> = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]

    private struct Bits {
        let b: [UInt8]
        var pos = 0

        mutating func bit() throws -> Int {
            guard pos < b.count * 8 else { throw GalleryDownloadFailure(message: "short SPS", code: "UNSUPPORTED") }
            let v = Int(b[pos >> 3] >> UInt8(7 - (pos & 7))) & 1
            pos += 1
            return v
        }

        mutating func bits(_ n: Int) throws -> Int {
            var v = 0
            for _ in 0 ..< n { v = try (v << 1) | bit() }
            return v
        }

        mutating func ue() throws -> Int {
            var zeros = 0
            while try bit() == 0 {
                zeros += 1
                if zeros > 31 { throw GalleryDownloadFailure(message: "bad SPS", code: "UNSUPPORTED") }
            }
            return try (1 << zeros) - 1 + bits(zeros)
        }

        mutating func se() throws -> Int {
            let k = try ue()
            return k % 2 == 1 ? (k + 1) / 2 : -(k / 2)
        }
    }

    /// The bytes without emulation-prevention bytes (00 00 03 → 00 00).
    private static func rbsp(_ nal: ArraySlice<UInt8>) -> [UInt8] {
        var out: [UInt8] = []
        out.reserveCapacity(nal.count)
        var zeros = 0
        for x in nal {
            if zeros >= 2 && x == 3 {
                zeros = 0
                continue
            }
            out.append(x)
            zeros = x == 0 ? zeros + 1 : 0
        }
        return out
    }

    static func parse(sps: [UInt8], pps: [UInt8]) -> MP4VideoInfo? {
        guard sps.count >= 4, !pps.isEmpty else { return nil }
        var r = Bits(b: rbsp(sps[1...]))
        return try? read(&r, sps: sps, pps: pps)
    }

    private static func skipScalingLists(_ r: inout Bits, count: Int) throws {
        for i in 0 ..< count {
            guard try r.bit() == 1 else { continue }
            var last = 8
            var next = 8
            for _ in 0 ..< (i < 6 ? 16 : 64) {
                if next != 0 { next = try (last + r.se() + 256) % 256 }
                if next != 0 { last = next }
            }
        }
    }

    private static func read(_ r: inout Bits, sps: [UInt8], pps: [UInt8]) throws -> MP4VideoInfo {
        let profile = try r.bits(8)
        _ = try r.bits(16) // constraint flags, level
        _ = try r.ue() // seq_parameter_set_id
        var chroma = 1
        var separate = 0
        var depthLuma = 8
        var depthChroma = 8
        if highProfiles.contains(profile) {
            chroma = try r.ue()
            if chroma == 3 { separate = try r.bit() }
            depthLuma = try r.ue() + 8
            depthChroma = try r.ue() + 8
            _ = try r.bit() // qpprime_y_zero_transform_bypass
            if try r.bit() == 1 { try skipScalingLists(&r, count: chroma != 3 ? 8 : 12) }
        }
        _ = try r.ue() // log2_max_frame_num
        let pocType = try r.ue()
        if pocType == 0 {
            _ = try r.ue()
        } else if pocType == 1 {
            _ = try r.bit()
            _ = try r.se()
            _ = try r.se()
            let cycle = try r.ue()
            for _ in 0 ..< min(cycle, 255) { _ = try r.se() }
        }
        _ = try r.ue() // max_num_ref_frames
        _ = try r.bit() // gaps
        let widthMbs = try r.ue() + 1
        let heightUnits = try r.ue() + 1
        let frameMbsOnly = try r.bit()
        if frameMbsOnly == 0 { _ = try r.bit() }
        _ = try r.bit() // direct_8x8_inference
        var cropX = 0
        var cropY = 0
        if try r.bit() == 1 {
            cropX = try r.ue()
            cropX += try r.ue()
            cropY = try r.ue()
            cropY += try r.ue()
        }
        let arrayType = separate == 1 ? 0 : chroma
        let unitX = arrayType == 0 || chroma == 3 ? 1 : 2
        let unitY = (arrayType == 0 || chroma != 1 ? 1 : 2) * (2 - frameMbsOnly)
        let width = widthMbs * 16 - cropX * unitX
        let height = (2 - frameMbsOnly) * heightUnits * 16 - cropY * unitY
        guard width > 0, height > 0, width <= 8192, height <= 8192 else {
            throw GalleryDownloadFailure(message: "bad SPS size", code: "UNSUPPORTED")
        }
        return MP4VideoInfo(sps: sps, pps: pps, width: width, height: height, profile: UInt8(profile),
                            chroma: chroma, depthLuma: depthLuma, depthChroma: depthChroma)
    }
}

/// An HLS "packed audio" rendition (raw ADTS AAC pieces, each led by an ID3 tag with its start time; often the
/// separate sound of a 1440p/4K stream): the AAC frames go straight into an audio-only MP4 starting at 0.
final class PackedAudioRemux {
    private let muxer: MP4Muxer
    private var buffer: [UInt8] = []

    init(output: URL, limit: Int64) throws {
        muxer = try MP4Muxer(url: output, limit: limit)
    }

    /// True when a piece starts like packed audio: an ID3 tag ("ID3") or an ADTS sync word.
    static func looksPacked(_ data: Data) -> Bool {
        let b = [UInt8](data.prefix(3))
        guard b.count >= 2 else { return false }
        if b.count == 3, b[0] == 0x49, b[1] == 0x44, b[2] == 0x33 { return true }
        return b[0] == 0xFF && (b[1] & 0xF6) == 0xF0
    }

    /// The bytes after any leading ID3v2 tags (10-byte header, syncsafe size, optional 10-byte footer).
    static func withoutID3(_ b: [UInt8]) -> ArraySlice<UInt8> {
        var start = 0
        while start + 10 <= b.count, b[start] == 0x49, b[start + 1] == 0x44, b[start + 2] == 0x33 {
            let size = b[(start + 6) ..< (start + 10)].reduce(0) { ($0 << 7) | Int($1 & 0x7F) }
            start += 10 + size + ((b[start + 5] & 0x10) != 0 ? 10 : 0)
        }
        return start < b.count ? b[start...] : []
    }

    /// One whole piece.
    func feed(_ data: Data) throws {
        buffer.append(contentsOf: Self.withoutID3([UInt8](data)))
        let buf = buffer
        var i = 0
        scan: while true {
            switch AudioFrames.adts(buf, at: i) {
            case .needMore:
                break scan
            case .skip:
                i += 1
            case .frame(let frame):
                muxer.setAudio(frame.info)
                try muxer.addAudio(buf[(i + frame.header) ..< (i + frame.length)], samples: frame.samples)
                i += frame.length
            }
        }
        buffer = Array(buf[i...])
        try muxer.flush()
    }

    func finish() throws {
        try muxer.finish()
    }

    func abort() {
        muxer.abort()
    }
}
