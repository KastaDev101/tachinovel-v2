//
//  AnimePlayerGestures.swift — the anime player's touch layer (AnimePlayerTouch, owned by AnimePlayerViewController):
//  a vertical swipe on the left half sets the screen's brightness, on the right half the volume (through a hidden
//  MPVolumeView's slider: there is no public volume setter; with it on screen the system volume HUD stays away, so the
//  hardware buttons show this HUD instead); a sideways drag seeks with a time preview (and the sprite thumbnail when
//  the site has one); a double-tap's jump flashes its step; the lock stops every touch until a press and hold. The
//  brightness it changed goes back when the player closes or the app is left.
//

import AVFoundation
import MediaPlayer
import UIKit

@MainActor
final class AnimePlayerTouch: NSObject, UIGestureRecognizerDelegate {
    private enum Mode {
        case idle, seek, brightness, volume
    }

    private weak var host: AnimePlayerViewController?
    private let hud = AnimeGestureHUD()
    private let shield = AnimeLockShield()
    private let volumeView = MPVolumeView(frame: CGRect(x: -400, y: -400, width: 120, height: 40))
    private var pan: UIPanGestureRecognizer?
    private var mode = Mode.idle
    private var startLevel: Float = 0
    private var seekFrom: Double = 0
    private var seekTo: Double = 0
    /// The brightness before the first swipe (put back on close and when the app is left).
    private var brightnessBefore: CGFloat?
    /// Set while this player moves the volume itself (the hardware-button HUD then stays quiet).
    private var settingVolume = false
    private var volumeObservation: NSKeyValueObservation?
    private var resignObserver: NSObjectProtocol?
    private(set) var isLocked = false

    init(host: AnimePlayerViewController, surface: UIView) {
        self.host = host
        super.init()
        let view: UIView = host.viewIfLoaded ?? surface
        volumeView.alpha = 0.01
        volumeView.isUserInteractionEnabled = false
        view.addSubview(volumeView)
        for v in [hud, shield] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(v)
        }
        NSLayoutConstraint.activate([
            hud.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            hud.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            shield.topAnchor.constraint(equalTo: view.topAnchor),
            shield.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            shield.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            shield.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        let recognizer = UIPanGestureRecognizer(target: self, action: #selector(panned(_:)))
        recognizer.maximumNumberOfTouches = 1
        recognizer.delegate = self
        surface.addGestureRecognizer(recognizer)
        pan = recognizer
        let hold = UILongPressGestureRecognizer(target: self, action: #selector(held(_:)))
        hold.minimumPressDuration = 0.8
        shield.addGestureRecognizer(hold)
        shield.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(shieldTapped)))
        volumeObservation = Self.watchVolume(for: self)
        let resign = UIApplication.willResignActiveNotification
        resignObserver = NotificationCenter.default.addObserver(forName: resign, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.restoreBrightness() }
        }
    }

    /// Stops watching and puts the brightness back (the player is closing).
    func stop() {
        restoreBrightness()
        volumeObservation = nil
        if let token = resignObserver { NotificationCenter.default.removeObserver(token) }
        resignObserver = nil
    }

    // MARK: - The lock

    func lock() {
        guard !isLocked else { return }
        isLocked = true
        host?.hideControls()
        shield.isHidden = false
        shield.showHint()
    }

    @objc private func held(_ g: UILongPressGestureRecognizer) {
        guard g.state == .began, isLocked else { return }
        isLocked = false
        shield.isHidden = true
        host?.showControls()
    }

    @objc private func shieldTapped() {
        shield.showHint()
    }

    // MARK: - Double-tap flash

    /// "−10 s" / "+10 s" on the side that was tapped.
    func flashJump(_ seconds: Double) {
        let n = Int(abs(seconds))
        hud.flash(symbol: seconds < 0 ? "gobackward" : "goforward", text: "\(n) s")
    }

