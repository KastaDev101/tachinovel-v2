//
//  AnimePlayerControls.swift — the anime player's on-screen controls (views and layout only; the controller in
//  AnimePlayerViewController.swift wires them): close, titles, lock, subtitles / settings menus, AirPlay, picture in
//  picture, back / play / forward (by the Settings › Anime step), Sub | Dub, the scrubber with its preview, Next
//  Episode; plus the Skip button and the Up Next card, which also show while the controls are hidden.
//

import AVKit
import UIKit

@MainActor
final class AnimePlayerControls: UIView {
    let closeButton = AnimePlayerControls.iconButton("xmark", size: 18, label: "Close")
    let captionsButton = AnimePlayerControls.iconButton("captions.bubble", size: 20, label: "Subtitles")
    let settingsButton = AnimePlayerControls.iconButton("gearshape", size: 20, label: "Quality and speed")
    let pipButton = AnimePlayerControls.iconButton("pip.enter", size: 20, label: "Picture in Picture")
    let lockButton = AnimePlayerControls.iconButton("lock", size: 19, label: "Lock the screen")
    let routePicker = AVRoutePickerView()
    let seriesLabel = UILabel()
    let titleLabel = UILabel()
    let back10 = AnimePlayerControls.iconButton("gobackward.10", size: 30, label: "Back 10 seconds")
    let playPause = AnimePlayerControls.iconButton("pause.fill", size: 40, label: "Pause")
    let fwd10 = AnimePlayerControls.iconButton("goforward.10", size: 30, label: "Forward 10 seconds")
    let audioSwitch = UISegmentedControl(items: ["Sub", "Dub"])
    let slider = UISlider()
    let elapsedLabel = UILabel()
    let remainingLabel = UILabel()
    let nextButton = UIButton(type: .system)
    let previewBox = UIView()
    let previewImage = UIImageView()
    let previewTime = UILabel()
    private let shade = CAGradientLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        shade.colors = [
            UIColor.black.withAlphaComponent(0.6).cgColor,
            UIColor.black.withAlphaComponent(0.15).cgColor,
            UIColor.black.withAlphaComponent(0.15).cgColor,
            UIColor.black.withAlphaComponent(0.7).cgColor,
        ]
        shade.locations = [0, 0.3, 0.65, 1]
        layer.addSublayer(shade)
        build()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        shade.frame = bounds
    }

    /// Touches on the empty shade fall through to the picture (tap to hide, double-tap to seek).
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        let hit = super.hitTest(point, with: event)
        return hit === self ? nil : hit
    }

    static func iconButton(_ symbol: String, size: CGFloat, label: String) -> UIButton {
        let button = UIButton(type: .system)
        button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: .semibold)), for: .normal)
        button.tintColor = .white
        button.accessibilityLabel = label
        button.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
        ])
        return button
    }

    /// The back / forward buttons jump `step` seconds (5, 10, 15 or 30: the symbols that exist).
    func setStep(_ step: Int) {
        let config = UIImage.SymbolConfiguration(pointSize: 30, weight: .semibold)
        back10.setImage(UIImage(systemName: "gobackward.\(step)", withConfiguration: config), for: .normal)
        fwd10.setImage(UIImage(systemName: "goforward.\(step)", withConfiguration: config), for: .normal)
        back10.accessibilityLabel = "Back \(step) seconds"
        fwd10.accessibilityLabel = "Forward \(step) seconds"
    }

    func setPlaying(_ playing: Bool) {
        let name = playing ? "pause.fill" : "play.fill"
        playPause.setImage(UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: 40, weight: .semibold)), for: .normal)
        playPause.accessibilityLabel = playing ? "Pause" : "Play"
    }

    private func build() {
        let titles = UIStackView(arrangedSubviews: [seriesLabel, titleLabel])
        titles.axis = .vertical
        titles.alignment = .center
        seriesLabel.font = .systemFont(ofSize: 12, weight: .regular)
        seriesLabel.textColor = UIColor.white.withAlphaComponent(0.7)
        titleLabel.font = .systemFont(ofSize: 15, weight: .semibold)
        titleLabel.textColor = .white
        routePicker.tintColor = .white
        routePicker.activeTintColor = .systemBlue
        routePicker.prioritizesVideoDevices = true
        let top = UIStackView(arrangedSubviews: [closeButton, titles, lockButton, pipButton, routePicker, captionsButton, settingsButton])
        top.alignment = .center
        top.spacing = 6
        titles.setContentHuggingPriority(.defaultLow, for: .horizontal)
        titles.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        let middle = UIStackView(arrangedSubviews: [back10, playPause, fwd10])
        middle.alignment = .center
        middle.spacing = 48

        for label in [elapsedLabel, remainingLabel] {
            label.font = .monospacedDigitSystemFont(ofSize: 12.5, weight: .regular)
            label.textColor = .white
        }
        slider.minimumTrackTintColor = UIColor(red: 0.66, green: 0.71, blue: 1, alpha: 1)
        slider.maximumTrackTintColor = UIColor.white.withAlphaComponent(0.3)
        slider.setThumbImage(Self.thumb(), for: .normal)
        let scrub = UIStackView(arrangedSubviews: [elapsedLabel, slider, remainingLabel])
        scrub.alignment = .center
        scrub.spacing = 10

        audioSwitch.selectedSegmentIndex = 0
        audioSwitch.selectedSegmentTintColor = UIColor.white.withAlphaComponent(0.35)
        audioSwitch.setTitleTextAttributes([.foregroundColor: UIColor.white], for: .normal)
        nextButton.setTitle("Next Episode", for: .normal)
        nextButton.setImage(UIImage(systemName: "forward.end.fill"), for: .normal)
        nextButton.semanticContentAttribute = .forceRightToLeft
        nextButton.tintColor = .white
        nextButton.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        let spacer = UIView()
        let row = UIStackView(arrangedSubviews: [audioSwitch, spacer, nextButton])
        row.alignment = .center

        let bottom = UIStackView(arrangedSubviews: [row, scrub])
        bottom.axis = .vertical
        bottom.spacing = 8

        buildPreview()
        for v in [top, middle, bottom, previewBox] as [UIView] {
            v.translatesAutoresizingMaskIntoConstraints = false
            addSubview(v)
        }
        let guide = safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            top.topAnchor.constraint(equalTo: guide.topAnchor, constant: 4),
            top.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 8),
            top.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -8),
            middle.centerXAnchor.constraint(equalTo: centerXAnchor),
            middle.centerYAnchor.constraint(equalTo: centerYAnchor),
            bottom.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 16),
            bottom.trailingAnchor.constraint(equalTo: guide.trailingAnchor, constant: -16),
            bottom.bottomAnchor.constraint(equalTo: guide.bottomAnchor, constant: -10),
            audioSwitch.widthAnchor.constraint(equalToConstant: 140),
            routePicker.widthAnchor.constraint(equalToConstant: 44),
            routePicker.heightAnchor.constraint(equalToConstant: 44),
            elapsedLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 48),
            remainingLabel.widthAnchor.constraint(greaterThanOrEqualToConstant: 48),
            previewBox.bottomAnchor.constraint(equalTo: slider.topAnchor, constant: -14),
            previewBox.centerXAnchor.constraint(equalTo: slider.leadingAnchor),
        ])
    }

    private func buildPreview() {
        previewBox.isHidden = true
        previewBox.isUserInteractionEnabled = false
        previewImage.contentMode = .scaleAspectFill
        previewImage.clipsToBounds = true
        previewImage.layer.cornerRadius = 6
        previewImage.layer.borderWidth = 2
        previewImage.layer.borderColor = UIColor.white.cgColor
        previewImage.backgroundColor = UIColor(white: 0.13, alpha: 1)
        previewTime.font = .monospacedDigitSystemFont(ofSize: 12, weight: .semibold)
        previewTime.textColor = .white
        previewTime.textAlignment = .center
        let stack = UIStackView(arrangedSubviews: [previewImage, previewTime])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 4
        stack.translatesAutoresizingMaskIntoConstraints = false
        previewBox.addSubview(stack)
        NSLayoutConstraint.activate([
            previewImage.widthAnchor.constraint(equalToConstant: 160),
            previewImage.heightAnchor.constraint(equalToConstant: 90),
            stack.topAnchor.constraint(equalTo: previewBox.topAnchor),
            stack.bottomAnchor.constraint(equalTo: previewBox.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: previewBox.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: previewBox.trailingAnchor),
        ])
    }

    /// Moves the preview over the slider's thumb (`fraction` 0…1 of the track).
    func placePreview(at fraction: Double) {
        let track = slider.trackRect(forBounds: slider.bounds)
        let x = track.minX + track.width * CGFloat(min(1, max(0, fraction)))
        previewBox.transform = CGAffineTransform(translationX: x, y: 0)
    }

    private static func thumb() -> UIImage {
        UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16)).image { ctx in
            UIColor.white.setFill()
            ctx.cgContext.fillEllipse(in: CGRect(x: 0, y: 0, width: 16, height: 16))
        }
    }
}

