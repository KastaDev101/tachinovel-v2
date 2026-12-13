// The downloader's speed rules (GalleryDownloadPlan.swift): connection clamps, byte-range chunks and their resume,
// tiling, Content-Range replies, chunk file names, the HLS window and the site's gap. Run by
// ci/download-plan-check.sh on the macOS runner. The same cases run against the TS mirror in tests/download-plan.test.ts.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") } else { print("ok   \(what)") }
}

let mib: Int64 = 1_048_576
typealias Plan = GalleryDownloadPlan

check(Plan.connections(nil) == 4 && Plan.connections(0) == 1 && Plan.connections(99) == 8 && Plan.connections(6) == 6, "connections clamp 1-8, default 4")
check(Plan.gap(nil) == 0 && Plan.gap(-5) == 0 && Plan.gap(120_000) == 60_000, "gap clamp 0-60 s")
let sizes = [Plan.chunkSize(10 * mib, connections: 6), Plan.chunkSize(512 * mib, connections: 6),
             Plan.chunkSize(2048 * mib, connections: 6), Plan.chunkSize(3 * mib, connections: 6)]
check(sizes == [(10 * mib + 5) / 6, (512 * mib + 17) / 18, (2048 * mib + 65) / 66, mib], "chunk size: whole rounds, 1-32 MB")

let total: Int64 = 100 * mib + 123
let all = Plan.missing(total: total, have: [], connections: 6)
check(all.count == 6 && all.last?.upperBound == total - 1, "a fresh 100 MB file on 6 connections: 6 chunks end to end")
check(Plan.tiles(total: total, all), "the fresh chunks tile the file")
check(Plan.missing(total: total, have: [], connections: 1).count == 4, "one connection: chunks of 32 MB at most")
let big = Plan.missing(total: 2048 * mib, have: [], connections: 8)
let bigOK = big.count % 8 == 0 && big.allSatisfy { $0.upperBound - $0.lowerBound + 1 <= Plan.maxChunkBytes }
check(bigOK, "2 GB on 8: whole rounds, 32 MB at most")
let probe: ClosedRange<Int64> = 0 ... (Plan.probeBytes - 1)
let afterProbe = Plan.missing(total: total, have: [probe], connections: 6)
check(afterProbe.first?.lowerBound == Plan.probeBytes && afterProbe.count == 6 && Plan.tiles(total: total, afterProbe + [probe]),
      "after the 1 MB probe the rest tiles the file")
let saved: [ClosedRange<Int64>] = [0 ... (4 * mib - 1), (8 * mib) ... (12 * mib - 1)]
let rest = Plan.missing(total: total, have: saved, connections: 6)
check(rest.first == (4 * mib) ... (8 * mib - 1) && Plan.tiles(total: total, rest + saved), "resume: only the gaps are fetched")
check(Plan.missing(total: total, have: [0 ... (total + 5)], connections: 6).count == all.count, "a saved range past the end is ignored")
check(Plan.missing(total: 0, have: [], connections: 6).isEmpty && !Plan.tiles(total: 0, []), "an empty file has nothing to fetch")
check(!Plan.tiles(total: 10, [0 ... 4, 4 ... 9]) && !Plan.tiles(total: 10, [0 ... 4]) && Plan.tiles(total: 10, [5 ... 9, 0 ... 4]), "tiles: no overlap, no gap")
check(Plan.merge([8 ... 9, 0 ... 3, 4 ... 7, 12 ... 15]) == [0 ... 9, 12 ... 15], "merge joins touching ranges only")

let reply = Plan.contentRange("bytes 0-1048575/73400320")
check(reply?.range == 0 ... 1_048_575 && reply?.total == 73_400_320, "Content-Range parsed")
check(Plan.contentRange("bytes */100") == nil && Plan.contentRange("bytes 5-1/100") == nil && Plan.contentRange("bytes 0-100/100") == nil, "bad Content-Range refused")
check(Plan.contentRange(" Bytes 0-0/1 ")?.total == 1 && Plan.contentRange(nil) == nil, "Content-Range case and spaces")
check(Plan.rangeHeader(5 ... 9) == "bytes=5-9", "Range header")
let name = Plan.chunkName("v01.mp4", total: 500, 100 ... 199)
check(name == ".v01.mp4.r500_100-199.chunk", "chunk file name")
check(Plan.parseChunk(name, of: "v01.mp4").map { $0.total == 500 && $0.range == 100 ... 199 } == true, "chunk file name parsed back")
check(Plan.parseChunk(name, of: "v02.mp4") == nil && Plan.parseChunk(".v01.mp4.r500_300-200.chunk", of: "v01.mp4") == nil, "other files are not chunks")

check(Plan.hlsWindow(budget: 6, avgPiece: 0) == 6 && Plan.hlsWindow(budget: 99, avgPiece: mib) == 8, "HLS window = the budget (max 8)")
check(Plan.hlsWindow(budget: 8, avgPiece: 20 * mib) == 3 && Plan.hlsWindow(budget: 8, avgPiece: 200 * mib) == 1, "HLS window bounded by 64 MB held")
check(Plan.wait(lastStart: 0, gapMs: 500, now: 10) == 0 && Plan.wait(lastStart: 10, gapMs: 0, now: 10) == 0, "no wait without a gap or a start")
check(abs(Plan.wait(lastStart: 10, gapMs: 500, now: 10.2) - 0.3) < 1e-9 && Plan.wait(lastStart: 10, gapMs: 500, now: 11) == 0, "gap wait")

if failures > 0 {
    print("\(failures) check(s) failed")
    exit(1)
}
print("all download-plan checks passed")
