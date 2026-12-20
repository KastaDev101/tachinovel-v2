// Encrypted HLS pieces (GalleryHLSKey.swift + GalleryHLSPlaylist.swift): playlist keys, IVs, key answers, AES-128
// decryption, DRM refusal. Run by ci/hls-crypto-check.sh on the macOS runner. Synthetic data only.
import CommonCrypto
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") } else { print("ok   \(what)") }
}

func encrypt(_ data: Data, key: Data, iv: Data, padding: Bool = true) -> Data {
    var out = Data(count: data.count + 16)
    let capacity = out.count
    var moved = 0
    let status = out.withUnsafeMutableBytes { o in data.withUnsafeBytes { d in key.withUnsafeBytes { k in iv.withUnsafeBytes { v in
        CCCrypt(CCOperation(kCCEncrypt), CCAlgorithm(kCCAlgorithmAES), CCOptions(padding ? kCCOptionPKCS7Padding : 0),
                k.baseAddress, key.count, v.baseAddress, d.baseAddress, data.count, o.baseAddress, capacity, &moved)
    } } } }
    precondition(status == CCCryptorStatus(kCCSuccess))
    out.count = moved
    return out
}

func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

let base = URL(string: "https://demo.invalid/v/index.m3u8")!
let key1 = Data((0 ..< 16).map { UInt8($0) })
let key2 = Data((0 ..< 16).map { UInt8(255 - $0) })
// A fake MPEG-TS piece: 3 packets starting with the 0x47 sync byte.
let plain = Data((0 ..< 564).map { $0 % 188 == 0 ? 0x47 : UInt8($0 & 0xff) })

// IVs
check(hex(HLSKey.iv(sequence: 7)) == "00000000000000000000000000000007", "IV from sequence 7")
check(hex(HLSKey.iv(sequence: 0x0102)) == "00000000000000000000000000000102", "IV from sequence 258")
check(HLSKey.iv("0x0A").map(hex) == "0000000000000000000000000000000a", "short IV left-padded")
check(HLSKey.iv("0X00112233445566778899AABBCCDDEEFF").map(hex) == "00112233445566778899aabbccddeeff", "full IV, upper case")
check(HLSKey.iv("0xZZ") == nil, "bad IV refused")

// Key answers
check(HLSKey.keyBytes(key1) == key1, "raw 16-byte key")
check(HLSKey.keyBytes(Data(hex(key1).utf8)) == key1, "key written as hex text")
check(HLSKey.keyBytes(Data((key1.base64EncodedString() + "\n").utf8)) == key1, "key written as base64 text")
check(HLSKey.keyBytes(Data("<html>nope</html>".utf8)) == nil, "an HTML page is not a key")

// Playlist: sequence 5, key 1 by URI (IV from sequence), key 2 with an explicit IV, then clear.
let ivExplicit = Data((0 ..< 16).map { UInt8($0 * 3) })
let text = """
#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:5
#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin"
#EXTINF:4.0,
s0.ts
#EXTINF:4.0,
s1.ts
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.demo.invalid/k2",IV=0x\(hex(ivExplicit))
#EXTINF:4.0,
s2.ts
#EXT-X-KEY:METHOD=NONE
#EXTINF:4.0,
s3.ts
#EXT-X-ENDLIST
"""
guard case .media(let media) = try HLSPlaylist.parse(Data(text.utf8), base: base) else { fatalError("not a media playlist") }
check(media.segments.count == 4 && media.ended, "4 pieces, ended")
check(media.segments.map(\.sequence) == [5, 6, 7, 8], "sequence numbers 5-8")
check(media.segments[0].key?.url?.absoluteString == "https://demo.invalid/v/keys/k1.bin", "relative key address resolved")
check(media.segments[2].key?.iv == ivExplicit, "explicit IV kept")
check(media.segments[3].key == nil, "METHOD=NONE clears the key")
check(!media.keys.drmOnly && !media.keys.sampleEncrypted, "plain AES-128 is not DRM")

let ring = HLSKeyRing()
do { try ring.check(media); check(true, "AES-128 playlist accepted") } catch { check(false, "AES-128 playlist accepted (\(error))") }
let first = ring.missing(media)
check(first?.lastPathComponent == "k1.bin", "first missing key = k1")
try ring.add(key1, for: first)
let second = ring.missing(media)
check(second?.host == "keys.demo.invalid", "second missing key = k2")
try ring.add(Data(hex(key2).utf8), for: second)
check(ring.missing(media) == nil, "no keys missing")

