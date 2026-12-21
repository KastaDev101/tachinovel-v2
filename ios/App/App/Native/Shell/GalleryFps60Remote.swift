//
//  GalleryFps60Remote.swift — remoteVideoInfo: the size and frame rate of a remote video read from its header only
//  (AVURLAsset loads the track table through byte-range requests; nothing is played or saved). Used by the core to
//  check whether a site's plain MP4 copy is really 60 fps before choosing it. https only; the site's Referer / Origin /
//  User-Agent (GalleryVideo.safeHeaders) and cookies a passed site check left go along; 15 s at most, then the
//  loading is cancelled.
//

import AVFoundation
import Foundation

/// A remote video's encoded size and frame rate.
struct Fps60RemoteFacts: Sendable {
    let width: Int
    let height: Int
    let fps: Double

    var json: [String: Any] { ["width": width, "height": height, "fps": fps] }
}

/// Lets the asset cross into the loading task and the time-out (only its thread-safe loaders are used).
private final class Fps60AssetBox: @unchecked Sendable {
    let asset: AVURLAsset

    init(_ asset: AVURLAsset) {
        self.asset = asset
    }
}

/// Calls the completion once: the first of the answer and the time-out wins.
private final class Fps60Once: @unchecked Sendable {
    typealias Completion = @Sendable (Result<Fps60RemoteFacts, GalleryDownloadFailure>) -> Void
    private let lock = NSLock()
    private var done = false
    private let completion: Completion

    init(_ completion: @escaping Completion) {
        self.completion = completion
    }

    /// True when this call was the first.
    @discardableResult
    func finish(_ result: Result<Fps60RemoteFacts, GalleryDownloadFailure>) -> Bool {
        let first: Bool = lock.withLock {
            defer { done = true }
            return !done
        }
        if first { completion(result) }
        return first
    }
}

enum Fps60Remote {
    static let timeout: TimeInterval = 15

    /// Reads `raw` (https) with `headersJSON` ({"Referer": …}); INVALID_ARGS for anything else, FAILED when the header
    /// can't be read in time or has no picture.
    static func read(_ raw: String, headersJSON: String, completion: @escaping @Sendable (Result<Fps60RemoteFacts, GalleryDownloadFailure>) -> Void) {
        guard raw.count < 4096, let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else {
            return completion(.failure(Fps60Failures.make("remoteVideoInfo needs an https address", "INVALID_ARGS")))
        }
        var headers: [String: String] = [:]
        if let data = headersJSON.data(using: .utf8), let given = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            for (key, value) in given { headers[key] = value as? String }
        }
        var options: [String: Any] = ["AVURLAssetHTTPHeaderFieldsKey": GalleryVideo.safeHeaders(headers)]
        if let cookies = HTTPCookieStorage.shared.cookies(for: url), !cookies.isEmpty { options[AVURLAssetHTTPCookiesKey] = cookies }
        let box = Fps60AssetBox(AVURLAsset(url: url, options: options))
        let once = Fps60Once(completion)
        Task.detached(priority: .utility) {
            do {
                let found = try await Fps60Remote.facts(box.asset)
                once.finish(.success(found))
            } catch let problem as GalleryDownloadFailure {
                once.finish(.failure(problem))
            } catch {
                once.finish(.failure(Fps60Failures.make("The video's header couldn't be read (\(error.localizedDescription))", "FAILED")))
            }
        }
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + Fps60Remote.timeout) {
            if once.finish(.failure(Fps60Failures.make("The video's header didn't arrive within 15 s", "FAILED"))) {
                box.asset.cancelLoading()
            }
        }
    }

    private static func facts(_ asset: AVURLAsset) async throws -> Fps60RemoteFacts {
        guard let video = try await asset.loadTracks(withMediaType: .video).first else {
            throw Fps60Failures.make("This address has no video track", "FAILED")
        }
        let (size, rate) = try await video.load(.naturalSize, .nominalFrameRate)
        var fps = Double(rate)
        if fps <= 0 {
            // No nominal rate in the header: the shortest frame duration gives the top rate.
            let shortest = try await video.load(.minFrameDuration)
            if shortest.isValid, shortest.seconds > 0 { fps = 1 / shortest.seconds }
        }
        return Fps60RemoteFacts(width: Int(abs(size.width).rounded()), height: Int(abs(size.height).rounded()), fps: (fps * 1000).rounded() / 1000)
    }
}
