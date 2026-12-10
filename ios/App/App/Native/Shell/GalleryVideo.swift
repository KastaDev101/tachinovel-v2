//
//  GalleryVideo.swift — the native full-screen player for Browse › Galleries videos whose stream only plays
//  with a request header (a Referer) that the web view's <video> element can't send. JS side:
//  TachiNative.playVideo (src/ui/native/prelude.ts) from src/ui/media/media-ui.ts; streams without headers
//  keep playing inline in the page. Also plays saved downloads (file:// inside GalleryDownloads, checked by
//  CorePlugin) and HEVC MP4s tagged 'hev1' through RetagLoader (retag; GalleryRetag.swift).
//

import AVFoundation
import AVKit
import UIKit

/// AVPlayerViewController that reports where playback is every few seconds and when the app leaves the
/// foreground (so a kill mid-video keeps the resume point), and where it stopped when it is closed (once).
final class GalleryVideoController: AVPlayerViewController {
    var onClose: ((Double, Double) -> Void)?
    var onProgress: ((Double, Double) -> Void)?
    /// Sharpens 720p-and-below videos while this player is up (SuperRes.swift); nil when off or unavailable.
    var superRes: (any SuperResHandle)?
    /// The 'hev1' → 'hvc1' resource loader (GalleryRetag.swift) when retagging: AVAssetResourceLoader holds its
    /// delegate weakly, so the player keeps it here; stopped when the player closes.
    var retagLoader: RetagLoader?
    private var timeObserver: Any?
    private var resignObserver: NSObjectProtocol?

    /// Double tap on the left half: back 15 s; right half: forward 15 s (like the in-page players).
    override func viewDidLoad() {
        super.viewDidLoad()
        let seek = UITapGestureRecognizer(target: self, action: #selector(seekTap(_:)))
        seek.numberOfTapsRequired = 2
        view.addGestureRecognizer(seek)
    }

    @objc private func seekTap(_ gesture: UITapGestureRecognizer) {
        guard let player else { return }
        let delta: Double = gesture.location(in: view).x < view.bounds.midX ? -15 : 15
        let now = CMTimeGetSeconds(player.currentTime())
        var to = max(0, (now.isFinite ? now : 0) + delta)
        if let duration = player.currentItem?.duration.seconds, duration.isFinite { to = min(to, max(0, duration - 0.5)) }
        player.seek(to: CMTime(seconds: to, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    }

    func startReporting() {
        guard let player, timeObserver == nil else { return }
        timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 5, preferredTimescale: 600), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.reportProgress() }
        }
        let resign = UIApplication.willResignActiveNotification
        resignObserver = NotificationCenter.default.addObserver(forName: resign, object: nil, queue: .main) { [weak self] _ in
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
        superRes?.stop()
        superRes = nil
        let (position, duration) = where_()
        player?.pause()
        retagLoader?.stop()
        retagLoader = nil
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

    /// `url` is https, or a file:// already checked to be inside GalleryDownloads (played with no headers).
    /// `retag`: an https MP4 tagged 'hev1' goes through RetagLoader (not for HLS playlists or files).
    @MainActor
    static func present(from presenter: UIViewController, url: URL, headers: [String: String], startAt: Double,
                        upscale: Bool = true, retag: Bool = false,
                        onProgress: @escaping (Double, Double) -> Void,
                        onClose: @escaping (Double, Double) -> Void) {
        let asset: AVURLAsset
        var loader: RetagLoader?
        if url.isFileURL {
            asset = AVURLAsset(url: url)
        } else if retag, url.pathExtension.lowercased() != "m3u8", let custom = RetagLoader.assetURL(for: url) {
            // Cookies come from the shared jar in the loader's own URLSession.
            let made = RetagLoader(source: url, headers: safeHeaders(headers))
            asset = AVURLAsset(url: custom)
            asset.resourceLoader.setDelegate(made, queue: made.queue)
            loader = made
        } else {
            // Cookies a passed site check left (BrowserFetcher copies them into the shared jar) go along too.
            var options: [String: Any] = ["AVURLAssetHTTPHeaderFieldsKey": safeHeaders(headers)]
            if let cookies = HTTPCookieStorage.shared.cookies(for: url), !cookies.isEmpty {
                options[AVURLAssetHTTPCookiesKey] = cookies
            }
            asset = AVURLAsset(url: url, options: options)
        }
        let player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
        if startAt > 0 {
            player.seek(to: CMTime(seconds: startAt, preferredTimescale: 600))
        }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        let controller = GalleryVideoController()
        controller.player = player
        // Picture in picture would outlive this controller (it is closed when PiP starts); off for now.
        controller.allowsPictureInPicturePlayback = false
        // Only play/pause, the timeline, volume and close: no AirPlay, no speed menu, no other buttons.
        player.allowsExternalPlayback = false
        controller.speeds = []
        controller.modalPresentationStyle = .fullScreen
        controller.onClose = onClose
        controller.onProgress = onProgress
        controller.retagLoader = loader
        if upscale { controller.superRes = SuperRes.attach(to: controller, player: player) }
        presenter.present(controller, animated: true) {
            player.play()
            controller.startReporting()
        }
    }
}
