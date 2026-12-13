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

/// Full-screen picture, app-wide: fill the screen (the default, like Netflix / Crunchyroll: edge to edge, the edges
/// cropped) or fit the whole frame (bars). The page owns the choice (src/ui/native/video-fit.ts) and sends it when a
/// player opens; a pinch in a native player (out = fill, in = fit) changes it here and goes back to the page.
/// Picture in picture always shows the whole frame (its own window), whatever this says.
enum VideoFit {
    private static let key = "tachinovel.videoFill"

    static var fill: Bool {
        get { UserDefaults.standard.object(forKey: key) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: key) }
    }

    static var gravity: AVLayerVideoGravity { fill ? .resizeAspectFill : .resizeAspect }

    /// What a pinch that ended at `scale` asks for: out = fill, in = fit, nil for a small one.
    static func pinchChoice(_ scale: CGFloat) -> Bool? {
        guard scale.isFinite else { return nil }
        return scale > 1.15 ? true : scale < 0.87 ? false : nil
    }
}

/// Lets a pinch be seen alongside the player's own gestures.
@MainActor
final class SimultaneousGestures: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        true
    }
}

/// AVPlayerViewController that reports where playback is every few seconds and when the app leaves the
/// foreground (so a kill mid-video keeps the resume point), and where it stopped when it is closed (once).
final class GalleryVideoController: AVPlayerViewController {
    /// Where it stopped, the length, and the picture's size when it closed (GalleryVideoQuality.swift).
    var onClose: ((Double, Double, CGSize) -> Void)?
    /// The long-press info line (what really plays); also gives the picture size at close.
    var infoLine: GalleryVideoInfoLine?
    var onProgress: ((Double, Double) -> Void)?
    /// Sharpens 720p-and-below videos and smooths 30 fps-and-below ones to 60 while this player is up (SuperRes.swift);
    /// nil when both are off or unavailable.
    var superRes: (any SuperResHandle)?
    /// The 'hev1' → 'hvc1' resource loader (GalleryRetag.swift) when retagging: AVAssetResourceLoader holds its
    /// delegate weakly, so the player keeps it here; stopped when the player closes.
    var retagLoader: RetagLoader?
    private var timeObserver: Any?
    private var resignObserver: NSObjectProtocol?
    /// The pinch's delegate (a recognizer holds its delegate weakly).
    private var pinchDelegate: SimultaneousGestures?

    /// Double tap on the left half: back 15 s; right half: forward 15 s (like the in-page players).
    /// Pinch out: fill the screen; pinch in: the whole frame (remembered app-wide).
    override func viewDidLoad() {
        super.viewDidLoad()
        let seek = UITapGestureRecognizer(target: self, action: #selector(seekTap(_:)))
        seek.numberOfTapsRequired = 2
        view.addGestureRecognizer(seek)
        let delegate = SimultaneousGestures()
        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:)))
        pinch.delegate = delegate
        pinchDelegate = delegate
        view.addGestureRecognizer(pinch)
    }

    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        guard gesture.state == .ended, let fill = VideoFit.pinchChoice(gesture.scale) else { return }
        VideoFit.fill = fill
        videoGravity = VideoFit.gravity
        superRes?.followGravity()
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
        let size = infoLine?.pictureSize ?? player?.currentItem?.presentationSize ?? .zero
        player?.pause()
        retagLoader?.stop()
        retagLoader = nil
        report(position, duration, size)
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
    /// `fill`: the page's Fill / Fit choice (nil: the last one here); VideoFit.fill holds it, a pinch changes it.
    /// `quality`: what the page knows of the stream (its versions, whether `url` is the top one) for the info line.
    @MainActor
    static func present(from presenter: UIViewController, url: URL, headers: [String: String], startAt: Double,
                        upscale: Bool = true, retag: Bool = false, fill: Bool? = nil, quality: GalleryQualityInfo? = nil,
                        onProgress: @escaping (Double, Double) -> Void,
                        onClose: @escaping (Double, Double, CGSize) -> Void) {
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
        let item = AVPlayerItem(asset: asset)
        // Top quality: no cap on resolution or bitrate, so an HLS stream climbs to its best version as fast as the
        // network allows (0 / .zero = no limit; the default, set here so nothing else can lower it). That alone still
        // starts low and climbs, and AVFoundation weighs the layer's size; so the page hands over the top version's own
        // playlist when it can (src/ui/media/play-quality.ts nativeSrc): one version, nothing lower to pick.
        item.preferredPeakBitRate = 0
        item.preferredMaximumResolution = .zero
        // Slow network: never play on a starving buffer (that drops frames: the "slow motion" look). The player waits
        // with its spinner until it can keep up; a single-file MP4 also keeps 30 s buffered ahead so a dip in speed
        // is ridden out. HLS keeps the system's own buffer target, so its quality steps down instead of starving.
        if !url.isFileURL, url.pathExtension.lowercased() != "m3u8" { item.preferredForwardBufferDuration = 30 }
        let player = AVPlayer(playerItem: item)
        player.automaticallyWaitsToMinimizeStalling = true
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
        // Fill the screen edge to edge by default (no bars in landscape); the controls stay in the safe area.
        if let fill { VideoFit.fill = fill }
        controller.videoGravity = VideoFit.gravity
        controller.modalPresentationStyle = .fullScreen
        controller.onClose = onClose
        controller.onProgress = onProgress
        controller.retagLoader = loader
        controller.infoLine = GalleryVideoInfoLine(controller: controller, info: quality)
        // Sharpen (the page's setting) and Smooth Motion (native setting, VideoSmooth.isOn) share one overlay.
        controller.superRes = SuperRes.attach(to: controller, player: player, sharpen: upscale, smooth: VideoSmooth.isOn)
        presenter.present(controller, animated: true) {
            player.play()
            controller.startReporting()
        }
    }
}
