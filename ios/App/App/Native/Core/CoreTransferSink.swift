//
//  CoreTransferSink.swift — the core's one listener for the downloaders' events (CoreTransferEvents), behind a lock.
//
//  The closure lives in a class box. Stored straight in the lock (OSAllocatedUnfairLock<Sink?>), every withLock wrote
//  the closure back wrapped in two more reabstraction thunks (the generic lock's inout write-back), so each event made
//  the stored listener two calls deeper. After a few thousand download progress events, calling it (or replacing it)
//  overflowed the 512 KB stack of the URLSession delegate thread: EXC_BAD_ACCESS (SIGILL) at the stack guard,
//  builds 441-445 (MetricKit). A class reference is never re-wrapped, so the listener stays one call deep.
//  Foundation + os only, so ci/transfer-sink-check.sh builds it alone (tests/swift/transfer-sink).
//

import Foundation
import os

final class CoreTransferSink: Sendable {
    typealias Sink = @Sendable (String, String) -> Void

    private final class Box: Sendable {
        let call: Sink
        init(_ call: @escaping Sink) { self.call = call }
    }

    private let box = OSAllocatedUnfairLock<Box?>(initialState: nil)

    /// Sets (or clears, with nil) the listener. The old one is released after the lock, never inside it.
    func set(_ next: Sink?) {
        let fresh = next.map { Box($0) }
        let old = box.withLock { (current: inout Box?) -> Box? in
            let was = current
            current = fresh
            return was
        }
        withExtendedLifetime(old) {}
    }

    var isSet: Bool { box.withLock { $0 != nil } }

    /// `json` to the listener, if one is set; it is called outside the lock. True when there was one.
    @discardableResult
    func send(_ event: String, _ json: String) -> Bool {
        guard let target = box.withLock({ $0 }) else { return false }
        target.call(event, json)
        return true
    }
}
