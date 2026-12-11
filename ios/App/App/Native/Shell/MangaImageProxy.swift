//
//  MangaImageProxy.swift — the Manhwa reader's page images, loaded by WebKit itself but fetched natively.
//  The page (capacitor://localhost) can't send a Referer with an <img>, and many image hosts answer
//  Cross-Origin-Resource-Policy: same-site, which WebKit enforces on such loads. Build 416 sent every page through
//  the core as a data: URL instead (base64 through JavaScriptCore and the bridge, one 30 s bridge timeout per page,
//  every page's string kept in the page's memory): long or heavy chapters ran out of time or memory and showed
//  "didn't load". Now the <img> points at tnimg://i?u=<https url>&h=<base64 JSON headers>; this handler fetches the
//  URL with those headers (Referer / Origin / User-Agent / Accept only), the app's user agent and the shared cookie
//  jar (cookies a passed site check left, copied by BrowserFetcher), checks the answer is an image and hands WebKit
//  the bytes. WebKit then lazy-loads, decodes, caches and frees the pages like any other image.
//  Every answer carries Access-Control-Allow-Origin: * so the page may load these with crossOrigin="anonymous" and
//  read their pixels on a canvas (Crop Borders, Auto background) without tainting it.
//  At most `perHost` fetches run at once per image host (a chapter's pages are polite in a queue, newest stop first).
//  A host answering 429/503 gets no new fetch until its Retry-After (else 2 s doubling up to 60 s) has passed; waits
//  over `maxHold` fail the queued pages instead, and the reader loads them through the core's own pacing.
//  Responses are cached on disk by URLSession's own rules (an image host's Cache-Control), plus WebKit's memory cache.
//  Cover tiles add &t=<w>x<h> (the tile in device pixels): the picture is answered at that size, first frame only,
//  made off the main thread and kept on disk by TileImageScaler.swift (a revisit makes no request), with up to
//  `perHostTiles` fetches per host like a browser's own image loads.
//  Registered on the web view's configuration in MainViewController.webViewConfiguration(for:).
//  State is only touched on the main thread (WebKit calls the handler there; URLSession answers hop to it).
//

import Foundation
import os
import WebKit

final class MangaImageProxy: NSObject, WKURLSchemeHandler, @unchecked Sendable {
    static let scheme = "tnimg"
    nonisolated static let maxBytes = 15 * 1024 * 1024
    nonisolated static let perHost = 3
    /// Cover tiles (t=): a browser's own parallel image loads per host.
    nonisolated static let perHostTiles = 6
    /// Cover tiles may be big animated pictures (only their first frame is kept).
    nonisolated static let maxTileBytes = 40 * 1024 * 1024
    nonisolated static let allowedHeaders: Set<String> = ["referer", "origin", "user-agent", "accept"]
    /// Native log (Diagnostics native.log): why a page image was refused, never its address.
    nonisolated private static let log = Logger(subsystem: "app.tachinovel", category: "manga-images")
    nonisolated static let preflightHeaders = ["Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "*"]

    private struct Job {
        let key: ObjectIdentifier
        let request: URLRequest
        let host: String
        /// A cover tile's size (t=): answered at that size by TileImageScaler.
        let tile: TileBox?
    }

    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = .shared
        config.httpShouldSetCookies = true
        config.httpCookieAcceptPolicy = .always
        config.requestCachePolicy = .useProtocolCachePolicy
        let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?.appendingPathComponent("tnimg")
        config.urlCache = URLCache(memoryCapacity: 16 * 1024 * 1024, diskCapacity: 300 * 1024 * 1024, directory: folder)
        config.timeoutIntervalForRequest = 30
        config.timeoutIntervalForResource = 120
        return URLSession(configuration: config)
    }()