    // MARK: - Swipes and drags

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
        // A pinch (Fill / Fit) may start while one finger is down; the swipe then stands aside (see changed()).
        other is UIPinchGestureRecognizer
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard !isLocked, let view = gestureRecognizer.view else { return false }
        // Near the top or bottom edge the system's own swipes (Control Center, the home bar) win.
        let y = gestureRecognizer.location(in: view).y
        return y > 28 && y < view.bounds.height - 28
    }

    @objc private func panned(_ g: UIPanGestureRecognizer) {
        guard let host, let view = g.view else { return }
        switch g.state {
        case .began:
            began(g, in: view, host: host)
        case .changed:
            if pinching(view) {
                mode = .idle
                hud.hide(after: 0)
                return
            }
            changed(g.translation(in: view), in: view.bounds.size, host: host)
        case .ended:
            if mode == .seek { host.seek(to: seekTo) }
            mode = .idle
            hud.hide(after: 0.5)
        case .cancelled, .failed:
            mode = .idle
            hud.hide(after: 0)
        default:
            break
        }
    }

    private func pinching(_ view: UIView) -> Bool {
        view.gestureRecognizers?.contains { $0 is UIPinchGestureRecognizer && ($0.state == .began || $0.state == .changed) } ?? false
    }

    private func began(_ g: UIPanGestureRecognizer, in view: UIView, host: AnimePlayerViewController) {
        let velocity = g.velocity(in: view)
        if abs(velocity.x) > abs(velocity.y) {
            guard host.duration > 0 else {
                mode = .idle
                return
            }
            mode = .seek
            seekFrom = host.currentTime
            seekTo = seekFrom
        } else if g.location(in: view).x < view.bounds.width / 2 {
            mode = .brightness
            startLevel = Float(screen?.brightness ?? 0.5)
        } else {
            mode = .volume
            startLevel = AVAudioSession.sharedInstance().outputVolume
        }
    }

    private func changed(_ moved: CGPoint, in size: CGSize, host: AnimePlayerViewController) {
        switch mode {
        case .idle:
            return
        case .seek:
            let length = host.duration
            // A full sideways swipe covers two minutes (or the whole episode when it's shorter).
            let span = min(120, length)
            seekTo = min(max(0, seekFrom + Double(moved.x / max(1, size.width)) * span), max(0, length - 0.5))
            let delta = seekTo - seekFrom
            hud.showSeek(
                time: "\(AnimePlayerViewController.clock(seekTo)) / \(AnimePlayerViewController.clock(length))",
                delta: (delta < 0 ? "−" : "+") + AnimePlayerViewController.clock(abs(delta)),
                image: seekThumbnail(host)
            )
        case .brightness:
            let value = level(moved, in: size)
            if brightnessBefore == nil { brightnessBefore = screen?.brightness }
            screen?.brightness = CGFloat(value)
            hud.showLevel(symbol: value < 0.35 ? "sun.min.fill" : "sun.max.fill", value: value)
        case .volume:
            let value = level(moved, in: size)
            setVolume(value)
            hud.showLevel(symbol: Self.speaker(value), value: value)
        }
    }

    /// The site's sprite picture at the drag's target (nil while it loads; the HUD gets it when it arrives).
    private func seekThumbnail(_ host: AnimePlayerViewController) -> UIImage? {
        let target = seekTo
        guard let tile = host.config.thumbnails.first(where: { target >= $0.start && target < $0.end }) else { return nil }
        return host.thumbs.image(for: tile) { [weak self] in self?.refreshSeek() }
    }

    private func refreshSeek() {
        guard mode == .seek, let host else { return }
        hud.setThumbnail(seekThumbnail(host))
    }

    /// Up = more; a swipe over most of the height goes from none to full.
    private func level(_ moved: CGPoint, in size: CGSize) -> Float {
        min(1, max(0, startLevel - Float(moved.y / max(1, size.height * 0.8))))
    }

    private var screen: UIScreen? {
        host?.view.window?.windowScene?.screen
    }

    func restoreBrightness() {
        guard let before = brightnessBefore else { return }
        brightnessBefore = nil
        screen?.brightness = before
    }

    // MARK: - Volume

    private func setVolume(_ value: Float) {
        guard let slider = volumeView.subviews.compactMap({ $0 as? UISlider }).first else { return }
        settingVolume = true
        slider.setValue(value, animated: false)
        slider.sendActions(for: .valueChanged)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in
            MainActor.assumeIsolated { self?.settingVolume = false }
        }
    }

    /// The hardware buttons (the system HUD stays away while the hidden volume view is up): this HUD shows the level.
    private func volumeChanged(_ value: Float) {
        guard !settingVolume, mode != .volume else { return }
        hud.showLevel(symbol: Self.speaker(value), value: value)
        hud.hide(after: 1.2)
    }

    private static func speaker(_ value: Float) -> String {
        value <= 0 ? "speaker.slash.fill" : value < 0.34 ? "speaker.wave.1.fill" : value < 0.67 ? "speaker.wave.2.fill" : "speaker.wave.3.fill"
    }

    /// KVO can call from any thread: built outside the main actor, and hops to main.
    nonisolated private static func watchVolume(for target: AnimePlayerTouch) -> NSKeyValueObservation {
        AVAudioSession.sharedInstance().observe(\.outputVolume, options: [.new]) { [weak target] _, change in
            guard let value = change.newValue else { return }
            DispatchQueue.main.async { [weak target] in
                MainActor.assumeIsolated { target?.volumeChanged(value) }
            }
        }
    }
}

