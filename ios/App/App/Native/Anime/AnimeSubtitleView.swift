//
//  AnimeSubtitleView.swift — the anime player's subtitle lines (drawn natively from the cues the page converted,
//  so SRT-in-.vtt with {\an8}, ASS and VTT all look the same and follow the user's size / colour / background),
//  and the seek-preview sprites (downloaded once per sheet with the stream's headers, cropped per tile).
//

import UIKit

@MainActor
final class AnimeSubtitleView: UIView {
    private let topLabel = UILabel()
    private let bottomLabel = UILabel()
    private var topAlign = 1
    private var bottomAlign = 1
    private var shownKey = ""

    var style = AnimeSubtitleStyle() {
        didSet { shownKey = "" }
    }

    /// Extra room at the bottom while the controls, the Skip button or the Up Next card are up.
    var raised: CGFloat = 0 {
        didSet { if raised != oldValue { setNeedsLayout() } }
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        for label in [topLabel, bottomLabel] {
            label.numberOfLines = 0
            label.textAlignment = .center
            addSubview(label)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        nil
    }

    func show(_ cues: [AnimeCueLine]) {
        let key = cues.map { "\($0.start)|\($0.text)" }.joined(separator: "\n") + style.size + style.color + style.background
        guard key != shownKey else { return }
        shownKey = key
        let top = cues.filter(\.top)
        let bottom = cues.filter { !$0.top }
        topAlign = top.first?.align ?? 1
        bottomAlign = bottom.first?.align ?? 1
        topLabel.attributedText = attributed(top)
        bottomLabel.attributedText = attributed(bottom)
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        place(topLabel, align: topAlign)
        topLabel.frame.origin.y = safeAreaInsets.top + 14
        let bottom = place(bottomLabel, align: bottomAlign)
        bottomLabel.frame.origin.y = bounds.height - safeAreaInsets.bottom - 22 - raised - bottom
    }

    /// Sizes and places `label` across (left / centre / right inside the safe area); returns its height.
    @discardableResult
    private func place(_ label: UILabel, align: Int) -> CGFloat {
        let margin: CGFloat = 20
        let width = max(0, bounds.width - safeAreaInsets.left - safeAreaInsets.right - margin * 2)
        let size = label.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let left = safeAreaInsets.left + margin
        let shown = min(size.width, width)
        let x: CGFloat
        switch align {
        case 0: x = left
        case 2: x = left + width - shown
        default: x = left + (width - shown) / 2
        }
        label.textAlignment = align == 0 ? .left : align == 2 ? .right : .center
        label.frame = CGRect(x: x, y: label.frame.minY, width: shown, height: size.height)
        return size.height
    }

    /// The cues showing at `t` (sorted by start; binary search, then back over the ones still on).
    static func active(_ cues: [AnimeCueLine], at t: Double) -> [AnimeCueLine] {
        var lo = 0
        var hi = cues.count
        while lo < hi {
            let mid = (lo + hi) / 2
            if cues[mid].start <= t { lo = mid + 1 } else { hi = mid }
        }
        var out: [AnimeCueLine] = []
        var i = lo - 1
        while i >= 0, out.count < 6 {
            let c = cues[i]
            if c.end > t { out.insert(c, at: 0) }
            if t - c.start > 120 { break }
            i -= 1
        }
        return out
    }

    // MARK: - Text

    private func attributed(_ cues: [AnimeCueLine]) -> NSAttributedString? {
        guard !cues.isEmpty else { return nil }
        let out = NSMutableAttributedString()
        for (n, cue) in cues.enumerated() {
            if n > 0 { out.append(NSAttributedString(string: "\n", attributes: baseAttributes(italic: false, bold: false, underline: false))) }
            out.append(spans(cue.text))
        }
        return out
    }

    /// "<i>a</i> &amp; <b>b</b>" → styled runs (styles carry over line breaks, like the page's cueSpans).
    private func spans(_ markup: String) -> NSAttributedString {
        let out = NSMutableAttributedString()
        var italic = false
        var bold = false
        var underline = false
        var rest = Substring(markup)
        while !rest.isEmpty {
            if let tag = rest.range(of: "^</?[ibu]>", options: .regularExpression) {
                let t = rest[tag]
                let on = !t.hasPrefix("</")
                let letter: Character = t.dropFirst(on ? 1 : 2).first ?? "u"
                switch letter {
                case "i": italic = on
                case "b": bold = on
                default: underline = on
                }
                rest = rest[tag.upperBound...]
                continue
            }
            let end = rest.dropFirst().firstIndex(of: "<") ?? rest.endIndex
            let text = Self.decodeEntities(String(rest[rest.startIndex..<end]))
            out.append(NSAttributedString(string: text, attributes: baseAttributes(italic: italic, bold: bold, underline: underline)))
            rest = rest[end...]
        }
        return out
    }

    private func baseAttributes(italic: Bool, bold: Bool, underline: Bool) -> [NSAttributedString.Key: Any] {
        var font = UIFont.systemFont(ofSize: style.pointSize, weight: bold ? .heavy : .semibold)
        var descriptor = font.fontDescriptor
        if style.font == "serif", let d = descriptor.withDesign(.serif) { descriptor = d }
        if style.font == "rounded", let d = descriptor.withDesign(.rounded) { descriptor = d }
        if italic, let d = descriptor.withSymbolicTraits(descriptor.symbolicTraits.union(.traitItalic)) { descriptor = d }
        font = UIFont(descriptor: descriptor, size: style.pointSize)
        var attrs: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: Self.color(style.color)]
        if underline { attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue }
        switch style.background {
        case "box":
            attrs[.backgroundColor] = UIColor.black.withAlphaComponent(0.72)
        case "none":
            break
        default:
            let shadow = NSShadow()
            shadow.shadowColor = UIColor.black.withAlphaComponent(0.95)
            shadow.shadowBlurRadius = 3
            shadow.shadowOffset = CGSize(width: 0, height: 1)
            attrs[.shadow] = shadow
        }
        if style.outline {
            attrs[.strokeColor] = UIColor.black
            attrs[.strokeWidth] = -3.0
        }
        return attrs
    }

