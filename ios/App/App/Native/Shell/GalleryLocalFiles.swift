//
//  GalleryLocalFiles.swift — plays downloaded gallery files from the phone with no wait.
//  The page loads tnfile://d/<download id>/<file name>; this handler reads that file from
//  GalleryDownloadStore's folder and answers WebKit's Range requests from disk, at most `cap` bytes per answer
//  (WebKit asks again for the next range). Capacitor's own file URL read a whole open range ("bytes=0-") into
//  memory, so a large video stalled or failed ("Try Again") in the Downloads feed.
//  Only plain names inside the downloads folder are served (GalleryDownloadStore.cleanId / isPlainName).
//  Registered on the web view's configuration in MainViewController.webViewConfiguration(for:).
//  Every answer (206 ranges and errors too) carries Access-Control-Allow-Origin: * : the page (capacitor://localhost)
//  loads these videos with crossOrigin="anonymous" so the low-res sharpener may read their frames (media-ui.ts
//  corsForLocal); without the header that load fails.
//

import Foundation
import UniformTypeIdentifiers
import WebKit

final class GalleryLocalFiles: NSObject, WKURLSchemeHandler, @unchecked Sendable {
    static let scheme = "tnfile"
    /// Bytes per answer: a few seconds of a high bit-rate video, small enough to never press on memory.
    nonisolated private static let cap = 4 * 1024 * 1024
    /// CORS headers on every answer (the page reads the frames of these videos for the sharpener).
    nonisolated static let corsHeaders = [
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Expose-Headers": "Content-Range, Content-Length, Accept-Ranges",
    ]

    private let queue = DispatchQueue(label: "tachi.gallery.localfiles", qos: .userInitiated)
    /// Page tasks WebKit has stopped; they must not be answered again. Only touched on the main thread.
    private var stopped = Set<ObjectIdentifier>()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let file = Self.file(for: urlSchemeTask.request) else {
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        if urlSchemeTask.request.httpMethod == "OPTIONS" {
            // A CORS preflight (a plain Range request needs none, but answer one if WebKit asks).
            let headers = Self.corsHeaders.merging(["Access-Control-Allow-Methods": "GET, HEAD", "Access-Control-Allow-Headers": "Range"]) { a, _ in a }
            if let url = urlSchemeTask.request.url,
               let response = HTTPURLResponse(url: url, statusCode: 204, httpVersion: "HTTP/1.1", headerFields: headers) {
                urlSchemeTask.didReceive(response)
                urlSchemeTask.didFinish()
            } else {
                urlSchemeTask.didFailWithError(URLError(.cannotParseResponse))
            }
            return
        }
        let range = urlSchemeTask.request.value(forHTTPHeaderField: "Range")
        let key = ObjectIdentifier(urlSchemeTask)
        nonisolated(unsafe) let task = urlSchemeTask
        queue.async { [self] in
            let answer = Self.read(file, range: range)
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    if self.stopped.remove(key) != nil { return }
                    switch answer {
                    case let .success(part):
                        guard let response = HTTPURLResponse(url: task.request.url ?? file, statusCode: part.status,
                                                             httpVersion: "HTTP/1.1", headerFields: part.headers) else {
                            task.didFailWithError(URLError(.cannotParseResponse))
                            return
                        }
                        task.didReceive(response)
                        task.didReceive(part.data)
                        task.didFinish()
                    case let .failure(error):
                        task.didFailWithError(error)
                    }
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        stopped.insert(ObjectIdentifier(urlSchemeTask))
    }

    /// tnfile://d/<id>/<name> → the file inside the downloads folder, or nil.
    static func file(for request: URLRequest) -> URL? {
        guard let url = request.url, url.scheme == scheme else { return nil }
        let parts = url.path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        guard parts.count == 2,
              let id = GalleryDownloadStore.cleanId(parts[0]), id == parts[0],
              GalleryDownloadStore.isPlainName(parts[1]),
              let dir = try? GalleryDownloadStore.folder(for: id) else { return nil }
        let file = dir.appendingPathComponent(parts[1], isDirectory: false)
        return FileManager.default.fileExists(atPath: file.path) ? file : nil
    }

    private struct Part {
        let status: Int
        let headers: [String: String]
        let data: Data
    }

    nonisolated private static func read(_ file: URL, range: String?) -> Result<Part, Error> {
        do {
            let size = Int(try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
            var headers = ["Content-Type": mime(file), "Accept-Ranges": "bytes", "Cache-Control": "no-cache"].merging(corsHeaders) { a, _ in a }
            let handle = try FileHandle(forReadingFrom: file)
            defer { try? handle.close() }
            guard size > 0 else {
                headers["Content-Length"] = "0"
                return .success(Part(status: 200, headers: headers, data: Data()))
            }
            var from = 0
            var to = size - 1
            var status = 200
            if let range, let spec = range.split(separator: "=").last {
                let ends = spec.split(separator: "-", omittingEmptySubsequences: false).map { String($0).trimmingCharacters(in: .whitespaces) }
                if ends.count == 2 {
                    if ends[0].isEmpty, let suffix = Int(ends[1]) {
                        from = max(0, size - suffix)
                    } else {
                        from = Int(ends[0]) ?? 0
                        if let end = Int(ends[1]) { to = min(end, size - 1) }
                    }
                    status = 206
                }
            }
            guard from < size, from <= to else {
                headers["Content-Range"] = "bytes */\(size)"
                return .success(Part(status: 416, headers: headers, data: Data()))
            }
            if status == 206 { to = min(to, from + cap - 1) } else if size > cap {
                // No Range header: answer the start as a range so WebKit asks for the rest.
                status = 206
                to = cap - 1
            }
            try handle.seek(toOffset: UInt64(from))
            let data = try handle.read(upToCount: to - from + 1) ?? Data()
            headers["Content-Length"] = String(data.count)
            if status == 206 { headers["Content-Range"] = "bytes \(from)-\(from + data.count - 1)/\(size)" }
            return .success(Part(status: status, headers: headers, data: data))
        } catch {
            return .failure(error)
        }
    }

    nonisolated private static func mime(_ file: URL) -> String {
        UTType(filenameExtension: file.pathExtension.lowercased())?.preferredMIMEType ?? "application/octet-stream"
    }
}
