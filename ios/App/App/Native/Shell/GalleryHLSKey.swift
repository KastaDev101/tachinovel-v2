//
//  GalleryHLSKey.swift — encrypted HLS pieces for GalleryHLSTask (GalleryHLS.swift). Owner rule 2026-12-12: every
//  video that plays must also save. A stream locked with plain HLS encryption (EXT-X-KEY METHOD=AES-128, the key
//  served openly at its URI, which every HLS player fetches) is saved like any other: the keys are fetched first
//  (with the same request headers as the pieces), then each piece and the init section are decrypted (AES-128-CBC,
//  PKCS#7) before the remuxer sees them. The IV is the tag's IV attribute, else the piece's media sequence number
//  (RFC 8216 5.2). Keys can rotate per piece; a data: URI key is read inline.
//    METHOD=NONE ends encryption; a key with another KEYFORMAT (FairPlay, Widevine, PlayReady) is real DRM: pieces
//    covered only by such keys are refused as PROTECTED (never worked around). SAMPLE-AES with an identity key
//    (each frame encrypted inside the container) goes to AVFoundation's downloader (UNSUPPORTED here).
//

import CommonCrypto
import Foundation

/// The key a piece is encrypted with (identity KEYFORMAT only).
struct HLSKey {
    /// "AES-128", "SAMPLE-AES" or "SAMPLE-AES-CTR".
    let method: String
    /// The key's https address; nil for an inline data: key.
    let url: URL?
    let inline: Data?
    /// From the IV attribute; nil = the piece's media sequence number.
    let iv: Data?

    /// IV=0x… → 16 bytes (shorter values are left-padded with zeros); nil when it isn't hex.
    static func iv(_ text: String) -> Data? {
        var hex = text.trimmingCharacters(in: .whitespaces).lowercased()
        if hex.hasPrefix("0x") { hex.removeFirst(2) }
        guard !hex.isEmpty, hex.count <= 32, hex.allSatisfy(\.isHexDigit) else { return nil }
        return bytes(hex: String(repeating: "0", count: 32 - hex.count) + hex)
    }

    /// The IV of a piece without an IV attribute: its media sequence number as a 128-bit big-endian number.
    static func iv(sequence: Int64) -> Data {
        var out = Data(count: 8)
        withUnsafeBytes(of: UInt64(bitPattern: sequence).bigEndian) { out.append(contentsOf: $0) }
        return out
    }

    static func bytes(hex: String) -> Data? {
        guard hex.count.isMultiple(of: 2) else { return nil }
        var out = Data(capacity: hex.count / 2)
        var i = hex.startIndex
        while i < hex.endIndex {
            let j = hex.index(i, offsetBy: 2)
            guard let byte = UInt8(hex[i ..< j], radix: 16) else { return nil }
            out.append(byte)
            i = j
        }
        return out
    }

    /// "data:[type][;base64],payload" → its bytes.
    static func dataURI(_ uri: String) -> Data? {
        guard let comma = uri.firstIndex(of: ",") else { return nil }
        let payload = String(uri[uri.index(after: comma)...])
        if uri[..<comma].lowercased().hasSuffix(";base64") {
            return Data(base64Encoded: payload.removingPercentEncoding ?? payload, options: .ignoreUnknownCharacters)
        }
        return payload.removingPercentEncoding.map { Data($0.utf8) }
    }

    /// A key answer → the 16 key bytes: raw 16 bytes, or (some servers) the key written as 32 hex digits or base64.
    static func keyBytes(_ body: Data) -> Data? {
        if body.count == 16 { return body }
        guard body.count <= 64, let text = String(data: body, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) else { return nil }
        let found = text.count == 32 ? bytes(hex: text) : Data(base64Encoded: text)
        return found?.count == 16 ? found : nil
    }

    /// AES-128-CBC decryption of one piece (PKCS#7 padding; a piece without padding is accepted too).
    static func decrypt(_ data: Data, key: Data, iv: Data) throws -> Data {
        guard key.count == 16, iv.count == 16, !data.isEmpty, data.count.isMultiple(of: 16) else {
            throw GalleryDownloadFailure(message: "An encrypted piece of the video isn't whole (\(data.count) bytes)", code: "NETWORK")
        }
        if let out = cbc(data, key: key, iv: iv, padding: true) ?? cbc(data, key: key, iv: iv, padding: false) { return out }
        throw GalleryDownloadFailure(message: "An encrypted piece of the video couldn't be decrypted", code: "NETWORK")
    }

