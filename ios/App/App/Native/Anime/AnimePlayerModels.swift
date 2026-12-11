//
//  AnimePlayerModels.swift — what the page hands the native anime player (src/ui/anime/player.ts
//  NativeOpenOptions), read once on the plugin's queue into plain Sendable values, checked on the way in:
//  https streams (or an episode saved on the phone, AnimeDownloadStore.localURL), artwork and seek sprites only;
//  request headers limited to Referer / Origin / User-Agent.
//

@preconcurrency import Capacitor
import CoreGraphics
import Foundation

/// One subtitle line as the page converted it (src/core/anime/subtitles.ts): markup keeps only <i>, <b>, <u>.
struct AnimeCueLine: Sendable {
    let start: Double
    let end: Double
    let text: String
    let top: Bool
    /// 0 left, 1 centre, 2 right.
    let align: Int
}

struct AnimeStreamVariant: Sendable {
    let id: String
    let label: String
    let audio: String
    let url: URL
    let headers: [String: String]
}

struct AnimeSkipRange: Sendable {
    let kind: String
    let start: Double
    let end: Double

    var label: String {
        switch kind {
        case "intro": return "Skip Intro"
        case "outro": return "Skip Credits"
        default: return "Skip Recap"
        }
    }
}

/// A seek-preview picture: a rectangle of a sprite sheet.
struct AnimeThumbTile: Sendable {
    let start: Double
    let end: Double
    let url: URL
    let rect: CGRect
}

struct AnimeSubtitleStyle: Sendable {
    var size = "medium"
    var color = "#ffffff"
    var background = "shadow"
    var outline = false
    var font = "system"

    var pointSize: CGFloat {
        switch size {
        case "small": return 15
        case "large": return 22
        case "xlarge": return 27
        default: return 18
        }
    }
}

struct AnimeTrackRef: Sendable {
    let id: String
    let label: String
}

struct AnimeNextRef: Sendable {
    let episode: Int
    let title: String
}

/// Everything one episode needs (open / load).
struct AnimeEpisodeConfig: Sendable {
    let seriesTitle: String
    let title: String
    let episode: Int
    let artwork: URL?
    let variants: [AnimeStreamVariant]
    let variantId: String
    let startAt: Double
    let skips: [AnimeSkipRange]
    let autoSkipIntro: Bool
    let autoSkipOutro: Bool
    let tracks: [AnimeTrackRef]
    let selectedTrack: String?
    let cues: [AnimeCueLine]
    let style: AnimeSubtitleStyle
    var thumbnails: [AnimeThumbTile]
    let thumbnailHeaders: [String: String]
    let next: AnimeNextRef?
    let autoNext: Bool
    let countdown: Double
    let maxHeight: Int?
    /// A saved episode (Anime › Downloads): its quality ("Saved · 1080p"), the only one the Quality menu shows.
    let savedQuality: String?
    /// The page's app-wide Fill / Fit choice (true = fill the screen); nil from an older page: the last one here.
    let fill: Bool?
    /// Seconds a double-tap and the back / forward buttons jump (Settings › Anime: 5, 10, 15 or 30).
    let seekStep: Double
    /// Picture in Picture starts by itself when the app is left during playback (Settings › Anime).
    let autoPip: Bool

    func with(thumbnails list: [AnimeThumbTile]) -> AnimeEpisodeConfig {
        var copy = self
        copy.thumbnails = list
        return copy
    }

    var variant: AnimeStreamVariant? {
        variants.first { $0.id == variantId } ?? variants.first
    }

    /// Where the "Up Next" card starts: the outro (when it is late in the episode), else 20 s before the end.
    func nextCardAt(duration: Double) -> Double? {
        guard duration > 0 else { return nil }
        if let outro = skips.first(where: { $0.kind == "outro" && $0.start > duration * 0.66 }) { return outro.start }
        return max(0, duration - 20)
    }

