//
//  GalleryVideoProxy.swift — lets the page's own <video> play MP4s whose host wants request headers (a Referer).
//  The page can't send headers with a <video> load, so such videos used to need a tap into the separate native
//  player. The UI now points the <video> at tnvid://v?u=<https url>&h=<base64 JSON headers>; this handler
//  fetches the real URL with those headers (only GalleryVideo.allowedHeaders) and streams the bytes back,
//  passing WebKit's Range requests through, so seeking and the frame preview work like any other video.
//  Registered on the web view's configuration in MainViewController.webViewConfiguration(for:).
//  &r=1 also renames an HEVC 'hev1' sample entry to 'hvc1' on the way through (RetagPatch, GalleryRetag.swift),
//  so those videos play in the page too instead of needing the full-screen player.
//
//  Two objects: the scheme handler (main actor, as WebKit calls it) and the relay (URLSession's delegate on its
//  own queue, state behind a lock). Page tasks are only touched on the main thread.
//

import Foundation
import WebKit

final class GalleryVideoProxy: NSObject, WKURLSchemeHandler {
    static let scheme = "tnvid"

    private let relay = GalleryVideoRelay()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let target = Self.upstream(urlSchemeTask.request) else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        relay.start(target, for: urlSchemeTask, retag: Self.wantsRetag(urlSchemeTask.request))
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        relay.stop(urlSchemeTask)
    }

    static func wantsRetag(_ request: URLRequest) -> Bool {
        guard let url = request.url, let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return false }
        return items.contains { $0.name == "r" && $0.value == "1" }
    }

    /// tnvid://v?u=<https url>&h=<base64 JSON object of headers> → the real request (Range passed through).
    static func upstream(_ request: URLRequest) -> URLRequest? {
        guard let url = request.url, url.scheme == scheme,
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let raw = items.first(where: { $0.name == "u" })?.value,
              let real = URL(string: raw), real.scheme?.lowercased() == "https" else { return nil }
        var out = URLRequest(url: real)
        if let h = items.first(where: { $0.name == "h" })?.value,
           let data = Data(base64Encoded: h),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
            for (k, v) in GalleryVideo.safeHeaders(obj) { out.setValue(v, forHTTPHeaderField: k) }
        }
        if let range = request.value(forHTTPHeaderField: "Range") { out.setValue(range, forHTTPHeaderField: "Range") }
        return out
    }
}

