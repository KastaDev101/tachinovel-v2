//
//  GalleryFps60Clock.swift — the timing rules of the offline 60 fps converter (GalleryFps60.swift):
//    - the even output grid: output frame k is at exactly start + k/60 (start = the first source frame's time);
//    - what each output frame is made of, interval by interval (from one source frame to the next): the earlier
//      source frame itself when a tick lands on it (a real frame is reused, never re-made), else an in-between frame
//      at its phase (0-1) of the way to the next source frame, else (a gap over 0.25 s, a frame out of order) the
//      earlier frame held;
//    - after the last source frame: the grid is filled to the video's length with that frame (at most 2 s);
//    - the "already smooth" test (50 fps and up are left alone) and the HEVC bit rate at 60 fps.
//  Foundation only (no UIKit, AVFoundation or VideoToolbox), so ci/fps60-check.sh builds it alone with swiftc and
//  checks it (tests/swift/fps60).
//

import Foundation

/// What one output frame of the 60 fps grid shows.
enum Fps60TickKind: Equatable {
    /// The interval's first source frame lands on this tick: that real frame, as it is.
    case source
    /// An in-between frame at this phase (0 < phase < 1) of the way from the interval's first frame to its next.
    case between(Double)
    /// The interval's first frame again (a long gap, nothing to interpolate across).
    case hold
}

/// One output frame: its number on the grid (time = start + index / 60) and what it shows.
struct Fps60Tick: Equatable {
    let index: Int64
    let kind: Fps60TickKind
}

/// The even 60 fps output timeline from the first source frame's time.
struct Fps60Clock {
    static let fps: Int64 = 60
    /// Times this close count as the same frame (a source time and a tick).
    static let slack = 0.0005
    /// Source frames further apart than this are not interpolated across (a cut or a stall in the file).
    static let longGap = 0.25
    /// The most frames added after the last source frame (2 s).
    static let maxTailTicks: Int64 = 120

    let start: Double
    /// The next output frame's number.
    private(set) var index: Int64

    init(start: Double) {
        self.start = start
        index = 0
    }

    /// The time of the next output frame, in seconds.
    var seconds: Double { start + Double(index) / Double(Self.fps) }

    /// The output frames from source frame time `first` up to (not including) the next source frame's time `next`.
    mutating func ticks(from first: Double, to next: Double) -> [Fps60Tick] {
        var out: [Fps60Tick] = []
        let span = next - first
        while seconds < next - Self.slack {
            let at = seconds
            if abs(at - first) < Self.slack {
                out.append(Fps60Tick(index: index, kind: .source))
            } else if span <= 0 || span > Self.longGap || at < first {
                out.append(Fps60Tick(index: index, kind: .hold))
            } else {
                let phase = min(0.999, max(0.001, (at - first) / span))
                out.append(Fps60Tick(index: index, kind: .between(phase)))
            }
            index += 1
        }
        return out
    }

    /// After the last source frame (at `last`): the output frames up to the video's `length` (a frame's worth when
    /// the length is unknown or shorter), at most 2 s of them.
    mutating func tail(last: Double, length: Double) -> [Fps60Tick] {
        let stop = length.isFinite && length > last ? length : last + 1 / Double(Self.fps)
        var out: [Fps60Tick] = []
        var count: Int64 = 0
        while seconds < stop - Self.slack, count < Self.maxTailTicks {
            out.append(Fps60Tick(index: index, kind: abs(seconds - last) < Self.slack ? .source : .hold))
            index += 1
            count += 1
        }
        return out
    }
}

/// What a conversion does to a saved video.
enum Fps60Plan {
    /// Sources at or above this frame rate are left alone (code "ALREADY").
    static let alreadyFrom = 50.0

    static func isAlready(sourceFps: Double) -> Bool {
        sourceFps.isFinite && sourceFps >= alreadyFrom
    }

    /// The encoded size the writer uses: the source's, rounded to even numbers (HEVC 4:2:0 needs them).
    static func even(_ value: Int) -> Int {
        max(2, Int((Double(value) / 2).rounded()) * 2)
    }

    /// HEVC average bit rate at 60 fps: the per-size rate for 30 fps (18 Mbit/s at 2160p, 10 at 1440p, 6 at 1080p,
    /// 4 at 720p, 2.5 below), times 1.4 for twice the frames (most in-between frames cost little).
    static func bitRate(width: Int, height: Int) -> Int {
        let short = min(width, height)
        let base: Int
        if short >= 2000 {
            base = 18_000_000
        } else if short >= 1300 {
            base = 10_000_000
        } else if short >= 1000 {
            base = 6_000_000
        } else if short >= 700 {
            base = 4_000_000
        } else {
            base = 2_500_000
        }
        return base / 10 * 14
    }

    /// The share done (0-0.99) when the output has reached `at` seconds of a `length`-second video.
    static func done(at: Double, length: Double) -> Double {
        guard length.isFinite, length > 0, at.isFinite else { return 0 }
        return min(0.99, max(0, at / length))
    }
}
