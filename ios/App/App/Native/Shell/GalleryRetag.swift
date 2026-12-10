//
//  GalleryRetag.swift — plays HEVC MP4s whose video sample entry is tagged 'hev1' (Apple players only open
//  'hvc1'). The hvcC config box is there in these files, so renaming the sample entry's fourcc is enough (what
//  ffmpeg `-tag:v hvc1` does). Two routes:
//    - streams: RetagLoader, an AVAssetResourceLoaderDelegate behind a custom scheme (tnretag://), fetches the
//      byte ranges AVFoundation asks for from the real https address and patches them on the way through;
//    - saved files (GalleryDownloads.swift): RetagPatch.patchMP4File rewrites the 4 bytes in place, inside 'moov'.
//  Only a 'hev1' within 64 bytes after an 'stsd' is renamed, never anywhere else (video samples could contain the
//  same 4 bytes). JS side: TachiNative.playVideo({ retag: true }) and downloadFiles files[].retag (prelude.ts).
//

import AVFoundation
import Foundation

enum RetagPatch {
    /// How far after 'stsd' a 'hev1' may start (the sample entry header sits at +12; 64 is generous).
    static let window = 64
    /// Bytes of context kept around a streamed range so an 'stsd' … 'hev1' pair split across chunks or ranges
    /// is still seen whole (window + both fourccs, rounded up).
    static let context = 80

    /// Renames every 'hev1' that starts within `window` bytes after an 'stsd' to 'hvc1'. Returns the indices of
    /// the renamed fourccs (the 'h'). Idempotent.
    @discardableResult
    static func apply(_ bytes: inout [UInt8]) -> [Int] {
        var hits: [Int] = []
        let n = bytes.count
        guard n >= 8 else { return hits }
        bytes.withUnsafeMutableBufferPointer { buf in
            guard let base = buf.baseAddress else { return }
            var i = 0
            while i + 4 <= n {
                // Next 's' that has room for "tsd" after it.
                guard let found = memchr(base + i, 0x73, n - i - 3) else { break }
                let p = UnsafeRawPointer(base).distance(to: UnsafeRawPointer(found))
                if base[p + 1] == 0x74, base[p + 2] == 0x73, base[p + 3] == 0x64 { // "stsd"
                    let last = min(n - 4, p + 4 + window)
                    var j = p + 4
                    while j <= last {
                        if base[j] == 0x68, base[j + 1] == 0x65, base[j + 2] == 0x76, base[j + 3] == 0x31 { // "hev1"
                            base[j + 1] = 0x76 // "hvc1"
                            base[j + 2] = 0x63
                            hits.append(j)
                        }
                        j += 1
                    }
                }
                i = p + 1
            }
        }
        return hits
    }

    /// Patches a saved MP4 in place: walks the top-level boxes (32-bit size, 64-bit largesize, size 0 = to the end
    /// of the file) to 'moov' and renames the sample entries inside it only. A file without 'moov' (or not an MP4)
    /// is left as it is. Returns how many fourccs were renamed.
    @discardableResult
    static func patchMP4File(at url: URL) throws -> Int {
        let handle = try FileHandle(forUpdating: url)
        defer { try? handle.close() }
        let size = try handle.seekToEnd()
        let moovType: UInt32 = 0x6D6F_6F76 // "moov"
        let maxMoov: UInt64 = 256 * 1024 * 1024
        var offset: UInt64 = 0
        var patched = 0
        while offset + 8 <= size {
            try handle.seek(toOffset: offset)
            guard let head = try handle.read(upToCount: 16), head.count >= 8 else { break }
            let bytes = [UInt8](head)
            var boxSize = bigEndian(bytes, from: 0, count: 4)
            let type = UInt32(truncatingIfNeeded: bigEndian(bytes, from: 4, count: 4))
            var headerSize: UInt64 = 8
            if boxSize == 1 {
                guard bytes.count >= 16 else { break }
                boxSize = bigEndian(bytes, from: 8, count: 8)
                headerSize = 16
            } else if boxSize == 0 {
                boxSize = size - offset
            }
            guard boxSize >= headerSize, boxSize <= size - offset else { break }
            if type == moovType {
                guard boxSize <= maxMoov else { break }
                try handle.seek(toOffset: offset)
                guard let data = try handle.read(upToCount: Int(boxSize)), UInt64(data.count) == boxSize else { break }
                var moov = [UInt8](data)
                let hvc1 = Data([0x68, 0x76, 0x63, 0x31])
                for index in apply(&moov) {
                    try handle.seek(toOffset: offset + UInt64(index))
                    try handle.write(contentsOf: hvc1)
                    patched += 1
                }
            }
            offset += boxSize
        }
        if patched > 0 { try handle.synchronize() }
        return patched
    }

    private static func bigEndian(_ bytes: [UInt8], from start: Int, count: Int) -> UInt64 {
        var value: UInt64 = 0
        for k in start ..< (start + count) {
            value = (value << 8) | UInt64(bytes[k])
        }
        return value
    }
}