/// The level of a swipe (a symbol and a bar), a drag's seek target (time, ±change, sprite picture) or a double-tap's
/// jump, mid-screen.
@MainActor
final class AnimeGestureHUD: UIView {
    private let thumb = UIImageView()
    private let icon = UIImageView()
    private let bar = UIProgressView(progressViewStyle: .bar)
    private let label = UILabel()
    private let detail = UILabel()
    private var hideGeneration = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor.black.withAlphaComponent(0.62)
        layer.cornerRadius = 14
        isUserInteractionEnabled = false
        alpha = 0
        thumb.contentMode = .scaleAspectFill
        thumb.clipsToBounds = true
        thumb.layer.cornerRadius = 6
        icon.tintColor = .white
        icon.contentMode = .scaleAspectFit
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 18, weight: .semibold)
        bar.progressTintColor = .white
        bar.trackTintColor = UIColor.white.withAlphaComponent(0.3)
        label.font = .monospacedDigitSystemFont(ofSize: 16, weight: .semibold)
        label.textColor = .white
        label.textAlignment = .center
        detail.font = .monospacedDigitSystemFont(ofSize: 13, weight: .regular)
        detail.textColor = UIColor.white.withAlphaComponent(0.7)
        detail.textAlignment = .center
        let row = UIStackView(arrangedSubviews: [icon, bar, label])
        row.alignment = .center
        row.spacing = 10
        let stack = UIStackView(arrangedSubviews: [thumb, row, detail])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 10),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -10),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -16),
            thumb.widthAnchor.constraint(equalToConstant: 160),
            thumb.heightAnchor.constraint(equalToConstant: 90),
            bar.widthAnchor.constraint(equalToConstant: 120),
            icon.widthAnchor.constraint(equalToConstant: 24),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    func showLevel(symbol: String, value: Float) {
        thumb.isHidden = true
        icon.isHidden = false
        icon.image = UIImage(systemName: symbol)
        bar.isHidden = false
        bar.progress = value
        label.isHidden = true
        detail.isHidden = true
        appear()
    }

    func showSeek(time: String, delta: String, image: UIImage?) {
        setThumbnail(image)
        icon.isHidden = true
        bar.isHidden = true
        label.isHidden = false
        label.text = time
        detail.isHidden = false
        detail.text = delta
        appear()
    }

    func setThumbnail(_ image: UIImage?) {
        thumb.image = image
        thumb.isHidden = image == nil
    }

    func flash(symbol: String, text: String) {
        thumb.isHidden = true
        icon.isHidden = false
        icon.image = UIImage(systemName: symbol)
        bar.isHidden = true
        label.isHidden = false
        label.text = text
        detail.isHidden = true
        appear()
        hide(after: 0.6)
    }

    func hide(after delay: Double) {
        hideGeneration += 1
        let generation = hideGeneration
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.hideGeneration == generation else { return }
                UIView.animate(withDuration: 0.2) { self.alpha = 0 }
            }
        }
    }

    private func appear() {
        hideGeneration += 1
        alpha = 1
    }
}

/// Over everything while the screen is locked: takes every touch; a tap shows how to unlock (press and hold).
@MainActor
final class AnimeLockShield: UIView {
    private let hint = UILabel()
    private var hintGeneration = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        backgroundColor = .clear
        hint.text = "  Screen locked · press and hold to unlock  "
        hint.font = .systemFont(ofSize: 13, weight: .semibold)
        hint.textColor = .white
        hint.backgroundColor = UIColor.black.withAlphaComponent(0.62)
        hint.layer.cornerRadius = 15
        hint.clipsToBounds = true
        hint.textAlignment = .center
        hint.alpha = 0
        hint.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hint)
        NSLayoutConstraint.activate([
            hint.centerXAnchor.constraint(equalTo: centerXAnchor),
            hint.topAnchor.constraint(equalTo: safeAreaLayoutGuide.topAnchor, constant: 14),
            hint.heightAnchor.constraint(equalToConstant: 30),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    func showHint() {
        hintGeneration += 1
        let generation = hintGeneration
        UIView.animate(withDuration: 0.2) { self.hint.alpha = 1 }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.hintGeneration == generation else { return }
                UIView.animate(withDuration: 0.3) { self.hint.alpha = 0 }
            }
        }
    }
}
