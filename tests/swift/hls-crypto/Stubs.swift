// Stand-ins for the app types GalleryHLSPlaylist.swift / GalleryHLSKey.swift use, so ci/hls-crypto-check.sh can build
// them with swiftc alone (no Xcode project, no simulator).
import Foundation

struct GalleryDownloadFailure: Error {
    let message: String
    let code: String
    var detail: [String: String] = [:]
}

final class GalleryHLSTask {
    static func unsupported(_ why: String) -> GalleryDownloadFailure {
        GalleryDownloadFailure(message: why, code: "UNSUPPORTED")
    }
}
