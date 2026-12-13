//
//  GalleryDownloadPlan.swift — the pure rules of the downloader's speed (no networking here, so a swiftc check runs
//  them on CI: tests/swift/download-plan, ci/download-plan-check.sh; a TS mirror pinned to this text is
//  src/core/download-plan.ts, which the PC bench tools/bench-downloads.ts runs against local test servers).
//    - connections: how many requests a site's downloads together may have open at once (the page sends the site's
//      budget: at most 6, like a browser, or the site's own lower limit; GalleryDownloader.pumpSite counts them);
//    - a big video is fetched as byte-range chunks over several connections (the first request asks for the first
//      1 MB, so a server without ranges just sends the whole file on it), cut so every connection stays busy to the
//      end; chunks are kept as hidden files, so a cut-off download resumes from the chunks already saved;
//    - HLS: pieces in flight = what the site has free, bounded by memory (pieces wait in memory to be written in order);
//    - gapMs: the site's pace, as the least time between two requests to it.
//

import Foundation

enum GalleryDownloadPlan {
    static let maxConnections = 8
    static let defaultConnections = 4
    /// The first request of a big video asks for this much (the reply says the file's size and whether ranges work).
    static let probeBytes: Int64 = 1_048_576
    static let minChunkBytes: Int64 = 1_048_576
    static let maxChunkBytes: Int64 = 33_554_432
    /// HLS pieces held in memory at most (waiting for their turn to be written), in bytes.
    static let hlsHeldBytes: Int64 = 67_108_864
    static let maxGapMs = 60_000

    /// The page's value as a connection count (1-8); nil or nonsense: the default.
    static func connections(_ raw: Int?) -> Int {
        guard let raw else { return defaultConnections }
        return min(maxConnections, max(1, raw))
    }

    static func gap(_ raw: Int?) -> Int {
        min(maxGapMs, max(0, raw ?? 0))
    }

    /// Chunk size for `rest` bytes still to fetch over `budget` connections: the fewest chunks of at most 32 MB,
    /// rounded up to whole rounds (a chunk for every connection to the end: no last round with one chunk running
    /// while the others sit idle), at least 1 MB each.
    static func chunkSize(_ rest: Int64, connections budget: Int) -> Int64 {
        let conns = Int64(connections(budget))
        let fewest = (rest + maxChunkBytes - 1) / maxChunkBytes
        let count = max(1, (fewest + conns - 1) / conns) * conns
        return max(minChunkBytes, (rest + count - 1) / count)
    }

    /// The byte ranges (inclusive) still to fetch of a `total`-byte file, given the ranges already saved: every gap,
    /// cut into chunkSize pieces (sized on all the gaps together), in file order. Saved ranges outside the file or
    /// overlapping are ignored.
    static func missing(total: Int64, have: [ClosedRange<Int64>], connections budget: Int) -> [ClosedRange<Int64>] {
        guard total > 0 else { return [] }
        var gaps: [(Int64, Int64)] = []
        var at: Int64 = 0
        for range in have.sorted(by: { $0.lowerBound < $1.lowerBound }) where range.lowerBound >= at && range.upperBound < total {
            if range.lowerBound > at { gaps.append((at, range.lowerBound - 1)) }
            at = range.upperBound + 1
        }
        if at < total { gaps.append((at, total - 1)) }
        let size = chunkSize(gaps.reduce(0) { $0 + $1.1 - $1.0 + 1 }, connections: budget)
        return gaps.flatMap { cut(from: $0.0, to: $0.1, size: size) }
    }

    private static func cut(from start: Int64, to end: Int64, size: Int64) -> [ClosedRange<Int64>] {
        var out: [ClosedRange<Int64>] = []
        var at = start
        while at <= end {
            let last = min(end, at + size - 1)
            out.append(at ... last)
            at = last + 1
        }
        return out
    }

    /// Ranges merged where one ends right before the next starts (the chunks still to start of a file become one
    /// request when the app goes to the background).
    static func merge(_ ranges: [ClosedRange<Int64>]) -> [ClosedRange<Int64>] {
        var out: [ClosedRange<Int64>] = []
        for range in ranges.sorted(by: { $0.lowerBound < $1.lowerBound }) {
            if let last = out.last, last.upperBound + 1 == range.lowerBound {
                out[out.count - 1] = last.lowerBound ... range.upperBound
            } else {
                out.append(range)
            }
        }
        return out
    }

    /// True when `ranges` cover 0..<total exactly once, end to end (a file may be stitched from them).
    static func tiles(total: Int64, _ ranges: [ClosedRange<Int64>]) -> Bool {
        var at: Int64 = 0
        for range in ranges.sorted(by: { $0.lowerBound < $1.lowerBound }) {
            guard range.lowerBound == at else { return false }
            at = range.upperBound + 1
        }
        return at == total && total > 0
    }

    /// "bytes 0-1048575/73400320" → (0...1048575, 73400320); nil for anything else (including "*" sizes).
    static func contentRange(_ header: String?) -> (range: ClosedRange<Int64>, total: Int64)? {
        guard let text = header?.trimmingCharacters(in: .whitespaces).lowercased(), text.hasPrefix("bytes ") else { return nil }
        let parts = text.dropFirst(6).split(separator: "/")
        guard parts.count == 2, let total = Int64(parts[1]), total > 0 else { return nil }
        let ends = parts[0].split(separator: "-")
        guard ends.count == 2, let lo = Int64(ends[0]), let hi = Int64(ends[1]), lo <= hi, hi < total else { return nil }
        return (lo ... hi, total)
    }

    static func rangeHeader(_ range: ClosedRange<Int64>) -> String {
        "bytes=\(range.lowerBound)-\(range.upperBound)"
    }

    /// A saved chunk's hidden file name: ".v01.mp4.r73400320_0-1048575.chunk".
    static func chunkName(_ name: String, total: Int64, _ range: ClosedRange<Int64>) -> String {
        ".\(name).r\(total)_\(range.lowerBound)-\(range.upperBound).chunk"
    }

    /// The total and range of a chunk file of `name`, or nil when `file` isn't one.
    static func parseChunk(_ file: String, of name: String) -> (total: Int64, range: ClosedRange<Int64>)? {
        let head = ".\(name).r"
        guard file.hasPrefix(head), file.hasSuffix(".chunk") else { return nil }
        let body = file.dropFirst(head.count).dropLast(6)
        let parts = body.split(separator: "_")
        guard parts.count == 2, let total = Int64(parts[0]) else { return nil }
        let ends = parts[1].split(separator: "-")
        guard ends.count == 2, let lo = Int64(ends[0]), let hi = Int64(ends[1]), lo <= hi, hi < total else { return nil }
        return (total, lo ... hi)
    }

    /// HLS pieces in flight: the connection budget, but never more pieces than fit in hlsHeldBytes (pieces of
    /// `avgPiece` bytes; 0 = not known yet: 2 MB assumed).
    static func hlsWindow(budget: Int, avgPiece: Int64) -> Int {
        let piece = max(65_536, avgPiece > 0 ? avgPiece : 2_097_152)
        let fits = Int(max(1, hlsHeldBytes / piece))
        return max(1, min(connections(budget), fits))
    }

    /// Seconds to wait before the next request may start (gapMs after the last start).
    static func wait(lastStart: TimeInterval, gapMs: Int, now: TimeInterval) -> TimeInterval {
        guard gapMs > 0, lastStart > 0 else { return 0 }
        return max(0, lastStart + Double(gapMs) / 1000 - now)
    }
}
