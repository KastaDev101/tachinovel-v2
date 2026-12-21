// The core's download-event listener (CoreTransferSink.swift). Builds 441-445 crashed mid-download with a stack
// overflow: the listener was kept straight in OSAllocatedUnfairLock<Sink?>, every withLock wrote it back wrapped in
// two more reabstraction thunks, so after thousands of progress events one call ran thousands of frames deep.
// These checks send far more events than a download does and prove the listener stays one call deep: calling it,
// and replacing it, still fit in a 64 KB thread stack. Run by ci/transfer-sink-check.sh on the macOS runner.
import Foundation
import os

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") } else { print("ok   \(what)") }
}

/// The address of a local on the current stack (stacks grow down: a deeper call has a lower address).
@inline(never) func stackMark() -> UInt {
    var local = 0
    return withUnsafeMutablePointer(to: &local) { UInt(bitPattern: $0) }
}

/// Runs `body` on a thread with a small stack (a delegate-queue thread has 512 KB; this is 64 KB).
func onSmallStack(_ body: @escaping @Sendable () -> Void) {
    let done = DispatchSemaphore(value: 0)
    let thread = Thread {
        body()
        done.signal()
    }
    thread.stackSize = 64 * 1024
    thread.start()
    done.wait()
}

final class Seen: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    private var last = ("", "")
    private var depth: UInt = 0
    func hit(_ event: String, _ json: String, depth: UInt) {
        lock.lock()
        count += 1
        last = (event, json)
        self.depth = depth
        lock.unlock()
    }
    var snapshot: (count: Int, last: (String, String), depth: UInt) {
        lock.lock()
        defer { lock.unlock() }
        return (count, last, depth)
    }
}

/// Stack marks shared with the listeners (set by the caller just before a send).
final class Marks: @unchecked Sendable {
    var caller: UInt = 0
    var depth: UInt = 0
}

let events = 300_000
let sink = CoreTransferSink()
let seen = Seen()
let marks = Marks()

check(!sink.isSet && !sink.send("progress", "{}"), "no listener: nothing is called, send says so")

sink.set { event, json in seen.hit(event, json, depth: marks.caller &- stackMark()) }
check(sink.isSet, "a listener is set")

marks.caller = stackMark()
sink.send("progress", "{\"n\":0}")
let firstDepth = seen.snapshot.depth
for n in 1 ..< events { sink.send("progress", "{\"n\":\(n)}") }
marks.caller = stackMark()
sink.send("progress", "{\"n\":\"last\"}")
let after = seen.snapshot
check(after.count == events + 1, "every event reached the listener once (\(after.count))")
check(after.last.0 == "progress" && after.last.1 == "{\"n\":\"last\"}", "the listener gets the event and its JSON")
check(firstDepth < 16_384 && after.depth <= firstDepth + 512,
      "the listener is as deep after \(events) events as after the first (\(firstDepth) -> \(after.depth) bytes)")

onSmallStack { sink.send("progress", "{\"n\":\"small\"}") }
check(seen.snapshot.count == events + 2, "after \(events) events the listener is still called on a 64 KB stack")

// Many senders at once (URLSession delegate queues, the anime downloader, power and app events).
DispatchQueue.concurrentPerform(iterations: 8) { _ in
    for _ in 0 ..< 10_000 { sink.send("progress", "{}") }
}
check(seen.snapshot.count == events + 2 + 80_000, "8 threads x 10,000 events, none lost")

// The core sets a new listener (a reload): the old one is released, on a small stack too.
let second = Seen()
onSmallStack { sink.set { event, json in second.hit(event, json, depth: 0) } }
sink.send("foreground", "{}")
check(second.snapshot.count == 1 && seen.snapshot.count == events + 2 + 80_000, "a new listener replaces the old one")
onSmallStack { sink.set(nil) }
check(!sink.isSet && !sink.send("progress", "{}") && second.snapshot.count == 1, "cleared: nothing is called")

// Control, for the log only (never a failure, so a compiler that stops doing this does not break CI): the old way,
// the closure kept straight in the lock and read with withLock, grows with every read on this compiler.
do {
    let old = OSAllocatedUnfairLock<CoreTransferSink.Sink?>(initialState: nil)
    let control = Marks()
    old.withLock { $0 = { _, _ in control.depth = control.caller &- stackMark() } }
    control.caller = stackMark()
    let fresh = old.withLock { $0 }
    fresh?("e", "{}")
    let before = control.depth
    for _ in 0 ..< 1_000 { _ = old.withLock { $0 } }
    control.caller = stackMark()
    let grown = old.withLock { $0 }
    grown?("e", "{}")
    print("info control: closure kept straight in the lock, call depth \(before) -> \(control.depth) bytes after 1,000 reads")
}

if failures > 0 {
    print("\(failures) check(s) failed")
    exit(1)
}
print("all transfer-sink checks passed")
