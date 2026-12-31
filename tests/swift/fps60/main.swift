// The offline 60 fps converter's timing rules (GalleryFps60Clock.swift): the even 60 fps output grid, the source
// pair and phase of every output frame for 24, 25, 29.97 and 30 fps sources (checked against exact integer maths),
// real frames reused where a tick lands on them, long gaps held, the tail, the "already smooth" test, the writer's
// even size and bit rate. Run by ci/fps60-check.sh on the macOS runner. Synthetic timelines only.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") } else { print("ok   \(what)") }
}

/// One output frame and the source frame it was made from (the interval's first frame).
struct Placed {
    let tick: Fps60Tick
    let pair: Int
}

/// Drives the clock the way the run does: interval by interval, then the tail.
func drive(_ times: [Double], length: Double) -> [Placed] {
    guard let first = times.first, let last = times.last else { return [] }
    var clock = Fps60Clock(start: first)
    var out: [Placed] = []
    for n in 0 ..< times.count - 1 {
        for tick in clock.ticks(from: times[n], to: times[n + 1]) { out.append(Placed(tick: tick, pair: n)) }
    }
    for tick in clock.tail(last: last, length: length) { out.append(Placed(tick: tick, pair: times.count - 1)) }
    return out
}

/// What output frame k of a num/den fps source starting at 0 should be, from exact integer maths: it belongs to
/// source frame n = floor(k*num / (60*den)) at phase r / (60*den), r = k*num - 60*den*n, and lies r / (60*num) s after
/// frame n. A tick within the clock's slack of a real frame reuses that frame (frame n, or n + 1 just before it); one
/// right at the slack's edge (floating-point rounding decides) is skipped (nil). After the last frame: held.
func expected(_ k: Int64, num: Int64, den: Int64, frames: Int64) -> Placed? {
    let n = k * num / (60 * den)
    let r = k * num - 60 * den * n
    let after = Double(r) / Double(60 * num)
    let before = Double(60 * den - r) / Double(60 * num)
    let slack = Fps60Clock.slack
    if abs(after - slack) < slack * 0.1 || abs(before - slack) < slack * 0.1 { return nil }
    if after < slack, n <= frames - 1 { return Placed(tick: Fps60Tick(index: k, kind: .source), pair: Int(n)) }
    if before < slack, n + 1 <= frames - 1 { return Placed(tick: Fps60Tick(index: k, kind: .source), pair: Int(n + 1)) }
    if n >= frames - 1 { return Placed(tick: Fps60Tick(index: k, kind: .hold), pair: Int(frames - 1)) }
    return Placed(tick: Fps60Tick(index: k, kind: .between(Double(r) / Double(60 * den))), pair: Int(n))
}

/// A constant-rate source of `frames` frames at num/den fps from `start`, checked output frame by output frame
/// against `expected`.
func checkRate(num: Int64, den: Int64, frames: Int, start: Double, label: String) {
    let times = (0 ..< frames).map { start + Double(Int64($0) * den) / Double(num) }
    let length = start + Double(Int64(frames) * den) / Double(num)
    let placed = drive(times, length: length)
    var consecutive = true
    var pairsOK = true
    var kindsOK = true
    var phasesOK = true
    var counts = (reused: 0, made: 0, skipped: 0)
    for (k, item) in placed.enumerated() {
        if item.tick.index != Int64(k) { consecutive = false }
        if case .between(let phase) = item.tick.kind, !(phase > 0 && phase < 1) { phasesOK = false }
        if case .source = item.tick.kind { counts.reused += 1 }
        if case .between = item.tick.kind { counts.made += 1 }
        guard let want = expected(Int64(k), num: num, den: den, frames: Int64(frames)) else {
            counts.skipped += 1
            continue
        }
        if item.pair != want.pair { pairsOK = false }
        switch (item.tick.kind, want.tick.kind) {
        case (.source, .source), (.hold, .hold): break
        case let (.between(got), .between(exact)):
            if abs(got - exact) > 1e-6 { phasesOK = false }
        default:
            kindsOK = false
        }
    }
    check(!placed.isEmpty && consecutive, "\(label): output frames numbered 0, 1, 2... (time = start + k/60 exactly)")
    let lastTime = start + Double(placed.count - 1) / 60
    check(lastTime < length && lastTime + 1.0 / 60 >= length - Fps60Clock.slack,
          "\(label): the grid fills the video to its length (\(placed.count) frames for \(String(format: "%.3f", length - start)) s)")
    check(pairsOK, "\(label): every output frame comes from the right source pair")
    check(kindsOK, "\(label): real frames reused exactly where a tick lands on them, in-between frames everywhere else")
    check(phasesOK, "\(label): every phase in (0, 1) and equal to the exact one")
    check(counts.skipped * 100 <= placed.count, "\(label): at most 1 % of frames right at the slack's edge (\(counts.skipped))")
    print("     \(label): \(counts.reused) real frames reused, \(counts.made) in-between frames")
}

checkRate(num: 24, den: 1, frames: 240, start: 0, label: "24 fps")
checkRate(num: 25, den: 1, frames: 250, start: 0, label: "25 fps")
checkRate(num: 30000, den: 1001, frames: 300, start: 0, label: "29.97 fps")
checkRate(num: 30, den: 1, frames: 300, start: 0, label: "30 fps")
checkRate(num: 30, den: 1, frames: 90, start: 0.5, label: "30 fps starting at 0.5 s")
checkRate(num: 24000, den: 1001, frames: 120, start: 0, label: "23.976 fps")

// Known patterns ("S" real frame, "H" held, "B0.50" in-between at that phase).
func label(_ kind: Fps60TickKind) -> String {
    switch kind {
    case .source: return "S"
    case .hold: return "H"
    case .between(let phase): return String(format: "B%.2f", phase)
    }
}

