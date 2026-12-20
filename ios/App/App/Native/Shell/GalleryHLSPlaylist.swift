//
//  GalleryHLSPlaylist.swift — the HLS playlist parser GalleryHLSTask (GalleryHLS.swift) uses: multivariant playlists
//  (versions, separate audio renditions) and media playlists (pieces, byte ranges, EXT-X-MAP init sections, keys and
//  the media sequence (GalleryHLSKey.swift), the end marker and the total length). Addresses resolve against the playlist's own address and
//  must be https. Split out of GalleryHLS.swift to keep both files under SwiftLint's 600-line limit.
//

import Foundation

struct HLSByteRange {
    let length: Int64
    let offset: Int64

    var header: String { "bytes=\(offset)-\(offset + length - 1)" }

    /// The asked piece out of a whole-file answer (a server that ignored the Range header).
    func slice(of data: Data) -> Data? {
        guard offset >= 0, length > 0, offset + length <= Int64(data.count) else { return nil }
        let start = data.startIndex + Int(offset)
        return data.subdata(in: start ..< start + Int(length))
    }
}

struct HLSResource {
    let url: URL
    let range: HLSByteRange?
    /// The AES-128 key the piece (or init section) is encrypted with (GalleryHLSKey.swift); nil = not encrypted.
    var key: HLSKey?
    /// Its media sequence number (the IV when the key tag has none).
    var sequence: Int64 = 0
}

struct HLSVariant {
    let url: URL
    let bandwidth: Int
    let audioGroup: String?
    /// Width x height from RESOLUTION (0 when the playlist leaves it out, e.g. an audio-only version).
    var pixels = 0
    /// AVERAGE-BANDWIDTH (0 when absent): breaks a tie between two versions of the same size and peak.
    var averageBandwidth = 0
    /// The shorter side of RESOLUTION (1080 for 1920x1080 and for 1080x1920), 0 when absent: the "1080p" in notes.
    var shortSide = 0
    /// CODECS, lowercased ("" when absent).
    var codecs = ""
    /// FRAME-RATE (0 when absent): at the same size a 60 fps version beats a 30 fps one.
    var frameRate = 0.0

    /// The highest-quality version: the most pixels first (a 1080p stream beats a 720p one even when the 720p one
    /// claims a higher peak rate), then the highest FRAME-RATE (a 1080p60 copy beats a 1080p30 one even when the 30
    /// fps copy claims a higher peak), then the highest peak BANDWIDTH, then AVERAGE-BANDWIDTH. Same order as the
    /// core's topRung (src/core/media/variants.ts).
    static func best(_ variants: [HLSVariant]) -> HLSVariant? {
        variants.max { a, b in
            if a.pixels != b.pixels { return a.pixels < b.pixels }
            if a.frameRate != b.frameRate { return a.frameRate < b.frameRate }
            return (a.bandwidth, a.averageBandwidth) < (b.bandwidth, b.averageBandwidth)
        }
    }

    /// "1920x1080" → 2073600; anything else → 0.
    static func pixels(_ resolution: String?) -> Int {
        size(resolution).map { $0.0 * $0.1 } ?? 0
    }

    /// "1920x1080" → (1920, 1080); anything else → nil.
    static func size(_ resolution: String?) -> (Int, Int)? {
        let parts = (resolution ?? "").lowercased().split(separator: "x")
        guard parts.count == 2, let w = Int(parts[0]), let h = Int(parts[1]), w > 0, h > 0, w <= 16384, h <= 16384 else { return nil }
        return (w, h)
    }

    /// Why the iPhone can't save this version ("VP9", "VP8", "AV1"), from its CODECS; nil when it can (or CODECS is
    /// absent). AV1 counts only without a hardware decoder (`av1`: VTIsHardwareDecodeSupported, A17 Pro and newer).
    static func unsaveable(_ codecs: String, av1: Bool) -> String? {
        for raw in codecs.split(separator: ",") {
            let codec = raw.trimmingCharacters(in: .whitespaces)
            if codec.hasPrefix("vp09") || codec.hasPrefix("vp9") { return "VP9" }
            if codec.hasPrefix("vp08") || codec.hasPrefix("vp8") { return "VP8" }
            if codec.hasPrefix("av01"), !av1 { return "AV1" }
        }
        return nil
    }

    /// "1440p" / "4K" for a note, from the shorter side.
    var label: String {
        if shortSide >= 2000 { return "4K" }
        return shortSide > 0 ? "\(shortSide)p" : "a lower quality"
    }
}

/// An alternative audio rendition (#EXT-X-MEDIA TYPE=AUDIO with its own URI).
struct HLSRendition {
    let url: URL
    let isDefault: Bool
}

