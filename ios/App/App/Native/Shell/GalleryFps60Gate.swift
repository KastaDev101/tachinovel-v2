//
//  GalleryFps60Gate.swift — when the 60 fps converter may work, and what happens after it closed the app:
//    - Fps60Gate: frames are made only while the app is on screen. iOS refuses GPU work to an app that left the
//      screen, and Apple's frame engine answers that with abort(), which ends the app (build 446: all ten crash
//      reports sit in DeepVideoProcessingCore while a frame request was running). The gate closes when the app stops
//      being active; the frame being made is finished first (drain), the next one waits until the app is back.
//    - Fps60Guard: a small file says which video is being worked on right now. Still there at the next launch means
//      the app ended in the middle of a frame: that video gets a strike. Two strikes: the video is left as it is.
//      Three in a row over all videos: no conversions until the next app build.
//  Foundation only, so ci/fps60-check.sh builds it alone with swiftc and checks it (tests/swift/fps60).
//

import Foundation

/// Open while the app is on screen. One worker goes through it a step at a time.
final class Fps60Gate: @unchecked Sendable {
    private let condition = NSCondition()
    private var open = true
    private var inside = false

    var isOpen: Bool {
        condition.lock()
        defer { condition.unlock() }
        return open
    }

    func close() {
        condition.lock()
        open = false
        condition.unlock()
    }

    func reopen() {
        condition.lock()
        open = true
        condition.broadcast()
        condition.unlock()
    }

    /// Starts a step, waiting at most `wait` seconds for the gate to open. False: still closed, nothing was started.
    func enter(wait: TimeInterval) -> Bool {
        let limit = Date().addingTimeInterval(wait)
        condition.lock()
        defer { condition.unlock() }
        while !open {
            if !condition.wait(until: limit) { break }
        }
        guard open else { return false }
        inside = true
        return true
    }

    func leave() {
        condition.lock()
        inside = false
        condition.broadcast()
        condition.unlock()
    }

    /// Waits until no step is running (at most `limit` seconds). False: one still is.
    func drain(limit: TimeInterval) -> Bool {
        let end = Date().addingTimeInterval(limit)
        condition.lock()
        defer { condition.unlock() }
        while inside {
            if !condition.wait(until: end) { break }
        }
        return !inside
    }
}

/// What the guard's file holds, and its rules.
struct Fps60Record: Codable, Equatable {
    enum Verdict: Equatable {
        case go
        /// This video closed the app twice: it is left as it is.
        case skip
        /// Conversions closed the app three times in a row: none until the next app build.
        case stop
    }

    static let skipAt = 2
    static let stopAt = 3

    var build = ""
    var working: String?
    var strikes: [String: Int] = [:]
    var total = 0

    /// At launch: another build starts afresh; a video still marked as being worked on gets its strike.
    mutating func opened(build now: String) {
        guard build == now else {
            self = Fps60Record(build: now)
            return
        }
        guard let key = working else { return }
        working = nil
        strikes[key, default: 0] += 1
        total += 1
    }

    mutating func succeeded(_ key: String) {
        working = nil
        strikes[key] = nil
        total = 0
    }

    func verdict(_ key: String) -> Verdict {
        if total >= Self.stopAt { return .stop }
        return strikes[key, default: 0] >= Self.skipAt ? .skip : .go
    }
}

/// The record in its file (written only when it changes: when work starts, stops for a while, or ends).
final class Fps60Guard: @unchecked Sendable {
    private let lock = NSLock()
    private let file: URL
    private var record: Fps60Record

    init(file: URL, build: String) {
        self.file = file
        let saved = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Fps60Record.self, from: $0) }
        var next = saved ?? Fps60Record(build: build)
        next.opened(build: build)
        record = next
        if next != saved { save() }
    }

    func verdict(_ key: String) -> Fps60Record.Verdict {
        lock.withLock { record.verdict(key) }
    }

    /// `key` is being worked on from here on (called for every step; written once).
    func working(_ key: String) {
        lock.withLock {
            guard record.working != key else { return }
            record.working = key
            save()
        }
    }

    /// Nothing is being worked on now (the app left the screen, or the run ended without a result).
    func idle() {
        lock.withLock {
            guard record.working != nil else { return }
            record.working = nil
            save()
        }
    }

    func succeeded(_ key: String) {
        lock.withLock {
            record.succeeded(key)
            save()
        }
    }

    private func save() {
        guard let data = try? JSONEncoder().encode(record) else { return }
        try? data.write(to: file, options: .atomic)
    }
}