let thirty = drive((0 ..< 4).map { Double($0) / 30 }, length: 4.0 / 30)
check(thirty.map { label($0.tick.kind) } == ["S", "B0.50", "S", "B0.50", "S", "B0.50", "S", "H"],
      "30 fps: real, midpoint, real, midpoint... then the last frame held to the end")
let twentyFour = drive((0 ..< 3).map { Double($0) / 24 }, length: 3.0 / 24)
let wanted24: [Double] = [0, 0.4, 0.8, 0.2, 0.6]
let got24 = twentyFour.prefix(5).map { placed -> Double in
    if case .between(let p) = placed.tick.kind { return p }
    return 0
}
check(zip(got24, wanted24).allSatisfy { abs($0 - $1) < 1e-9 }, "24 fps: phases 0.4, 0.8, 0.2, 0.6 between the real frames")

// A long gap (a cut or a stall in the file): no interpolation across it, the earlier frame is held.
let gap = drive([0, 1.0 / 30, 1.0, 1.0 + 1.0 / 30], length: 1.0 + 2.0 / 30)
let acrossGap = gap.filter { $0.pair == 1 }
check(acrossGap.count == 58 && acrossGap.first?.tick.kind == .source && acrossGap.dropFirst().allSatisfy { $0.tick.kind == .hold },
      "a 0.97 s gap: its 58 output frames are the frame before it (real on its tick, then held)")
check(gap.first(where: { $0.pair == 2 })?.tick.kind == .source, "after the gap the next real frame lands on its tick")

// The tail.
var lone = Fps60Clock(start: 2)
check(lone.tail(last: 2, length: .nan).map(\.kind) == [.source], "unknown length: the last frame once")
var long = Fps60Clock(start: 0)
check(long.tail(last: 0, length: 60).count == Int(Fps60Clock.maxTailTicks), "the tail is capped at 2 s")
var same = Fps60Clock(start: 1)
check(same.ticks(from: 1, to: 1).isEmpty, "two frames at the same time: no output frame between them")

// Already smooth, even sizes, bit rate, progress.
check(Fps60Plan.isAlready(sourceFps: 50) && Fps60Plan.isAlready(sourceFps: 59.94) && Fps60Plan.isAlready(sourceFps: 120),
      "50 fps and up: already smooth")
check(!Fps60Plan.isAlready(sourceFps: 49.9) && !Fps60Plan.isAlready(sourceFps: 30) && !Fps60Plan.isAlready(sourceFps: 0)
      && !Fps60Plan.isAlready(sourceFps: .nan), "below 50 fps (or unknown): converted")
check(Fps60Plan.even(853) == 854 && Fps60Plan.even(480) == 480 && Fps60Plan.even(1) == 2 && Fps60Plan.even(1079) == 1080,
      "the writer's size is the source's, even")
check(Fps60Plan.bitRate(width: 1920, height: 1080) == 8_400_000 && Fps60Plan.bitRate(width: 1080, height: 1920) == 8_400_000
      && Fps60Plan.bitRate(width: 3840, height: 2160) == 25_200_000 && Fps60Plan.bitRate(width: 1280, height: 720) == 5_600_000
      && Fps60Plan.bitRate(width: 640, height: 360) == 3_500_000, "HEVC 60 fps bit rate by the short side")
check(Fps60Plan.done(at: 5, length: 10) == 0.5 && Fps60Plan.done(at: 12, length: 10) == 0.99 && Fps60Plan.done(at: 1, length: .nan) == 0,
      "progress share 0-0.99")

// The gate: closed, nothing starts; a step in progress is waited for; reopened, work goes on.
let gate = Fps60Gate()
check(gate.enter(wait: 0) && !gate.drain(limit: 0.05), "a running step: drain waits, then says it is still running")
gate.close()
DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { gate.leave() }
check(gate.drain(limit: 5), "closing: the running step is finished first")
check(!gate.enter(wait: 0.05) && gate.drain(limit: 0), "closed: no step starts")
DispatchQueue.global().asyncAfter(deadline: .now() + 0.1) { gate.reopen() }
check(gate.enter(wait: 5), "reopened: the waiting step starts")
gate.leave()

// The crash guard: only an app that ended in the middle of a step counts.
let guardFile = FileManager.default.temporaryDirectory.appendingPathComponent("fps60-guard-\(UUID().uuidString).json")
func launch(_ build: String = "447") -> Fps60Guard { Fps60Guard(file: guardFile, build: build) }
var session = launch()
session.working("a/v01.mp4")
session.idle()
session = launch()
check(session.verdict("a/v01.mp4") == .go, "ended while held: no strike")
session.working("a/v01.mp4")
session = launch()
check(session.verdict("a/v01.mp4") == .go, "one strike: tried again")
session.working("a/v01.mp4")
session = launch()
check(session.verdict("a/v01.mp4") == .skip && session.verdict("b/v01.mp4") == .go, "two strikes: that video is left as it is")
session.working("b/v01.mp4")
session = launch()
check(session.verdict("c/v01.mp4") == .stop, "three in a row: no conversions")
check(launch().verdict("c/v01.mp4") == .stop, "still stopped at the next launch")
session = launch("448")
check(session.verdict("a/v01.mp4") == .go && session.verdict("c/v01.mp4") == .go, "another build starts afresh")
session.working("a/v01.mp4")
session = launch("448")
session.succeeded("a/v01.mp4")
session.working("a/v01.mp4")
session = launch("448")
check(session.verdict("a/v01.mp4") == .go, "a success clears the strikes")
try? FileManager.default.removeItem(at: guardFile)

if failures > 0 {
    print("\(failures) check(s) failed")
    exit(1)
}
print("all fps60 checks passed")
