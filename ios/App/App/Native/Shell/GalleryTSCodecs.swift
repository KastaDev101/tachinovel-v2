//
//  GalleryTSCodecs.swift — the codec pieces GalleryTSDemux.swift needs beyond H.264 + AAC/MP3:
//    - HEVC in MPEG-TS (stream type 0x24): NAL unit kinds, and the 'hvcC' record built by CoreMedia from the stream's
//      VPS/SPS/PPS (CMVideoFormatDescriptionCreateFromHEVCParameterSets), so the file gets an 'hvc1' sample entry;
//    - a tolerant H.264 route: when the app's own SPS reader gives up, CoreMedia reads the parameter sets (size and
//      'avcC' record) instead;
//    - AC-3 (0x81) and E-AC-3 (0x87) audio: frame headers, their 'dac3' / 'dec3' records, and E-AC-3 frames joined
//      into 1536-sample MP4 samples (6 audio blocks each, as ETSI TS 102 366 Annex F wants).
//

import CoreMedia
import Foundation

enum TSVideoCodec {
    /// What a NAL unit is: a parameter set (stored once, written in the sample entry), skipped, or sample data.
    struct NAL {
        /// 0 VPS, 1 SPS, 2 PPS; nil for anything else.
        let parameterSet: Int?
        let skip: Bool
        let key: Bool
        let slice: Bool
    }

    static func classify(_ first: UInt8, hevc: Bool) -> NAL {
        if hevc {
            let type = (first >> 1) & 0x3F
            switch type {
            case 32, 33, 34: return NAL(parameterSet: Int(type - 32), skip: true, key: false, slice: false)
            case 35, 36, 37, 38: return NAL(parameterSet: nil, skip: true, key: false, slice: false) // AUD, end of seq/stream, filler
            default: return NAL(parameterSet: nil, skip: false, key: type >= 16 && type <= 23, slice: type <= 31)
            }
        }
        let type = first & 0x1F
        switch type {
        case 7: return NAL(parameterSet: 1, skip: true, key: false, slice: false)
        case 8: return NAL(parameterSet: 2, skip: true, key: false, slice: false)
        case 9, 12: return NAL(parameterSet: nil, skip: true, key: false, slice: false) // access unit delimiter, filler
        default: return NAL(parameterSet: nil, skip: false, key: type == 5, slice: type >= 1 && type <= 5)
        }
    }

    /// The track's picture format from its parameter sets (VPS only for HEVC). H.264 is read by the app's own SPS
    /// reader first (its fields fill the avcC record), else by CoreMedia; HEVC always by CoreMedia.
    static func info(vps: [UInt8]?, sps: [UInt8], pps: [UInt8], hevc: Bool) -> MP4VideoInfo? {
        if !hevc, let own = H264SPS.parse(sps: sps, pps: pps) { return own }
        let sets = hevc ? [vps, sps, pps].compactMap { $0 } : [sps, pps]
        guard !hevc || sets.count == 3, let format = format(sets, hevc: hevc) else { return nil }
        let size = CMVideoFormatDescriptionGetPresentationDimensions(format, usePixelAspectRatio: false, useCleanAperture: true)
        let width = Int(size.width.rounded())
        let height = Int(size.height.rounded())
        guard width > 0, height > 0, width <= 8192, height <= 8192 else { return nil }
        let atoms = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) as? NSDictionary
        guard let record = atoms?[hevc ? "hvcC" : "avcC"] as? Data, !record.isEmpty else { return nil }
        return MP4VideoInfo(sps: sps, pps: pps, width: width, height: height, profile: sps.count > 1 ? sps[1] : 0,
                            chroma: 1, depthLuma: 8, depthChroma: 8, codec: hevc ? .hevc : .avc, record: [UInt8](record))
    }

    /// A CoreMedia format description from Annex B parameter sets (without start codes).
    private static func format(_ sets: [[UInt8]], hevc: Bool) -> CMFormatDescription? {
        guard !sets.isEmpty, !sets.contains(where: \.isEmpty) else { return nil }
        let buffers: [UnsafeMutablePointer<UInt8>] = sets.map { set in
            let p = UnsafeMutablePointer<UInt8>.allocate(capacity: set.count)
            p.initialize(from: set, count: set.count)
            return p
        }
        defer {
            for (index, p) in buffers.enumerated() {
                p.deinitialize(count: sets[index].count)
                p.deallocate()
            }
        }
        let pointers: [UnsafePointer<UInt8>] = buffers.map { UnsafePointer($0) }
        let sizes = sets.map(\.count)
        var out: CMFormatDescription?
        let status: OSStatus = pointers.withUnsafeBufferPointer { pp in
            sizes.withUnsafeBufferPointer { ss in
                guard let p = pp.baseAddress, let s = ss.baseAddress else { return -1 }
                if hevc {
                    return CMVideoFormatDescriptionCreateFromHEVCParameterSets(
                        allocator: kCFAllocatorDefault, parameterSetCount: sets.count, parameterSetPointers: p, parameterSetSizes: s,
                        nalUnitHeaderLength: 4, extensions: nil, formatDescriptionOut: &out
                    )
                }
                return CMVideoFormatDescriptionCreateFromH264ParameterSets(
                    allocator: kCFAllocatorDefault, parameterSetCount: sets.count, parameterSetPointers: p, parameterSetSizes: s,
                    nalUnitHeaderLength: 4, formatDescriptionOut: &out
                )
            }
        }
        return status == noErr ? out : nil
    }
}