    /// The skippable range playing at `t` (nothing in its last second).
    func skip(at t: Double) -> AnimeSkipRange? {
        skips.first { t >= $0.start && t < $0.end - 1 }
    }
}

/// Reading the page's JSON values (numbers arrive as Double or Int).
enum AnimeJS {
    static let allowedHeaders: Set<String> = ["Referer", "Origin", "User-Agent"]

    static func string(_ o: JSObject, _ key: String) -> String? {
        o[key] as? String
    }

    static func double(_ o: JSObject, _ key: String) -> Double? {
        if let d = o[key] as? Double { return d.isFinite ? d : nil }
        if let i = o[key] as? Int { return Double(i) }
        return nil
    }

    /// A whole number in a sane range (episode numbers, picture heights).
    static func int(_ o: JSObject, _ key: String) -> Int? {
        guard let d = double(o, key), abs(d) < 1_000_000_000 else { return nil }
        return Int(d)
    }

    static func bool(_ o: JSObject, _ key: String, _ fallback: Bool) -> Bool {
        (o[key] as? Bool) ?? fallback
    }

    static func objects(_ o: JSObject, _ key: String) -> [JSObject] {
        (o[key] as? JSArray)?.compactMap { $0 as? JSObject } ?? []
    }

    static func https(_ raw: String?) -> URL? {
        guard let raw, raw.count < 4096, let url = URL(string: raw), url.scheme?.lowercased() == "https", url.host != nil else { return nil }
        return url
    }

    static func headers(_ value: JSValue?) -> [String: String] {
        guard let obj = value as? JSObject else { return [:] }
        var out: [String: String] = [:]
        for (key, raw) in obj {
            guard allowedHeaders.contains(key), let text = raw as? String, text.count <= 512, !text.contains("\r"), !text.contains("\n") else { continue }
            out[key] = text
        }
        return out
    }
}

extension AnimeEpisodeConfig {
    static func parse(_ o: JSObject) -> AnimeEpisodeConfig? {
        let variants = AnimeJS.objects(o, "variants").prefix(40).compactMap(parseVariant)
        guard !variants.isEmpty else { return nil }
        let subs = (o["subtitles"] as? JSObject) ?? [:]
        let next = (o["next"] as? JSObject).flatMap { n -> AnimeNextRef? in
            guard let ep = AnimeJS.int(n, "episode") else { return nil }
            return AnimeNextRef(episode: ep, title: AnimeJS.string(n, "title") ?? "Episode \(ep)")
        }
        let height = AnimeJS.int(o, "maxHeight")
        return AnimeEpisodeConfig(
            seriesTitle: String((AnimeJS.string(o, "seriesTitle") ?? "").prefix(300)),
            title: String((AnimeJS.string(o, "title") ?? "").prefix(300)),
            episode: AnimeJS.int(o, "episode") ?? 0,
            artwork: AnimeJS.https(AnimeJS.string(o, "artwork")),
            variants: Array(variants),
            variantId: AnimeJS.string(o, "variantId") ?? variants[0].id,
            startAt: max(0, AnimeJS.double(o, "startAt") ?? 0),
            skips: AnimeJS.objects(o, "skips").prefix(20).compactMap(parseSkip),
            autoSkipIntro: AnimeJS.bool(o, "autoSkipIntro", false),
            autoSkipOutro: AnimeJS.bool(o, "autoSkipOutro", false),
            tracks: AnimeJS.objects(subs, "tracks").prefix(60).compactMap { t -> AnimeTrackRef? in
                guard let id = AnimeJS.string(t, "id") else { return nil }
                return AnimeTrackRef(id: id, label: String((AnimeJS.string(t, "label") ?? id).prefix(80)))
            },
            selectedTrack: AnimeJS.string(subs, "selected"),
            cues: parseCues(AnimeJS.objects(subs, "cues")),
            style: parseStyle((subs["style"] as? JSObject) ?? [:]),
            thumbnails: parseThumbs(AnimeJS.objects(o, "thumbnails")),
            thumbnailHeaders: AnimeJS.headers(o["thumbnailHeaders"]),
            next: next,
            autoNext: AnimeJS.bool(o, "autoNext", true),
            countdown: min(30, max(1, AnimeJS.double(o, "countdown") ?? 5)),
            maxHeight: height.flatMap { $0 >= 144 && $0 <= 4320 ? $0 : nil },
            savedQuality: AnimeJS.string(o, "savedQuality").map { String($0.prefix(40)) },
            fill: o["fill"] as? Bool,
            seekStep: parseSeekStep(AnimeJS.double(o, "seekStep")),
            autoPip: AnimeJS.bool(o, "autoPip", true)
        )
    }

