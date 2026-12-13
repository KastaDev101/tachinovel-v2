//
//  GalleryVideoQuality.swift — the truth line of the native full-screen player (owner 2026-12-12: "sometimes this
//  1440p doesn't actually feel like 1440p"). A long press on the picture shows what really plays, e.g.
//  "Playing 2560×1440 · top of 4 versions · 8.4 Mb/s · HEVC · network 31 Mb/s", for 6 s (no buttons, no share).
//  The page (src/ui/media/play-quality.ts) starts streamed videos on their top version's own playlist and sends what it
//  knows of the stream (`quality`: its versions, whether this is the top one, the top one's size, bitrate, codecs);
//  the rest is read from the player: the picture's presentationSize, the access log's indicated bitrate (the version
//  playing) and observed bitrate (the network), the video track's codec, and the asset's own versions when it is a
//  multivariant playlist. The picture size when the player closes goes back to the page (playVideo's width/height),
//  which keeps it as the post's proven resolution.
//

import AVFoundation
import AVKit
import UIKit

/// What the page knows of the stream (playVideo's `quality`); every field optional.
struct GalleryQualityInfo {
    var rungs = 0
    var top = false
    var width = 0
    var height = 0
    var bitrate: Double = 0
    var codecs = ""

    init?(_ raw: [String: Any]?) {
        guard let raw else { return nil }
        rungs = (raw["rungs"] as? NSNumber)?.intValue ?? 0
        top = (raw["top"] as? Bool) ?? false
        width = (raw["width"] as? NSNumber)?.intValue ?? 0
        height = (raw["height"] as? NSNumber)?.intValue ?? 0
        bitrate = (raw["bitrate"] as? NSNumber)?.doubleValue ?? 0
        codecs = String(((raw["codecs"] as? String) ?? "").prefix(120))
    }
}

/// One version's picture size (a multivariant asset's own list).
struct VariantSize: Sendable {
    let width: Int
    let height: Int
}

/// What the asset itself says: its video codec and its versions (read off the main actor; only these values cross).
struct AssetFacts: Sendable {
    var codec: String?
    var variants: [VariantSize] = []
}

/// The long-press info line over a native gallery player, and the last picture size it saw.
@MainActor
final class GalleryVideoInfoLine: NSObject {
    private weak var controller: AVPlayerViewController?
    private let info: GalleryQualityInfo?
    private let label = PaddedLabel()
    private var hideWork: DispatchWorkItem?
    /// The asset's own versions (a multivariant playlist), read once in the background.
    private var assetVariants: [VariantSize] = []
    /// The video track's codec of a single file, read once in the background.
    private var trackCodec: String?