/// AC-3 and E-AC-3 frame headers (ATSC A/52).
enum DolbyFrames {
    private static let rates = [48000, 44100, 32000]
    private static let reducedRates = [24000, 22050, 16000]
    private static let kbps = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 448, 512, 576, 640]
    /// Full-range channels per acmod (LFE not counted).
    static let channelsOf = [2, 1, 2, 3, 3, 4, 4, 5]

    /// Bytes of an AC-3 syncframe for this frmsizecod and fscod.
    static func ac3Bytes(frmsizecod: Int, fscod: Int) -> Int {
        let rate = kbps[frmsizecod >> 1]
        switch fscod {
        case 0: return rate * 4
        case 2: return rate * 6
        default: return (rate * 1000 * 1536 / (44100 * 16) + (frmsizecod & 1)) * 2
        }
    }

    /// An AC-3 syncframe at `i` (bsid up to 10).
    static func ac3(_ b: [UInt8], at i: Int) -> AudioScan {
        guard i + 8 <= b.count else { return .needMore }
        guard b[i] == 0x0B, b[i + 1] == 0x77 else { return .skip }
        let fscod = Int(b[i + 4] >> 6)
        let frmsizecod = Int(b[i + 4] & 0x3F)
        let bsid = Int(b[i + 5] >> 3)
        guard fscod < 3, frmsizecod < 38, bsid <= 10 else { return .skip }
        let length = ac3Bytes(frmsizecod: frmsizecod, fscod: fscod)
        guard i + length <= b.count else { return .needMore }
        let bsmod = Int(b[i + 5] & 7)
        let acmod = Int(b[i + 6] >> 5)
        // After acmod: cmixlev (3 front channels), surmixlev (surround), dsurmod (2/0), then lfeon.
        var bit = 3
        if (acmod & 1) != 0 && acmod != 1 { bit += 2 }
        if (acmod & 4) != 0 { bit += 2 }
        if acmod == 2 { bit += 2 }
        let lfeByte = i + 6 + bit / 8
        let lfeon = lfeByte < b.count ? Int(b[lfeByte] >> UInt8(7 - bit % 8)) & 1 : 0
        let rateCode = frmsizecod >> 1
        // dac3: fscod(2) bsid(5) bsmod(3) acmod(3) lfeon(1) bit_rate_code(5) reserved(5)
        let bits = (fscod << 22) | (bsid << 17) | (bsmod << 14) | (acmod << 11) | (lfeon << 10) | (rateCode << 5)
        let record = [UInt8((bits >> 16) & 0xFF), UInt8((bits >> 8) & 0xFF), UInt8(bits & 0xFF)]
        let info = MP4AudioInfo(rate: rates[fscod], channels: channelsOf[acmod] + lfeon, oti: 0, asc: nil, codec: .ac3, record: record)
        return .frame(AudioFrame(header: 0, length: length, samples: 1536, info: info))
    }

    /// One E-AC-3 syncframe's header fields.
    struct EAC3Header {
        let independent: Bool
        let substream: Int
        let length: Int
        let blocks: Int
        let rate: Int
        let fscod: Int
        let acmod: Int
        let lfeon: Int
    }

    /// An E-AC-3 syncframe header at `i` (bsid 11-16), or nil when the bytes there aren't one.
    static func eac3Header(_ b: [UInt8], at i: Int) -> EAC3Header? {
        guard i + 6 <= b.count, b[i] == 0x0B, b[i + 1] == 0x77 else { return nil }
        let strmtyp = Int(b[i + 2] >> 6)
        let substream = Int((b[i + 2] >> 3) & 7)
        let frmsiz = (Int(b[i + 2] & 7) << 8) | Int(b[i + 3])
        let fscod = Int(b[i + 4] >> 6)
        let code2 = Int((b[i + 4] >> 4) & 3)
        let acmod = Int((b[i + 4] >> 1) & 7)
        let lfeon = Int(b[i + 4] & 1)
        let bsid = Int(b[i + 5] >> 3)
        guard strmtyp != 3, bsid > 10, bsid <= 16, !(fscod == 3 && code2 == 3) else { return nil }
        let blocks = fscod == 3 ? 6 : [1, 2, 3, 6][code2]
        let rate = fscod == 3 ? reducedRates[code2] : rates[fscod]
        return EAC3Header(independent: strmtyp != 1, substream: substream, length: (frmsiz + 1) * 2, blocks: blocks, rate: rate,
                          fscod: fscod == 3 ? 3 : fscod, acmod: acmod, lfeon: lfeon)
    }

    /// The 'dec3' record for one independent substream (no dependent substreams described).
    static func dec3(_ h: EAC3Header, bytesPerSample: Int) -> [UInt8] {
        let dataRate = min(8191, bytesPerSample * 8 * h.rate / 1536 / 1000)
        // data_rate(13) num_ind_sub(3) | fscod(2) bsid(5) reserved(1) asvc(1) bsmod(3) acmod(3) lfeon(1) reserved(3) num_dep_sub(4) reserved(1)
        let head = (dataRate << 3)
        let sub = ((h.fscod & 3) << 22) | (16 << 17) | (h.acmod << 9) | (h.lfeon << 8)
        return [UInt8(head >> 8), UInt8(head & 0xFF), UInt8((sub >> 16) & 0xFF), UInt8((sub >> 8) & 0xFF), UInt8(sub & 0xFF)]
    }
}