/// Fetches upstream bytes and hands them to the page task on the main thread. Small network chunks are joined
/// (after the first ones, which go at once so playback starts fast) so the main thread isn't woken for every
/// 16 KB while the user scrolls. All mutable state is behind `lock`.
final class GalleryVideoRelay: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private static let startBytes = 512 * 1024
    /// 64 KB, not more: on slow Wi-Fi a bigger join holds bytes WebKit could already play (256 KB ≈ 1 s at 2 Mbit/s).
    private static let joinBytes = 64 * 1024

    private let lock = NSLock()
    /// Live page requests, by the upstream task that feeds each one.
    private var live: [Int: WKURLSchemeTask] = [:]
    private var tasks: [ObjectIdentifier: URLSessionDataTask] = [:]
    private var pending: [Int: Data] = [:]
    private var sent: [Int: Int] = [:]
    /// Retag tasks, and the bytes held back from each so an 'stsd' … 'hev1' pair split between chunks is patched.
    private var carry: [Int: Data] = [:]
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()

    func start(_ target: URLRequest, for page: WKURLSchemeTask, retag: Bool = false) {
        lock.lock()
        let task = session.dataTask(with: target)
        live[task.taskIdentifier] = page
        tasks[ObjectIdentifier(page)] = task
        if retag { carry[task.taskIdentifier] = Data() }
        lock.unlock()
        task.resume()
    }

    func stop(_ page: WKURLSchemeTask) {
        lock.lock()
        let task = tasks.removeValue(forKey: ObjectIdentifier(page))
        if let task {
            live.removeValue(forKey: task.taskIdentifier)
            pending.removeValue(forKey: task.taskIdentifier)
            sent.removeValue(forKey: task.taskIdentifier)
            carry.removeValue(forKey: task.taskIdentifier)
        }
        lock.unlock()
        task?.cancel()
    }

    private func pageTask(_ id: Int, remove: Bool) -> WKURLSchemeTask? {
        lock.lock()
        defer { lock.unlock() }
        guard let page = live[id] else { return nil }
        if remove {
            live.removeValue(forKey: id)
            tasks.removeValue(forKey: ObjectIdentifier(page))
            pending.removeValue(forKey: id)
            sent.removeValue(forKey: id)
            carry.removeValue(forKey: id)
        }
        return page
    }

    private enum Step: Sendable {
        case response(status: Int, fields: [String: String])
        case data(Data)
        case finish
        case fail(String)
    }

    /// Applies `step` on the main thread, only while the page still wants this request (a stopped
    /// WKURLSchemeTask throws if it is called again).
    private func deliver(_ id: Int, _ step: Step, remove: Bool = false) {
        DispatchQueue.main.async { [self] in
            MainActor.assumeIsolated {
                guard let page = self.pageTask(id, remove: remove) else { return }
                switch step {
                case let .response(status, fields):
                    guard let url = page.request.url,
                          let out = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields) else { return }
                    page.didReceive(out)
                case let .data(chunk):
                    page.didReceive(chunk)
                case .finish:
                    page.didFinish()
                case let .fail(message):
                    page.didFailWithError(NSError(domain: "GalleryVideoRelay", code: -1,
                                                  userInfo: [NSLocalizedDescriptionKey: message]))
                }
            }
        }
    }

    // MARK: URLSessionDataDelegate (upstream → page)

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping @Sendable (URLSession.ResponseDisposition) -> Void) {
        let http = response as? HTTPURLResponse
        var fields: [String: String] = ["Access-Control-Allow-Origin": "*", "Accept-Ranges": "bytes"]
        for key in ["Content-Type", "Content-Length", "Content-Range"] {
            if let v = http?.value(forHTTPHeaderField: key) { fields[key] = v }
        }
        if fields["Content-Type"] == nil { fields["Content-Type"] = "video/mp4" }
        deliver(dataTask.taskIdentifier, .response(status: http?.statusCode ?? 200, fields: fields))
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        let id = dataTask.taskIdentifier
        lock.lock()
        var incoming = data
        if let held = carry[id] {
            // Retag: patch held-back + new bytes, keep the last few back for the next chunk.
            var bytes = [UInt8](held)
            bytes.append(contentsOf: data)
            RetagPatch.apply(&bytes)
            let keep = min(bytes.count, RetagPatch.context)
            carry[id] = Data(bytes[(bytes.count - keep)...])
            incoming = Data(bytes[..<(bytes.count - keep)])
        }
        var buf = pending[id] ?? Data()
        buf.append(incoming)
        let already = sent[id] ?? 0
        let flush = already < Self.startBytes || buf.count >= Self.joinBytes
        if flush {
            pending[id] = nil
            sent[id] = already + buf.count
        } else {
            pending[id] = buf
        }
        lock.unlock()
        if flush { deliver(id, .data(buf)) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let id = task.taskIdentifier
        lock.lock()
        var rest = pending.removeValue(forKey: id)
        if let held = carry.removeValue(forKey: id), !held.isEmpty {
            var bytes = [UInt8](held)
            RetagPatch.apply(&bytes)
            rest = (rest ?? Data()) + Data(bytes)
        }
        lock.unlock()
        if let error {
            deliver(id, .fail(error.localizedDescription), remove: true)
            return
        }
        if let rest, !rest.isEmpty { deliver(id, .data(rest)) }
        deliver(id, .finish, remove: true)
    }
}