/// One byte range AVFoundation asked for, being fetched (with `RetagPatch.context` extra bytes on both sides).
private final class RetagRangeJob {
    let request: AVAssetResourceLoadingRequest
    var task: URLSessionDataTask?
    /// First byte AVFoundation wants, and one past the last (nil = to the end of the resource).
    let wantStart: Int64
    let wantEnd: Int64?
    /// First byte asked of the server (wantStart minus the leading context).
    let fetchStart: Int64
    /// Absolute offset of `buffer[0]`.
    var bufferStart: Int64
    /// Received bytes not yet dropped: unsent bytes plus the trailing context.
    var buffer: [UInt8] = []
    /// Next absolute byte to hand to AVFoundation.
    var sent: Int64
    var checked = false

    init(request: AVAssetResourceLoadingRequest) {
        self.request = request
        if let data = request.dataRequest {
            wantStart = max(0, data.requestedOffset)
            wantEnd = data.requestsAllDataToEndOfResource ? nil : data.requestedOffset + Int64(data.requestedLength)
        } else {
            // Only the content information is wanted: two bytes tell the length.
            wantStart = 0
            wantEnd = 2
        }
        fetchStart = max(0, wantStart - Int64(RetagPatch.context))
        bufferStart = fetchStart
        sent = wantStart
    }

    var rangeHeader: String {
        if let wantEnd { return "bytes=\(fetchStart)-\(wantEnd + Int64(RetagPatch.context) - 1)" }
        return "bytes=\(fetchStart)-"
    }
}

/// The resource loader for one player. Everything (loader callbacks, URLSession callbacks, state) runs on `queue`.
/// Keep a strong reference for as long as the player is up (AVAssetResourceLoader holds its delegate weakly) and
/// call `stop()` when it closes (the URLSession holds this object until it is invalidated).
final class RetagLoader: NSObject, AVAssetResourceLoaderDelegate, URLSessionDataDelegate, @unchecked Sendable {
    static let scheme = "tnretag"

    let queue = DispatchQueue(label: "app.tachinovel.retag", qos: .userInitiated)
    private let source: URL
    private let headers: [String: String]
    private var session: URLSession?
    private var jobs: [Int: RetagRangeJob] = [:] // by URLSession task identifier
    private var stopped = false

    /// The address the AVURLAsset is made with: the stream's own address under the custom scheme, so AVFoundation
    /// asks this loader for every byte.
    static func assetURL(for source: URL) -> URL? {
        guard var parts = URLComponents(url: source, resolvingAgainstBaseURL: false) else { return nil }
        parts.scheme = scheme
        return parts.url
    }

    /// `headers` must already be GalleryVideo.safeHeaders; cookies come from HTTPCookieStorage.shared.
    init(source: URL, headers: [String: String]) {
        self.source = source
        self.headers = headers
        super.init()
        let ops = OperationQueue()
        ops.maxConcurrentOperationCount = 1
        ops.underlyingQueue = queue
        let cfg = URLSessionConfiguration.default
        cfg.httpCookieStorage = .shared
        cfg.httpShouldSetCookies = true
        cfg.urlCache = nil
        cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
        cfg.timeoutIntervalForRequest = 30
        session = URLSession(configuration: cfg, delegate: self, delegateQueue: ops)
    }

    func stop() {
        queue.async { [self] in
            stopped = true
            for job in jobs.values { job.task?.cancel() }
            jobs.removeAll()
            session?.invalidateAndCancel()
            session = nil
        }
    }