/// Joins E-AC-3 syncframes into MP4 samples of 6 audio blocks (1536 samples): independent substream 0 counts the
/// blocks; dependent and other substreams ride along in the same sample.
struct EAC3Joiner {
    private var pending: [UInt8] = []
    private var blocks = 0
    /// The first counted frame's header (it describes the track in dec3).
    private(set) var first: DolbyFrames.EAC3Header?

    /// Adds one syncframe; returns the previous sample once it is whole (a new counted frame starts after 6 blocks).
    mutating func add(_ frame: ArraySlice<UInt8>, _ header: DolbyFrames.EAC3Header) -> [UInt8]? {
        let counts = header.independent && header.substream == 0
        var out: [UInt8]?
        if counts && blocks >= 6 && !pending.isEmpty {
            out = pending
            pending = []
            blocks = 0
        }
        pending.append(contentsOf: frame)
        if counts {
            if first == nil { first = header }
            blocks += header.blocks
        }
        return out
    }

    /// Whatever is left at the end of the stream, with its length in samples.
    mutating func flush() -> (bytes: [UInt8], samples: Int)? {
        guard !pending.isEmpty, blocks > 0 else { return nil }
        let out = (bytes: pending, samples: min(6, blocks) * 256)
        pending = []
        blocks = 0
        return out
    }
}
