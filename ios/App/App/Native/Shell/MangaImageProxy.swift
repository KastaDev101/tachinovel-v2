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
//  Responses are cached on disk by URLSession's own rules (an image host's Cache-Control), plus WebKit's memory cache.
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
    nonisolated static let allowedHeaders: Set<String> = ["referer", "origin", "user-agent", "accept"]
    /// Native log (Diagnostics native.log): why a page image was refused, never its address.
    nonisolated private static let log = Logger(subsystem: "app.tachinovel", category: "manga-images")
    nonisolated static let preflightHeaders = ["Access-Control-Allow-Methods": "GET", "Access-Control-Allow-Headers": "*"]

    private struct Job {
        let key: ObjectIdentifier
        let request: URLRequest
        let host: String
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
        guard let request = Self.upstream(urlSchemeTask.request), let host = request.url?.host?.lowercased() else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let key = ObjectIdentifier(urlSchemeTask)
        live[key] = urlSchemeTask
        waiting[host, default: []].append(Job(key: key, request: request, host: host))
        pump(host)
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
        while (busy[host] ?? 0) < Self.perHost, var queue = waiting[host], !queue.isEmpty {
            let job = queue.removeFirst()
            waiting[host] = queue.isEmpty ? nil : queue
            guard live[job.key] != nil else { continue }
            busy[host, default: 0] += 1
            let task = session.dataTask(with: job.request) { [self] data, response, error in
                let http = response as? HTTPURLResponse
                let status = http?.statusCode ?? 0
                let type = http?.value(forHTTPHeaderField: "Content-Type") ?? ""
                let failure = error.map { ($0 as NSError).localizedDescription }
                DispatchQueue.main.async {
                    MainActor.assumeIsolated {
                        guard let done = self.finish(job, status: status, type: type, data: data ?? Data(), failure: failure) else { return }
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
            running[job.key] = task
            task.resume()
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
