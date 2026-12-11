//
//  AnimePlayerViewController.swift — the native anime player ("mini Crunchyroll" on AVPlayer). The page decides
//  WHAT plays (src/ui/anime/player.ts: variant, stream + headers, converted subtitle cues, skip times, the next
//  episode); this controller plays it: AVPlayerLayer with the stream's Referer/Origin headers, subtitles drawn
//  natively, Skip Intro / Credits (auto when the setting says so), the Up Next countdown, double-tap ± the
//  Settings › Anime step, the scrubber with sprite previews, Sub | Dub, quality / speed / version menus, picture in
//  picture (automatic when the app is left, if the setting allows), AirPlay, Now Playing + lock screen controls.
//  Brightness / volume swipes, drag to seek and the lock: AnimePlayerGestures.swift. Every choice that changes WHAT plays (another variant, the next episode,
//  a subtitle track) goes back to the page as an event; the page answers with load() / setSubtitles().
//  Menus, remote commands and Now Playing: AnimePlayerViewController+Menus.swift.
//

import AVFoundation
import AVKit
import HDVoiceCore
import UIKit

@MainActor
final class AnimePlayerViewController: UIViewController {
    /// Events for the page (AnimePlayerPlugin forwards them as plugin listeners).
    var onEvent: ((String, [String: Any]) -> Void)?

    private(set) var config: AnimeEpisodeConfig
    let player = AVPlayer()
    let playerLayer = AVPlayerLayer()
    private let surface = UIView()
    let controls = AnimePlayerControls()
    let subtitles = AnimeSubtitleView()
    private let skipButton = AnimeSkipButton()
    private let nextCard = AnimeNextCard()
    let thumbs = AnimeThumbnailCache()
    var pip: AVPictureInPictureController?
    /// Smooth Motion draws its frames in here: over the picture, under the subtitles and controls (VideoOverlay).
    let pictureOverlay = UIView()
    /// Smooth Motion over the playing episode (SuperRes.attach; a new one per item, nil when it doesn't run).
    var smoother: (any SuperResHandle)?
    /// Brightness / volume swipes, drag to seek, the lock (AnimePlayerGestures.swift).
    var touch: AnimePlayerTouch?

    var cues: [AnimeCueLine] = []
    var selectedTrack: String?
    var rate: Float = 1
    var maxHeight: Int?
    private var timeObserver: Any?
    private var endObserver: NSObjectProtocol?
    private var resignObserver: NSObjectProtocol?
    private var shownPlaying: Bool?
    private var statusObservation: NSKeyValueObservation?
    private var scrubbing = false
    private var controlsShown = true
    private var hideGeneration = 0
    private var cardFrom: Double?
    private var nextCancelled = false
    private var nextSent = false
    private var autoSkipped: Set<String> = []
    private var lastProgress = Date.distantPast
    private var closed = false
    var remoteBefore: RemoteHandler?
    var remoteButtonsBefore: CarButtons = .chapters
    /// The artwork Now Playing shows (or is fetching).
    var artworkFor: URL?