    /// Page tasks WebKit still wants an answer for (a stopped task must not be answered again).
    private var live: [ObjectIdentifier: WKURLSchemeTask] = [:]
    private var running: [ObjectIdentifier: URLSessionDataTask] = [:]
    private var waiting: [String: [Job]] = [:]
    private var busy: [String: Int] = [:]
    /// Hosts that answered 429/503: no fetch starts there before this (Retry-After, else 2 s doubling up to 60 s).
    private var coolUntil: [String: Date] = [:]
    private var strikes: [String: Int] = [:]
    private var wakeAfterCool: Set<String> = []
    /// Waits longer than this are not held: the pages fail and the reader loads them through the core (its pacing).
    nonisolated static let maxHold: TimeInterval = 10

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        if urlSchemeTask.request.httpMethod == "OPTIONS" {
            // A CORS preflight (a plain image GET needs none, but answer one if WebKit asks).
            if let url = urlSchemeTask.request.url,
               let response = Self.response(url, status: 204, headers: Self.preflightHeaders, length: nil) {
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didFinish()
            } else {
                urlSchemeTask.didFailWithError(URLError(.cannotParseResponse))
            }
            return
        }
        if Self.isTileProbe(urlSchemeTask.request), let url = urlSchemeTask.request.url,
           let response = Self.response(url, status: 200, headers: ["Content-Type": "image/png", "Cache-Control": "no-store"],
                                        length: TileImageScaler.probePNG.count) {
            urlSchemeTask.didReceive(response)
            urlSchemeTask.didReceive(TileImageScaler.probePNG)
            urlSchemeTask.didFinish()
            return
        }
        guard let request = Self.upstream(urlSchemeTask.request), let host = request.url?.host?.lowercased() else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let key = ObjectIdentifier(urlSchemeTask)
        live[key] = urlSchemeTask
        let job = Job(key: key, request: request, host: host, tile: Self.tileBox(urlSchemeTask.request))
        guard let tile = job.tile, let raw = request.url?.absoluteString else { return enqueue(job) }
        // A cover tile made before: read from disk off the main thread, no request.
        TileImageScaler.shared.cached(raw, box: tile) { [self] data in
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if let data { self.answerCached(key, data) } else { self.enqueue(job) }
                }
            }
        }
    }

    private func enqueue(_ job: Job) {
        guard live[job.key] != nil else { return }
        waiting[job.host, default: []].append(job)
        pump(job.host)
    }

    /// tnimg://i?probe=tile: the page asking whether this build makes tile-sized covers (TileImageScaler.probePNG).
    static func isTileProbe(_ request: URLRequest) -> Bool {
        guard let url = request.url, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return false }
        return items.contains { $0.name == "probe" && $0.value == "tile" }
    }

    /// The t=<w>x<h> (+ b=<rrggbb>) of a tnimg:// address, or nil (a reader page: the picture as it is).
    static func tileBox(_ request: URLRequest) -> TileBox? {
        guard let url = request.url, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        return TileBox.parse(items.first(where: { $0.name == "t" })?.value, background: items.first(where: { $0.name == "b" })?.value)
    }

    /// Answers a cover tile from TileImageScaler's disk copy.
    private func answerCached(_ key: ObjectIdentifier, _ data: Data) {
        guard let page = live.removeValue(forKey: key) else { return }
        guard let url = page.request.url, let type = Self.sniff(data),
              let response = Self.response(url, status: 200, headers: ["Content-Type": type, "Cache-Control": "max-age=86400"], length: data.count) else {
            return page.didFailWithError(URLError(.cannotParseResponse))
        }
        page.didReceive(response)
        page.didReceive(data)
        page.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask)
        live.removeValue(forKey: key)
        running.removeValue(forKey: key)?.cancel()
    }

    /// tnimg://i?u=<https url>&h=<base64 JSON object of headers> → the real request with the app's user agent.
    static func upstream(_ request: URLRequest) -> URLRequest? {
        guard let url = request.url, url.scheme == scheme,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let raw = items.first(where: { $0.name == "u" })?.value,
              let real = URL(string: raw), real.scheme?.lowercased() == "https" || real.scheme?.lowercased() == "http" else { return nil }
        var out = URLRequest(url: real)
        out.setValue(pluginUserAgent, forHTTPHeaderField: "User-Agent")
        out.setValue("image/webp,image/avif,image/jxl,image/heic,image/png,image/*;q=0.8,*/*;q=0.5", forHTTPHeaderField: "Accept")
        if let h = items.first(where: { $0.name == "h" })?.value,
           let data = Data(base64Encoded: h),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
            for (k, v) in obj where allowedHeaders.contains(k.lowercased()) && v.count <= 512 && !v.contains("\r") && !v.contains("\n") {
                // The adapter's User-Agent only when it isn't the core's default (the app's own agent matches the web views).
                if k.lowercased() == "user-agent" && v == legacyUserAgent { continue }
                out.setValue(v, forHTTPHeaderField: k)
            }
        }
        return out
    }

    private func pump(_ host: String) {
        if let until = coolUntil[host], until > Date() { return holdForCool(host, until: until) }
        while (busy[host] ?? 0) < (waiting[host]?.first?.tile != nil ? Self.perHostTiles : Self.perHost),
              var queue = waiting[host], !queue.isEmpty {
            let job = queue.removeFirst()
            waiting[host] = queue.isEmpty ? nil : queue
            guard live[job.key] != nil else { continue }
            busy[host, default: 0] += 1
            let task = session.dataTask(with: job.request) { [self] data, response, error in
                let http = response as? HTTPURLResponse
                let status = http?.statusCode ?? 0
                let type = http?.value(forHTTPHeaderField: "Content-Type") ?? ""
                let failure = error.map { ($0 as NSError).localizedDescription }
                // The host asks to slow down: no new fetch there until it allows one (this page falls back now).
                if status == 429 || status == 503 {
                    let wait = Self.retryAfter(http)
                    DispatchQueue.main.async { MainActor.assumeIsolated { self.cool(job.host, retryAfter: wait) } }
                }
                // A cover tile: made tile-sized off the main thread first (anything else passes through unchanged).
                if let tile = job.tile, failure == nil, (200..<300).contains(status), let body = data,
                   body.count <= Self.maxTileBytes, let raw = job.request.url?.absoluteString {
                    TileImageScaler.shared.scale(body, url: raw, box: tile) { small in
                        self.deliver(job, status: status, type: type, data: small, failure: nil)
                    }
                } else {
                    self.deliver(job, status: status, type: type, data: data ?? Data(), failure: failure)
                }
            }
            running[job.key] = task
            task.resume()
        }
    }

    /// Hands a finished fetch to its page on the main thread.
    private nonisolated func deliver(_ job: Job, status: Int, type: String, data: Data, failure: String?) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard let done = self.finish(job, status: status, type: type, data: data, failure: failure) else { return }
                let (page, outcome) = done
                switch outcome {
                case let .image(response, bytes):
                    page.didReceive(response)
                    page.didReceive(bytes)
                    page.didFinish()
                case let .failed(err):
                    page.didFailWithError(err)
                }
            }
        }
    }

    private enum Outcome {
        case image(HTTPURLResponse, Data)
        case failed(Error)
    }

    /// Books the finished fetch and decides the page's answer (nil: WebKit no longer wants it). Main thread.
    @MainActor
    private func finish(_ job: Job, status: Int, type: String, data: Data, failure: String?) -> (WKURLSchemeTask, Outcome)? {
        busy[job.host] = max(0, (busy[job.host] ?? 1) - 1)
        running.removeValue(forKey: job.key)
        defer { pump(job.host) }
        if (200..<300).contains(status) { strikes[job.host] = nil }
        guard let page = live.removeValue(forKey: job.key) else { return nil }
        if let failure {
            return (page, .failed(NSError(domain: "MangaImageProxy", code: -1, userInfo: [NSLocalizedDescriptionKey: failure])))
        }
        let mime = type.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        let sniffed = Self.sniff(data)
        guard (200..<300).contains(status), data.count <= Self.maxBytes, mime.hasPrefix("image/") || sniffed != nil else {
            // An error page, a bot check or a hotlink page: the <img> fails and the reader retries through the core.
            Self.log.warning("not an image: HTTP \(status), \(mime, privacy: .public), \(data.count) bytes")
            return (page, .failed(URLError(.badServerResponse)))
        }
        let outType = sniffed ?? (mime.hasPrefix("image/") ? mime : "image/jpeg")
        guard let url = page.request.url,
              let response = Self.response(url, status: 200, headers: ["Content-Type": outType, "Cache-Control": "max-age=86400"], length: data.count) else {
            return (page, .failed(URLError(.cannotParseResponse)))
        }
        return (page, .image(response, data))
    }

    /// A 429/503 from `host`: the next fetch there waits out Retry-After (or 2, 4, 8 ... up to 60 s).
    private func cool(_ host: String, retryAfter: TimeInterval?) {
        let count = (strikes[host] ?? 0) + 1
        strikes[host] = count
        let wait = min(60, retryAfter ?? 2 * pow(2, Double(min(count, 6) - 1)))
        coolUntil[host] = max(coolUntil[host] ?? .distantPast, Date().addingTimeInterval(wait))
    }

    /// While `host` cools down: a short wait holds its queue, a long one fails the waiting pages (core fallback).
    private func holdForCool(_ host: String, until: Date) {
        let wait = until.timeIntervalSinceNow
        if wait > Self.maxHold {
            for job in waiting.removeValue(forKey: host) ?? [] {
                live.removeValue(forKey: job.key)?.didFailWithError(URLError(.resourceUnavailable))
            }
            return
        }
        guard !wakeAfterCool.contains(host) else { return }
        wakeAfterCool.insert(host)
        DispatchQueue.main.asyncAfter(deadline: .now() + wait) { [self] in
            MainActor.assumeIsolated {
                wakeAfterCool.remove(host)
                pump(host)
            }
        }
    }

    /// Retry-After as seconds (a number, or an HTTP date); nil when missing or unreadable.
    nonisolated static func retryAfter(_ http: HTTPURLResponse?) -> TimeInterval? {
        guard let raw = http?.value(forHTTPHeaderField: "Retry-After")?.trimmingCharacters(in: .whitespaces), !raw.isEmpty else { return nil }
        if let seconds = Double(raw) { return max(0, seconds) }
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: "GMT")
        format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return format.date(from: raw).map { max(0, $0.timeIntervalSinceNow) }
    }

    /// Every answer allows any origin, so the page may read the pixels (crossOrigin="anonymous").
    private static func response(_ url: URL, status: Int, headers: [String: String], length: Int?) -> HTTPURLResponse? {
        var fields = headers
        fields["Access-Control-Allow-Origin"] = "*"
        if let length { fields["Content-Length"] = String(length) }
        return HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)
    }

    /// The image type from its first bytes (hosts that send octet-stream or a wrong type), or nil.
    static func sniff(_ d: Data) -> String? {
        let b = [UInt8](d.prefix(16))
        guard b.count >= 12 else { return nil }
        func ascii(_ at: Int, _ s: String) -> Bool { Array(s.utf8).enumerated().allSatisfy { b[at + $0.offset] == $0.element } }
        if b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF { return "image/jpeg" }
        if b[0] == 0x89 && ascii(1, "PNG") { return "image/png" }
        if ascii(0, "GIF8") { return "image/gif" }
        if ascii(0, "RIFF") && ascii(8, "WEBP") { return "image/webp" }
        if ascii(4, "ftypavi") { return "image/avif" }
        if ascii(4, "ftyphei") || ascii(4, "ftypmif1") { return "image/heic" }
        if b[0] == 0xFF && b[1] == 0x0A { return "image/jxl" }
        return nil
    }
}