    static func color(_ hex: String) -> UIColor {
        guard hex.count == 7, let v = UInt32(hex.dropFirst(), radix: 16) else { return .white }
        return UIColor(red: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }

    static func decodeEntities(_ s: String) -> String {
        guard s.contains("&") else { return s }
        return s
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&nbsp;", with: "\u{00a0}")
            .replacingOccurrences(of: "&amp;", with: "&")
    }
}

/// Seek-preview sprite sheets: one download per sheet (with the stream's headers), cropped per tile.
@MainActor
final class AnimeThumbnailCache {
    private var sheets: [URL: UIImage] = [:]
    private var loading: Set<URL> = []
    var headers: [String: String] = [:]

    func reset() {
        sheets = [:]
        loading = []
    }

    /// The tile's picture when its sheet is here; otherwise starts the download and calls `ready` when it lands.
    func image(for tile: AnimeThumbTile, ready: @escaping @MainActor @Sendable () -> Void) -> UIImage? {
        if let sheet = sheets[tile.url] {
            guard tile.rect.width > 0, tile.rect.height > 0, let cg = sheet.cgImage else { return sheet }
            let scale = sheet.scale
            let rect = CGRect(x: tile.rect.minX * scale, y: tile.rect.minY * scale, width: tile.rect.width * scale, height: tile.rect.height * scale)
            return cg.cropping(to: rect).map { UIImage(cgImage: $0) }
        }
        load(tile.url, ready)
        return nil
    }

    private func load(_ url: URL, _ ready: @escaping @MainActor @Sendable () -> Void) {
        guard !loading.contains(url), sheets.count < 48 else { return }
        loading.insert(url)
        var request = URLRequest(url: url, timeoutInterval: 20)
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        let sheetRequest = request
        Task { [weak self] in
            let result = try? await URLSession.shared.data(for: sheetRequest)
            guard let self else { return }
            self.loading.remove(url)
            guard let result, let http = result.1 as? HTTPURLResponse, (200..<300).contains(http.statusCode),
                  result.0.count < 20_000_000, let image = UIImage(data: result.0) else { return }
            self.sheets[url] = image
            ready()
        }
    }
}