    init(config: AnimeEpisodeConfig) {
        self.config = config
        self.maxHeight = config.maxHeight
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .allButUpsideDown }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation { .landscapeRight }
    override var prefersStatusBarHidden: Bool { !controlsShown }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        playerLayer.player = player
        // Fills the screen edge to edge by default (app-wide VideoFit; a pinch in, or the settings menu's Picture, for the whole frame).
        // Subtitles, controls and the Skip button are laid out against the safe area, not the cropped picture.
        playerLayer.videoGravity = VideoFit.gravity
        view.layer.addSublayer(playerLayer)
        pictureOverlay.isUserInteractionEnabled = false
        for v in [pictureOverlay, surface, subtitles, controls, skipButton, nextCard] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        NSLayoutConstraint.activate([
            pictureOverlay.topAnchor.constraint(equalTo: view.topAnchor),
            pictureOverlay.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            pictureOverlay.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            pictureOverlay.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            surface.topAnchor.constraint(equalTo: view.topAnchor),
            surface.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            surface.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            surface.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            subtitles.topAnchor.constraint(equalTo: view.topAnchor),
            subtitles.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            subtitles.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            subtitles.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            controls.topAnchor.constraint(equalTo: view.topAnchor),
            controls.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            controls.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            controls.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            skipButton.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -18),
            skipButton.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -110),
            nextCard.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -16),
            nextCard.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -110),
        ])
        wireGestures()
        wireControls()
        touch = AnimePlayerTouch(host: self, surface: surface)
        startAudioSession()
        // Leaving the app (or a call) keeps where it stopped.
        let resign = UIApplication.willResignActiveNotification
        resignObserver = NotificationCenter.default.addObserver(forName: resign, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.duration > 0 else { return }
                self.emit("progress", ["position": self.currentTime, "duration": self.duration, "paused": true])
            }
        }
        setupPictureInPicture()
        installRemoteCommands()
        load(config)
    }

    /// Taken down by someone else (the app replaced its screen): still report where it stopped and give back
    /// the remote commands.
    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed, !closed { close() }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        playerLayer.frame = view.bounds
    }

    // MARK: - Loading

    /// Plays `config` (a new episode, or the same one in another variant at its start time).
    func load(_ newConfig: AnimeEpisodeConfig) {
        config = newConfig
        maxHeight = newConfig.maxHeight ?? maxHeight
        cues = newConfig.cues
        selectedTrack = newConfig.selectedTrack
        subtitles.style = newConfig.style
        thumbs.reset()
        thumbs.headers = newConfig.thumbnailHeaders
        cardFrom = nil
        nextCancelled = false
        nextSent = false
        autoSkipped = []
        if let fill = newConfig.fill, fill != VideoFit.fill { setFill(fill, report: false) }
        guard let variant = newConfig.variant else { return fail("This episode has nothing to play") }
        var options: [String: Any] = ["AVURLAssetHTTPHeaderFieldsKey": variant.headers]
        if let cookies = HTTPCookieStorage.shared.cookies(for: variant.url), !cookies.isEmpty {
            options[AVURLAssetHTTPCookiesKey] = cookies
        }
        // A saved episode plays from its package (no headers), on the audio track it was saved with.
        let asset = AVURLAsset(url: variant.url, options: variant.url.isFileURL ? nil : options)
        let item = AVPlayerItem(asset: asset)
        if variant.url.isFileURL { AnimeDownloadStore.selectSavedAudio(asset, in: item) }
        applyQuality(to: item)
        observe(item)
        player.replaceCurrentItem(with: item)
        attachSmoothing()
        if newConfig.startAt > 0 {
            player.seek(to: CMTime(seconds: newConfig.startAt, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
        }
        // Setting the rate (not playImmediately) lets the player wait until it can keep up: on a slow network it starts
        // after a short spinner instead of playing on an empty buffer and dropping frames.
        player.rate = rate
        controls.seriesLabel.text = newConfig.seriesTitle
        controls.titleLabel.text = newConfig.title
        controls.nextButton.isHidden = newConfig.next == nil
        controls.setStep(Int(newConfig.seekStep))
        pip?.canStartPictureInPictureAutomaticallyFromInline = newConfig.autoPip
        refreshAudioSwitch()
        refreshMenus()
        updateNowPlaying(position: newConfig.startAt)
        showControls()
    }

    func setSubtitles(cues newCues: [AnimeCueLine], selected: String?) {
        cues = newCues
        selectedTrack = selected
        refreshMenus()
        tick(currentTime)
    }

    func setThumbnails(_ list: [AnimeThumbTile], headers: [String: String]) {
        config = config.with(thumbnails: list)
        thumbs.headers = headers
    }

    private func observe(_ item: AVPlayerItem) {
        if let token = endObserver { NotificationCenter.default.removeObserver(token) }
        endObserver = NotificationCenter.default.addObserver(forName: AVPlayerItem.didPlayToEndTimeNotification, object: item, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.ended() }
        }
        statusObservation = Self.watchFailure(of: item, for: self)
        if timeObserver == nil {
            timeObserver = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] time in
                MainActor.assumeIsolated { self?.tick(time.seconds) }
            }
        }
    }

    /// KVO can call from any thread: built outside the main actor, and hops to main.
    nonisolated private static func watchFailure(of item: AVPlayerItem, for target: AnimePlayerViewController) -> NSKeyValueObservation {
        item.observe(\.status, options: [.new]) { [weak target] item, _ in
            guard item.status == .failed else { return }
            let message = item.error?.localizedDescription ?? "The episode stopped playing"
            DispatchQueue.main.async { [weak target] in
                MainActor.assumeIsolated { target?.fail(message) }
            }
        }
    }

    func applyQuality(to item: AVPlayerItem?) {
        guard let item else { return }
        if let h = maxHeight {
            item.preferredMaximumResolution = CGSize(width: Double(h) * 16 / 9, height: Double(h))
        } else {
            item.preferredMaximumResolution = .zero
        }
    }

    var currentTime: Double {
        let t = player.currentTime().seconds
        return t.isFinite ? t : 0
    }

    var duration: Double {
        let d = player.currentItem?.duration.seconds ?? 0
        return d.isFinite ? d : 0
    }

    // MARK: - The clock

    private func tick(_ time: Double) {
        let t = time.isFinite ? time : 0
        let length = duration
        if !scrubbing, length > 0 {
            controls.slider.maximumValue = Float(length)
            controls.slider.value = Float(t)
            controls.elapsedLabel.text = Self.clock(t)
            controls.remainingLabel.text = "-" + Self.clock(max(0, length - t))
        }
        if shownPlaying != (player.rate != 0) {
            shownPlaying = player.rate != 0
            controls.setPlaying(player.rate != 0)
        }
        subtitles.show(selectedTrack == nil ? [] : AnimeSubtitleView.active(cues, at: t))
        updateSkip(t)
        updateNextCard(t, length: length)
        subtitles.raised = !nextCard.isHidden ? 190 : (controlsShown || !skipButton.isHidden) ? 120 : 0
        if Date().timeIntervalSince(lastProgress) >= 5, length > 0, player.rate != 0 {
            lastProgress = Date()
            emit("progress", ["position": t, "duration": length])
            updateNowPlaying(position: t)
        }
    }

    private func updateSkip(_ t: Double) {
        guard let range = config.skip(at: t) else {
            skipButton.isHidden = true
            return
        }
        let auto = range.kind == "outro" ? config.autoSkipOutro : config.autoSkipIntro
        let key = "\(range.kind)\(range.start)"
        if auto, !autoSkipped.contains(key) {
            autoSkipped.insert(key)
            seek(to: range.end)
            return
        }
        // The Up Next card takes the place of Skip Credits.
        if range.kind == "outro", !nextCard.isHidden {
            skipButton.isHidden = true
            return
        }
        if skipButton.isHidden || skipButton.tag != Int(range.start) {
            skipButton.tag = Int(range.start)
            skipButton.show(range.label)
        }
    }

    private func updateNextCard(_ t: Double, length: Double) {
        guard let next = config.next, let at = config.nextCardAt(duration: length), t >= at else {
            cardFrom = nil
            nextCard.isHidden = true
            return
        }
        if cardFrom == nil { cardFrom = t }
        guard !nextCancelled else {
            nextCard.isHidden = true
            return
        }
        let left = max(0, Int(((cardFrom ?? t) + config.countdown - t).rounded(.up)))
        nextCard.label.text = config.autoNext ? "UP NEXT IN \(left)" : "UP NEXT"
        nextCard.title.text = next.title
        nextCard.isHidden = false
        if config.autoNext, left == 0, player.rate != 0 { goNext(auto: true) }
    }

    private func ended() {
        if config.next != nil, config.autoNext, !nextCancelled {
            goNext(auto: true)
        } else {
            emit("progress", ["position": duration, "duration": duration, "paused": true])
            showControls(autoHide: false)
        }
    }

    func goNext(auto: Bool) {
        guard config.next != nil, !nextSent else { return }
        nextSent = true
        emit("next", ["auto": auto])
    }

    func seek(to seconds: Double) {
        let length = duration
        let to = max(0, length > 0 ? min(seconds, length - 0.5) : seconds)
        player.seek(to: CMTime(seconds: to, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { [weak self] _ in
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated { self?.tick(to) }
            }
        }
    }

    func togglePlay() {
        if player.rate != 0 {
            player.pause()
            emit("progress", ["position": currentTime, "duration": duration, "paused": true])
            showControls(autoHide: false)
        } else {
            player.rate = rate // waits for enough buffer, like the start (no starving playback)
            showControls()
        }
        updateNowPlaying(position: currentTime)
    }

    func emit(_ event: String, _ data: [String: Any]) {
        onEvent?(event, data)
    }

    func fail(_ message: String) {
        emit("error", ["message": message, "position": currentTime])
        showControls(autoHide: false)
    }

    // MARK: - Controls

    private func wireGestures() {
        let double = UITapGestureRecognizer(target: self, action: #selector(doubleTap(_:)))
        double.numberOfTapsRequired = 2
        let single = UITapGestureRecognizer(target: self, action: #selector(singleTap))
        single.require(toFail: double)
        surface.addGestureRecognizer(double)
        surface.addGestureRecognizer(single)
        // Pinch out: fill the screen; pinch in: the whole frame (remembered app-wide).
        surface.addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:))))
    }

    @objc private func pinched(_ g: UIPinchGestureRecognizer) {
        guard g.state == .ended, let fill = VideoFit.pinchChoice(g.scale) else { return }
        setFill(fill, report: true)
    }

    @objc private func singleTap() {
        if controlsShown { hideControls() } else { showControls() }
    }

    @objc private func doubleTap(_ g: UITapGestureRecognizer) {
        let x = g.location(in: view).x
        let third = view.bounds.width / 3
        let step = config.seekStep
        if x < third {
            seek(to: currentTime - step)
            touch?.flashJump(-step)
        } else if x > third * 2 {
            seek(to: currentTime + step)
            touch?.flashJump(step)
        } else {
            togglePlay()
        }
    }

    private func wireControls() {
        let c = controls
        c.closeButton.addAction(UIAction { [weak self] _ in self?.close() }, for: .touchUpInside)
        c.playPause.addAction(UIAction { [weak self] _ in self?.togglePlay() }, for: .touchUpInside)
        c.back10.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.seek(to: self.currentTime - self.config.seekStep)
        }, for: .touchUpInside)
        c.fwd10.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.seek(to: self.currentTime + self.config.seekStep)
        }, for: .touchUpInside)
        c.lockButton.addAction(UIAction { [weak self] _ in self?.touch?.lock() }, for: .touchUpInside)
        c.nextButton.addAction(UIAction { [weak self] _ in self?.goNext(auto: false) }, for: .touchUpInside)
        c.pipButton.addAction(UIAction { [weak self] _ in self?.togglePictureInPicture() }, for: .touchUpInside)
        c.audioSwitch.addAction(UIAction { [weak self] _ in self?.audioSwitched() }, for: .valueChanged)
        c.slider.addAction(UIAction { [weak self] _ in self?.scrubStarted() }, for: .touchDown)
        c.slider.addAction(UIAction { [weak self] _ in self?.scrubMoved() }, for: .valueChanged)
        for event in [UIControl.Event.touchUpInside, .touchUpOutside, .touchCancel] {
            c.slider.addAction(UIAction { [weak self] _ in self?.scrubEnded() }, for: event)
        }
        skipButton.addAction(UIAction { [weak self] _ in
            guard let self, let range = self.config.skip(at: self.currentTime) else { return }
            self.seek(to: range.end)
        }, for: .touchUpInside)
        nextCard.cancel.addAction(UIAction { [weak self] _ in
            self?.nextCancelled = true
            self?.nextCard.isHidden = true
        }, for: .touchUpInside)
        nextCard.playNow.addAction(UIAction { [weak self] _ in self?.goNext(auto: false) }, for: .touchUpInside)
    }

}