    private static func cbc(_ data: Data, key: Data, iv: Data, padding: Bool) -> Data? {
        var out = Data(count: data.count + kCCBlockSizeAES128)
        let capacity = out.count
        var moved = 0
        let status = out.withUnsafeMutableBytes { o in
            data.withUnsafeBytes { d in
                key.withUnsafeBytes { k in
                    iv.withUnsafeBytes { v in
                        CCCrypt(CCOperation(kCCDecrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(padding ? kCCOptionPKCS7Padding : 0),
                                k.baseAddress, key.count, v.baseAddress, d.baseAddress, data.count, o.baseAddress, capacity, &moved)
                    }
                }
            }
        }
        guard status == CCCryptorStatus(kCCSuccess) else { return nil }
        out.count = moved
        return out
    }
}

/// The encryption state while a media playlist is read (HLSPlaylist.media): the media sequence number, the identity
/// key in force and the DRM key formats in force; and what the playlist as a whole needs.
struct HLSKeyState {
    var sequence: Int64 = 0
    var identity: HLSKey?
    var drm: Set<String> = []
    /// Some piece is covered only by DRM keys (PROTECTED).
    var drmOnly = false
    /// Some piece uses SAMPLE-AES with an identity key (AVFoundation's route).
    var sampleEncrypted = false

    /// An #EXT-X-MEDIA-SEQUENCE or #EXT-X-KEY line.
    mutating func read(_ line: String, base: URL) throws {
        if line.hasPrefix("#EXT-X-MEDIA-SEQUENCE:") {
            sequence = Int64(line.dropFirst("#EXT-X-MEDIA-SEQUENCE:".count).trimmingCharacters(in: .whitespaces)) ?? 0
            return
        }
        let a = HLSPlaylist.attributes(line.dropFirst("#EXT-X-KEY:".count))
        let method = (a["METHOD"] ?? "NONE").uppercased()
        let format = (a["KEYFORMAT"] ?? "identity").lowercased()
        guard method != "NONE" else {
            identity = nil
            drm.removeAll()
            return
        }
        guard format == "identity" else {
            drm.insert(format)
            return
        }
        let uri = a["URI"] ?? ""
        let inline = uri.lowercased().hasPrefix("data:") ? HLSKey.dataURI(uri).flatMap(HLSKey.keyBytes) : nil
        let url = inline == nil ? HLSPlaylist.resolve(uri, base: base) : nil
        var iv: Data?
        if let raw = a["IV"] {
            guard let parsed = HLSKey.iv(raw) else { throw GalleryDownloadFailure(message: "The video's stream has a bad key IV", code: "NETWORK") }
            iv = parsed
        }
        if method == "AES-128", inline == nil, url == nil {
            throw GalleryDownloadFailure(message: "The video's stream has its key at an address that isn't https", code: "INSECURE")
        }
        identity = HLSKey(method: method, url: url, inline: inline, iv: iv)
    }

    /// The resource for the piece (or init section) at `index`, with its AES-128 key and sequence number.
    mutating func stamp(_ url: URL, range: HLSByteRange?, index: Int) -> HLSResource {
        if identity == nil, !drm.isEmpty { drmOnly = true }
        if let method = identity?.method, method != "AES-128" { sampleEncrypted = true }
        let key = identity?.method == "AES-128" ? identity : nil
        return HLSResource(url: url, range: range, key: key, sequence: sequence + Int64(index))
    }
}

/// The keys one GalleryHLSTask has fetched, by address; decrypts its pieces.
final class HLSKeyRing {
    private var keys: [URL: Data] = [:]

    /// PROTECTED (real DRM) or UNSUPPORTED (SAMPLE-AES: AVFoundation's route) before anything is fetched.
    func check(_ media: HLSMediaPlaylist) throws {
        if media.keys.drmOnly {
            let systems = media.keys.drm.sorted().joined(separator: ", ")
            throw GalleryDownloadFailure(message: "This video is DRM-protected (\(systems)) and can't be downloaded.", code: "PROTECTED")
        }
        if media.keys.sampleEncrypted { throw GalleryHLSTask.unsupported("each frame is encrypted (SAMPLE-AES)") }
    }

    /// The next key address the playlist's pieces need that isn't fetched yet.
    func missing(_ media: HLSMediaPlaylist) -> URL? {
        if let url = media.map?.key?.url, keys[url] == nil { return url }
        return media.segments.lazy.compactMap { $0.key?.url }.first { self.keys[$0] == nil }
    }

    func add(_ body: Data, for url: URL?) throws {
        guard let url else { return }
        guard let key = HLSKey.keyBytes(body) else {
            throw GalleryDownloadFailure(message: "The video's key answer isn't a key (\(body.count) bytes)", code: "NETWORK")
        }
        keys[url] = key
    }

    /// The piece as the remuxer needs it: decrypted when it is AES-128 encrypted, else unchanged.
    func clear(_ body: Data, _ resource: HLSResource?) throws -> Data {
        guard let resource, let key = resource.key else { return body }
        guard let bytes = key.inline ?? key.url.flatMap({ keys[$0] }) else {
            throw GalleryDownloadFailure(message: "The video's key wasn't fetched", code: "NETWORK")
        }
        return try HLSKey.decrypt(body, key: bytes, iv: key.iv ?? HLSKey.iv(sequence: resource.sequence))
    }
}
