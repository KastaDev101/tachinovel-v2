//
//  GalleryVideoProxy.swift — lets the page's own <video> play MP4s whose host wants request headers (a Referer).
//  The page can't send headers with a <video> load, so such videos used to need a tap into the separate native
//  player. The UI now points the <video> at tnvid://v?u=<https url>&h=<base64 JSON headers>; this handler
//  fetches the real URL with those headers (only GalleryVideo.allowedHeaders) and streams the bytes back,
//  passing WebKit's Range requests through, so seeking and the frame preview work like any other video.
//  Registered on the web view's configuration in MainViewController.webViewConfiguration(for:).
//

import Foundation
import WebKit

final class GalleryVideoProxy: NSObject, WKURLSchemeHandler, URLSessionDataDelegate {
    static let scheme = "tnvid"

    private let lock = NSLock()
    /// Live page requests, by the upstream task that feeds each one.
    private var live: [Int: WKURLSchemeTask] = [:]
    private lazy var session: URLSession = {
        let config = URLSessionConfiguration.default
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.urlCache = nil
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config, delegate: self, delegateQueue: nil)
    }()
    private var tasks: [ObjectIdentifier: URLSessionDataTask] = [:]

    // MARK: WKURLSchemeHandler

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let target = Self.upstream(urlSchemeTask.request) else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let task = session.dataTask(with: target)
        lock.lock()
        live[task.taskIdentifier] = urlSchemeTask
        tasks[ObjectIdentifier(urlSchemeTask)] = task
        lock.unlock()
        task.resume()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        lock.lock()
        let task = tasks.removeValue(forKey: ObjectIdentifier(urlSchemeTask))
        if let task { live.removeValue(forKey: task.taskIdentifier) }
        lock.unlock()
        task?.cancel()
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

    // MARK: URLSessionDataDelegate (upstream → page)

    private func pageTask(_ task: URLSessionTask, remove: Bool = false) -> WKURLSchemeTask? {
        lock.lock()
        defer { lock.unlock() }
        guard let page = live[task.taskIdentifier] else { return nil }
        if remove {
            live.removeValue(forKey: task.taskIdentifier)
            tasks.removeValue(forKey: ObjectIdentifier(page))
        }
        return page
    }

    /// Runs `body` on the main thread only while the page still wants this request (a stopped WKURLSchemeTask
    /// throws if it is called again).
    private func deliver(_ task: URLSessionTask, remove: Bool = false, _ body: @escaping (WKURLSchemeTask) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let page = self.pageTask(task, remove: remove) else { return }
            body(page)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let http = response as? HTTPURLResponse
        var fields: [String: String] = ["Access-Control-Allow-Origin": "*", "Accept-Ranges": "bytes"]
        for key in ["Content-Type", "Content-Length", "Content-Range"] {
            if let v = http?.value(forHTTPHeaderField: key) { fields[key] = v }
        }
        if fields["Content-Type"] == nil { fields["Content-Type"] = "video/mp4" }
        let status = http?.statusCode ?? 200
        deliver(dataTask) { page in
            guard let url = page.request.url,
                  let out = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields) else { return }
            page.didReceive(out)
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        deliver(dataTask) { page in page.didReceive(data) }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        deliver(task, remove: true) { page in
            if let error { page.didFailWithError(error) } else { page.didFinish() }
        }
    }
}