// MARK: - Scrubbing, Sub | Dub, closing

extension AnimePlayerViewController {
    private func scrubStarted() {
        scrubbing = true
        controls.previewBox.isHidden = false
        showControls(autoHide: false)
        scrubMoved()
    }

    private func scrubMoved() {
        let t = Double(controls.slider.value)
        let length = duration
        controls.elapsedLabel.text = Self.clock(t)
        controls.remainingLabel.text = "-" + Self.clock(max(0, length - t))
        controls.previewTime.text = Self.clock(t)
        controls.placePreview(at: length > 0 ? t / length : 0)
        if let tile = config.thumbnails.first(where: { t >= $0.start && t < $0.end }) {
            controls.previewImage.image = thumbs.image(for: tile) { [weak self] in self?.scrubMoved() }
        } else {
            controls.previewImage.image = nil
        }
    }

    private func scrubEnded() {
        guard scrubbing else { return }
        scrubbing = false
        controls.previewBox.isHidden = true
        seek(to: Double(controls.slider.value))
        showControls()
    }

    func showControls(autoHide: Bool = true) {
        // Locked: the controls stay away until the press and hold.
        guard touch?.isLocked != true else { return }
        controlsShown = true
        UIView.animate(withDuration: 0.2) { self.controls.alpha = 1 }
        setNeedsStatusBarAppearanceUpdate()
        hideGeneration += 1
        guard autoHide else { return }
        let generation = hideGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.hideGeneration == generation, self.player.rate != 0, !self.scrubbing else { return }
                self.hideControls()
            }
        }
    }

    func hideControls() {
        controlsShown = false
        hideGeneration += 1
        UIView.animate(withDuration: 0.25) { self.controls.alpha = 0 }
        setNeedsStatusBarAppearanceUpdate()
    }

    private func audioSwitched() {
        let audio = controls.audioSwitch.selectedSegmentIndex == 1 ? "dub" : "sub"
        guard audio != config.variant?.audio, let v = config.variants.first(where: { $0.audio == audio }) else { return }
        emit("variant", ["id": v.id, "position": currentTime])
    }

    func refreshAudioSwitch() {
        let hasDub = config.variants.contains { $0.audio == "dub" }
        let hasSub = config.variants.contains { $0.audio == "sub" }
        controls.audioSwitch.isHidden = !(hasDub && hasSub)
        controls.audioSwitch.selectedSegmentIndex = config.variant?.audio == "dub" ? 1 : 0
    }

    func close() {
        guard !closed else { return }
        closed = true
        if AnimePlayerHolder.current === self { AnimePlayerHolder.current = nil }
        let position = currentTime
        let length = duration
        player.pause()
        teardown()
        emit("closed", ["position": position, "duration": length])
        onEvent = nil
        dismiss(animated: true)
    }

    private func teardown() {
        if let token = timeObserver { player.removeTimeObserver(token) }
        timeObserver = nil
        if let token = endObserver { NotificationCenter.default.removeObserver(token) }
        endObserver = nil
        if let token = resignObserver { NotificationCenter.default.removeObserver(token) }
        resignObserver = nil
        statusObservation = nil
        pip?.stopPictureInPicture()
        touch?.stop()
        smoother?.stop()
        smoother = nil
        restoreRemoteCommands()
        player.replaceCurrentItem(with: nil)
    }

    static func clock(_ seconds: Double) -> String {
        let s = Int(max(0, seconds.isFinite ? seconds : 0))
        let h = s / 3600
        let m = (s % 3600) / 60
        return h > 0 ? String(format: "%d:%02d:%02d", h, m, s % 60) : String(format: "%d:%02d", m, s % 60)
    }
}

/// Smooth Motion's overlay lies over the picture the player layer draws (fill or fit).
extension AnimePlayerViewController: VideoOverlayHost {
    var overlayContainer: UIView? { pictureOverlay }

    var pictureFrame: CGRect { pictureOverlay.layer.convert(playerLayer.videoRect, from: playerLayer) }

    var pictureGravity: AVLayerVideoGravity { playerLayer.videoGravity }

    var pictureOnScreen: Bool { pip?.isPictureInPictureActive != true }
}
