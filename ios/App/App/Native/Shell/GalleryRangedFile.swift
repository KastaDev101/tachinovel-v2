//
//  GalleryRangedFile.swift — a big video fetched as byte-range chunks over several connections (GalleryDownloader
//  drives it; the chunk rules are GalleryDownloadPlan.swift). The first request asks for the first 1 MB: a 206 reply
//  says the file's size and the other chunks start at once; a server without ranges answers 200 and that request is
//  simply the whole file. Each chunk is a download task (GalleryDownloader picks its session), kept once saved as a hidden
//  ".<name>.r<total>_<from>-<to>.chunk" file, so a cut-off download (a failure, a pause, the app closed) resumes from
//  the chunks already there instead of from zero. When every byte is saved the chunks are joined, in order, into one
//  hidden ".<name>.remux.stitch" file (swept if a run is cut off), checked (size, not a web page), renamed into place
//  and retagged like any whole file.
//

import Foundation

final class GalleryRangedFile: @unchecked Sendable {
    /// The site's connections when the file started: the chunks are cut so all of them stay busy.
    let connections: Int
    /// The file's size; nil until the first reply said it.
    var total: Int64?
    /// Ranges saved as chunk files.
    var saved: [ClosedRange<Int64>] = []
    /// Ranges waiting to start, in file order.
    var pending: [ClosedRange<Int64>] = []
    /// Chunks fetching now, by task key (GalleryDownloader.slot): the range, the task and the bytes it received.
    var inFlight: [Int: ClosedRange<Int64>] = [:]
    var tasks: [Int: URLSessionDownloadTask] = [:]
    var received: [Int: Int64] = [:]
    /// Task keys whose chunk file was saved (didFinishDownloadingTo); a task that ends without one is tried again.
    var landed = Set<Int>()
    /// Tries per range (3 per chunk, then the download fails and the page's queue retries it later).
    var tries: [ClosedRange<Int64>: Int] = [:]
    var stitching = false

    init(connections: Int) {
        self.connections = connections
    }

    static func length(_ range: ClosedRange<Int64>) -> Int64 {
        range.upperBound - range.lowerBound + 1
    }

    var bytes: Int64 {
        saved.reduce(0) { $0 + Self.length($1) } + received.values.reduce(0, +)
    }

    var done: Bool {
        guard let total else { return false }
        return pending.isEmpty && inFlight.isEmpty && GalleryDownloadPlan.tiles(total: total, saved)
    }

    /// Every task fetching now is stopped (the saved chunks stay for a resume).
    func cancelAll() {
        for task in tasks.values { task.cancel() }
        tasks.removeAll()
        inFlight.removeAll()
        received.removeAll()
    }

    /// The size and ranges of `name`'s chunks already in `dir` (only chunks of one size: the most recent total wins,
    /// others are deleted); each chunk file must be exactly its range's length.
    func adopt(_ name: String, in dir: URL) {
        let fm = FileManager.default
        var found: [Int64: [ClosedRange<Int64>]] = [:]
        for file in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] {
            guard let chunk = GalleryDownloadPlan.parseChunk(file, of: name) else { continue }
            let url = dir.appendingPathComponent(file, isDirectory: false)
            let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? -1)
            if size == Self.length(chunk.range) {
                found[chunk.total, default: []].append(chunk.range)
            } else {
                try? fm.removeItem(at: url)
            }
        }
        guard let best = found.max(by: { $0.value.count < $1.value.count }) else { return }
        for (total, _) in found where total != best.key { Self.removeChunks(name, total: total, in: dir) }
        total = best.key
        saved = best.value
        pending = GalleryDownloadPlan.missing(total: best.key, have: best.value, connections: connections)
    }

    /// The server's file is not the one the saved chunks came from: they all go, the download starts over.
    static func removeChunks(_ name: String, total: Int64? = nil, in dir: URL) {
        let fm = FileManager.default
        for file in (try? fm.contentsOfDirectory(atPath: dir.path)) ?? [] {
            guard let chunk = GalleryDownloadPlan.parseChunk(file, of: name), total == nil || chunk.total == total else { continue }
            try? fm.removeItem(at: dir.appendingPathComponent(file, isDirectory: false))
        }
    }

    /// Joins the chunks (they tile 0..<total) into `spec.name` in `dir`: written to a hidden ".remux." file first,
    /// checked, renamed into place, retagged when asked. Each chunk is deleted as soon as it is copied (and written
    /// through), so a multi-GB file needs about its own size plus one chunk free, not twice its size.
    static func stitch(_ parts: [ClosedRange<Int64>], total: Int64, spec: GalleryDownloadSpec, in dir: URL)
        -> Result<GalleryDownloadedFile, GalleryDownloadFailure> {
        let fm = FileManager.default
        let out = dir.appendingPathComponent(".\(spec.name).remux.stitch", isDirectory: false)
        let dest = dir.appendingPathComponent(spec.name, isDirectory: false)
        do {
            if fm.fileExists(atPath: out.path) { try fm.removeItem(at: out) }
            guard fm.createFile(atPath: out.path, contents: nil, attributes: GalleryDownloadStore.protection) else {
                return .failure(GalleryDownloadFailure(message: "\(spec.name): could not be saved (no file)", code: "SAVE_FAILED"))
            }
            let writer = try FileHandle(forWritingTo: out)
            defer { try? writer.close() }
            for range in parts.sorted(by: { $0.lowerBound < $1.lowerBound }) {
                let chunk = dir.appendingPathComponent(GalleryDownloadPlan.chunkName(spec.name, total: total, range), isDirectory: false)
                do {
                    let reader = try FileHandle(forReadingFrom: chunk)
                    defer { try? reader.close() }
                    while let data = try reader.read(upToCount: 4_194_304), !data.isEmpty {
                        try writer.write(contentsOf: data)
                    }
                }
                try writer.synchronize()
                try? fm.removeItem(at: chunk)
            }
        } catch {
            try? fm.removeItem(at: out)
            return .failure(GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error))
        }
        let size = ((try? fm.attributesOfItem(atPath: out.path))?[.size] as? NSNumber)?.int64Value ?? 0
        guard size == total else {
            try? fm.removeItem(at: out)
            removeChunks(spec.name, in: dir)
            let message = "\(spec.name): the joined file is \(size) bytes, not \(total)"
            return .failure(GalleryDownloadFailure(message: message, code: "NETWORK", detail: ["step": "join chunks", "kind": "file"]))
        }
        if GalleryDownloadStore.looksLikeHTML(out) {
            try? fm.removeItem(at: out)
            removeChunks(spec.name, in: dir)
            return .failure(GalleryDownloadFailure(message: "\(spec.name): the server sent a web page instead of the file", code: "HTML"))
        }
        do {
            if fm.fileExists(atPath: dest.path) { try fm.removeItem(at: dest) }
            try fm.moveItem(at: out, to: dest)
            try fm.setAttributes(GalleryDownloadStore.protection, ofItemAtPath: dest.path)
        } catch {
            try? fm.removeItem(at: out)
            return .failure(GalleryDownloadFailure.saveFailed("\(spec.name): could not be saved (\(error.localizedDescription))", error))
        }
        removeChunks(spec.name, in: dir)
        if spec.retag {
            do {
                try RetagPatch.patchMP4File(at: dest)
            } catch {
                let message = "\(spec.name): could not fix the video tag (\(error.localizedDescription))"
                return .failure(GalleryDownloadFailure(message: message, code: "SAVE_FAILED"))
            }
        }
        return .success(GalleryDownloadedFile(name: spec.name, path: dest.path, bytes: size))
    }
}