    /// The steps the back / forward symbols exist for ("gobackward.15"); anything else: 10.
    static func parseSeekStep(_ value: Double?) -> Double {
        guard let value, [5.0, 10, 15, 30].contains(value) else { return 10 }
        return value
    }

    private static func parseVariant(_ v: JSObject) -> AnimeStreamVariant? {
        // A stream (https), or an episode saved on the phone (AnimeDownloadStore: only its own folder).
        let raw = AnimeJS.string(v, "url")
        guard let id = AnimeJS.string(v, "id"), let url = AnimeJS.https(raw) ?? AnimeDownloadStore.localURL(raw) else { return nil }
        return AnimeStreamVariant(
            id: id,
            label: String((AnimeJS.string(v, "label") ?? "").prefix(120)),
            audio: AnimeJS.string(v, "audio") == "dub" ? "dub" : "sub",
            url: url,
            headers: AnimeJS.headers(v["headers"])
        )
    }

    private static func parseSkip(_ s: JSObject) -> AnimeSkipRange? {
        guard let start = AnimeJS.double(s, "start"), let end = AnimeJS.double(s, "end"), end > start, start >= 0 else { return nil }
        return AnimeSkipRange(kind: AnimeJS.string(s, "kind") ?? "intro", start: start, end: end)
    }

    static func parseCues(_ list: [JSObject]) -> [AnimeCueLine] {
        var out: [AnimeCueLine] = []
        out.reserveCapacity(min(list.count, 20_000))
        for c in list.prefix(20_000) {
            guard let start = AnimeJS.double(c, "start"), let end = AnimeJS.double(c, "end"), end > start else { continue }
            let align = AnimeJS.string(c, "align")
            out.append(AnimeCueLine(
                start: start,
                end: end,
                text: String((AnimeJS.string(c, "text") ?? "").prefix(600)),
                top: AnimeJS.string(c, "line") == "top",
                align: align == "left" ? 0 : align == "right" ? 2 : 1
            ))
        }
        return out.sorted { $0.start < $1.start }
    }

    private static func parseStyle(_ s: JSObject) -> AnimeSubtitleStyle {
        var style = AnimeSubtitleStyle()
        if let v = AnimeJS.string(s, "size") { style.size = v }
        if let v = AnimeJS.string(s, "color"), v.range(of: "^#[0-9a-fA-F]{6}$", options: .regularExpression) != nil { style.color = v }
        if let v = AnimeJS.string(s, "background") { style.background = v }
        style.outline = AnimeJS.bool(s, "outline", false)
        if let v = AnimeJS.string(s, "font") { style.font = v }
        return style
    }

    static func parseThumbs(_ list: [JSObject]) -> [AnimeThumbTile] {
        list.prefix(5000).compactMap { t -> AnimeThumbTile? in
            guard let start = AnimeJS.double(t, "start"), let end = AnimeJS.double(t, "end"), end > start,
                  let url = AnimeJS.https(AnimeJS.string(t, "url")) else { return nil }
            let rect = CGRect(x: AnimeJS.double(t, "x") ?? 0, y: AnimeJS.double(t, "y") ?? 0,
                              width: AnimeJS.double(t, "w") ?? 0, height: AnimeJS.double(t, "h") ?? 0)
            return AnimeThumbTile(start: start, end: end, url: url, rect: rect)
        }
    }
}