struct HLSMultivariantPlaylist {
    var variants: [HLSVariant] = []
    /// Audio GROUP-IDs that have a rendition with its own URI (sound streamed separately).
    var separateAudioGroups: Set<String> = []
    /// Those renditions by GROUP-ID (https addresses only), in playlist order.
    var audioRenditions: [String: [HLSRendition]] = [:]
}

struct HLSMediaPlaylist {
    var segments: [HLSResource] = []
    var map: HLSResource?
    /// Encryption: what the pieces need (GalleryHLSKey.swift).
    var keys = HLSKeyState()
    var ended = false
    var duration: Double = 0
}

enum HLSPlaylist {
    case multivariant(HLSMultivariantPlaylist)
    case media(HLSMediaPlaylist)

    /// KEY=VALUE pairs of a tag's attribute list; quoted values keep their commas.
    static func attributes(_ text: Substring) -> [String: String] {
        var out: [String: String] = [:]
        var rest = text[...]
        while !rest.isEmpty {
            guard let eq = rest.firstIndex(of: "=") else { break }
            let key = rest[..<eq].trimmingCharacters(in: .whitespaces).uppercased()
            rest = rest[rest.index(after: eq)...]
            let value: Substring
            if rest.first == "\"" {
                let body = rest.dropFirst()
                let close = body.firstIndex(of: "\"") ?? body.endIndex
                value = body[..<close]
                rest = close < body.endIndex ? body[body.index(after: close)...] : body[close...]
                if let comma = rest.firstIndex(of: ",") { rest = rest[rest.index(after: comma)...] } else { rest = rest[rest.endIndex...] }
            } else {
                let comma = rest.firstIndex(of: ",") ?? rest.endIndex
                value = rest[..<comma]
                rest = comma < rest.endIndex ? rest[rest.index(after: comma)...] : rest[comma...]
            }
            if !key.isEmpty { out[key] = value.trimmingCharacters(in: .whitespaces) }
        }
        return out
    }

    /// "n[@o]"; without @o the piece follows the previous one (`previousEnd`).
    static func byteRange(_ text: String, previousEnd: Int64) -> HLSByteRange? {
        let parts = text.split(separator: "@", maxSplits: 1)
        guard let first = parts.first, let length = Int64(first.trimmingCharacters(in: .whitespaces)), length > 0 else { return nil }
        let offset = parts.count > 1 ? Int64(parts[1].trimmingCharacters(in: .whitespaces)) : previousEnd
        guard let offset, offset >= 0 else { return nil }
        return HLSByteRange(length: length, offset: offset)
    }