    init(controller: AVPlayerViewController, info: GalleryQualityInfo?) {
        self.controller = controller
        self.info = info
        super.init()
        let press = UILongPressGestureRecognizer(target: self, action: #selector(pressed(_:)))
        press.minimumPressDuration = 0.55
        controller.view.addGestureRecognizer(press)
        label.numberOfLines = 0
        label.font = .systemFont(ofSize: 13, weight: .medium)
        label.textColor = .white
        label.backgroundColor = UIColor.black.withAlphaComponent(0.72)
        label.layer.cornerRadius = 12
        label.layer.masksToBounds = true
        label.alpha = 0
        label.isUserInteractionEnabled = false
        label.translatesAutoresizingMaskIntoConstraints = false
        controller.view.addSubview(label)
        let guide = controller.view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: guide.leadingAnchor, constant: 12),
            label.trailingAnchor.constraint(lessThanOrEqualTo: guide.trailingAnchor, constant: -12),
            label.topAnchor.constraint(equalTo: guide.topAnchor, constant: 56),
        ])
        loadVariants()
    }

    /// The picture's size now (zero while unknown).
    var pictureSize: CGSize {
        controller?.player?.currentItem?.presentationSize ?? .zero
    }

    private func loadVariants() {
        guard let asset = controller?.player?.currentItem?.asset as? AVURLAsset else { return }
        Task { [weak self] in
            let facts = await Self.facts(of: asset)
            self?.trackCodec = facts.codec
            self?.assetVariants = facts.variants
        }
    }

    nonisolated private static func facts(of asset: AVURLAsset) async -> AssetFacts {
        var out = AssetFacts()
        if let track = try? await asset.loadTracks(withMediaType: .video).first,
           let descs = try? await track.load(.formatDescriptions) {
            out.codec = descs.lazy.compactMap { codecName(CMFormatDescriptionGetMediaSubType($0)) }.first
        }
        guard !asset.url.isFileURL, let list = try? await asset.load(.variants) else { return out }
        out.variants = list.compactMap { v in
            guard let size = v.videoAttributes?.presentationSize, size.width > 0 else { return nil }
            return VariantSize(width: Int(size.width), height: Int(size.height))
        }
        return out
    }

    nonisolated static func codecName(_ code: FourCharCode) -> String? {
        switch code {
        case kCMVideoCodecType_HEVC, 0x6865_7631: return "HEVC" // 'hvc1', 'hev1'
        case kCMVideoCodecType_H264: return "H.264"
        case 0x6176_3031: return "AV1" // 'av01'
        default: return nil
        }
    }

    @objc private func pressed(_ gesture: UILongPressGestureRecognizer) {
        guard gesture.state == .began else { return }
        label.text = describe()
        hideWork?.cancel()
        UIView.animate(withDuration: 0.18) { self.label.alpha = 1 }
        let work = DispatchWorkItem { [weak self] in
            MainActor.assumeIsolated {
                guard let label = self?.label else { return }
                UIView.animate(withDuration: 0.18) { label.alpha = 0 }
            }
        }
        hideWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 6, execute: work)
    }

    /// "Playing 2560×1440 · top of 4 versions · 8.4 Mb/s · HEVC · network 31 Mb/s".
    func describe() -> String {
        guard let item = controller?.player?.currentItem else { return "Not playing yet" }
        var parts: [String] = []
        let size = item.presentationSize
        parts.append(size.width > 0 ? "Playing \(Int(size.width))×\(Int(size.height))" : "Not playing yet")
        let event = item.accessLog()?.events.last
        if let info, info.rungs > 1 {
            if info.top {
                parts.append("top of \(info.rungs) versions")
            } else {
                parts.append("automatic (top \(info.width)×\(info.height))")
            }
        } else if assetVariants.count > 1 {
            let best = assetVariants.max { $0.width * $0.height < $1.width * $1.height }
            let atTop = best.map { Int(size.width) == $0.width && Int(size.height) == $0.height } ?? false
            parts.append(atTop ? "top of \(assetVariants.count) versions" : "automatic (top \(best?.width ?? 0)×\(best?.height ?? 0))")
        } else if let asset = item.asset as? AVURLAsset {
            parts.append(asset.url.isFileURL ? "saved file" : asset.url.pathExtension.lowercased() == "m3u8" ? "one version" : "single file")
        }
        let indicated = (event?.indicatedBitrate ?? 0) > 0 ? event?.indicatedBitrate ?? 0 : info?.bitrate ?? 0
        if indicated > 0 { parts.append(String(format: "%.1f Mb/s", indicated / 1e6)) }
        if let codec = codecName() { parts.append(codec) }
        if let observed = event?.observedBitrate, observed > 0 { parts.append(String(format: "network %.0f Mb/s", observed / 1e6)) }
        return parts.joined(separator: " · ")
    }

    private func codecName() -> String? {
        if let trackCodec { return trackCodec }
        let c = info?.codecs ?? ""
        if c.contains("hvc1") || c.contains("hev1") { return "HEVC" }
        if c.contains("avc1") { return "H.264" }
        if c.contains("av01") { return "AV1" }
        return nil
    }
}

/// A label with room around its text.
final class PaddedLabel: UILabel {
    override func drawText(in rect: CGRect) {
        super.drawText(in: rect.inset(by: UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 12)))
    }

    override var intrinsicContentSize: CGSize {
        let size = super.intrinsicContentSize
        return CGSize(width: size.width + 24, height: size.height + 20)
    }
}