let enc0 = encrypt(plain, key: key1, iv: HLSKey.iv(sequence: 5))
let plainPadded = plain + Data(count: 12) // 576 = 36 blocks
let enc1np = encrypt(plainPadded, key: key1, iv: HLSKey.iv(sequence: 6), padding: false)
let enc2 = encrypt(plain, key: key2, iv: ivExplicit)
check((try? ring.clear(enc0, media.segments[0])) == plain, "piece 1 decrypted (IV from sequence)")
check((try? ring.clear(enc1np, media.segments[1])).map { $0.prefix(564) } == plain, "piece 2 decrypted without padding")
check((try? ring.clear(enc2, media.segments[2])) == plain, "piece 3 decrypted (explicit IV, second key)")
check((try? ring.clear(plain, media.segments[3])) == plain, "clear piece unchanged")
check((try? ring.clear(enc2, media.segments[0])) != plain, "wrong key does not give the piece back")

// fMP4 with an encrypted init section (IV given) and an inline data: key.
let initPlain = Data("ftypisom-init-section-bytes".utf8)
let ivInit = Data(repeating: 9, count: 16)
let fmp4 = """
#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="data:text/plain;base64,\(key1.base64EncodedString())",IV=0x\(hex(ivInit))
#EXT-X-MAP:URI="init.mp4"
#EXTINF:2,
p0.m4s
#EXT-X-ENDLIST
"""
guard case .media(let fm) = try HLSPlaylist.parse(Data(fmp4.utf8), base: base) else { fatalError("not a media playlist") }
let ring2 = HLSKeyRing()
check(ring2.missing(fm) == nil, "inline key needs no fetch")
check(fm.map?.key?.inline == key1, "init section carries the inline key")
check((try? ring2.clear(encrypt(initPlain, key: key1, iv: ivInit), fm.map)) == initPlain, "init section decrypted")

// DRM: FairPlay only -> PROTECTED; identity SAMPLE-AES -> UNSUPPORTED (AVFoundation route); both formats -> identity used.
func refusal(_ keyLines: String) -> String {
    let body = "#EXTM3U\n\(keyLines)\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n"
    guard case .media(let m)? = try? HLSPlaylist.parse(Data(body.utf8), base: base) else { return "parse" }
    do { try HLSKeyRing().check(m); return "ok" } catch let f as GalleryDownloadFailure { return f.code } catch { return "?" }
}
check(refusal("#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\",KEYFORMAT=\"com.apple.streamingkeydelivery\",KEYFORMATVERSIONS=\"1\"") == "PROTECTED", "FairPlay refused as DRM")
check(refusal("#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"https://k.demo.invalid/k\"") == "UNSUPPORTED", "identity SAMPLE-AES goes to the AVFoundation route")
check(refusal("#EXT-X-KEY:METHOD=AES-128,URI=\"https://k.demo.invalid/k\"\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\",KEYFORMAT=\"com.apple.streamingkeydelivery\"") == "ok", "AES-128 identity key wins over an extra DRM key")
check(refusal("#EXT-X-KEY:METHOD=AES-128,URI=\"http://k.demo.invalid/k\"") == "parse", "key at a non-https address refused")

// Version pick: most pixels, then FRAME-RATE, then bandwidth (a 1080p60 copy beats a 1080p30 one with a higher peak).
func picked(_ body: String) -> String? {
    guard case .multivariant(let m)? = try? HLSPlaylist.parse(Data(body.utf8), base: base) else { return nil }
    return HLSVariant.best(m.variants)?.url.lastPathComponent
}
let ladder = """
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=9000000,RESOLUTION=1920x1080,FRAME-RATE=30.000
p1080_30.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=1920x1080,FRAME-RATE=59.940
p1080_60.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1280x720,FRAME-RATE=60
p720_60.m3u8
"""
check(picked(ladder) == "p1080_60.m3u8", "1080p60 beats 1080p30 with a higher peak")
check(picked(ladder.replacingOccurrences(of: ",FRAME-RATE=30.000", with: "").replacingOccurrences(of: ",FRAME-RATE=59.940", with: "")) == "p1080_30.m3u8", "no FRAME-RATE: highest peak at the same size")
check(picked("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,FRAME-RATE=24\na.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2,RESOLUTION=1280x720,FRAME-RATE=60\nb.m3u8\n") == "a.m3u8", "more pixels still beat a higher frame rate")

print(failures == 0 ? "PASS hls-crypto" : "FAIL hls-crypto: \(failures)")
exit(failures == 0 ? 0 : 1)
