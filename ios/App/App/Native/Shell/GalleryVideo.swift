//
//  GalleryVideo.swift — the native full-screen player for Browse › Galleries videos whose stream only plays
//  with a request header (a Referer) that the web view's <video> element can't send. JS side:
//  TachiNative.playVideo (src/ui/native/prelude.ts) from src/ui/media/media-ui.ts; streams without headers
//  keep playing inline in the page.
//

import AVFoundation
import AVKit
import UIKit

/// AVPlayerViewController that reports where playback is every few seconds and when the app leaves the
/// foreground (so a kill mid-video keeps the resume point), and where it stopped when it is closed (once).
final class GalleryVideoController: AVPlayerViewController {
    var onClose: ((Double, Double) -> Void)?
    var onProgress: ((Double, Double) -> Void)?
    private var timeObserver: Any?
    private var resignObserver: NSObjectProtocol?

    func startReporting() {
        guard let player, timeObserver == nil else { return }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 5, preferredTimescale: 600), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reportProgress() }
        }
        resignObserver = NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reportProgress() }
        }
    }

    private func where_() -> (Double, Double) {
        let item = player?.currentItem
        let position = item.map { CMTimeGetSeconds($0.currentTime()) } ?? 0
        let duration = item.map { CMTimeGetSeconds($0.duration) } ?? 0
        return (position.isFinite ? position : 0, duration.isFinite ? duration : 0)
    }

    private func reportProgress() {
        let (position, duration) = where_()
        if position > 0 { onProgress?(position, duration) }
    }

    private func stopReporting() {
        if let token = timeObserver { player?.removeTimeObserver(token) }
        timeObserver = nil
        if let token = resignObserver { NotificationCenter.default.removeObserver(token) }
        resignObserver = nil
        onProgress = nil
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        guard isBeingDismissed, let report = onClose else { return }
        onClose = nil
        stopReporting()
        let (position, duration) = where_()
        player?.pause()
        report(position, duration)
    }
}

enum GalleryVideo {
    /// The only headers a gallery source may send (no cookies, no authorization).
    static let allowedHeaders: Set<String> = ["Referer", "Origin", "User-Agent"]

    static func safeHeaders(_ headers: [String: String]) -> [String: String] {
        headers.filter { key, value in
            allowedHeaders.contains(key) && value.count <= 512 && !value.contains("\r") && !value.contains("\n")
        }
    }

    @MainActor
    static func present(from presenter: UIViewController, url: URL, headers: [String: String], startAt: Double,
                        onProgress: @escaping (Double, Double) -> Void,
                        onClose: @escaping (Double, Double) -> Void) {
        // Cookies a passed site check left (BrowserFetcher copies them into the shared jar) go along too.
        var options: [String: Any] = ["AVURLAssetHTTPHeaderFieldsKey": safeHeaders(headers)]
        if let cookies = HTTPCookieStorage.shared.cookies(for: url), !cookies.isEmpty {
            options[AVURLAssetHTTPCookiesKey] = cookies
        }
        let asset = AVURLAsset(url: url, options: options)
        let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
        if startAt > 0 {
            player.seek(to: CMTime(seconds: startAt, preferredTimescale: 600))
        }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        let controller = GalleryVideoController()
        controller.player = player
        // Picture in picture would outlive this controller (it is closed when PiP starts); off for now.
        controller.allowsPictureInPicturePlayback = false
        controller.modalPresentationStyle = .fullScreen
        controller.onClose = onClose
        controller.onProgress = onProgress
        presenter.present(controller, animated: true) {
            player.play()
            controller.startReporting()
        }
    }
}