    // MARK: AVAssetResourceLoaderDelegate (on `queue`)

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader,
                        shouldWaitForLoadingOfRequestedResource loadingRequest: AVAssetResourceLoadingRequest) -> Bool {
        guard !stopped, let session, loadingRequest.request.url?.scheme?.lowercased() == Self.scheme else { return false }
        let job = RetagRangeJob(request: loadingRequest)
        if let wantEnd = job.wantEnd, wantEnd <= job.wantStart {
            loadingRequest.finishLoading()
            return true
        }
        var request = URLRequest(url: source, timeoutInterval: 30)
        for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
        // Byte offsets must be the file's own: no compressed transfer.
        request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
        request.setValue(job.rangeHeader, forHTTPHeaderField: "Range")
        let task = session.dataTask(with: request)
        job.task = task
        jobs[task.taskIdentifier] = job
        task.resume()
        return true
    }

    func resourceLoader(_ resourceLoader: AVAssetResourceLoader, didCancel loadingRequest: AVAssetResourceLoadingRequest) {
        for (key, job) in jobs where job.request === loadingRequest {
            job.task?.cancel()
            jobs.removeValue(forKey: key)
        }
    }

    // MARK: URLSessionDataDelegate (on `queue`)

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let job = jobs[dataTask.taskIdentifier] else { return }
        if job.request.isCancelled || job.request.isFinished {
            drop(job)
            return
        }
        if !job.checked {
            job.checked = true
            if let problem = accept(job, response: dataTask.response) {
                fail(job, problem)
                return
            }
            if job.request.dataRequest == nil {
                // Content information only: answered by the response headers.
                job.request.finishLoading()
                drop(job)
                return
            }
        }
        job.buffer.append(contentsOf: data)
        flush(job, atEnd: false)
        if let wantEnd = job.wantEnd, job.sent >= wantEnd {
            job.request.finishLoading()
            drop(job)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let job = jobs.removeValue(forKey: task.taskIdentifier) else { return }
        if job.request.isCancelled || job.request.isFinished { return }
        if let error {
            job.request.finishLoading(with: error)
            return
        }
        if !job.checked {
            job.checked = true
            if let problem = accept(job, response: task.response) {
                job.request.finishLoading(with: Self.error(problem))
                return
            }
        }
        flush(job, atEnd: true)
        job.request.finishLoading()
    }

    // MARK: Helpers (on `queue`)

    /// Checks the response and fills the content information. Returns a problem, or nil when the body can be used.
    private func accept(_ job: RetagRangeJob, response: URLResponse?) -> String? {
        guard let http = response as? HTTPURLResponse else { return "The video server sent no HTTP response" }
        var total: Int64?
        switch http.statusCode {
        case 206:
            guard let range = http.value(forHTTPHeaderField: "Content-Range"), let parsed = Self.parseContentRange(range) else {
                return "The video server sent a part without a Content-Range"
            }
            job.bufferStart = parsed.start
            total = parsed.total
        case 200:
            // The server ignored the Range header: the body starts at byte 0 (only the wanted part is passed on).
            job.bufferStart = 0
            if http.expectedContentLength > 0 { total = http.expectedContentLength }
        default:
            return "The video server answered HTTP \(http.statusCode)"
        }
        if job.bufferStart > job.sent { return "The video server sent the wrong part of the file" }
        if let mime = http.mimeType?.lowercased(), mime == "text/html" { return "The video server sent a web page instead of the video" }
        if let info = job.request.contentInformationRequest {
            info.contentType = AVFileType.mp4.rawValue
            info.isByteRangeAccessSupported = true
            if let total { info.contentLength = total }
        }
        return nil
    }

    /// Patches what has arrived and hands AVFoundation every byte that can no longer change: all of it at the end,
    /// otherwise all but the trailing context (an 'stsd' there may have its 'hev1' in the next chunk).
    private func flush(_ job: RetagRangeJob, atEnd: Bool) {
        RetagPatch.apply(&job.buffer)
        let bufferEnd = job.bufferStart + Int64(job.buffer.count)
        var safeEnd = atEnd ? bufferEnd : bufferEnd - Int64(RetagPatch.context)
        if let wantEnd = job.wantEnd { safeEnd = min(safeEnd, wantEnd) }
        if safeEnd > job.sent, let dataRequest = job.request.dataRequest {
            let from = Int(job.sent - job.bufferStart)
            let to = Int(safeEnd - job.bufferStart)
            if from >= 0, to <= job.buffer.count, from < to {
                dataRequest.respond(with: Data(job.buffer[from ..< to]))
                job.sent = safeEnd
            }
        }
        // Keep the unsent bytes and the trailing context; drop everything before.
        let keepFrom = max(0, job.buffer.count - RetagPatch.context)
        let dropCount = min(keepFrom, max(0, Int(job.sent - job.bufferStart)))
        if dropCount > 0 {
            job.buffer.removeFirst(dropCount)
            job.bufferStart += Int64(dropCount)
        }
    }

    private func fail(_ job: RetagRangeJob, _ problem: String) {
        job.request.finishLoading(with: Self.error(problem))
        drop(job)
    }

    private func drop(_ job: RetagRangeJob) {
        if let task = job.task {
            jobs.removeValue(forKey: task.taskIdentifier)
            task.cancel()
        }
    }

    private static func error(_ message: String) -> NSError {
        NSError(domain: "TachiNative.Retag", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }

    /// "bytes 100-199/1000" → (100, 1000); total nil when "*".
    static func parseContentRange(_ value: String) -> (start: Int64, total: Int64?)? {
        let text = value.trimmingCharacters(in: .whitespaces)
        guard text.lowercased().hasPrefix("bytes") else { return nil }
        let rest = text.dropFirst(5).trimmingCharacters(in: .whitespaces)
        let halves = rest.split(separator: "/", maxSplits: 1).map(String.init)
        guard halves.count == 2 else { return nil }
        let bounds = halves[0].split(separator: "-", maxSplits: 1).map(String.init)
        guard bounds.count == 2, let start = Int64(bounds[0].trimmingCharacters(in: .whitespaces)) else { return nil }
        return (start, Int64(halves[1].trimmingCharacters(in: .whitespaces)))
    }
}