/// The Skip Intro / Skip Credits button.
@MainActor
final class AnimeSkipButton: UIButton {
    override init(frame: CGRect) {
        super.init(frame: frame)
        var config = UIButton.Configuration.plain()
        config.baseForegroundColor = .white
        config.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 18, bottom: 10, trailing: 18)
        configuration = config
        backgroundColor = UIColor.black.withAlphaComponent(0.55)
        layer.cornerRadius = 8
        layer.borderWidth = 1.5
        layer.borderColor = UIColor.white.withAlphaComponent(0.85).cgColor
        isHidden = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    func show(_ title: String) {
        var text = AttributedString(title)
        text.font = UIFont.systemFont(ofSize: 15, weight: .bold)
        configuration?.attributedTitle = text
        isHidden = false
    }
}

/// "Up Next in 5 · Episode 2: … [Cancel] [Play Now]".
@MainActor
final class AnimeNextCard: UIView {
    let label = UILabel()
    let title = UILabel()
    let cancel = UIButton(type: .system)
    let playNow = UIButton(type: .system)

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor(red: 0.08, green: 0.08, blue: 0.1, alpha: 0.88)
        layer.cornerRadius = 12
        isHidden = true
        label.font = .systemFont(ofSize: 12, weight: .semibold)
        label.textColor = UIColor.white.withAlphaComponent(0.7)
        title.font = .systemFont(ofSize: 15, weight: .bold)
        title.textColor = .white
        for (button, text) in [(cancel, "Cancel"), (playNow, "Play Now")] {
            var config = button === playNow ? UIButton.Configuration.filled() : UIButton.Configuration.gray()
            config.title = text
            config.cornerStyle = .capsule
            config.baseForegroundColor = button === playNow ? UIColor(red: 0.1, green: 0.12, blue: 0.3, alpha: 1) : .white
            if button === playNow { config.baseBackgroundColor = UIColor(red: 0.66, green: 0.71, blue: 1, alpha: 1) }
            button.configuration = config
        }
        let buttons = UIStackView(arrangedSubviews: [UIView(), cancel, playNow])
        buttons.spacing = 8
        let stack = UIStackView(arrangedSubviews: [label, title, buttons])
        stack.axis = .vertical
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            widthAnchor.constraint(equalToConstant: 290),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }
}