    /// An address in a playlist, resolved against the playlist's own (final) address; https only.
    static func resolve(_ raw: String, base: URL) -> URL? {
        let text = raw.trimmingCharacters(in: .whitespaces)
        guard !text.isEmpty else { return nil }
        let url = URL(string: text, relativeTo: base)
            ?? text.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed).flatMap { URL(string: $0, relativeTo: base) }
        guard let found = url?.absoluteURL, found.scheme?.lowercased() == "https", found.host != nil else { return nil }
        return found
    }

    /// Parses a playlist (LF or CRLF lines, an optional byte order mark). Throws GalleryDownloadFailure.
    static func parse(_ data: Data, base: URL) throws -> HLSPlaylist {
        let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .isoLatin1) ?? ""
        var lines = text.split(whereSeparator: { $0.isNewline }).map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        if let first = lines.first, first.hasPrefix("\u{FEFF}") { lines[0] = String(first.dropFirst()) }
        guard lines.first?.hasPrefix("#EXTM3U") == true else {
            throw GalleryDownloadFailure(message: "The video's stream is not a playlist", code: "NETWORK")
        }
        if lines.contains(where: { $0.hasPrefix("#EXT-X-STREAM-INF") }) {
            return try .multivariant(multivariant(lines, base: base))
        }
        return try .media(media(lines, base: base))
    }

    private static func multivariant(_ lines: [String], base: URL) throws -> HLSMultivariantPlaylist {
        var out = HLSMultivariantPlaylist()
        var pending: [String: String]?
        for line in lines {
            if line.hasPrefix("#EXT-X-STREAM-INF:") {
                pending = attributes(line.dropFirst("#EXT-X-STREAM-INF:".count))
            } else if line.hasPrefix("#EXT-X-MEDIA:") {
                let a = attributes(line.dropFirst("#EXT-X-MEDIA:".count))
                if a["TYPE"]?.uppercased() == "AUDIO", let uri = a["URI"], let group = a["GROUP-ID"] {
                    out.separateAudioGroups.insert(group)
                    if let url = resolve(uri, base: base) {
                        out.audioRenditions[group, default: []].append(HLSRendition(url: url, isDefault: a["DEFAULT"]?.uppercased() == "YES"))
                    }
                }
            } else if !line.hasPrefix("#"), let a = pending {
                pending = nil
                guard let url = resolve(line, base: base) else { continue }
                var variant = HLSVariant(url: url, bandwidth: Int(a["BANDWIDTH"] ?? "") ?? 0, audioGroup: a["AUDIO"])
                variant.pixels = HLSVariant.pixels(a["RESOLUTION"])
                variant.shortSide = HLSVariant.size(a["RESOLUTION"]).map { min($0.0, $0.1) } ?? 0
                variant.codecs = (a["CODECS"] ?? "").lowercased()
                variant.averageBandwidth = Int(a["AVERAGE-BANDWIDTH"] ?? "") ?? 0
                if let rate = Double(a["FRAME-RATE"] ?? ""), rate > 0, rate <= 1000 { variant.frameRate = rate }
                out.variants.append(variant)
            }
        }
        guard !out.variants.isEmpty else { throw GalleryDownloadFailure(message: "The video's stream has no playable version", code: "NETWORK") }
        return out
    }

    private static func media(_ lines: [String], base: URL) throws -> HLSMediaPlaylist {
        var out = HLSMediaPlaylist()
        var duration: Double?
        var range: HLSByteRange?
        var lastEnd: Int64 = 0
        for line in lines {
            if line.hasPrefix("#EXTINF:") {
                let value = line.dropFirst("#EXTINF:".count).prefix { $0 != "," }
                duration = Double(value.trimmingCharacters(in: .whitespaces)) ?? 0
            } else if line.hasPrefix("#EXT-X-BYTERANGE:") {
                range = byteRange(String(line.dropFirst("#EXT-X-BYTERANGE:".count)), previousEnd: lastEnd)
                guard range != nil else { throw GalleryDownloadFailure(message: "The video's stream has a bad byte range", code: "NETWORK") }
            } else if line.hasPrefix("#EXT-X-KEY:") || line.hasPrefix("#EXT-X-MEDIA-SEQUENCE:") {
                try out.keys.read(line, base: base)
            } else if line.hasPrefix("#EXT-X-MAP:") {
                let a = attributes(line.dropFirst("#EXT-X-MAP:".count))
                guard let uri = a["URI"], let url = resolve(uri, base: base) else {
                    throw GalleryDownloadFailure(message: "The video's stream has a bad init section", code: "NETWORK")
                }
                if out.map == nil {
                    out.map = out.keys.stamp(url, range: a["BYTERANGE"].flatMap { byteRange($0, previousEnd: 0) }, index: out.segments.count)
                }
            } else if line.hasPrefix("#EXT-X-ENDLIST") || line == "#EXT-X-PLAYLIST-TYPE:VOD" {
                out.ended = true
            } else if !line.hasPrefix("#") {
                guard let url = resolve(line, base: base) else {
                    throw GalleryDownloadFailure(message: "The video's stream has a piece that isn't https", code: "INSECURE")
                }
                out.segments.append(out.keys.stamp(url, range: range, index: out.segments.count))
                out.duration += duration ?? 0
                if let range { lastEnd = range.offset + range.length }
                duration = nil
                range = nil
            }
        }
        return out
    }
}

/// The version GalleryHLSTask saves, its separate sound rendition (if any), and the note when the top one was left out.
struct HLSChoice {
    let variant: HLSVariant
    let audio: URL?
    let note: String?
}

/// The version choice of GalleryHLSTask (here to keep GalleryHLS.swift under SwiftLint's 600-line limit).
extension GalleryHLSTask {
    /// The highest version the iPhone can save (`av1`: it has an AV1 decoder) and its sound rendition. Throws
    /// UNSUPPORTED (saying why) when no version can be saved.
    static func choose(_ playlist: HLSMultivariantPlaylist, av1: Bool) throws -> HLSChoice {
        guard let top = HLSVariant.best(playlist.variants) else { throw unsupported("the stream lists no versions") }
        let usable = playlist.variants.filter { HLSVariant.unsaveable($0.codecs, av1: av1) == nil }
        guard let pick = HLSVariant.best(usable) else {
            let codec = HLSVariant.unsaveable(top.codecs, av1: av1) ?? "an unknown format"
            throw unsupported("every version uses \(codec), which this iPhone can't save")
        }
        var note: String?
        if let codec = HLSVariant.unsaveable(top.codecs, av1: av1), top.pixels > pick.pixels {
            note = "Saved at \(pick.label): the \(top.label) copy uses \(codec), which this iPhone can't save"
        }
        var audio: URL?
        if let group = pick.audioGroup, playlist.separateAudioGroups.contains(group) {
            let list = playlist.audioRenditions[group] ?? []
            guard let rendition = list.first(where: \.isDefault) ?? list.first else {
                throw unsupported("the sound is a separate track at an address that isn't https")
            }
            audio = rendition.url
        }
        return HLSChoice(variant: pick, audio: audio, note: note)
    }
}
